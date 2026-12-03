import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { openServer } from '../src/server/index.js'
import type { LocalState, ProjectView } from '../src/shared/local.js'
import { defaults } from '../src/shared/preferences.js'
import { projectLibrary } from '../src/store/library.js'
import { fixture } from './fixture.js'
import { largeProjectFiles } from './large-project.js'

// The server scans in the built scan worker.
let build = ''
let serverFactory: typeof openServer
beforeAll(async () => {
  await mkdir(resolve('.work'), { recursive: true })
  build = await mkdtemp(resolve('.work/partial-server-'))
  await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
  ;({ openServer: serverFactory } = await import(pathToFileURL(join(build, 'server/index.js')).href))
}, 120_000)
afterAll(async () => { if (build) await rm(build, { recursive: true, force: true }) })

async function open(root: string, scan?: Parameters<typeof openServer>[0]['scan']) {
  const user = fixture({ 'preferences.json': JSON.stringify({ ...defaults, onboarded: true }) })
  const preferencesFile = join(user, 'preferences.json')
  const server = await serverFactory({ path: root, cwd: root, sample: fixture({ 'README.md': 'sample' }), port: 0,
    assets: { script: '', css: '', notices: '' }, userDir: user, preferencesFile, ...(scan && { scan }) })
  const call = (route: string, body?: unknown) => fetch(server.origin + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + server.token, ...(body !== undefined && { 'Content-Type': 'application/json', Origin: server.origin }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  const state = async () => await (await call('state')).json() as LocalState
  return { server, call, state, preferencesFile }
}

test('the partial project is served by revision while scanning', { timeout: 60_000 }, async () => {
  const { server, call, state } = await open(fixture(largeProjectFiles()))
  try {
    let partial: ProjectView | undefined
    await expect.poll(async () => {
      const current = await state()
      if (current.scan.phase === 'scanning' && current.scan.revision !== undefined && !partial) {
        const response = await call('scan/partial')
        if (response.status === 200) partial = await response.json() as ProjectView
      }
      return current.scan.phase
    }, { timeout: 45_000, interval: 50 }).toBe('ready')
    expect(partial?.scanProgress?.total).toBe(60)
    expect(partial?.readOnly).toBe(true)
    const ready = await state()
    if (ready.scan.phase !== 'ready') throw new Error('not ready')
    expect(ready.scan.project.scanProgress).toBeUndefined()
    expect((await call('scan/partial')).status).toBe(404)
  } finally { await server.close() }
})

test('a stopped scan is kept, read-only and not saved', { timeout: 60_000 }, async () => {
  const { server, call, state, preferencesFile } = await open(fixture(largeProjectFiles()), { stopWhen: progress => progress.traced >= 5 })
  try {
    await expect.poll(async () => (await state()).scan.phase, { timeout: 45_000 }).toBe('ready')
    const ready = await state()
    if (ready.scan.phase !== 'ready') throw new Error('not ready')
    const { project } = ready.scan
    expect(project.scanProgress?.stopped).toBe('time-limit')
    expect(project.readOnly).toBe(true)
    expect(project.workspaceId).toBeUndefined()
    expect(project.library?.id).toBeDefined()
    expect((await call('export')).status).toBe(409)
    expect(await projectLibrary(preferencesFile).loadScan(project.library!.id)).toBeUndefined()
  } finally { await server.close() }
})

test('updates from a superseded scan are ignored', { timeout: 60_000 }, async () => {
  const first = fixture(largeProjectFiles())
  const second = fixture({ ...largeProjectFiles(), 'package.json': '{"name":"second"}' })
  const { server, call, state } = await open(first)
  try {
    expect((await call('scan', { choice: 'path', path: second })).status).toBe(202)
    const names = new Set<string>()
    await expect.poll(async () => {
      const current = await state()
      if (current.scan.phase === 'scanning' && current.scan.revision !== undefined) {
        const response = await call('scan/partial')
        if (response.status === 200) names.add((await response.json() as ProjectView).name)
      }
      if (current.scan.phase === 'ready') names.add(current.scan.project.name)
      return current.scan.phase
    }, { timeout: 45_000, interval: 50 }).toBe('ready')
    const expected = (await state()).scan
    if (expected.phase !== 'ready') throw new Error('not ready')
    expect([...names]).toEqual([expected.project.name])
    expect(expected.project.name).not.toBe((await import('node:path')).basename(first))
  } finally { await server.close() }
})
