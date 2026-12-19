import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

// A small blog on Knex. The answer key below was written before the first scan.
const files = {
  'package.json': JSON.stringify({ dependencies: { next: '15', knex: '3.1', pg: '8' } }),
  'db/migrations/20240101_init.js': [
    'exports.up = function (knex) {',
    '  return knex.schema',
    "    .createTable('authors', (t) => { t.increments('id'); t.string('email').notNullable().unique(); t.string('name') })",
    "    .createTable('posts', (t) => { t.increments('id'); t.integer('author_id').unsigned().notNullable().references('id').inTable('authors').onDelete('CASCADE'); t.string('title').notNullable(); t.text('body'); t.timestamps(true, true) })",
    '}',
    "exports.down = function (knex) { return knex.schema.dropTable('posts').dropTable('authors') }",
  ].join('\n'),
  'db/migrations/20240102_comments.ts': [
    "import type { Knex } from 'knex'",
    'export async function up(knex: Knex): Promise<void> {',
    "  await knex.schema.createTable('comments', (table) => {",
    "    table.uuid('id').primary()",
    "    table.integer('post_id').notNullable()",
    "    table.foreign('post_id').references('posts.id').onDelete('CASCADE')",
    "    table.string('author_email')",
    "    table.boolean('approved').defaultTo(false)",
    '  })',
    "  await knex.schema.createTable('tags', t => { t.increments(); t.string('label') })",
    "  await knex.schema.alterTable('posts', t => { t.integer('views').defaultTo(0) })",
    '}',
    "export async function down(knex: Knex) { await knex.schema.dropTable('tags'); await knex.schema.dropTable('comments') }",
  ].join('\n'),
  'lib/db.ts': "import knex from 'knex'\nexport const db = knex({ client: 'pg', connection: process.env.DATABASE_URL })\n",
  'lib/posts.ts': [
    "import { db } from './db'",
    "export function listPosts() { return db('posts as p').join('authors as a', 'a.id', 'p.author_id').select('p.id', 'p.title', 'a.name').orderBy('p.created_at', 'desc') }",
    "export async function findAuthor(email: string) { return db('authors').where({ email }).first() }",
  ].join('\n'),
  'app/api/posts/route.ts': [
    "import { db } from '../../../lib/db'", "import { listPosts, findAuthor } from '../../../lib/posts'",
    'export async function GET() { return Response.json(await listPosts()) }',
    "export async function POST(req: Request) { const body = await req.json(); const author = await findAuthor(body.email); if (!author) return new Response(null, { status: 404 }); const [post] = await db('posts').insert({ author_id: author.id, title: body.title, body: body.body }).returning('*'); return Response.json(post) }",
  ].join('\n'),
  'app/api/posts/[id]/route.ts': [
    "import { db } from '../../../../lib/db'",
    "export async function GET(_: Request, { params }: { params: { id: string } }) { const post = await db('posts').where('id', params.id).first(); const comments = await db('comments').where({ post_id: params.id, approved: true }); return Response.json({ post, comments }) }",
    "export async function DELETE(_: Request, { params }: { params: { id: string } }) { await db('posts').where('id', params.id).del(); return new Response(null, { status: 204 }) }",
    "export async function PATCH(_: Request, { params }: { params: { id: string } }) { await db('posts').where({ id: params.id }).increment('views', 1); return new Response(null, { status: 204 }) }",
  ].join('\n'),
  'app/api/comments/route.ts': [
    "import { db } from '../../../lib/db'",
    'export async function POST(req: Request) {',
    '  const body = await req.json()',
    '  await db.transaction(async (trx) => {',
    "    const post = await trx('posts').where('id', body.postId).first()",
    "    if (!post) throw new Error('no post')",
    "    await trx('comments').insert({ id: crypto.randomUUID(), post_id: post.id, author_email: body.email })",
    "    await trx('authors').insert({ email: body.email }).onConflict('email').ignore()",
    '  })',
    '  return new Response(null, { status: 201 })',
    '}',
  ].join('\n'),
  'app/api/search/route.ts': [
    "import { db } from '../../../lib/db'",
    "export async function GET(req: Request) { const q = new URL(req.url).searchParams.get('q') ?? ''; return Response.json(await db('posts').whereIn('author_id', db('authors').select('id').where('name', 'ilike', q)).whereRaw('lower(title) like ?', [q])) }",
  ].join('\n'),
  'app/api/stats/route.ts': [
    "import { db } from '../../../lib/db'",
    "export async function GET() { const since = new Date(Date.now() - 86400000); const recent = await db.with('recent', db('posts').where('created_at', '>', since)).select('*').from('recent'); const total = await db('comments').count('id as n').first(); return Response.json({ recent, total }) }",
  ].join('\n'),
  'app/api/admin/route.ts': [
    "import { db } from '../../../lib/db'",
    "export async function POST() { await db.raw('TRUNCATE comments'); return new Response(null, { status: 204 }) }",
    "export async function DELETE() { await db('tags').truncate(); return new Response(null, { status: 204 }) }",
  ].join('\n'),
}

test('the Knex fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(files), undefined, false, { workers: 1 })
  const feature = (method: string, file: string) => facts.features.find(item => item.method === method && item.file === file)!
  const writes = (method: string, file: string) => feature(method, file).nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort()
  const reads = (method: string, file: string) => [...new Set(feature(method, file).nodes.filter(node => node.kind === 'read').map(node => node.model))].sort()
  const reasons = (method: string, file: string) => feature(method, file).unknowns.map(item => item.reason)

  expect(facts.stack?.map(item => item.id)).toContain('knex')
  expect(facts.models.map(model => model.name).sort()).toEqual(['authors', 'comments', 'posts', 'tags'])
  expect(facts.models.find(model => model.name === 'posts')!.fields.map(field => field.name)).toEqual(['id', 'author_id', 'title', 'body', 'created_at', 'updated_at', 'views'])
  expect(facts.models.find(model => model.name === 'tags')!.fields.map(field => field.name)).toEqual(['id', 'label'])
  expect(facts.declaredRelations.map(link => link.from + '.' + link.field + '>' + link.to).sort()).toEqual(['comments.post_id>posts', 'posts.author_id>authors'])
  expect(facts.diagnostics.filter(item => /Knex|Unsupported ORM/.test(item.message))).toEqual([])

  expect(reads('GET', 'app/api/posts/route.ts')).toEqual(['authors', 'posts'])
  expect(reads('POST', 'app/api/posts/route.ts')).toEqual(['authors'])
  expect(writes('POST', 'app/api/posts/route.ts')).toEqual(['posts.create'])
  expect(reads('GET', 'app/api/posts/[id]/route.ts')).toEqual(['comments', 'posts'])
  expect(writes('DELETE', 'app/api/posts/[id]/route.ts')).toEqual(['comments.delete.cascade', 'posts.delete'])
  expect(writes('PATCH', 'app/api/posts/[id]/route.ts')).toEqual(['posts.update'])
  expect(reads('POST', 'app/api/comments/route.ts')).toEqual(['posts'])
  expect(writes('POST', 'app/api/comments/route.ts')).toEqual(['authors.create', 'comments.create'])
  expect(reads('GET', 'app/api/search/route.ts')).toEqual(['authors', 'posts'])
  expect(reads('GET', 'app/api/stats/route.ts')).toEqual(['comments', 'posts'])
  expect(writes('DELETE', 'app/api/admin/route.ts')).toEqual(['tags.delete'])
  expect(reasons('POST', 'app/api/admin/route.ts').join(' ')).toContain('raw SQL')
  expect(writes('POST', 'app/api/admin/route.ts')).toEqual([])
  for (const [method, file] of [['GET', 'app/api/posts/route.ts'], ['POST', 'app/api/posts/route.ts'], ['GET', 'app/api/posts/[id]/route.ts'], ['DELETE', 'app/api/posts/[id]/route.ts'], ['PATCH', 'app/api/posts/[id]/route.ts'],
    ['POST', 'app/api/comments/route.ts'], ['GET', 'app/api/search/route.ts'], ['GET', 'app/api/stats/route.ts'], ['DELETE', 'app/api/admin/route.ts']]) {
    expect([method, file, reasons(method, file)]).toEqual([method, file, []])
  }
})
