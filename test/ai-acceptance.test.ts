import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import type * as Load from '../src/ai/load.js'
import type * as Scan from '../src/server/scan.js'
import { checkAiFacts } from '../src/ai/check.js'
import { readProjectFile } from '../src/engine/project/files.js'
import { withAiFacts } from '../src/shared/ai-merge.js'
import { aiFactStore } from '../src/store/ai-facts.js'
import { fixture } from './fixture.js'

const server = [
  "const { Hono } = require('hono')",
  "const knex = require('knex')({ client: 'sqlite3' })",
  'const app = new Hono()',
  '',
  "app.post('/orders', async c => {",
  "  await knex('orders').insert({ total: (await c.req.json()).total })",
  "  return c.body(null, 201)",
  '})',
  '',
  "app.get('/orders', async c => {",
  "  return c.json(await knex('orders').select('*'))",
  '})',
].join('\n')

test('a Hono app with no reader is drawn from AI facts', async () => {
  const root = fixture({ 'package.json': JSON.stringify({ dependencies: { hono: '4.0.0', knex: '3.0.0' } }), 'server.js': server })
  await mkdir(resolve('.work'), { recursive: true })
  const build = await mkdtemp(resolve('.work/ai-acceptance-'))
  try {
    await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
    const from = (path: string) => import(pathToFileURL(join(build, path)).href)
    const [scan, load]: [typeof Scan, typeof Load] = await Promise.all([from('server/scan.js'), from('ai/load.js')])
    const snapshot = await scan.scanFolder(root)
    expect(snapshot.project.folder?.supported).toBe(false)

    const cite = (line: number, quote: string) => [{ file: 'server.js', line, quote }]
    const input = [
      { kind: 'model', name: 'orders', fields: [{ name: 'total', type: 'number', citations: cite(6, 'total: (await c.req.json()).total') }], citations: cite(6, "knex('orders')") },
      { kind: 'feature', name: 'create order', route: '/orders', method: 'POST', citations: cite(5, "app.post('/orders'"),
        nodes: [{ key: 'save', kind: 'write', text: 'Inserts an order', model: 'orders', op: 'insert', citations: cite(6, "knex('orders').insert") }], edges: [] },
      { kind: 'feature', name: 'list orders', route: '/orders', method: 'GET', citations: cite(10, "app.get('/orders'"),
        nodes: [{ key: 'list', kind: 'read', text: 'Reads every order', model: 'orders', citations: cite(11, "knex('orders').select('*')") }], edges: [] },
    ]
    const { accepted, rejected } = await checkAiFacts(input, { facts: snapshot.project.facts, citable: load.citableFiles(snapshot), existing: [],
      read: file => readProjectFile(root, file), client: 'acceptance', now: new Date().toISOString() })
    expect(rejected).toEqual([])
    await (await aiFactStore(root)).add(accepted)

    const attached = await load.attachAiFacts(await scan.scanFolder(root))
    expect(attached.project.facts.features).toEqual([])
    const drawn = withAiFacts(attached.project.facts, attached.project.aiFacts ?? [])
    expect(drawn.features).toHaveLength(2)
    expect(drawn.features.every(feature => feature.ai && feature.nodes.every(node => node.ai) && feature.edges.every(edge => edge.ai))).toBe(true)
    expect(drawn.models).toEqual([expect.objectContaining({ name: 'orders', ai: expect.objectContaining({ state: 'checked' }) })])
  } finally {
    if (build.startsWith(resolve('.work/ai-acceptance-'))) await rm(build, { recursive: true, force: true })
  }
}, 120_000)
