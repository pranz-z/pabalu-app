import { expect, test } from 'vitest'
import type { ScanSkeleton } from '../src/engine/index.js'
import { PartialScan } from '../src/server/partial.js'
import type { Feature } from '../src/shared/index.js'

const entries = ['a', 'b', 'c'].map((name, line) => ({ id: 'app/actions.ts#' + name, name, file: 'app/actions.ts', line: line + 1 }))

function skeleton(): ScanSkeleton {
  return {
    entries,
    facts: {
      models: [], declaredRelations: [], possibleRelations: [], diagnostics: [], schemaFiles: [],
      pages: [{ route: '/', file: 'app/page.tsx', line: 1, featureIds: entries.map(entry => entry.id) }],
    },
  }
}

function feature(at: number): Feature {
  const { id, name, file, line } = entries[at]
  return { id, name, file, line, triggers: [], reads: ['Note'], writes: [], nodes: [], edges: [], unknowns: [] }
}

function scan() {
  const partial = new PartialScan('/project', 'shop')
  partial.sources(new Map([['app/actions.ts', ['one', 'two']]]))
  partial.skeleton(skeleton(), { supported: true, apps: [] })
  return partial
}

test('features appear in entry order whatever order they arrive', () => {
  const partial = scan()
  for (const at of [2, 0, 1]) partial.feature({ at, id: entries[at].id, feature: feature(at) })
  const { project } = partial.view()
  expect(project.facts.features.map(item => item.name)).toEqual(['a', 'b', 'c'])
  expect(project.scanProgress).toEqual({ traced: 3, total: 3, untraced: [] })
  expect(project.readOnly).toBe(true)
  expect(project.name).toBe('shop')
})

test('dropped features count as traced and leave no row', () => {
  const partial = scan()
  partial.feature({ at: 1, id: entries[1].id })
  const { project } = partial.view()
  expect(project.facts.features).toEqual([])
  expect(project.scanProgress?.traced).toBe(1)
  expect(project.scanProgress?.untraced.map(item => item.name)).toEqual(['a', 'c'])
})

test('untraced entries are listed until traced', () => {
  const partial = scan()
  partial.feature({ at: 1, id: entries[1].id, feature: feature(1) })
  expect(partial.view().project.scanProgress?.untraced).toEqual([entries[0], entries[2]])
})

test('stopped after all entries are traced stays stopped', () => {
  const partial = scan()
  for (const at of [0, 1, 2]) partial.feature({ at, id: entries[at].id, feature: feature(at) })
  const progress = partial.view('time-limit').project.scanProgress
  expect(progress).toMatchObject({ stopped: 'time-limit', traced: 3, total: 3 })
})

test('page links point only to visible features', () => {
  const partial = scan()
  partial.feature({ at: 0, id: entries[0].id, feature: feature(0) })
  partial.feature({ at: 1, id: entries[1].id })
  expect(partial.view().project.facts.pages[0].featureIds).toEqual([entries[0].id])
})

test('a view before the skeleton is not ready and sources keep their lines', () => {
  const partial = new PartialScan('/project', 'shop')
  expect(partial.ready).toBe(false)
  partial.sources(new Map([['app/actions.ts', ['one', 'two']]]))
  partial.skeleton(skeleton(), { supported: true, apps: [] })
  expect(partial.ready).toBe(true)
  const snapshot = partial.view()
  expect(snapshot.project.sources).toEqual([{ id: expect.any(String), file: 'app/actions.ts', lines: 2 }])
  expect(snapshot.linesById.get(snapshot.project.sources[0].id)).toEqual(['one', 'two'])
  expect(snapshot.root).toBe('/project')
})
