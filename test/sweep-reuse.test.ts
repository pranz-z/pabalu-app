import { Node } from 'ts-morph'
import { expect, test } from 'vitest'
import { compiler } from '../src/engine/project/compiler.js'
import { buildOrigins } from '../src/engine/sweep/origins.js'
import { largeProjectFiles } from './large-project.js'

// Helpers that return each other's results, alias values and pass callbacks, with no database.
const chain: Record<string, string> = Object.fromEntries(Array.from({ length: 5 }, (_, module) => [
  `lib/m${module}.ts`,
  [
    module < 4 ? `import { f${module + 1}_0 } from './m${module + 1}'` : '',
    ...Array.from({ length: 6 }, (_, i) => {
      const next = i < 5 ? `f${module}_${i + 1}` : module < 4 ? `f${module + 1}_0` : undefined
      return `export function f${module}_${i}(cb?: () => unknown) { const value = ${next ? next + '(cb)' : 'cb?.()'}; const alias = value; return alias ?? { inner: value } }`
    }),
    `export const run${module} = () => f${module}_0(() => f${module}_3())`,
  ].join('\n'),
]))

function answers(files: Record<string, string>, searchLimit: number, reuse: boolean) {
  const project = compiler(new Map(Object.entries(files)), [])
  const origins = buildOrigins(project, new Set(), { searchLimit, reuse })
  const entry = origins.forEntry(() => true, new Set())
  const results: boolean[] = []
  for (const source of project.getSourceFiles()) {
    source.forEachDescendant(node => {
      if (Node.isCallExpression(node) || Node.isPropertyAccessExpression(node)) {
        results.push(entry.capability(node), entry.capability(node, true))
      }
    })
  }
  return { results, stats: entry.stats() }
}

test('reuse gives the same capability answers as a fresh search, including at the limit', () => {
  for (const files of [chain, largeProjectFiles()]) {
    for (const searchLimit of [30_000, 200, 25]) {
      const fresh = answers(files, searchLimit, false)
      const reused = answers(files, searchLimit, true)
      expect(reused.results).toEqual(fresh.results)
      expect(fresh.stats).toEqual({ skipped: 0, reruns: 0 })
    }
  }
  expect(answers(chain, 30_000, true).stats.skipped).toBeGreaterThan(0)
  expect(answers(chain, 200, true).stats.reruns).toBeGreaterThan(0)
// Twelve full searches over a large project take about 16 s alone (14 s when this test was added) and more when the whole suite runs in parallel.
}, 90_000)
