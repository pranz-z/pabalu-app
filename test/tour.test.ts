import { expect, test } from 'vitest'
import { pickTourFeature, shouldAutoOpen, tourContent } from '../src/explain/tour.js'
import type { Feature, FlowNode, ProjectFacts, Unknown, Write } from '../src/shared/index.js'
import { defaults, parseSettings, preset, type Settings } from '../src/shared/preferences.js'

const write = (model: string, op = 'create'): Write => ({ model, op, conditional: false })
const gap = (line = 1): Unknown => ({ file: 'app/a.ts', line, reason: 'Unreadable', cause: 'sweep.package' })
const gaps = (count: number) => Array.from({ length: count }, (_, index) => gap(index + 1))
const external: FlowNode = { id: 'pay', kind: 'external', text: 'stripe.charges.create()', file: 'app/a.ts', line: 3,
  call: { name: 'create', module: 'stripe' } } as FlowNode

function feature(id: string, extra: Partial<Feature> = {}): Feature {
  return { id, name: id, file: 'app/' + id + '.ts', line: 1, triggers: [], reads: [], writes: [], nodes: [], edges: [], unknowns: [], ...extra }
}
const facts = (features: Feature[], pages: ProjectFacts['pages'] = []): ProjectFacts =>
  ({ features, pages, models: [], declaredRelations: [], possibleRelations: [], diagnostics: [], symbolHashes: {} })
const picked = (features: Feature[], pages: ProjectFacts['pages'] = []) => pickTourFeature(facts(features, pages))?.feature.id

test('a write with at most two unknowns wins over a clean read', () => {
  expect(picked([feature('read', { reads: ['Book'] }), feature('write', { writes: [write('Book')], unknowns: gaps(2) })])).toBe('write')
})

test('a write with many unknowns loses to a clean read or call', () => {
  expect(picked([feature('murky', { writes: [write('Book')], unknowns: gaps(3) }), feature('call', { nodes: [external] })])).toBe('call')
})

test('with only unclear features the fewest unknowns wins, and nothing to show picks nothing', () => {
  expect(picked([feature('a', { reads: ['Book'], unknowns: gaps(5) }), feature('b', { reads: ['Book'], unknowns: gaps(4) })])).toBe('b')
  expect(picked([feature('empty'), feature('claimed', { writes: [write('Book')], ai: {} as Feature['ai'] })])).toBeUndefined()
  expect(picked([])).toBeUndefined()
})

test('ties go to a page, then fewer unknowns, then reads and writes, then file name', () => {
  const plain = feature('a', { writes: [write('Book')] })
  const paged = feature('b', { writes: [write('Book')], unknowns: gaps(1) })
  expect(picked([plain, paged], [{ route: '/b', featureIds: ['b'], file: 'app/b/page.tsx', line: 1 }])).toBe('b')
  expect(picked([paged, plain])).toBe('a')
  expect(picked([plain, feature('c', { writes: [write('Book')], reads: ['Book'] })])).toBe('c')
  expect(picked([feature('z', { writes: [write('Book')] }), plain])).toBe('a')
})

test('the reason names what the feature does with data', () => {
  expect(pickTourFeature(facts([feature('w', { writes: [write('Book')] })]))!.because).toBe('it changes your data and Pabalu could follow it')
  expect(pickTourFeature(facts([feature('r', { reads: ['Book'] })]))!.because).toBe('it uses your data')
  expect(pickTourFeature(facts([feature('c', { nodes: [external] })]))!.because).toBe('it is the clearest one Pabalu found')
})

test('the path starts at the page that reaches the handler, and says so when none does', () => {
  const action = feature('addBook', { writes: [write('Book')] })
  const paged = tourContent(facts([action], [{ route: '/books', featureIds: ['addBook'], file: 'app/books/page.tsx', line: 1 }]), action)
  expect(paged.start).toBe('Someone uses the page /books. That runs addBook in app/addBook.ts.')
  expect(tourContent(facts([action]), action).start).toBe("Pabalu didn't find the page that starts this. The code is addBook in app/addBook.ts.")
  const handler = feature('POST', { route: '/api/books', method: 'POST' })
  expect(tourContent(facts([handler]), handler).start).toBe('It runs when your app receives POST /api/books. The code is POST in app/POST.ts.')
  const render = feature('Books', { kind: 'page-render', route: '/books' })
  expect(tourContent(facts([render]), render).start).toBe('Opening the page /books runs Books in app/Books.ts.')
})

test('reads, changes and calls never claim nothing when Pabalu could not see', () => {
  const clear = feature('a')
  expect(tourContent(facts([clear]), clear)).toMatchObject({ reads: 'nothing Pabalu found', changes: ['nothing Pabalu found'], calls: ['nothing Pabalu found'] })
  const murky = feature('b', { unknowns: gaps(1) })
  expect(tourContent(facts([murky]), murky)).toMatchObject({ reads: "Pabalu couldn't confirm", changes: ["Pabalu couldn't confirm"], calls: ["Pabalu couldn't confirm"] })
  const busy = feature('c', { reads: ['Book', 'User'], mayRead: ['Audit'], writes: [write('Book')], nodes: [external],
    outside: [{ file: 'app/c.ts', line: 2, reason: 'fetch is not followed' }] })
  const content = tourContent(facts([busy]), busy)
  expect(content.reads).toBe('Book and User. Access rules or database code may also read Audit')
  expect(content.changes).toEqual(['It always creates Book.'])
  expect(content.calls.join(' ')).toContain('stripe')
  expect(content.calls.length).toBe(2)
})

test('gaps are grouped by cause, and a clean feature makes no promise', () => {
  const murky = feature('a', { unknowns: gaps(2) })
  const content = tourContent(facts([murky]), murky)
  expect(content.gapIntro).toBe("In 2 places Pabalu couldn't follow the code, so this feature may do more than shown.")
  expect(content.gaps).toHaveLength(1)
  expect(content.gaps[0].places).toHaveLength(2)
  const clear = feature('b')
  expect(tourContent(facts([clear]), clear).gapIntro).toBe('Pabalu found no gaps in this feature. It only reads code, so this is not a promise about what happens when the app runs.')
})

const settings = (extra: Partial<Settings> = {}): Settings => ({ ...defaults, ...extra })

test('opens by itself once for a new Beginner, and not after Skip or for earlier users or Senior', () => {
  expect(shouldAutoOpen(settings(), false)).toBe(true)
  expect(shouldAutoOpen(settings({ onboarded: true }), false)).toBe(false)
  expect(shouldAutoOpen(settings({ onboarded: true, tour: 'pending' }), false)).toBe(true)
  expect(shouldAutoOpen(settings({ onboarded: true, tour: 'done' }), false)).toBe(false)
  expect(shouldAutoOpen(settings({ preferences: preset('senior') }), false)).toBe(false)
})

test('finishing on the sample does not use up the run on your own project', () => {
  expect(shouldAutoOpen(settings({ onboarded: true, tour: 'sample' }), true)).toBe(false)
  expect(shouldAutoOpen(settings({ onboarded: true, tour: 'sample' }), false)).toBe(true)
})

test('the walkthrough state is stored with the other settings', () => {
  expect(parseSettings({ ...defaults, tour: 'done' })?.tour).toBe('done')
  expect(parseSettings(defaults)).toEqual(defaults)
  expect(parseSettings({ ...defaults, tour: 'other' })).toBeUndefined()
})
