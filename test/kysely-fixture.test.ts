import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

// A small project tracker on Kysely. The answer key below was written before the first scan.
const files = {
  'package.json': JSON.stringify({ dependencies: { next: '15', kysely: '0.28', pg: '8' } }),
  'src/db/types.ts': [
    "import type { Generated, ColumnType } from 'kysely'",
    'export interface UserTable { id: Generated<number>; email: string; name: string | null }',
    'export interface ProjectTable { id: Generated<number>; owner_id: number; title: string; archived: ColumnType<boolean, boolean | undefined, boolean> }',
    'export interface TaskTable { id: Generated<number>; project_id: number; label: string; done: boolean }',
    'export interface AuditTable { id: Generated<number>; action: string }',
    'export interface DB { users: UserTable; projects: ProjectTable; tasks: TaskTable; audit_log: AuditTable }',
  ].join('\n'),
  'src/db/index.ts': [
    "import { Kysely, PostgresDialect } from 'kysely'", "import { Pool } from 'pg'", "import type { DB } from './types'",
    'export const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: process.env.DATABASE_URL }) }) })',
  ].join('\n'),
  'migrations/2024_01_01_init.ts': [
    "import { Kysely, sql } from 'kysely'",
    'export async function up(db: Kysely<any>): Promise<void> {',
    "  await db.schema.createTable('users').addColumn('id', 'serial', col => col.primaryKey()).addColumn('email', 'varchar(255)', col => col.notNull().unique()).addColumn('name', 'text').execute()",
    "  await db.schema.createTable('projects').addColumn('id', 'serial', col => col.primaryKey()).addColumn('owner_id', 'integer', col => col.references('users.id').onDelete('cascade').notNull()).addColumn('title', 'text', col => col.notNull()).addColumn('archived', 'boolean', col => col.defaultTo(false).notNull()).execute()",
    "  await db.schema.createTable('tasks').addColumn('id', 'serial', col => col.primaryKey()).addColumn('project_id', 'integer', col => col.notNull()).addColumn('label', 'text').addColumn('done', 'boolean', col => col.defaultTo(sql`false`)).addForeignKeyConstraint('tasks_project_fk', ['project_id'], 'projects', ['id'], cb => cb.onDelete('cascade')).execute()",
    '}',
    "export async function down(db: Kysely<any>) { await db.schema.dropTable('tasks').execute(); await db.schema.dropTable('projects').execute(); await db.schema.dropTable('users').execute() }",
  ].join('\n'),
  'app/api/projects/route.ts': [
    "import { db } from '../../../src/db'",
    "export async function GET() { return Response.json(await db.selectFrom('projects as p').innerJoin('users as u', 'u.id', 'p.owner_id').select(['p.id', 'p.title', 'u.email']).where('p.archived', '=', false).execute()) }",
    "export async function POST(req: Request) { const body = await req.json(); const project = await db.insertInto('projects').values({ owner_id: body.owner, title: body.title, archived: false }).returningAll().executeTakeFirstOrThrow(); await db.insertInto('audit_log').values({ action: 'project.create' }).execute(); return Response.json(project) }",
  ].join('\n'),
  'app/api/projects/[id]/route.ts': [
    "import { db } from '../../../../src/db'",
    "export async function GET(req: Request, { params }: { params: { id: string } }) { const withTasks = new URL(req.url).searchParams.has('tasks'); const row = await db.selectFrom('projects').selectAll().where('id', '=', Number(params.id)).$if(withTasks, qb => qb.where(eb => eb.exists(eb.selectFrom('tasks').select('tasks.id').whereRef('tasks.project_id', '=', 'projects.id')))).executeTakeFirst(); return Response.json(row) }",
    "export async function DELETE(_: Request, { params }: { params: { id: string } }) { await db.deleteFrom('projects').where('id', '=', Number(params.id)).execute(); return new Response(null, { status: 204 }) }",
    "export async function PATCH(req: Request, { params }: { params: { id: string } }) { const { title } = await req.json(); await db.updateTable('projects').set({ title }).where('id', '=', Number(params.id)).execute(); return new Response(null, { status: 204 }) }",
  ].join('\n'),
  'app/api/tasks/route.ts': [
    "import { db } from '../../../src/db'",
    "export async function GET(req: Request) { const uid = Number(new URL(req.url).searchParams.get('user')); return Response.json(await db.with('mine', qb => qb.selectFrom('projects').where('owner_id', '=', uid).select('id')).selectFrom('tasks').innerJoin('mine', 'mine.id', 'tasks.project_id').selectAll('tasks').execute()) }",
    'export async function POST(req: Request) {',
    '  const body = await req.json()',
    '  const task = await db.transaction().execute(async (trx) => {',
    "    const project = await trx.selectFrom('projects').select('id').where('id', '=', body.projectId).executeTakeFirstOrThrow()",
    "    const row = await trx.insertInto('tasks').values({ project_id: project.id, label: body.label, done: false }).returning('id').executeTakeFirstOrThrow()",
    "    await trx.insertInto('users').values({ email: body.email, name: null }).onConflict(oc => oc.column('email').doNothing()).execute()",
    '    return row',
    '  })',
    '  return Response.json(task)',
    '}',
    "export async function PUT(req: Request) { const body = await req.json(); await db.insertInto('tasks').values({ id: body.id, project_id: body.projectId, label: body.label, done: true }).onConflict(oc => oc.column('id').doUpdateSet({ done: true })).execute(); return new Response(null, { status: 204 }) }",
  ].join('\n'),
  'app/api/report/route.ts': [
    "import { db } from '../../../src/db'",
    "export async function GET() { return Response.json(await db.selectFrom('tasks').select(({ fn }) => [fn.count<number>('id').as('n')]).where('done', '=', true).executeTakeFirst()) }",
  ].join('\n'),
  'app/api/raw/route.ts': [
    "import { sql } from 'kysely'", "import { db } from '../../../src/db'",
    'export async function GET() { const result = await sql<{ n: number }>`select count(*) as n from users`.execute(db); return Response.json(result.rows) }',
  ].join('\n'),
}

test('the Kysely fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(files), undefined, false, { workers: 1 })
  const feature = (method: string, file: string) => facts.features.find(item => item.method === method && item.file === file)!
  const writes = (method: string, file: string) => feature(method, file).nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort()
  const reads = (method: string, file: string) => [...new Set(feature(method, file).nodes.filter(node => node.kind === 'read').map(node => node.model))].sort()
  const reasons = (method: string, file: string) => feature(method, file).unknowns.map(item => item.reason)

  expect(facts.stack?.map(item => item.id)).toContain('kysely')
  expect(facts.models.map(model => model.name).sort()).toEqual(['audit_log', 'projects', 'tasks', 'users'])
  expect(facts.models.find(model => model.name === 'projects')!.fields.map(field => field.name)).toEqual(['id', 'owner_id', 'title', 'archived'])
  expect(facts.models.find(model => model.name === 'audit_log')!.fields.map(field => field.name)).toEqual(['id', 'action'])
  expect(facts.declaredRelations.map(link => link.from + '.' + link.field + '>' + link.to).sort()).toEqual(['projects.owner_id>users', 'tasks.project_id>projects'])

  expect(reads('GET', 'app/api/projects/route.ts')).toEqual(['projects', 'users'])
  expect(writes('POST', 'app/api/projects/route.ts')).toEqual(['audit_log.create', 'projects.create'])
  expect(reads('GET', 'app/api/projects/[id]/route.ts')).toEqual(['projects', 'tasks'])
  expect(writes('DELETE', 'app/api/projects/[id]/route.ts')).toEqual(['projects.delete', 'tasks.delete.cascade'])
  expect(writes('PATCH', 'app/api/projects/[id]/route.ts')).toEqual(['projects.update'])
  expect(reads('GET', 'app/api/tasks/route.ts')).toEqual(['projects', 'tasks'])
  expect(reads('POST', 'app/api/tasks/route.ts')).toEqual(['projects'])
  expect(writes('POST', 'app/api/tasks/route.ts')).toEqual(['tasks.create', 'users.create'])
  expect(writes('PUT', 'app/api/tasks/route.ts')).toEqual(['tasks.upsert'])
  expect(reads('GET', 'app/api/report/route.ts')).toEqual(['tasks'])
  expect(reasons('GET', 'app/api/raw/route.ts').join(' ')).toContain('raw SQL')
  expect(reads('GET', 'app/api/raw/route.ts')).toEqual([])
  for (const [method, file] of [['GET', 'app/api/projects/route.ts'], ['POST', 'app/api/projects/route.ts'], ['GET', 'app/api/projects/[id]/route.ts'], ['DELETE', 'app/api/projects/[id]/route.ts'], ['PATCH', 'app/api/projects/[id]/route.ts'],
    ['GET', 'app/api/tasks/route.ts'], ['POST', 'app/api/tasks/route.ts'], ['PUT', 'app/api/tasks/route.ts'], ['GET', 'app/api/report/route.ts']]) {
    expect([method, file, reasons(method, file)]).toEqual([method, file, []])
  }
})
