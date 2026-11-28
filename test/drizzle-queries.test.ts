import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const schema = `import { pgTable, integer } from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'
export const users = pgTable('users', { id:integer() })
export const posts = pgTable('posts', { id:integer(), authorId:integer() })
export const comments = pgTable('comments', { id:integer() })
export const links = relations(posts, ({one,many}) => ({ author:one(users), comments:many(comments) }))
export const more = relations(comments, ({one}) => ({ author:one(users) }))`
async function features(body: string, driver = 'node-postgres') {
  const facts = await scanProject(fixture({ 'schema.ts':schema, 'db.ts':"import * as schema from './schema'; import {drizzle} from 'drizzle-orm/"+driver+"'; export const db = drizzle('url',{schema})",
    'app/actions.ts': "'use server'\nimport {db} from '../db'\nimport {users,posts,comments} from '../schema'\nimport {eq,inArray,sql} from 'drizzle-orm'\n" + body }))
  return (name: string) => facts.features.find(f => f.name === name)!
}

test('only consumed core builders emit edges at execution, respecting control flow and provenance', async () => {
  const get = await features(`export async function joined() { return db.selectDistinct().from(posts).leftJoin(users,eq(users.id,posts.authorId)).innerJoin(comments,true).orderBy(users.id).limit(3) }
export async function conditional(x: boolean) { if (x) await db.insert(users).values({id:1}).returning() }
export async function change() { await db.update(posts).set({id:1}).execute(); await db.delete(comments).then(() => 0) }
export async function merge() { return db.insert(users).values({id:1}).onConflictDoUpdate({set:{id:2}}) }
export async function skip() { return db.insert(users).values({id:1}).onConflictDoNothing() }
export async function idle() { const q = db.delete(users) }
function builder() { return db.select().from(posts) }
export async function later() {
  const q = builder()
  return await q
}
export async function nested() { return db.select().from(posts).where(inArray(posts.id,db.select().from(users))) }
export async function unknown(t: any) { return db.select().from(t) }
export async function escaped() { externalConsumer({q:db.delete(posts)}) }
export async function lookalike() { class Other { insert(t: any){return this} select(){return this} from(t: any){return this} } return new Other().select().from(users).insert(posts) }`)
  expect(get('joined').reads.sort()).toEqual(['comments','posts','users'])
  expect(get('joined').unknowns).toEqual([])
  expect(get('conditional').writes).toEqual([{model:'users',op:'create',conditional:true}])
  expect(get('change').writes.map(w=>w.op)).toEqual(['update','delete'])
  expect(get('merge').writes[0].op).toBe('upsert')
  expect(get('skip').writes[0]).toMatchObject({op:'create',attempt:true})
  expect(get('idle')).toMatchObject({writes:[],reads:[],unknowns:[]})
  expect(get('later').nodes.find(n=>n.kind==='read')).toMatchObject({line:14,model:'posts'})
  expect(get('nested').reads.sort()).toEqual(['posts','users'])
  expect(get('unknown').unknowns).toContainEqual(expect.objectContaining({reason:'Cannot resolve the Drizzle table'}))
  expect(get('escaped').unknowns).toContainEqual(expect.objectContaining({reason:'Drizzle query may run elsewhere'}))
  expect(get('lookalike')).toMatchObject({writes:[],reads:[]})
})

test.each(['all','get','run','values'])('SQLite %s executes without an await', async method => {
  const get = await features('export async function rows() { db.select().from(users).'+method+'() }','libsql')
  expect(get('rows')).toMatchObject({reads:['users'],unknowns:[]})
})
