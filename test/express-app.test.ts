import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { expressApp, expressKey, schema, summary } from './express-fixtures.js'

test('the Express fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(expressApp), undefined, false, { workers: 1 })
  expect(facts.stack?.map(item => item.id)).toContain('express')
  expect(summary(facts)).toEqual(expressKey)
  expect(facts.diagnostics.filter(item => item.message.startsWith('Unsupported framework'))).toEqual([])
  const users = facts.features.find(feature => feature.route === '/api/users' && feature.method === 'POST')!
  expect(users.name).toBe('create')
  expect(users.id).toBe('src/routes/users.ts#POST /api/users@6')
})

test('an Express error handler that reaches data leaves an unknown on the routes it covers', async () => {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { express: '4.21.0', '@prisma/client': '6.0.0' } }),
    'prisma/schema.prisma': schema,
    'db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n",
    'app.js': [
      "const express = require('express')",
      "const { prisma } = require('./db')",
      'const app = express()',
      "app.get('/users', async (req, res) => res.json(await prisma.user.findMany()))",
      'app.use(async (err, req, res, next) => { await prisma.auditLog.create({ data: { action: String(err) } }); res.status(500).end() })',
    ].join('\n'),
  }), undefined, false, { workers: 1 })
  expect(summary(facts)).toEqual({
    'GET /users': { file: 'app.js', reads: ['User'], writes: [], unknowns: ['sweep.reference'] },
  })
})

test('a plain Node project without express gets no server routes', async () => {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { '@prisma/client': '6.0.0' } }),
    'prisma/schema.prisma': schema,
    'app.js': "const app = { get() {} }\napp.get('/users', () => 1)\n",
  }), undefined, false, { workers: 1 })
  expect(facts.features).toEqual([])
})

test('a CommonJS Express app with a route table follows require into its handlers', async () => {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { express: '4.21.0', '@prisma/client': '6.0.0', 'http-status': '1.7.0' } }),
    'prisma/schema.prisma': schema,
    'src/db.js': "const { PrismaClient } = require('@prisma/client')\nconst prisma = new PrismaClient()\nmodule.exports = { prisma }\n",
    'src/utils/catchAsync.js': 'const catchAsync = (fn) => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch((err) => next(err)) }\nmodule.exports = catchAsync\n',
    'src/services/user.service.js': [
      "const { prisma } = require('../db')",
      'const listUsers = () => prisma.user.findMany()',
      "const addUser = (email) => prisma.user.create({ data: { email } })",
      'module.exports = { listUsers, addUser }',
    ].join('\n'),
    'src/services/index.js': "module.exports.userService = require('./user.service')\n",
    'src/controllers/user.controller.js': [
      "const httpStatus = require('http-status')",
      "const catchAsync = require('../utils/catchAsync')",
      "const { userService } = require('../services')",
      'const getUsers = catchAsync(async (req, res) => { res.send(await userService.listUsers()) })',
      'const createUser = catchAsync(async (req, res) => { res.status(httpStatus.CREATED).send(await userService.addUser(req.body.email)) })',
      'module.exports = { getUsers, createUser }',
    ].join('\n'),
    'src/routes/v1/user.route.js': [
      "const express = require('express')",
      "const userController = require('../../controllers/user.controller')",
      'const router = express.Router()',
      "router.route('/').get(userController.getUsers).post(userController.createUser)",
      'module.exports = router',
    ].join('\n'),
    'src/routes/v1/index.js': [
      "const express = require('express')",
      "const userRoute = require('./user.route')",
      'const router = express.Router()',
      "const defaultRoutes = [{ path: '/users', route: userRoute }]",
      'defaultRoutes.forEach((route) => { router.use(route.path, route.route) })',
      'module.exports = router',
    ].join('\n'),
    'src/app.js': "const express = require('express')\nconst routes = require('./routes/v1')\nconst app = express()\napp.use('/v1', routes)\nmodule.exports = app\n",
  }), undefined, false, { workers: 1 })
  // The safety sweep counts every function of an object it reaches, so the other service function is a "may reach".
  expect(summary(facts)).toEqual({
    'GET /v1/users': { file: 'src/routes/v1/user.route.js', reads: ['User'], writes: [], unknowns: ['sweep.reference'] },
    'POST /v1/users': { file: 'src/routes/v1/user.route.js', reads: [], writes: ['User.create'], unknowns: ['sweep.reference'] },
  })
})

test('a document a param handler stores on the request is the one the handler writes through', async () => {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { express: '4.21.0', mongoose: '8' } }),
    'models/user.js': "import mongoose from 'mongoose'\nconst schema = new mongoose.Schema({ email: String })\nexport default mongoose.model('User', schema)\n",
    'app.js': [
      "const express = require('express')",
      "const User = require('./models/user')",
      'const router = express.Router()',
      "router.param('userId', async (req, res, next, id) => { req.locals = { user: await User.findById(id) }; next() })",
      "router.get('/:userId', (req, res) => res.json(req.locals.user))",
      "router.patch('/:userId', async (req, res) => { const user = req.locals.user; await user.updateOne(req.body); res.end() })",
      "router.delete('/:userId', async (req, res) => { await req.locals.user.deleteOne(); res.status(204).end() })",
      "router.get('/me/profile', async (req, res) => { await req.user.save(); res.end() })",
      'const app = express()',
      "app.use('/users', router)",
    ].join('\n'),
  }), undefined, false, { workers: 1 })
  // The param handler may answer without calling next, so the writes are "sometimes".
  // `req.user` is put there by code Pabalu doesn't follow (passport), so its save is an unknown, not a silent step.
  expect(summary(facts)).toEqual({
    'GET /users/:userId': { file: 'app.js', reads: ['User'], writes: [], unknowns: [] },
    'PATCH /users/:userId': { file: 'app.js', reads: ['User'], writes: ['User.update?'], unknowns: [] },
    'DELETE /users/:userId': { file: 'app.js', reads: ['User'], writes: ['User.delete?'], unknowns: [] },
    'GET /users/me/profile': { file: 'app.js', reads: [], writes: [], unknowns: ['call.unresolved'] },
  })
})

test('Express routes added by a helper the app or router is passed to are read', async () => {
  const route = (target: string, path: string) => `${target}.get('${path}', async (req, res) => res.json(await prisma.user.findMany()))`
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { express: '4.21.0', '@prisma/client': '6.0.0' } }),
    'prisma/schema.prisma': schema,
    'db.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n",
    'users.js': `const { prisma } = require('./db')\nmodule.exports = router => { ${route('router', '/users')} }\n`,
    'tags.ts': `import type { Router } from 'express'\nimport { prisma } from './db'\nexport function tags(router: Router) { ${route('router', '/tags')} }\n`,
    'two.js': `const { prisma } = require('./db')\nmodule.exports = function (router) { ${route('router', '/two')} }\n`,
    'app.js': [
      "const express = require('express')",
      "const { tags } = require('./tags')",
      "const two = require('./two')",
      'const app = express()',
      'const api = express.Router()',
      "require('./users')(api)",
      'tags(api)',
      'two(api)',
      'two(app)',
      "app.use('/api', api)",
    ].join('\n'),
  }), undefined, false, { workers: 1 })
  // `two` is given the app and a router, so where its route is mounted is unknown.
  expect(Object.keys(summary(facts)).sort()).toEqual(['GET /api/tags', 'GET /api/users'])
  expect(summary(facts)['GET /api/users'].reads).toEqual(['User'])
})
