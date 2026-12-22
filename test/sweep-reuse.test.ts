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

// The same chain, ending in a database client.
const reaching = { ...chain, 'lib/m4.ts': "import { PrismaClient } from '@prisma/client'\nconst db = new PrismaClient()\n" + chain['lib/m4.ts'].replace("cb?.()", 'db') }

test('reuse gives the same capability answers as a fresh search', () => {
  for (const files of [chain, reaching, largeProjectFiles()]) {
    const fresh = answers(files, 30_000, false)
    expect(answers(files, 30_000, true).results).toEqual(fresh.results)
    expect(fresh.stats).toEqual({ skipped: 0 })
  }
  expect(answers(reaching, 30_000, false).results).toContain(true)
  expect(answers(chain, 30_000, true).stats.skipped).toBeGreaterThan(0)
}, 90_000)

test('a search that gives up never hides a capability, and reuse keeps an answer it proved', () => {
  for (const files of [chain, reaching]) {
    const truth = answers(files, 30_000, false).results
    for (const searchLimit of [200, 25]) {
      const reused = answers(files, searchLimit, true).results
      expect(reused.filter((found, at) => truth[at] && !found)).toEqual([])
    }
  }
  // A fresh search gives up on some of these; with reuse, what was already proved clear stays clear.
  const count = (reuse: boolean) => answers(chain, 200, reuse).results.filter(Boolean).length
  expect(count(true)).toBeLessThanOrEqual(count(false))
})
