import { expect, test } from 'vitest'
import { compiler } from '../src/engine/project/compiler.js'
import { readDrizzleSchema } from '../src/engine/drizzle/schema.js'
import type { Diagnostic } from '../src/shared/index.js'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const schema = `import { pgTable as table, uuid, text, integer, foreignKey, pgSchema } from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'
const common = { id: uuid('id').primaryKey() }
export const users = table('users', { ...common, email: text('email').notNull(), tags: text('tag_list').array().default([]) })
export const posts = table('posts', { id: integer(), authorId: uuid().references(() => users.id) })
export const comments = table('comments', t => ({ id: t.integer(), postId: t.integer() }), t => [foreignKey({ columns: [t.postId], foreignColumns: [posts.id] })])
export const drafts = table('drafts', { authorId: uuid() })
export const sessions = pgSchema('auth').table('sessions', { ...missing, id: uuid() })
export const dynamic = table(prefix + 'x', { id: uuid() })
export const links = relations(posts, ({ one, many }) => ({ author: one(users, { fields: [posts.authorId], references: [users.id] }), comments: many(comments) }))`
const input = { 'db/schema.ts': schema, 'drizzle.config.ts': "export default { schema: './db', dialect: 'turso' }",
  'other.ts': "import { sqliteTable } from 'drizzle-orm/sqlite-core'; export const extra = sqliteTable('extra', t => ({ id: t.integer() }))" }

test('reads exported schema symbols, columns, mapped names and evidence for relations', async () => {
  const diagnostics: Diagnostic[] = [], files = new Map(Object.entries(input))
  const catalog = readDrizzleSchema(compiler(files, diagnostics), files, diagnostics)
  expect(catalog.dialect).toBe('turso')
  expect(catalog.tables.get('db/schema.ts#posts')).toBe('posts')
  expect(catalog.relationMap.get('posts')?.get('author')).toBe('users')
  expect(catalog.relationMap.get('posts')?.get('comments')).toBe('comments')
  const facts = await scanProject(fixture(input))
  expect(facts.models.map(m => m.name).sort()).toEqual(['comments','drafts','posts','sessions','users'])
  expect(facts.models.find(m => m.name === 'users')).toMatchObject({ mappedName: 'users', fields: [
    { name:'id', type:'uuid', key:true }, { name:'email', optional:false }, { name:'tags', mappedName:'tag_list', list:true, default:expect.any(String) },
  ] })
  expect(facts.models.find(m => m.name === 'sessions')).toMatchObject({ mappedName:'auth.sessions', fields:[{name:'id'}] })
  expect(facts.models.find(m => m.name === 'comments')?.fields[1]).toMatchObject({ name:'postId', type:'integer',foreignKey:true })
  expect(facts.models.find(m => m.name === 'posts')?.fields[1].foreignKey).toBe(true)
  expect(facts.declaredRelations.map(r => [r.from,r.field,r.to]).sort()).toEqual([['comments','postId','posts'],['posts','authorId','users']])
  expect(facts.possibleRelations).toEqual([expect.objectContaining({ from:'drafts',field:'authorId',to:'users' })])
  expect(diagnostics).toEqual(expect.arrayContaining([8,9].map(line => expect.objectContaining({file:'db/schema.ts',line}))))
})

test('dynamic configs fall back to dialect imports, static globs restrict them', async () => {
  const files = { 'db/a.ts':input['other.ts'], 'db/nested/b.ts': "import { mysqlTable, int } from 'drizzle-orm/mysql-core'; export const b = mysqlTable('b', { id:int() })" }
  const scan = (schema: string) => scanProject(fixture({ ...files, 'drizzle.config.ts': 'export default { schema: ' + schema + ' }' }))
  const fallback = await scan('process.env.SCHEMA')
  expect(fallback.models.map(m => m.name).sort()).toEqual(['b','extra'])
  expect(fallback.diagnostics.filter(d => d.file === 'drizzle.config.ts')).toHaveLength(1)
  expect((await scan("['./db/nested/*.ts']")).models.map(m => m.name)).toEqual(['b'])
})
