import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { openServer } from '../src/server/index.js'
import { defaults } from '../src/shared/preferences.js'
import type { LocalState } from '../src/shared/local.js'
import { fixture } from './fixture.js'
import { largeProjectFiles } from './large-project.js'

const exec = promisify(execFile)
let build: string
let serverFactory: typeof openServer

beforeAll(async () => {
  await mkdir('.work', { recursive: true })
  build = await mkdtemp(resolve('.work/release-test-'))
  await exec(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
  ;({ openServer: serverFactory } = await import(pathToFileURL(join(build, 'server/index.js')).href))
}, 90_000) // compiles the whole app with tsc; slow Windows runners have needed over 30 s

afterAll(async () => {
  if (build?.startsWith(resolve('.work/release-test-'))) await rm(build, { recursive: true, force: true })
})

async function mcp(command: string, args: string[], use: (client: Client) => Promise<void>) {
  const client = new Client({ name: 'release-test', version: '1.0.0' })
  const transport = new StdioClientTransport({ command, args, stderr: 'pipe',
    env: { PABALU_USER_DIR: fixture({}) } })
  try {
    await client.connect(transport)
    await use(client)
  } finally {
    await client.close()
  }
}

test('init writes a command that a stdio client can launch without a package on PATH', async () => {
  const root = fixture({})
  const entry = join(build, 'cli/index.js')
  const argsToInit = [entry, 'init', root, '--yes']
  const configPath = join(root, '.mcp.json')
  await exec(process.execPath, argsToInit)
  const generated = JSON.parse(await readFile(configPath, 'utf8'))
  const { command, args } = generated.mcpServers['pabalu']
  await mcp(command, args, async client => {
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('get_feature')
  })
  expect(command).toBe(process.execPath)
  expect(args[0]).toBe(entry)
  const legacy = { command: 'pabalu', args: ['mcp', await realpath(root)] }
  await writeFile(configPath, JSON.stringify({ mcpServers: { 'pabalu': legacy, other: { command: 'existing' } } }))
  const { stdout } = await exec(process.execPath, argsToInit)
  const upgraded = JSON.parse(await readFile(configPath, 'utf8'))
  expect(upgraded.mcpServers).toEqual({ ...generated.mcpServers, other: { command: 'existing' } })
  expect(stdout).toContain('machine-specific')

  const customized = { mcpServers: { 'pabalu': { ...legacy, env: { MODE: 'example' } } } }
  await writeFile(configPath, JSON.stringify(customized))
  await exec(process.execPath, argsToInit)
  expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual(customized)
})

test('a 60-feature project with 12,400 steps opens and exports compact facts and MCP flows', { timeout: 45_000 }, async () => {
  const root = fixture(largeProjectFiles())
  const user = fixture({ 'preferences.json': JSON.stringify({ ...defaults, onboarded: true }) })
  const server = await serverFactory({ path: root, cwd: root, sample: root, port: 0, assets: { script: '', css: '', notices: '' },
    userDir: user, preferencesFile: join(user, 'preferences.json') })
  try {
    const get = (route: string) => fetch(server.origin + '/api/' + route, { headers: { Authorization: 'Bearer ' + server.token } })
    let state: LocalState | undefined
    await expect.poll(async () => {
      state = await (await get('state')).json() as LocalState
      return state.scan.phase
    }, { timeout: 25_000 }).not.toBe('scanning')
    expect(state?.scan.phase, state?.scan.phase === 'error' ? state.scan.message : undefined).toBe('ready')
    if (state?.scan.phase !== 'ready') throw new Error('No project snapshot')
    const { project } = state.scan
    const features = project.facts.features
    expect(features).toHaveLength(60)
    expect(features.reduce((sum, feature) => sum + feature.nodes.length, 0)).toBe(12_400)
    expect(Math.max(...features.map(feature => feature.nodes.length))).toBe(1400)
    const largest = features.find(feature => feature.name === 'openShelf0')
    expect(largest?.frameTable).toHaveLength(6)
    expect(largest?.nodes.at(-1)?.frameIds).toEqual([0, 1, 2, 3, 4, 5])
    expect(Buffer.byteLength(JSON.stringify(project))).toBeLessThan(5_000_000)
    const exported = await get('export')
    expect(exported.status).toBe(200)
    expect(Buffer.byteLength(await exported.text())).toBeLessThan(5_000_000)
    await mcp(process.execPath, [join(build, 'cli/index.js'), 'mcp', root], async client => {
      const result = await client.callTool({ name: 'get_feature', arguments: { id: 'app/actions.ts#openShelf0' } })
      expect(result.structuredContent).toMatchObject({
        feature: { frameTable: largest?.frameTable },
        sources: expect.arrayContaining(['helpers.ts:3']),
      })
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(600_000)
    })
  } finally {
    await server.close()
  }
})
