import dagre, { type Point } from '@dagrejs/dagre'
import type { Edge, Node, Viewport } from '@xyflow/react'
import { MarkerType, Position } from '@xyflow/react'
import { branchCondition, countOf, featureName, stopConsequence } from '../src/explain/index.js'
import { teachingFlow, type TeachingStep } from '../src/explain/steps.js'
import type { Feature, ProjectFacts } from '../src/shared/index.js'

export type Selection =
  | { kind: 'step'; ids: string[] } | { kind: 'step-summary'; id: string }
  | { kind: 'feature' | 'model' | 'group' | 'page' | 'plan'; id: string }

type Card = { title: string; planned?: boolean; connectable?: boolean; movable?: boolean; detail?: string; tone?: string; number?: number; terminal?: boolean; hasUnknown?: boolean; selection: Selection; activate?: (selection: Selection) => void; reveal?: () => void }
export type DiagramNode = Node<Card, 'card'>
export type DiagramEdge = Edge<{ points: Point[]; x?: number; y?: number }, 'routed'>
export type Graph = { nodes: DiagramNode[]; edges: DiagramEdge[]; initial(width: number, height?: number): Viewport; scrollHeight?(width: number): number; steps?: TeachingStep[] }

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

export function layout(cards: { id: string; data: Card }[], edges: DiagramEdge[], dense: boolean, place: 'flow' | 'map' | 'database' = 'map', focus?: string, initialFocus = focus): Graph {
  const graph = new dagre.graphlib.Graph({ multigraph: true })
  const nodeGap = dense ? 28 : 40
  const rowGap = place === 'flow' || place === 'database' ? 40 : 55
  graph.setGraph({ rankdir: 'TB', nodesep: nodeGap, ranksep: rowGap, marginx: 0, marginy: 0 })
  const nodes: DiagramNode[] = cards.map(({ id, data }) => {
    const width = data.terminal ? 132 : place === 'database' ? 194 : place === 'map' ? 170 : dense ? 208 : 232
    const inner = width - 30
    const titleFont = '700 14px system-ui'
    const detailFont = data.tone === 'model' ? '12px monospace' : '12px system-ui'
    const titleWidth = inner - (data.tone === 'unknown' ? 20 : 0) - (data.number ? 20 : 0)
    const height = (dense ? 24 : 28) + wrappedLines(data.title, titleWidth, titleFont) * 22 +
      (data.detail ? 4 + data.detail.split('\n').reduce((sum, line) => sum + wrappedLines(line, inner, detailFont), 0) * 18 : 0)
    graph.setNode(id, { width, height })
    // Controlled node updates must carry their handle geometry into React Flow.
    return { id, type: 'card', width, height, position: { x: 0, y: 0 }, data, handles: [
      { type: 'target', position: Position.Top, x: width / 2, y: 0, width: 0, height: 0 },
      { type: 'source', position: Position.Bottom, x: width / 2, y: height, width: 0, height: 0 },
    ] }
  })
  if (place === 'flow' && layOutSpine(nodes, edges, rowGap)) {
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
        ...(edge.label && { width: Math.max(24, String(edge.label).length * 7 + 12), height: 18 }),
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
      edge.data = { points: from === edge.source ? route.points : route.points.toReversed(), x: route.x, y: route.y }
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
  const compact = nodes.length <= 18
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
          ? Math.max(16, Math.min(height / 2 - hubY * zoom, height - 16 - bottom * zoom))
          : height / 2 - hubY * zoom
        return { x, y, zoom }
      }
      const top = nodes.reduce<DiagramNode | undefined>((best, node) => !best || node.position.y < best.position.y ? node : best, undefined)
      const zoom = compact ? Math.max(place === 'flow' ? 0.25 : 0.62, fit(width)) : width < 340 ? 0.9 : 1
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
  let y = 0
  for (const node of spine) {
    const width = node.width!, height = node.height!
    node.position = { x: 0, y }
    let rowHeight = height
    let sideY = y
    for (const edge of branches.get(node.id) ?? []) {
      const target = index.get(edge.target)!
      const center = width / 2
      if (side.has(target.id)) {
        target.position = { x: width + 48, y: sideY }
        const centerY = sideY + target.height! / 2
        const startY = y + height / 2
        edge.data = { points: [{ x: width, y: startY }, { x: width + 24, y: startY }, { x: width + 24, y: centerY }, { x: target.position.x, y: centerY }],
          x: width + 24, y: Math.min(startY, centerY) - 13 }
        sideY += target.height! + 12
        rowHeight = Math.max(rowHeight, sideY - y - 12)
      } else {
        edge.data = { points: [{ x: center, y: y + height }, { x: center, y: 0 }], x: center + 20, y: y + height + 18 }
      }
    }
    y += rowHeight + gap
  }
  for (const edge of edges) if (!side.has(edge.target)) edge.data!.points[1].y = index.get(edge.target)!.position.y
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
  return { ...layout(cards, edges, dense, main ? 'flow' : 'map'), steps }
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
      cards.push({ id: label, data: { title: shortened(label, 105), detail: countOf(pages.length, 'page') + ' · ' + countOf(features.size, 'feature'), selection: { kind: 'group', id: label } } })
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
      cards.push({ id, data: { title: shortened(featureName(feature), 105), detail: feature.unknowns.length ? countOf(feature.unknowns.length, 'unknown effect') : 'Feature', tone: feature.unknowns.length ? 'unknown' : undefined, selection: { kind: 'feature', id: feature.id } } })
      const writes = new Set(feature.writes.map(write => write.model))
      const direct = new Set(feature.writes.filter(write => !write.via).map(write => write.model))
      const reads = new Set(feature.reads)
      for (const model of new Set([...reads, ...writes])) {
        models.add(model)
        edges.push(wire(id, 'model:' + model, !writes.has(model) ? 'reads' : direct.has(model) ? reads.has(model) ? 'reads and writes' : 'writes' : reads.has(model) ? 'reads, may write' : 'may write', edges.length))
      }
    }
    for (const model of models) cards.push({ id: 'model:' + model, data: { title: shortened(model, 105), detail: 'Data', selection: { kind: 'model', id: model } } })
  }
  return layout(cards, edges, dense)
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
    const fields = model.fields.toSorted((a, b) => fieldRank(a) - fieldRank(b))
    const shown = expanded.has(model.name) ? fields : fields.slice(0, Math.max(4, fields.filter(field => fieldRank(field) < 2).length))
    const detail = shown.map(field => (field.key ? 'Key ' : '') + field.name + '  ' + field.type + (field.list ? '[]' : field.optional ? '?' : ''))
    if (shown.length < fields.length) detail.push('+' + countOf(fields.length - shown.length, 'field'))
    return { id: model.name, data: { title: model.name, detail: detail.join('\n'), tone: 'model',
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
      return wire(relation.from, relation.to, relation.field + '  ' + from + ' → ' + to, id)
    }),
    ...facts.possibleRelations.filter(relation => names.has(relation.from) && names.has(relation.to)).map((relation, id) =>
      wire(relation.from, relation.to, 'Possible link', facts.declaredRelations.length + id, true)),
  ]
  return { ...layout(cards, edges, dense, 'database', nearby ? focus : undefined, nearby ? focus : databaseHub(facts)), hiddenNeighbors: Math.max(0, connections.length - 4) }
}
