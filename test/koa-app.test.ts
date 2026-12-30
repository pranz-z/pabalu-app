import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { koaApp, koaKey, schema } from './koa-fixtures.js'
import { summary } from './express-fixtures.js'

const scan = (files: Record<string, string>) => scanProject(fixture(files), undefined, false, { workers: 1 })
const manifest = () => JSON.stringify({ dependencies: { koa: '2.15.0', '@koa/router': '13.0.0', '@prisma/client': '6.0.0' } })
const base = { 'prisma/schema.prisma': schema, 'db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n" }

test('the Koa fixture app matches its answer key', async () => {
  const facts = await scan(koaApp)
  expect(facts.stack?.map(item => item.id)).toContain('koa')
  expect(summary(facts)).toEqual(koaKey)
  expect(facts.diagnostics.filter(item => item.message.startsWith('Unsupported framework'))).toEqual([])
  const create = facts.features.find(feature => feature.route === '/api/users' && feature.method === 'POST')!
  expect(create.id).toBe('src/routes/users.ts#POST /api/users@6')
})

test('a Koa project is not reported as an unsupported framework', async () => {
  const facts = await scan({ 'package.json': manifest(), ...base, 'app.js': "const Koa = require('koa')\nconst Router = require('@koa/router')\nconst app = new Koa()\nconst router = new Router()\nrouter.get('/a', ctx => { ctx.body = 1 })\napp.use(router.routes())\n" })
  expect(facts.diagnostics.map(item => item.message).filter(message => /Unsupported framework/.test(message))).toEqual([])
  expect(facts.features.map(feature => feature.method + ' ' + feature.route)).toEqual(['GET /a'])
})

test('Koa middleware on the app that is registered after the router does not run before its routes', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'app.js': [
      "const Koa = require('koa')",
      "const Router = require('@koa/router')",
      "const { prisma } = require('./db')",
      'const app = new Koa()',
      'const router = new Router()',
      "router.get('/a', async ctx => { ctx.body = await prisma.user.findMany() })",
      'app.use(router.routes())',
      "app.use(async (ctx, next) => { await prisma.auditLog.create({ data: { action: 'x' } }); await next() })",
    ].join('\n'),
  })
  expect(summary(facts)).toEqual({ 'GET /a': { file: 'app.js', reads: ['User'], writes: [], unknowns: [] } })
})

test('Koa middleware mounted at a path only runs for the routes under it', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'app.js': [
      "const Koa = require('koa')",
      "const Router = require('@koa/router')",
      "const { prisma } = require('./db')",
      'const app = new Koa()',
      'const router = new Router()',
      "router.use('/admin', async (ctx, next) => { await prisma.user.findMany(); await next() })",
      "router.get('/admin/a', async ctx => { ctx.body = 1 })",
      "router.get('/public', async ctx => { ctx.body = 1 })",
      'app.use(router.routes())',
    ].join('\n'),
  })
  const result = summary(facts)
  expect(result['GET /admin/a'].reads).toEqual(['User'])
  expect(result['GET /public'].reads).toEqual([])
})

test('a Koa router that nobody visibly mounts is flagged, and ctx fields a package may set are unknown', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'routes.js': [
      "const Router = require('@koa/router')",
      "const { prisma } = require('./db')",
      'const router = new Router()',
      "router.get('/me', async ctx => { ctx.body = await prisma.user.findUnique({ where: { id: ctx.state.user.id } }) })",
      'module.exports = router',
    ].join('\n'),
  })
  const me = summary(facts)['GET /me']
  expect(me.reads).toEqual(['User'])
  expect(me.unknowns).toContain('koa.route')
})

test('a Koa app mounted whole, on an app that arrives as a parameter, keeps its path', async () => {
  // Found by scanning Outline: every API route lost its `/api`, without a flag.
  const facts = await scan({
    'package.json': manifest(), ...base,
    'api.ts': "import Koa from 'koa'\nimport Router from '@koa/router'\nimport { prisma } from './db'\nconst api = new Koa()\nconst router = new Router()\nrouter.get('/users', async ctx => { ctx.body = await prisma.user.findMany() })\napi.use(router.routes())\nexport default api\n",
    'pages.ts': "import Koa from 'koa'\nimport Router from '@koa/router'\nconst pages = new Koa()\nconst router = new Router()\nrouter.get('/about', async ctx => { ctx.body = 1 })\npages.use(router.routes())\nexport default pages\n",
    'web.ts': "import Koa from 'koa'\nimport mount from 'koa-mount'\nimport api from './api'\nimport pages from './pages'\nexport default function init(app: Koa) { app.use(mount('/api', api)); app.use(mount(pages)); return app }\n",
    'main.ts': "import Koa from 'koa'\nimport init from './web'\nconst app = new Koa()\ninit(app)\napp.listen(3000)\n",
  })
  expect(Object.keys(summary(facts)).sort()).toEqual(['GET /about', 'GET /api/users'])
  expect(summary(facts)['GET /api/users']).toMatchObject({ reads: ['User'], unknowns: [] })
})

const heavy = (calls: number) => [
  'function step(n) { return n + 1 }',
  `function work(n) { ${Array.from({ length: 100 }, () => 'step(n)').join('; ')} }`,
  `async function heavy(ctx, next) { ${Array.from({ length: calls }, () => 'work(1)').join('; ')}; await prisma.post.findMany(); await next() }`,
].join('\n')

test('middleware that uses up the analysis limit does not hide what the handler does', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'app.js': [
      "const Koa = require('koa')", "const Router = require('@koa/router')", "const { prisma } = require('./db')",
      heavy(150),
      'const app = new Koa()', 'const router = new Router()', 'app.use(heavy)',
      "router.get('/users', async ctx => { ctx.body = await prisma.user.findMany() })",
      'app.use(router.routes())',
    ].join('\n'),
  })
  const users = summary(facts)['GET /users']
  expect(users.reads).toContain('User')
  expect(users.unknowns).toContain('scan.limit')
})

test('a default-exported object is built once, however often it is imported', async () => {
  // Outline's `export default new Environment()` was rebuilt at every mention and used up the limit.
  const facts = await scan({
    'package.json': manifest(), ...base,
    'env.ts': `const raw = (n: string) => n.trim()\nclass Env {\n${Array.from({ length: 300 }, (_, i) => `  V${i} = raw('v${i}')`).join('\n')}\n}\nexport default new Env()\n`,
    'app.ts': [
      "import Koa from 'koa'", "import Router from '@koa/router'", "import env from './env'", "import { prisma } from './db'",
      'const app = new Koa()', 'const router = new Router()',
      `app.use(async (ctx, next) => { ${Array.from({ length: 60 }, (_, i) => `ctx.set('h', env.V${i})`).join('; ')}; await next() })`,
      "router.get('/users', async ctx => { ctx.body = await prisma.user.findMany() })",
      'app.use(router.routes())',
    ].join('\n'),
  })
  expect(summary(facts)['GET /users']).toMatchObject({ reads: ['User'], unknowns: [] })
})

test('router.register adds one route per method', async () => {
  const result = summary(await scan({
    'package.json': manifest(), ...base,
    'app.ts': [
      "import Koa from 'koa'",
      "import Router from '@koa/router'",
      "import { prisma } from './db'",
      'const app = new Koa()',
      "const router = new Router({ prefix: '/api' })",
      "router.register('/users', ['get', 'post'], async ctx => { ctx.body = await prisma.user.findMany() })",
      'app.use(router.routes())',
    ].join('\n'),
  }))
  expect(Object.keys(result).sort()).toEqual(['GET /api/users', 'POST /api/users'])
  expect(result['GET /api/users']).toMatchObject({ reads: ['User'], unknowns: [] })
})

test('middleware joined with koa-compose runs as its parts', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'app.js': [
      "const Koa = require('koa')",
      "const Router = require('@koa/router')",
      "const compose = require('koa-compose')",
      "const { prisma } = require('./db')",
      'const app = new Koa()',
      'const router = new Router()',
      "const audit = async (ctx, next) => { await prisma.auditLog.create({ data: {} }); await next() }",
      'const guard = compose([audit])',
      "router.get('/a', guard, async ctx => { ctx.body = await prisma.user.findMany() })",
      "router.get('/b', compose([audit, async ctx => { ctx.body = await prisma.user.findMany() }]))",
      "router.get('/c', compose(makeList()), async ctx => { ctx.body = 1 })",
      'app.use(router.routes())',
    ].join('\n'),
  })
  const found = summary(facts)
  const read = { file: 'app.js', reads: ['User'], writes: ['AuditLog.create'], unknowns: [] }
  expect(found['GET /a']).toEqual(read)
  expect(found['GET /b']).toEqual(read)
  expect(found['GET /c'].unknowns).toContain('call.unresolved')
})

test('routers joined with koa-combine-routers are mounted on the app', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'users.js': [
      "const Router = require('@koa/router')",
      "const { prisma } = require('./db')",
      "const users = new Router({ prefix: '/users' })",
      "users.get('/', async ctx => { ctx.body = await prisma.user.findMany() })",
      'module.exports = users',
    ].join('\n'),
    'app.js': [
      "const Koa = require('koa')",
      "const combineRouters = require('koa-combine-routers')",
      "const users = require('./users')",
      "const { prisma } = require('./db')",
      'const app = new Koa()',
      "app.use(async (ctx, next) => { await prisma.auditLog.create({ data: {} }); await next() })",
      'const router = combineRouters(users)',
      'app.use(router())',
    ].join('\n'),
  })
  expect(summary(facts)).toEqual({ 'GET /users': { file: 'users.js', reads: ['User'], writes: ['AuditLog.create'], unknowns: [] } })
})

test('routes added by a helper the router is passed to are read', async () => {
  const facts = await scan({
    'package.json': manifest(), ...base,
    'users.js': "const { prisma } = require('./db')\nmodule.exports = router => { router.get('/users', async ctx => { ctx.body = await prisma.user.findMany() }) }\n",
    'two.js': "module.exports = function (router) { router.get('/two', async ctx => { ctx.body = 2 }) }\n",
    'app.js': [
      "const Koa = require('koa')",
      "const Router = require('@koa/router')",
      "const users = require('./users')",
      "const two = require('./two')",
      "const { prisma } = require('./db')",
      'const app = new Koa()',
      'const router = new Router()',
      'const other = new Router()',
      "app.use(async (ctx, next) => { await prisma.auditLog.create({ data: {} }); await next() })",
      'users(router)',
      'two(router)',
      'two(other)',
      'app.use(router.routes())',
    ].join('\n'),
  })
  // `two` is given two routers, so which one it adds to is unknown.
  expect(summary(facts)).toEqual({ 'GET /users': { file: 'users.js', reads: ['User'], writes: ['AuditLog.create'], unknowns: [] } })
})
