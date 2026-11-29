import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { gaps } from '../src/ai/gaps.js'
import { pageFlow } from '../src/explain/pageflow.js'
import { featureSequence } from '../src/explain/sequence.js'
import { structureView } from '../src/explain/structure.js'
import type { AiFact, AiFactState, AiFactView } from '../src/shared/ai.js'
import { aiCounts, withAiFacts } from '../src/shared/ai-merge.js'
import type { ProjectFacts } from '../src/shared/index.js'
import { systemView } from '../src/shared/system.js'

const unknown = { file: 'app/a.ts', line: 3, reason: 'Supabase Storage is not read' }
function parser(): ProjectFacts {
  return {
    features: [{ id: 'app/a.ts#save', name: 'save', file: 'app/a.ts', line: 1, triggers: [], reads: [], writes: [],
      nodes: [{ id: 'n0', kind: 'entry', text: 'save', file: 'app/a.ts', line: 1 }, { id: 'n1', kind: 'unknown', text: 'storage', file: 'app/a.ts', line: 3 }],
      edges: [{ from: 'n0', to: 'n1' }], unknowns: [unknown] }],
    models: [{ name: 'User', kind: 'model', file: 'p.prisma', line: 1, mappedName: 'users', fields: [] }],
    declaredRelations: [], possibleRelations: [], diagnostics: [], pages: [], symbolHashes: {},
    unparsedFiles: ['main.py', 'api/orders/list.py', 'api/orders/create.py', 'web/index.html'],
  }
}
const at = (file: string, line: number, quote = 'x') => [{ file, line, quote }]
const provenance = () => ({ id: randomUUID(), client: 'test', createdAt: '2026-11-27T00:00:00.000Z', codeHash: 'a'.repeat(64) })
const view = (fact: AiFact, state: AiFactState = 'checked'): AiFactView => ({ fact, state })

const orders = { kind: 'model', name: 'orders', citations: at('main.py', 1), ...provenance(),
  fields: [{ name: 'total', type: 'number', citations: at('main.py', 2) }] } as AiFact
const create = { kind: 'feature', name: 'create_order', route: '/orders', method: 'POST', citations: at('main.py', 4), ...provenance(),
  nodes: [{ key: 'check', kind: 'check', text: 'Body has items', citations: at('main.py', 5) },
    { key: 'save', kind: 'write', text: 'Inserts an order', model: 'orders', op: 'insert', citations: at('main.py', 6) },
    { key: 'who', kind: 'read', text: 'Reads the user', model: 'users', citations: at('main.py', 7) }],
  edges: [{ from: 'check', to: 'save' }, { from: 'save', to: 'who' }] } as AiFact
const page = { kind: 'page', route: '/orders', features: ['ai:' + create.id], citations: at('web/index.html', 1), ...provenance() } as AiFact
const fill = { kind: 'fill', unknown, text: 'Uploads the avatar', citations: at('app/a.ts', 3), ...provenance(),
  nodes: [{ key: 'up', kind: 'external', text: 'Uploads to the avatars bucket', citations: at('app/a.ts', 3) }] } as AiFact
const relation = { kind: 'relation', from: 'orders', field: 'user_id', to: 'users', citations: at('main.py', 8), ...provenance() } as AiFact
const all = () => [orders, create, page, fill, relation].map(fact => view(fact))

test('does not mutate parser facts', () => {
  const facts = parser()
  const before = structuredClone(facts)
  withAiFacts(facts, all())
  expect(facts).toEqual(before)
})

test('every AI item is marked', () => {
  const merged = withAiFacts(parser(), all())
  const feature = merged.features.find(item => item.id === 'ai:' + create.id)!
  expect(feature.ai).toEqual({ factId: create.id, state: 'checked' })
  expect(feature.nodes.every(node => node.ai?.factId === create.id)).toBe(true)
  expect(feature.edges.every(edge => edge.ai?.factId === create.id)).toBe(true)
  expect(feature.nodes[0]).toMatchObject({ kind: 'entry', file: 'main.py', line: 4 })
  expect(feature.writes).toEqual([{ model: 'orders', op: 'insert', conditional: false }])
  expect(feature.reads).toEqual(['User'])
  const table = merged.models.find(item => item.name === 'orders')!
  expect(table.ai?.factId).toBe(orders.id)
  expect(table.fields[0]).toMatchObject({ name: 'total', ai: { factId: orders.id } })
  expect(merged.pages).toEqual([expect.objectContaining({ route: '/orders', file: 'web/index.html', ai: { factId: page.id, state: 'checked' } })])
  const parserFeature = merged.features.find(item => item.id === 'app/a.ts#save')!
  expect(parserFeature.ai).toBeUndefined()
  expect(parserFeature.nodes.filter(node => !node.ai).map(node => node.id)).toEqual(['n0', 'n1'])
})

test('fill keeps the unknown', () => {
  const feature = withAiFacts(parser(), all()).features.find(item => item.id === 'app/a.ts#save')!
  expect(feature.unknowns).toEqual([{ ...unknown, fill: { factId: fill.id, state: 'checked', text: 'Uploads the avatar' } }])
  expect(feature.nodes.find(node => node.kind === 'unknown')).toBeDefined()
  expect(feature.edges).toContainEqual({ from: 'n1', to: 'ai:' + fill.id + ':up', ai: { factId: fill.id, state: 'checked' } })
  expect(feature.writes).toEqual([])
})

test('broken and retired facts are not drawn', () => {
  const merged = withAiFacts(parser(), [view(orders, 'broken'), view(create, 'retired'), view(fill, 'outdated')])
  expect(merged.models.map(model => model.name)).toEqual(['User'])
  expect(merged.features).toHaveLength(1)
  expect(merged.features[0].unknowns[0].fill?.state).toBe('outdated')
})

test('AI relations are never declared', () => {
  const merged = withAiFacts(parser(), all())
  expect(merged.declaredRelations).toEqual([])
  expect(merged.possibleRelations).toEqual([expect.objectContaining({ from: 'orders', field: 'user_id', to: 'User', ai: { factId: relation.id, state: 'checked' } })])
})

test('views carry the marks', () => {
  const merged = withAiFacts(parser(), all())
  const system = systemView(merged)
  expect(system.pageLinks).toContainEqual(expect.objectContaining({ page: 'web/index.html', table: 'orders' }))
  expect(pageFlow(merged, 'web/index.html')).toBeDefined()
  expect(JSON.stringify(structureView(merged))).toContain('orders')
  const sequence = featureSequence(merged.features.find(item => item.id === 'ai:' + create.id)!)
  expect(JSON.stringify(sequence)).toContain('orders')
})

test('counts AI items in a feature', () => {
  const merged = withAiFacts(parser(), all())
  expect(aiCounts(merged.features.find(item => item.id === 'ai:' + create.id)!)).toEqual({ nodes: 4, reads: 1, writes: 1 })
  expect(aiCounts(merged.features.find(item => item.id === 'app/a.ts#save')!)).toEqual({ nodes: 1, reads: 0, writes: 0 })
})

test('gaps pages and groups', () => {
  const result = gaps(parser(), [view(fill), view(orders, 'outdated'), view(create, 'broken')])
  expect(result.unparsed).toEqual([
    { folder: '.', count: 1, sample: ['main.py'] },
    { folder: 'api/orders', count: 2, sample: ['api/orders/create.py', 'api/orders/list.py'] },
    { folder: 'web', count: 1, sample: ['web/index.html'] },
  ])
  expect(result.unknowns).toEqual([{ ...unknown, feature: 'app/a.ts#save', filled: true }])
  expect(result.refresh.map(item => item.state)).toEqual(['outdated', 'broken'])
  expect(result).toMatchObject({ page: 1, pages: 1 })
  const many = parser()
  many.unparsedFiles = Array.from({ length: 450 }, (_, i) => 'd' + i + '/f.py')
  expect(gaps(many, [], 3)).toMatchObject({ page: 3, pages: 3 })
  expect(gaps(many, [], 3).unparsed.length + gaps(many, [], 3).unknowns.length).toBe(51)
})

test('findings list broken facts, a retired count and load failures', async () => {
  const { aiFindings } = await import('../src/shared/ai-merge.js')
  const found = aiFindings([view(fill), { fact: orders, state: 'broken', reason: 'the quote does not match main.py:1' }, view(create, 'retired'), view(page, 'outdated')],
    [{ file: '.pabalu/ai-facts/x.json', reason: 'not a valid AI fact batch' }])
  expect(found).toEqual({
    broken: [{ id: orders.id, kind: 'model', reason: 'the quote does not match main.py:1' }],
    outdated: 1, retired: 1, failures: [{ file: '.pabalu/ai-facts/x.json', reason: 'not a valid AI fact batch' }],
  })
})
