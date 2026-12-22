import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { fastifyApp, fastifyKey, schema } from './fastify-fixtures.js'
import { summary } from './express-fixtures.js'

const scan = (files: Record<string, string>) => scanProject(fixture(files), undefined, false, { workers: 1 })
const manifest = (extra: Record<string, string> = {}) => JSON.stringify({ dependencies: { fastify: '5.0.0', '@prisma/client': '6.0.0', ...extra } })
const base = { 'prisma/schema.prisma': schema, 'db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n" }

test('the Fastify fixture app matches its answer key', async () => {
  const facts = await scan(fastifyApp)
  expect(facts.stack?.map(item => item.id)).toContain('fastify')
  expect(summary(facts)).toEqual(fastifyKey)
  expect(facts.diagnostics.filter(item => item.message.startsWith('Unsupported framework'))).toEqual([])
  const create = facts.features.find(feature => feature.route === '/api/users' && feature.method === 'POST')!
  expect(create.id).toBe('src/plugins/users.ts#POST /api/users@6')
})

test('a Fastify project is not reported as an unsupported framework', async () => {
  const facts = await scan({ 'package.json': manifest(), ...base, 'app.js': "const fastify = require('fastify')()\nfastify.get('/a', async () => 1)\n" })
  expect(facts.diagnostics.map(item => item.message).filter(message => /Unsupported framework/.test(message))).toEqual([])
  expect(facts.features.map(feature => feature.method + ' ' + feature.route)).toEqual(['GET /a'])
})

test('Fastify hooks on the instance run before every route registered after them', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'app.js': [
      "const fastify = require('fastify')()",
      "const { prisma } = require('./db')",
      "fastify.addHook('preHandler', async (request, reply) => { await prisma.auditLog.create({ data: { action: 'x' } }) })",
      "fastify.addHook('onRequest', async (request, reply) => { await prisma.user.findMany() })",
      "fastify.get('/a', async () => 1)",
    ].join('\n'),
  })
  // onRequest runs before preHandler whatever the order of addHook calls: the audit write is behind the user read.
  expect(summary(facts)).toEqual({ 'GET /a': { file: 'app.js', reads: ['User'], writes: ['AuditLog.create?'], unknowns: [] } })
})

test('a fastify-plugin wrapped plugin that adds hooks leaves an unknown on the routes beside it', async () => {
  const facts = await scan({
    'package.json': manifest({ 'fastify-plugin': '5.0.0' }), ...base,
    'app.js': [
      "const fastify = require('fastify')()",
      "const fp = require('fastify-plugin')",
      "const { prisma } = require('./db')",
      "fastify.register(fp(async function (instance) { instance.addHook('onRequest', async () => { await prisma.auditLog.create({ data: { action: 'x' } }) }) }))",
      "fastify.get('/a', async () => 1)",
    ].join('\n'),
  })
  expect(summary(facts)['GET /a'].unknowns).toEqual(['fastify.route'])
})

test('a Fastify route whose options or spread hooks Pabalu cannot read is flagged', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'app.js': [
      "const fastify = require('fastify')()",
      "const options = require('./options')",
      "fastify.get('/a', options, async () => 1)",
      "fastify.route({ method: process.env.M, url: '/b', handler: async () => 1 })",
    ].join('\n'),
    'options.js': 'module.exports = require(\'./make\')()\n',
    'make.js': 'module.exports = () => ({ onRequest: [] })\n',
  })
  const result = summary(facts)
  expect(result['GET /a'].unknowns).toEqual(['fastify.route'])
  expect(result['ALL /b'].unknowns).toEqual(['fastify.route'])
})

test('a plain Node project without fastify gets no Fastify routes', async () => {
  const facts = await scan({ 'package.json': JSON.stringify({ dependencies: { '@prisma/client': '6.0.0' } }), ...base, 'app.js': "const fastify = { get() {} }\nfastify.get('/users', () => 1)\n" })
  expect(facts.features).toEqual([])
})

const autoloaded = {
  'package.json': manifest({ '@fastify/autoload': '6.0.0', 'fastify-plugin': '5.0.0' }), ...base,
  'src/server.ts': "import Fastify from 'fastify'\nimport fp from 'fastify-plugin'\nimport app from './app'\nconst server = Fastify()\nserver.register(fp(app))\n",
  'src/app.ts': [
    "import path from 'node:path'",
    "import autoload from '@fastify/autoload'",
    "import type { FastifyInstance, FastifyPluginOptions } from 'fastify'",
    'export default async function app(fastify: FastifyInstance, opts: FastifyPluginOptions) {',
    "  fastify.register(autoload, { dir: path.join(import.meta.dirname, 'routes'), autoHooks: true, cascadeHooks: true, options: { ...opts } })",
    '}',
  ].join('\n'),
  'src/routes/home.ts': "export default async function (fastify) { fastify.get('/', async () => 1) }\n",
  'src/routes/api/autohooks.ts': "import { prisma } from '../../../db'\nexport default async function (fastify) { fastify.addHook('onRequest', async () => { await prisma.user.findMany() }) }\n",
  'src/routes/api/index.ts': "export default async function (fastify) { fastify.get('/', async () => 1) }\n",
  // An index file stands for its folder: autoload skips the files beside it.
  'src/routes/api/helper.ts': "export default async function (fastify) { fastify.get('/helper', async () => 1) }\n",
  'src/routes/api/posts/index.ts': "import { prisma } from '../../../../db'\nexport default async function (fastify) { fastify.get('/:id', async () => prisma.post.findMany()) }\n",
}
const routes = (facts: Awaited<ReturnType<typeof scan>>) => Object.fromEntries(facts.features.map(feature =>
  [feature.method + ' ' + feature.route, { reads: [...feature.reads].sort(), flagged: feature.unknowns.some(item => item.cause === 'fastify.route') }]))

test('autoloaded plugins take their folder as prefix, with the autohooks above them', async () => {
  expect(routes(await scan(autoloaded))).toEqual({
    'GET /': { reads: [], flagged: false },
    'GET /api': { reads: ['User'], flagged: false },
    'GET /helper': { reads: [], flagged: true },
    'GET /api/posts/:id': { reads: ['Post', 'User'], flagged: false },
  })
})

test('autoload options that move routes are applied, and the ones Pabalu can\'t apply are flagged', async () => {
  const app = (options: string) => ({ ...autoloaded, 'src/app.ts': autoloaded['src/app.ts'].replace(/autoHooks: true.*options: \{ \.\.\.opts \}/, options) })
  const files = (options: string) => scan({ ...app(options), 'src/routes/users/_id/index.ts': "export default async function (fastify) { fastify.get('/x', async () => 1) }\n" }).then(routes)
  const params = await files("routeParams: true, options: { prefix: '/v1' }")
  expect(params['GET /v1/users/:id/x']).toEqual({ reads: [], flagged: false })
  // Without autoHooks the hooks file is a plugin like any other, and its hooks stay inside it.
  expect(params['GET /v1/api/posts/:id']).toEqual({ reads: ['Post'], flagged: false })
  expect(await files('dirNameRoutePrefix: false')).toHaveProperty('GET /x', { reads: [], flagged: false })
  expect(await files('ignorePattern: /posts/')).toHaveProperty('GET /api/posts/:id', { reads: ['Post'], flagged: true })
  expect(await files('options: { prefix: process.env.PREFIX }')).toHaveProperty('GET /api/posts/:id', { reads: ['Post'], flagged: true })
})

test('a server a test builds is not a route of the app', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'src/users.ts': "export default async function users(fastify) { fastify.get('/', async () => 1) }\n",
    'src/app.ts': "import Fastify from 'fastify'\nimport users from './users'\nconst app = Fastify()\napp.register(users, { prefix: '/users' })\n",
    'src/users.test.ts': "import Fastify from 'fastify'\nimport users from './users'\nconst app = Fastify()\napp.register(users, { prefix: '/fake' })\napp.get('/error', async () => 1)\n",
    'test/helper.ts': "import Fastify from 'fastify'\nimport users from '../src/users'\nexport const app = Fastify()\napp.register(users)\n",
    'src/routes/test/index.ts': "import Fastify from 'fastify'\nconst app = Fastify()\napp.get('/real', async () => 1)\n",
  })
  expect(facts.features.map(feature => feature.method + ' ' + feature.route).sort()).toEqual(['GET /real', 'GET /users'])
})
