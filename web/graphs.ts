import dagre, { type Point } from '@dagrejs/dagre'
import type { Edge, Node, Viewport } from '@xyflow/react'
import { MarkerType } from '@xyflow/react'
import { humanName, stepHeadline, stopDetail } from '../src/explain/index.js'
import type { Feature, FlowNode, ProjectFacts } from '../src/shared/index.js'

export type Selection =
  | { kind: 'step'; ids: string[] }
  | { kind: 'feature' | 'model' | 'group' | 'page'; id: string }

type Card = { title: string; detail?: string; tone?: string; selection: Selection; activate?: (selection: Selection) => void; reveal?: () => void }
export type DiagramNode = Node<Card, 'card'>
export type DiagramEdge = Edge<{ points: Point[]; x?: number; y?: number }, 'routed'>
export type Graph = { nodes: DiagramNode[]; edges: DiagramEdge[]; initial(width: number): Viewport }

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

function layout(cards: { id: string; data: Card }[], edges: DiagramEdge[], dense: boolean): Graph {
  const graph = new dagre.graphlib.Graph({ multigraph: true })
  const nodeGap = dense ? 28 : 40
  const rowGap = dense ? 44 : 62
  graph.setGraph({ rankdir: 'TB', nodesep: nodeGap, ranksep: rowGap, marginx: 0, marginy: 0 })
  const nodes: DiagramNode[] = cards.map(({ id, data }) => {
    const width = dense ? 208 : 248
    const inner = width - 30
    const titleFont = '700 14px system-ui'
    const detailFont = data.tone === 'check' ? '12px monospace' : '12px system-ui'
    const titleWidth = inner - (data.tone === 'unknown' ? 20 : 0)
    const height = (dense ? 24 : 28) + wrappedLines(data.title, titleWidth, titleFont) * 22 +
      (data.detail ? 4 + wrappedLines(data.detail, inner, detailFont) * 18 : 0)
    graph.setNode(id, { width, height })
    return { id, type: 'card', width, height, position: { x: 0, y: 0 }, data }
  })
  if (edges.length) {
    edges.forEach(edge => {
      graph.setEdge(edge.source, edge.target, edge.label ? { width: 116, height: 18 } : {}, edge.id)
    })
    dagre.layout(graph)
    nodes.forEach(node => {
      const shape = graph.node(node.id)
      node.position = { x: shape.x - shape.width / 2, y: shape.y - shape.height / 2 }
    })
    edges.forEach(edge => {
      const route = graph.edge(edge.source, edge.target, edge.id) as { points: Point[]; x?: number; y?: number }
      edge.data = { points: route.points, x: route.x, y: route.y }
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
  return {
    nodes, edges,
    initial(width) {
      const top = nodes.reduce<DiagramNode | undefined>((best, node) => !best || node.position.y < best.position.y ? node : best, undefined)
      const zoom = width < 340 ? 0.9 : 1
      const row = top && !edges.length && nodes.filter(node => node.position.y === top.position.y)
      const x = row && row.length > 1 ? 24 : top ? width / 2 - (top.position.x + (top.width ?? 0) / 2) * zoom : 0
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

const foldable = (node: FlowNode) => node.kind === 'read' || node.kind === 'external'

export function flowGraph(feature: Feature, main: boolean, dense: boolean, expanded: Set<string>) {
  const nodes = new Map(feature.nodes.map(node => [node.id, node]))
  const ins = new Map<string, Feature['edges']>(), outs = new Map<string, Feature['edges']>()
  for (const edge of feature.edges) {
    if (!ins.has(edge.to)) ins.set(edge.to, [])
    if (!outs.has(edge.from)) outs.set(edge.from, [])
    ins.get(edge.to)!.push(edge)
    outs.get(edge.from)!.push(edge)
  }
  const matched = new Map<string, string>()
  const cards: { id: string; data: Card }[] = []
  const seen = new Set<string>()
  for (const first of feature.nodes) {
    if (matched.has(first.id)) continue
    const run = [first]
    const visited = new Set([first.id])
    const signature = first.file + ':' + first.line + ':' + first.kind + ':' + first.text
    const repeated = main && foldable(first) && seen.has(signature)
    seen.add(signature)
    if (main && foldable(first) && !expanded.has(first.id)) {
      for (;;) {
        const edges = outs.get(run[run.length - 1].id) ?? []
        const edge = edges[0]
        if (edges.length !== 1 || edge.label || (ins.get(edge.to)?.length ?? 0) !== 1) break
        const next = nodes.get(edge.to)
        if (!next || !foldable(next) || matched.has(next.id) || expanded.has(next.id) || visited.has(next.id)) break
        run.push(next)
        visited.add(next.id)
        seen.add(next.file + ':' + next.line + ':' + next.kind + ':' + next.text)
      }
    }
    const ids = run.map(node => node.id)
    const compact = (run.length > 1 || repeated) && !expanded.has(first.id)
    ids.forEach(id => matched.set(id, first.id))
    const title = compact ? run.length > 1 ? run.length + ' supporting steps' : 'Repeated supporting step' : stepHeadline(feature, first)
    const detail = compact ? 'Select to see details'
      : first.kind === 'unknown' ? shortened(first.text, 105)
        : first.kind === 'check' ? shortened(first.text, 85)
          : first.kind === 'stop' && first.text !== 'return' && first.text !== 'complete' ? shortened(stopDetail(first), 85)
            : undefined
    cards.push({ id: first.id, data: { title: shortened(title, 105), detail, tone: first.kind, selection: { kind: 'step', ids } } })
  }
  const edgeKeys = new Set<string>()
  const edges = feature.edges.flatMap(edge => {
    const from = matched.get(edge.from), to = matched.get(edge.to)
    if (!from || !to || from === to) return []
    const key = JSON.stringify([from, to, edge.label])
    if (edgeKeys.has(key)) return []
    edgeKeys.add(key)
    return [wire(from, to, edge.label && shortened(edge.label, 28), edgeKeys.size)]
  })
  return layout(cards, edges, dense)
}

type Group = { label: string; pages: ProjectFacts['pages']; features: Set<string> }

export function mapGroups(facts: ProjectFacts) {
  const groups = new Map<string, Group>()
  const get = (label: string) => {
    if (!groups.has(label)) groups.set(label, { label, pages: [], features: new Set() })
    return groups.get(label)!
  }
  const routed = new Set<string>()
  for (const page of facts.pages) {
    const group = get('/' + (page.route.split('/').filter(Boolean)[0] ?? ''))
    group.pages.push(page)
    page.featureIds.forEach(id => { group.features.add(id); routed.add(id) })
  }
  for (const feature of facts.features) {
    if (routed.has(feature.id)) continue
    const route = feature.file.match(/^(?:src\/)?app\/((?:(?:\([^/]+\))\/)*)([^/]+)\//)?.[2]
    get(route ? '/' + route : 'Other features').features.add(feature.id)
  }
  return groups
}

export const mapPageSize = 12
export const overviewPageSize = 16

export function appGraph(facts: ProjectFacts, groups: Map<string, Group>, focus: string, pageIndex: number, dense: boolean) {
  const group = groups.get(focus)
  const cards: { id: string; data: Card }[] = []
  const edges: DiagramEdge[] = []
  if (!group) {
    for (const { label, pages, features } of [...groups.values()].slice(pageIndex * overviewPageSize, (pageIndex + 1) * overviewPageSize)) {
      cards.push({ id: label, data: { title: shortened(label, 105), detail: pages.length + ' pages · ' + features.size + ' features', selection: { kind: 'group', id: label } } })
    }
  } else {
    const selected = [...group.features].slice(pageIndex * mapPageSize, (pageIndex + 1) * mapPageSize)
    const models = new Set<string>()
    const shown = new Set(selected)
    for (const page of group.pages.filter(page => !page.featureIds.length ? pageIndex === 0 : page.featureIds.some(id => shown.has(id)))) {
      const id = 'page:' + page.file
      cards.push({ id, data: { title: shortened(page.route, 105), detail: 'Page', selection: { kind: 'page', id: page.file } } })
      page.featureIds.filter(id => shown.has(id)).forEach(feature => edges.push(wire(id, 'feature:' + feature, undefined, edges.length)))
    }
    for (const feature of facts.features.filter(feature => shown.has(feature.id))) {
      const id = 'feature:' + feature.id
      cards.push({ id, data: { title: shortened(humanName(feature.name), 105), detail: feature.unknowns.length ? feature.unknowns.length + ' unknown effects' : 'Feature', tone: feature.unknowns.length ? 'unknown' : undefined, selection: { kind: 'feature', id: feature.id } } })
      const writes = new Set(feature.writes.map(write => write.model))
      const reads = new Set(feature.reads)
      for (const model of new Set([...reads, ...writes])) {
        models.add(model)
        edges.push(wire(id, 'model:' + model, writes.has(model) ? reads.has(model) ? 'reads and writes' : 'writes' : 'reads', edges.length))
      }
    }
    for (const model of models) cards.push({ id: 'model:' + model, data: { title: shortened(model, 105), detail: 'Data', selection: { kind: 'model', id: model } } })
  }
  return layout(cards, edges, dense)
}

export function databaseGraph(facts: ProjectFacts, dense: boolean) {
  const cards = facts.models.map(model => ({
    id: model.name, data: { title: shortened(model.name, 105),
      detail: shortened(model.fields.slice(0, 3).map(field => field.name + ': ' + field.type).join(' · ') +
        (model.fields.length > 3 ? ' · +' + (model.fields.length - 3) + ' fields' : ''), 100),
      selection: { kind: 'model' as const, id: model.name } },
  }))
  const ids = new Set(cards.map(card => card.id))
  const edges = [
    ...facts.declaredRelations.filter(relation => ids.has(relation.from) && ids.has(relation.to)).map((relation, id) => wire(relation.from, relation.to, shortened(relation.field, 24), id)),
    ...facts.possibleRelations.filter(relation => ids.has(relation.from) && ids.has(relation.to)).map((relation, id) => wire(relation.from, relation.to, 'Possible link', facts.declaredRelations.length + id, true)),
  ]
  return layout(cards, edges, dense)
}
