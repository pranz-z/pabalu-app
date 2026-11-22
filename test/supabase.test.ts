import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { inspect } from '../src/changes/inspect.js'
import { explainStep, featureStory, featureSummary } from '../src/explain/index.js'
import { inspectFolder } from '../src/server/apps.js'
import type { Operation } from '../src/changes/operations.js'
import { fixture } from './fixture.js'

const sql = `create table public.notes (id int primary key, body text, owner uuid references auth.users on delete cascade);
create table public.tags (id int primary key, note_id int references notes on delete cascade, label text);
create table public.log (line text);
create function public.archive(n int) returns void language sql as $$ insert into public.log values ('archived') $$;`
const server = `import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
export async function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!url) throw new Error('Not configured')
  const store = await cookies()
  return createServerClient(url, 'k', { cookies: {
    getAll() { return store.getAll() },
    setAll(all) { try { for (const { name, value, options } of all) store.set(name, value, options) } catch { /* page render */ } },
  } })
}
`
const helper = "import { createClient } from '../lib/server'\n"
const action = (code: string) => `export async function a(x: any) { const db = await createClient(); ${code} }`

async function scan(body: string, extra: Record<string, string> = {}, head = helper) {
  const root = fixture({ 'supabase/migrations/0001_init.sql': sql, 'lib/server.ts': server, ...extra, 'app/actions.ts': "'use server'\n" + head + body + '\n' })
  const facts = await scanProject(root)
  return { facts, feature: facts.features.find(feature => feature.name === 'a')! }
}

test.each([
  ['insert', "await db.from('notes').insert({ body: x })", 'create'],
  ['update', "await db.from('notes').update({ body: x }).eq('id', 1)", 'update'],
  ['upsert', "await db.from('notes').upsert({ id: 1 })", 'upsert'],
  ['delete', "await db.from('log').delete().eq('line', x)", 'delete'],
])('%s is an attempted write', async (_, code, op) => {
  const { feature } = await scan(action(code))
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual([expect.objectContaining({ op, conditional: false, attempt: true })])
  const text = featureSummary(feature).join(' ') + featureStory(feature)
  expect(text).toMatch(/tries to/)
  expect(text).not.toMatch(/always (?:creates|updates|deletes)/)
  const step = explainStep(feature, feature.nodes.find(node => node.kind === 'write')!)
  expect(step.what).toMatch(/tries to/)
  expect(step.rules).toMatch(/returns errors/)
})

test('a select reads the table and what it embeds', async () => {
  const { feature } = await scan(action("const { data, error } = await db.from('notes').select('id, body, labels:tags(label)').eq('id', x).maybeSingle(); if (error) return null; return data?.body.trim()"))
  expect(feature.unknowns).toEqual([])
  expect(feature.reads.sort()).toEqual(['notes', 'tags'])
  expect(feature.writes).toEqual([])
  expect(featureSummary(feature).join(' ')).toMatch(/no database writes/)
})

test('a returned error makes a later write "sometimes"', async () => {
  const { feature } = await scan(action("const { error } = await db.from('notes').insert({ body: x }); if (error) return { error: error.message }; await db.from('log').insert({ line: x })"))
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual([
    expect.objectContaining({ model: 'notes', conditional: false }), expect.objectContaining({ model: 'log', conditional: true }),
  ])
})

test('cascades and database functions are "may", never "always"', async () => {
  const { feature } = await scan(action("await db.from('notes').delete().eq('id', x); await db.rpc('archive', { n: x })"))
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual(expect.arrayContaining([
    expect.objectContaining({ model: 'notes', op: 'delete', conditional: false }),
    expect.objectContaining({ model: 'tags', op: 'delete', via: 'cascade', conditional: true }),
    expect.objectContaining({ model: 'log', op: 'create', via: 'function', conditional: true }),
  ]))
  const text = featureSummary(feature).join(' ')
  expect(text).toMatch(/may also delete tags/i)
  expect(text).toMatch(/may create log/i)
})

test.each([
  ['returned from an async function', "return db.from('log').insert({ line: x })"],
  ['then', "return db.from('log').insert({ line: x }).then(({ error }) => !error)"],
  ['Promise.all', "await Promise.all([db.from('log').insert({ line: x })])"],
  ['stored and awaited', "const query = db.from('log').insert({ line: x }); await query"],
  ['schema', "await db.schema('public').from('log').insert({ line: x })"],
])('a query sent by %s counts', async (_, code) => {
  const { feature } = await scan(action(code))
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual([expect.objectContaining({ model: 'log', op: 'create', conditional: false })])
})

test('a discarded query is never sent, and says so', async () => {
  const { feature } = await scan(action("db.from('log').insert({ line: x }); return 1"))
  expect(feature.writes).toEqual([])
  expect(feature.unknowns).toEqual([])
  const step = feature.nodes.find(node => node.call?.name === 'never sent')!
  expect(explainStep(feature, step).what).toMatch(/never sent/)
})

test('a client passed to a helper is followed', async () => {
  const { feature } = await scan(action('await undo(db)') + "\nasync function undo(db: Awaited<ReturnType<typeof createClient>>) { await db.from('log').delete().eq('line', 'x') }")
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual([expect.objectContaining({ model: 'log', op: 'delete' })])
})

test.each([
  ['supabase-js', "import { createClient } from '@supabase/supabase-js'\nconst db = createClient('u', 'k')\n"],
  ['aliased', "import { createClient as make } from '@supabase/supabase-js'\nconst build = make\nconst db = build('u', 'k')\n"],
  ['class', "import { SupabaseClient } from '@supabase/supabase-js'\nconst db = new SupabaseClient('u', 'k')\n"],
  ['re-exported', "import { createClient } from '../lib/raw'\nconst db = createClient('u', 'k')\n"],
])('a %s client is read', async (_, head) => {
  const { feature } = await scan("export async function a() { await db.from('log').insert({ line: 'x' }) }",
    { 'lib/raw.ts': "export { createClient } from '@supabase/supabase-js'\n" }, head)
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual([expect.objectContaining({ model: 'log', op: 'create' })])
})

test('auth reads are steps and auth changes are attempted writes', async () => {
  const { feature } = await scan(action("const { data: { user } } = await db.auth.getUser(); if (!user) throw new Error('Sign in'); await db.auth.signOut()"))
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual([expect.objectContaining({ model: 'Supabase Auth', op: 'auth', attempt: true })])
})

test('creating a user runs triggers on auth.users, deleting one cascades', async () => {
  const extra = { 'supabase/migrations/0002_hook.sql': `create function public.on_user() returns trigger language plpgsql as $$ begin insert into public.log values ('new'); return new; end $$;
create trigger made after insert on auth.users for each row execute function public.on_user();` }
  const signed = await scan(action('await db.auth.signUp({ email: x, password: x })'), extra)
  expect(signed.feature.writes).toContainEqual(expect.objectContaining({ model: 'log', op: 'create', via: 'trigger' }))
  const removed = await scan(action('await db.auth.admin.deleteUser(x)'), extra)
  expect(removed.feature.writes).toContainEqual(expect.objectContaining({ model: 'tags', op: 'delete', via: 'cascade' }))
})

test.each([
  ['dynamic table', 'await db.from(x).insert({})'],
  ['dynamic function', 'await db.rpc(x)'],
  ['dynamic verb', "await (db.from('log') as any)[x]({})"],
  ['dynamic embed', "await db.from('notes').select(x)"],
  ['unknown embed', "await db.from('notes').select('id, secrets(value)')"],
  ['unknown table', "await db.from('elsewhere').insert({})"],
  ['undefined function', "await db.rpc('missing')"],
  ['storage', "await db.storage.from('files').remove([x])"],
  ['edge function', "await db.functions.invoke('send')"],
  ['channel', "await db.channel('room').send({})"],
  ['unlisted auth', 'await db.auth.mfa.unenroll({ factorId: x })'],
  ['unlisted method', "await db.from('log').insert({}).rollback()"],
  ['client to a package', "const { seed } = await import('seed-kit'); await seed(db)"],
  ['query lost in a collection', "const list = new Map(); list.set('q', db.from('log').insert({ line: x })); await list.get('q')"],
  ['query stored and forgotten', "const query = db.from('log').insert({ line: x }); return String(x)"],
  ['callback given away', "setTimeout(async () => { await db.from('log').insert({ line: x }) }, 5)"],
  ['factory by reflection', "const other: any = Reflect.apply(createClient, null, []); await other.from('log').insert({})"],
])('%s is unknown', async (_, code) => {
  expect((await scan(action(code))).feature.unknowns).not.toEqual([])
})

test.each([
  ['other export', "import * as kit from '@supabase/supabase-js'\nexport async function a() { await kit.createClient('u', 'k').from('log').insert({}) }"],
  ['other package', "import { createPagesServerClient } from '@supabase/auth-helpers-nextjs'\nexport async function a() { await createPagesServerClient({}).from('log').insert({}) }"],
])('%s is never clean', async (_, body) => {
  const { feature } = await scan(body, {}, '')
  expect(feature.unknowns.length || feature.writes.length).toBeTruthy()
})

test('no SQL files and broken SQL both leave queries unknown', async () => {
  const body = action("await db.from('notes').insert({ body: x })")
  const none = await scanProject(fixture({ 'lib/server.ts': server, 'app/actions.ts': "'use server'\n" + helper + body }))
  expect(none.features[0].unknowns).not.toEqual([])
  expect((await scan(body, { 'supabase/migrations/0002_bad.sql': 'create table (' })).feature.unknowns).not.toEqual([])
})

test('Prisma and Supabase in one app are both read', async () => {
  const { facts, feature } = await scan(action("await db.from('log').insert({ line: x }); await prisma.log.create({ data: { text: x } })"),
    { 'prisma/schema.prisma': 'model log {\n id String @id\n text String\n}\n' },
    helper + "import { PrismaClient } from '@prisma/client'\nconst prisma = new PrismaClient()\n")
  expect(feature.unknowns).toEqual([])
  expect(feature.writes.map(write => write.model).sort()).toEqual(['log', 'public.log'])
  expect(facts.models.map(model => model.name)).toEqual(expect.arrayContaining(['log', 'public.log']))
})

test('a planned column matches after a new migration, and its baseline survives one', async () => {
  const body = action('return 1')
  const op: Operation = { kind: 'add_field', table: 'notes', field: 'pinned', type: 'bool', optional: false, list: false, default: 'false' }
  const before = inspect((await scan(body)).facts, op)
  expect(before).toMatchObject({ valid: true, matches: false })
  const after = inspect((await scan(body, { 'supabase/migrations/0002_pin.sql': 'alter table notes add column pinned boolean not null default false;' })).facts, op)
  expect(after.matches).toBe(true)
  const other: Operation = { kind: 'add_table', table: 'boards' }
  const start = inspect((await scan(body)).facts, other)
  const added = inspect((await scan(body, { 'supabase/migrations/0002_boards.sql': 'create table boards (id int);' })).facts, other)
  expect(start.valid).toBe(true)
  expect(added.matches).toBe(true)
  const unrelated = inspect((await scan(body, { 'supabase/migrations/0000_other.sql': 'create table other (id int);' })).facts, other)
  expect(unrelated.baseHash).toBe(start.baseHash)
})

test('a Supabase folder counts as an app', () => {
  expect(inspectFolder(['web/supabase/migrations/1_init.sql']).apps).toEqual(['web'])
})

test('a callback that reads an awaited result does not send it again', async () => {
  const { feature } = await scan(action("const { data, error } = await db.from('notes').update({ body: x }).select(); if (error) return ['a'].find(key => error.message.includes(key)); return ['b'].map(key => ({ key, id: data.id }))"))
  expect(feature.unknowns).toEqual([])
})

test.each([
  ['closure from an awaited helper', "const { run } = await make(db); setTimeout(run, 5)"],
  ['client from an awaited helper', "const other = await createClient(); setTimeout(() => { void other.from('log').insert({}).then(() => 1) }, 5)"],
  ['awaited client handed back', "const other = await createClient(); setTimeout(() => other, 5)"],
])('a %s given to a callback is still unknown', async (_, code) => {
  const { feature } = await scan(action(code) + "\nasync function make(db: any) { return { run: async () => { await db.from('log').insert({}) } } }")
  expect(feature.unknowns).not.toEqual([])
})
