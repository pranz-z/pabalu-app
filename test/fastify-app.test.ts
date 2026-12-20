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
