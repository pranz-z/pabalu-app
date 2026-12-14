import dagre, { type Point } from '@dagrejs/dagre'
import type { Edge, Node, Viewport } from '@xyflow/react'
import { MarkerType, Position } from '@xyflow/react'
import { branchCondition, countOf, featureName, list, stopConsequence } from '../src/explain/index.js'
import { teachingFlow, type TeachingStep } from '../src/explain/steps.js'
import { framesFor, type Feature, type ProjectFacts } from '../src/shared/index.js'
import type { Change } from '../src/changes/operations.js'
import { areaIdOf, type LinkUse, type SystemView } from '../src/shared/system.js'
import type { FlowKind, PageFlow } from '../src/explain/pageflow.js'
import type { StructureView } from '../src/explain/structure.js'
import { variablesFor } from '../src/engine/infrastructure/index.js'
import type { Infrastructure, Pipeline } from '../src/shared/index.js'

import type { DiagramSelection } from '../src/shared/local.js'
import { decisionSize, decisionTextWidth, shapeInset, shapeOf, type Shape } from './shapes.js'
export type Selection = DiagramSelection

type Card = { title: string; shape?: Shape; ai?: 'checked' | 'outdated'; changed?: 'new' | 'changed'; planned?: boolean; connectable?: boolean; movable?: boolean; detail?: string; tone?: string; number?: number; terminal?: boolean; hasUnknown?: boolean; selection: Selection; activate?: (selection: Selection) => void; reveal?: () => void
  fields?: { name: string; type: string; key?: boolean; ai?: boolean }[]
  moreFields?: number
  drafts?: { id: string; name: string; type: string; state: Change['state'] }[]
  selectedField?: string
  transaction?: string
  compactTitle?: string
  frameTitleOffset?: { left: number; top: number }
  /** Set by the editor canvas. */
  freeDrag?: boolean; renaming?: boolean; beginRename?: () => void; rename?: (name: string) => void; cancelRename?: () => void }
/** A planned change stays on the diagram until the code shows it. One marked done by hand that the code does not show stays too, so it is never dropped quietly. */
export const drawn = (change: Change) => change.state !== 'matches_code' && !(change.state === 'done' && !change.detail)

export type DiagramNode = Node<Card, 'card'>
export type DiagramEdge = Edge<{ points: Point[]; x?: number; y?: number; cardinality?: [string, string]; answer?: 'Yes' | 'No'; explained?: boolean }, 'routed'>
export type Graph = { nodes: DiagramNode[]; edges: DiagramEdge[]; initial(width: number, height?: number): Viewport; scrollHeight?(width: number): number; steps?: TeachingStep[]; focus?: string }

/**
 * Marks every card that shows an AI-read fact, and every line that touches one, so no AI claim looks like a parser fact.
 * A card that groups steps is marked when any of them is AI-read. There is no setting that turns this off.
 */
export function markAiCards<G extends Graph>(graph: G, facts: ProjectFacts, view?: { areas: SystemView['areas']; groups: SystemView['groups'] }): G {
  const steps = new Map(facts.features.flatMap(feature => feature.nodes.flatMap(node => node.ai ? [[node.id, node.ai.state] as const] : [])))
  const models = new Map(facts.models.flatMap(model => model.ai ? [[model.name, model.ai.state] as const] : []))
  const pages = new Map(facts.pages.flatMap(page => page.ai ? [[page.file, page.ai.state] as const] : []))
  const features = new Map(facts.features.flatMap(feature => feature.ai ? [[feature.id, feature.ai.state] as const] : []))
  // A file holds AI-read content when an AI feature lives there or an AI step cites it.
  const files = new Map(facts.features.flatMap(feature => [...(feature.ai ? [[feature.file, feature.ai.state] as const] : []),
    ...feature.nodes.flatMap(node => node.ai ? [[node.file, node.ai.state] as const] : [])]))
  const first = (states: (Card['ai'] | undefined)[]) => states.find(Boolean)
  function state(selection: Selection): Card['ai'] {
    if (selection.kind === 'step') return first(selection.ids.map(id => steps.get(id)))
    if (selection.kind === 'model') return models.get(selection.id)
    if (selection.kind === 'page') return pages.get(selection.id)
    if (selection.kind === 'file') return files.get(selection.id)
    if (selection.kind === 'folder') return first([...files].filter(([file]) => file.startsWith(selection.id ? selection.id + '/' : '')).map(([, ai]) => ai))
    if (selection.kind === 'group') {
      const area = view?.areas.find(item => item.id === selection.id)
      return area && first([...area.pages.map(page => page.ai?.state), ...area.featureIds.map(id => features.get(id))])
    }
    if (selection.kind === 'data-group') {
      const group = view?.groups.find(item => item.id === selection.id)
      return group && first(group.tables.map(table => models.get(table)))
    }
  }
  const nodes = graph.nodes.map(node => {
    const ai = state(node.data.selection)
    return ai ? { ...node, className: [node.className, 'node-ai', ai === 'outdated' && 'ai-outdated'].filter(Boolean).join(' '), data: { ...node.data, ai } } : node
  })
  const marked = new Set(nodes.filter(node => node.data.ai).map(node => node.id))
  const edges = graph.edges.map(edge => marked.has(edge.source) || marked.has(edge.target)
    ? { ...edge, className: [edge.className, 'edge-ai'].filter(Boolean).join(' '), style: { ...edge.style, strokeDasharray: '2 4' } } : edge)
  return { ...graph, nodes, edges }
}

/** Marks the cards for areas, pages and files that hold a feature the last rescan added or changed. */
export function markChangedCards<G extends Graph>(graph: G, marks: ReadonlyMap<string, 'new' | 'changed'>, facts: ProjectFacts, view?: { areas: SystemView['areas'] }): G {
  if (!marks.size) return graph
  const rank = (found: ('new' | 'changed' | undefined)[]) => found.includes('changed') ? 'changed' as const : found.includes('new') ? 'new' as const : undefined
  const byFile = new Map<string, ('new' | 'changed' | undefined)[]>()
  for (const feature of facts.features) byFile.set(feature.file, [...(byFile.get(feature.file) ?? []), marks.get(feature.id)])
  const pages = new Map(facts.pages.map(page => [page.file, page.featureIds.map(id => marks.get(id))]))
  function state(selection: Selection) {
    if (selection.kind === 'file') return rank(byFile.get(selection.id) ?? [])
    if (selection.kind === 'page') return rank(pages.get(selection.id) ?? [])
    if (selection.kind === 'group') return rank(view?.areas.find(item => item.id === selection.id)?.featureIds.map(id => marks.get(id)) ?? [])
  }
  const nodes = graph.nodes.map(node => {
    const changed = state(node.data.selection)
    return changed ? { ...node, className: [node.className, 'node-changed'].filter(Boolean).join(' '), data: { ...node.data, changed } } : node
  })
  return { ...graph, nodes }
}

let measure: CanvasRenderingContext2D | null | undefined

function wrappedLines(value: string, pixels: number, font: string) {
  if (typeof document !== 'undefined' && measure === undefined) {
    measure = document.createElement('canvas').getContext('2d')
  }
  if (measure) measure.font = font
  const width = (text: string) => measure?.measureText(text).width ?? text.length * 8
  let lines = 1, line = ''
  for (const word of value.split(/\s+/)) {
    const candidate = line ? line + ' ' + word : word
    if (width(candidate) <= pixels) { line = candidate; continue }
    if (line) { lines++; line = '' }
    for (const char of word) {
      if (width(line + char) > pixels && line) { lines++; line = '' }
      line += char
    }
  }
  return lines
}

function shortened(value: string, length: number) {
  const oneLine = value.replace(/\s+/g, ' ').trim()
  return oneLine.length > length ? oneLine.slice(0, length - 1) + '…' : oneLine
}

export function layout(cards: { id: string; data: Card }[], edges: DiagramEdge[], dense: boolean, place: 'flow' | 'map' | 'database' | 'system' = 'map', focus?: string, initialFocus = focus,
  arrange?: (nodes: DiagramNode[], edges: DiagramEdge[]) => void): Graph {
  const graph = new dagre.graphlib.Graph({ multigraph: true })
  const nodeGap = dense ? 28 : 40
  const rowGap = place === 'flow' ? 25 : place === 'database' ? 52 : 55
  graph.setGraph({ rankdir: place === 'database' ? 'LR' : 'TB', nodesep: nodeGap, ranksep: rowGap, marginx: 0, marginy: 0 })
  const nodes: DiagramNode[] = cards.map(({ id, data }) => {
    const shape = data.shape ?? shapeOf(id, data, place)
    if (shape) data.shape = shape
    // A diamond holds little text: a long condition shows shortened, and the full text is in the tooltip and the inspector.
    if (shape === 'decision' && !data.compactTitle && data.title.length > 70) data.compactTitle = shortened(data.title, 70)
    const inset = shape ? shapeInset[shape] : { x: 0, top: 0, bottom: 0 }
    let width = data.terminal ? 220 : place === 'database' ? (id === focus ? 250 : 215) : place === 'map' || place === 'system' ? 170 : data.tone === 'write' || data.tone === 'finish' ? 200 : 218
    width += 2 * inset.x
    const inner = shape === 'decision' ? decisionTextWidth : width - 30 - 2 * inset.x
    const titleFont = '700 14px system-ui'
    const detailFont = data.tone === 'model' ? '12px monospace' : '12px system-ui'
    const titleWidth = inner - (data.tone === 'unknown' ? 20 : 0) - (data.number ? 20 : 0)
    const padding = place === 'flow' ? (data.terminal ? 8 : 18) : dense ? 24 : 28
    const minimum = place === 'flow' && data.tone === 'read' ? 46 : 0
    const text = wrappedLines(data.compactTitle ?? data.title, titleWidth, titleFont) * 22 +
      (data.detail && shape !== 'decision' ? 4 + data.detail.split('\n').reduce((sum, line) => sum + wrappedLines(line, inner, detailFont), 0) * 18 : 0)
    let height = data.fields ? 48 + (data.fields.length + Number(!!data.moreFields)) * 26 + (data.drafts?.length ?? 0) * 36 :
      Math.max(minimum, padding + text) + inset.top + inset.bottom
    if (shape === 'decision') ({ width, height } = decisionSize(text))
    graph.setNode(id, { width, height })
    // Controlled node updates must carry their handle geometry into React Flow.
    return { id, type: 'card', width, height, position: { x: 0, y: 0 }, data, handles: [
      { type: 'target', position: Position.Top, x: width / 2, y: 0, width: 0, height: 0 },
      { type: 'source', position: Position.Bottom, x: width / 2, y: height, width: 0, height: 0 },
    ] }
  })
  if (arrange) {
    arrange(nodes, edges)
  } else if (place === 'flow' && layOutSpine(nodes, edges, rowGap)) {
    // The simple path has already been laid out.
  } else if (edges.length) {
    const levels = new Map<string, number>()
    if (focus) {
      levels.set(focus, 0)
      nodes.filter(node => node.id !== focus).forEach((node, index) => levels.set(node.id, index % 2 ? 1 : -1))
    }
    const routeEnds = (edge: DiagramEdge) => (levels.get(edge.source) ?? 0) > (levels.get(edge.target) ?? 0)
      ? [edge.target, edge.source] as const : [edge.source, edge.target] as const
    edges.forEach(edge => {
      const [from, to] = routeEnds(edge)
      graph.setEdge(from, to, {
        weight: focus && (from === focus || to === focus) ? 8 : 1,
        ...(edge.label && { width: edge.data?.cardinality ? 40 : Math.max(24, String(edge.label).length * 7 + 12), height: 18 }),
      }, edge.id)
    })
    dagre.layout(graph)
    nodes.forEach(node => {
      const shape = graph.node(node.id)
      node.position = { x: shape.x - shape.width / 2, y: shape.y - shape.height / 2 }
    })
    edges.forEach(edge => {
      const [from, to] = routeEnds(edge)
      const route = graph.edge(from, to, edge.id) as { points: Point[]; x?: number; y?: number }
      edge.data = { ...edge.data, points: from === edge.source ? route.points : route.points.toReversed(), x: route.x, y: route.y }
    })
  } else {
    const columns = Math.min(4, Math.ceil(Math.sqrt(nodes.length)))
    let y = 0
    for (let first = 0; first < nodes.length; first += columns) {
      const row = nodes.slice(first, first + columns)
      row.forEach((node, index) => { node.position = { x: index * (node.width! + nodeGap), y } })
      y += Math.max(...row.map(node => node.height!)) + nodeGap
    }
  }
  const left = Math.min(0, ...nodes.map(node => node.position.x), ...edges.flatMap(edge => edge.data?.points.map(point => point.x) ?? []))
  const right = Math.max(0, ...nodes.map(node => node.position.x + node.width!), ...edges.flatMap(edge => edge.data?.points.map(point => point.x) ?? []))
  const bottom = Math.max(0, ...nodes.map(node => node.position.y + node.height!))
  const fit = (width: number) => Math.min(1, (width - 24) / Math.max(1, right - left))
  const compact = nodes.length <= 18 || place === 'system'
  return {
    nodes, edges,
    ...(place === 'flow' && compact && { scrollHeight: (width: number) => Math.ceil(bottom * Math.max(0.25, fit(width)) + 65) }),
    initial(width, height = 540) {
      if (initialFocus) {
        const zoom = Math.max(0.8, Math.min(fit(width), (height - 32) / Math.max(1, bottom)))
        const hub = nodes.find(node => node.id === initialFocus)!
        const hubX = hub.position.x + hub.width! / 2
        const hubY = hub.position.y + hub.height! / 2
        const x = right - left <= (width - 24) / zoom
          ? Math.max(12 - left * zoom, Math.min(width / 2 - hubX * zoom, width - 12 - right * zoom))
          : width / 2 - hubX * zoom
        const y = bottom <= (height - 32) / zoom
          ? Math.max(16, Math.min(height / 2 - hubY * zoom - (place === 'database' ? 20 : 0), height - 16 - bottom * zoom))
          : height / 2 - hubY * zoom
        return { x, y, zoom }
      }
      const top = nodes.reduce<DiagramNode | undefined>((best, node) => !best || node.position.y < best.position.y ? node : best, undefined)
      const zoom = compact ? Math.max(place === 'flow' || place === 'system' ? 0.25 : 0.62, fit(width)) : width < 340 ? 0.9 : 1
      const row = top && !edges.length && nodes.filter(node => node.position.y === top.position.y)
      const center = top ? width / 2 - (top.position.x + (top.width ?? 0) / 2) * zoom : 0
      const x = compact ? Math.max(12 - left * zoom, Math.min(center, width - 12 - right * zoom))
        : row && row.length > 1 ? 24 : center
      return { x, y: 32 - (top?.position.y ?? 0) * zoom, zoom }
    },
  }
}

function wire(source: string, target: string, label: string | undefined, id: number, dotted = false): DiagramEdge {
  return { id: String(id), source, target, label, type: 'routed',
    markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--wire)' },
    style: { stroke: 'var(--wire)', strokeDasharray: dotted ? '2 5' : undefined },
    labelStyle: { fill: 'var(--ink)', fontSize: 12 }, labelBgStyle: { fill: 'var(--surface)' },
  }
}

function layOutSpine(nodes: DiagramNode[], edges: DiagramEdge[], gap: number) {
  const first = nodes[0]
  if (!first) return false
  const spine = [first]
  const index = new Map(nodes.map(node => [node.id, node]))
  const branches = new Map<string, DiagramEdge[]>()
  for (const edge of edges) {
    const outgoing = branches.get(edge.source) ?? []
    outgoing.push(edge)
    branches.set(edge.source, outgoing)
  }
  const side = new Set(nodes.filter(node => node.data.terminal).map(node => node.id))
  while (spine.length <= nodes.length) {
    const next = (branches.get(spine.at(-1)!.id) ?? []).filter(edge => !side.has(edge.target))
    if (!next.length) break
    if (next.length > 1 || spine.some(node => node.id === next[0].target)) return false
    spine.push(index.get(next[0].target)!)
  }
  if (spine.length + side.size !== nodes.length) return false
  const rows: DiagramNode[][] = []
  for (const node of spine) {
    const previous = rows.at(-1)
    if (node.data.tone === 'write' && node.data.transaction && previous && previous.length < 3 &&
      previous.every(item => item.data.tone === 'write' && item.data.transaction === node.data.transaction) &&
      branches.get(previous.at(-1)!.id)?.length === 1) previous.push(node)
    else rows.push([node])
  }
  let y = 0
  let previousRow: DiagramNode[] = []
  for (const [rowIndex, row] of rows.entries()) {
    const columnGap = 48
    const rowWidth = row.reduce((sum, node) => sum + node.width! + columnGap, -columnGap)
    let x = (first.width! - rowWidth) / 2
    if (row.length > 1 && side.size) x += first.width! / 3
    if (row.length > 1) y += 34
    if (row[0].data.tone === 'transaction' && previousRow.length) y += 18
    if (previousRow.length > 1 && row[0].data.tone === 'finish') {
      const lastWrite = previousRow.at(-1)!
      x = lastWrite.position.x + (lastWrite.width! - row[0].width!) / 2
      y += 37
    }
    let rowHeight = 0
    for (const node of row) {
      node.position = { x, y }
      const outgoing = branches.get(node.id) ?? []
      const exits = outgoing.filter(edge => side.has(edge.target))
      let sideY = exits.length ? y + (node.height! - index.get(exits[0].target)!.height!) / 2 : y
      for (const edge of exits) {
        const target = index.get(edge.target)!
        target.position = { x: x + node.width! + 122, y: sideY }
        sideY += target.height! + 12
      }
      rowHeight = Math.max(rowHeight, node.height!, sideY - y - 12)
      x += node.width! + columnGap
    }
    const current = row[0], next = rows[rowIndex + 1]?.[0]
    // The transaction title occupies the frame margin above its first member.
    const groupTitle = current.data.tone === 'transaction' && current.data.transaction && current.data.transaction === next?.data.transaction
    y += rowHeight + (groupTitle ? 0 : current.data.tone === 'entry' ? 19 : current.data.tone === 'read' ? 23 : gap)
    previousRow = row
  }
  for (const edge of edges) {
    const from = index.get(edge.source)!, to = index.get(edge.target)!
    const fx = from.position.x, fy = from.position.y, tx = to.position.x, ty = to.position.y
    if (side.has(to.id) || fy === ty) {
      const start = { x: fx + from.width!, y: fy + from.height! / 2 }, end = { x: tx, y: ty + to.height! / 2 }
      const mid = (start.x + end.x) / 2
      edge.data = { ...edge.data, points: [start, { x: mid, y: start.y }, { x: mid, y: end.y }, end], x: mid, y: Math.min(start.y, end.y) - 12 }
    } else {
      const start = { x: fx + from.width! / 2, y: fy + from.height! }, end = { x: tx + to.width! / 2, y: ty }
      const mid = (start.y + end.y) / 2
      edge.data = { ...edge.data, points: [start, { x: start.x, y: mid }, { x: end.x, y: mid }, end], x: start.x + 22, y: mid }
    }
  }
  return true
}

export function flowGraph(feature: Feature, main: boolean, dense: boolean, expanded: Set<string>) {
  const { steps, edges: links } = teachingFlow(feature, main, expanded)
  const cards: { id: string; data: Card }[] = steps.map((step, index) => ({
    id: step.id,
    data: { title: shortened(step.title, 150), detail: step.detail, number: index + 1, tone: step.kind, hasUnknown: step.hasUnknown,
      selection: !step.ids.length ? { kind: 'step-summary', id: step.id } : { kind: 'step', ids: step.ids } },
  }))
  const stepsById = new Map(steps.map(step => [step.id, step]))
  const sourceById = new Map(feature.nodes.map(node => [node.id, node]))
  const labelFor = (from: string, label?: string) => {
    if (label !== 'true' && label !== 'false') return label
    const guard = stepsById.get(from)?.guard, check = sourceById.get(from)
    if (!guard || !check) return label === 'true' ? 'yes' : 'no'
    const namesStop = !!branchCondition(check, guard.when)
    return (label === guard.when) === namesStop ? 'yes' : 'no'
  }
  const edges = links.map((edge, index) => wire(edge.from, edge.to, labelFor(edge.from, edge.label), index))
  if (main) for (const card of cards) {
    const incoming = links.filter(edge => edge.to === card.id)
    if (card.data.tone === 'stop' && incoming.length === 1 && incoming[0].label === 'catch' && !links.some(edge => edge.from === card.id)) {
      card.data.terminal = true
    }
  }
  for (const step of steps) {
    if (!step.guard || !step.ids.includes(step.guard.stop.id) || feature.edges.some(edge => edge.from === step.guard!.stop.id)) continue
    const id = 'exit:' + step.guard.stop.id
    cards.push({ id, data: { title: shortened(stopConsequence(feature, step.guard.stop), 110), tone: 'stop',
      terminal: true, selection: { kind: 'step', ids: [step.guard.stop.id] } } })
    edges.push(wire(step.id, id, labelFor(step.id, step.guard.when), edges.length))
  }
  for (const card of cards) {
    const source = sourceById.get(card.id) ?? (card.id.startsWith('exit:') ? sourceById.get(card.id.slice(5)) : undefined)
    if (!source) continue
    card.data.transaction = source.transactionKey ?? framesFor(feature, source).findLast(frame => frame.boundary === 'transaction')?.key
    if (!main || card.data.hasUnknown) continue
    const data = card.data
    const fullTitle = data.title
    if (data.tone === 'entry') {
      const form = feature.triggers.find(trigger => trigger.kind === 'action' || trigger.kind === 'formAction')
      data.compactTitle = form ? 'Submit ' + (form.label || 'form') : featureName(feature)
    }
    if (data.tone === 'transaction') data.compactTitle = 'Start transaction'
    if (data.tone === 'read' && source.model && !source.attempt && !source.via && !source.postgres &&
      ['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany'].includes(source.op ?? '')) {
      data.compactTitle = 'Read ' + source.model
    }
    if (data.tone === 'stop' && /^(?:permanentRedirect|redirect)\(/.test(source.text) && !feature.edges.some(edge => edge.from === source.id)) data.tone = 'finish'
    if (data.tone === 'write' && source.model && !source.attempt && !source.via && !source.postgres &&
      source.op && ['create', 'update', 'delete'].includes(source.op)) {
      data.compactTitle = source.op[0].toUpperCase() + source.op.slice(1) + ' ' + source.model
      const fields = source.query?.fields
      if (source.op !== 'delete' && fields?.length) data.detail = source.op === 'update' && fields.some(field => field.increment !== undefined)
        ? fields.reduce((text, field) => text.replace(source.model + '.' + field.name, field.name), fullTitle) : 'Set ' + list(fields.map(field => field.name))
    }
    if (data.tone === 'check' && edges.some(edge => edge.source === card.id && edge.target.startsWith('exit:'))) {
      data.detail = undefined
      const guard = stepsById.get(card.id)?.guard
      const continueWhen = guard && branchCondition(source, guard.when === 'true' ? 'false' : 'true')
      const condition = continueWhen ?? (guard && branchCondition(source, guard.when))
      if (guard && condition) {
        const question = condition.replace(/ includes an @ sign$/, ' contains @').replace(/ is (-?\d+(?:\.\d+)?) or less$/, ' ≤ $1')
        data.compactTitle = question[0].toUpperCase() + question.slice(1) + '?'
        // Only reverse the answers when the analyzer supplied a condition for continuing.
        for (const edge of edges) if (edge.source === card.id && (edge.label === 'yes' || edge.label === 'no')) {
          const stops = edge.target === 'exit:' + guard.stop.id
          edge.data = { points: [], answer: stops !== Boolean(continueWhen) ? 'Yes' : 'No' }
        }
      }
    }
    if (data.terminal && fullTitle.startsWith('Raises an error: ')) { data.compactTitle = 'Stop'; data.detail = fullTitle.slice('Raises an error: '.length) }
  }
  return { ...layout(cards, edges, dense, main ? 'flow' : 'map'), steps }
}

const usePhrase = (use: LinkUse) => [
  use.shows && use.saves ? 'shows and saves' : use.shows ? 'shows' : use.saves ? 'saves' : '',
  [use.mayShow && 'may show', use.maySave && 'may save'].filter(Boolean).join(', '),
].filter(Boolean).join(', ')

// The palette supplies the strokes. Labels name the effect and dashed lines mark possible effects.
const useColor = (use?: LinkUse) => !use ? 'var(--wire)' : use.shows && use.saves ? 'var(--flow-both)' : use.saves || use.maySave && !use.shows ? 'var(--flow-write)' : 'var(--flow-read)'

function systemWire(id: string, source: string, target: string, label: string | undefined, options: { dashed?: boolean; faded?: boolean; bold?: boolean; use?: LinkUse } = {}): DiagramEdge {
  const color = useColor(options.use)
  return { id, source, target, label, type: 'routed',
    markerEnd: { type: MarkerType.ArrowClosed, color },
    style: { stroke: color, strokeDasharray: options.dashed ? '7 5' : undefined, opacity: options.faded ? 0.18 : 1, strokeWidth: options.bold ? 2.6 : undefined },
    labelStyle: { fill: 'var(--ink)', fontSize: 12 }, labelBgStyle: { fill: 'var(--surface)' },
  }
}

const chunks = (ids: string[], most: number) => {
  const rows = Math.max(1, Math.ceil(ids.length / most)), size = Math.ceil(ids.length / rows)
  return Array.from({ length: rows }, (_, row) => ids.slice(row * size, (row + 1) * size)).filter(row => row.length)
}

/** Lays boxes out in centred rows with straight arrows, so a wide diagram wraps instead of shrinking. */
function inRows(rows: string[][]) {
  return (nodes: DiagramNode[], edges: DiagramEdge[]) => {
    const byId = new Map(nodes.map(node => [node.id, node]))
    const gapX = 28, gapY = 70
    const span = (row: string[]) => row.reduce((total, id) => total + byId.get(id)!.width! + gapX, -gapX)
    const widest = Math.max(0, ...rows.map(span))
    let y = 0
    for (const row of rows) {
      let x = (widest - span(row)) / 2
      for (const id of row) { const node = byId.get(id)!; node.position = { x, y }; x += node.width! + gapX }
      y += Math.max(...row.map(id => byId.get(id)!.height!)) + gapY
    }
    const pairs = new Map<string, DiagramEdge[]>()
    for (const edge of edges) {
      const key = [edge.source, edge.target].sort().join('\0')
      pairs.set(key, [...(pairs.get(key) ?? []), edge])
    }
    for (const edge of edges) {
      const from = byId.get(edge.source)!, to = byId.get(edge.target)!
      const together = pairs.get([edge.source, edge.target].sort().join('\0'))!
      // Arrows that join the same two boxes, in either direction, are drawn side by side.
      const shift = (together.indexOf(edge) - (together.length - 1) / 2) * 16
      const start = { x: from.position.x + from.width! / 2 + shift, y: from.position.y + from.height! }, end = { x: to.position.x + to.width! / 2 + shift, y: to.position.y }
      // Labels sit nearer the table, where lines from different pages are apart.
      const at = start.y > end.y ? 0.28 : 0.72 // upward arrows start at the lower box, so the label stays by it
      edge.data = { points: [start, end], x: start.x + (end.x - start.x) * at, y: start.y + (end.y - start.y) * at }
    }
  }
}

/** The whole app in one picture: areas of the app, the data they use and what is outside. `focus` is an area id. */
export function systemGraph(view: SystemView, focus: string, dense: boolean) {
  const cards: { id: string; data: Card }[] = [{ id: 'people', data: { title: view.mobile ? 'People using the app' : 'People using the site', terminal: true, selection: { kind: 'outside', id: 'people' } } }]
  const edges: DiagramEdge[] = []
  for (const area of view.areas) {
    cards.push({ id: area.id, data: {
      title: shortened(area.name, 60), hasUnknown: area.unknowns > 0,
      detail: [countOf(area.pages.length, view.mobile ? 'screen' : 'page'), countOf(area.featureIds.length, 'feature'), ...(area.unknowns ? [countOf(area.unknowns, 'unknown effect')] : [])].join(' · '),
      selection: { kind: 'group', id: area.id } } })
    if (area.id !== 'background') edges.push(systemWire('people:' + area.id, 'people', area.id, undefined, { faded: !focus || focus !== area.id }))
  }
  for (const group of view.groups) {
    cards.push({ id: 'group:' + group.id, data: {
      title: shortened(group.name, 60),
      detail: [...(group.tables.length > 1 ? [shortened(group.tables.join(', '), 70)] : []), ...(group.outdated ? ['name may be out of date'] : [])].join('\n') || undefined,
      selection: { kind: 'data-group', id: group.id } } })
  }
  for (const item of view.outside) {
    cards.push({ id: 'outside:' + item.id, data: { title: shortened(item.label, 60), detail: 'Not followed by Pabalu', selection: { kind: 'outside', id: item.id } } })
  }
  for (const link of view.areaLinks) {
    edges.push(systemWire('group:' + link.area + ':' + link.group, link.area, 'group:' + link.group, focus === link.area ? usePhrase(link.use) : undefined,
      { dashed: !link.use.shows && !link.use.saves, faded: !!focus && focus !== link.area, bold: !!focus && focus === link.area, use: link.use }))
  }
  for (const link of view.outsideLinks) {
    edges.push(systemWire('outside:' + link.area + ':' + link.outside, link.area, 'outside:' + link.outside, undefined, { dashed: true, faded: !!focus && focus !== link.area }))
  }
  // Moves between screens that sit in different areas.
  const areaOf = new Map(view.areas.flatMap(area => area.pages.map(page => [page.file, area.id] as const)))
  const moved = new Set<string>()
  for (const open of view.opens ?? []) {
    const from = areaOf.get(open.from), to = areaOf.get(open.to)
    if (!from || !to || from === to || moved.has(from + '\0' + to)) continue
    moved.add(from + '\0' + to)
    edges.push(systemWire('open:' + from + ':' + to, from, to, 'opens', { faded: !!focus && focus !== from }))
  }
  const areaIds = view.areas.map(area => area.id)
  const rows = [['people'], ...chunks(areaIds, 5), ...chunks(view.groups.map(group => 'group:' + group.id), 5), ...chunks(view.outside.map(item => 'outside:' + item.id), 5)]
  return layout(cards, edges, dense, 'system', undefined, undefined, inRows(rows))
}

/** Areas, the shared files their code goes through, and the data those files read and save. `focus` is an area id. */
export function structureGraph(view: StructureView, focus: string, dense: boolean, openFolder = '', changes: Change[] = []) {
  const cards: { id: string; data: Card }[] = []
  const edges: DiagramEdge[] = []
  for (const area of view.areas) {
    cards.push({ id: area.id, data: {
      title: shortened(area.name, 60), hasUnknown: area.unknowns > 0,
      detail: [countOf(area.pages.length, view.mobile ? 'screen' : 'page'), countOf(area.featureIds.length, 'feature'), ...(area.unknowns ? [countOf(area.unknowns, 'unknown effect')] : [])].join(' · '),
      selection: { kind: 'group', id: area.id } } })
  }
  const nodeOf = (path: string) => {
    const file = view.files.find(item => item.path === path)!
    return !view.grouped || file.folder === openFolder ? 'file:' + path : 'folder:' + file.folder
  }
  const middle: string[] = []
  const seen = new Set<string>()
  for (const file of view.files) {
    const id = nodeOf(file.path)
    if (seen.has(id)) continue
    seen.add(id)
    middle.push(id)
    if (id.startsWith('file:')) {
      cards.push({ id, data: { title: shortened(file.name, 60), hasUnknown: file.unknowns > 0,
        detail: [file.folder || '(project root)', ...(file.unknowns ? [countOf(file.unknowns, 'unknown effect')] : [])].join(' · '), selection: { kind: 'file', id: file.path } } })
    } else {
      const inside = view.files.filter(item => item.folder === file.folder)
      const unknowns = inside.reduce((total, item) => total + item.unknowns, 0)
      cards.push({ id, data: { title: shortened(file.folder || '(project root)', 60), hasUnknown: unknowns > 0,
        detail: [countOf(inside.length, 'file'), ...(unknowns ? [countOf(unknowns, 'unknown effect')] : [])].join(' · '), selection: { kind: 'folder', id: file.folder } } })
    }
  }
  for (const group of view.groups) {
    cards.push({ id: 'group:' + group.id, data: { title: shortened(group.name, 60),
      detail: [...(group.tables.length > 1 ? [shortened(group.tables.join(', '), 70)] : []), ...(group.outdated ? ['name may be out of date'] : [])].join('\n') || undefined,
      selection: { kind: 'data-group', id: group.id } } })
  }
  const focused = new Set(view.areaFiles.filter(link => link.area === focus).map(link => nodeOf(link.file)))
  const joined = new Set<string>()
  for (const link of view.areaFiles) {
    const target = nodeOf(link.file), key = link.area + '\0' + target
    if (joined.has(key)) continue
    joined.add(key)
    edges.push(systemWire('through:' + key, link.area, target, undefined, { faded: !!focus && focus !== link.area }))
  }
  const merged = new Map<string, { from: string; to: string; use: LinkUse }>()
  for (const link of view.fileData) {
    const from = nodeOf(link.from), key = from + '\0' + link.to
    const known = merged.get(key) ?? merged.set(key, { from, to: link.to, use: { shows: false, saves: false, mayShow: false, maySave: false } }).get(key)!
    for (const flag of ['shows', 'saves', 'mayShow', 'maySave'] as const) known.use[flag] ||= link.use[flag]
  }
  for (const link of merged.values()) {
    const faded = !!focus && !focused.has(link.from)
    edges.push(systemWire('data:' + link.from + ':' + link.to, link.from, 'group:' + link.to, !faded && focus ? usePhrase(link.use) : undefined,
      { dashed: !link.use.shows && !link.use.saves, faded, bold: !!focus && !faded, use: link.use }))
  }
  for (const link of view.areaData) {
    const faded = !!focus && focus !== link.from
    edges.push(systemWire('area-data:' + link.from + ':' + link.to, link.from, 'group:' + link.to, !faded && focus ? usePhrase(link.use) : undefined,
      { dashed: !link.use.shows && !link.use.saves, faded, bold: !!focus && !faded, use: link.use }))
  }
  // Plans that are not built yet.
  for (const change of changes.filter(drawn)) {
    const op = change.operation
    if (op.kind !== 'add_shared_file') continue
    const area = view.areas.find(item => item.pages.some(page => page.route === op.route))?.id ?? areaIdOf(op.route)
    if (!view.areas.some(item => item.id === area)) continue
    if (view.files.some(file => file.path === op.file)) {
      edges.push(systemWire('plan:' + change.id, area, nodeOf(op.file), 'goes through', { dashed: true }))
      continue
    }
    cards.push({ id: 'plan-file:' + change.id, data: { title: shortened(op.file.slice(op.file.lastIndexOf('/') + 1), 60), detail: 'Planned shared file · ' + op.file,
      planned: true, selection: { kind: 'plan', id: change.id } } })
    middle.push('plan-file:' + change.id)
    edges.push(systemWire('plan:' + change.id, area, 'plan-file:' + change.id, 'goes through', { dashed: true }))
  }
  const rows = [...chunks(view.areas.map(area => area.id), 5), ...chunks(middle, 5), ...chunks(view.groups.map(group => 'group:' + group.id), 5)]
  return layout(cards, edges, dense, 'system', undefined, undefined, inRows(rows))
}

/** Triggers, the jobs they start and the scripts the jobs run, as the workflow files say. It says nothing about whether a run passed. */
export function pipelineGraph(pipeline: Pipeline, dense: boolean, changes: Change[] = []) {
  const cards: { id: string; data: Card }[] = []
  const edges: DiagramEdge[] = []
  const top: string[] = [], middle: string[] = [], bottom: string[] = []
  const known = new Set(pipeline.scripts.map(script => script.name))
  const jobId = (file: string, id: string) => 'job:' + file + '#' + id
  const stepName = (step: { name?: string; uses?: string; run?: string }) => shortened(step.name ?? step.uses ?? step.run ?? 'step', 32)
  for (const workflow of pipeline.workflows) {
    if (!workflow.readable) {
      const id = 'workflow:' + workflow.file
      cards.push({ id, data: { title: shortened(workflow.name, 60), detail: 'could not be read', planned: true, selection: { kind: 'pipeline', id } } })
      middle.push(id)
      continue
    }
    const starters = workflow.jobs.filter(job => !job.needs.length)
    workflow.triggers.forEach((trigger, index) => {
      const id = 'trigger:' + workflow.file + ':' + index
      cards.push({ id, data: { title: shortened(trigger.label, 60), detail: workflow.name, selection: { kind: 'pipeline', id } } })
      top.push(id)
      for (const job of starters) edges.push(systemWire('starts:' + id + ':' + job.id, id, jobId(workflow.file, job.id), 'starts'))
    })
    for (const job of workflow.jobs) {
      const id = jobId(workflow.file, job.id)
      const shown = job.steps.slice(0, 8).map(stepName).join(' \u2192 ') + (job.steps.length > 8 ? ' \u2192 +' + (job.steps.length - 8) + ' more' : '')
      const run = [...new Set(job.steps.flatMap(step => step.scripts))]
      const missing = run.filter(name => !known.has(name))
      cards.push({ id, data: { title: shortened(job.name, 60), hasUnknown: missing.length > 0, selection: { kind: 'pipeline', id },
        detail: [[job.runsOn.join(', '), job.timeoutMinutes ? job.timeoutMinutes + ' min' : '', job.matrix ? 'matrix' : '', countOf(job.steps.length, 'step')].filter(Boolean).join(' \u00b7 '),
          shown, ...missing.map(name => 'runs ' + name + ', which is not in package.json')].filter(Boolean).join('\n') } })
      middle.push(id)
      for (const need of job.needs) edges.push(systemWire('after:' + id + ':' + need, jobId(workflow.file, need), id, 'after'))
      for (const name of run.filter(item => known.has(item))) edges.push(systemWire('runs:' + id + ':' + name, id, 'script:' + name, 'runs'))
    }
  }
  if (!pipeline.workflows.length) {
    cards.push({ id: 'workflow:none', data: { title: 'CI', detail: 'No CI workflow found in config', planned: true, selection: { kind: 'pipeline', id: 'workflow:none' } } })
    middle.push('workflow:none')
  }
  pipeline.schedules.filter(item => item.source !== 'workflow').forEach((item, index) => {
    const id = 'schedule:' + index
    cards.push({ id, data: { title: shortened(item.label, 60), detail: [item.source, item.target].filter(Boolean).join(' \u00b7 '), selection: { kind: 'pipeline', id } } })
    top.push(id)
  })
  for (const script of pipeline.scripts) {
    const id = 'script:' + script.name
    cards.push({ id, data: { title: shortened(script.name, 60), selection: { kind: 'pipeline', id },
      detail: [script.runBy.length ? 'run by ' + countOf(script.runBy.length, 'step') : 'not run by CI', shortened(script.command, 50)].filter(Boolean).join('\n') } })
    bottom.push(id)
  }
  const planned = changes.filter(drawn)
  for (const change of planned) {
    const op = change.operation
    if (op.kind !== 'add_script') continue
    cards.push({ id: 'plan-script:' + change.id, data: { title: shortened(op.name, 60), detail: 'Planned script', planned: true, selection: { kind: 'plan', id: change.id } } })
    bottom.push('plan-script:' + change.id)
  }
  for (const change of planned) {
    const op = change.operation
    if (op.kind !== 'add_ci_step') continue
    const id = 'plan-ci:' + change.id
    cards.push({ id, data: { title: shortened('CI step: ' + op.script, 60), detail: 'Planned CI step', planned: true, selection: { kind: 'plan', id: change.id } } })
    middle.push(id)
    const target = known.has(op.script) ? 'script:' + op.script : planned.find(item => item.operation.kind === 'add_script' && item.operation.name === op.script)
    const to = typeof target === 'string' ? target : target ? 'plan-script:' + target.id : undefined
    if (to) edges.push(systemWire('would:' + change.id, id, to, 'would run', { dashed: true }))
  }
  const rows = [...chunks(top, 5), ...chunks(middle, 5), ...chunks(bottom, 5)]
  return layout(cards, edges, dense, 'system', undefined, undefined, inRows(rows))
}

const stackLabels: Record<string, string> = { nextjs: 'Next.js', prisma: 'Prisma', supabase: 'Supabase', pg: 'PostgreSQL client', neon: 'Neon', drizzle: 'Drizzle', firestore: 'Firestore', mongodb: 'MongoDB', laravel: 'Laravel' }
const seenIn = (evidence: { file: string }[]) => 'seen in ' + [...new Set(evidence.map(item => item.file))].slice(0, 2).join(', ')

/** Where the app is set up to run and what it connects to, as the config files and code say. It says nothing about what is deployed. */
export function infrastructureGraph(infra: Infrastructure, dense: boolean, changes: Change[] = [], stack: string[] = []) {
  const cards: { id: string; data: Card }[] = []
  const edges: DiagramEdge[] = []
  // A box whose variables are listed but not read, or read but not listed, gets the warning.
  const check = (id: string, detail: string | undefined) => {
    const odd = variablesFor(infra, id)
    const unread = odd.filter(variable => variable.listed && !variable.read).length, unlisted = odd.filter(variable => variable.read && !variable.listed).length
    const notes = [...(unread ? [countOf(unread, 'variable') + ' listed but not read'] : []), ...(unlisted ? [countOf(unlisted, 'variable') + ' read but not listed'] : [])]
    return { hasUnknown: notes.length > 0, detail: [detail, ...notes].filter(Boolean).join('\n') || undefined }
  }
  cards.push({ id: 'browser', data: { title: 'Browser', terminal: true, selection: { kind: 'infra', id: 'browser' } } })
  const hosting = infra.hosting.length ? infra.hosting : [undefined]
  for (const item of hosting) {
    const id = item ? 'hosting:' + item.id : 'hosting:none'
    cards.push({ id, data: item ? { title: item.label, detail: seenIn(item.evidence), selection: { kind: 'infra', id } }
      : { title: 'Hosting', detail: 'not found in config', planned: true, selection: { kind: 'infra', id } } })
    edges.push(systemWire('request:' + id, 'browser', id, 'requests'), systemWire('run:' + id, id, 'app', 'runs'))
  }
  const matcherText = infra.middleware ? 'Middleware: ' + infra.middleware.file + ' (' + (infra.middleware.matcher ? 'matcher: ' + infra.middleware.matcher.join(', ') : 'matcher not read') + ')' : undefined
  const app = check('app', undefined)
  cards.push({ id: 'app', data: { title: 'App', detail: [stack.map(id => stackLabels[id] ?? id).join(', '), matcherText, app.detail].filter(Boolean).join('\n') || undefined,
    hasUnknown: app.hasUnknown, selection: { kind: 'infra', id: 'app' } } })
  const lower: string[] = []
  const databases = infra.database.length ? infra.database : [undefined]
  for (const [index, item] of databases.entries()) {
    const id = item ? 'database:' + item.id : 'database:none'
    // The database variables belong to every database box, so only the first one carries their warning.
    cards.push({ id, data: item ? { title: item.label, ...(index === 0 ? check(id, seenIn(item.evidence)) : { detail: seenIn(item.evidence) }), selection: { kind: 'infra', id } }
      : { title: 'Database', detail: 'not found in config', planned: true, selection: { kind: 'infra', id } } })
    lower.push(id)
    edges.push(systemWire('uses:' + id, 'app', id, 'reads and saves'))
  }
  // A service that is also a database found from files is drawn once, as the database.
  for (const item of infra.services.filter(service => !infra.database.some(database => database.id === service.id))) {
    const id = 'service:' + item.id
    cards.push({ id, data: { title: item.label, ...check(id, seenIn(item.evidence)), selection: { kind: 'infra', id } } })
    lower.push(id)
    edges.push(systemWire('uses:' + id, 'app', id, 'uses'))
  }
  for (const change of changes.filter(drawn)) {
    const op = change.operation
    if (op.kind !== 'add_service') continue
    const id = 'plan-service:' + change.id
    cards.push({ id, data: { title: shortened(op.name, 60), detail: 'Planned service', planned: true, selection: { kind: 'plan', id: change.id } } })
    lower.push(id)
    edges.push(systemWire('planned:' + change.id, 'app', id, 'planned', { dashed: true }))
  }
  const rows = [['browser'], ...chunks(cards.filter(card => card.id.startsWith('hosting:')).map(card => card.id), 5), ['app'], ...chunks(lower, 5)]
  return layout(cards, edges, dense, 'system', undefined, undefined, inRows(rows))
}

const kindUse = (kind: FlowKind): LinkUse => ({
  shows: kind === 'shown' || kind === 'read', saves: kind === 'saves', mayShow: kind === 'mayShow', maySave: kind === 'maySave',
})

/** One page: who triggers it, the data it shows and saves, and what it calls outside. */
export function pageFlowGraph(flow: PageFlow, dense: boolean, changes: Change[] = []) {
  const key = 'page:' + flow.page.file
  const cards: { id: string; data: Card }[] = [
    { id: 'person', data: { title: 'Person', terminal: true, selection: { kind: 'outside', id: 'people' } } },
    { id: key, data: { title: shortened(flow.page.route, 105), hasUnknown: flow.unknowns > 0,
      detail: (flow.mobile ? 'Screen' : 'Page') + (flow.unknowns ? ' · ' + countOf(flow.unknowns, 'unknown effect') : ''), selection: { kind: 'page', id: flow.page.file } } },
  ]
  const edges: DiagramEdge[] = []
  const lower: string[] = []
  const storeId = (id: string) => (flow.grouped ? 'group:' : 'model:') + id
  for (const store of flow.stores) {
    cards.push({ id: storeId(store.id), data: flow.grouped
      ? { title: shortened(store.label, 60), detail: shortened(store.tables.join(', '), 70), selection: { kind: 'data-group', id: store.id } }
      : { title: shortened(store.label, 105), detail: 'Data', selection: { kind: 'model', id: store.id } } })
    lower.push(storeId(store.id))
  }
  for (const item of flow.outside) {
    cards.push({ id: 'outside:' + item.id, data: { title: shortened(item.label, 60),
      detail: item.kind === 'package' ? 'Package Pabalu cannot see inside' : 'Not followed by Pabalu', selection: { kind: 'outside', id: item.id } } })
    lower.push('outside:' + item.id)
    edges.push(systemWire('call:' + item.id, key, 'outside:' + item.id, 'calls', { dashed: true }))
  }
  for (const entry of flow.entries) edges.push(systemWire('entry:' + entry.featureId, 'person', key, (flow.mobile ? 'taps ' : 'submits ') + entry.name))
  if (flow.arrows.some(arrow => arrow.kind === 'shown')) edges.push(systemWire('shown', key, 'person', 'shown to the person'))
  for (const arrow of flow.arrows) {
    const toPage = arrow.kind !== 'saves' && arrow.kind !== 'maySave'
    edges.push(systemWire('arrow:' + arrow.store + ':' + arrow.kind + ':' + arrow.featureIds.join(','), toPage ? storeId(arrow.store) : key, toPage ? key : storeId(arrow.store), arrow.label,
      { dashed: arrow.kind === 'maySave' || arrow.kind === 'mayShow', use: kindUse(arrow.kind) }))
  }
  for (const screen of flow.opens ?? []) {
    cards.push({ id: 'page:' + screen.file, data: { title: shortened(screen.route, 105), detail: 'Screen', selection: { kind: 'page', id: screen.file } } })
    lower.push('page:' + screen.file)
    edges.push(systemWire('open:' + screen.file, key, 'page:' + screen.file, 'opens'))
  }
  // Plans that are not built yet.
  for (const change of changes.filter(drawn)) {
    const op = change.operation
    if (op.kind === 'add_outside_call' && op.route === flow.page.route) {
      cards.push({ id: 'plan-call:' + change.id, data: { title: shortened(op.service, 60), detail: 'Planned outside call', planned: true, selection: { kind: 'plan', id: change.id } } })
      lower.push('plan-call:' + change.id)
      edges.push(systemWire('plan:' + change.id, key, 'plan-call:' + change.id, 'calls', { dashed: true }))
    } else if (op.kind === 'connect_page' && op.route === flow.page.route && !flow.grouped) {
      if (!cards.some(card => card.id === 'model:' + op.table)) {
        const made = changes.find(item => drawn(item) && item.operation.kind === 'add_table' && item.operation.table === op.table)
        cards.push({ id: 'model:' + op.table, data: made
          ? { title: shortened(op.table, 105), detail: 'Planned table', planned: true, connectable: true, selection: { kind: 'plan', id: made.id } }
          : { title: shortened(op.table, 105), detail: 'Data', selection: { kind: 'model', id: op.table } } })
        lower.push('model:' + op.table)
      }
      edges.push(systemWire('plan:' + change.id, key, 'model:' + op.table, op.use === 'shows_and_saves' ? 'shows and saves' : op.use, { dashed: true }))
    }
  }
  return layout(cards, edges, dense, 'system', undefined, undefined, inRows([['person'], [key], ...chunks(lower, 5)]))
}

/** One area opened up: its pages, the tables they show or save, and planned pages. */
export function areaGraph(view: SystemView, areaId: string, dense: boolean, changes: Change[] = []) {
  const area = view.areas.find(item => item.id === areaId)
  const cards: { id: string; data: Card }[] = []
  const edges: DiagramEdge[] = []
  if (!area) return layout(cards, edges, dense, 'map')
  const pageIds = new Map(area.pages.map(page => [page.route, 'page:' + page.file]))
  for (const page of area.pages) {
    const unknowns = view.pageUnknowns[page.file] ?? 0
    cards.push({ id: 'page:' + page.file, data: { title: shortened(page.route, 105), hasUnknown: unknowns > 0,
      detail: (view.mobile ? 'Screen' : 'Page') + (page.deepLinks ? ' · link ' + page.deepLinks.join(', ') : '') + (unknowns ? ' · ' + countOf(unknowns, 'unknown effect') : ''), selection: { kind: 'page', id: page.file } } })
  }
  for (const open of view.opens ?? []) {
    if (cards.some(card => card.id === 'page:' + open.from) && cards.some(card => card.id === 'page:' + open.to)) {
      edges.push(systemWire('open:' + open.from + ':' + open.to, 'page:' + open.from, 'page:' + open.to, 'opens'))
    }
  }
  const links = view.pageLinks.filter(link => link.area === areaId)
  if (links.some(link => link.page === '')) {
    cards.push({ id: 'entries', data: { title: 'Entry points with no page', detail: 'API handlers and background work', selection: { kind: 'group', id: areaId } } })
  }
  const tables = new Set<string>()
  const addTable = (table: string) => {
    if (tables.has(table)) return
    tables.add(table)
    cards.push({ id: 'model:' + table, data: { title: shortened(table, 105), detail: 'Data', selection: { kind: 'model', id: table } } })
  }
  for (const link of [...links].sort((a, b) => a.table.localeCompare(b.table))) {
    addTable(link.table)
    edges.push(systemWire('link:' + link.page + ':' + link.table, link.page ? 'page:' + link.page : 'entries', 'model:' + link.table, usePhrase(link.use),
      { dashed: !link.use.shows && !link.use.saves, use: link.use }))
  }
  // Plans that are not built yet.
  const waiting = changes.filter(drawn)
  for (const change of waiting) {
    const op = change.operation
    if (op.kind !== 'add_page' || pageIds.has(op.route) || areaIdOf(op.route) !== areaId) continue
    pageIds.set(op.route, 'plan-page:' + op.route)
    cards.push({ id: 'plan-page:' + op.route, data: { title: shortened(op.route, 105), detail: 'Planned page', planned: true, connectable: true,
      selection: { kind: 'plan', id: change.id } } })
  }
  for (const change of waiting) {
    const op = change.operation
    if (op.kind !== 'add_table' || tables.has(op.table)) continue
    tables.add(op.table)
    cards.push({ id: 'model:' + op.table, data: { title: shortened(op.table, 105), detail: 'Planned table', planned: true, selection: { kind: 'plan', id: change.id } } })
  }
  const calls: string[] = []
  for (const change of waiting) {
    const op = change.operation
    const from = op.kind === 'add_outside_call' ? pageIds.get(op.route) : undefined
    if (op.kind !== 'add_outside_call' || !from) continue
    cards.push({ id: 'plan-call:' + change.id, data: { title: shortened(op.service, 60), detail: 'Planned outside call', planned: true, selection: { kind: 'plan', id: change.id } } })
    calls.push('plan-call:' + change.id)
    edges.push(systemWire('plan-call-edge:' + change.id, from, 'plan-call:' + change.id, 'calls', { dashed: true }))
  }
  for (const change of waiting) {
    const op = change.operation
    const source = op.kind === 'connect_page' ? pageIds.get(op.route) : undefined
    if (op.kind !== 'connect_page' || !source) continue
    addTable(op.table)
    edges.push(systemWire('plan:' + change.id, source, 'model:' + op.table, op.use === 'shows_and_saves' ? 'shows and saves' : op.use,
      { dashed: true, use: { shows: op.use !== 'saves', saves: op.use !== 'shows', mayShow: false, maySave: false } }))
  }
  const top = cards.filter(card => card.id.startsWith('page:') || card.id.startsWith('plan-page:') || card.id === 'entries').map(card => card.id)
  const rows = [...chunks(top, 5), ...chunks(cards.filter(card => card.id.startsWith('model:')).map(card => card.id), 5), ...chunks(calls, 5)]
  return layout(cards, edges, dense, 'system', undefined, undefined, inRows(rows))
}

function databaseNeighbors(facts: ProjectFacts) {
  const neighbors = new Map(facts.models.map(model => [model.name, new Set<string>()]))
  for (const { from, to } of [...facts.declaredRelations, ...facts.possibleRelations]) {
    if (from === to || !neighbors.has(from) || !neighbors.has(to)) continue
    neighbors.get(from)!.add(to)
    neighbors.get(to)!.add(from)
  }
  return neighbors
}

export function databaseHub(facts: ProjectFacts) {
  const neighbors = databaseNeighbors(facts)
  let hub = ''
  let highest = 0
  for (const [name, connected] of neighbors) {
    if (connected.size > highest) { hub = name; highest = connected.size }
  }
  return hub
}

export function databaseGraph(facts: ProjectFacts, dense: boolean, expanded = new Set<string>(), focus = '') {
  const models = new Map(facts.models.map(model => [model.name, model]))
  const modelNames = new Set(models.keys())
  const neighbors = focus ? databaseNeighbors(facts) : undefined
  const nearby = neighbors?.get(focus)
  const connections = nearby ? [...nearby].sort((a, b) => neighbors!.get(b)!.size - neighbors!.get(a)!.size || a.localeCompare(b)) : []
  const names = nearby ? new Set([focus, ...connections.slice(0, 4)]) : modelNames
  const cards = facts.models.filter(model => names.has(model.name)).map(model => {
    const fields = model.fields.length <= 7 ? model.fields : model.fields.toSorted((a, b) => fieldRank(a) - fieldRank(b))
    const shown = expanded.has(model.name) || fields.length <= 7 ? fields : fields.slice(0, Math.max(4, fields.filter(field => fieldRank(field) < 2).length))
    const detail = shown.map(field => (field.key ? 'Key ' : '') + field.name + '  ' + field.type + (field.list ? '[]' : field.optional ? '?' : ''))
    if (shown.length < fields.length) detail.push('+' + countOf(fields.length - shown.length, 'field'))
    return { id: model.name, data: { title: model.name, detail: detail.join('\n'), tone: 'model',
      fields: shown.map(field => ({ name: field.name, type: field.type + (field.list ? '[]' : field.optional ? '?' : ''), key: field.key, ...(field.ai && { ai: true }) })),
      moreFields: fields.length - shown.length,
      selection: { kind: 'model' as const, id: model.name } } }
  })
  function fieldRank(field: ProjectFacts['models'][number]['fields'][number]) {
    return field.key || field.name === 'id' ? 0 : field.foreignKey || modelNames.has(field.type) ? 1 : 2
  }
  const edges = [
    ...facts.declaredRelations.filter(relation => names.has(relation.from) && names.has(relation.to)).map((relation, id) => {
      const owner = models.get(relation.from)?.fields.find(field => field.name === relation.field)
      const inverse = models.get(relation.to)?.fields
        .filter(field => field.type === relation.from && !(relation.from === relation.to && field.name === relation.field))
      const many = inverse?.length === 1 ? inverse[0].list : undefined
      // SQL has no back-reference field. An unkeyed link column can repeat.
      const repeats = owner?.file.endsWith('.sql') && !owner.key
      const from = repeats ? '0..*' : many === undefined ? '?' : many ? '0..*' : '0..1'
      const to = owner === undefined ? '?' : owner.optional ? '0..1' : '1'
      const edge = wire(relation.from, relation.to, relation.field + '  ' + from + ' → ' + to, id)
      edge.data = { points: [], cardinality: [from, to] }
      return edge
    }),
    ...facts.possibleRelations.filter(relation => names.has(relation.from) && names.has(relation.to)).map((relation, id) => {
      const edge = wire(relation.from, relation.to, relation.ai ? 'AI-read link' : 'Possible link', facts.declaredRelations.length + id, true)
      return relation.ai ? { ...edge, className: [edge.className, 'edge-ai'].filter(Boolean).join(' '), style: { ...edge.style, strokeDasharray: '2 4' } } : edge
    }),
  ]
  return { ...layout(cards, edges, dense, 'database', nearby ? focus : undefined, nearby ? focus : databaseHub(facts)), focus: nearby ? focus : undefined, hiddenNeighbors: Math.max(0, connections.length - 4) }
}
