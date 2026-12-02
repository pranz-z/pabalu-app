import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type * as Load from '../src/ai/load.js'
import type * as Scan from '../src/server/scan.js'
import type * as Server from '../src/server/index.js'
import type { AiFact } from '../src/shared/ai.js'
import { defaults } from '../src/shared/preferences.js'
import { aiFactStore } from '../src/store/ai-facts.js'
import { fixture } from './fixture.js'

let build = ''
let load: typeof Load
let scan: typeof Scan
let server: typeof Server
beforeAll(async () => {
  await mkdir(resolve('.work'), { recursive: true })
  build = await mkdtemp(resolve('.work/ai-server-test-'))
  await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
  const from = (path: string) => import(pathToFileURL(join(build, path)).href)
  ;[load, scan, server] = await Promise.all([from('ai/load.js'), from('server/scan.js'), from('server/index.js')])
}, 120_000)
afterAll(async () => { if (build.startsWith(resolve('.work/ai-server-test-'))) await rm(build, { recursive: true, force: true }) })

const python = 'def create_user(body):\n    db.insert(users, body)\n'
async function project() {
  const root = fixture({ 'main.py': python, 'app/api/books/route.ts': 'export function GET() { return Response.json([]) }\n' })
  const fact: AiFact = { kind: 'feature', name: 'create_user', citations: [{ file: 'main.py', line: 1, quote: 'def create_user(body):' }],
    nodes: [{ key: 'w', kind: 'external', text: 'Inserts a user', citations: [{ file: 'main.py', line: 2, quote: 'db.insert(users, body)' }] }], edges: [],
    id: crypto.randomUUID(), client: 'test', createdAt: '2026-11-27T00:00:00.000Z', codeHash: '' }
  const snapshot = await scan.scanFolder(root)
  const { accepted } = await (await import('../src/ai/check.js')).checkAiFacts([fact].map(({ id: _i, client: _c, createdAt: _d, codeHash: _h, ...input }) => input),
    { facts: snapshot.project.facts, citable: load.citableFiles(snapshot), existing: [], read: async file => file === 'main.py' ? python : undefined, client: 'test', now: fact.createdAt })
  await (await aiFactStore(root)).add(accepted)
  return { root, id: accepted[0].id }
}

test('the state API carries AI facts but parser facts stay clean', async () => {
  const { root } = await project()
  const preferencesFile = join(fixture({ 'preferences.json': JSON.stringify({ ...defaults, onboarded: true }) }), 'preferences.json')
  const open = await server.openServer({ cwd: root, sample: root, path: root, port: 0, preferencesFile, userDir: fixture({}), assets: { script: '', css: '', notices: '' } })
  try {
    let state: { scan: { phase: string; project?: Record<string, any> } } = { scan: { phase: '' } }
    for (let i = 0; i < 200 && state.scan.phase !== 'ready'; i++) {
      state = await (await fetch(open.origin + '/api/state', { headers: { Authorization: 'Bearer ' + open.token, Origin: open.origin } })).json()
      if (state.scan.phase !== 'ready') await new Promise(done => setTimeout(done, 30))
    }
    expect(state.scan.project!.aiFacts).toHaveLength(1)
    expect(state.scan.project!.aiFacts[0].state).toBe('checked')
    expect(state.scan.project!.facts.features.some((feature: { id: string }) => feature.id.startsWith('ai:'))).toBe(false)
    expect(state.scan.project!.sources.map((source: { file: string }) => source.file)).toContain('main.py')
  } finally { await open.close() }
}, 60_000)

test('rescan marks edited cited code outdated', async () => {
  const { root } = await project()
  expect((await load.attachAiFacts(await scan.scanFolder(root))).project.aiFacts?.[0].state).toBe('checked')
  await writeFile(join(root, 'main.py'), python.replace('body)\n', 'body)  # audited\n'))
  expect((await load.attachAiFacts(await scan.scanFolder(root))).project.aiFacts?.[0].state).toBe('outdated')
}, 60_000)

test('export keeps AI facts and their labels', async () => {
  const { root, id } = await project()
  const exported = scan.exportView(await load.attachAiFacts(await scan.scanFolder(root)))
  expect(exported.aiFacts?.map(view => view.fact.id)).toEqual([id])
  const source = exported.sources.find(item => item.file === 'main.py')!
  expect(exported.snippets?.[source.id + ':2']?.lines).toContain('    db.insert(users, body)')
}, 60_000)

test('a cited file holding a secret is not added to sources, and exports carry no file list', async () => {
  const { root } = await project()
  await writeFile(join(root, 'main.py'), python + 'API_KEY = "sk-proj-abcdefghijklmnopqrstuv"\n')
  const attached = await load.attachAiFacts(await scan.scanFolder(root))
  expect(attached.project.facts.unparsedFiles).toContain('main.py')
  expect(attached.project.sources.map(source => source.file)).not.toContain('main.py')
  const exported = scan.exportView(attached)
  expect(exported.facts.unparsedFiles).toBeUndefined()
  expect(JSON.stringify(exported)).not.toContain('sk-proj-')
}, 60_000)

test('a read-only self-sample rechecks disk citations when reopening the saved scan offline', async () => {
  const { root, id } = await project()
  const options = { cwd: root, selfSample: root, sample: fixture({}), path: root, port: 0,
    preferencesFile: join(fixture({}), 'preferences.json'), userDir: fixture({}), assets: { script: '', css: '', notices: '' } }
  async function openSample() {
    const app = await server.openServer(options)
    try {
      for (let attempt = 0; attempt < 400; attempt++) {
        const response = await fetch(app.origin + '/api/state', { headers: { Authorization: 'Bearer ' + app.token, Origin: app.origin } })
        const { scan: status } = await response.json() as import('../src/shared/local.js').LocalState
        if (status.phase === 'ready') return status.project
        if (status.phase === 'error') throw Error(status.message)
        await new Promise(done => setTimeout(done, 25))
      }
      throw Error('Sample did not open')
    } finally { await app.close() }
  }
  const first = await openSample()
  expect(first).toMatchObject({ sampleEdition: 'pabalu', readOnly: true, aiFacts: [{ state: 'checked', fact: { id } }] })
  await writeFile(join(root, 'main.py'), python.replace('body)\n', 'body)  # changed\n'))
  expect(await openSample()).toMatchObject({ fromSavedScan: true, aiFacts: [{ state: 'outdated', fact: { id } }] })
  await rm(join(root, 'main.py'))
  expect(await openSample()).toMatchObject({ fromSavedScan: true, aiFacts: [{ state: 'broken', fact: { id } }] })
}, 60_000)
