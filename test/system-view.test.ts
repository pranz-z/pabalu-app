import { expect, test } from 'vitest'
import type { Feature, Model, Page, ProjectFacts, Write } from '../src/shared/index.js'
import { areaIdOf, groupTables, noLabels, systemView } from '../src/shared/system.js'

const at = { file: 'app/x.ts', line: 1 }
export const feature = (id: string, extra: Partial<Feature> = {}): Feature => ({
  ...at, id, name: id, reads: [], writes: [], triggers: [], unknowns: [], nodes: [], edges: [], ...extra,
})
export const page = (route: string, featureIds: string[] = []): Page => ({ file: 'app' + route + '/page.tsx', line: 1, route, featureIds })
export const table = (name: string): Model => ({ ...at, name, kind: 'model', fields: [] })
export const write = (model: string, extra: Partial<Write> = {}): Write => ({ model, op: 'create', conditional: false, ...extra })
export const facts = (parts: Partial<ProjectFacts>): ProjectFacts => ({
  features: [], models: [], declaredRelations: [], possibleRelations: [], pages: [], diagnostics: [], symbolHashes: {}, ...parts,
})

test('groups pages by first route segment and folds single-page areas past eight', () => {
  const routes = ['/a', '/a/x', '/b', '/b/x', '/c', '/c/x', '/d', '/d/x', '/e', '/f', '/g', '/h', '/i', '/j']
  const view = systemView(facts({ pages: routes.map(route => page(route)) }))
  expect(view.areas.map(area => area.id).sort()).toEqual(['/a', '/b', '/c', '/d', 'other'])
  expect(view.areas.find(area => area.id === 'other')).toMatchObject({ automaticName: 'Other pages' })
  expect(view.areas.find(area => area.id === 'other')!.pages.map(item => item.route).sort()).toEqual(['/e', '/f', '/g', '/h', '/i', '/j'])
  expect(areaIdOf('/(shop)/cart/[id]')).toBe('/cart')
  expect(areaIdOf('/')).toBe('/')
})

test('puts routed features without a page in their route area and the rest in API and background', () => {
  const view = systemView(facts({
    features: [feature('orders', { route: '/api/orders', method: 'POST' }), feature('job')],
  }))
  expect(view.areas.find(area => area.id === '/api')!.featureIds).toEqual(['orders'])
  expect(view.areas.find(area => area.id === 'background')).toMatchObject({ automaticName: 'API and background', featureIds: ['job'] })
})

test('an API-only project gets areas from routes', () => {
  const view = systemView(facts({
    features: [feature('a', { route: '/api/a' }), feature('b', { route: '/api/b' }), feature('x', { route: '/webhooks/x' })],
  }))
  expect(view.areas.map(area => area.id).sort()).toEqual(['/api', '/webhooks'])
})

test('keeps may-save and may-show separate from saves and shows', () => {
  const view = systemView(facts({
    models: ['A', 'B', 'C', 'D'].map(table),
    features: [feature('f', { reads: ['A'], writes: [write('B'), write('C', { via: 'cascade' })], mayRead: ['D'] })],
    pages: [page('/p', ['f'])],
  }))
  const use = (name: string) => view.pageLinks.find(link => link.table === name)!.use
  expect(use('A')).toEqual({ shows: true, saves: false, mayShow: false, maySave: false })
  expect(use('B')).toEqual({ shows: false, saves: true, mayShow: false, maySave: false })
  expect(use('C')).toEqual({ shows: false, saves: false, mayShow: false, maySave: true })
  expect(use('D')).toEqual({ shows: false, saves: false, mayShow: true, maySave: false })
})

test('counts a feature shared by two areas in both and marks it shared', () => {
  const unknown = { ...at, reason: 'Unknown call' }
  const view = systemView(facts({
    features: [feature('f', { unknowns: [unknown, unknown] })],
    pages: [page('/a/x', ['f']), page('/b/y', ['f'])],
  }))
  for (const id of ['/a', '/b']) expect(view.areas.find(area => area.id === id)).toMatchObject({ unknowns: 2, sharedUnknowns: 2 })
})

test('area links are the union of their page links', () => {
  const view = systemView(facts({
    models: ['A', 'B'].map(table),
    features: [feature('f', { reads: ['A'] }), feature('g', { reads: ['A'], writes: [write('A'), write('B', { via: 'trigger' })] })],
    pages: [page('/a/x', ['f']), page('/a/y', ['g'])],
  }))
  expect(view.pageLinks.length).toBe(3)
  for (const link of view.pageLinks) {
    const group = view.groups.find(item => item.tables.includes(link.table))!
    const area = view.areaLinks.find(item => item.area === link.area && item.group === group.id)!
    for (const key of ['shows', 'saves', 'mayShow', 'maySave'] as const) if (link.use[key]) expect(area.use[key]).toBe(true)
  }
  const union = view.areaLinks.filter(link => link.area === '/a')
  expect(union.some(link => link.use.maySave)).toBe(true)
})

test('an outside effect is listed once and linked to the areas that reach it', () => {
  const outside = { ...at, reason: "Uses fetch, which Pabalu doesn't follow" }
  const view = systemView(facts({
    features: [feature('f', { outside: [outside] }), feature('g', { outside: [outside] })],
    pages: [page('/a', ['f']), page('/b', ['g'])],
  }))
  expect(view.outside).toHaveLength(1)
  expect(view.outside[0].label).toBe('Uses fetch')
  expect(view.outsideLinks.map(link => link.area).sort()).toEqual(['/a', '/b'])
})

const relation = (from: string, to: string) => ({ ...at, from, to, field: to.toLowerCase() })
const schema = (names: string[], links: [string, string][], features: Feature[] = []) => facts({
  models: names.map(table), declaredRelations: links.map(([from, to]) => relation(from, to)), features,
})
const gym = () => schema(
  ['User', 'Order', 'Payment', 'DayPass', 'Post', 'Reply', 'Report', 'Event', 'Rsvp', 'MembershipTerm', 'Plan', 'Promo', 'GymProfile'],
  [['Order', 'User'], ['Post', 'User'], ['Reply', 'User'], ['Rsvp', 'User'], ['MembershipTerm', 'User'],
    ['Payment', 'Order'], ['DayPass', 'Order'], ['Reply', 'Post'], ['Report', 'Post'], ['Rsvp', 'Event']],
  [feature('home', { reads: ['GymProfile', 'Plan', 'Promo'] })],
)

test('a hub table does not swallow the schema', () => {
  const groups = groupTables(gym())
  const of = (name: string) => groups.find(group => group.includes(name))!
  expect(of('User').length).toBeLessThanOrEqual(2)
  expect(Math.max(...groups.map(group => group.length))).toBeLessThanOrEqual(6)
  expect(of('Order')).toEqual(['DayPass', 'Order', 'Payment'])
  expect(of('Post')).toEqual(['Post', 'Reply', 'Report'])
  expect(of('Plan')).toEqual(['GymProfile', 'Plan', 'Promo'])
  expect(groups.flat().sort()).toEqual(gym().models.map(model => model.name).sort())
})

test('grouping is deterministic', () => {
  const input = gym()
  const shuffled = { ...input, models: [...input.models].reverse(), declaredRelations: [...input.declaredRelations].reverse() }
  expect(groupTables(shuffled)).toEqual(groupTables(input))
})

test('possible relations never decide groups', () => {
  const input = { ...schema(['A', 'B'], []), possibleRelations: [relation('A', 'B')] }
  expect(groupTables(input)).toEqual([['A'], ['B']])
})

test('an oversized linked cluster is split so no group passes six tables', () => {
  const names = Array.from({ length: 9 }, (_, index) => 'T' + index)
  const groups = groupTables(schema(names, names.slice(1).map((name, index) => [name, names[index]])))
  expect(Math.max(...groups.map(group => group.length))).toBeLessThanOrEqual(6)
  expect(groups.flat().sort()).toEqual([...names].sort())
})

test('automatic group names use the main table', () => {
  const view = systemView(gym())
  expect(view.groups.find(group => group.tables.includes('Payment'))).toMatchObject({ id: 'Order', automaticName: 'Order + 2 more', name: 'Order + 2 more' })
  expect(view.groups.find(group => group.tables.includes('User'))!.automaticName).toBe('User')
})

test('type definitions are not tables', () => {
  const input = gym()
  input.models.push({ ...at, name: 'Money', kind: 'type', fields: [] })
  expect(groupTables(input).flat()).not.toContain('Money')
})

test('a saved group name follows the best-overlapping group and is marked out of date', () => {
  const input = schema(['Order', 'Payment', 'DayPass'], [['Payment', 'Order'], ['DayPass', 'Order']])
  const labels = { ...noLabels(), groups: [{ tables: ['Order', 'Payment'], name: 'Payments', author: 'human' as const }] }
  expect(systemView(input, labels).groups[0]).toMatchObject({ name: 'Payments', outdated: true })
  const exact = { ...noLabels(), groups: [{ tables: ['DayPass', 'Order', 'Payment'], name: 'Payments', author: 'human' as const }] }
  expect(systemView(input, exact).groups[0]).toMatchObject({ name: 'Payments', outdated: false })
  const unrelated = { ...noLabels(), groups: [{ tables: ['Gone'], name: 'Payments', author: 'human' as const }] }
  expect(systemView(input, unrelated).groups[0]).toMatchObject({ name: 'Order + 2 more', outdated: false })
})

test('moves place pages, create areas, and empty areas vanish', () => {
  const input = facts({ pages: [page('/sign-in'), page('/sign-up'), page('/plans')] })
  const labels = {
    ...noLabels(),
    moves: { '/sign-in': { area: '/access', author: 'human' as const }, '/sign-up': { area: '/access', author: 'agent' as const }, '/gone': { area: '/x', author: 'human' as const } },
    areas: { '/access': { name: 'Sign in / up', author: 'human' as const } },
  }
  const view = systemView(input, labels)
  expect(view.areas.map(area => area.id).sort()).toEqual(['/access', '/plans'])
  expect(view.areas.find(area => area.id === '/access')).toMatchObject({ name: 'Sign in / up', automaticName: '/sign-in' })
  expect(view.areas.find(area => area.id === '/access')!.pages.map(item => item.route).sort()).toEqual(['/sign-in', '/sign-up'])
  expect(view.missingMoves).toEqual(['/gone'])
})

test('moved pages never fold', () => {
  const routes = ['/a', '/b', '/c', '/d', '/e', '/f', '/g', '/h', '/i', '/j']
  const labels = { ...noLabels(), moves: { '/j': { area: '/special', author: 'human' as const } } }
  const view = systemView(facts({ pages: routes.map(route => page(route)) }), labels)
  expect(view.areas.map(area => area.id)).toContain('/special')
  expect(view.areas.find(area => area.id === 'other')!.pages.map(item => item.route)).not.toContain('/j')
})

test('a large project is summarised quickly', () => {
  const tables = Array.from({ length: 150 }, (_, index) => 'T' + index)
  const features = Array.from({ length: 400 }, (_, index) => feature('f' + index, {
    reads: [tables[index % 150], tables[(index * 7) % 150]], writes: [write(tables[(index * 3) % 150])],
  }))
  const pages = Array.from({ length: 80 }, (_, index) => page('/area' + (index % 20) + '/p' + index, [features[index * 4].id, features[index * 4 + 1].id]))
  const start = performance.now()
  const view = systemView(facts({ models: tables.map(table), features, pages }))
  expect(performance.now() - start).toBeLessThan(500)
  expect(view.areas.length).toBeLessThanOrEqual(9)
  expect(view.groups.flatMap(group => group.tables).sort()).toEqual([...tables].sort())
})
