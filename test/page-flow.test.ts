import { expect, test } from 'vitest'
import { packageName, pageFlow } from '../src/explain/pageflow.js'
import { systemView } from '../src/shared/system.js'
import { at, facts, feature, page, table, write, systemFacts } from './system-fixtures.js'

const checkout = () => facts({
  models: ['Plan', 'Order'].map(table),
  features: [
    feature('render', { kind: 'page-render', route: '/checkout', reads: ['Plan'] }),
    feature('startCheckout', { name: 'startCheckout', reads: ['Order'], writes: [write('Order')] }),
  ],
  pages: [page('/checkout', ['render', 'startCheckout'])],
})
const flowOf = (input: ReturnType<typeof facts>, route: string) => pageFlow(input, input.pages.find(item => item.route === route)!.file)!

test('a render and an action give shown, read and saves arrows', () => {
  const flow = flowOf(checkout(), '/checkout')
  expect(flow.entries).toEqual([{ featureId: 'startCheckout', name: 'Start checkout' }])
  expect(flow.arrows).toContainEqual(expect.objectContaining({ store: 'Plan', kind: 'shown', label: 'shown on page', featureIds: ['render'] }))
  expect(flow.arrows).toContainEqual(expect.objectContaining({ store: 'Order', kind: 'read', label: 'read when Start checkout runs', featureIds: ['startCheckout'] }))
  expect(flow.arrows).toContainEqual(expect.objectContaining({ store: 'Order', kind: 'saves', label: 'Start checkout saves', featureIds: ['startCheckout'] }))
})

test('a table both read and saved has two separate arrows', () => {
  const flow = flowOf(checkout(), '/checkout')
  expect(flow.arrows.filter(arrow => arrow.store === 'Order').map(arrow => arrow.kind).sort()).toEqual(['read', 'saves'])
})

test('via writes and mayRead stay may', () => {
  const input = facts({
    models: ['Lock', 'Note'].map(table),
    features: [feature('f', { writes: [write('Lock', { via: 'cascade' })], mayRead: ['Note'] })],
    pages: [page('/p', ['f'])],
  })
  const flow = flowOf(input, '/p')
  expect(flow.arrows.map(arrow => [arrow.store, arrow.kind, arrow.label])).toEqual([['Lock', 'maySave', 'may save'], ['Note', 'mayShow', 'may show']])
})

test('a page with no features is the page alone', () => {
  const flow = flowOf(facts({ pages: [page('/empty')] }), '/empty')
  expect(flow).toMatchObject({ entries: [], stores: [], arrows: [], outside: [], unknowns: 0, grouped: false })
})

test('an unknown page has no flow', () => {
  expect(pageFlow(facts({}), 'app/nothing/page.tsx')).toBeUndefined()
})

test('unknown count and arrows agree with the system view', () => {
  const input = systemFacts()
  const view = systemView(input)
  for (const item of input.pages) {
    const flow = pageFlow(input, item.file)!
    expect(flow.unknowns).toBe(view.pageUnknowns[item.file] ?? 0)
    const storeOf = (name: string) => flow.stores.find(store => store.tables.includes(name))!.id
    const kinds = (name: string) => flow.arrows.filter(arrow => arrow.store === storeOf(name)).map(arrow => arrow.kind)
    for (const link of view.pageLinks.filter(entry => entry.page === item.file)) {
      if (link.use.shows) expect(kinds(link.table).some(kind => kind === 'shown' || kind === 'read')).toBe(true)
      if (link.use.saves) expect(kinds(link.table)).toContain('saves')
      if (link.use.mayShow) expect(kinds(link.table)).toContain('mayShow')
      if (link.use.maySave) expect(kinds(link.table)).toContain('maySave')
    }
  }
})

test('more than ten tables are grouped without losing any', () => {
  const tables = Array.from({ length: 14 }, (_, index) => 'T' + index)
  const input = facts({
    models: tables.map(table),
    features: [feature('render', { kind: 'page-render', reads: tables }), feature('save', { name: 'save', writes: [write('T0')] })],
    pages: [page('/big', ['render', 'save'])],
  })
  const flow = flowOf(input, '/big')
  expect(flow.grouped).toBe(true)
  expect(flow.stores.flatMap(store => store.tables).sort()).toEqual([...tables].sort())
  expect(flow.arrows.filter(arrow => arrow.kind === 'shown').every(arrow => arrow.label === 'shown on page')).toBe(true)
  expect(flow.arrows.find(arrow => arrow.kind === 'saves')!.label).toBe('saved by an action')
})

test('outside effects are listed once', () => {
  const fetchReason = "Uses fetch, which Pabalu doesn't follow"
  const input = facts({
    features: [
      feature('a', { outside: [{ ...at, reason: fetchReason }, { ...at, reason: "Uses the file system, which Pabalu doesn't follow" }] }),
      feature('b', { outside: [{ ...at, reason: fetchReason }] }),
    ],
    pages: [page('/p', ['a', 'b'])],
  })
  const flow = flowOf(input, '/p')
  expect(flow.outside).toEqual([
    { id: fetchReason, label: 'Uses fetch', kind: 'fetch', featureIds: ['a', 'b'] },
    { id: "Uses the file system, which Pabalu doesn't follow", label: 'Uses the file system', kind: 'files', featureIds: ['a'] },
  ])
})

test('a package is named from its unknown effect and still counted', () => {
  const reason = "Uses stripe, which Pabalu can't see inside. It may read or write data"
  const flow = flowOf(facts({ features: [feature('a', { unknowns: [{ ...at, reason }] })], pages: [page('/p', ['a'])] }), '/p')
  expect(flow.outside).toEqual([{ id: reason, label: 'stripe', kind: 'package', name: 'stripe', featureIds: ['a'] }])
  expect(flow.unknowns).toBe(1)
})

test('packageName reads packages and nothing else', () => {
  const reason = (name: string) => `Uses ${name}, which Pabalu can't see inside. It may read or write data`
  expect(packageName(reason('@acme/pay'))).toBe('@acme/pay')
  expect(packageName(reason('stripe'))).toBe('stripe')
  for (const other of ['an environment binding', 'new Function', 'process.env', 'node:fs']) expect(packageName(reason(other))).toBeUndefined()
  expect(packageName("Uses fetch, which Pabalu doesn't follow")).toBeUndefined()
})
