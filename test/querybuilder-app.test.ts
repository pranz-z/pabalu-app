import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const kyselyBase = {
  'package.json': JSON.stringify({ dependencies: { next: '15', kysely: '0.28' } }),
  'db/types.ts': 'export interface DB { posts: { id: number; title: string; userId: number }; users: { id: number; name: string }; messages: { id: number; postId: number } }',
}

async function kysely(files: Record<string, string>) {
  const facts = await scanProject(fixture({ ...kyselyBase, ...files }), undefined, false, { workers: 1 })
  const feature = facts.features.find(item => item.file.startsWith('app/'))!
  return {
    facts,
    reads: [...new Set(feature.nodes.filter(node => node.kind === 'read').map(node => node.model))].sort(),
    writes: feature.nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort(),
    reasons: feature.unknowns.map(item => item.reason),
    where: feature.unknowns.map(item => item.file + ':' + item.line + ':' + (item as any).column),
  }
}

test('Kysely: sql re-exported through the app, and callbacks inside select arrays', async () => {
  const result = await kysely({
    'db/index.ts': "import { Kysely } from 'kysely'\nimport type { DB } from './types'\nexport const db = new Kysely<DB>({} as any)\nexport { sql } from 'kysely'\n",
    'app/page.tsx': [
      "import { db, sql } from '../db'",
      "export default async function Page() { const rows = await db.selectFrom('posts').innerJoin('users', 'users.id', 'posts.userId').select(['posts.id', sql<boolean>`posts.title is not null`.as('titled'), (eb) => eb.selectFrom('messages').select(eb.fn.countAll<string>().as('n')).whereRef('messages.postId', '=', 'posts.id').as('count')]).execute(); return <p>{rows.length}</p> }",
    ].join('\n'),
  })
  expect(result.reads).toEqual(['messages', 'posts', 'users'])
  expect([result.where, result.reasons]).toEqual([[], []])
})

test('Kysely: CamelCasePlugin names the same tables as snake_case migrations', async () => {
  const result = await kysely({
    'db/types.ts': 'export interface DB { userSession: { id: string; userId: string } }',
    'db/migrations/001.ts': "import { Kysely } from 'kysely'\nexport async function up(db: Kysely<any>) { await db.schema.createTable('user_session').addColumn('id', 'varchar', col => col.primaryKey()).addColumn('user_id', 'text').execute() }\n",
    'db/index.ts': "import { Kysely, CamelCasePlugin } from 'kysely'\nimport type { DB } from './types'\nexport const db = new Kysely<DB>({ plugins: [new CamelCasePlugin()] } as any)\n",
    'app/page.tsx': "import { db } from '../db'\nexport default async function Page() { const rows = await db.selectFrom('userSession').selectAll().execute(); return <p>{rows.length}</p> }",
  })
  expect(result.facts.models.map(model => model.name)).toEqual(['user_session'])
  expect(result.reads).toEqual(['user_session'])
  expect(result.reasons).toEqual([])
})

test('Knex: migrations are read when only a wrapper package is listed', async () => {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { pg: '8', '@nestjsplus/knex': '1' } }),
    'src/db/migrations/001_users.js': "exports.up = async function (knex) {\n  await knex.schema.createTable('users', function (t) { t.increments('id'); t.string('email').notNullable().default('x') })\n}\nexports.down = async knex => knex.schema.dropTable('users')\n",
  }), undefined, false, { workers: 1 })
  expect((facts.stack ?? []).map(item => item.id)).toContain('knex')
  expect(facts.models.map(model => model.name)).toEqual(['users'])
  // `default` is Knex's alias of `defaultTo`.
  expect(facts.diagnostics.map(item => item.message)).not.toContain("Pabalu can't read this schema change")
})
