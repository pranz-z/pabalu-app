import type { ProjectFacts } from '../src/shared/index.js'

export const schema = `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
model User {
  id    String  @id
  email String  @unique
  name  String?
  posts Post[]
}
model Post {
  id       String @id
  title    String
  authorId String
  author   User   @relation(fields: [authorId], references: [id])
}
model AuditLog {
  id     Int    @id @default(autoincrement())
  action String
}
`

// A small Express API on Prisma. The answer key below was written before the reader existed.
export const expressApp = {
  'package.json': JSON.stringify({ dependencies: { express: '4.21.0', '@prisma/client': '6.0.0' } }),
  'prisma/schema.prisma': schema,
  'src/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n",
  'src/middleware/audit.ts': [
    "import type { Request, Response, NextFunction } from 'express'",
    "import { prisma } from '../db'",
    'export async function audit(req: Request, res: Response, next: NextFunction) {',
    '  await prisma.auditLog.create({ data: { action: req.method + " " + req.path } })',
    '  next()',
    '}',
  ].join('\n'),
  'src/middleware/auth.ts': [
    "import type { Request, Response, NextFunction } from 'express'",
    "import { prisma } from '../db'",
    'export async function requireUser(req: Request, res: Response, next: NextFunction) {',
    "  const user = await prisma.user.findUnique({ where: { id: String(req.header('x-user')) } })",
    '  if (!user) return res.status(401).end()',
    '  next()',
    '}',
  ].join('\n'),
  'src/controllers/users.ts': [
    "import type { Request, Response, NextFunction } from 'express'",
    "import { prisma } from '../db'",
    'type Handler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>',
    'const catchAsync = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res, next)).catch(next)',
    'export const list = catchAsync(async (req, res) => { res.json(await prisma.user.findMany()) })',
    'export const create = catchAsync(async (req, res) => { const user = await prisma.user.create({ data: req.body }); res.status(201).json(user) })',
    'export const show = async (req: Request, res: Response) => { res.json(await prisma.user.findUnique({ where: { id: req.params.id }, include: { posts: true } })) }',
    'export async function remove(req: Request, res: Response) { await prisma.user.delete({ where: { id: req.params.id } }); res.status(204).end() }',
    'export async function unused() { await prisma.user.deleteMany() }',
  ].join('\n'),
  'src/routes/users.ts': [
    "import { Router } from 'express'",
    "import { requireUser } from '../middleware/auth'",
    "import * as users from '../controllers/users'",
    'const router = Router()',
    "router.get('/', users.list)",
    "router.post('/', requireUser, users.create)",
    "router.route('/:id').get(users.show).delete(requireUser, users.remove)",
    'export default router',
  ].join('\n'),
  'src/routes/posts.js': [
    "const express = require('express')",
    "const { prisma } = require('../db')",
    "const paths = require('./paths')",
    'const router = express.Router()',
    'function validate(req, res, next) { if (!req.body || !req.body.title) return res.status(400).end(); next() }',
    "router.get('/', async (req, res) => res.json(await prisma.post.findMany()))",
    "router.post('/', [validate], async (req, res) => { await prisma.post.create({ data: req.body }); res.end() })",
    'router.get(paths.stats, async (req, res) => res.json(await prisma.post.count()))',
    'module.exports = router',
  ].join('\n'),
  'src/routes/paths.js': "module.exports = { stats: process.env.STATS_PATH }\n",
  'src/routes/admin.ts': [
    "import express from 'express'",
    "import { prisma } from '../db'",
    'export const adminRouter = express.Router()',
    "adminRouter.delete('/purge', async (_req, res) => { await prisma.post.deleteMany(); res.end() })",
  ].join('\n'),
  'src/app.ts': [
    "import express from 'express'",
    "import usersRouter from './routes/users'",
    "import { adminRouter } from './routes/admin'",
    "import { audit } from './middleware/audit'",
    'const app = express()',
    'app.use(express.json())',
    "app.get('/health', (_req, res) => { res.json({ ok: true }) })",
    'app.use(audit)',
    "app.use('/api/users', usersRouter)",
    "app.use('/api/posts', require('./routes/posts'))",
    'app.use(process.env.ADMIN_PREFIX as string, adminRouter)',
    'app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { console.error(err); res.status(500).end() })',
    'export default app',
  ].join('\n'),
  'src/server.ts': "import app from './app'\napp.listen(3000)\n",
}

// `?` marks a write that only happens on some paths. Middleware can end a request, so writes behind it are `?`.
export const expressKey: Record<string, { file: string; reads: string[]; writes: string[]; unknowns: string[] }> = {
  'GET /health': { file: 'src/app.ts', reads: [], writes: [], unknowns: [] },
  'GET /api/users': { file: 'src/routes/users.ts', reads: ['User'], writes: ['AuditLog.create?'], unknowns: [] },
  // Amended after the first scan: the Prisma reader already flags `data: req.body`, whose fields it can't see.
  'POST /api/users': { file: 'src/routes/users.ts', reads: ['User'], writes: ['AuditLog.create?', 'User.create?'], unknowns: ['prisma.query'] },
  'GET /api/users/:id': { file: 'src/routes/users.ts', reads: ['Post', 'User'], writes: ['AuditLog.create?'], unknowns: [] },
  'DELETE /api/users/:id': { file: 'src/routes/users.ts', reads: ['User'], writes: ['AuditLog.create?', 'User.delete?'], unknowns: [] },
  'GET /api/posts': { file: 'src/routes/posts.js', reads: ['Post'], writes: ['AuditLog.create?'], unknowns: [] },
  'POST /api/posts': { file: 'src/routes/posts.js', reads: [], writes: ['AuditLog.create?', 'Post.create?'], unknowns: ['prisma.query'] },
  'GET /api/posts/…': { file: 'src/routes/posts.js', reads: ['Post'], writes: ['AuditLog.create?'], unknowns: ['express.route'] },
  'DELETE /…/purge': { file: 'src/routes/admin.ts', reads: [], writes: ['AuditLog.create?', 'Post.deleteMany?'], unknowns: ['express.route'] },
}

export function summary(facts: ProjectFacts) {
  return Object.fromEntries(facts.features.map(feature => [feature.method + ' ' + feature.route, {
    file: feature.file,
    reads: [...new Set(feature.reads.map(read => read.split('.')[0]))].sort(),
    writes: feature.writes.map(write => write.model + '.' + write.op + (write.conditional ? '?' : '')).sort(),
    unknowns: feature.unknowns.map(item => item.cause ?? '').sort(),
  }]))
}

