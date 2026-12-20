import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const schema = `model Book {
 id String @id
 authorId String
 author Author @relation(fields: [authorId], references:[id])
 AuthorId String
 editorId String
}
model Author {
 id String @id
 books Book[]
}
model Editor {
 id String @id
}`
const db = "import { PrismaClient } from '@prisma/client'; export const db = new PrismaClient()"
const write = 'db.book.update({data:{id:"draft"}})'
async function scan(source: string, files: Record<string,string> = {}) {
  return scanProject(fixture({ 'prisma/schema.prisma':schema, 'db.ts':db, 'actions.ts':"'use server'; import {db} from './db';\n" + source, ...files }))
}

test('handles the canonical cache assignment through a global alias', async () => {
  const result = await scan(`export async function run(){await ${write}}`, {
    'db.ts': "import { PrismaClient } from '@prisma/client'; const globalForPrisma = globalThis as { prisma?: PrismaClient }; export const db = globalForPrisma.prisma ?? new PrismaClient(); if(process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db;",
  })
  expect(result.features[0].writes).toEqual([{model:'Book',op:'update',conditional:false}])
  expect(result.features[0].unknowns).toEqual([])
})

test('does not attribute a lookalike class or an unused dependency to Prisma', async () => {
  const result = await scan(`import {PrismaClient} from 'package'; export function run(){return new PrismaClient().book.update({})}`)
  expect(result.features[0].writes).toEqual([])
  expect(result.features[0].unknowns.map(item => item.reason)).toEqual(["Uses package, which Pabalu can't see inside. It may read or write data"])
})

test('auth and signOut scope callbacks, signIn and handlers may reach authorize', async () => {
  const result = await scan(`import {auth,signOut,signIn} from './auth';
      export async function check(){await auth();await signOut()}
      export async function login(){await signIn('credentials')}`, {
    'auth.ts': `import NextAuth from 'next-auth'; import {db} from './db';
      const config = {providers:[{authorize(){return ${write}}}],callbacks:{session(){return db.book.findMany()}}};
      export const {auth,signOut,signIn,handlers} = NextAuth(config)`,
    'app/api/session/route.ts': "import {handlers} from '../../../auth'; export const GET=handlers.GET",
  })
  const [check, login, handler] = ['check','login','GET'].map(name => result.features.find(item => item.name === name)!)
  expect(check.reads).toEqual(['Book'])
  expect(check.writes).toEqual([])
  expect(check.unknowns).toEqual([])
  for (const feature of [login,handler]) {
    expect(feature.unknowns.map(item => item.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/may reach/)]))
    expect(feature.unknowns.map(item => item.reason)).not.toContain('Unresolved entry callable GET')
  }
})

test('reports effectful escape when the same function also runs locally', async () => {
  const result = await scan(`import pkg from 'package'; function f(tx:any){ return tx.book.update({data:{id:'draft'}}) }
     export async function run(){ await f(db); pkg({nested:[f], client:db}) }`)
  expect(result.features[0].writes).toHaveLength(1)
  expect(result.features[0].unknowns).toHaveLength(1)
  const configured = await scan(`import pkg from 'package'; function f(){return ${write}};
     export async function run(){ await f(); pkg({nested:[f]}) }`)
  expect(configured.features[0].unknowns.map(item=>item.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/may reach/)]))
})

test('a locally empty array cannot hide the same callback escaping elsewhere', async () => {
  const result = await scan(`import pkg from 'package'; function f(){return ${write}};
     export function run(){ [].map(f); pkg({callback:f}) }`)
  expect(result.features[0].unknowns.map(item=>item.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/may reach/)]))
})

test('a synchronous external throw can land in catch and return early', async () => {
  const result = await scan(`export async function run(input:string){try{JSON.parse(input)} catch {return}; await ${write}}`)
  expect(result.features[0].writes).toEqual([{model:'Book',op:'update',conditional:true}])
})

test('keeps a delayed loop effect visible beyond its unroll limit', async () => {
  const result = await scan(`export async function run(){for(let i=0;i<8;i++){if(i===7) await ${write}}}`)
  expect(result.features[0].writes.length + result.features[0].unknowns.length).toBeGreaterThan(0)
})

test('a callback escape can take a branch absent from the locally known invocation', async () => {
  const result = await scan(`import pkg from 'package'; function f(flag:boolean){if(flag) return ${write}};
    export function run(){f(false); pkg(f)}`)
  expect(result.features[0].writes).toEqual([])
  expect(result.features[0].unknowns.map(item => item.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/may reach/)]))
})

test('the sweep follows the client handed to a factory that returns a closure', async () => {
  const result = await scan(`import pkg from 'package'; const factory = (client:any) => ({ handler: () => client.book.update({}) });
    const configured = pkg(factory(db)); export function run(){ return configured() }`)
  expect(result.features[0].writes).toEqual([])
  expect(result.features[0].unknowns.map(item => item.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/may reach|client/i)]))
})

test('class methods receive their static, private and constructor parameter fields', async () => {
  const result = await scan(`class Store {
    constructor(private client=db){}
    static connection = db;
    #cache = db;
    read(){return this.client.book.findMany()}
    change(){return this.#cache.book.update({})}
    static list(){return this.connection.book.findMany()}
  }
  export async function run(){await Store.list();const item=new Store(db); await item.read(); await item.change()}`)
  expect(result.features[0].reads).toEqual(['Book'])
  expect(result.features[0].writes).toEqual([{model:'Book',op:'update',conditional:false}])
  expect(result.features[0].unknowns).toEqual([])
})

test('NextAuth auth alone excludes provider callbacks in inline settings', async () => {
  const result = await scan(`import NextAuth from 'next-auth';
    export async function run(){const {auth}=NextAuth({providers:[{authorize(){return ${write}}}]}); return auth()}`)
  expect(result.features[0].writes).toEqual([])
  expect(result.features[0].unknowns).toEqual([])
})

test('a self-populating direct global cache resolves through its fallback', async () => {
  const result = await scan(`export async function run(){await ${write}}`, {
    'db.ts': "import {PrismaClient} from '@prisma/client'; export const db = globalThis.db || new PrismaClient(); globalThis.db = db;",
  })
  expect(result.features[0].writes).toEqual([{model:'Book',op:'update',conditional:false}])
  expect(result.features[0].unknowns).toEqual([])
})

test('extensions, nested writes and raw or escaped operations are never silently followed', async () => {
  const result = await scan(`export function run(){
    db.$extends({query:{book:{findMany(){return ${write}}}}});
    db.book.create({data:{id:'a',author:{connect:{id:'b'}}}});
    return db.$queryRaw\`select 1\`
  }`)
  expect(result.features[0].writes).toEqual([{model:'Book',op:'create',conditional:false}])
  expect(result.features[0].unknowns.map(item => item.reason)).toEqual(expect.arrayContaining([
    expect.stringMatching(/extension/i), expect.stringMatching(/nested write/i), expect.stringMatching(/queryRaw/i),
  ]))
})

test('reports unsupported frameworks and ORMs by observed use', async () => {
  const result = await scan(`import fastify from 'fastify'; import express from 'express'; import {drizzle} from 'drizzle-orm/postgres-js'; import {DataSource} from 'typeorm'; import knex from 'knex'; import mongoose from 'mongoose'; const server = fastify(); const app = express(); const other = drizzle(''); new DataSource({}); import unused from 'koa'; knex({}); mongoose.connect('');`)
  expect(result.diagnostics.map(item => item.message)).toEqual(expect.arrayContaining([
    'Unsupported framework used through fastify',
  ]))
  // Express is read since the Express and Nest.js entries.
  expect(result.diagnostics.map(item => item.message)).not.toContain('Unsupported framework used through express')
  // Knex is read since the Knex and Kysely reader.
  expect(result.diagnostics.map(item => item.message)).not.toContain('Unsupported ORM used through knex')
  // TypeORM is read since the TypeORM reader.
  expect(result.diagnostics.map(item => item.message)).not.toContain('Unsupported ORM used through typeorm')
  // Mongoose is read since the MongoDB reader.
  expect(result.diagnostics.map(item => item.message)).not.toContain('Unsupported ORM used through mongoose')
  expect(result.diagnostics.map(item => item.message)).not.toContain('Unsupported framework used through koa')
  expect(result.diagnostics.map(item => item.message)).not.toContain('Unsupported ORM used through drizzle-orm/postgres-js')
})

test('depth limits surface uncertainty without aborting a scan', async () => {
  const helpers = Array.from({length:110},(_, index) =>
    `function f${index}(){return ${index < 109 ? `f${index + 1}()` : write}}`).join('\n')
  const result = await scan('export function run(){return f0()}\n' + helpers)
  expect(result.features[0].unknowns.map(item=>item.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/may reach/)]))
})

test('schema diagnostics and fields use actual source lines', async () => {
  const result = await scan('', {'prisma/schema/broken.prisma':'// first\n\nmodel Broken {\n name @id\n}'})
  expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({file:'prisma/schema/broken.prisma',line:4})]))
  expect(result.models.find(item => item.name === 'Book')?.fields.find(item => item.name === 'authorId')?.line).toBe(3)
  expect(result.declaredRelations).toEqual(expect.arrayContaining([expect.objectContaining({field:'author',to:'Author'})]))
  expect(result.possibleRelations).toEqual(expect.arrayContaining([
    expect.objectContaining({field:'AuthorId',to:'Author'}),expect.objectContaining({field:'editorId',to:'Editor'}),
  ]))
  expect(result.possibleRelations.some(item => item.field === 'authorId')).toBe(false)
})

test('repeated helper calls appear at both positions in the flow', async () => {
  const result = await scan(`function read(){return db.book.findMany()} export async function run(){await read(); await ${write}; await read()}`)
  expect(result.features[0].nodes.filter(step => step.kind === 'read' || step.kind === 'write').map(step=>step.kind))
    .toEqual(['read','write','read'])
})

test('bound form actions and named event handlers have triggers', async () => {
  const result = await scan('export async function save(id:string){return id}', {
    'app/page.tsx': `import {save} from '../actions'; function handle(){save.call(null,'draft')} export default function Page(){return <form action={save.bind(null,'draft')}><button onClick={handle}/></form>}`,
  })
  expect(result.features[0].triggers.map(item=>item.kind).sort()).toEqual(['action','call','event'])
})

test('namespace imports follow the referenced member', async () => {
  const result = await scan("import * as helpers from './helpers'; export function run(){return helpers.safe()}", {
    'helpers.ts': `import {db} from './db'; export function safe(){return 'ok'}; export function writes(){return ${write}}`,
  })
  expect(result.features[0].writes).toEqual([])
  expect(result.features[0].unknowns).toEqual([])
})

test('reexports preserve symbol identities and distinguish named routes from direct uses',async () => {
  const result = await scan("export * from './entries'; export {run as missing} from './missing'", {
    'entries.ts': `import {db} from './db'; export function run(){return ${write}}`,
    'client.ts': "import {run} from './actions'; run()",
  })
  expect(result.features).toEqual(expect.arrayContaining([
    expect.objectContaining({id:'actions.ts#run',triggers:[{file:'client.ts',line:1,kind:'call'}]}),
    expect.objectContaining({id:'actions.ts#missing',unknowns:expect.any(Array)}),
  ]))
  expect(result.features.find(item=>item.name==='missing')?.unknowns.length).toBeGreaterThan(0)
})

test('exported types in a server file are not features', async () => {
  const result = await scan("export interface State { ok: boolean }\nexport type Mode = 'a' | 'b'\nexport type { Other } from 'package'\nexport async function run(){ return 1 }")
  expect(result.features.map(feature => feature.name)).toEqual(['run'])
})
