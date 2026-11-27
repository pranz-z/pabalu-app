import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { AiFact } from '../src/shared/ai.js'
import { aiFactStore } from '../src/store/ai-facts.js'
import { fixture } from './fixture.js'

function fact(client = 'claude-code'): AiFact {
  return { kind: 'model', name: 'orders', fields: [], citations: [{ file: 'main.py', line: 1, quote: 'orders = []' }],
    id: randomUUID(), client, createdAt: '2026-11-27T00:00:00.000Z', codeHash: 'a'.repeat(64) }
}

test('add then list round-trips', async () => {
  const store = await aiFactStore(fixture({ 'main.py': 'orders\n' }))
  const one = fact()
  await store.add([one])
  expect(await store.list()).toEqual({ facts: [one], failures: [] })
})

test('remove by id and by client', async () => {
  const store = await aiFactStore(fixture({ 'main.py': 'orders\n' }))
  const [a, b, c] = [fact('codex'), fact('codex'), fact('claude-code')]
  await store.add([a, b])
  await store.add([c])
  expect(await store.remove({ ids: [a.id] })).toBe(1)
  expect(await store.remove({ client: 'codex' })).toBe(1)
  expect((await store.list()).facts).toEqual([c])
  expect(await store.remove({ ids: [c.id] })).toBe(1)
  expect((await store.list()).facts).toEqual([])
})

test('concurrent adds keep both batches', async () => {
  const store = await aiFactStore(fixture({ 'main.py': 'orders\n' }))
  await Promise.all([store.add([fact()]), store.add([fact()])])
  expect((await store.list()).facts).toHaveLength(2)
})

test('corrupt and forged batch files are reported, not drawn', async () => {
  const root = fixture({ 'main.py': 'orders\n' })
  const dir = join(root, '.pabalu', 'ai-facts')
  mkdirSync(dir, { recursive: true })
  const name = () => join(dir, randomUUID() + '.json')
  writeFileSync(name(), '{ not json')
  writeFileSync(name(), JSON.stringify({ version: 1, facts: [fact()], pad: 'x'.repeat(1024 * 1024) }))
  writeFileSync(name(), JSON.stringify({ version: 1, facts: [{ ...fact(), state: 'checked' }] }))
  writeFileSync(name(), JSON.stringify({ version: 1, facts: [{ ...fact(), source: 'parser' }] }))
  writeFileSync(join(dir, 'notes.json'), JSON.stringify({ version: 1, facts: [fact()] }))
  const { facts, failures } = await (await aiFactStore(root)).list()
  expect(facts).toEqual([])
  expect(failures).toHaveLength(5)
})

test('a fact id repeated in two files is kept once', async () => {
  const store = await aiFactStore(fixture({ 'main.py': 'orders\n' }))
  const one = fact()
  await store.add([one])
  await store.add([one])
  const { facts, failures } = await store.list()
  expect(facts).toEqual([one])
  expect(failures).toHaveLength(1)
})
