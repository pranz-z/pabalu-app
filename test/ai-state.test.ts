import { expect, test } from 'vitest'
import { checkAiFacts } from '../src/ai/check.js'
import { aiFactStates } from '../src/ai/state.js'
import type { AiFact } from '../src/shared/ai.js'
import type { ProjectFacts } from '../src/shared/index.js'

const unknown = { file: 'app/a.ts', line: 3, reason: 'Supabase Storage is not read' }
const source = {
  'main.py': 'def create_user(body):\n    db.insert(users, body)\n',
  'app/a.ts': 'export async function save() {\n  // upload\n  await supabase.storage.from("avatars").upload(f)\n}\n',
}
function parser(): ProjectFacts {
  return {
    features: [{ id: 'app/a.ts#save', name: 'save', file: 'app/a.ts', line: 1, triggers: [], reads: [], writes: [],
      nodes: [{ id: 'n0', kind: 'entry', text: 'save', file: 'app/a.ts', line: 1 }, { id: 'n1', kind: 'unknown', text: 'storage', file: 'app/a.ts', line: 3 }],
      edges: [{ from: 'n0', to: 'n1' }], unknowns: [unknown] }],
    models: [{ name: 'User', kind: 'model', file: 'p.prisma', line: 1, fields: [] }],
    declaredRelations: [], possibleRelations: [], diagnostics: [], pages: [], symbolHashes: {}, unparsedFiles: ['main.py'],
  }
}
const citable = new Set(['main.py', 'app/a.ts'])
const reader = (files: Record<string, string>) => async (file: string) => files[file]
const feature = { kind: 'feature', name: 'create_user', citations: [{ file: 'main.py', line: 1, quote: 'def create_user(body):' }],
  nodes: [{ key: 'w', kind: 'write', text: 'Inserts a user', model: 'User', citations: [{ file: 'main.py', line: 2, quote: 'db.insert(users, body)' }] }], edges: [] }
const fill = { kind: 'fill', unknown, text: 'Uploads to avatars', citations: [{ file: 'app/a.ts', line: 3, quote: 'storage.from("avatars")' }] }

async function stored(items: unknown[]): Promise<AiFact[]> {
  const { accepted, rejected } = await checkAiFacts(items, { facts: parser(), citable, existing: [], read: reader(source), client: 'test', now: '2026-11-27T00:00:00.000Z' })
  expect(rejected).toEqual([])
  return accepted
}

test('unchanged is checked', async () => {
  const views = await aiFactStates(parser(), citable, await stored([feature, fill]), reader(source))
  expect(views.map(view => view.state)).toEqual(['checked', 'checked'])
})

test('edited cited code makes it outdated', async () => {
  const edited = { ...source, 'main.py': 'def create_user(body):\n    db.insert(users, body)  # audited\n' }
  const [view] = await aiFactStates(parser(), citable, await stored([feature]), reader(edited))
  expect(view).toMatchObject({ state: 'outdated', reason: 'code changed since your agent read it' })
})

test('deleted cited code makes it broken', async () => {
  const deleted = { ...source, 'main.py': 'def create_user(body):\n    pass\n' }
  const [view] = await aiFactStates(parser(), citable, await stored([feature]), reader(deleted))
  expect(view.state).toBe('broken')
  expect(view.reason).toContain('quote does not match')
})

test('a removed file makes it broken', async () => {
  const [view] = await aiFactStates(parser(), new Set(['app/a.ts']), await stored([feature]), reader(source))
  expect(view.state).toBe('broken')
})

test('a moved unknown makes the fill broken, not re-attached', async () => {
  const facts = parser()
  facts.features[0].unknowns = [{ ...unknown, line: 4 }]
  facts.features[0].nodes[1].line = 4
  const [view] = await aiFactStates(facts, citable, await stored([fill]), reader(source))
  expect(view.state).toBe('broken')
  expect(view.reason).toContain('unknown')
})

test('a parser that now reads the line retires the fact', async () => {
  const facts = parser()
  facts.features[0].unknowns = []
  facts.features[0].nodes[1] = { id: 'n1', kind: 'external', text: 'upload', file: 'app/a.ts', line: 3 }
  const [view] = await aiFactStates(facts, citable, await stored([fill]), reader(source))
  expect(view.state).toBe('retired')
})

test('a model the parser now reads is retired', async () => {
  const [model] = await stored([{ kind: 'model', name: 'orders', fields: [], citations: [{ file: 'main.py', line: 2, quote: 'db.insert' }] }])
  const facts = parser()
  facts.models.push({ name: 'Order', kind: 'model', file: 'p.prisma', line: 9, mappedName: 'orders', fields: [] })
  const [view] = await aiFactStates(facts, citable, [model], reader(source))
  expect(view.state).toBe('retired')
})

test('a loaded fact that breaks the structural rules is broken', async () => {
  const [good] = await stored([fill])
  const twin = { ...good, id: crypto.randomUUID() }
  const joins = { ...good, id: crypto.randomUUID(), kind: 'node', feature: 'app/a.ts#save', edges: [{ from: 'n0', to: 'n1' }],
    nodes: [{ key: 'x', kind: 'external', text: 'x', citations: [{ file: 'app/a.ts', line: 3, quote: 'storage' }] }] } as unknown as AiFact
  const page = { ...good, id: crypto.randomUUID(), kind: 'page', route: '/p', features: ['ai:missing'] } as unknown as AiFact
  const views = await aiFactStates(parser(), citable, [good, twin, joins, page], reader(source))
  expect(views.map(view => view.state)).toEqual(['checked', 'broken', 'broken', 'broken'])
  expect(views[1].reason).toContain('already has a fill')
  expect(views[3].reason).toContain('no feature')
})
