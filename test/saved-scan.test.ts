import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import type { openServer as OpenServer } from '../src/server/index.js'
import type { LocalState, ProjectView } from '../src/shared/local.js'
import { fixture } from './fixture.js'

test('reopens a disk snapshot after restart and replaces it only on rescan', async () => {
  const file = 'app/api/records/route.ts'
  const original = "export function GET() { return Response.json('original scan') }"
  const changed = "export function POST() { return Response.json('refreshed scan') }"
  const newer = changed.replace('POST', 'PUT')
  const source = fixture({ [file]: original })
  const state = fixture({})
  const settings = { cwd: source, sample: state, port: 0, preferencesFile: join(state, 'preferences.json'),
    userDir: state, assets: { script: '', css: '', notices: '' } }
  await mkdir(resolve('.work'), { recursive: true })
  const build = await mkdtemp(resolve('.work/saved-scan-'))
  let server: Awaited<ReturnType<typeof OpenServer>> | undefined
  try {
    await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
    const { openServer }: { openServer: typeof OpenServer } = await import(pathToFileURL(join(build, 'server/index.js')).href)
    async function api<T>(path: string, body?: unknown): Promise<T> {
      const response = await fetch(server!.origin + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + server!.token, Origin: server!.origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      expect(response.ok).toBe(true)
      return response.json() as Promise<T>
    }
    async function ready() {
      for (let attempt = 0; attempt < 120; attempt++) {
        const status = (await api<LocalState>('state')).scan
        if (status.phase === 'ready') return status.project
        if (status.phase === 'error') throw new Error(status.message)
        await setTimeout(50)
      }
      throw new Error('No result from the scan')
    }
    async function snippet(project: ProjectView) {
      const id = project.sources.find(item => item.file === file)!.id
      return api<{ lines:string[] }>('source?id=' + encodeURIComponent(id) + '&line=1')
    }

    server = await openServer({ ...settings, path: source })
    const first = await ready()
    const id = first.library!.id
    expect(first.facts.features.map(feature => feature.method)).toEqual(['GET'])
    const tabs = Array.from({ length: 12 }, (_, index) => ({ view: 'feature', featureId: 'feature-' + index,
      state: { selection: { kind: 'step', ids: Array.from({ length: 20 }, (_, n) => 'src/' + 'nested/'.repeat(48) + n + '.ts') } } }))
    await api('library/resume', { id, resume: { view: 'map', mode: 'learn', documents: tabs } })
    const libraryState = await api<LocalState>('state')
    expect(libraryState.projects?.find(project => project.id === id)?.resume?.documents).toEqual(tabs)
    await server.close()

    await writeFile(join(source, file), changed)
    server = await openServer(settings)
    await api('library/open', { id })
    const saved = await ready()
    expect(saved.fromSavedScan).toBe(true)
    expect(saved.facts.features.map(feature => feature.method)).toEqual(['GET'])
    expect((await snippet(saved)).lines).toContain(original)
    expect(saved.workspaceId).toBeTruthy()
    expect(saved.workspaceId).not.toBe(first.workspaceId)

    const refreshed = (await api<{ project:ProjectView }>('workspace/rescan', {})).project
    expect(refreshed.fromSavedScan).toBeUndefined()
    expect(refreshed.facts.features.map(feature => feature.method)).toEqual(['POST'])
    expect((await snippet(refreshed)).lines).toContain(changed)
    await server.close()

    await writeFile(join(source, file), newer)
    server = await openServer({ ...settings, path: source })
    const reopened = await ready()
    expect(reopened.fromSavedScan).toBe(true)
    expect(reopened.facts.features.map(feature => feature.method)).toEqual(['POST'])
    expect((await snippet(reopened)).lines).toContain(changed)
    const cacheFile = join(state, 'scan-cache', id + '.json')
    await writeFile(cacheFile, '{"version":0}')
    const unavailable = await fetch(server.origin + '/api/library/open', {
      method: 'POST', headers: { Authorization: 'Bearer ' + server.token, Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, snapshotOnly: true }),
    })
    expect(unavailable.status).toBe(409)
    expect((await api<LocalState>('state')).scan).toMatchObject({ phase: 'ready', project: { fromSavedScan: true } })
    await api('library/open', { id })
    const fallback = await ready()
    expect(fallback.fromSavedScan).toBeUndefined()
    expect(fallback.facts.features.map(feature => feature.method)).toEqual(['PUT'])
    await api('library/remove', { id })
    expect((await api<LocalState>('state')).projects).toEqual([])
    await expect(readFile(cacheFile, 'utf8')).rejects.toHaveProperty('code', 'ENOENT')
    expect(await readFile(join(source, file), 'utf8')).toBe(newer)

    await server.close()
    const selfSample = fixture({
      'package.json': await readFile('package.json', 'utf8'),
      '.github/workflows/ci.yml': await readFile('.github/workflows/ci.yml', 'utf8'),
      'src/server/index.ts': await readFile('src/server/index.ts', 'utf8'),
    })
    server = await openServer({ ...settings, sample: source })
    await api('scan', { choice: 'sample' })
    const workshop = await ready()
    await server.close()
    server = await openServer({ ...settings, sample: source, selfSample })
    await api('scan', { choice: 'sample' })
    const bundled = await ready()
    expect(bundled).toMatchObject({ sampleEdition: 'pabalu', readOnly: true, scanSaved: true })
    expect(bundled.sources.map(item => item.file)).toContain('src/server/index.ts')
    expect(bundled.facts.pipeline?.workflows.map(item => item.file)).toContain('.github/workflows/ci.yml')
    expect(bundled.library!.id).not.toEqual(workshop.library!.id)
    await api('library/open', { id: bundled.library!.id })
    expect(await ready()).toMatchObject({ sampleEdition: 'pabalu', readOnly: true, fromSavedScan: true })
    await api('library/open', { id: workshop.library!.id })
    expect((await ready()).facts.features.map(feature => feature.method)).toEqual(['PUT'])
  } finally {
    await server?.close()
    await rm(build, { recursive: true, force: true })
  }
}, 45000)
