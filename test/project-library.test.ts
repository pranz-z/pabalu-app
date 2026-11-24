import { expect, test } from 'vitest'
import { join } from 'node:path'
import { projectLibrary } from '../src/store/library.js'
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
