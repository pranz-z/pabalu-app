import type { Change } from '../../src/changes/operations.js'
import type { EditorView } from './palette.js'

/** The id of the box a diagram draws for a planned change, or nothing when it draws a line or nothing at all. */
export function planNodeId(view: EditorView, change: Change): string | undefined {
  const op = change.operation
  switch (view) {
    case 'database': return 'table' in op && op.kind !== 'connect_page' || (op.kind === 'note' && op.target.kind === 'model') ? 'plan:' + change.id : undefined
    case 'area':
      if (op.kind === 'add_page') return 'plan-page:' + op.route
      if (op.kind === 'add_table') return 'model:' + op.table
      if (op.kind === 'add_outside_call') return 'plan-call:' + change.id
      if (op.kind === 'note' && (op.target.kind === 'page' || op.target.kind === 'group')) return 'plan:' + change.id
      return undefined
    case 'flow':
      if (op.kind === 'add_outside_call') return 'plan-call:' + change.id
      if (op.kind === 'add_table') return 'model:' + op.table
      return op.kind === 'note' ? 'plan:' + change.id : undefined
    case 'structure': return op.kind === 'add_shared_file' ? 'plan-file:' + change.id : op.kind === 'note' ? 'plan:' + change.id : undefined
    case 'feature': return 'feature' in op || op.kind === 'note' ? 'plan:' + change.id : undefined
    case 'infrastructure': return op.kind === 'add_service' ? 'plan-service:' + change.id : undefined
    case 'pipeline': return op.kind === 'add_script' ? 'plan-script:' + change.id : op.kind === 'add_ci_step' ? 'plan-ci:' + change.id : undefined
  }
}
