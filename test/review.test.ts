import { expect, test } from 'vitest'
import { findingId, orderFindings, reviewProject } from '../src/review/index.js'
import type { Finding } from '../src/review/types.js'
import type { ProjectFacts } from '../src/shared/index.js'

export const empty: ProjectFacts = { features: [], models: [], possibleRelations: [], declaredRelations: [], diagnostics: [], pages: [], symbolHashes: {} }

test('empty review states its limits', () => {
  expect(reviewProject(empty)).toMatchObject({ findings: [], partiallyRead: 0, hasMiddleware: false, notChecked: ['security scanning', 'logic', 'UI', 'tests'] })
})

test('finding ids include the evidence location and stay stable across scans', () => {
  const first = { file: 'app/actions.ts', line: 3 }
  const id = findingId('write-without-auth', 'save', first)
  expect(id).toBe('write-without-auth:save:app/actions.ts:3')
  expect(findingId('write-without-auth', 'save', { ...first })).toBe(id)
  expect(findingId('write-without-auth', 'save', { ...first, line: 4 })).not.toBe(id)
})

test('rank by check, file, line, then a stable id', () => {
  function row(check: Finding['check'], file: string, line: number): Finding {
    return { check, id: file + line, evidence: [{ file, line }], title: '', explanation: '', mightBeFine: '' }
  }
  const a = row('write-without-auth','a.ts',5), b = row('write-without-auth','a.ts',7)
  const c = row('write-without-auth','z.ts',1), d = row('unenforced-link','a.ts',1)
  expect(orderFindings([d,c,b,a])).toEqual([a,b,c,d])
})
