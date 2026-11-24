import { expect, test } from 'vitest'
import { structureView } from '../src/explain/structure.js'
import { systemView } from '../src/shared/system.js'
import { facts, feature, node, page, systemFacts, table, write } from './system-fixtures.js'

const groupOf = (view: ReturnType<typeof structureView>, name: string) => view.groups.find(group => group.tables.includes(name))!.id

test('a feature goes through its helper files but its own file is not shared code', () => {
  const view = structureView(facts({
    features: [feature('a', {
      file: 'app/a/actions.ts',
      nodes: [node('n1', 'app/a/actions.ts', 'entry'), node('n2', 'lib/billing.ts', 'external'), node('n3', 'lib/access.ts', 'external')],
      frameTable: [{ key: 'k', name: 'x', file: 'lib/auth.ts', line: 1 }],
    })],
    pages: [page('/a', ['a'])],
  }))
  expect(view.files.map(file => file.path)).toEqual(['lib/access.ts', 'lib/auth.ts', 'lib/billing.ts'])
  expect(view.files[0]).toMatchObject({ name: 'access.ts', folder: 'lib', featureIds: ['a'], areas: ['/a'] })
  expect(view.areaFiles).toEqual([{ area: '/a', file: 'lib/access.ts' }, { area: '/a', file: 'lib/auth.ts' }, { area: '/a', file: 'lib/billing.ts' }])
})

test('an entry file of one feature is shared code for another, once', () => {
  const view = structureView(facts({
    features: [
      feature('A', { file: 'lib/x.ts', nodes: [node('a1', 'lib/x.ts', 'external')] }),
      feature('B', { file: 'app/b/actions.ts', nodes: [node('b1', 'lib/x.ts', 'external')] }),
    ],
    pages: [page('/a', ['A']), page('/b', ['B'])],
  }))
  expect(view.files).toHaveLength(1)
  expect(view.files[0]).toMatchObject({ path: 'lib/x.ts', featureIds: ['B'], areas: ['/b'] })
})

test('steps place effects where they happen', () => {
  const view = structureView(facts({
    models: ['Order', 'Lock', 'Plan', 'Note'].map(table),
    features: [feature('f', {
      file: 'app/a/actions.ts', reads: ['Order'], writes: [write('Lock', { via: 'cascade' }), write('Plan')], mayRead: ['Note'],
      nodes: [node('r', 'lib/billing.ts', 'read', { model: 'Order' }), node('w', 'lib/billing.ts', 'write', { model: 'Lock', via: 'cascade' }),
        node('p', 'app/a/actions.ts', 'write', { model: 'Plan', op: 'create' })],
    })],
    pages: [page('/a', ['f'])],
  }))
  const group = groupOf(view, 'Order')
  expect(view.fileData).toEqual([{ from: 'lib/billing.ts', to: group, use: { shows: true, saves: false, mayShow: false, maySave: true } }])
  expect(view.areaData).toEqual([{ from: '/a', to: group, use: { shows: false, saves: true, mayShow: true, maySave: false } }])
})

test('unknown steps count on the file that holds them', () => {
  const view = structureView(facts({
    features: [feature('f', { file: 'app/a/actions.ts', nodes: [node('u', 'lib/billing.ts', 'unknown'), node('v', 'lib/billing.ts', 'external')] })],
    pages: [page('/a', ['f'])],
  }))
  expect(view.files[0]).toMatchObject({ path: 'lib/billing.ts', unknowns: 1 })
})

test('a feature shared by two areas links its files from both', () => {
  const view = structureView(facts({
    features: [feature('f', { file: 'app/a/actions.ts', nodes: [node('n', 'lib/x.ts', 'external')] })],
    pages: [page('/a/x', ['f']), page('/b/y', ['f'])],
  }))
  expect(view.areaFiles.map(link => link.area).sort()).toEqual(['/a', '/b'])
})

test('every system area link is reachable', () => {
  const input = systemFacts()
  const view = structureView(input)
  const flags = ['shows', 'saves', 'mayShow', 'maySave'] as const
  for (const link of systemView(input).areaLinks) {
    for (const flag of flags) {
      if (!link.use[flag]) continue
      const direct = view.areaData.some(item => item.from === link.area && item.to === link.group && item.use[flag])
      const throughFile = view.areaFiles.some(item => item.area === link.area &&
        view.fileData.some(data => data.from === item.file && data.to === link.group && data.use[flag]))
      expect(direct || throughFile, link.area + ' ' + link.group + ' ' + flag).toBe(true)
    }
  }
  expect(view.files.map(file => file.path)).toEqual(['lib/billing.ts', 'lib/community.ts'])
  expect(view.files.find(file => file.path === 'lib/community.ts')!.unknowns).toBe(1)
})

test('many files group by folder without losing any', () => {
  const paths = Array.from({ length: 14 }, (_, index) => ['lib/a', 'lib/b', 'lib/c'][index % 3] + '/f' + index + '.ts')
  const view = structureView(facts({
    features: [feature('f', { file: 'app/a/actions.ts', nodes: paths.map((path, index) => node('n' + index, path, 'external')) })],
    pages: [page('/a', ['f'])],
  }))
  expect(view.grouped).toBe(true)
  expect(view.folders.map(folder => folder.folder)).toEqual(['lib/a', 'lib/b', 'lib/c'])
  expect(view.folders.flatMap(folder => folder.files).sort()).toEqual([...paths].sort())
})

test('no features is an empty view', () => {
  expect(structureView(facts({ pages: [page('/p')] }))).toMatchObject({ files: [], folders: [], areaFiles: [], fileData: [], areaData: [], grouped: false })
})
