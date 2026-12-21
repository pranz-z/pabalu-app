import { describe, expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import type { ProjectFacts } from '../src/shared/index.js'
import { fixture } from './fixture.js'
import { adapterApp, aliasExtendsApp, configApp, expected, folderApp, queryExtendsApp } from './prisma8-fixtures.js'
import { configuredSchema } from '../src/engine/schema/config.js'
import { featureFacts } from './prisma-providers.test.js'

// Answer key written from the fixture source: every app has the same actions.
const features = {
  'app/actions.ts#listPosts': { reads: ['Post', 'User'], writes: [] },
  'app/actions.ts#createBoth': { reads: [], writes: ['AuditLog.create', 'User.create'] },
  'app/actions.ts#renameAndLog': { reads: [], writes: ['AuditLog.create', 'Post.update'] },
  'app/actions.ts#removeUser': { reads: [], writes: ['Post.delete.cascade', 'User.delete'] },
}

describe.each([
  ['an adapter client from a generated relative path', adapterApp],
  ['an aliased generated import with $extends chains', aliasExtendsApp],
  ['a schema named by prisma.config.ts', configApp],
  ['a multi-file schema folder named by prisma.config.ts', folderApp],
] as const)('Prisma 8: %s', (_name, app) => {
  let facts: ProjectFacts
  test('scans without diagnostics and reads the models', async () => {
    facts = await scanProject(fixture(app), undefined, false, { workers: 1 })
    expect(facts.diagnostics).toEqual([])
    expect(facts.models.map(model => model.name).sort()).toEqual(expected.models)
  })
  test('finds every read and write', () => {
    const found = featureFacts(facts)
    expect(Object.keys(found).sort()).toEqual(Object.keys(features).sort())
    for (const [id, key] of Object.entries(features)) {
      expect({ id, reads: found[id].reads, writes: found[id].writes, unknowns: found[id].unknowns }).toEqual({ id, ...key, unknowns: [] })
    }
  })
})

describe('Prisma 8: a query extension', () => {
  test('is reported as an unknown, with the reads and writes still found', async () => {
    const facts = await scanProject(fixture(queryExtendsApp), undefined, false, { workers: 1 })
    expect(facts.diagnostics).toEqual([])
    const found = featureFacts(facts)
    for (const [id, key] of Object.entries(features)) {
      expect({ id, reads: found[id].reads, writes: found[id].writes }).toEqual({ id, ...key })
      expect(found[id].unknowns, id).toContain('Prisma extension may reach custom client or query effects')
    }
  })
})

describe('Prisma 8: reading prisma.config.ts', () => {
  const read = (body: string) => configuredSchema(body, 'prisma.config.ts')
  test('reads the static forms', () => {
    expect(read("export default defineConfig({ schema: 'db/main.prisma' })")).toBe('db/main.prisma')
    expect(read('export default defineConfig({ schema: `db/main.prisma` })')).toBe('db/main.prisma')
    expect(read("import path from 'node:path'\nexport default defineConfig({ schema: path.join(__dirname, 'db', 'schema') })")).toBe('db/schema')
    expect(read("const schema = 'db'\nconst config = defineConfig({ schema })\nexport default config")).toBe('db')
    expect(read("module.exports = defineConfig({ schema: './db/' })")).toBe('./db/')
  })
  test('gives no answer for a computed or missing setting', () => {
    expect(read('export default defineConfig({ schema: process.env.SCHEMA })')).toBeUndefined()
    expect(read('export default defineConfig({ schema: path.join(root, "db") })')).toBeUndefined()
    expect(read("export default defineConfig({ datasource: { url: 'x' } })")).toBeUndefined()
  })
  test('a configured schema that does not exist is a diagnostic, not a silent fallback', async () => {
    const facts = await scanProject(fixture({ ...adapterApp, 'prisma.config.ts': "export default { schema: 'nowhere/schema.prisma' }" }), undefined, false, { workers: 1 })
    expect(facts.diagnostics.map(item => item.file + ': ' + item.message)).toEqual(['prisma.config.ts: Configured Prisma schema has no readable project schema files'])
    expect(facts.models).toEqual([])
  })
})
