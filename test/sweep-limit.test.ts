import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

// About seven syntax nodes per line, none of them near a database.
const table = (lines: number) => `export function table() {\n${Array.from({ length: lines }, (_, i) => `const row${i} = [${i}, 'x']`).join('\n')}\n}`

// `handOver` passes a callback to a package, which the callback search follows. `list` only refers
// to the table, which the reference sweep follows.
async function reasons(lines: number) {
  const facts = await scanProject(fixture({
    'prisma/schema.prisma': 'model Book {\n id Int @id\n}',
    'table.ts': table(lines),
    'app/actions.ts': `'use server'
import { later } from 'some-package'
import { table } from '../table'
export async function handOver() { later(() => table) }
export async function list() { return [table] }`,
  }))
  return Object.fromEntries(facts.features.map(feature => [feature.name, feature.unknowns.map(unknown => unknown.cause).sort()]))
}

test('a search of a few tens of thousands of nodes finishes instead of assuming a database', async () => {
  const found = await reasons(6_000)
  expect(found.handOver).not.toContain('sweep.callback')
  expect(found.list).not.toContain('scan.limit')
}, 60_000)

test('a search past the limit still reports an unknown', async () => {
  const found = await reasons(20_000)
  expect(found.handOver).toContain('sweep.callback')
  expect(found.list).toContain('scan.limit')
}, 120_000)
