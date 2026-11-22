import { Node, SyntaxKind, type Project } from 'ts-morph'
import type { Model } from '../../shared/index.js'
import type { Entry } from '../entries/index.js'
import { functionNode, accessedKey, isWriteOperator, references, unwrap } from '../project/syntax.js'
import { Flow } from './flow.js'
import { evaluate } from './expressions.js'
import { execute, sequence } from './statements.js'
import { invoke, member } from './invocations.js'
import { bindPattern, resolveDeclaration } from './bindings.js'
import { capabilities, clone, empty, unknown, type Frame, type Value } from './values.js'

export interface Context {
  models: Map<string, Model>
  generated: Set<string>
  globals: Map<string, Node[]>
}

function globalAlias(node: Node, seen = new Set<Node>()): boolean {
  node = unwrap(node)
  if (!Node.isIdentifier(node) || seen.has(node) || seen.size >= 12) return false
  seen.add(node)
  if (node.getText() === 'globalThis') return !references(node).some(decl => decl.getSourceFile().getFilePath().startsWith('/project/'))
  return references(node).some(decl => Node.isVariableDeclaration(decl) && !!decl.getInitializer() && globalAlias(decl.getInitializerOrThrow(),seen))
}

export function context(project: Project, models: Model[], generated: Set<string>): Context {
  const globals = new Map<string, Node[]>()
  for (const source of project.getSourceFiles()) {
    source.forEachDescendant(node => {
      if (!Node.isBinaryExpression(node) || !isWriteOperator(node.getOperatorToken().getKind())) return
      const target = node.getLeft()
      if ((!Node.isPropertyAccessExpression(target) && !Node.isElementAccessExpression(target)) ||
          node.getFirstAncestor(ancestor => !!functionNode(ancestor)) || !globalAlias(target.getExpression())) return
      const key = accessedKey(target)
      if (key) globals.set(key, [...(globals.get(key) ?? []), node.getRight()])
    })
  }
  return { models: new Map(models.map(item => [item.name, item])), generated, globals }
}

export class Walker {
  readonly flow = new Flow()
  readonly covered = new Set<Node>()
  private readonly dead = new Set<Node>()
  private readonly reached = new Set<Node>()
  readonly active = new Set<Node>()
  readonly models: Map<string, Model>
  readonly byAccessor = new Map<string, Model>()
  readonly eval = evaluate.bind(null, this)
  readonly exec = execute.bind(null, this)
  readonly sequence = sequence.bind(null, this)
  readonly invoke = invoke.bind(null, this)
  readonly member = member.bind(null, this)
  readonly resolve = resolveDeclaration.bind(null, this)
  readonly bind = bindPattern.bind(null, this)
  private budget = 30_000
  private depth = 0

  constructor(readonly context: Context) {
    this.models = context.models
    for (const model of this.models.values()) if (model.kind !== 'type') {
      this.byAccessor.set(model.name[0].toLowerCase() + model.name.slice(1), model)
    }
  }

  walk(entry: Entry) {
    const id = this.flow.step(entry.site, 'entry', entry.name)
    const frame: Frame = { kind: 'next', value: empty, env: new Map(), globals: new Map(), objects: new Map(), writes: new Set(), from: id, capture: false, stack: [] }
    const roots = entry.roots.filter(root => !functionNode(root) || !!functionNode(root)?.getBody())
    if (!roots.length) {
      this.report(entry.site, 'Unresolved entry ' + entry.name, frame)
      return
    }
    const paths = this.limit(entry.site, roots.flatMap(root => {
      const start = clone(frame)
      const targets = Node.isExportAssignment(root) ? this.eval(root.getExpression(), start) : this.resolve(root, start)
      return targets.flatMap(path => {
        if (path.kind !== 'next') return [path]
        if (path.value.kind !== 'fn' && !(path.value.kind === 'external' && path.value.auth?.key === 'handlers')) {
          this.report(entry.site, 'Unresolved entry callable ' + entry.name, path)
          return [path]
        }
        return this.invoke(path.value, [], entry.site, path, true).map(result => {
          const end = this.observe(result)
          if (end.kind === 'next' && end.edge) this.flow.step(root.getLastToken() ?? root,'stop','complete',end)
          return end
        })
      })
    }))
    for (const path of paths) {
      if (path.kind === 'next' && capabilities(path.value,path)) this.report(entry.site,'Entry result may expose a Prisma client or capability',path)
    }
    this.flow.finish(paths)
  }

  observe(frame: Frame): Frame {
    if (frame.kind !== 'next' || frame.value.kind !== 'promise') return frame
    return { ...frame, kind: frame.value.rejected ? 'throw' : 'next', value: frame.value.value }
  }

  visit(site: Node, frame: Frame, run: () => Frame[]): Frame[] {
    this.reached.add(site)
    if (this.budget-- <= 0 || this.depth >= 110) {
      this.report(site, 'Precise analysis limit may reach additional effects', frame)
      return [{ ...frame, value: unknown }]
    }
    this.depth++
    try {
      return this.limit(site, run())
    } finally {
      this.depth--
    }
  }

  limit(site: Node, paths: Frame[]): Frame[] {
    if (paths.length <= 96) return paths
    this.report(site, 'Path limit may reach additional effects', paths[0])
    const merged = clone(paths[0], { value: unknown })
    this.flow.writes.forEach(write => merged.writes.delete(write.model + '.' + write.op))
    return [merged, ...paths.slice(1, 95)]
  }

  markDead(node: Node) {
    this.dead.add(node)
  }

  get unreachable() {
    const unreachable = new Set<Node>()
    for (const root of this.dead) {
      if (this.reached.has(root)) continue
      unreachable.add(root)
      root.forEachDescendant((node, traversal) => {
        if (this.reached.has(node)) traversal.skip()
        else unreachable.add(node)
      })
    }
    return unreachable
  }

  report(node: Node, reason: string, frame?: Frame) {
    this.covered.add(node)
    this.flow.step(node, 'unknown', reason, frame)
  }

  stop(node: Node, frame: Frame, text = node.getText()) {
    this.flow.step(node, 'stop', text, frame)
    return { ...frame, kind: 'throw' as const }
  }

  branch(node: Node, frame: Frame, yes: boolean | undefined, truthy: (path: Frame) => Frame[], falsy: (path: Frame) => Frame[]) {
    this.flow.step(node, 'check', node.getText(), frame)
    return this.limit(node, [
      ...(yes !== false ? truthy(clone(frame, { edge: 'true' })) : []),
      ...(yes !== true ? falsy(clone(frame, { edge: 'false' })) : []),
    ])
  }

  list(nodes: Node[], frame: Frame): { frame: Frame; values: Value[]; open: boolean }[] {
    let active = [{ frame, values: [] as Value[], open: false }]
    for (const node of nodes) {
      const spread = Node.isSpreadElement(node)
      const next = active.flatMap(item => item.frame.kind !== 'next' ? [item] : this.eval(spread ? node.getExpression() : node, item.frame).map(path => {
        const value = path.value
        return { frame: path, values: [...item.values, ...(spread && value.kind === 'array' ? value.entries : [value])], open: item.open || (spread && (value.kind !== 'array' || !!value.open)) }
      }))
      if (next.length > 96) {
        this.report(node, 'Argument path limit may reach additional effects', next[0].frame)
        return next.slice(0, 96).map(item => ({ ...item, open: true }))
      }
      active = next
    }
    return active
  }
}
