import { MarkerType } from '@xyflow/react'
import { stepHeadline } from '../src/explain/index.js'
import { teachingFlow } from '../src/explain/steps.js'
import type { Feature } from '../src/shared/index.js'
import type { Change } from '../src/changes/operations.js'
import type { Position } from '../src/store/records.js'
import { drawn, layout, type DiagramEdge, type Graph } from './graphs.js'

function wire(id: string, source: string, target: string, label?: string, planned = false): DiagramEdge {
  const stroke = planned ? 'var(--plan-ink)' : 'var(--wire)'
  return { id, source, target, label, type: 'routed',
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
    style: { stroke, strokeDasharray: planned ? '7 5' : undefined },
    labelStyle: { fill: 'var(--ink)', fontSize: 12 }, labelBgStyle: { fill: 'var(--surface)' },
  }
}

export function designFlowGraph(feature: Feature): Graph {
  const cards = feature.nodes.map(node => ({
    id: node.id, data: { title: stepHeadline(feature, node), tone: node.kind,
      selection: { kind: 'step' as const, ids: [node.id] } },
  }))
  const links = feature.edges.map((edge, index) => wire(String(index), edge.from, edge.to, edge.label))
  return { ...layout(cards, links, true, 'flow'), steps: teachingFlow(feature, false, new Set()).steps }
}

export function withPlans(graph: Graph, view: string, feature: string | undefined, changes: Change[],
  positions: Record<string, Position> | undefined, inlineFields = false): Graph {
  const cards = graph.nodes.map(({ id, data }) => ({ id, data: { ...data } }))
  const models = new Map(cards.filter(card => card.data.tone === 'model').map(card => [card.id, card]))
  const fieldOwners = new Map<string, { model: string; field: string }>()
  const edges = graph.edges.map(edge => ({ ...edge }))
  const nodeIds = new Set(cards.map(card => card.id))
  const waiting = new Map<string, Change[]>()
  let plans = false
  for (const change of changes) {
    if (!drawn(change)) continue
    const op = change.operation
    const id = 'plan:' + change.id
    let source: string | undefined, target: string | undefined
    let detail = change.after
    if ('table' in op && view === 'database') {
      source = op.table
      if (inlineFields && op.kind === 'add_field') {
        const model = models.get(op.table)
        if (model) {
          plans = true
          model.data.drafts ??= []
          model.data.drafts.push({ id: change.id, name: op.field, type: op.type + (op.list ? '[]' : op.optional ? '?' : ''), state: change.state })
          fieldOwners.set(id, { model: model.id, field: op.field })
        }
        continue
      }
      if (op.kind === 'add_table') source = undefined
      else if (op.kind === 'add_relation') target = op.to
      else if (op.kind === 'remove_table' || op.kind === 'remove_field' || op.kind === 'remove_relation') detail = 'Remove ' + (('field' in op) ? op.field : op.table)
    } else if ('feature' in op && view === 'feature' && op.feature === feature) {
      if (op.kind === 'add_step') source = op.after ?? graph.nodes[0]?.id
      if (op.kind === 'remove_step') source = op.step
      if (op.kind === 'reconnect_step') { source = op.from; target = op.to; detail = 'Reconnect step' }
    } else if (op.kind === 'note') {
      const node = op.target
      if (node.kind === 'plan') {
        const parent = 'plan:' + node.id
        waiting.set(parent, [...(waiting.get(parent) ?? []), change])
        continue
      }
      else if (node.kind === 'step' && view === 'feature' && node.feature === feature) source = node.id
      else if (node.kind === 'feature' && view === 'feature' && node.id === feature) source = graph.nodes[0]?.id
      else if (node.kind === 'model' && view === 'database') source = node.id
      else if (view === 'structure') { if (node.kind === 'group') source = node.id }
      else if (view === 'map' && node.kind !== 'step') source = node.kind === 'group' ? node.id : node.kind + ':' + node.id
      if (source === undefined) continue
    } else continue
    if (source !== undefined && !nodeIds.has(source)) continue
    addPlan(id, detail, op.kind === 'note', source, target)
  }
  for (const card of cards) {
    for (const note of waiting.get(card.id) ?? []) addPlan('plan:' + note.id, note.after, true, card.id)
  }
  for (const [id, owner] of fieldOwners) {
    for (const note of waiting.get(id) ?? []) addPlan('plan:' + note.id, note.after, true, owner.model, undefined, 'Note on ' + owner.field)
  }
  function addPlan(id: string, detail: string, note: boolean, source?: string, target?: string, label?: string) {
    if (nodeIds.has(id)) return
    plans = true
    nodeIds.add(id)
    cards.push({ id, data: { title: detail.length > 125 ? detail.slice(0, 124) + '…' : detail,
      detail: note ? 'Planned note' : 'Planned', tone: note ? 'note' : undefined, planned: true, selection: { kind: 'plan', id: id.slice('plan:'.length) } } })
    if (source !== undefined) edges.push(wire(id + ':from', source, id, label, true))
    if (target !== undefined && nodeIds.has(target)) edges.push(wire(id + ':to', id, target, undefined, true))
  }
  const rendered = plans ? layout(cards, edges, true, view === 'database' ? 'database' : view === 'feature' ? 'flow' : 'map', graph.focus) : graph
  if (!plans && !positions) return graph
  return {
    ...rendered, steps: graph.steps,
    nodes: rendered.nodes.map(node => positions && Object.hasOwn(positions, node.id) ? { ...node, position: positions[node.id] } : node),
    edges: positions ? rendered.edges.map(edge => ({ ...edge, data: undefined })) : rendered.edges,
  }
}
