import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const schema = `model Parcel {
  id String @id
  status String
  ownerId String?
}
model User {
  id String @id
  enabled Boolean
}`
const database = "import { PrismaClient } from '@prisma/client'; export const db = new PrismaClient()"

function scan(files: Record<string, string>) {
  return scanProject(fixture({ 'prisma/schema.prisma': schema, 'db.ts': database, ...files }))
}

test('60 features sharing guarded helpers finish in under ten seconds', { timeout: 12_000 }, async () => {
  const guards = Array.from({ length: 10 }, (_, index) => `!data.get('field${index}')?.toString().trim()`).join(' || ')
  const features = Array.from({ length: 60 }, (_, index) =>
    `export async function dispatch${index}(data: FormData) { return dispatch(data, 'stage-${index}') }`).join('\n')
  const start = performance.now()
  const facts = await scan({
    'auth.ts': `import NextAuth from 'next-auth'
      export const { auth } = NextAuth({ callbacks: {
        jwt({ token, user }) { if (user) token.sub = user.id; return token },
        session({ session, token }) { if (session.user) session.user.id = token.sub; return session }
      } })`,
    'access.ts': `import { auth } from './auth'
      import { db } from './db'
      const hits = new Map<string, { count: number }>()
      function allow(key: string) {
        const hit = hits.get(key)
        if (!hit) { hits.set(key, { count: 1 }); return true }
        hit.count++
        return hit.count <= 5
      }
      export async function authorize() {
        const session = await auth()
        if (!session?.user?.id || !allow(session.user.id)) throw new Error('Denied')
        const user = await db.user.findUnique({ where: { id: session.user.id } })
        if (!user?.enabled) throw new Error('Denied')
        return user
      }`,
    'dispatch.ts': `import { db } from './db'
      import { authorize } from './access'
      async function transaction<T>(fn: (tx: typeof db) => Promise<T>) {
        for (let attempt = 0; ; attempt++) {
          try { return await db.$transaction(tx => fn(tx)) }
          catch (error) {
            if (attempt >= 4) throw error
            await new Promise(resolve => setTimeout(resolve, 1))
          }
        }
      }
      export async function dispatch(data: FormData, stage: string) {
        const user = await authorize()
        if (${guards}) throw new Error('Invalid input')
        return transaction(tx => tx.parcel.update({
          where: { id: String(data.get('id')) },
          data: { ownerId: user.id, status: stage }
        }))
      }`,
    'actions.ts': "'use server'; import { dispatch } from './dispatch';\n" + features,
  })
  expect(performance.now() - start).toBeLessThan(10_000)
  expect(facts.features).toHaveLength(60)
  for (const feature of facts.features) {
    expect(feature.unknowns, feature.name).toEqual([])
    expect(feature.reads, feature.name).toEqual(['User'])
    expect(feature.writes, feature.name).toEqual([{ model:'Parcel', op:'update', conditional:false }])
  }
})

test('resolves a service object with validation and harmless package callbacks', async () => {
  const facts = await scan({
    'service.ts': `import { db } from './db'
      import { normalize } from 'form-helpers'
      const scrub = (value: string) => value.trim()
      export const parcels = {
        async prepare(data: FormData) {
          const id = String(data.get('id') ?? '').trim()
          if (!id) throw new Error('Missing id')
          const status = normalize(String(data.get('status')), { transform: scrub })
          return { id, status }
        },
        async save(data: FormData) {
          const { id, status } = await this.prepare(data)
          return db.parcel.upsert({ where: { id }, create: { id, status }, update: { status } })
        }
      }`,
    'actions.ts': `'use server'; import { parcels } from './service'
      export async function save(data: FormData) { return parcels.save(data) }`,
  })
  expect(facts.features).toHaveLength(1)
  expect(facts.features[0].unknowns).toEqual([])
  expect(facts.features[0].writes).toEqual([{ model:'Parcel', op:'upsert', conditional:false }])
})

test('resolves a repository class with an injected transaction client', async () => {
  const facts = await scan({
    'repository.ts': `import type { Prisma } from '@prisma/client'
      export class ParcelRepository {
        constructor(private client: Prisma.TransactionClient) {}
        find(id: string) {
          return this.client.parcel.findUnique({ where: { id } })
        }
        archive(id: string) {
          return this.client.parcel.update({ where: { id }, data: { status: 'ARCHIVED' } })
        }
      }`,
    'actions.ts': `'use server'; import { db } from './db'; import { ParcelRepository } from './repository'
      export async function archive(id: string) {
        return db.$transaction(async client => {
          const repository = new ParcelRepository(client)
          if (!(await repository.find(id))) throw new Error('Missing parcel')
          return repository.archive(id)
        })
      }`,
  })
  expect(facts.features).toHaveLength(1)
  expect(facts.features[0].unknowns).toEqual([])
  expect(facts.features[0].reads).toEqual(['Parcel'])
  expect(facts.features[0].writes).toEqual([{ model:'Parcel', op:'update', conditional:false }])
})

test('resolves route handlers using Response.json and early responses', async () => {
  const facts = await scan({
    'app/api/parcels/route.ts': `import { db } from '../../../db'
      export async function GET(req: Request) {
        const url = new URL(req.url)
        const id = url.searchParams.get('id')
        if (!id) return Response.json({ error: 'Missing id' }, { status: 400 })
        const parcel = await db.parcel.findUnique({ where: { id } })
        return Response.json({ parcel })
      }
      export async function POST(req: Request) {
        const { id, status } = await req.json()
        if (typeof id !== 'string' || typeof status !== 'string' || !status.trim()) {
          return Response.json({ error: 'Invalid input' }, { status: 400 })
        }
        const parcel = await db.parcel.create({ data: { id, status } })
        return Response.json({ parcel }, { status: 201 })
      }`,
  })
  expect(facts.features.map(feature => feature.name).sort()).toEqual(['GET','POST'])
  for (const feature of facts.features) expect(feature.unknowns, feature.name).toEqual([])
  expect(facts.features.find(feature => feature.name === 'GET')?.reads).toEqual(['Parcel'])
  expect(facts.features.find(feature => feature.name === 'POST')?.writes).toEqual([
    { model:'Parcel', op:'create', conditional:true },
  ])
})

test('joins callable and client alternatives while retaining both flow predecessors', async () => {
  const facts = await scan({
    'actions.ts': `'use server'; import { db } from './db'
      const methods = {
        prepare() { return db.user.findMany() },
        inspect() { return db.parcel.findMany() }
      }
      function update(id: string) {
        return db.parcel.update({ where: { id }, data: { status: 'READY' } })
      }
      export async function run(flag: boolean) {
        await methods[flag ? 'prepare' : 'inspect']()
        const client = flag ? db : undefined
        await client?.user.findMany()
        return update('shipment')
      }`,
  })
  const [feature] = facts.features
  expect(feature.unknowns).toEqual([])
  expect(feature.reads.sort()).toEqual(['Parcel','User'])
  expect(feature.writes).toEqual([{ model:'Parcel', op:'update', conditional:false }])
  const optionalRead = feature.nodes.find(node => node.kind === 'read' && node.line > 10)
  const methodReads = feature.nodes.filter(node => node.kind === 'read' && node.line < 10)
  expect(methodReads).toHaveLength(2)
  const write = feature.nodes.find(node => node.kind === 'write')
  expect(optionalRead).toBeDefined()
  const [left, right] = methodReads.map(node => feature.edges.find(edge => edge.from === node.id)?.to)
  expect(left).toBeDefined()
  expect(left).toBe(right)
  expect(feature.edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ from:left, to:optionalRead?.id }),
    expect.objectContaining({ from:left, to:write?.id }),
    expect.objectContaining({ from:optionalRead?.id, to:write?.id }),
  ]))
})

test('a promise rejection escapes a synchronous wrapper that simply returns it', async () => {
  const facts = await scan({
    'actions.ts': `'use server'; import { db } from './db'
      async function update(flag: boolean) {
        if (flag) throw new Error('Rejected')
        return db.parcel.update({ data: { status: 'READY' } })
      }
      function forward(flag: boolean) {
        try { return update(flag) } catch { return undefined }
      }
      export async function run(flag: boolean) {
        const result = forward(flag)
        return await result
      }`,
  })
  expect(facts.features[0].unknowns).toEqual([])
  expect(facts.features[0].writes).toEqual([{ model:'Parcel', op:'update', conditional:false }])
})

test('ordinary property mutations stay clear and callback escapes are reported once per site', async () => {
  const facts = await scan({
    'actions.ts': `'use server'; import { db } from './db'; import { getState } from 'adapter'
      function configure(callback: () => unknown) {
        const state = getState()
        state.user.id = 'placeholder'
        state.hit.count++
        delete state.name
        state.callback = callback
      }
      function touch() { return db.parcel.update({ data: { status: 'READY' } }) }
      export function safe() { configure(() => 'constant') }
      export function escape() { configure(touch); configure(touch) }`,
  })
  expect(facts.features.find(feature => feature.name === 'safe')?.unknowns).toEqual([])
  const escape = facts.features.find(feature => feature.name === 'escape')
  expect(escape?.unknowns).toHaveLength(2)
  expect(escape?.unknowns).toEqual(expect.arrayContaining([
    expect.objectContaining({ line:7, reason:expect.stringMatching(/assigned callback may reach/i) }),
    expect.objectContaining({ line:9, reason:expect.stringMatching(/reference sweep may reach/i) }),
  ]))
})

test('conventional actor columns produce possible links to the User model', async () => {
  const facts = await scan({
    'prisma/schema.prisma': `model User {
      id String @id
    }
    model Ticket {
      id String @id
      authorId String
      ownerId String
      creatorId String
      reporterId String
      assigneeId String
      createdBy String
      updated_by_id String
      unrelatedId String
    }`,
  })
  expect(facts.declaredRelations).toEqual([])
  expect(facts.possibleRelations.map(relation => [relation.field,relation.to])).toEqual(
    ['authorId','ownerId','creatorId','reporterId','assigneeId','createdBy','updated_by_id'].map(field => [field,'User']),
  )
})

test('an unconditional loop joins normal and explicit continue back edges', async () => {
  const facts = await scan({
    'actions.ts': `'use server'; import { db } from './db'
      export async function run(flag: boolean) {
        let phase = 0
        for (;;) {
          if (phase === 1) {
            await db.parcel.update({ data: { status: 'READY' } })
            return
          }
          if (phase === 2) return
          if (flag) { phase = 1; continue }
          phase = 2
        }
      }`,
  })
  expect(facts.features[0].unknowns).toEqual([])
  expect(facts.features[0].writes).toEqual([{ model:'Parcel', op:'update', conditional:true }])
})
