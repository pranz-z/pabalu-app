import { expect, test } from 'vitest'
import type { Change } from '../src/changes/operations.js'
import { checklist, summary } from '../web/editor/checklist.js'

const change = (id: string, state: Change['state'], operation: Change['operation'], extra: Partial<Change> = {}) =>
  ({ id, state, operation, location: { file: 'prisma/schema.prisma', line: 1 }, createdAt: '2026-11-24T10:00:0' + id + '.000Z', ...extra } as unknown as Change)

test('every operation has a plain summary', () => {
  expect(summary({ kind: 'add_table', table: 'Class' })).toBe('Add table Class')
  expect(summary({ kind: 'rename_table', table: 'A', to: 'B' })).toBe('Rename table A to B')
  expect(summary({ kind: 'add_field', table: 'A', field: 'f', type: 'String', optional: false, list: false })).toBe('Add field A.f')
  expect(summary({ kind: 'add_relation', table: 'A', field: 'b', to: 'B' })).toBe('Add relation A.b to B')
  expect(summary({ kind: 'add_page', route: '/x' })).toBe('Add page /x')
  expect(summary({ kind: 'connect_page', route: '/x', table: 'T', use: 'shows_and_saves' })).toBe('Connect /x to T (shows and saves)')
  expect(summary({ kind: 'add_outside_call', route: '/x', service: 'stripe' })).toBe('Add outside call to stripe on /x')
  expect(summary({ kind: 'add_service', name: 'stripe' })).toBe('Add service stripe')
  expect(summary({ kind: 'add_script', name: 'db:seed' })).toBe('Add script db:seed')
  expect(summary({ kind: 'add_ci_step', script: 'lint' })).toBe('Add CI step for script lint')
  expect(summary({ kind: 'add_shared_file', route: '/x', file: 'lib/a.ts' })).toBe('Add shared file lib/a.ts to /x')
  expect(summary({ kind: 'note', target: { kind: 'model', id: 'A' }, text: 'Look' })).toBe('Note: Look')
})

test('the checklist ticks what matches, flags what the code does not show, and keeps creation order', () => {
  const text = checklist([
    change('5', 'draft', { kind: 'add_script', name: 'db:seed' }),
    change('1', 'matches_code', { kind: 'add_table', table: 'Class' }),
    change('3', 'done', { kind: 'add_page', route: '/classes' }, { markedByHand: true }),
    change('2', 'done', { kind: 'add_service', name: 'stripe' }, { markedByHand: true, detail: 'Marked done by you. The code does not show it yet.' }),
    change('4', 'needs_human_check', { kind: 'note', target: { kind: 'model', id: 'A' }, text: 'Look' }),
    change('6', 'ready', { kind: 'add_table', table: 'Desk' }),
    change('7', 'pending', { kind: 'add_table', table: 'Lamp' }),
    change('8', 'conflict', { kind: 'add_table', table: 'Chair' }),
  ])
  expect(text.split('\n').filter(line => line.startsWith('- ')).join('\n')).toBe([
    '- [x] Add table Class: matches the code',
    '- [!] Add service stripe: marked done by you, the code does not show it yet',
    '- [x] Add page /classes: marked done by you',
    '- [ ] Note: Look: needs a person to check',
    '- [ ] Add script db:seed: planned',
    '- [ ] Add table Desk: ready',
    '- [ ] Add table Lamp: waiting to be built',
    '- [ ] Add table Chair: conflict, review it',
  ].join('\n'))
  expect(text).toContain('  prisma/schema.prisma:1')
  expect(text.startsWith('# Planned changes')).toBe(true)
})

test('an empty list says so', () => {
  expect(checklist([])).toContain('No planned changes.')
})
