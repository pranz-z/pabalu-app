import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, test } from 'vitest'
import { mcpEntry } from '../src/mcp/config.js'
import { announce, clean, connectedAgents, sessionsDir, staleAfterMs } from '../src/mcp/sessions.js'
import type { openServer as OpenServer } from '../src/server/index.js'
import { fixture } from './fixture.js'

const agent = { client: 'claude-code', version: '2.1.0', root: '/work/app' }

test('a connected agent is listed only while its process and heartbeat are live', async () => {
  const dir = join(fixture({}), 'mcp-sessions')
  expect(await connectedAgents(dir)).toEqual([])
  const stop = await announce(dir, agent)
  expect(await connectedAgents(dir)).toEqual([{ ...agent, since: expect.any(String) }])
  // No heartbeat for longer than the limit: not shown, even though the process id is ours.
  const old = new Date(Date.now() - staleAfterMs - 1000)
  await utimes(join(dir, process.pid + '.json'), old, old)
  expect(await connectedAgents(dir)).toEqual([])
  const fresh = new Date()
  await utimes(join(dir, process.pid + '.json'), fresh, fresh)
  expect(await connectedAgents(dir)).toHaveLength(1)
  await stop()
  expect(await connectedAgents(dir)).toEqual([])
  expect(await readdir(dir)).toEqual([])
})

test('records of stopped processes and unsafe or damaged records are never shown', async () => {
  const dir = join(fixture({}), 'mcp-sessions')
  await mkdir(dir, { recursive: true })
  const live = (extra: object) => JSON.stringify({ ...agent, since: '2026-01-01T00:00:00.000Z', pid: process.pid, ...extra })
  await writeFile(join(dir, '2147483000.json'), live({ pid: 2147483000 }))      // no such process
  await writeFile(join(dir, '41.json'), live({ client: '<img src=x onerror=alert(1)>' }))
  await writeFile(join(dir, '42.json'), '{not json')
  await writeFile(join(dir, 'notes.txt'), 'x')
  await writeFile(join(dir, '43.json'), live({ version: '<b>1</b>' }))
  const shown = await connectedAgents(dir)
  // 41 names an unsafe client and is dropped. 43 keeps its client but not its unsafe version.
  expect(shown).toEqual([{ client: 'claude-code', version: '', root: '/work/app', since: '2026-01-01T00:00:00.000Z' }])
  expect(await readdir(dir)).not.toContain('2147483000.json')
  expect(clean('<img src=x>', '1')).toBeUndefined()
  expect(clean('claude-code', '<b>')).toEqual({ client: 'claude-code', version: '' })
  expect(clean('Claude Desktop', '0.9.1+beta')).toEqual({ client: 'Claude Desktop', version: '0.9.1+beta' })
})

test('the config entry runs the real CLI, pinned to a folder only when one is given', () => {
  const pinned = mcpEntry('/work/app')
  expect(pinned.command).toBe(process.execPath)
  expect(pinned.args.slice(1)).toEqual(['mcp', '/work/app'])
  expect(basename(pinned.args[0])).toBe('index.js')
  expect(basename(dirname(pinned.args[0]))).toBe('cli')
  expect(mcpEntry().args.slice(1)).toEqual(['mcp'])
  expect(sessionsDir('/u')).toBe(join('/u', 'mcp-sessions'))
})

test('the app shows the client a real stdio agent named in its handshake, and nothing once it leaves', { timeout: 60_000 }, async () => {
  const root = fixture({ 'package.json': '{}' })
  const userDir = fixture({})
  await mkdir(resolve('.work'), { recursive: true })
  const build = await mkdtemp(resolve('.work/mcp-conn-test-'))
  const client = new Client({ name: 'handshake-agent', version: '9.8.7' })
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(build, 'cli/index.js'), 'mcp', root],
    env: { PABALU_USER_DIR: userDir }, stderr: 'pipe' })
  let server: Awaited<ReturnType<typeof OpenServer>> | undefined
  try {
    await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
    const { openServer }: { openServer: typeof OpenServer } = await import(pathToFileURL(join(build, 'server/index.js')).href)
    server = await openServer({ cwd: root, sample: fixture({}), path: root, port: 0, userDir, preferencesFile: join(userDir, 'preferences.json'), assets: { script: '', css: '', notices: '' } })
    const status = async () => {
      const response = await fetch(server!.origin + '/api/mcp', { headers: { Authorization: 'Bearer ' + server!.token } })
      return { code: response.status, data: await response.json() as { connected: { client: string; version: string; root: string }[]; config: { command: string; args: string[] }; pinned: boolean } }
    }
    const before = await status()
    expect(before.code).toBe(200)
    expect(before.data.connected).toEqual([])
    expect(before.data.config.args.slice(1)).toEqual(['mcp'])
    expect(before.data.pinned).toBe(false)

    await client.connect(transport)
    const seen = async (want: number) => {
      for (let i = 0; i < 100; i++) { const s = await status(); if (s.data.connected.length === want) return s.data; await new Promise(done => setTimeout(done, 50)) }
      return (await status()).data
    }
    const during = await seen(1)
    expect(during.connected).toEqual([expect.objectContaining({ client: 'handshake-agent', version: '9.8.7' })])
    expect(during.connected[0].root).toBe(realpathSync.native(root))

    await client.close()
    expect((await seen(0)).connected).toEqual([])
    expect((await fetch(server.origin + '/api/mcp')).status).toBe(403)
  } finally {
    await client.close().catch(() => {})
    await server?.close()
    if (build.startsWith(resolve('.work/mcp-conn-test-'))) await rm(build, { recursive: true, force: true })
  }
})
