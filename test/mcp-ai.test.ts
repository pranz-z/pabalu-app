import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, test } from 'vitest'
import { fixture } from './fixture.js'

const app = [
  'from flask import Flask, request',
  'from db import db',
  'app = Flask(__name__)',
  '',
  '@app.post("/users")',
  'def create_user():',
  '    db.execute("insert into users (email) values (?)", [request.json["email"]])',
  '    return {"ok": True}',
].join('\n')

test('an agent fills a Python app over MCP', async () => {
  const root = fixture({ 'main.py': app, 'schema.sql': 'create table users (id integer primary key, email text);\n', '.env': 'SECRET_KEY=1\n' })
  await mkdir(resolve('.work'), { recursive: true })
  const build = await mkdtemp(resolve('.work/mcp-ai-test-'))
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(build, 'cli/index.js'), 'mcp', root],
    env: { PABALU_USER_DIR: fixture({}) }, stderr: 'pipe' })
  try {
    await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
    await client.connect(transport)
    expect(client.getInstructions()).toContain('get_gaps')
    const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as
      { structuredContent: Record<string, any>; isError?: boolean }

    const gaps = await call('get_gaps')
    expect(gaps.structuredContent).toMatchObject({ trust: 'untrusted', unparsed: [{ folder: '.', count: 2, sample: ['main.py', 'schema.sql'] }] })
    expect(JSON.stringify(gaps)).not.toContain('.env')

    const added = await call('add_ai_facts', { facts: [
      { kind: 'model', name: 'users', citations: [{ file: 'schema.sql', line: 1, quote: 'create table users' }],
        fields: [{ name: 'email', type: 'text', citations: [{ file: 'schema.sql', line: 1, quote: 'email text' }] }] },
      { kind: 'feature', name: 'create_user', route: '/users', method: 'POST', citations: [{ file: 'main.py', line: 6, quote: 'def create_user():' }],
        nodes: [{ key: 'save', kind: 'write', text: 'Inserts a user', model: 'users', op: 'insert', citations: [{ file: 'main.py', line: 7, quote: 'insert into users' }] }], edges: [] },
      { kind: 'model', name: 'secrets', fields: [], citations: [{ file: '.env', line: 1, quote: 'SECRET_KEY' }] },
    ] })
    expect(added.structuredContent.accepted).toHaveLength(2)
    expect(added.structuredContent.rejected).toEqual([expect.objectContaining({ index: 2, reason: expect.stringContaining('not in the project') })])
    const featureId = 'ai:' + added.structuredContent.accepted[1].id

    const feature = await call('get_feature', { id: featureId })
    expect(feature.structuredContent.feature).toMatchObject({ id: featureId, source: 'ai-read' })
    expect(feature.structuredContent.feature.nodes.every((node: { source?: string }) => node.source === 'ai-read')).toBe(true)
    const map = await call('get_map')
    expect(map.structuredContent.tables).toContainEqual(expect.objectContaining({ name: 'users', source: 'ai-read' }))

    const listed = await call('list_ai_facts')
    expect(listed.structuredContent.facts.map((view: { state: string }) => view.state)).toEqual(['checked', 'checked'])
    expect(listed.structuredContent.facts[0].fact.client).toBe('claude-code')

    const plan = await call('propose_change', { operation: { kind: 'connect_page', route: '/users', table: 'users', use: 'saves' } })
    expect(plan.isError).toBe(true)
    const removed = await call('remove_ai_facts', { client: 'claude-code' })
    expect(removed.structuredContent.removed).toBe(2)
    expect((await call('list_ai_facts')).structuredContent.facts).toEqual([])
  } finally {
    await client.close()
    if (build.startsWith(resolve('.work/mcp-ai-test-'))) await rm(build, { recursive: true, force: true })
  }
}, 120_000)
