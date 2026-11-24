import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { projectStore } from '../src/store/project.js'
import { fixture } from './fixture.js'

test('feature hashes include helper edits and model symbols have hashes', async () => {
  const root = fixture({
    'app/api/books/route.ts': "import { title } from '../../../lib/title'; export function GET() { return Response.json(title()) }",
    'lib/title.ts': "export function title() { return 'first' }",
    'prisma/schema.prisma': 'model Book {\n id Int @id\n}',
  })
  const before = await scanProject(root)
  const id = before.features[0].id
  expect(before.symbolHashes[id]).toMatch(/^[a-f0-9]{64}$/)
  expect(before.symbolHashes['prisma/schema.prisma#Book']).toMatch(/^[a-f0-9]{64}$/)
  await writeFile(join(root, 'lib/title.ts'), "export function title() { return 'second' }")
  expect((await scanProject(root)).symbolHashes[id]).not.toBe(before.symbolHashes[id])
})

test('decision provenance is derived from the trusted baseline and confirmations bind to content and root', async () => {
  const root = fixture({ 'prisma/schema.prisma': 'model Book {\n id Int @id\n}' })
  const user = fixture({})
  const store = await projectStore(root, user)
  const facts = await scanProject(root)
  const symbol = 'prisma/schema.prisma#Book'
  const input = { choice: 'Use an integer key', summary: 'Each book has a key.', reason: 'Simple indexing',
    alternatives: 'Text keys', tradeoff: 'Keys are numeric', symbols: [symbol] }
  const reconstructed = await store.recordDecision(input, facts, 'agent')
  expect(reconstructed.label).toBe('AI, reconstructed')
  await store.rememberScan({})
  const current = await store.recordDecision(input, facts, 'agent')
  expect(current.label).toBe('AI, at the time')
  await store.confirmDecision(current.id, facts)
  expect((await store.decisions(facts)).find(item => item.id === current.id)?.label).toBe('Confirmed')
  const file = join(root, '.pabalu', 'decisions', current.id + '.json')
  const original = await readFile(file, 'utf8')
  const other = await projectStore(fixture({ ['.pabalu/decisions/' + current.id + '.json']: original }), user)
  expect((await other.decisions(facts))[0].label).toBe('AI, reconstructed')
  await writeFile(file, JSON.stringify({ ...JSON.parse(original), reason: 'Edited' }))
  expect((await store.decisions(facts)).find(item => item.id === current.id)?.label).toBe('AI, reconstructed')
  await writeFile(file, JSON.stringify({ ...JSON.parse(original), label: 'Confirmed' }))
  expect((await store.decisions(facts)).map(item => item.id)).not.toContain(current.id)
  expect((await store.decisions({ ...facts, symbolHashes: {} }))[0].label).toBe('Outdated')
  await expect(store.recordDecision({ ...input, symbols: ['missing'] }, facts, 'agent')).rejects.toThrow()
  await expect(store.recordDecision({ ...input, reason: 'password=hidden-secret-value' }, facts, 'agent')).rejects.toThrow()
})

test('system labels round-trip, reject secrets and survive a corrupt file', async () => {
  const root = fixture({ 'prisma/schema.prisma': 'model Book {\n id Int @id\n}' })
  const store = await projectStore(root, fixture({}))
  expect(await store.labels()).toEqual({ groups: [], areas: {}, moves: {} })
  await store.saveLabel({ kind: 'group', tables: ['Book', 'Author'], name: 'Library' }, 'human')
  await store.saveLabel({ kind: 'area', area: '/staff', name: 'Back office' }, 'agent')
  await store.saveLabel({ kind: 'move', route: '/sign-in', area: '/access' }, 'human')
  await store.saveLabel({ kind: 'group', tables: ['Book'], name: 'Books' }, 'human')
  const labels = await store.labels()
  expect(labels.groups).toEqual([{ tables: ['Book'], name: 'Books', author: 'human' }])
  expect(labels.areas['/staff']).toEqual({ name: 'Back office', author: 'agent' })
  expect(labels.moves['/sign-in']).toEqual({ area: '/access', author: 'human' })
  await store.saveLabel({ kind: 'move', route: '/sign-in', area: '/sign-in' }, 'human')
  expect((await store.labels()).moves).toEqual({})
  await expect(store.saveLabel({ kind: 'area', area: '/staff', name: 'token=abcdef123456' }, 'agent')).rejects.toThrow()
  await expect(store.saveLabel({ kind: 'area', area: '/staff', name: 'x', extra: 1 }, 'agent')).rejects.toThrow()
  await writeFile(join(root, '.pabalu', 'labels.json'), '{bad')
  expect(await store.labels()).toEqual({ groups: [], areas: {}, moves: {} })
})
