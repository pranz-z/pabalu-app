import type { Change, Operation } from '../../src/changes/operations.js'
import type { DiagramNode } from '../graphs.js'
import { operation as operationSchema } from '../../src/changes/operations.js'
import type { Feature } from '../../src/shared/index.js'
import { shapeOperation, type BoxRef, type EditorView } from './palette.js'

const notShown = 'Marked done by you. The code does not show it yet.'

/** The actions the properties panel offers for a planned change. */
export function buttonsFor(change: Change): string[] {
  if (change.state === 'done') return ['Mark not done', 'Delete']
  if (!change.ready) return change.state === 'conflict' ? ['Delete'] : ['Mark ready', 'Delete']
  return [...(change.approved ? [] : ['Back to draft', 'Approve']), 'Mark done by hand', 'Delete']
}

export function checkedAgainst(change: Change): 'not yet' | 'matches' | 'does not match' {
  if (change.state === 'matches_code') return 'matches'
  if (change.state === 'done') return change.detail === notShown ? 'does not match' : 'matches'
  return 'not yet'
}

export interface MenuChoice { label: string; use?: 'shows' | 'saves' | 'shows_and_saves'; ask?: 'field'; previous?: string }

/** What a line drawn between two boxes can mean. */
export function connectionMenu(view: EditorView, source: BoxRef, target: BoxRef): MenuChoice[] {
  const pair = (a: BoxRef['kind'], b: BoxRef['kind']) => (source.kind === a && target.kind === b) || (source.kind === b && target.kind === a)
  if ((view === 'area' || view === 'flow') && pair('page', 'table')) return [{ label: 'shows', use: 'shows' }, { label: 'saves', use: 'saves' }, { label: 'shows and saves', use: 'shows_and_saves' }]
  if (view === 'database' && source.kind === 'table' && target.kind === 'table') return [{ label: 'Field name', ask: 'field' }]
  return []
}

/** The same planned change under a new name, where its kind has a name to change. */
export function renameOperation(op: Operation, name: string): Operation | undefined {
  const probe = (item: Parameters<typeof shapeOperation>[0], extra: Record<string, unknown>) => shapeOperation(item, { name, ...extra } as Parameters<typeof shapeOperation>[1])
  switch (op.kind) {
    case 'note': { const next = operationSchema.safeParse({ ...op, text: name }); return next.success ? next.data : undefined }
    case 'add_shared_file': return shapeOperation('shared-file', { name, route: op.route, onto: { id: '', kind: 'area', name: '', planned: false } })
    case 'add_step': { const next = operationSchema.safeParse({ ...op, text: name }); return next.success ? next.data : undefined }
    case 'add_table': return probe('table', {})
    case 'add_page': return probe('page', {})
    case 'add_service': return probe('service', {})
    case 'add_script': return probe('script', {})
    case 'add_outside_call': return probe('outside-call', { onto: { id: '', kind: 'page', name: op.route, route: op.route, planned: false } })
    case 'add_field': { const next = operationSchema.safeParse({ ...op, field: name }); return next.success ? next.data : undefined }
    default: return undefined
  }
}

/** The box the editor plans from, for a node of the diagram. Nodes it cannot plan from give nothing. */
export function boxOfNode(view: EditorView, node: Pick<DiagramNode, 'id' | 'data'>, changes: Change[], feature?: Feature): BoxRef | undefined {
  const { id, data } = node
  const selection = data.selection
  const planOf = (changeId: string) => changes.find(change => change.id === changeId)
  if (view === 'flow' || view === 'structure') {
    const plan = (prefix: string) => planOf(id.slice(prefix.length))
    if (id.startsWith('plan:')) { const change = plan('plan:'); return change && { id, kind: 'note', name: change.after, planned: true, changeId: change.id } }
    if (view === 'structure') {
      if (id.startsWith('plan-file:')) { const change = plan('plan-file:'); return change && { id, kind: 'file', name: data.title, planned: true, changeId: change.id } }
      return selection.kind === 'group' ? { id, kind: 'area', name: data.title, planned: false } : undefined
    }
    if (id.startsWith('plan-call:')) { const change = plan('plan-call:'); return change && { id, kind: 'service', name: data.title, planned: true, changeId: change.id } }
    if (id.startsWith('page:') && selection.kind === 'page') return { id, kind: 'page', name: data.title, route: data.title, file: selection.id, planned: false }
    if (id.startsWith('model:')) return data.planned && selection.kind === 'plan'
      ? { id, kind: 'table', name: id.slice('model:'.length), planned: true, changeId: selection.id } : { id, kind: 'table', name: id.slice('model:'.length), planned: false }
    return undefined
  }
  if (view === 'feature') {
    if (!feature) return undefined
    if (id.startsWith('plan:')) {
      const change = planOf(id.slice('plan:'.length))
      if (!change) return undefined
      const op = change.operation
      return { id, kind: 'step', name: op.kind === 'add_step' ? op.text : change.after, planned: true, changeId: change.id, feature: feature.id }
    }
    const step = feature.nodes.find(item => item.id === id)
    return step ? { id, kind: 'step', name: data.title, planned: false, feature: feature.id, entry: step.kind === 'entry' } : undefined
  }
  if (view === 'database') {
    if (id.startsWith('plan:')) {
      const change = planOf(id.slice('plan:'.length))
      if (change?.operation.kind === 'add_table') return { id, kind: 'table', name: change.operation.table, planned: true, changeId: change.id }
      if (change?.operation.kind === 'add_field') return { id, kind: 'field', name: change.operation.field, planned: true, changeId: change.id }
      return undefined
    }
    return selection.kind === 'model' ? { id, kind: 'table', name: selection.id, planned: false } : undefined
  }
  if (view === 'area') {
    if (id.startsWith('plan-page:')) {
      const change = selection.kind === 'plan' ? planOf(selection.id) : undefined
      return { id, kind: 'page', name: id.slice('plan-page:'.length), route: id.slice('plan-page:'.length), planned: true, ...(change && { changeId: change.id }) }
    }
    if (selection.kind === 'page') return { id, kind: 'page', name: data.title, route: data.title, file: selection.id, planned: false }
    if (id.startsWith('model:')) {
      const name = id.slice('model:'.length)
      return data.planned ? { id, kind: 'table', name, planned: true, ...(selection.kind === 'plan' && { changeId: selection.id }) } : { id, kind: 'table', name, planned: false }
    }
    return undefined
  }
  if (view === 'infrastructure') {
    if (id.startsWith('plan-service:')) return { id, kind: 'service', name: data.title, planned: true, changeId: id.slice('plan-service:'.length) }
    return id.startsWith('service:') ? { id, kind: 'service', name: data.title, planned: false } : undefined
  }
  if (id.startsWith('plan-script:')) return { id, kind: 'script', name: data.title, planned: true, changeId: id.slice('plan-script:'.length) }
  return id.startsWith('script:') ? { id, kind: 'script', name: id.slice('script:'.length), planned: false } : undefined
}
