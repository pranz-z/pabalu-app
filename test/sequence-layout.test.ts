import { expect, test } from 'vitest'
import type { FeatureSequence } from '../src/explain/sequence.js'
import { sequenceLayout } from '../web/sequenceLayout.js'

const sequence = (items: FeatureSequence['items']): FeatureSequence => ({
  id: 'f', name: 'F', unknowns: 0, otherChecks: 0, order: 'code', items,
  lifelines: [{ id: 'person', kind: 'person', label: 'Person' }, { id: 'entry', kind: 'entry', label: 'a.ts' }, { id: 'database', kind: 'database', label: 'Database' }],
})
const message = (from: string, to: string, text: string, extra = {}) => ({ type: 'message' as const, from, to, text, may: false, count: 1, stepId: 's', ...extra })

test('columns are spaced evenly and rows follow the order', () => {
  const frame = sequenceLayout(sequence([message('person', 'entry', 'submits F'), message('entry', 'database', 'reads Order')]))
  expect(frame.columns.map(column => column.x)).toEqual([90, 240, 390])
  expect(frame.rows.map(row => row.y)).toEqual([90, 136])
  expect(frame.width).toBeGreaterThanOrEqual(390 + 90)
  expect(frame.height).toBeGreaterThanOrEqual(136 + 90)
  expect(frame.rows.map(row => [row.fromX, row.toX])).toEqual([[90, 240], [240, 390]])
})

test('a note sits on its lifeline and a message to itself loops', () => {
  const frame = sequenceLayout(sequence([
    { type: 'note', on: 'entry', text: 'stops if there is no user', stepId: 'c' },
    message('entry', 'entry', 'calls itself'),
  ]))
  expect(frame.rows[0]).toMatchObject({ type: 'note', fromX: 240, toX: 240 })
  expect(frame.rows[1]).toMatchObject({ type: 'message', fromX: 240, toX: 240 })
})

test('repeats and may messages are carried into the text and the flag', () => {
  const frame = sequenceLayout(sequence([message('entry', 'database', 'may save Lock', { may: true, count: 3 })]))
  expect(frame.rows[0]).toMatchObject({ text: 'may save Lock ×3', may: true, stepId: 's' })
})
