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

test('resolves nested relations through the schema bound to this client', async () => {
  const get = await features(`export async function nested() { return db.query.posts.findMany({with:{author:true,comments:{with:{author:true}}}}) }
export async function partial() { return db.query.posts.findFirst({with:{missing:true,comments:false}}) }`)
  expect(get('nested').reads.sort()).toEqual(['comments','posts','users'])
  expect(get('nested').unknowns).toEqual([])
  expect(get('partial').reads).toEqual(['posts'])
  expect(get('partial').unknowns).toContainEqual(expect.objectContaining({reason:expect.stringContaining('missing')}))
})

test('groups transaction writes, stops after rollback, and consumes batch members', async () => {
  const get = await features(`export async function tx() { return db.transaction(async tx => { await tx.insert(users).values({}); await tx.update(posts).set({id:1}); tx.rollback(); await tx.delete(comments) }) }
export async function batch() { return db.batch([db.insert(users).values({}),db.delete(posts)]) }`)
  expect(get('tx').writes.map(w=>w.model)).toEqual(['users','posts'])
  expect(get('tx').nodes).toContainEqual(expect.objectContaining({kind:'transaction',transactionKey:expect.any(String)}))
  expect(get('tx').nodes).toContainEqual(expect.objectContaining({kind:'stop',text:expect.stringContaining('rollback')}))
  expect(get('tx').unknowns).toEqual([])
  expect(get('batch').writes.map(w=>w.op)).toEqual(['create','delete'])
  expect(get('batch').unknowns).toEqual([])
})

test('raw SQL and unsupported methods keep their source locations', async () => {
  const get = await features("export async function raw(){ await db.execute(sql`select * from users`) }\nexport async function run(){ await db.run(sql`opaque`) }\nexport async function count(){return db.$count(users)}\nexport async function inside(){return db.select().from(posts).where(sql`opaque`)}")
  for (const name of ['raw','run','inside']) expect(get(name).unknowns).toContainEqual(expect.objectContaining({file:'app/actions.ts',reason:"Pabalu doesn't follow Drizzle raw SQL"}))
  expect(get('count').unknowns[0].reason).toBe('Unknown Drizzle client method $count')
  expect(get('inside').reads).toEqual(['posts'])
})

test('tracks a registered CTE and refuses an unregistered CTE', async () => {
  const get = await features(`export async function cte(){ const recent = db.$with('recent').as(db.select().from(posts)); return db.with(recent).select().from(recent) }
export async function invalid(){const recent = db.$with('r').as(db.select().from(posts)); return db.select().from(recent)}`)
  expect(get('cte')).toMatchObject({reads:['posts'],unknowns:[]})
  expect(get('invalid').reads).toEqual([])
  expect(get('invalid').unknowns.length).toBeGreaterThan(0)
})

test('Promise.all consumes direct builders while a nested object stays unexecuted', async () => {
  const get = await features(`export async function parallel() { await Promise.all([Promise.resolve(1),db.update(users).set({id:1}),{pending:db.delete(posts)}]) }`)
  expect(get('parallel').writes).toEqual([{model:'users',op:'update',conditional:false}])
})

test('Promise.all observes alternative builders without turning conditional writes into unconditional ones', async () => {
  const get = await features(`export async function choose(flag: boolean) {
    const q = flag ? db.update(users).set({id:1}) : db.delete(posts)
    await Promise.all([q])
  }`)
  expect(get('choose').writes).toEqual([{model:'users',op:'update',conditional:true},{model:'posts',op:'delete',conditional:true}])
})
