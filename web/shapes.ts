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

const sideRoom = 28 // how far a line that goes round a box stays clear of it
const minimumLabelRun = 40
const minimumLeg = 24

function labelSpot(points: Point[]) {
  const runs = points.slice(1).map((point, index) => ({ from: points[index], to: point, length: Math.abs(point.x - points[index].x) + Math.abs(point.y - points[index].y) }))
  const pick = runs[0].length >= minimumLabelRun ? runs[0] : runs.reduce((best, run) => run.length > best.length ? run : best)
  return { x: (pick.from.x + pick.to.x) / 2, y: (pick.from.y + pick.to.y) / 2 }
}

const route = (points: Point[]): Route => {
  const moved = points.filter((point, index) => index === 0 || point.x !== points[index - 1].x || point.y !== points[index - 1].y)
  const clean = moved.filter((point, index) => index === 0 || index === moved.length - 1 ||
    !((point.x === moved[index - 1].x && point.x === moved[index + 1].x) || (point.y === moved[index - 1].y && point.y === moved[index + 1].y)))
  return { points: clean, ...labelSpot(clean) }
}

/** One route per target, in the order given. Two entries may name the same box (both outcomes lead to one next step). */
export function routeDecision(diamond: Box, targets: { id: string; box: Box }[]): Route[] {
  const cx = diamond.x + diamond.width / 2, cy = diamond.y + diamond.height / 2
  const bottom: Point = { x: cx, y: diamond.y + diamond.height }
  const tips = { left: { x: diamond.x, y: cy }, right: { x: diamond.x + diamond.width, y: cy } }
  const centre = (box: Box) => box.x + box.width / 2
  const below = (box: Box) => box.y >= bottom.y - 4
  const offset = targets.map(({ box }) => centre(box) - cx)

  // Which tip each outcome uses. The box nearest straight below takes the bottom tip; the rest go out a side.
  const exit: ('bottom' | 'left' | 'right')[] = targets.map(() => 'right')
  const low = targets.flatMap(({ box }, index) => below(box) ? [index] : [])
  const apart = low.length === 2 && targets[low[0]].id !== targets[low[1]].id && offset[low[0]] * offset[low[1]] < 0 && low.every(index => Math.abs(offset[index]) > 20)
  const main = apart ? undefined : low.reduce<number | undefined>((best, index) => best === undefined || Math.abs(offset[index]) < Math.abs(offset[best]) ? index : best, undefined)
  targets.forEach((_, index) => { exit[index] = index === main ? 'bottom' : offset[index] < 0 ? 'left' : 'right' })
  // Two outcomes can never share a tip: the second one on a side takes the other side.
  const taken = new Set<string>()
  exit.forEach((side, index) => {
    if (side !== 'bottom' && taken.has(side)) exit[index] = side === 'left' ? 'right' : 'left'
    taken.add(exit[index])
  })

  return targets.map(({ id, box }, index) => {
    if (exit[index] === 'bottom') {
      const end = { x: centre(box), y: box.y }
      const mid = Math.round((bottom.y + end.y) / 2)
      return route([bottom, { x: bottom.x, y: mid }, { x: end.x, y: mid }, end])
    }
    const dir = exit[index] === 'right' ? 1 : -1
    const tip = tips[exit[index] as 'left' | 'right']
    if (main !== undefined && index !== main && targets[main].id === id) {
      // Back into the box the other outcome already reaches: round its side, into the side edge.
      const out = dir > 0 ? Math.max(box.x + box.width, tip.x) + sideRoom : Math.min(box.x, tip.x) - sideRoom
      const y = box.y + box.height / 2
      return route([tip, { x: out, y: tip.y }, { x: out, y }, { x: dir > 0 ? box.x + box.width : box.x, y }])
    }
    if (below(box) || box.y > tip.y + 10) {
      // Leave the tip at least a short way before turning, so a box just past the tip does not make a hook.
      const leg = dir > 0 ? Math.max(centre(box), tip.x + minimumLeg) : Math.min(centre(box), tip.x - minimumLeg)
      const x = Math.min(box.x + box.width - 12, Math.max(box.x + 12, leg))
      return route([tip, { x, y: tip.y }, { x, y: box.y }])
    }
    const end = { x: dir > 0 ? box.x : box.x + box.width, y: box.y + box.height / 2 }
    const mid = Math.round((tip.x + end.x) / 2)
    return route([tip, { x: mid, y: tip.y }, { x: mid, y: end.y }, end])
  })
}
