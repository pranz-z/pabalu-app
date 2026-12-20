import { join } from 'node:path'
import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { npmRepo, pnpmRepo } from './monorepo-fixtures.js'

// Answer keys, written before the first scan. Each row: [reads, writes, unknown count].
const pnpmKey: Record<string, [string[], string[], number]> = {
  'apps/web/app/api/posts/route.ts#GET': [['posts'], [], 0],
  'apps/web/app/api/posts/route.ts#POST': [[], ['audit.create', 'posts.create'], 0],
  'apps/web/app/api/users/route.ts#GET': [['users'], [], 0],
  // `@acme/ghost` is in no workspace folder: it stays an unknown.
  'apps/web/app/api/ghost/route.ts#GET': [[], [], 1],
}
const npmKey: Record<string, [string[], string[], number]> = {
  'apps/site/app/api/posts/route.ts#GET': [['Post'], [], 0],
  'apps/site/app/api/posts/route.ts#POST': [[], ['Post.create', 'User.update'], 0],
}

async function scan(root: string) {
  const seen: string[] = []
  const facts = await scanProject(root, files => seen.push(...files.keys()), false, { workers: 1 })
  const rows = Object.fromEntries(facts.features.filter(feature => feature.route).map(feature => [
    feature.file + '#' + feature.method,
    [[...feature.reads].sort(), feature.writes.map(write => write.model + '.' + write.op).sort(), feature.unknowns.length],
  ]))
  return { facts, rows, seen, stack: (facts.stack ?? []).map(item => item.id) }
}
const models = (facts: Awaited<ReturnType<typeof scan>>['facts']) => facts.models.map(model => model.name).sort()

test('pnpm monorepo opened at its root: imports of workspace packages are followed', async () => {
  const { facts, rows, stack } = await scan(fixture(pnpmRepo))
  expect(rows).toEqual(pnpmKey)
  expect(models(facts)).toEqual(['audit', 'posts', 'users'])
  expect(facts.declaredRelations.map(relation => [relation.from, relation.to])).toEqual([['posts', 'users']])
  // `drizzle-orm` is only declared in packages/db/package.json.
  expect(stack).toContain('drizzle')
  expect(stack).toContain('nextjs')
})

test('pnpm monorepo opened at one app: only the packages it depends on are read, transitively', async () => {
  const root = fixture(pnpmRepo)
  const { facts, rows, seen, stack } = await scan(join(root, 'apps/web'))
  // The same reads and writes; paths of the app stay relative to the opened folder.
  expect(Object.fromEntries(Object.entries(rows).map(([key, value]) => [key.replace('apps/web/', ''), value])))
    .toEqual(Object.fromEntries(Object.entries(pnpmKey).map(([key, value]) => [key.replace('apps/web/', ''), value])))
  expect(models(facts)).toEqual(['audit', 'posts', 'users'])
  expect(stack).toContain('drizzle')
  // @acme/db and its dependency @acme/env are read; @acme/ui, @acme/legacy and the other app are not.
  const packages = new Set(seen.filter(file => file.startsWith('_workspace/')).map(file => file.split('/').slice(1, 3).join('/')))
  expect([...packages].sort()).toEqual(['packages/db', 'packages/env'])
  expect(seen).not.toContain('_workspace/packages/legacy/index.ts')
})

test('an app that depends on no workspace package reads none', async () => {
  const root = fixture(pnpmRepo)
  const { seen, stack } = await scan(join(root, 'apps/docs'))
  expect(seen.filter(file => file.startsWith('_workspace/'))).toEqual(['_workspace/packages/ui/index.tsx', '_workspace/packages/ui/package.json'])
  expect(stack).not.toContain('drizzle')
})

test('npm workspaces (object form), main entry and a deep import by file path, at the root', async () => {
  const { facts, rows, stack } = await scan(fixture(npmRepo))
  expect(rows).toEqual(npmKey)
  expect(models(facts)).toEqual(['Post', 'User'])
  expect(stack).toContain('prisma')
})

test('npm workspaces opened at one app', async () => {
  const root = fixture(npmRepo)
  const { facts, rows, seen, stack } = await scan(join(root, 'apps/site'))
  expect(Object.fromEntries(Object.entries(rows).map(([key, value]) => [key.replace('apps/site/', ''), value])))
    .toEqual(Object.fromEntries(Object.entries(npmKey).map(([key, value]) => [key.replace('apps/site/', ''), value])))
  expect(models(facts)).toEqual(['Post', 'User'])
  expect(stack).toContain('prisma')
  expect(seen).toContain('_workspace/packages/data/prisma/schema.prisma')
  expect(seen.some(file => file.includes('apps/other'))).toBe(false)
})

test('a folder that is not in any workspace is scanned as before', async () => {
  const root = fixture({ ...npmRepo, 'tools/script/package.json': JSON.stringify({ name: 'script', dependencies: { '@shop/data': '*' } }), 'tools/script/run.ts': "import { prisma } from '@shop/data'\nexport async function run() { await prisma.post.deleteMany() }" })
  const { seen } = await scan(join(root, 'tools/script'))
  expect(seen.filter(file => file.startsWith('_workspace/'))).toEqual([])
})

test('a workspace package that is not listed by the workspace globs is not followed', async () => {
  const root = fixture({ ...pnpmRepo })
  const { rows } = await scan(root)
  // packages/legacy is excluded by `!packages/legacy`: its import of @acme/db is not resolved to it, and nothing else imports it.
  expect(Object.keys(rows).some(key => key.includes('legacy'))).toBe(false)
})

// Two apps with the same alias `@/*` pointing at their own folders: each file is resolved with its own app's tsconfig.
const aliased = {
  ...pnpmRepo,
  'apps/web/tsconfig.json': '{ // comments are allowed\n "compilerOptions": { "paths": { "@/*": ["./*"] } } }',
  'apps/web/lib/record.ts': "import { db, audit } from '@acme/db'\nexport async function record() { await db.insert(audit).values({ note: 'x' }) }",
  'apps/web/app/api/record/route.ts': "import { record } from '@/lib/record'\nexport async function POST() { await record(); return new Response(null, { status: 204 }) }",
  'apps/admin/package.json': JSON.stringify({ name: '@acme/admin', dependencies: { next: '15', '@acme/db': 'workspace:*' } }),
  'apps/admin/tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }',
  'apps/admin/src/lib/record.ts': "import { db, users } from '@acme/db'\nexport async function record() { await db.delete(users) }",
  'apps/admin/app/api/record/route.ts': "import { record } from '@/lib/record'\nexport async function POST() { await record(); return new Response(null, { status: 204 }) }",
}

test('each workspace package resolves its own tsconfig aliases, at the root and opened alone', async () => {
  const root = fixture(aliased)
  const { rows } = await scan(root)
  expect(rows['apps/web/app/api/record/route.ts#POST']).toEqual([[], ['audit.create'], 0])
  expect(rows['apps/admin/app/api/record/route.ts#POST']).toEqual([[], ['users.delete'], 0])
  const alone = await scan(join(root, 'apps/admin'))
  expect(alone.rows['app/api/record/route.ts#POST']).toEqual([[], ['users.delete'], 0])
})

// Aliases that only a shared base config defines, reached through `extends` in every form.
const baseRecord = (table: string, op: string) => `import { db, ${table} } from '@acme/db'\nexport async function record() { await db.${op} }`
const routeOf = "import { record } from '@/lib/record'\nexport async function POST() { await record(); return new Response(null, { status: 204 }) }"
const extended = {
  ...pnpmRepo,
  // Relative file, one level up, with `.json` omitted; the base sets baseUrl and paths.
  'tooling/tsconfig.base.json': '{ "compilerOptions": { "baseUrl": "../apps/web", "paths": { "@/*": ["./*"] } } }',
  'apps/web/tsconfig.json': '{ "extends": "../../tooling/tsconfig.base" }',
  'apps/web/lib/record.ts': baseRecord('audit', "insert(audit).values({ note: 'x' })"),
  'apps/web/app/api/record/route.ts': routeOf,
  // A workspace package name, a subpath inside it, and an array where the later entry wins.
  'packages/tsconfig/package.json': JSON.stringify({ name: '@acme/tsconfig' }),
  'packages/tsconfig/base.json': '{ "compilerOptions": { "paths": { "@/*": ["../../apps/admin/WRONG/*"], "~/*": ["../../apps/admin/WRONG/*"] } } }',
  'packages/tsconfig/react.json': '{ "extends": "./base.json", "compilerOptions": { "paths": { "@/*": ["../../apps/admin/src/*"] } } }',
  'apps/admin/package.json': JSON.stringify({ name: '@acme/admin', dependencies: { next: '15', '@acme/db': 'workspace:*' }, devDependencies: { '@acme/tsconfig': 'workspace:*' } }),
  'apps/admin/tsconfig.json': '{ "extends": ["@acme/tsconfig/base.json", "@acme/tsconfig/react"] }',
  'apps/admin/src/lib/record.ts': baseRecord('users', 'delete(users)'),
  'apps/admin/app/api/record/route.ts': routeOf,
  // Cycle and a missing file fail closed.
  'apps/loop/package.json': JSON.stringify({ name: '@acme/loop', dependencies: { next: '15' } }),
  'apps/loop/tsconfig.json': '{ "extends": "./a.json" }',
  'apps/loop/a.json': '{ "extends": "./b.json" }',
  'apps/loop/b.json': '{ "extends": "./a.json" }',
  'apps/gone/package.json': JSON.stringify({ name: '@acme/gone', dependencies: { next: '15' } }),
  'apps/gone/tsconfig.json': '{ "extends": ["./missing.json", "@nowhere/config"] }',
}

test('aliases that only a base config defines are followed (relative, package name, array), at the root and opened alone', async () => {
  const root = fixture(extended)
  const { rows } = await scan(root)
  expect(rows['apps/web/app/api/record/route.ts#POST']).toEqual([[], ['audit.create'], 0])
  expect(rows['apps/admin/app/api/record/route.ts#POST']).toEqual([[], ['users.delete'], 0])
  const web = await scan(join(root, 'apps/web'))
  expect(web.rows['app/api/record/route.ts#POST']).toEqual([[], ['audit.create'], 0])
  const admin = await scan(join(root, 'apps/admin'))
  expect(admin.rows['app/api/record/route.ts#POST']).toEqual([[], ['users.delete'], 0])
})

test('a cycle or a missing config in `extends` is ignored without a crash', async () => {
  const root = fixture(extended)
  for (const app of ['apps/loop', 'apps/gone']) await expect(scan(join(root, app))).resolves.toBeDefined()
  await expect(scan(root)).resolves.toBeDefined()
})
