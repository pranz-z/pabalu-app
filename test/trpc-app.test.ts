import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { trpcApp, trpcKey, t3App, t3Key, schema } from './trpc-fixtures.js'
import { summary } from './express-fixtures.js'

const scan = (files: Record<string, string>) => scanProject(fixture(files), undefined, false, { workers: 1 })
const manifest = () => JSON.stringify({ dependencies: { '@trpc/server': '11.0.0', '@prisma/client': '6.0.0' } })
const base = { 'prisma/schema.prisma': schema, 'db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n" }

test('the tRPC fixture app matches its answer key', async () => {
  const facts = await scan(trpcApp)
  expect(facts.stack?.map(item => item.id)).toContain('trpc')
  expect(summary(facts)).toEqual(trpcKey)
  const create = facts.features.find(feature => feature.route === 'user.create')!
  expect(create.method).toBe('POST')
  expect(create.id).toBe('src/routers/user.ts#POST user.create@7')
})

test('a tRPC project is not reported as an unsupported framework, and a plain project gets no procedures', async () => {
  const facts = await scan({ 'package.json': manifest(), ...base, 'app.ts': "import { initTRPC } from '@trpc/server'\nimport { prisma } from './db'\nconst t = initTRPC.create()\nexport const appRouter = t.router({ a: t.procedure.query(() => prisma.user.findMany()) })\n" })
  expect(facts.diagnostics.map(item => item.message).filter(message => /Unsupported framework/.test(message))).toEqual([])
  expect(facts.features.map(feature => feature.method + ' ' + feature.route)).toEqual(['GET a'])
  const none = await scan({ 'package.json': manifest(), ...base, 'app.ts': "import { prisma } from './db'\nexport const router = (x: unknown) => x\nexport const a = router({ a: { query: () => prisma.user.findMany() } })\n" })
  expect(none.features).toEqual([])
})

test('destructured t, t.router written as a plain name, plain-object nesting and v10 style createRouter all read', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'trpc.ts': "import { initTRPC } from '@trpc/server'\nconst t = initTRPC.create()\nexport const { router, procedure, middleware } = t\n",
    'app.ts': [
      "import { router, procedure } from './trpc'",
      "import { prisma } from './db'",
      'export const appRouter = router({',
      '  a: procedure.query(() => prisma.user.findMany()),',
      "  nested: { b: procedure.mutation(() => prisma.auditLog.create({ data: { action: 'b' } })) },",
      '})',
    ].join('\n'),
  })
  expect(summary(facts)).toEqual({
    'GET a': { file: 'app.ts', reads: ['User'], writes: [], unknowns: [] },
    'POST nested.b': { file: 'app.ts', reads: [], writes: ['AuditLog.create'], unknowns: [] },
  })
})

test('middleware from .use is walked before the resolver and its writes are conditional', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'app.ts': [
      "import { initTRPC } from '@trpc/server'",
      "import { prisma } from './db'",
      'const t = initTRPC.create()',
      'const guarded = t.procedure.use(async ({ next }) => { await prisma.user.findFirst(); return next() })',
      "export const appRouter = t.router({ go: guarded.mutation(async () => { await prisma.post.deleteMany() }), open: t.procedure.mutation(async () => { await prisma.post.deleteMany() }) })",
    ].join('\n'),
  })
  const result = summary(facts)
  expect(result['POST go']).toMatchObject({ reads: ['User'], writes: ['Post.deleteMany?'] })
  expect(result['POST open']).toMatchObject({ reads: [], writes: ['Post.deleteMany'] })
})

test('a create-t3-app style project (written separately, key fixed before the first scan) matches its key', async () => {
  const facts = await scan(t3App)
  expect(summary(facts)).toEqual(t3Key)
})

test('routers embedded with the shorthand `{ users }` keep their key in the path', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'trpc.ts': "import { initTRPC } from '@trpc/server'\nconst t = initTRPC.create()\nexport const router = t.router\nexport const mergeRouters = t.mergeRouters\nexport const publicProcedure = t.procedure\n",
    'users.ts': "import { prisma } from './db'\nimport { publicProcedure, router } from './trpc'\nconst list = publicProcedure.query(() => prisma.user.findMany())\nexport const users = router({ list })\n",
    'index.ts': "import { mergeRouters, router } from './trpc'\nimport { users } from './users'\nexport const appRouter = mergeRouters(router({ users }))\n",
  })
  expect(summary(facts)).toEqual({ 'GET users.list': { file: 'users.ts', reads: ['User'], writes: [], unknowns: [] } })
})

test('what a middleware adds with next({ ctx }) is there for the resolver', async () => {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { '@trpc/server': '11.0.0', '@prisma/client': '6.0.0' } }),
    'prisma/schema.prisma': schema,
    'db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n",
    'router.ts': [
      "import { initTRPC } from '@trpc/server'",
      "import { prisma } from './db'",
      'const t = initTRPC.create()',
      'const withDb = t.middleware(({ next }) => next({ ctx: { db: prisma } }))',
      'export const app = t.router({',
      '  list: t.procedure.use(withDb).query(({ ctx }) => ctx.db.user.findMany()),',
      '  inline: t.procedure.use(({ ctx, next }) => next({ ctx: { ...ctx, database: prisma } })).query(({ ctx }) => ctx.database.post.findMany()),',
      '})',
    ].join('\n'),
  }), undefined, false, { workers: 1 })
  expect(Object.fromEntries(Object.entries(summary(facts)).map(([route, found]) => [route, found.reads]))).toEqual({ 'GET list': ['User'], 'GET inline': ['Post'] })
})
