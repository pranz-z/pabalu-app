import { expect, test } from 'vitest'
import type { Feature, Model, Page, ProjectFacts, Write } from '../src/shared/index.js'
import { areaIdOf, systemView } from '../src/shared/system.js'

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
  const a = view.areaLinks.find(link => link.area === '/a' && link.group === 'A')!
  expect(a.use).toEqual({ shows: true, saves: true, mayShow: false, maySave: false })
  expect(view.areaLinks.find(link => link.area === '/a' && link.group === 'B')!.use.maySave).toBe(true)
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
