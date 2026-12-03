import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const schema = 'model Record {\n id String @id\n stamp DateTime\n}'
const client = "import { PrismaClient } from '@prisma/client'; export const db = new PrismaClient()"
const write = "db.record.create({ data: { id: 'draft', stamp: new Date() } })"

async function scan(source: string, files: Record<string,string> = {}) {
  return scanProject(fixture({
    'prisma/schema.prisma': schema,
    'db.ts': client,
    'actions.ts': "'use server'; import { db } from './db';\n" + source,
    ...files,
  }))
}

test('wide dynamic lookups retain data fields and arrays', async () => {
  const rows = Array.from({ length: 24 }, (_, i) => `row${i}: { label: 'label${i}' }`).join(',')
  const { features } = await scan(`
    const rows = { ${rows} }
    export function label(key: string) { return rows[key]?.label?.toUpperCase() }
    export function supplied(key: string, label: string) { return ({ first: label })[key]?.trim() }
    export function mutated(key: number) {
      const rows = ['a', 'b']
      rows.push('c')
      rows[key] = 'd'
      return rows[key]?.toUpperCase()
    }
  `)
  expect(features).toHaveLength(3)
  for (const feature of features) expect(feature.unknowns,feature.name).toEqual([])
})

test('typed strings and arrays keep their element types through iteration', async () => {
  const { features: [feature] } = await scan(`
    export function run(input: { text: string }, other: string[]) {
      for (const item of input.text.split(',')) item.trim().toUpperCase()
      for (const item of other) item.trim().toUpperCase()
    }
  `)
  expect(feature.unknowns).toEqual([])
})

test.each([
  ['table function', `const table = { first: () => ${write} }; return table[key]()`],
  ['table getter', `const table = { get first() { return ${write} } }; return table[key]`],
  ['table client', 'const table = { first: db }; return table[key].record.findMany()'],
  ['array mutation through an alias', `const list = []; const alias = list; alias.push(() => ${write}); list[key]()`],
  ['object mutation through an alias', `const table = { first: 'data' }; const alias = table; alias[key] = () => ${write}; table[key]()`],
  ['callback argument to fetch', `const cb = () => ${write}; return fetch('/endpoint', { cb })`],
  ['getter argument to JSON.stringify', `return JSON.stringify({ get payload() { return ${write} } })`],
  ['client argument derived from a query branch', 'const row = await db.record.findFirst(); return fetch("/endpoint", { body: key ? row : db })'],
])('%s keeps an effect or unknown visible', async (_, body) => {
  const { features: [feature] } = await scan(`export async function run(key: any) { ${body} }`)
  expect(feature.writes.length + feature.unknowns.length).toBeGreaterThan(0)
})

test('raw queries remain unknown', async () => {
  const { features: [feature] } = await scan('export function run() { return db.$queryRaw`select 1` }')
  expect(feature.unknowns.map(item => item.reason)).toEqual([expect.stringContaining('$queryRaw')])
})

test('built-in error constructors are effect free while subclass constructors still run', async () => {
  const { features: [feature] } = await scan(`
    class DomainError extends TypeError {
      constructor(message: string) { super(message); ${write} }
    }
    export function run() { throw new DomainError('invalid') }
  `)
  expect(feature.unknowns).toEqual([])
  expect(feature.writes.map(effect => effect.op)).toEqual(['create'])
})

test('an Error subclass can forward a getter to the built-in constructor', async () => {
  const { features: [feature] } = await scan(`
    class DomainError extends Error {
      constructor(options: ErrorOptions) { super('invalid', options) }
    }
    export function run() { return new DomainError({ get cause() { return ${write} } }) }
  `)
  expect(feature.writes.length + feature.unknowns.length).toBeGreaterThan(0)
})

test('a shadowed error base remains effectful or unresolved', async () => {
  const { features: [feature] } = await scan(`
    class Error { constructor() { ${write} } }
    class DomainError extends Error {}
    export function run() { throw new DomainError() }
  `)
  expect(feature.writes.length + feature.unknowns.length).toBeGreaterThan(0)
})

test('data from a query and a shared helper across an import cycle stays feature-specific', async () => {
  const entries = Array.from({ length: 32 }, (_, i) => `export function safe${i}() { return send('draft') }`).join('\n')
  const { features } = await scan(`
    import { send } from './send'
    ${entries}
    export async function logged() {
      const row = await db.record.findFirst()
      if (!row) return
      await db.$transaction(async tx => { await send(row.stamp,tx) })
    }
    export function escaped() { return send(db) }
  `, {
    'send.ts': `import { echo } from './echo'
      export function send(value: any, tx?: any) {
        if (tx) return tx.record.create({ data: { id: echo('draft'), stamp: value } })
        return fetch('/endpoint', { body: value })
      }`,
    'echo.ts': "import { send } from './send'; export { send }; export function echo(value: string) { return value }",
  })
  expect(features).toHaveLength(34)
  for (const feature of features.filter(item => item.name.startsWith('safe'))) {
    expect(feature.unknowns,feature.name).toEqual([])
  }
  const logged = features.find(item => item.name === 'logged')!
  expect(logged.unknowns).toEqual([])
  expect(logged.reads).toEqual(['Record'])
  expect(logged.writes.map(effect => effect.op)).toEqual(['create'])
  expect(features.find(item => item.name === 'escaped')?.unknowns.length).toBeGreaterThan(0)
})

test('NextAuth emits one provider unknown per feature and retains session callback reads', async () => {
  const { features } = await scan(`
    import { auth, signIn } from './auth'
    export async function login() { await signIn('credentials'); return signIn('credentials') }
    export function session() { return auth() }
  `, {
    'auth.ts': `import NextAuth from 'next-auth'
      import Credentials from 'next-auth/providers/credentials'
      import { db } from './db'
      export const { auth, signIn, handlers } = NextAuth({
        providers: [Credentials({ authorize() { return ${write} } })],
        callbacks: { session() { return db.record.findFirst() } }
      })`,
    'app/api/session/route.ts': "import { handlers } from '../../../auth'; export const GET = handlers.GET",
  })
  for (const name of ['login','GET']) {
    const feature = features.find(item => item.name === name)!
    expect(feature.unknowns.map(item => item.reason)).toEqual([expect.stringMatching(/NextAuth .* authorize/)])
    expect(feature.reads).toEqual(['Record'])
  }
  expect(features.find(item => item.name === 'session')?.unknowns).toEqual([])
})

test('reading the session runs session callbacks and the session event, not sign-in events', async () => {
  const { features } = await scan(`
    import { auth, signIn } from './auth'
    export async function login() { return signIn('google') }
    export async function session() { return auth() }
  `, {
    'auth.ts': `import NextAuth from 'next-auth'
      import { db } from './db'
      export const { auth, signIn } = NextAuth({
        providers: [],
        events: {
          createUser: async () => { await db.record.update({ where: { id: '1' }, data: {} }) },
          session: async () => { await db.record.findFirst() },
        },
        callbacks: { session({ session }) { return session } },
      })`,
  })
  const session = features.find(item => item.name === 'session')!
  expect(session.writes).toEqual([])
  expect(session.reads).toEqual(['Record'])
  const login = features.find(item => item.name === 'login')!
  expect(login.writes.map(item => item.op)).toEqual(['update'])
})
