import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type * as Scan from '../src/server/scan.js'
import { fixture } from './fixture.js'
import { largeProjectFiles } from './large-project.js'

// scanFolder runs the built scan worker.
let build = ''
let scan: typeof Scan
beforeAll(async () => {
  await mkdir(resolve('.work'), { recursive: true })
  build = await mkdtemp(resolve('.work/partial-folder-'))
  await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
  scan = await import(pathToFileURL(join(build, 'server/scan.js')).href)
}, 120_000)
afterAll(async () => { if (build) await rm(build, { recursive: true, force: true }) })

test('partial updates end in the same result as a plain scan', async () => {
  const root = fixture(largeProjectFiles())
  const updates: Scan.Snapshot[] = []
  const streamed = await scan.scanFolder(root, undefined, undefined, false, { partial: { onUpdate: snapshot => updates.push(snapshot) } })
  const plain = await scan.scanFolder(root)
  expect(JSON.stringify(streamed.project.facts)).toBe(JSON.stringify(plain.project.facts))
  expect(streamed.project.scanProgress).toBeUndefined()
  expect(updates.length).toBeGreaterThan(0)
  for (const { project } of updates) {
    expect(project.readOnly).toBe(true)
    expect(project.scanProgress!.traced).toBeLessThanOrEqual(project.scanProgress!.total)
    expect(project.scanProgress!.total).toBe(60)
  }
}, 60_000)

test('stopWhen keeps what finished', async () => {
  const root = fixture(largeProjectFiles())
  const stopped = await scan.scanFolder(root, undefined, undefined, false, { partial: { onUpdate: () => {}, stopWhen: progress => progress.traced >= 5 } })
  const progress = stopped.project.scanProgress!
  expect(progress.stopped).toBe('time-limit')
  expect(progress.traced).toBeGreaterThanOrEqual(5)
  expect(progress.traced).toBeLessThan(progress.total)
  expect(progress.untraced).toHaveLength(progress.total - progress.traced)
  expect(stopped.project.facts.features.length).toBeLessThanOrEqual(progress.traced)
  expect(stopped.project.readOnly).toBe(true)
  expect(stopped.linesById.size).toBeGreaterThan(0)
}, 60_000)

test('a limit before the skeleton is still an error', async () => {
  const root = fixture(largeProjectFiles())
  await expect(scan.scanFolder(root, undefined, undefined, false, { timeoutMs: 1, partial: { onUpdate: () => {} } }))
    .rejects.toThrow('The scan took too long. Try opening a smaller folder.')
}, 60_000)

test('a bare number as the options is refused, so a caller can\'t lose its time limit', async () => {
  const root = fixture(largeProjectFiles())
  await expect(scan.scanFolder(root, undefined, undefined, false, 600_000 as never)).rejects.toThrow('scanFolder options must be an object')
}, 60_000)
