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
