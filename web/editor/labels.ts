import type { Operation } from '../../src/changes/operations.js'

export const stateLabels = {
  proposed: 'Proposed', draft: 'Draft', ready: 'Ready', pending: 'Pending', matches_code: 'Matches code',
  needs_human_check: 'Needs human check', conflict: 'Conflict', done: 'Done',
} as const

export const kindLabels = {
  add_table: 'Add table', remove_table: 'Remove table', rename_table: 'Rename table',
  add_field: 'Add field', remove_field: 'Remove field', rename_field: 'Rename field',
  add_relation: 'Add relation', remove_relation: 'Remove relation', rename_relation: 'Rename relation',
  add_step: 'Add step', remove_step: 'Remove step', reconnect_step: 'Reconnect step', add_page: 'Add page', connect_page: 'Connect page',
  add_outside_call: 'Add outside call', add_shared_file: 'Add shared file', add_service: 'Add service', add_script: 'Add script', add_ci_step: 'Add CI step', note: 'Note',
} satisfies Record<Operation['kind'], string>
