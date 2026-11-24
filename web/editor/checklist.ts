import type { Change, Operation } from '../../src/changes/operations.js'

const verb: Record<string, string> = { shows: 'shows', saves: 'saves', shows_and_saves: 'shows and saves' }

/** A plain sentence for a planned change. */
export function summary(op: Operation): string {
  switch (op.kind) {
    case 'add_table': return 'Add table ' + op.table
    case 'remove_table': return 'Remove table ' + op.table
    case 'rename_table': return 'Rename table ' + op.table + ' to ' + op.to
    case 'add_field': return 'Add field ' + op.table + '.' + op.field
    case 'remove_field': return 'Remove field ' + op.table + '.' + op.field
    case 'rename_field': return 'Rename field ' + op.table + '.' + op.field + ' to ' + op.to
    case 'add_relation': return 'Add relation ' + op.table + '.' + op.field + ' to ' + op.to
    case 'remove_relation': return 'Remove relation ' + op.table + '.' + op.field
    case 'rename_relation': return 'Rename relation ' + op.table + '.' + op.field + ' to ' + op.to
    case 'add_step': return 'Add step: ' + op.text
    case 'remove_step': return 'Remove a step'
    case 'reconnect_step': return 'Reconnect a step'
    case 'add_page': return 'Add page ' + op.route
    case 'connect_page': return 'Connect ' + op.route + ' to ' + op.table + ' (' + verb[op.use] + ')'
    case 'add_outside_call': return 'Add outside call to ' + op.service + ' on ' + op.route
    case 'add_shared_file': return 'Add shared file ' + op.file + ' to ' + op.route
    case 'add_service': return 'Add service ' + op.name
    case 'add_script': return 'Add script ' + op.name
    case 'add_ci_step': return 'Add CI step for script ' + op.script
    case 'note': return 'Note: ' + op.text
  }
}

const notShown = 'Marked done by you. The code does not show it yet.'

/** The planned changes as a Markdown to-do list, ticked as the code matches. Nothing here is more than the changes already record. */
export function checklist(changes: Change[]): string {
  const ordered = [...changes].sort((a, b) => (a.createdAt ?? '9').localeCompare(b.createdAt ?? '9') || summary(a.operation).localeCompare(summary(b.operation)))
  if (!ordered.length) return '# Planned changes\n\nNo planned changes.\n'
  const lines = ordered.flatMap(change => {
    const text = summary(change.operation)
    const word = ({ needs_human_check: 'needs a person to check', ready: 'ready', pending: 'waiting to be built', conflict: 'conflict, review it' } as Record<string, string>)[change.state] ?? 'planned'
    const mark = change.state === 'matches_code' ? '- [x] ' + text + ': matches the code'
      : change.state === 'done' ? change.detail === notShown ? '- [!] ' + text + ': marked done by you, the code does not show it yet' : '- [x] ' + text + ': marked done by you'
        : '- [ ] ' + text + ': ' + word
    return change.location ? [mark, '  ' + change.location.file + ':' + change.location.line] : [mark]
  })
  return '# Planned changes\n\n' + lines.join('\n') + '\n'
}
