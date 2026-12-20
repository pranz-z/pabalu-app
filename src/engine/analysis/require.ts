import { Node, type CallExpression, type SourceFile } from 'ts-morph'
import { exportedProperties, moduleExports, requiredModule, requiredSource } from '../project/commonjs.js'
import { virtualRoot } from '../project/compiler.js'
import { dataFreeModule } from '../sweep/foreign.js'
import { prismaModule } from '../project/prisma.js'
import { settle, unknown, type Frame, type Value } from './values.js'
import type { Walker } from './walker.js'

const loading = new WeakMap<Walker, Set<SourceFile>>()

/**
 * What `require('…')` gives: a project file's `module.exports`, its `exports.name` properties or its ES exports,
 * or a package that can't reach data. Anything else is left to the usual rules, which treat it as unknown.
 */
export function required(walk: Walker, call: CallExpression, frame: Frame): Frame[] | undefined {
  const callee = call.getExpression()
  if (!Node.isIdentifier(callee) || callee.getSymbol()?.getDeclarations().some(item => item.getSourceFile().getFilePath().startsWith(virtualRoot + '/'))) return
  const specifier = requiredModule(call)
  if (!specifier) return
  if (prismaModule(call, specifier, walk.context.generated)) return [settle(frame, { kind: 'external', module: '@prisma/client', name: '*' })]
  if (!specifier.startsWith('.')) return dataFreeModule(specifier) ? [settle(frame, { kind: 'external', module: specifier, name: '*' })] : undefined
  const source = requiredSource(call)
  if (!source) return
  const active = loading.get(walk) ?? loading.set(walk, new Set()).get(walk)!
  if (active.has(source)) {
    walk.report(call, 'code.unsupported', 'Circular require may reach additional effects', frame)
    return [settle(frame, unknown)]
  }
  walk.dependencySources.add(source)
  active.add(source)
  try {
    const assigned = moduleExports(source)
    if (assigned && !Node.isSourceFile(assigned)) return walk.eval(assigned, frame)
    const properties = exportedProperties(source)
    if (!properties.length) return [settle(frame, { kind: 'namespace', node: source })]
    let paths: { frame: Frame; props: Map<string, Value> }[] = [{ frame, props: new Map() }]
    for (const [name, node] of properties) {
      paths = paths.flatMap(item => item.frame.kind !== 'next' ? [item] :
        walk.eval(node, item.frame).map(path => ({ frame: path, props: new Map(item.props).set(name, path.value) })))
    }
    return paths.map(item => item.frame.kind === 'next' ? settle(item.frame, { kind: 'object', props: item.props }) : item.frame)
  } finally {
    active.delete(source)
  }
}
