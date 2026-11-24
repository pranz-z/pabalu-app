import { expect, test } from 'vitest'
import { featureSequence } from '../src/explain/sequence.js'
import type { Feature, FlowNode } from '../src/shared/index.js'
import { at, feature, node } from './system-fixtures.js'

const entryFile = 'app/a/actions.ts'
const action = (nodes: FlowNode[], extra: Partial<Feature> = {}) => feature('startCheckout', {
  name: 'startCheckout', file: entryFile, triggers: [{ ...at, kind: 'action' }], nodes, ...extra,
})
const texts = (sequence: ReturnType<typeof featureSequence>) => sequence.items.map(item => item.text)
const messages = (sequence: ReturnType<typeof featureSequence>) => sequence.items.flatMap(item => item.type === 'message' ? [item] : [])

test('a feature with no steps is the start and the response', () => {
  const sequence = featureSequence(action([]))
  expect(sequence.lifelines.map(item => item.id)).toEqual(['person', 'entry'])
  expect(sequence.lifelines[1].label).toBe('actions.ts')
  expect(texts(sequence)).toEqual(['submits Start checkout', 'responds'])
  expect(sequence).toMatchObject({ otherChecks: 0, unknowns: 0, order: 'code', id: 'startCheckout', name: 'Start checkout' })
})

const crossing = () => action([
  node('n0', entryFile, 'entry'),
  node('n1', 'lib/billing.ts', 'external', { call: { name: 'chargeCard' } }),
  node('n2', 'lib/billing.ts', 'read', { model: 'Order' }),
  node('n3', 'lib/billing.ts', 'write', { model: 'Order', op: 'create' }),
  node('n4', entryFile, 'stop', { text: "redirect('/done')", stopTarget: '/done' }),
])

test('an action crosses into files, reads and saves, and redirects', () => {
  const sequence = featureSequence(crossing())
  expect(texts(sequence)).toEqual(['submits Start checkout', 'calls chargeCard', 'reads Order', 'saves Order', 'redirects to /done', 'responds'])
  expect(messages(sequence).map(item => [item.from, item.to])).toEqual([
    ['person', 'entry'], ['entry', 'file:lib/billing.ts'], ['file:lib/billing.ts', 'database'], ['file:lib/billing.ts', 'database'], ['entry', 'person'], ['entry', 'person'],
  ])
  expect(sequence.lifelines.map(item => item.id)).toEqual(['person', 'entry', 'file:lib/billing.ts', 'database'])
  expect(sequence.items[1]).toMatchObject({ stepId: 'n1', file: 'lib/billing.ts' })
})

test('returning to a file already on the call path adds no message, and a table read then saved gives two messages', () => {
  const sequence = featureSequence(crossing())
  expect(texts(sequence).filter(text => text.startsWith('goes into'))).toEqual([])
  expect(messages(sequence).filter(item => item.to === 'database').map(item => item.text)).toEqual(['reads Order', 'saves Order'])
})

test('via writes are dashed may messages and attempts say so', () => {
  const sequence = featureSequence(action([
    node('w1', entryFile, 'write', { model: 'Lock', op: 'create', via: 'cascade' }),
    node('w2', entryFile, 'write', { model: 'Plan', op: 'create' }),
    node('w3', entryFile, 'write', { model: 'Post', op: 'create', attempt: true }),
  ]))
  expect(messages(sequence).filter(item => item.to === 'database').map(item => [item.text, item.may])).toEqual([
    ['may save Lock', true], ['saves Plan', false], ['tries to save Post', false],
  ])
})

test('a guard becomes a note and other checks are counted', () => {
  const sequence = featureSequence(action([
    node('e1', entryFile, 'entry'),
    node('c1', entryFile, 'check', { text: 'session.user', condition: { yes: 'the user is signed in', no: 'there is no signed-in user' } }),
    node('s1', entryFile, 'stop', { text: "redirect('/sign-in')", stopTarget: '/sign-in' }),
    node('c2', entryFile, 'check', { text: 'plan.active' }),
  ], { edges: [{ from: 'e1', to: 'c1' }, { from: 'c1', to: 's1', label: 'false' }] }))
  const note = sequence.items.find(item => item.type === 'note')!
  expect(note).toMatchObject({ on: 'entry', stepId: 'c1' })
  expect(note.text).toMatch(/^stops if there is no signed-in user/)
  expect(note.text).toContain('Goes to /sign-in')
  expect(texts(sequence)).toContain('redirects to /sign-in')
  expect(sequence.otherChecks).toBe(1)
})

test('unknown steps and outside effects are messages and counted', () => {
  const reason = "Uses stripe, which Pabalu can't see inside. It may read or write data"
  const sequence = featureSequence(action([
    node('e', entryFile, 'entry', { line: 1 }),
    node('r', entryFile, 'read', { model: 'Order', line: 4 }),
    node('w', entryFile, 'write', { model: 'Order', op: 'create', line: 9 }),
    node('u', 'lib/pay.ts', 'unknown', { text: reason, line: 3 }),
  ], {
    unknowns: [{ ...at, reason }],
    outside: [{ file: entryFile, line: 5, reason: "Uses fetch, which Pabalu doesn't follow" }, { file: 'lib/other.ts', line: 2, reason: "Uses the file system, which Pabalu doesn't follow" }],
  }))
  expect(texts(sequence)).toEqual(['submits Start checkout', 'reads Order', 'calls fetch', 'saves Order', 'goes into pay.ts', reason, 'calls the file system', 'responds'])
  expect(sequence.unknowns).toBe(1)
  expect(messages(sequence).find(item => item.text === 'calls fetch')).toMatchObject({ to: 'outside', stepId: 'r' })
  expect(messages(sequence).find(item => item.text === reason)).toMatchObject({ to: 'unknown' })
  expect(sequence.lifelines.map(item => item.id)).toEqual(['person', 'entry', 'file:lib/pay.ts', 'database', 'outside', 'unknown'])
})

test('consecutive identical messages merge', () => {
  const sequence = featureSequence(action([1, 2, 3].map(index => node('r' + index, entryFile, 'read', { model: 'Order' }))))
  const reads = messages(sequence).filter(item => item.text === 'reads Order')
  expect(reads).toHaveLength(1)
  expect(reads[0].count).toBe(3)
})

test('more than six files fold into Other files without losing a message', () => {
  const steps = Array.from({ length: 8 }, (_, index) => [
    node('c' + index, 'lib/f' + index + '.ts', 'external', { call: { name: 'call' + index } }), node('b' + index, entryFile, 'check', { text: 'x' + index }),
  ]).flat()
  const sequence = featureSequence(action(steps))
  expect(sequence.lifelines.filter(item => item.kind === 'file')).toHaveLength(6)
  expect(sequence.lifelines.find(item => item.kind === 'files')).toMatchObject({ id: 'files', label: 'Other files' })
  const calls = messages(sequence).filter(item => item.text.startsWith('calls call'))
  expect(calls).toHaveLength(8)
  expect(calls.slice(6).map(item => item.to)).toEqual(['files', 'files'])
})

test('handler and page render starts', () => {
  expect(texts(featureSequence(feature('h', { name: 'GET', method: 'GET', route: '/api/x', file: 'app/api/x/route.ts' })))[0]).toBe('sends GET /api/x')
  expect(texts(featureSequence(feature('p', { name: 'render', kind: 'page-render', route: '/p', file: 'app/p/page.tsx' })))[0]).toBe('opens /p')
})
