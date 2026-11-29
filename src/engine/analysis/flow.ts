import { Node } from 'ts-morph'
import type { CallFrame, FlowEdge, FlowNode, QueryDetail, Unknown, Write } from '../../shared/index.js'
import { SessionGuards } from './session.js'
import { location } from '../project/compiler.js'
import { condition, describe } from './teaching.js'
import type { Frame } from './values.js'

export class Flow {
  readonly sessions = new SessionGuards()
  readonly exits = new Set<string>()
  readonly frameTable: CallFrame[] = []
  readonly nodes: FlowNode[] = []
  readonly edges: FlowEdge[] = []
  readonly reads = new Set<string>()
  readonly writes = new Map<string, Write>()
  readonly mayRead = new Set<string>()
  readonly unknowns: Unknown[] = []
  private readonly nodeIds = new Map<Node, Map<string, string>>()
  readonly unknownByNodeId = new Map<string, Unknown>()
  private readonly unknownSites = new Map<string, string>()
  private readonly edgeIds = new Set<string>()
  private readonly contextIds = new Map<Node, number>()

  private readonly frameIds = new Map<string, number>()
  private readonly frameRefs = new WeakMap<CallFrame, number>()

  private internFrame(frame: CallFrame) {
    const ref = this.frameRefs.get(frame)
    if (ref !== undefined) return ref
    const key = JSON.stringify(frame)
    let id = this.frameIds.get(key)
    if (id === undefined) {
      id = this.frameTable.length
      this.frameTable.push(frame)
      this.frameIds.set(key, id)
    }
    this.frameRefs.set(frame, id)
    return id
  }

  step(site: Node, kind: FlowNode['kind'], text: string, frame?: Frame, detail?: Partial<Pick<FlowNode, 'model' | 'op' | 'attempt' | 'postgres' | 'via' | 'query' | 'relatedTo' | 'call' | 'transactionSize' | 'transactionKey' | 'checkMode' | 'stopValue' | 'stopTarget'>>) {
    const context = frame?.stack.map(call => {
      const known = this.contextIds.get(call)
      if (known !== undefined) return known
      const id = this.contextIds.size
      this.contextIds.set(call,id)
      return id
    }).join('.') ?? ''
    const key = context + ':' + kind + ':' + text
    let byKind = this.nodeIds.get(site)
    if (!byKind) this.nodeIds.set(site, byKind = new Map())
    const position = kind === 'unknown' ? site.getSourceFile().getFilePath() + ':' + site.getStart() : undefined
    let id = position ? this.unknownSites.get(position) : byKind.get(key)
    if (id === undefined) {
      id = String(this.nodes.length)
      byKind.set(key, id)
      const comments = authorComments(site)
      const frameIds = frame?.displayFrames?.map(display => this.internFrame(display))
      const description = kind === 'check' && !['optional', 'nullish', 'switch'].includes(detail?.checkMode ?? '')
        ? describe(() => ({ yes: condition(site), no: condition(site, true) })) : undefined
      this.nodes.push({ id, kind, text, ...location(site), ...detail,
        ...(frameIds?.length && { frameIds }), ...(description && { condition: description }),
        ...(comments.length && { comments }),
      })
      if (position) {
        this.unknownSites.set(position,id)
        const unknown = { ...location(site), reason: text }
        this.unknowns.push(unknown)
        this.unknownByNodeId.set(id,unknown)
      }
    } else {
      const existing = this.nodes[Number(id)]
      if (existing.stopTarget !== detail?.stopTarget) existing.stopTarget = undefined
      if (existing.query && JSON.stringify(existing.query) !== JSON.stringify(detail?.query)) existing.query = undefined
      if (existing.call && JSON.stringify(existing.call) !== JSON.stringify(detail?.call)) {
        const before = existing.call, next = detail?.call
        existing.call = before.name === next?.name && before.module === next.module
          ? { name: before.name, module: before.module, plumbing: before.plumbing && next.plumbing } : undefined
      }
      if (kind === 'check' && detail?.checkMode === undefined && existing.checkMode !== undefined) {
        existing.checkMode = undefined
        existing.condition = describe(() => ({ yes: condition(site), no: condition(site, true) }))
      }
    }
    if (frame) {
      for (const incoming of frame.predecessors.values()) {
        const { from } = incoming
        const label = frame.edge ?? incoming.label
        const edge = from + ':' + id + ':' + (label ?? '')
        if (from !== id && !this.edgeIds.has(edge)) {
          this.edgeIds.add(edge)
          this.edges.push({ from, to: id, ...(label && { label }) })
        }
      }
      frame.predecessors = new Map([[id, {from:id}]])
      frame.edge = undefined
    }
    return id
  }

  read(site: Node, model: string, op: string, frame: Frame, detail?: { query?: QueryDetail; relatedTo?: string; attempt?: boolean }) {
    this.reads.add(model)
    return this.step(site, 'read', model + '.' + op, frame, { model, op, ...detail })
  }

  write(site: Node, model: string, op: string, frame: Frame, query?: QueryDetail, how: Pick<Write, 'attempt' | 'postgres' | 'via'> = {}) {
    const key = model + '.' + op + (how.via ? ':' + how.via : '')
    this.writes.set(key, { model, op, conditional: true, ...how })
    frame.writes.add(key)
    frame.mayWrites.add(key)
    const id = this.step(site, 'write', key, frame, { model, op, query, ...how })
    const write = this.nodes[Number(id)]
    write.sessionGuarded = write.sessionGuarded !== false &&
      (this.sessions.guarded(site) || frame.stack.some(call => this.sessions.guarded(call)))
    return id
  }

  finish(paths: Frame[], tails: Frame[]) {
    const normal = paths.filter(path => path.kind === 'return' || path.kind === 'next')
    for (const path of normal) for (const edge of path.predecessors.values()) this.exits.add(edge.from)
    // Redirect-only actions have no ordinary return. Use the explicit terminal fallthrough,
    // which excludes guard and catch exits encountered before the last statement.
    const successes = normal.length ? normal : tails
    for (const [key, write] of this.writes) {
      write.conditional = !!write.via || successes.length === 0 || !successes.every(path => path.writes.has(key))
    }
  }
}

function authorComments(site: Node): string[] {
  try {
    for (let current: Node | undefined = site; current && !Node.isBlock(current) && !Node.isSourceFile(current); current = current.getParent()) {
      const leading = current.getLeadingCommentRanges()
      if (!leading.length) continue
      const source = current.getSourceFile()
      let nextLine = current.getStartLineNumber()
      const attached: string[] = []
      for (const comment of leading.toReversed()) {
        if (nextLine - source.getLineAndColumnAtPos(comment.getEnd()).line > 1) break
        attached.push(comment.getText().slice(0, 4000))
        nextLine = source.getLineAndColumnAtPos(comment.getPos()).line
      }
      return attached.reverse()
    }
  } catch {
    // A comment lookup must never interrupt analysis.
  }
  return []
}
