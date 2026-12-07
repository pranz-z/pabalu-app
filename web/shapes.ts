import type { DiagramEdge, DiagramNode } from './graphs.js'

/**
 * Standard flowchart symbols for diagram boxes (ISO 5807 style, as in common flowchart symbol charts).
 * The shape only adds meaning; every box still says what it is in words, and unknowns keep their warning.
 */
export type Shape = 'process' | 'terminator' | 'decision' | 'database' | 'preparation' | 'data' | 'display' | 'subroutine' | 'document' | 'documents' | 'delay' | 'annotation'

export const shapeNames: Record<Shape, string> = {
  process: 'Process', terminator: 'Start or end', decision: 'Decision', database: 'Database', preparation: 'Preparation', data: 'Input or output',
  display: 'Display', subroutine: 'Subroutine', document: 'Document', documents: 'Multiple documents', delay: 'Delay', annotation: 'Annotation',
}

interface ShapeInput { tone?: string; terminal?: boolean; fields?: unknown; detail?: string; selection: { kind: string } }

const byPrefix: [string, Shape][] = [
  ['plan-page:', 'display'], ['plan-file:', 'document'], ['plan-call:', 'data'], ['plan-script:', 'subroutine'], ['plan-ci:', 'process'], ['plan-service:', 'subroutine'],
  ['trigger:', 'terminator'], ['schedule:', 'delay'], ['script:', 'subroutine'], ['workflow:', 'process'], ['hosting:', 'process'], ['database:', 'database'],
  ['service:', 'subroutine'], ['outside:', 'data'], ['group:', 'database'], ['model:', 'database'], ['page:', 'display'],
]
const byTone: Record<string, Shape> = {
  entry: 'terminator', stop: 'terminator', finish: 'terminator', check: 'decision', read: 'database', write: 'database',
  transaction: 'preparation', external: 'data', unknown: 'process', note: 'annotation',
}
const bySelection: Record<string, Shape> = {
  group: 'subroutine', 'data-group': 'database', model: 'database', outside: 'data', page: 'display', file: 'document', folder: 'documents',
}

/** The symbol a box is drawn with. The Database view is an ERD and keeps its tables, so it gets none. */
export function shapeOf(id: string, data: ShapeInput, place: string): Shape | undefined {
  if (place === 'database' || data.fields) return undefined
  if (data.tone === 'note') return 'annotation'
  if (data.terminal) return 'terminator'
  if (data.tone && byTone[data.tone]) return byTone[data.tone]
  const prefixed = byPrefix.find(([prefix]) => id.startsWith(prefix))
  if (prefixed) return prefixed[1]
  if (id === 'entries') return 'subroutine'
  if (data.selection.kind === 'plan' && data.detail === 'Planned table') return 'database'
  return bySelection[data.selection.kind] ?? 'process'
}

/** Room the symbol takes from the text: on each side, above and below. */
export const shapeInset: Record<Shape, { x: number; top: number; bottom: number }> = {
  process: { x: 0, top: 0, bottom: 0 }, terminator: { x: 14, top: 0, bottom: 0 }, decision: { x: 0, top: 0, bottom: 0 },
  database: { x: 0, top: 12, bottom: 6 }, preparation: { x: 16, top: 0, bottom: 0 }, data: { x: 18, top: 0, bottom: 0 },
  display: { x: 18, top: 0, bottom: 0 }, subroutine: { x: 10, top: 0, bottom: 0 }, document: { x: 0, top: 0, bottom: 8 },
  documents: { x: 4, top: 6, bottom: 12 }, delay: { x: 12, top: 0, bottom: 0 }, annotation: { x: 4, top: 0, bottom: 0 },
}

/** A decision is a diamond: text fits in its middle, so it is wider and about twice as tall as the text. */
export const decisionSize = (textHeight: number) => ({ width: 260, height: Math.max(96, Math.round(textHeight * 2 + 12)) })
export const decisionTextWidth = 150

const r = (value: number) => Math.round(value * 10) / 10

/** The outline of a symbol in a box of this size, as an SVG path. A second path, if any, is drawn as a plain line on top. */
export function shapePath(shape: Shape, w: number, h: number): [string, string?] {
  const s = 1 // keep the stroke inside the box
  const W = w - s, H = h - s
  switch (shape) {
    case 'terminator': { const k = r(Math.min(H / 2, 28)); return [`M${s + k},${s}H${W - k}A${k},${H / 2 - s / 2} 0 0 1 ${W - k},${H}H${s + k}A${k},${H / 2 - s / 2} 0 0 1 ${s + k},${s}Z`] }
    case 'decision': return [`M${r(w / 2)},${s}L${W},${r(h / 2)}L${r(w / 2)},${H}L${s},${r(h / 2)}Z`]
    case 'database': { const e = 7; return [`M${s},${s + e}A${r(w / 2 - s)},${e} 0 0 1 ${W},${s + e}V${H - e}A${r(w / 2 - s)},${e} 0 0 1 ${s},${H - e}Z`, `M${s},${s + e}A${r(w / 2 - s)},${e} 0 0 0 ${W},${s + e}`] }
    case 'preparation': { const k = 14; return [`M${s + k},${s}H${W - k}L${W},${r(h / 2)}L${W - k},${H}H${s + k}L${s},${r(h / 2)}Z`] }
    case 'data': { const k = 16; return [`M${s + k},${s}H${W}L${W - k},${H}H${s}Z`] }
    case 'display': { const k = 16; return [`M${s},${r(h / 2)}L${s + k},${s}H${W - k}A${k},${r(H / 2)} 0 0 1 ${W - k},${H}H${s + k}Z`] }
    case 'subroutine': { const k = 8; return [`M${s},${s}H${W}V${H}H${s}Z`, `M${s + k},${s}V${H}M${W - k},${s}V${H}`] }
    case 'document': { const k = 8; return [`M${s},${s}H${W}V${H - k}Q${r(w * .75)},${H - 2 * k} ${r(w / 2)},${H - k}T${s},${H - k}Z`] }
    case 'documents': { const k = 8, o = 5; return [`M${s},${s + 2 * o}H${W - 2 * o}V${H - k}Q${r((w - 2 * o) * .75)},${H - 2 * k} ${r((w - 2 * o) / 2)},${H - k}T${s},${H - k}Z`,
      `M${s + o},${s + 2 * o}V${s + o}H${W - o}V${H - k - o}H${W - 2 * o}M${s + 2 * o},${s + o}V${s}H${W}V${H - k - 2 * o}H${W - o}`] }
    case 'delay': { const k = r(Math.min(H / 2, 30)); return [`M${s},${s}H${W - k}A${k},${r(H / 2 - s / 2)} 0 0 1 ${W - k},${H}H${s}Z`] }
    case 'annotation': return [`M${s + 10},${s}H${s}V${H}H${s + 10}`]
    default: return [`M${s},${s}H${W}V${H}H${s}Z`]
  }
}

/**
 * Lines out of a decision diamond, drawn as in a textbook flowchart: every outcome leaves from its own tip
 * (bottom, left or right), runs in straight segments with right-angle turns, and carries its label on the line.
 * The graph layout (dagre) routes every edge from the bottom centre, which crosses the branches of a diamond.
 */
export interface Point { x: number; y: number }
export interface Box { x: number; y: number; width: number; height: number }
export interface Route { points: Point[]; /** Where the label sits: on one of the segments. */ x: number; y: number }

/** One route per target, in the order given. Two entries may name the same box (both outcomes lead to one next step). */
export function routeDecision(d: Box, targets: { id: string; box: Box }[]): Route[] {
  const cx = d.x + d.width / 2, cy = d.y + d.height / 2, base = d.y + d.height
  const gap = (box: Box) => box.x + box.width / 2 - cx
  const low = targets.flatMap(({ box }, i) => box.y >= base - 4 ? [i] : [])
  // Boxes clearly on opposite sides use the left and right tips; otherwise the box nearest straight below takes the bottom tip.
  const apart = low.length === 2 && targets[low[0]].id !== targets[low[1]].id && gap(targets[low[0]].box) * gap(targets[low[1]].box) < 0 &&
    low.every(i => Math.abs(gap(targets[i].box)) > 20)
  const main = apart ? -1 : low.reduce((best, i) => best < 0 || Math.abs(gap(targets[i].box)) < Math.abs(gap(targets[best].box)) ? i : best, -1)
  const used: number[] = []
  return targets.map(({ id, box }, i) => {
    const mx = box.x + box.width / 2, my = box.y + box.height / 2
    if (i === main) {
      const turn = Math.round((base + box.y) / 2)
      return mx === cx ? { points: [{ x: cx, y: base }, { x: mx, y: box.y }], x: cx, y: (base + box.y) / 2 }
        : { points: [{ x: cx, y: base }, { x: cx, y: turn }, { x: mx, y: turn }, { x: mx, y: box.y }], x: (cx + mx) / 2, y: turn }
    }
    // Two outcomes never share a tip: the second one that wants a side takes the other.
    let dir = gap(box) < 0 ? -1 : 1
    if (used.includes(dir)) dir = -dir
    used.push(dir)
    const tx = dir > 0 ? d.x + d.width : d.x
    if (main >= 0 && targets[main].id === id) {
      // Back into the box the other outcome already reaches: round its side, into its side edge.
      const out = dir > 0 ? Math.max(box.x + box.width, tx) + 28 : Math.min(box.x, tx) - 28
      return { points: [{ x: tx, y: cy }, { x: out, y: cy }, { x: out, y: my }, { x: dir > 0 ? box.x + box.width : box.x, y: my }], x: out, y: (cy + my) / 2 }
    }
    if (box.y >= base - 4 || box.y > cy + 10) {
      // Leave the tip a short way before turning, so a box just past the tip does not make a hook.
      const x = Math.min(box.x + box.width - 12, Math.max(box.x + 12, dir > 0 ? Math.max(mx, tx + 24) : Math.min(mx, tx - 24)))
      return { points: [{ x: tx, y: cy }, { x, y: cy }, { x, y: box.y }], x: Math.abs(x - tx) >= 40 ? (tx + x) / 2 : x, y: Math.abs(x - tx) >= 40 ? cy : (cy + box.y) / 2 }
    }
    const ex = dir > 0 ? box.x : box.x + box.width
    const turn = Math.round((tx + ex) / 2)
    return my === cy ? { points: [{ x: tx, y: cy }, { x: ex, y: my }], x: turn, y: cy }
      : { points: [{ x: tx, y: cy }, { x: turn, y: cy }, { x: turn, y: my }, { x: ex, y: my }], x: (tx + turn) / 2, y: cy }
  })
}

/** Every outcome of a diamond leaves from its own tip with right-angle lines and a label on its line. */
export function routeDecisions<G extends { nodes: DiagramNode[]; edges: DiagramEdge[] }>(graph: G): G {
  const { nodes, edges } = graph
  const byId = new Map(nodes.map(node => [node.id, node]))
  const box = (node: DiagramNode) => ({ x: node.position.x, y: node.position.y, width: node.width!, height: node.height! })
  for (const node of nodes) {
    if (node.data.shape !== 'decision') continue
    const out = edges.filter(edge => edge.source === node.id && byId.has(edge.target))
    if (out.length < 2) continue
    const routes = routeDecision(box(node), out.map(edge => ({ id: edge.target, box: box(byId.get(edge.target)!) })))
    out.forEach((edge, index) => { edge.data = { ...edge.data, points: routes[index].points, x: routes[index].x, y: routes[index].y } })
  }
  return graph
}
