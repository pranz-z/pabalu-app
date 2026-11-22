import type { Node } from 'ts-morph'
import type { FlowEdge, FlowNode, Unknown, Write } from '../../shared/index.js'
import { location } from '../project/compiler.js'
import type { Frame } from './values.js'

export class Flow {
  readonly nodes: FlowNode[] = []
  readonly edges: FlowEdge[] = []
  readonly reads = new Set<string>()
  readonly writes = new Map<string, Write>()
  readonly unknowns: Unknown[] = []
  private readonly nodeIds = new Map<Node, Map<string, string>>()
  private readonly unknownSites = new Map<string, string>()
  private readonly edgeIds = new Set<string>()
  private readonly contextIds = new Map<Node, number>()

  step(site: Node, kind: FlowNode['kind'], text: string, frame?: Frame, detail?: { model: string; op: string }) {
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
      this.nodes.push({ id, kind, text, ...location(site), ...detail })
      if (position) {
        this.unknownSites.set(position,id)
        this.unknowns.push({ ...location(site), reason: text })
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

  read(site: Node, model: string, op: string, frame: Frame) {
    this.reads.add(model)
    this.step(site, 'read', model + '.' + op, frame, { model, op })
  }

  write(site: Node, model: string, op: string, frame: Frame) {
    const key = model + '.' + op
    this.writes.set(key, { model, op, conditional: true })
    frame.writes.add(key)
    frame.mayWrites.add(key)
    this.step(site, 'write', key, frame, { model, op })
  }

  finish(paths: Frame[], tails: Frame[]) {
    const normal = paths.filter(path => path.kind === 'return' || path.kind === 'next')
    // Redirect-only actions have no ordinary return. Use the explicit terminal fallthrough,
    // which excludes guard and catch exits encountered before the last statement.
    const successes = normal.length ? normal : tails
    for (const [key, write] of this.writes) {
      write.conditional = successes.length === 0 || !successes.every(path => path.writes.has(key))
    }
  }
}
