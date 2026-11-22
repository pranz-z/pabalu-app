import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { featureStory, featureSummary } from '../src/explain/index.js'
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
    "import { Pool } from 'pg'\nimport { notify } from 'classnames'\nexport async function other() { return new Pool() }\n"
    + "export async function a() { notify('Select a date from the list'); notify('Update your profile settings'); return 1 }", schema)
  expect(feature.unknowns).toEqual([])
})

const body = (code: string) => `export async function a(x: any) { ${code} }`

test.each([
  ['unlisted ORM', "import { db } from 'tiny-orm'\n" + body("await db.table('users').insert({ id: 1 })")],
  ['deep import', "import { MongoClient } from 'mongodb/lib/index'\n" + body("await new MongoClient('x').connect()")],
  ['workspace package', "import { saveUser } from '@acme/db'\n" + body('await saveUser(x)')],
  ['platform binding', "import { getCloudflareContext } from '@opennextjs/cloudflare'\n" + body('await getCloudflareContext().env.DB.prepare(x).run()')],
  ['opaque service', "import { Resend } from 'resend'\n" + body("await new Resend('k').emails.send({ to: x })")],
  ['shorthand', "import { store } from 'acme-store'\n" + body('return Object.keys({ store })')],
  ['base class', "import { Base } from 'acme-store'\nclass Repo extends Base {}\n" + body('return new Repo().save()')],
  ['top-level require', "const { Client } = require('acme-store')\n" + body('return new Client().save()')],
  ['unresolvable import', body('return (await import(x)).save()')],
  ['env binding', body('await (process.env as any).DB.prepare(x).run()')],
  ['env binding in a variable', body('const db: any = process.env.DB; await db.prepare(x).run()')],
  ['declared global', 'declare const DB: any\n' + body('await DB.prepare(x).run()')],
  ['built-in loader', body("process.getBuiltinModule('node:sqlite')")],
  ['built code', body('return new Function(x)()')],
  ['child process', "import { execSync } from 'node:child_process'\n" + body('execSync(x)')],
  ['runtime global', body('await Bun.sql.unsafe(x)')],
  ['named re-export', "import { save } from '../lib/named'\n" + body('await save(x)')],
  ['star re-export', "import { save } from '../lib/star'\n" + body('await save(x)')],
  ['default re-export', "import save from '../lib/standard'\n" + body('await save(x)')],
  ['local namespace', "import * as store from '../lib/named'\n" + body('await store.save(x)')],
  ['namespace re-export', "import { store } from '../lib/grouped'\n" + body('await store.save(x)')],
  ['dynamic local import', body("await (await import('../lib/named')).save(x)")],
])('%s is unknown unless known safe', async (_, action) => {
  expect((await scan(action, {
    ...schema,
    'lib/named.ts': "export { save } from 'acme-store'\n",
    'lib/star.ts': "export * from 'acme-store'\n",
    'lib/standard.ts': "import save from 'acme-store'\nexport default save\n",
    'lib/grouped.ts': "export * as store from 'acme-store'\n",
  })).unknowns).not.toEqual([])
})

test.each([
  ['listed utility', "import clsx from 'clsx'\n" + body('return clsx(x)')],
  ['cache', "import { revalidatePath } from 'next/cache'\n" + body("revalidatePath('/')")],
  ['env string', body('const list = process.env.HOSTS; return [process.env.URL?.trim(), list?.split(",")]')],
  ['type only', "import { Session } from 'acme-store'\n" + body('const session = x as Session; return session')],
  ['own function called require', 'function require(permission: string) { return permission.length > 0 }\n' + body("return require('desk:write')")],
  ['shadowed name', "import { save } from 'acme-store'\n" + body('const save = () => 1; return save()')],
  ['local helper', "import { twice } from '../lib/math'\n" + body('return twice(2)')],
])('%s stays clean', async (_, action) => {
  const feature = await scan(action, { ...schema, 'lib/math.ts': "import { save } from 'acme-store'\nexport const twice = (n: number) => n * 2\nexport const keep = save\n" })
  expect(feature.unknowns).toEqual([])
  expect(feature.outside).toBeUndefined()
})

test.each([
  ['fetch', body("await fetch('https://x.example/rest/v1/users', { method: 'POST', body: '{}' })"), /uses fetch/],
  ['global fetch', body("await globalThis.fetch('https://x.example/users', { method: x })"), /uses fetch/],
  ['file write', "import { writeFile } from 'node:fs/promises'\n" + body("await writeFile('db.json', '{}')"), /uses the file system/],
])('%s is never reported as "no database writes"', async (_, action, named) => {
  const feature = await scan(action, schema)
  expect(feature.outside).toHaveLength(1)
  for (const text of [featureSummary(feature).join(' '), featureStory(feature)]) {
    expect(text).toMatch(named)
    expect(text).not.toMatch(/no database writes|no unknown effects/)
  }
})
