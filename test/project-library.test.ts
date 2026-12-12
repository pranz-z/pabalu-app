import { expect, test } from 'vitest'
import { join } from 'node:path'
import { projectLibrary } from '../src/store/library.js'
import { compareScan } from '../src/store/digest-record.js'
import { digestFile, loadChanges } from '../src/store/scan-digest.js'
import { writeJson } from '../src/store/files.js'
import { fixture } from './fixture.js'

test('remembers multiple projects and restores each project view after reopening the store', async () => {
  const dir = fixture({})
  const preferences = join(dir, 'preferences.json')
  const library = projectLibrary(preferences)
  const one = await library.remember('One', { kind: 'folder', path: join(dir, 'one') })
  const two = await library.remember('Two', { kind: 'folder', path: join(dir, 'two') })
  const view = { view: 'feature', featureId: 'app/actions.ts#load', mode: 'design' } as const
  await library.saveResume(one.id, view)

  const reopened = projectLibrary(preferences)
  expect((await reopened.list()).map(item => item.id).sort()).toEqual([one.id, two.id].sort())
  expect(await reopened.get(one.id)).toMatchObject({ name: 'One', resume: view })
  expect(await reopened.get(two.id)).not.toHaveProperty('resume')
  expect(await reopened.remember('One again', one.source)).toMatchObject({ id: one.id, resume: view })
})

test('saves the structure view so reopening returns to it', async () => {
  const dir = fixture({})
  const preferences = join(dir, 'preferences.json')
  const library = projectLibrary(preferences)
  const project = await library.remember('One', { kind: 'folder', path: join(dir, 'one') })
  const view = { view: 'structure', mode: 'learn', group: '/api' } as const
  expect(await library.saveResume(project.id, view)).toBe(true)
  expect(await projectLibrary(preferences).get(project.id)).toMatchObject({ resume: view })
})

test('saves the infrastructure view so reopening returns to it', async () => {
  const dir = fixture({})
  const preferences = join(dir, 'preferences.json')
  const library = projectLibrary(preferences)
  const project = await library.remember('One', { kind: 'folder', path: join(dir, 'one') })
  const view = { view: 'infrastructure', mode: 'learn' } as const
  expect(await library.saveResume(project.id, view)).toBe(true)
  expect(await projectLibrary(preferences).get(project.id)).toMatchObject({ resume: view })
})

test('saves the pipeline view so reopening returns to it', async () => {
  const dir = fixture({})
  const preferences = join(dir, 'preferences.json')
  const library = projectLibrary(preferences)
  const project = await library.remember('One', { kind: 'folder', path: join(dir, 'one') })
  const view = { view: 'pipeline', mode: 'learn' } as const
  expect(await library.saveResume(project.id, view)).toBe(true)
  expect(await projectLibrary(preferences).get(project.id)).toMatchObject({ resume: view })
})

test('identifies GitHub repositories by owner, name and ref and removes only the library record', async () => {
  const preferences = join(fixture({}), 'preferences.json')
  const library = projectLibrary(preferences)
  const main = await library.remember('Repository', { kind: 'github', owner: 'Team', repo: 'App', ref: 'main', signIn: false })
  const branch = await library.remember('Branch', { kind: 'github', owner: 'team', repo: 'app', ref: 'changes/main', signIn: false })
  const same = await library.remember('Repository', { kind: 'github', owner: 'team', repo: 'app', ref: 'main', signIn: true })
  expect(same.id).toBe(main.id)
  expect(branch.id).not.toBe(main.id)
  await library.remove(main.id)
  expect(await library.get(main.id)).toBeUndefined()
  expect(await library.get(branch.id)).toMatchObject({ name: 'Branch' })
  expect(await library.get('../preferences')).toBeUndefined()
})

const scanned = (names: string[]) => ({ features: names.map(name => ({ id: 'a.ts#' + name, name, file: 'a.ts', line: 1, triggers: [], reads: [], writes: [], nodes: [], edges: [], unknowns: [] })),
  models: [], pages: [], diagnostics: [], declaredRelations: [], possibleRelations: [], symbolHashes: {} })

test('compares each saved scan with the one before it', () => {
  const at = (day: number) => '2026-01-0' + day + 'T00:00:00.000Z'
  const run = (stored: unknown, names: string[], day: number, scannedBefore = false) => compareScan({ stored, facts: scanned(names), scannedAt: at(day), scannedBefore })
  const first = run(undefined, ['GET'], 1)
  expect(first.changes).toEqual({ none: 'first' })
  // A project scanned by an older Pabalu has no record yet: it is not called a first scan, or unchanged.
  expect(run(undefined, ['GET'], 1, true).changes).toEqual({ none: 'updated' })
  const second = run(JSON.parse(JSON.stringify(first.record)), ['GET', 'POST'], 2, true)
  expect(second.changes).toMatchObject({ diff: { from: at(1), to: at(2), counts: { featuresNew: 1 } } })
  expect(run(second.record, ['GET', 'POST'], 3, true).changes).toMatchObject({ diff: { empty: true } })
  // A record from another format is never guessed at.
  expect(run({ scannedAt: at(3), digest: { version: 99 } }, ['GET'], 4, true).changes).toEqual({ none: 'updated' })
})

test('reopening shows the stored summary of that scan only, and removing the project deletes it', async () => {
  const dir = fixture({})
  const preferences = join(dir, 'preferences.json')
  const library = projectLibrary(preferences)
  const project = await library.remember('One', { kind: 'folder', path: join(dir, 'one') })
  const first = compareScan({ facts: scanned(['GET']), scannedAt: '2026-01-01T00:00:00.000Z', scannedBefore: false })
  const second = compareScan({ stored: first.record, facts: scanned(['GET', 'POST']), scannedAt: '2026-01-02T00:00:00.000Z', scannedBefore: true })
  await writeJson(await digestFile(preferences, project.id), second.record)
  expect(await loadChanges(preferences, project.id, '2026-01-02T00:00:00.000Z')).toEqual(second.changes)
  expect(await loadChanges(preferences, project.id, '2026-01-09T00:00:00.000Z')).toBeUndefined()
  await library.remove(project.id)
  expect(await loadChanges(preferences, project.id, '2026-01-02T00:00:00.000Z')).toBeUndefined()
})
