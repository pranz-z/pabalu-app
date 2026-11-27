import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { featureSummary } from '../src/explain/index.js'
import type { AiFact, AiFactView } from '../src/shared/ai.js'
import { withAiFacts } from '../src/shared/ai-merge.js'
import type { ProjectFacts } from '../src/shared/index.js'
import { systemView } from '../src/shared/system.js'
import { areaGraph, databaseGraph, flowGraph, markAiCards, systemGraph } from '../web/graphs.js'

const unknown = { file: 'app/a.ts', line: 3, reason: 'Supabase Storage is not read' }
function parser(): ProjectFacts {
  return {
    features: [{ id: 'app/a.ts#save', name: 'save', file: 'app/a.ts', line: 1, triggers: [], reads: ['User'], writes: [],
      nodes: [{ id: 'n0', kind: 'entry', text: 'save', file: 'app/a.ts', line: 1 }, { id: 'n1', kind: 'read', text: 'reads User', model: 'User', file: 'app/a.ts', line: 2 },
        { id: 'n2', kind: 'unknown', text: 'storage', file: 'app/a.ts', line: 3 }],
      edges: [{ from: 'n0', to: 'n1' }, { from: 'n1', to: 'n2' }], unknowns: [unknown] }],
    models: [{ name: 'User', kind: 'model', file: 'p.prisma', line: 1, fields: [] }],
    declaredRelations: [], possibleRelations: [], diagnostics: [], pages: [], symbolHashes: {},
  }
}
const at = (file: string, line: number) => [{ file, line, quote: 'x' }]
const meta = () => ({ id: randomUUID(), client: 'test', createdAt: '2026-11-27T00:00:00.000Z', codeHash: 'a'.repeat(64) })
const orders = { kind: 'model', name: 'orders', fields: [], citations: at('main.py', 1), ...meta() } as AiFact
const create = { kind: 'feature', name: 'create_order', route: '/orders', method: 'POST', citations: at('main.py', 4), ...meta(),
  nodes: [{ key: 'save', kind: 'write', text: 'Inserts an order', model: 'orders', op: 'insert', citations: at('main.py', 6) }], edges: [] } as AiFact
const page = { kind: 'page', route: '/orders', features: ['ai:' + create.id], citations: at('web/orders.html', 1), ...meta() } as AiFact
const fill = { kind: 'fill', unknown, text: 'Uploads the avatar', citations: at('app/a.ts', 3), ...meta(),
  nodes: [{ key: 'up', kind: 'external', text: 'Uploads to avatars', citations: at('app/a.ts', 3) }] } as AiFact
const views = (state: AiFactView['state'] = 'checked') => [orders, create, page, fill].map(fact => ({ fact, state }))
const merged = (state?: AiFactView['state']) => withAiFacts(parser(), views(state))
const aiCards = (graph: ReturnType<typeof flowGraph>) => graph.nodes.filter(node => node.data.ai).map(node => node.data.title)

test('flowGraph marks AI nodes and edges', () => {
  const facts = merged()
  const graph = markAiCards(flowGraph(facts.features.find(item => item.id === 'ai:' + create.id)!, false, false, new Set()), facts)
  expect(graph.nodes.length).toBeGreaterThan(0)
  expect(graph.nodes.every(node => node.data.ai === 'checked')).toBe(true)
  expect(graph.edges.length).toBeGreaterThan(0)
  expect(graph.edges.every(edge => edge.className?.includes('edge-ai'))).toBe(true)
})

test('a parser feature marks only its AI steps', () => {
  const facts = merged()
  const graph = markAiCards(flowGraph(facts.features.find(item => item.id === 'app/a.ts#save')!, false, false, new Set()), facts)
  expect(aiCards(graph)).toHaveLength(1)
  expect(graph.nodes.filter(node => !node.data.ai).length).toBeGreaterThan(0)
})

test('databaseGraph marks AI tables', () => {
  const facts = merged('outdated')
  const graph = markAiCards(databaseGraph(facts, false), facts)
  expect(graph.nodes.find(node => node.data.selection.kind === 'model' && node.data.selection.id === 'orders')?.data.ai).toBe('outdated')
  expect(graph.nodes.find(node => node.data.selection.kind === 'model' && node.data.selection.id === 'User')?.data.ai).toBeUndefined()
})

test('systemGraph marks AI pages', () => {
  const facts = merged()
  const system = systemView(facts)
  const area = system.areas.find(item => item.pages.some(entry => entry.file === 'web/orders.html'))!
  const graph = markAiCards(areaGraph(system, area.id, false), facts)
  expect(graph.nodes.find(node => node.data.selection.kind === 'page' && node.data.selection.id === 'web/orders.html')?.data.ai).toBe('checked')
  expect(markAiCards(systemGraph(system, '', false), facts).nodes.length).toBeGreaterThan(0)
})

test('summary counts AI separately', () => {
  const plain = featureSummary(parser().features[0])
  const facts = merged()
  const withFill = featureSummary(facts.features.find(item => item.id === 'app/a.ts#save')!)
  expect(withFill.slice(0, plain.length)).toEqual(plain)
  expect(withFill.slice(plain.length).join(' ')).toContain('Your agent')
  const ai = featureSummary(facts.features.find(item => item.id === 'ai:' + create.id)!)
  expect(ai[0]).toBe('Your agent read this. Pabalu checked that the cited code exists, not that this is right.')
  expect(ai.join(' ')).toContain('Your agent says it')
  expect(ai.join(' ')).not.toContain('The scan')
})

test('the editor refuses plans on AI-read boxes', async () => {
  const { aiRefusal } = await import('../web/editor/palette.js')
  const parserBox = { id: 'n1', kind: 'step', name: 'reads', planned: false } as const
  const aiBox = { ...parserBox, id: 'ai:x:save', ai: true }
  expect(aiRefusal([parserBox])).toBeUndefined()
  expect(aiRefusal([parserBox, aiBox])).toBe('Plans need code Pabalu reads. Add a note instead.')
  expect(aiRefusal([undefined])).toBeUndefined()
})

test('AI steps are titled in the agent\'s words, not parser templates', async () => {
  const { explainStep, stepHeadline } = await import('../src/explain/index.js')
  const feature = merged().features.find(item => item.id === 'ai:' + create.id)!
  const save = feature.nodes.find(node => node.kind === 'write')!
  expect(stepHeadline(feature, save)).toBe('Inserts an order')
  expect(explainStep(feature, save).what).toBe('Your agent says: Inserts an order.')
})

test('an AI feature story is told as the agent\'s claim', async () => {
  const { featureStory } = await import('../src/explain/index.js')
  const story = featureStory(merged().features.find(item => item.id === 'ai:' + create.id)!)
  expect(story).toBe('Your agent says this feature runs on POST /orders: Inserts an order. Pabalu checked only that the cited code exists.')
})

const field = { kind: 'field', model: 'User', name: 'nickname', type: 'text', citations: at('main.py', 2), ...meta() } as AiFact
const relation = { kind: 'relation', from: 'orders', field: 'user_id', to: 'User', citations: at('main.py', 3), ...meta() } as AiFact
const everything = () => withAiFacts(parser(), [...views(), { fact: field, state: 'checked' }, { fact: relation, state: 'checked' }])

test('AI fields and relations are marked on the Database diagram', () => {
  const facts = everything()
  const graph = markAiCards(databaseGraph(facts, false, new Set(['User', 'orders'])), facts)
  const user = graph.nodes.find(node => node.data.selection.kind === 'model' && node.data.selection.id === 'User')!
  expect(user.data.ai).toBeUndefined()
  expect(user.data.fields?.find(item => item.name === 'nickname')?.ai).toBe(true)
  const link = graph.edges.find(edge => [edge.source, edge.target].sort().join() === [user.id, graph.nodes.find(node => node.data.title === 'orders')!.id].sort().join())!
  expect(link.className).toContain('edge-ai')
})

test('AI items are marked in a sequence', async () => {
  const { featureSequence } = await import('../src/explain/sequence.js')
  const facts = merged()
  const ai = featureSequence(facts.features.find(item => item.id === 'ai:' + create.id)!)
  expect(ai.items.length).toBeGreaterThan(0)
  expect(ai.items.every(item => item.ai)).toBe(true)
  const mixed = featureSequence(facts.features.find(item => item.id === 'app/a.ts#save')!)
  expect(mixed.items.some(item => !item.ai)).toBe(true)
})

test('areas, data groups and files with AI facts are marked', async () => {
  const { structureView } = await import('../src/explain/structure.js')
  const { structureGraph } = await import('../web/graphs.js')
  const facts = merged()
  const system = systemView(facts)
  const graph = markAiCards(systemGraph(system, '', false), facts, system)
  const marked = graph.nodes.filter(node => node.data.ai).map(node => node.data.selection)
  expect(marked).toContainEqual({ kind: 'group', id: system.areas.find(area => area.pages.some(page => page.ai))!.id })
  expect(marked).toContainEqual({ kind: 'data-group', id: system.groups.find(group => group.tables.includes('orders'))!.id })
  const structure = structureView(facts)
  const files = markAiCards(structureGraph(structure, '', false, '.'), facts, structure)
  expect(files.nodes.some(node => node.data.ai && node.data.selection.kind === 'group')).toBe(true)
})

test('fills in MCP replies are labelled ai-read', async () => {
  const { labelAiSources } = await import('../src/ai/load.js')
  const labelled = labelAiSources({ unknowns: [{ file: 'a', line: 1, reason: 'r', fill: { factId: 'f', state: 'checked', text: 't' } }] }) as any
  expect(labelled.unknowns[0].fill.source).toBe('ai-read')
})
