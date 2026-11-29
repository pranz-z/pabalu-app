import { expect, test } from 'vitest'
import { checkAiFacts, type CheckContext } from '../src/ai/check.js'
import type { AiFactView } from '../src/shared/ai.js'
import type { ProjectFacts } from '../src/shared/index.js'

const files: Record<string, string> = {
  'main.py': ['from db import db', '', '@app.post("/users")', 'def create_user(body):', '    db.insert(users, body)', '    return body'].join('\n'),
  'crlf.py': 'def a():\r\n\treturn  db.select(users)\r\n',
  'app/a.ts': ['import { db } from "./db"', '', 'export async function save() {', '  // write', '  await db.user.create({})', '', '', '  await supabase.storage.from("avatars").upload(f)', '}'].join('\n'),
}
const unknown = { file: 'app/a.ts', line: 8, reason: 'Supabase Storage is not read' }
function parserFacts(): ProjectFacts {
  return {
    features: [{
      id: 'app/a.ts#save', name: 'save', file: 'app/a.ts', line: 3, triggers: [], reads: [], writes: [],
      nodes: [
        { id: 'n0', kind: 'entry', text: 'save', file: 'app/a.ts', line: 3 },
        { id: 'n1', kind: 'write', text: 'create User', file: 'app/a.ts', line: 5 },
        { id: 'n2', kind: 'unknown', text: 'storage', file: 'app/a.ts', line: 8 },
      ],
      edges: [{ from: 'n0', to: 'n1' }, { from: 'n1', to: 'n2' }], unknowns: [unknown],
    }],
    models: [{ name: 'User', kind: 'model', file: 'prisma/schema.prisma', line: 1, mappedName: 'users',
      fields: [{ name: 'email', type: 'String', optional: false, list: false, file: 'prisma/schema.prisma', line: 2 }] }],
    declaredRelations: [], possibleRelations: [], diagnostics: [], pages: [], symbolHashes: {},
    unparsedFiles: ['main.py', 'crlf.py'],
  }
}
function context(existing: AiFactView[] = []): CheckContext {
  const facts = parserFacts()
  return {
    facts, existing, client: 'claude-code', now: '2026-11-27T12:00:00.000Z',
    citable: new Set(['app/a.ts', 'prisma/schema.prisma', ...facts.unparsedFiles!]),
    read: async file => files[file],
  }
}
const cite = (line = 5, quote = 'db.insert(users, body)', extra = {}) => ({ file: 'main.py', line, quote, ...extra })
const feature = (overrides: Record<string, unknown> = {}) => ({
  kind: 'feature', name: 'create_user', route: '/users', method: 'POST', citations: [cite(4, 'def create_user(body):')],
  nodes: [{ key: 'save', kind: 'write', text: 'Inserts a user', model: 'users', op: 'insert', citations: [cite()] }],
  edges: [], ...overrides,
})
async function reason(item: unknown, ctx = context()) {
  const { accepted, rejected } = await checkAiFacts([item], ctx)
  expect(accepted).toHaveLength(0)
  expect(rejected).toHaveLength(1)
  return rejected[0].reason
}

test('accepts a cited Python feature', async () => {
  const { accepted, rejected } = await checkAiFacts([feature()], context())
  expect(rejected).toEqual([])
  expect(accepted[0]).toMatchObject({ kind: 'feature', client: 'claude-code', createdAt: '2026-11-27T12:00:00.000Z' })
  expect(accepted[0].codeHash).toMatch(/^[a-f0-9]{64}$/)
})

test('missing file', async () => {
  expect(await reason(feature({ citations: [{ file: 'nope.py', line: 1, quote: 'import nothing' }] }))).toContain('not in the project')
})
test('line past end', async () => {
  expect(await reason(feature({ citations: [cite(88, 'db.insert(users)')] }))).toContain('past the end')
})
test('wrong quote', async () => {
  expect(await reason(feature({ citations: [cite(5, 'db.delete(users)')] }))).toContain('quote does not match')
})
test('missing symbol', async () => {
  expect(await reason(feature({ citations: [cite(5, 'db.insert', { symbol: 'remove_user' })] }))).toContain('symbol')
})
test('a symbol must be a whole identifier', async () => {
  expect(await reason(feature({ citations: [cite(5, 'db.insert', { symbol: 'inser' })] }))).toContain('symbol')
  const { accepted } = await checkAiFacts([feature({ citations: [cite(5, 'db.insert', { symbol: 'insert' })] })], context())
  expect(accepted).toHaveLength(1)
})
test('.env citation', async () => {
  expect(await reason(feature({ citations: [{ file: '.env', line: 1, quote: 'SECRET_KEY_NAME' }] }))).toContain('not in the project')
})
test('gitignored file', async () => {
  expect(await reason(feature({ citations: [{ file: 'ignored.py', line: 1, quote: 'import nothing' }] }))).toContain('not in the project')
})
test('secret in quote', async () => {
  expect(await reason(feature({ citations: [cite(5, 'password = "hunter2hunter2"')] }))).toContain('secret')
})
test('duplicate of a parser node', async () => {
  const node = { kind: 'node', feature: 'app/a.ts#save', edges: [],
    nodes: [{ key: 'w', kind: 'write', text: 'creates', citations: [{ file: 'app/a.ts', line: 5, quote: 'db.user.create' }] }] }
  expect(await reason(node)).toContain('the parser already reads this')
})
test('fill for a non-existent unknown', async () => {
  const fill = { kind: 'fill', unknown: { ...unknown, line: 7 }, text: 'Uploads the avatar',
    citations: [{ file: 'app/a.ts', line: 8, quote: 'storage.from("avatars")' }] }
  expect(await reason(fill)).toContain('no such unknown')
})
test('edge between two parser nodes', async () => {
  const node = { kind: 'node', feature: 'app/a.ts#save', edges: [{ from: 'n0', to: 'n2' }],
    nodes: [{ key: 'up', kind: 'external', text: 'uploads', citations: [{ file: 'app/a.ts', line: 8, quote: 'upload(f)' }] }] }
  expect(await reason(node)).toContain('two parser steps')
})
test('node on a missing feature', async () => {
  const node = { kind: 'node', feature: 'app/b.ts#gone', edges: [],
    nodes: [{ key: 'up', kind: 'external', text: 'uploads', citations: [cite()] }] }
  expect(await reason(node)).toContain('no feature')
})
test('over 2000 stored', async () => {
  const stored = Array.from({ length: 2000 }, () => ({ state: 'checked' } as AiFactView))
  expect(await reason(feature(), context(stored))).toContain('2000')
})
test('a model the parser already reads', async () => {
  expect(await reason({ kind: 'model', name: 'user', fields: [], citations: [cite()] })).toContain('the parser already reads this')
})
test('a step on an unknown table', async () => {
  const bad = feature({ nodes: [{ key: 'save', kind: 'write', text: 'Inserts', model: 'orders', citations: [cite()] }] })
  expect(await reason(bad)).toContain('orders')
})

test('quote matches across CRLF and tabs', async () => {
  const fact = feature({ citations: [{ file: 'crlf.py', line: 1, endLine: 2, quote: 'def a(): return db.select(users)' }] })
  const { accepted, rejected } = await checkAiFacts([fact], context())
  expect(rejected).toEqual([])
  expect(accepted).toHaveLength(1)
})

test('normalizes citation paths', async () => {
  const { accepted } = await checkAiFacts([feature({ citations: [{ file: '.\\main.py', line: 4, quote: 'def create_user' }] })], context())
  expect((accepted[0] as { citations: { file: string }[] }).citations[0].file).toBe('main.py')
})

test('one bad fact does not block the rest', async () => {
  const { accepted, rejected } = await checkAiFacts([feature(), feature({ citations: [cite(88, 'db.insert(users)')] }), feature()], context())
  expect(accepted).toHaveLength(2)
  expect(rejected.map(item => item.index)).toEqual([1])
})

test('a fill and a model later in the batch can be used', async () => {
  const model = { kind: 'model', name: 'orders', fields: [], citations: [cite()] }
  const uses = feature({ nodes: [{ key: 'save', kind: 'write', text: 'Inserts', model: 'orders', citations: [cite()] }] })
  const fill = { kind: 'fill', unknown, text: 'Uploads the avatar to the avatars bucket',
    citations: [{ file: 'app/a.ts', line: 8, quote: 'storage.from("avatars").upload(f)' }] }
  const { accepted, rejected } = await checkAiFacts([model, uses, fill, fill], context())
  expect(accepted).toHaveLength(3)
  expect(rejected[0]).toMatchObject({ index: 3 })
  expect(rejected[0].reason).toContain('already')
})

test('a line cannot lead into a parser step', async () => {
  const node = { kind: 'node', feature: 'app/a.ts#save', edges: [{ from: 'up', to: 'n1' }],
    nodes: [{ key: 'up', kind: 'external', text: 'uploads', citations: [{ file: 'app/a.ts', line: 8, quote: 'upload(f)' }] }] }
  expect(await reason(node)).toContain('cannot lead into a parser step')
})

test('a line cannot leave a parser check or stop', async () => {
  const ctx = context()
  ctx.facts.features[0].nodes.push({ id: 'c1', kind: 'check', text: 'ok?', file: 'app/a.ts', line: 4 })
  const node = { kind: 'node', feature: 'app/a.ts#save', edges: [{ from: 'c1', to: 'up' }],
    nodes: [{ key: 'up', kind: 'external', text: 'uploads', citations: [{ file: 'app/a.ts', line: 8, quote: 'upload(f)' }] }] }
  expect(await reason(node, ctx)).toContain('cannot leave a parser check or stop')
})
