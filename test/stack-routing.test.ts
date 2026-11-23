import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { diagramSummary, explainStep, featureSummary } from '../src/explain/index.js'
import { fixture } from './fixture.js'

test('detects mixed stacks and routes calls through their own schema catalogs', async () => {
  const facts = await scanProject(fixture({
    'package.json': '{"dependencies":{"next":"1","pg":"1","@supabase/supabase-js":"1","@neondatabase/serverless":"1"}}',
    'db/0001_schema.sql': 'create table documents (id int); create table history (id int);',
    'supabase/migrations/0001_schema.sql': 'create table documents (id int);',
    'app/actions.ts': `'use server'
      import { Pool } from 'pg'
      import { Pool as NeonPool } from '@neondatabase/serverless'
      import { createClient } from '@supabase/supabase-js'
      const pool = new Pool()
      const hosted = new NeonPool()
      const remote = createClient('url','key')
      async function run(text: string) {
        const client = await pool.connect()
        try { return await client.query(text) }
        finally { client.release() }
      }
      export async function edit() {
        await run('UPDATE documents SET id = $1 FROM history WHERE documents.id = history.id')
        await remote.from('documents').select('id')
        await hosted.query('SELECT id FROM history')
      }`,
  }))
  expect(facts.stack?.map(item => item.id)).toEqual(['nextjs','supabase','pg','neon'])
  expect(facts.stack?.find(item => item.id === 'pg')?.evidence).toContainEqual({
    file: 'app/actions.ts', line: 2, kind: 'import', detail: 'pg',
  })
  const edit = facts.features.find(feature => feature.name === 'edit')!
  const local = facts.models.find(model => model.file.startsWith('db/'))!
  const remote = facts.models.find(model => model.file.startsWith('supabase/'))!
  expect(local.name).not.toBe(remote.name)
  expect(edit.writes).toEqual([expect.objectContaining({ model:local.name, op:'update' })])
  expect(edit.reads).toEqual(expect.arrayContaining(['history', remote.name]))
  expect(edit.nodes).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind:'write', model:local.name }),
    expect.objectContaining({ kind:'read', model:remote.name }),
  ]))
  expect(edit.unknowns).toEqual([])
  expect(diagramSummary(facts, 'database').join(' ')).toContain('PostgreSQL')
})

test('follows a PostgreSQL function and reports dynamic or uncatalogued tables at the call site', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': `create table history (id int);
      create function record_edit() returns void language sql as $$ insert into history values (1) $$;`,
    'app/actions.ts': `'use server'
      import { Client } from 'pg'
      const client = new Client()
      export async function save(text: string) {
        await client.query('select record_edit()')
        await client.query(text)
        await client.query('select id from absent')
      }`,
  }))
  const save = facts.features.find(feature => feature.name === 'save')!
  expect(save.writes).toEqual([expect.objectContaining({ model:'history', op:'create', via:'function' })])
  expect(save.reads).toEqual([])
  expect(save.unknowns).toEqual(expect.arrayContaining([
    expect.objectContaining({ file:'app/actions.ts', line:6, reason:expect.stringMatching(/SQL text/) }),
    expect.objectContaining({ file:'app/actions.ts', line:7, reason:expect.stringMatching(/absent/) }),
  ]))
})

test('package and schema evidence alone do not turn an unrelated query method into a database edge', async () => {
  const facts = await scanProject(fixture({
    'package.json': '{"dependencies":{"pg":"1"}}',
    'db/0001_schema.sql': 'create table documents (id int);',
    'app/actions.ts': `'use server'
      const local = { query: (text: string) => text }
      export async function show() { return local.query('SELECT id FROM documents') }`,
  }))
  expect(facts.stack?.map(item => item.id)).toEqual(['pg'])
  const show = facts.features.find(feature => feature.name === 'show')!
  expect(show.reads).toEqual([])
  expect(show.writes).toEqual([])
})

test('Neon HTTP queries produce effects when consumed and stay unknown when discarded', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': 'create table documents (id int);',
    'app/actions.ts': `'use server'
      import { neon } from '@neondatabase/serverless'
      const sql = neon('')
      export async function read() { return sql.query('select id from documents').then(result => result) }
      export async function discard() { sql.query('delete from documents') }`,
  }))
  const reads = facts.features.find(feature => feature.name === 'read')!
  expect(reads.reads).toEqual(['documents'])
  expect(reads.unknowns).toEqual([])
  const discarded = facts.features.find(feature => feature.name === 'discard')!
  expect(discarded.writes).toEqual([])
  expect(discarded.unknowns).toEqual([expect.objectContaining({ line:5, reason:expect.stringMatching(/sent/) })])
})

test('traces a React cached server data loader when the page calls it', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': 'create table documents (id int);',
    'lib/load.ts': `import { cache as memoize } from 'react'
      import { Pool } from 'pg'
      const pool = new Pool()
      export const load = memoize(async (id: number) => pool.query('select id from documents where id = $1', [id]))
      export const idle = memoize(async () => pool.query('delete from documents'))`,
    'app/page.tsx': `import { load, idle } from '../lib/load'
      export default async function Page() {
        void idle
        return <div>{(await load(1)).rows.length}</div>
      }`,
  }))
  const page = facts.features.find(feature => feature.kind === 'page-render')
  expect(page?.reads).toEqual(['documents'])
  expect(page?.writes).toEqual([])
})

test('tracks clients through a local native Map and treats pool error handlers as conditional', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': 'create table documents (id int); create table errors (id int);',
    'app/actions.ts': `'use server'
      import { Pool } from 'pg'
      export async function load(key: string) {
        const pools = new Map()
        const pool = new Pool()
        pools.set(key, pool)
        pool.on('error', () => pool.query('insert into errors values (1)'))
        await pool.query('select id from documents')
        await pools.get(key)?.query('select id from documents')
      }`,
  }))
  const load = facts.features.find(feature => feature.name === 'load')!
  expect(load.reads).toEqual(['documents'])
  expect(load.nodes.filter(node => node.kind === 'read').map(node => node.line)).toEqual([8, 9])
  expect(load.writes).toEqual([expect.objectContaining({ model:'errors', op:'create', conditional:true })])
  expect(load.unknowns).toEqual([])
  expect(load.edges).toContainEqual(expect.objectContaining({ label:'if the pool emits an error' }))
})

test('describes a PostgreSQL statement as an attempt even on a normal rollback path', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': 'create table documents (id int);',
    'app/actions.ts': `'use server'
      import { Client } from 'pg'
      const client = new Client()
      export async function trial() {
        await client.query('begin')
        await client.query('insert into documents values (1)')
        await client.query('rollback')
      }`,
  }))
  const trial = facts.features.find(feature => feature.name === 'trial')!
  const write = trial.nodes.find(node => node.kind === 'write')!
  expect(featureSummary(trial).join(' ')).toContain('tries to')
  expect(explainStep(trial, write).rules).toMatch(/roll.*back/i)
})

test('follows a re-exported client and flags unresolved PostgreSQL namespace access', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': 'create table documents (id int);',
    'lib/client.ts': `export { Pool as DatabasePool } from 'pg'`,
    'app/actions.ts': `'use server'
      import pg from 'pg'
      import { DatabasePool } from '../lib/client'
      export async function known() { return new DatabasePool().query('select id from documents') }
      export async function opaque(text: string) { return new pg.native.Pool().query(text) }`,
  }))
  const known = facts.features.find(feature => feature.name === 'known')!
  const opaque = facts.features.find(feature => feature.name === 'opaque')!
  expect(known.reads).toEqual(['documents'])
  expect(known.unknowns).toEqual([])
  expect(opaque.reads).toEqual([])
  expect(opaque.unknowns).toEqual([expect.objectContaining({ line:5, reason:expect.stringMatching(/pg|PostgreSQL/) })])
})

test('reports ambiguous PostgreSQL functions and CTEs without guessing edges', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': `create table documents (id int);
      create function record_edit(int) returns void language sql as $$ insert into documents values (1) $$;
      create function record_edit(text) returns void language sql as $$ delete from documents $$;`,
    'app/actions.ts': `'use server'
      import { Client } from 'pg'
      const client = new Client()
      export async function unknown(parameter: unknown) {
        await client.query('select record_edit($1)', [parameter])
        await client.query('with documents as (select 1 as id) select id from documents')
      }`,
  }))
  const result = facts.features.find(feature => feature.name === 'unknown')!
  expect(result.reads).toEqual([])
  expect(result.writes).toEqual([])
  expect(result.unknowns).toEqual([
    expect.objectContaining({ line:5, reason:expect.stringMatching(/overload/i) }),
    expect.objectContaining({ line:6, reason:expect.stringMatching(/WITH/) }),
  ])
})

test('recognizes native byte conversion in a feature that also queries PostgreSQL', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': 'create table documents (id int);',
    'app/actions.ts': `'use server'
      import { Pool } from 'pg'
      const pool = new Pool()
      export async function get() {
        const encoded = new Uint8Array(new ArrayBuffer(4))
        return pool.query('select id from documents', [encoded])
      }`,
  }))
  const get = facts.features.find(feature => feature.name === 'get')!
  expect(get.reads).toEqual(['documents'])
  expect(get.unknowns).toEqual([])
})

test('reports PostgreSQL callback overloads without claiming their effects', async () => {
  const facts = await scanProject(fixture({
    'db/0001_schema.sql': 'create table documents (id int);',
    'app/actions.ts': `'use server'
      import { Pool } from 'pg'
      const pool = new Pool()
      export async function get() {
        pool.query('select id from documents', (_error, rows) => pool.query(rows.sql))
      }`,
  }))
  const get = facts.features.find(feature => feature.name === 'get')!
  expect(get.reads).toEqual([])
  expect(get.unknowns).toEqual([expect.objectContaining({ line:5, reason:expect.stringMatching(/callbacks/) })])
})
