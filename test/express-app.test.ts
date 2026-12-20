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
