import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { featureSummary } from '../src/explain/index.js'
import { fixture } from './fixture.js'

const schema = { 'prisma/schema.prisma': 'model User {\n id String @id\n}\n' }

async function scan(action: string, extra: Record<string, string> = {}) {
  const root = fixture({ ...extra, 'app/actions.ts': "'use server'\n" + action })
  return (await scanProject(root)).features.find(feature => feature.name === 'a')!
}

const viaHelper = {
  'lib/db.ts': "import { createServerClient } from '@supabase/ssr'\nexport async function client() { return createServerClient('u', 'k', {}) }",
}

test('a Supabase write behind a helper is never "no writes, no unknowns"', async () => {
  const action = "import { client } from '../lib/db'\nexport async function a() { const db = await client(); await db.from('blocks').insert({ id: 1 }) }"
  for (const extra of [viaHelper, { ...schema, ...viaHelper }]) {
    const feature = await scan(action, extra)
    expect(feature.unknowns).not.toEqual([])
    expect(featureSummary(feature).join(' ')).not.toMatch(/no database writes|no unknown effects/)
  }
})

test.each([
  ['pg', "import { Pool } from 'pg'\nconst db = new Pool()\nexport async function a() { await db.query(process.env.Q!) }"],
  ['drizzle', "import { drizzle } from 'drizzle-orm/libsql'\nconst db = drizzle('x')\nexport async function a() { await db.insert({}).values({}) }"],
  ['namespace', "import * as mongo from 'mongodb'\nexport async function a() { await new mongo.MongoClient('x').connect() }"],
  ['dynamic import', "export async function a() { const db = await import('better-sqlite3'); return db }"],
  ['sql through an unlisted package', "import { run } from 'some-driver'\nexport async function a() { await run('INSERT INTO users VALUES (1)') }"],
  ['lower-case sql', "import { run } from 'some-driver'\nexport async function a() { await run('select * from users where id = $1') }"],
])('%s beside Prisma is an unknown', async (_, action) => {
  expect((await scan(action, schema)).unknowns).not.toEqual([])
})

test('a project with no schema cannot have a clean feature', async () => {
  expect((await scan('export async function a() { return 1 }')).unknowns).toHaveLength(1)
})

test('prose and unused imports are not data access', async () => {
  const feature = await scan(
    "import { Pool } from 'pg'\nimport { notify } from 'toast-kit'\nexport async function other() { return new Pool() }\n"
    + "export async function a() { notify('Select a date from the list'); notify('Update your profile settings'); return 1 }", schema)
  expect(feature.unknowns).toEqual([])
})
