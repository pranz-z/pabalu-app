import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { schema } from './fastify-fixtures.js'
import { summary } from './express-fixtures.js'

const scan = (files: Record<string, string>) => scanProject(fixture(files), undefined, false, { workers: 1 })
const base = {
  'package.json': JSON.stringify({ dependencies: { fastify: '5.0.0', 'fastify-plugin': '5.0.0', '@prisma/client': '6.0.0' } }),
  'prisma/schema.prisma': schema,
  'plugins/prisma.ts': [
    "import fp from 'fastify-plugin'",
    "import { PrismaClient } from '@prisma/client'",
    'export default fp(async (fastify) => {',
    '  const prisma = new PrismaClient()',
    "  fastify.decorate('prisma', prisma)",
    '})',
  ].join('\n'),
}
const app = (...lines: string[]) => [
  "import Fastify from 'fastify'",
  "import prismaPlugin from './plugins/prisma'",
  "import users from './users'",
  'const app = Fastify()',
  'app.register(prismaPlugin)',
  "app.register(users, { prefix: '/users' })",
  ...lines,
].join('\n')

test('a client put on the server with decorate is followed from routes', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app("app.get('/posts', async () => app.prisma.post.findMany())"),
    'users.ts': [
      'export default async function (fastify) {',
      "  fastify.get('/', async () => fastify.prisma.user.findMany())",
      "  fastify.post('/', async (request) => request.server.prisma.user.create({ data: { email: request.body.email } }))",
      '}',
    ].join('\n'),
  }))
  expect(result['GET /posts']).toEqual({ file: 'app.ts', reads: ['Post'], writes: [], unknowns: [] })
  expect(result['GET /users']).toEqual({ file: 'users.ts', reads: ['User'], writes: [], unknowns: [] })
  expect(result['POST /users']).toMatchObject({ writes: ['User.create'], unknowns: [] })
})

test('a repository built from another decorator is followed through destructuring', async () => {
  const result = summary(await scan({
    ...base,
    'plugins/repository.ts': [
      "import fp from 'fastify-plugin'",
      'function createRepository(fastify) {',
      '  const prisma = fastify.prisma',
      '  return {',
      '    async list() { return prisma.user.findMany() },',
      '    async remove(id) { return prisma.user.delete({ where: { id } }) },',
      '  }',
      '}',
      'export default fp(async function (fastify) {',
      '  const repo = createRepository(fastify)',
      "  fastify.decorate('users', repo)",
      '})',
    ].join('\n'),
    'app.ts': app("import repository from './plugins/repository'", 'app.register(repository)'),
    'users.ts': [
      'export default async function (fastify) {',
      '  const { users } = fastify',
      "  fastify.get('/', async () => users.list())",
      "  fastify.delete('/:id', async (request) => { await users.remove(request.params.id) })",
      '}',
    ].join('\n'),
  }))
  expect(result['GET /users']).toMatchObject({ reads: ['User'], writes: [], unknowns: [] })
  expect(result['DELETE /users/:id'].writes).toEqual(['User.delete'])
})

test('a name decorated twice is not guessed', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app("app.register(async function (scope) { scope.decorate('prisma', { user: { findMany: async () => [] } }) })"),
    'users.ts': "export default async function (fastify) { fastify.get('/', async () => fastify.prisma.user.findMany()) }\n",
  }))
  expect(result['GET /users'].reads).toEqual([])
  expect(result['GET /users'].unknowns.length).toBeGreaterThan(0)
})

test('a placeholder decorator does not hide the branch that uses it', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app("app.decorate('flag', null)"),
    'users.ts': "export default async function (fastify) { fastify.get('/', async () => { if (fastify.flag) return fastify.prisma.user.findMany(); return [] }) }\n",
  }))
  expect(result['GET /users'].reads).toEqual(['User'])
})

test('a call on a decorator set by a package is flagged, and Fastify\'s own members are not', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app("app.get('/raw', async () => app.pg.query('select 1'))", "app.get('/quiet', async () => { app.log.info('x'); return app.hasRoute({ url: '/a' }) })"),
    'users.ts': 'export default async function (fastify) {}\n',
  }))
  expect(result['GET /raw'].unknowns).toEqual(['call.unresolved'])
  expect(result['GET /quiet'].unknowns).toEqual([])
})

test('a hook added by an exported fastify-plugin plugin is not missed', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app("import audit from './audit'", 'app.register(audit)', "app.get('/a', async () => 1)"),
    'audit.ts': "import fp from 'fastify-plugin'\nexport default fp(async (fastify) => { fastify.addHook('onRequest', async () => { await fastify.prisma.auditLog.create({ data: { action: 'x' } }) }) })\n",
    'users.ts': 'export default async function (fastify) {}\n',
  }))
  expect(result['GET /a'].unknowns).toEqual(['fastify.route'])
})

test('a handler written as a function reads decorators through this', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app(),
    'users.ts': [
      'async function list() { return this.prisma.user.findMany() }',
      'export default async function (fastify) {',
      "  fastify.get('/', list)",
      "  fastify.post('/', async function (request) { return this.prisma.user.create({ data: { email: request.body.email } }) })",
      '}',
    ].join('\n'),
  }))
  expect(result['GET /users']).toMatchObject({ reads: ['User'], writes: [], unknowns: [] })
  expect(result['POST /users']).toMatchObject({ writes: ['User.create'], unknowns: [] })
})

test('a function put on the request with decorateRequest is followed', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app("app.decorateRequest('findUsers', async function () { return this.server.prisma.user.findMany() })"),
    'users.ts': "export default async function (fastify) { fastify.get('/', async (request) => request.findUsers()) }\n",
  }))
  expect(result['GET /users']).toMatchObject({ reads: ['User'], writes: [], unknowns: [] })
})

test('a function put on the reply with decorateReply is followed', async () => {
  const result = summary(await scan({
    ...base,
    'app.ts': app("app.decorateReply('sendUsers', async function () { const users = await app.prisma.user.findMany(); return this.send(users) })"),
    'users.ts': "export default async function (fastify) { fastify.get('/', async (request, reply) => reply.sendUsers()) }\n",
  }))
  expect(result['GET /users']).toMatchObject({ reads: ['User'], writes: [], unknowns: [] })
})
