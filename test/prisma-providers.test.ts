import { describe, expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import type { ProjectFacts } from '../src/shared/index.js'
import { fixture } from './fixture.js'
import { mysqlApp, sqliteApp, sqlserverApp } from './prisma-provider-fixtures.js'

// Answer keys for the three Prisma provider fixtures, written from the fixture source by hand
// before the first scan. For each feature:
//   reads    models the feature reads (include/select/where relations count)
//   writes   Model.op, with .cascade for rows the database deletes through onDelete: Cascade
//            (and Model.update.cascade for onDelete: SetNull)
//   unknowns what Pabalu cannot prove and must say so: nested writes and raw SQL
//            (Pabalu keeps one unknown per call, so a call with three nested writes has one)
interface FeatureKey { reads: string[]; writes: string[]; unknowns: string[] }
interface Key {
  models: Record<string, string | undefined>
  relations: string[]
  keys: Record<string, string[]>
  mapped: Record<string, string>
  features: Record<string, FeatureKey>
}

export const keys: Record<'mysql' | 'sqlite' | 'sqlserver', Key> = {
  mysql: {
    models: { User: 'users', Book: 'books', Author: 'authors', Genre: 'genres', BookGenre: 'book_genres', Order: 'orders', OrderLine: 'order_lines', Review: undefined },
    relations: [
      'Author.books>Book', 'BookGenre.book>Book', 'BookGenre.genre>Genre', 'Genre.parent>Genre',
      'Order.user>User', 'OrderLine.book>Book', 'OrderLine.order>Order', 'Review.book>Book', 'Review.user>User',
    ],
    keys: {
      User: ['email', 'id'], Book: ['id', 'isbn'], Author: ['id'], Genre: ['id', 'slug'], BookGenre: ['bookId', 'genreId'],
      Order: ['id'], OrderLine: ['lineNo', 'orderId'], Review: ['bookId', 'id', 'userId'],
    },
    mapped: { 'User.createdAt': 'created_at', 'Genre.parentId': 'parent_id', 'BookGenre.bookId': 'book_id', 'BookGenre.genreId': 'genre_id', 'Order.userId': 'user_id', 'OrderLine.orderId': 'order_id', 'OrderLine.lineNo': 'line_no', 'OrderLine.bookId': 'book_id' },
    features: {
      'app/books/page.tsx#render': { reads: ['Author', 'Book', 'BookGenre', 'Genre'], writes: [], unknowns: [] },
      'app/genres/page.tsx#render': { reads: ['Genre'], writes: [], unknowns: [] },
      // connectOrCreate may create an Author and a join row: Pabalu reports the nested write.
      'app/actions.ts#createBook': { reads: [], writes: ['Book.create'], unknowns: ['Possible nested write through Book.authors'] },
      'app/actions.ts#rateBook': { reads: [], writes: ['Review.upsert'], unknowns: [] },
      'app/actions.ts#placeOrder': { reads: [], writes: ['Book.update', 'Order.create'], unknowns: [] },
      'app/api/users/[id]/orders/route.ts#GET': { reads: ['Book', 'Order', 'OrderLine'], writes: [], unknowns: [] },
      // Review is onDelete: Cascade; Order is Restrict, so it blocks instead of deleting.
      'app/api/users/[id]/route.ts#DELETE': { reads: [], writes: ['Review.delete.cascade', 'User.delete'], unknowns: [] },
      'app/api/reports/route.ts#GET': { reads: [], writes: [], unknowns: ['$queryRaw'] },
    },
  },
  sqlite: {
    models: { Workspace: undefined, User: undefined, Membership: undefined, Project: 'projects', Task: 'tasks', Label: undefined },
    relations: [
      'Label.tasks>Task', 'Membership.user>User', 'Membership.workspace>Workspace', 'Project.workspace>Workspace',
      'Task.assignee>User', 'Task.creator>User', 'Task.parent>Task', 'Task.project>Project',
    ],
    keys: {
      Workspace: ['id', 'slug'], User: ['email', 'id'], Membership: ['userId', 'workspaceId'], Project: ['id', 'name', 'workspaceId'],
      Task: ['id'], Label: ['id', 'name'],
    },
    mapped: { 'Task.dueAt': 'due_at' },
    features: {
      'app/[workspace]/page.tsx#render': { reads: ['Label', 'Membership', 'Project', 'Task', 'User', 'Workspace'], writes: [], unknowns: [] },
      'app/actions.ts#createTask': {
        reads: [], writes: ['Task.create'],
        // One unknown per call: the first nested relation in schema order names it.
        unknowns: ['Possible nested write through Task.project'],
      },
      'app/actions.ts#saveLabel': { reads: [], writes: ['Label.upsert'], unknowns: [] },
      'app/actions.ts#renameProject': { reads: [], writes: ['Project.update'], unknowns: [] },
      // Deleting a project cascades to its tasks, and through Task.parent to their subtasks.
      'app/actions.ts#mergeProjects': { reads: [], writes: ['Project.delete', 'Task.delete.cascade', 'Task.updateMany'], unknowns: [] },
      'app/api/stats/route.ts#GET': { reads: ['Task'], writes: [], unknowns: ['$queryRaw'] },
      // Workspace -> Membership, Project -> Task (-> subtasks).
      'app/api/workspaces/[id]/route.ts#DELETE': { reads: [], writes: ['Membership.delete.cascade', 'Project.delete.cascade', 'Task.delete.cascade', 'Workspace.delete'], unknowns: [] },
    },
  },
  sqlserver: {
    models: { Department: undefined, Employee: 'employees', Account: 'accounts', Contact: undefined, Deal: undefined },
    relations: [
      'Account.owner>Employee', 'Contact.account>Account', 'Contact.deals>Deal', 'Deal.account>Account',
      'Employee.department>Department', 'Employee.manager>Employee',
    ],
    keys: {
      Department: ['code'], Employee: ['email', 'id'], Account: ['id'], Contact: ['accountId', 'email', 'id'], Deal: ['id'],
    },
    mapped: { 'Employee.fullName': 'full_name', 'Employee.hiredAt': 'hired_at', 'Employee.managerId': 'manager_id', 'Employee.departmentCode': 'department_code', 'Account.ownerId': 'owner_id', 'Contact.accountId': 'account_id', 'Deal.accountId': 'account_id' },
    features: {
      'app/org/page.tsx#render': { reads: ['Department', 'Employee'], writes: [], unknowns: [] },
      'app/actions.ts#hire': { reads: [], writes: ['Employee.create'], unknowns: ['Possible nested write through Employee.department'] },
      'app/actions.ts#saveContact': { reads: [], writes: ['Contact.upsert'], unknowns: [] },
      'app/actions.ts#closeDeal': { reads: [], writes: ['Account.update', 'Deal.update'], unknowns: [] },
      'app/api/pipeline/route.ts#GET': { reads: ['Account', 'Contact', 'Deal', 'Employee'], writes: [], unknowns: ['$queryRaw'] },
      // Contact and Deal are onDelete: Cascade from Account.
      'app/api/accounts/[id]/route.ts#DELETE': { reads: [], writes: ['Account.delete', 'Contact.delete.cascade', 'Deal.delete.cascade'], unknowns: [] },
    },
  },
}

const apps = { mysql: mysqlApp, sqlite: sqliteApp, sqlserver: sqlserverApp }
const uniqueSorted = (items: string[]) => [...new Set(items)].sort()

export function featureFacts(facts: ProjectFacts) {
  return Object.fromEntries(facts.features.map(feature => [feature.file + '#' + feature.name, {
    reads: uniqueSorted(feature.reads),
    writes: uniqueSorted(feature.writes.map(write => write.model + '.' + write.op + (write.via ? '.' + write.via : ''))),
    unknowns: uniqueSorted(feature.unknowns.map(item => item.reason)),
  }]))
}

describe.each(Object.keys(keys) as (keyof typeof keys)[])('the Prisma %s fixture app', provider => {
  const key = keys[provider]
  let facts: ProjectFacts
  test('scans without diagnostics', async () => {
    facts = await scanProject(fixture(apps[provider]), undefined, false, { workers: 1 })
    expect(facts.diagnostics).toEqual([])
  })
  test('reads the tables and their mapped names', () => {
    expect(Object.fromEntries(facts.models.map(model => [model.name, model.mappedName]))).toEqual(key.models)
    expect(facts.models.every(model => model.kind === 'model')).toBe(true)
  })
  test('reads keys and mapped columns', () => {
    expect(Object.fromEntries(facts.models.map(model => [model.name, model.fields.filter(field => field.key).map(field => field.name).sort()]))).toEqual(key.keys)
    const mapped = Object.fromEntries(facts.models.flatMap(model => model.fields.filter(field => field.mappedName).map(field => [model.name + '.' + field.name, field.mappedName!])))
    expect(mapped).toEqual(key.mapped)
  })
  test('reads the declared relations and invents no possible ones', () => {
    expect(facts.declaredRelations.map(link => link.from + '.' + link.field + '>' + link.to).sort()).toEqual(key.relations)
    expect(facts.possibleRelations).toEqual([])
  })
  test('matches the answer key for every feature', () => {
    const found = featureFacts(facts)
    expect(Object.keys(found).sort()).toEqual(Object.keys(key.features).sort())
    for (const [id, expected] of Object.entries(key.features)) {
      const actual = found[id]
      expect({ id, reads: actual.reads, writes: actual.writes }).toEqual({ id, reads: expected.reads, writes: expected.writes })
      expect({ id, unknowns: actual.unknowns.length }).toEqual({ id, unknowns: expected.unknowns.length })
      for (const reason of expected.unknowns) expect(actual.unknowns.some(item => item.includes(reason)), id + ': ' + reason).toBe(true)
    }
  })
})

// Regressions for the two gaps the fixtures found. Both are provider-independent.
describe('Prisma schema details the fixtures depend on', () => {
  const app = (schema: string, route: string) => ({
    'package.json': JSON.stringify({ dependencies: { next: '15.5.0', '@prisma/client': '6.16.0' } }),
    'lib/prisma.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n",
    'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n' + schema,
    'app/api/thing/route.ts': "import { prisma } from '../../../lib/prisma'\n" + route,
  })

  test('an implicit many-to-many is one declared relation, from the model Prisma names A', async () => {
    const facts = await scanProject(fixture(app(
      'model Tag {\n  id Int @id\n  posts Post[]\n}\nmodel Post {\n  id Int @id\n  tags Tag[]\n}\n' +
      'model User {\n  id Int @id\n  followers User[] @relation("follows")\n  following User[] @relation("follows")\n  liked Post[] @relation("likes")\n}\n',
      'export async function GET() { return Response.json(await prisma.tag.findMany()) }\n',
    )), undefined, false, { workers: 1 })
    // `liked` has no back field on Post, which Prisma rejects; nothing is invented for it.
    expect(facts.declaredRelations.map(link => link.from + '.' + link.field + '>' + link.to).sort()).toEqual(['Post.tags>Tag', 'User.followers>User'])
  })

  test('a field typed with an enum the schema never declares stays a plain field, as on SQLite without enums', async () => {
    const facts = await scanProject(fixture(app(
      'model Task {\n  id Int @id\n  status TaskStatus @default(TODO)\n  ownerId Int?\n}\n',
      'export async function GET() { return Response.json(await prisma.task.findMany({ where: { status: "TODO" } })) }\n',
    )), undefined, false, { workers: 1 })
    // Prisma itself refuses the schema; Pabalu reads code, not validity, so it reports nothing and invents nothing.
    expect(facts.diagnostics).toEqual([])
    expect(facts.models.map(model => model.name)).toEqual(['Task'])
    expect(facts.models[0].fields.find(field => field.name === 'status')).toMatchObject({ type: 'TaskStatus', default: 'TODO' })
    expect(facts.declaredRelations).toEqual([])
    expect(featureFacts(facts)['app/api/thing/route.ts#GET']).toEqual({ reads: ['Task'], writes: [], unknowns: [] })
  })

  test('a delete follows onDelete: Cascade, and SetNull (the default for an optional relation) as an update', async () => {
    const facts = await scanProject(fixture(app(
      'model Team {\n  id Int @id\n  members Member[]\n  boards Board[]\n  rooms Room[]\n}\n' +
      'model Member {\n  id Int @id\n  teamId Int\n  team Team @relation(fields: [teamId], references: [id], onDelete: Cascade)\n  notes Note[]\n}\n' +
      'model Note {\n  id Int @id\n  memberId Int\n  member Member @relation(fields: [memberId], references: [id], onDelete: Cascade)\n}\n' +
      'model Board {\n  id Int @id\n  teamId Int?\n  team Team? @relation(fields: [teamId], references: [id])\n}\n' +
      'model Room {\n  id Int @id\n  teamId Int\n  team Team @relation(fields: [teamId], references: [id])\n}\n',
      'export async function DELETE() { await prisma.team.deleteMany({ where: { id: 1 } }); return new Response(null) }\n' +
      'export async function POST() { await prisma.note.delete({ where: { id: 1 } }); return new Response(null) }\n',
    )), undefined, false, { workers: 1 })
    const found = featureFacts(facts)
    // Room is required with no onDelete, so Restrict: it blocks the delete rather than changing.
    expect(found['app/api/thing/route.ts#DELETE'].writes).toEqual(['Board.update.cascade', 'Member.delete.cascade', 'Note.delete.cascade', 'Team.deleteMany'])
    expect(found['app/api/thing/route.ts#POST'].writes).toEqual(['Note.delete'])
    expect(facts.features.find(item => item.method === 'DELETE')!.writes.filter(write => write.via).every(write => write.conditional)).toBe(true)
  })
})
