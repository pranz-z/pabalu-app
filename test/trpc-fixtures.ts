import { schema } from './express-fixtures.js'

export { schema }

// A small tRPC v11 API on Prisma: a context function, middleware through `.use`, input validators, nested routers,
// `mergeRouters`, a subscription and a router with a procedure name Pabalu can't read. The answer key was written
// before the reader existed.
export const trpcApp = {
  'package.json': JSON.stringify({ dependencies: { '@trpc/server': '11.0.0', zod: '3.23.0', '@prisma/client': '6.0.0' } }),
  'prisma/schema.prisma': schema,
  'src/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n",
  'src/context.ts': [
    "import { prisma } from './db'",
    'export const createContext = async (opts: { headers: Headers }) => ({ prisma, userId: opts.headers.get(\'x-user\') })',
  ].join('\n'),
  'src/trpc.ts': [
    "import { initTRPC, TRPCError } from '@trpc/server'",
    "import type { createContext } from './context'",
    'const t = initTRPC.context<typeof createContext>().create()',
    'export const router = t.router',
    'export const mergeRouters = t.mergeRouters',
    'export const publicProcedure = t.procedure',
    'const isAuthed = t.middleware(async ({ ctx, next }) => {',
    '  const user = await ctx.prisma.user.findUnique({ where: { id: String(ctx.userId) } })',
    "  if (!user) throw new TRPCError({ code: 'UNAUTHORIZED' })",
    '  return next()',
    '})',
    'export const protectedProcedure = publicProcedure.use(isAuthed)',
    'export const adminProcedure = protectedProcedure.use(async ({ ctx, next }) => {',
    "  await ctx.prisma.auditLog.create({ data: { action: 'admin' } })",
    '  return next()',
    '})',
  ].join('\n'),
  'src/routers/user.ts': [
    "import { z } from 'zod'",
    "import { prisma } from '../db'",
    "import { router, publicProcedure, protectedProcedure } from '../trpc'",
    'export const userRouter = router({',
    '  list: publicProcedure.query(() => prisma.user.findMany()),',
    '  byId: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => prisma.user.findUnique({ where: { id: input.id }, include: { posts: true } })),',
    '  create: protectedProcedure.input(z.object({ email: z.string(), id: z.string() })).mutation(async ({ input }) => {',
    '    return prisma.user.create({ data: { id: input.id, email: input.email } })',
    '  }),',
    '  remove: protectedProcedure.input(z.string()).mutation(async ({ input }) => { await prisma.user.delete({ where: { id: input } }) }),',
    '})',
  ].join('\n'),
  'src/routers/post.ts': [
    "import { prisma } from '../db'",
    "import { router, publicProcedure, adminProcedure } from '../trpc'",
    'const adminRouter = router({',
    "  purge: adminProcedure.mutation(async () => { await prisma.post.deleteMany() }),",
    '})',
    'export const postRouter = router({',
    '  list: publicProcedure.query(async ({ ctx }) => ctx.prisma.post.findMany()),',
    '  admin: adminRouter,',
    '})',
  ].join('\n'),
  'src/routers/stats.ts': [
    "import { observable } from '@trpc/server/observable'",
    "import { prisma } from '../db'",
    "import { router, publicProcedure } from '../trpc'",
    'export const statsRouter = router({',
    '  postCount: publicProcedure.query(() => prisma.post.count()),',
    '  postFeed: publicProcedure.subscription(async function* () { yield await prisma.post.findMany() }),',
    '  postLive: publicProcedure.subscription(() => observable<number>(emit => { prisma.post.count().then(count => emit.next(count)); return () => {} })),',
    '})',
  ].join('\n'),
  'src/routers/legacy.ts': [
    "import { prisma } from '../db'",
    "import { router, publicProcedure } from '../trpc'",
    'const name = process.env.LEGACY_NAME as string',
    'export const legacyRouter = router({',
    "  ping: publicProcedure.query(() => prisma.auditLog.count()),",
    '  [name]: publicProcedure.query(() => 1),',
    '})',
  ].join('\n'),
  'src/routers/index.ts': [
    "import { router, mergeRouters, publicProcedure } from '../trpc'",
    "import { userRouter } from './user'",
    "import { postRouter } from './post'",
    "import { statsRouter } from './stats'",
    "import { legacyRouter } from './legacy'",
    'const core = router({ user: userRouter, post: postRouter, legacy: legacyRouter })',
    'export const appRouter = mergeRouters(core, statsRouter, router({ health: publicProcedure.query(() => "ok") }))',
    'export type AppRouter = typeof appRouter',
  ].join('\n'),
}

export const trpcKey: Record<string, { file: string; reads: string[]; writes: string[]; unknowns: string[] }> = {
  'GET user.list': { file: 'src/routers/user.ts', reads: ['User'], writes: [], unknowns: [] },
  'GET user.byId': { file: 'src/routers/user.ts', reads: ['Post', 'User'], writes: [], unknowns: [] },
  // The auth middleware reads the user and may stop the request, so the write after it is "sometimes".
  'POST user.create': { file: 'src/routers/user.ts', reads: ['User'], writes: ['User.create?'], unknowns: [] },
  'POST user.remove': { file: 'src/routers/user.ts', reads: ['User'], writes: ['User.delete?'], unknowns: [] },
  'GET post.list': { file: 'src/routers/post.ts', reads: ['Post'], writes: [], unknowns: [] },
  'POST post.admin.purge': { file: 'src/routers/post.ts', reads: ['User'], writes: ['AuditLog.create?', 'Post.deleteMany?'], unknowns: [] },
  'GET postCount': { file: 'src/routers/stats.ts', reads: ['Post'], writes: [], unknowns: [] },
  // `observable(emit => …)` hands the callback to the package, so the walker doesn't enter it: the client escapes into it.
  'SUBSCRIBE postLive': { file: 'src/routers/stats.ts', reads: [], writes: [], unknowns: ['call.passed-client', 'client.escapes', 'sweep.reference'] },
  // An async generator is code the walker doesn't follow yet, so the read inside it is an unknown, not a guess.
  'SUBSCRIBE postFeed': { file: 'src/routers/stats.ts', reads: [], writes: [], unknowns: ['code.unsupported', 'sweep.reference'] },
  'GET health': { file: 'src/routers/index.ts', reads: [], writes: [], unknowns: [] },
  'GET legacy.ping': { file: 'src/routers/legacy.ts', reads: ['AuditLog'], writes: [], unknowns: ['trpc.route'] },
}

// A second app in the create-t3-app layout (`createTRPCRouter`, `ctx.db`, a timing middleware, a context type alias, a router in a
// namespace import). Its key was written before the reader first ran on it; none of it was adjusted afterwards.
export const t3App = {
  'package.json': JSON.stringify({ dependencies: { '@trpc/server': '11.0.0', superjson: '2.2.0', '@prisma/client': '6.0.0' } }),
  'prisma/schema.prisma': schema,
  'src/server/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n",
  'src/server/api/trpc.ts': [
    "import { initTRPC } from '@trpc/server'",
    "import superjson from 'superjson'",
    "import { db } from '../db'",
    'export const createTRPCContext = async (opts: { headers: Headers }) => ({ db, ...opts })',
    'type Context = Awaited<ReturnType<typeof createTRPCContext>>',
    'const t = initTRPC.context<Context>().create({ transformer: superjson })',
    'export const createTRPCRouter = t.router',
    'const timing = t.middleware(async ({ next, path }) => { const result = await next(); console.log(path); return result })',
    'export const publicProcedure = t.procedure.use(timing)',
    'export const protectedProcedure = t.procedure.use(timing).use(async ({ ctx, next }) => {',
    "  if (!(await ctx.db.user.findFirst({ where: { email: ctx.headers.get('x-email') ?? '' } }))) throw new Error('no')",
    '  return next()',
    '})',
  ].join('\n'),
  'src/server/api/routers/post.ts': [
    "import { createTRPCRouter, publicProcedure, protectedProcedure } from '../trpc'",
    'export const postRouter = createTRPCRouter({',
    '  latest: publicProcedure.query(({ ctx }) => ctx.db.post.findFirst({ orderBy: { id: "desc" } })),',
    '  create: protectedProcedure.mutation(async ({ ctx }) => ctx.db.post.create({ data: { id: "1", title: "t", authorId: "1" } })),',
    '})',
  ].join('\n'),
  'src/server/api/routers/account.ts': [
    "import { createTRPCRouter, protectedProcedure } from '../trpc'",
    'export const accountRouter = createTRPCRouter({',
    '  rename: protectedProcedure.mutation(async ({ ctx }) => { await ctx.db.user.update({ where: { id: "1" }, data: { name: "x" } }) }),',
    '  close: protectedProcedure.mutation(async ({ ctx }) => { await ctx.db.post.deleteMany(); await ctx.db.user.delete({ where: { id: "1" } }) }),',
    '})',
  ].join('\n'),
  'src/server/api/root.ts': [
    "import { createTRPCRouter } from './trpc'",
    "import { postRouter } from './routers/post'",
    "import * as routers from './routers/account'",
    'export const appRouter = createTRPCRouter({ post: postRouter, account: routers.accountRouter })',
  ].join('\n'),
}

export const t3Key: Record<string, { file: string; reads: string[]; writes: string[]; unknowns: string[] }> = {
  'GET post.latest': { file: 'src/server/api/routers/post.ts', reads: ['Post'], writes: [], unknowns: [] },
  'POST post.create': { file: 'src/server/api/routers/post.ts', reads: ['User'], writes: ['Post.create?'], unknowns: [] },
  'POST account.rename': { file: 'src/server/api/routers/account.ts', reads: ['User'], writes: ['User.update?'], unknowns: [] },
  'POST account.close': { file: 'src/server/api/routers/account.ts', reads: ['User'], writes: ['Post.deleteMany?', 'User.delete?'], unknowns: [] },
}
