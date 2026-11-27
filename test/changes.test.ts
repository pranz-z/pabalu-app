import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { databaseGraph } from '../web/graphs.js'
import { withPlans } from '../web/designGraph.js'
import { scanProject } from '../src/engine/index.js'
import type { Operation } from '../src/changes/operations.js'
import { projectStore } from '../src/store/project.js'
import { fixture } from './fixture.js'

const schema = 'prisma/schema.prisma'
const book = (text = '') => 'model Book {\n id Int @id\n' + text + '\n}\n'
const shelf = 'model Shelf {\n id Int @id\n books Book[]\n}\n'
const link = ' shelfId Int\n shelf Shelf @relation(fields: [shelfId], references: [id])'
const cases: { op: Operation; before: string; after: string; conflict: string }[] = [
  { op: { kind: 'add_table', table: 'Book' }, before: shelf, after: shelf + book(), conflict: shelf + 'view Book {\n id Int @unique\n}' },
  { op: { kind: 'remove_table', table: 'Book' }, before: book(), after: '', conflict: book(' title String') },
  { op: { kind: 'rename_table', table: 'Book', to: 'Volume' }, before: book(), after: book().replace('Book', 'Volume'), conflict: book(' title String') },
  { op: { kind: 'add_field', table: 'Book', field: 'title', type: 'String', optional: true, list: false, default: '"New book"' },
    before: book(), after: book(' title String? @default("New book")'), conflict: book(' title String @default("New book")') },
  { op: { kind: 'remove_field', table: 'Book', field: 'title' }, before: book(' title String'), after: book(), conflict: book(' title String?') },
  { op: { kind: 'rename_field', table: 'Book', field: 'title', to: 'caption' }, before: book(' title String'), after: book(' caption String'), conflict: book(' title String?') },
  { op: { kind: 'add_relation', table: 'Book', field: 'shelf', to: 'Shelf' }, before: shelf + book(), after: shelf + book(link), conflict: shelf + book(' shelf String') },
  { op: { kind: 'remove_relation', table: 'Book', field: 'shelf' }, before: shelf + book(link), after: shelf + book(), conflict: shelf + book(link.replace('Shelf @', 'Shelf? @')) },
  { op: { kind: 'rename_relation', table: 'Book', field: 'shelf', to: 'container' }, before: shelf + book(link),
    after: shelf + book(link.replace(' shelf Shelf', ' container Shelf')), conflict: shelf + book(link.replace('Shelf @', 'Shelf? @')) },
]

test('editing a draft field keeps its identity and rejects stale or ready edits', async () => {
  const root = fixture({ [schema]: book() })
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const field = { kind: 'add_field' as const, table: 'Book', field: 'caption', type: 'String', optional: true, list: false }
  const draft = await store.createChange(field, facts, 'human')
  const next = { ...field, type: 'Int', optional: false }
  const revised = await store.editField(draft.id, draft.version, next, facts)
  expect(revised).toMatchObject({ id: draft.id, state: 'draft', operation: next, createdAt: draft.createdAt })
  await expect(store.editField(draft.id, draft.version, field, facts)).rejects.toThrow('edited')
  await store.transition(draft.id, 'ready', facts, revised.version)
  await expect(store.editField(draft.id, revised.version, field, facts)).rejects.toThrow('draft')
  expect(await store.changes(facts)).toHaveLength(1)
})

for (const { op, before, after, conflict } of cases) {
  test(op.kind + ' stays pending, detects divergent edits, and verifies the intended result on a fresh scan', async () => {
    const root = fixture({ [schema]: before })
    const store = await projectStore(root, fixture({}))
    const initial = await scanProject(root)
    const { id } = await store.createChange(op, initial, 'human')
    await store.transition(id, 'ready', initial)
    expect((await store.changes(initial))[0].state).toBe('ready')
    expect((await store.changes(initial, true))[0].state).toBe('pending')
    await writeFile(join(root, schema), conflict)
    expect((await store.changes(await scanProject(root)))[0].state).toBe('conflict')
    await writeFile(join(root, schema), after)
    expect((await store.changes(await scanProject(root)))[0].state)
      .toBe(op.kind.startsWith('rename') ? 'needs_human_check' : 'matches_code')
  })
}

test('add-field matches all four properties including list and default', async () => {
  const root = fixture({ [schema]: book() })
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const change = await store.createChange({ kind: 'add_field', table: 'Book', field: 'tags', type: 'String',
    optional: false, list: true, default: '["a", "b"]' }, facts, 'agent')
  await store.transition(change.id, 'ready', facts)
  for (const field of ['tags String @default("a")', 'tags String[]', 'tags String[] @default(["a","c"])', 'tags Int[] @default([1,2])']) {
    await writeFile(join(root, schema), book(field))
    expect((await store.changes(await scanProject(root)))[0].state).toBe('conflict')
  }
  await writeFile(join(root, schema), book('tags String[] @default(["a","b"])'))
  expect((await store.changes(await scanProject(root)))[0].state).toBe('matches_code')
})

test('flow operations and notes require human review while layout creates no change', async () => {
  const root = fixture({ 'app/api/books/route.ts': 'export function GET() { if (Math.random()) throw new Error("Missing"); return Response.json([]) }' })
  const user = fixture({})
  const store = await projectStore(root, user)
  const facts = await scanProject(root)
  const feature = facts.features[0]
  const from = feature.nodes.find(node => node.kind === 'entry')!.id
  const edge = feature.edges.find(edge => edge.from === from)!
  const target = feature.nodes.find(node => node.id !== from && node.id !== edge.to)!.id
  const operations: Operation[] = [
    { kind: 'add_step', feature: feature.id, after: from, text: 'Look for an available book' },
    { kind: 'remove_step', feature: feature.id, step: edge.to },
    { kind: 'reconnect_step', feature: feature.id, from, previous: edge.to, to: target },
    { kind: 'note', target: { kind: 'step', feature: feature.id, id: target }, text: 'Review boundary conditions' },
  ]
  await store.move({ graph: feature.id, node: from, position: { x: 34, y: 90 } })
  expect(await store.changes(facts)).toEqual([])
  expect((await (await projectStore(root, user)).layout())[feature.id][from]).toEqual({ x: 34, y: 90 })
  for (const op of operations) {
    const { id } = await store.createChange(op, facts, 'human')
    await store.transition(id, 'ready', facts)
    expect((await store.changes(facts, true)).find(change => change.id === id)?.state).toBe('needs_human_check')
    await store.transition(id, 'done', facts)
    expect((await store.changes(facts)).find(change => change.id === id)?.state).toBe('done')
  }
})

test('the canvas depicts planned changes and their notes with dashed lines and saved coordinates', async () => {
  const root = fixture({ [schema]: book() })
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const field = await store.createChange({ kind: 'add_field', table: 'Book', field: 'title', type: 'String', optional: false, list: false }, facts, 'human')
  const note = await store.createChange({ kind: 'note', target: { kind: 'plan', id: field.id }, text: 'Use the public title' }, facts, 'human')
  const base = databaseGraph(facts, true)
  const moved = { x: 44, y: 90 }
  const result = withPlans(base, 'database', undefined, [note, field], { Book: moved })
  expect(result.nodes.find(node => node.id === 'Book')?.position).toEqual(moved)
  expect(result.nodes.filter(node => node.data.planned)).toHaveLength(2)
  expect(result.edges.map(edge => [edge.source, edge.target, edge.style?.strokeDasharray])).toEqual([
    ['Book', 'plan:' + field.id, '7 5'], ['plan:' + field.id, 'plan:' + note.id, '7 5'],
  ])
  expect(base.nodes).toHaveLength(1)
  expect(base.edges).toEqual([])
})

const classesProject = (page = '') => ({
  [schema]: 'model Class {\n id String @id\n name String\n}\nmodel Booking {\n id String @id\n}\n',
  'lib/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n",
  'app/page.tsx': 'export default function Home() { return <p>Home</p> }\n',
  ...(page && { 'app/classes/page.tsx': page }),
})
const classesPage = (extra = '') => "import { db } from '../../lib/db'\n" +
  "async function add(form: FormData) { 'use server'; await db.class.create({ data: { id: 'x', name: String(form.get('name')) } })" + extra + ' }\n' +
  'export default function Page() { return <form action={add}><button>Add</button></form> }\n'

test('planning a new page and connecting it to a table matches once the page is built', async () => {
  const root = fixture(classesProject())
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const page = await store.createChange({ kind: 'add_page', route: '/classes' }, facts, 'agent')
  await store.transition(page.id, 'ready', facts)
  const connection = await store.createChange({ kind: 'connect_page', route: '/classes', table: 'Class', use: 'saves' }, facts, 'agent')
  await store.transition(connection.id, 'ready', facts)
  const states = async () => Object.fromEntries((await store.changes(await scanProject(root))).map(change => [change.operation.kind, change.state]))
  expect(await states()).toEqual({ add_page: 'ready', connect_page: 'ready' })
  await mkdir(join(root, 'app/classes'), { recursive: true })
  await writeFile(join(root, 'app/classes/page.tsx'), classesPage())
  expect(await states()).toEqual({ add_page: 'matches_code', connect_page: 'matches_code' })
})

test('a built page that does more than planned needs a person and says what', async () => {
  const root = fixture(classesProject(classesPage(", await db.booking.deleteMany({})")))
  const store = await projectStore(root, fixture({}))
  const before = await scanProject(root)
  await expect(store.createChange({ kind: 'connect_page', route: '/classes', table: 'Class', use: 'saves' }, before, 'agent')).resolves.toBeTruthy()
  const [change] = await store.changes(before)
  await store.transition(change.id, 'ready', before)
  const [checked] = await store.changes(await scanProject(root), true)
  expect(checked.state).toBe('needs_human_check')
  expect(checked.detail).toContain('Booking')
})

test('connect_page may target a planned page and a planned table, and is rejected otherwise', async () => {
  const root = fixture(classesProject())
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const connect = { kind: 'connect_page' as const, route: '/events', table: 'Event', use: 'shows' as const }
  await expect(store.createChange(connect, facts, 'agent')).rejects.toThrow('does not apply')
  const table = await store.createChange({ kind: 'add_table', table: 'Event' }, facts, 'agent')
  await store.transition(table.id, 'ready', facts)
  const page = await store.createChange({ kind: 'add_page', route: '/events' }, facts, 'agent')
  await store.transition(page.id, 'ready', facts)
  await expect(store.createChange(connect, facts, 'agent')).resolves.toBeTruthy()
})

test('add_page is rejected for a route that already exists', async () => {
  const root = fixture(classesProject(classesPage()))
  const store = await projectStore(root, fixture({}))
  await expect(store.createChange({ kind: 'add_page', route: '/classes' }, await scanProject(root), 'agent')).rejects.toThrow('does not apply')
})

const plainPage = 'export default function Page() { return <p>Classes</p> }\n'
const form = (action: string) => 'export default function Page() { return <form action={' + action + '}><button>Go</button></form> }\n'
const stripePage = "import Stripe from 'stripe'\nasync function pay() { 'use server'; const s = new Stripe('k'); await s.charges.create({}) }\n" + form('pay')
const stripeAndBooking = "import Stripe from 'stripe'\nimport { db } from '../../lib/db'\nasync function pay() { 'use server'; const s = new Stripe('k'); await s.charges.create({}); await db.booking.deleteMany({}) }\n" + form('pay')
const fetchPage = "async function sync() { 'use server'; await fetch('https://example.com/x') }\n" + form('sync')
const scopedPage = "import Pay from '@acme/pay'\nasync function go() { 'use server'; await new Pay('k').go() }\n" + form('go')
const stripeJsPage = "import { loadStripe } from 'stripe-js'\nasync function go() { 'use server'; await loadStripe('k') }\n" + form('go')

async function plannedCall(service: string, built: string, check = false) {
  const root = fixture(classesProject(plainPage))
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const change = await store.createChange({ kind: 'add_outside_call', route: '/classes', service }, facts, 'agent')
  await store.transition(change.id, 'ready', facts)
  await writeFile(join(root, 'app/classes/page.tsx'), built)
  return (await store.changes(await scanProject(root), check))[0]
}

test('a planned outside call to a package matches once the package is used', async () => {
  const root = fixture(classesProject(plainPage))
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const change = await store.createChange({ kind: 'add_outside_call', route: '/classes', service: 'stripe' }, facts, 'agent')
  await store.transition(change.id, 'ready', facts)
  expect((await store.changes(await scanProject(root)))[0].state).toBe('ready')
  await writeFile(join(root, 'app/classes/page.tsx'), stripePage)
  expect((await store.changes(await scanProject(root)))[0].state).toBe('matches_code')
})

test('a package with extra effects needs a person', async () => {
  const change = await plannedCall('stripe', stripeAndBooking)
  expect(change.state).toBe('needs_human_check')
  expect(change.detail).toContain('Booking')
  expect(change.detail).toContain('not what it sends')
})

test('a fetch goes to a person, and nothing found stays pending', async () => {
  const fetched = await plannedCall('acme-api', fetchPage, true)
  expect(fetched.state).toBe('needs_human_check')
  expect(fetched.detail).toContain("can't tell where")
  expect((await plannedCall('acme-api', plainPage, true)).state).toBe('pending')
})

test('a scoped package matches by its last segment, and a longer name does not', async () => {
  expect((await plannedCall('pay', scopedPage)).state).toBe('matches_code')
  expect((await plannedCall('stripe', stripeJsPage, true)).state).toBe('pending')
})

test('add_outside_call needs an existing or planned page', async () => {
  const root = fixture(classesProject(plainPage))
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const call = { kind: 'add_outside_call' as const, route: '/missing', service: 'stripe' }
  await expect(store.createChange(call, facts, 'agent')).rejects.toThrow('does not apply')
  const page = await store.createChange({ kind: 'add_page', route: '/missing' }, facts, 'agent')
  await store.transition(page.id, 'ready', facts)
  await expect(store.createChange(call, facts, 'agent')).resolves.toBeTruthy()
})

const usesEmails = "import { send } from '../../lib/emails'\nasync function go() { 'use server'; await send() }\n" + form('go')
const emailsFile = "import { db } from './db'\nexport async function send() { return db.booking.count() }\n"

test('a planned shared file matches once the page code goes through it', async () => {
  const root = fixture(classesProject(plainPage))
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const change = await store.createChange({ kind: 'add_shared_file', route: '/classes', file: 'lib/emails.ts' }, facts, 'agent')
  await store.transition(change.id, 'ready', facts)
  expect((await store.changes(await scanProject(root)))[0].state).toBe('ready')
  await writeFile(join(root, 'lib/emails.ts'), emailsFile)
  await writeFile(join(root, 'app/classes/page.tsx'), usesEmails)
  expect((await store.changes(await scanProject(root)))[0].state).toBe('matches_code')
})

test('the page entry file does not count, and an unused file stays pending', async () => {
  const entry = fixture(classesProject(plainPage))
  const store = await projectStore(entry, fixture({}))
  const facts = await scanProject(entry)
  const own = await store.createChange({ kind: 'add_shared_file', route: '/classes', file: 'app/classes/page.tsx' }, facts, 'agent')
  await store.transition(own.id, 'ready', facts)
  await writeFile(join(entry, 'app/classes/page.tsx'), usesEmails)
  await writeFile(join(entry, 'lib/emails.ts'), emailsFile)
  expect((await store.changes(await scanProject(entry), true))[0].state).toBe('pending')
  const other = fixture({ ...classesProject(plainPage), 'lib/other.ts': emailsFile })
  const second = await projectStore(other, fixture({}))
  const base = await scanProject(other)
  const unused = await second.createChange({ kind: 'add_shared_file', route: '/classes', file: 'lib/other.ts' }, base, 'agent')
  await second.transition(unused.id, 'ready', base)
  expect((await second.changes(await scanProject(other), true))[0].state).toBe('pending')
})

test('add_shared_file rejects bad paths and unknown pages, and accepts a planned page', async () => {
  const root = fixture(classesProject(plainPage))
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  for (const file of ['/etc/x.ts', '..\\x.ts', 'lib/../x.ts', 'lib/x.txt', 'C:/x.ts']) {
    await expect(store.createChange({ kind: 'add_shared_file', route: '/classes', file }, facts, 'agent'), file).rejects.toThrow()
  }
  const call = { kind: 'add_shared_file' as const, route: '/missing', file: 'lib/emails.ts' }
  await expect(store.createChange(call, facts, 'agent')).rejects.toThrow('does not apply')
  const page = await store.createChange({ kind: 'add_page', route: '/missing' }, facts, 'agent')
  await store.transition(page.id, 'ready', facts)
  await expect(store.createChange(call, facts, 'agent')).resolves.toBeTruthy()
})

const serviceProject = (extra: Record<string, string> = {}) => ({
  'package.json': JSON.stringify({ dependencies: { next: '15' } }), 'wrangler.jsonc': '{}', '.env.example': 'RESEND_API_KEY=\n',
  'app/page.tsx': 'export default function Page() { return <p>Hi</p> }\n', ...extra,
})
async function plannedService(name: string, files: Record<string, string> = {}, check = false) {
  const root = fixture(serviceProject())
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const change = await store.createChange({ kind: 'add_service', name }, facts, 'agent')
  await store.transition(change.id, 'ready', facts)
  for (const [file, text] of Object.entries(files)) await writeFile(join(root, file), text)
  return (await store.changes(await scanProject(root), check))[0]
}

test('a planned service matches once a dependency names it', async () => {
  expect((await plannedService('stripe')).state).toBe('ready')
  expect((await plannedService('stripe', { 'package.json': JSON.stringify({ dependencies: { next: '15', stripe: '1' } }) })).state).toBe('matches_code')
})

test('a service matches by its config, and by a database label', async () => {
  expect((await plannedService('Cloudflare')).state).toBe('matches_code')
})

test('a variable alone goes to a person, and nothing found stays pending', async () => {
  const mentioned = await plannedService('resend', {}, true)
  expect(mentioned.state).toBe('needs_human_check')
  expect(mentioned.detail).toContain('Only a variable name mentions it')
  expect((await plannedService('twilio', {}, true)).state).toBe('pending')
})

test('a scoped package matches by its last segment and a shorter name does not', async () => {
  const files = { 'package.json': JSON.stringify({ dependencies: { next: '15', '@aws-sdk/client-s3': '3' } }) }
  expect((await plannedService('client-s3', files)).state).toBe('matches_code')
  expect((await plannedService('s3', files, true)).state).toBe('pending')
  expect((await plannedService('aws', files)).state).toBe('matches_code')
})

test('add_service rejects bad names', async () => {
  const root = fixture(serviceProject())
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  for (const name of ['', 'a'.repeat(61), 'a;b']) await expect(store.createChange({ kind: 'add_service', name }, facts, 'agent'), name).rejects.toThrow()
})

const workflowWith = (run: string) => 'on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ' + run + '\n'
const pipelineProject = (run = 'npm test') => ({
  'package.json': JSON.stringify({ dependencies: { next: '15' }, scripts: { lint: 'eslint .', test: 'vitest' } }),
  'app/page.tsx': 'export default function Page() { return <p>Hi</p> }\n',
  '.github/workflows/ci.yml': workflowWith(run),
})
async function plannedPipeline(operation: Operation, files: Record<string, string> = {}, check = false) {
  const root = fixture(pipelineProject())
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  const change = await store.createChange(operation, facts, 'agent')
  await store.transition(change.id, 'ready', facts)
  for (const [file, text] of Object.entries(files)) await writeFile(join(root, file), text)
  return (await store.changes(await scanProject(root), check))[0]
}

test('a planned script matches once package.json has it', async () => {
  const operation = { kind: 'add_script', name: 'db:seed' } as const
  expect((await plannedPipeline(operation)).state).toBe('ready')
  const scripts = JSON.stringify({ dependencies: { next: '15' }, scripts: { lint: 'eslint .', test: 'vitest', 'db:seed': 'node seed.mjs' } })
  expect((await plannedPipeline(operation, { 'package.json': scripts })).state).toBe('matches_code')
})

test('a planned CI step matches once a workflow runs the script', async () => {
  const operation = { kind: 'add_ci_step', script: 'lint' } as const
  expect((await plannedPipeline(operation)).state).toBe('ready')
  expect((await plannedPipeline(operation, { '.github/workflows/ci.yml': workflowWith('npm run lint') })).state).toBe('matches_code')
})

test('a command that only looks similar does not match', async () => {
  const operation = { kind: 'add_ci_step', script: 'lint' } as const
  expect((await plannedPipeline(operation, { '.github/workflows/ci.yml': workflowWith('echo npm run lint') })).state).toBe('ready')
})

test('a CI step plan does not need the script and a script plan does not need CI', async () => {
  const root = fixture(pipelineProject())
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  await expect(store.createChange({ kind: 'add_ci_step', script: 'nothing-yet' }, facts, 'agent')).resolves.toBeTruthy()
  await expect(store.createChange({ kind: 'add_script', name: 'brand-new' }, facts, 'agent')).resolves.toBeTruthy()
})

test('script and CI step plans reject bad names', async () => {
  const root = fixture(pipelineProject())
  const store = await projectStore(root, fixture({}))
  const facts = await scanProject(root)
  for (const name of ['', 'a'.repeat(61), 'a b', 'a;b']) {
    await expect(store.createChange({ kind: 'add_script', name }, facts, 'agent'), 'script ' + name).rejects.toThrow()
    await expect(store.createChange({ kind: 'add_ci_step', script: name }, facts, 'agent'), 'step ' + name).rejects.toThrow()
  }
})

async function handProject(files: Record<string, string> = { [schema]: shelf }) {
  const root = fixture(files)
  const store = await projectStore(root, fixture({}))
  return { root, store, facts: await scanProject(root) }
}
const latest = async (store: Awaited<ReturnType<typeof projectStore>>, root: string, id: string, check = false) =>
  (await store.changes(await scanProject(root), check)).find(change => change.id === id)!

test('done by hand works from ready, pending and needs-human-check, not from a draft', async () => {
  const { root, store, facts } = await handProject()
  const ready = await store.createChange({ kind: 'add_table', table: 'Book' }, facts, 'human')
  await store.transition(ready.id, 'ready', facts)
  await store.transition(ready.id, 'done', facts)
  expect(await latest(store, root, ready.id)).toMatchObject({ state: 'done', markedByHand: true })
  const pending = await store.createChange({ kind: 'add_table', table: 'Chair' }, facts, 'human')
  await store.transition(pending.id, 'ready', facts)
  expect((await latest(store, root, pending.id, true)).state).toBe('pending')
  await store.transition(pending.id, 'done', facts)
  expect((await latest(store, root, pending.id)).state).toBe('done')
  const note = await store.createChange({ kind: 'note', target: { kind: 'model', id: 'Shelf' }, text: 'Check the shelf' }, facts, 'human')
  await store.transition(note.id, 'ready', facts)
  expect((await latest(store, root, note.id, true)).state).toBe('needs_human_check')
  await store.transition(note.id, 'done', facts)
  expect((await latest(store, root, note.id)).state).toBe('done')
  const draft = await store.createChange({ kind: 'add_table', table: 'Lamp' }, facts, 'human')
  await expect(store.transition(draft.id, 'done', facts)).rejects.toThrow('Ready')
})

test('a change marked done whose code is missing says so, and undecidable kinds do not', async () => {
  const { root, store, facts } = await handProject()
  const table = await store.createChange({ kind: 'add_table', table: 'Desk' }, facts, 'human')
  await store.transition(table.id, 'ready', facts)
  await store.transition(table.id, 'done', facts)
  expect((await latest(store, root, table.id)).detail).toBe('Marked done by you. The code does not show it yet.')
  const note = await store.createChange({ kind: 'note', target: { kind: 'model', id: 'Shelf' }, text: 'Look' }, facts, 'human')
  await store.transition(note.id, 'ready', facts)
  await store.transition(note.id, 'done', facts)
  expect((await latest(store, root, note.id)).detail).toBeUndefined()
  await writeFile(join(root, schema), shelf + 'model Desk {\n id Int @id\n}\n')
  expect((await latest(store, root, table.id)).detail).toBeUndefined()
})

test('undone and unready take a change back, unless it is approved', async () => {
  const { root, store, facts } = await handProject()
  const change = await store.createChange({ kind: 'add_table', table: 'Desk' }, facts, 'human')
  await store.transition(change.id, 'ready', facts)
  await store.transition(change.id, 'unready', facts)
  expect((await latest(store, root, change.id)).state).toBe('draft')
  await store.transition(change.id, 'ready', facts)
  await store.transition(change.id, 'done', facts)
  await store.transition(change.id, 'undone', facts)
  expect((await latest(store, root, change.id)).state).toBe('ready')
  await store.transition(change.id, 'approve', facts)
  await expect(store.transition(change.id, 'unready', facts)).rejects.toThrow('cannot go back')
  await expect(store.transition(change.id, 'undone', facts)).rejects.toThrow()
})

test('a connection to draft boxes is allowed, and ready readies the boxes first', async () => {
  const { root, store, facts } = await handProject(classesProject())
  const page = await store.createChange({ kind: 'add_page', route: '/events' }, facts, 'human')
  const table = await store.createChange({ kind: 'add_table', table: 'Event' }, facts, 'human')
  const connection = await store.createChange({ kind: 'connect_page', route: '/events', table: 'Event', use: 'saves' }, facts, 'human')
  const outside = await store.createChange({ kind: 'add_outside_call', route: '/events', service: 'stripe' }, facts, 'human')
  await store.transition(connection.id, 'ready', facts)
  const states = Object.fromEntries((await store.changes(facts)).map(change => [change.id, change.state]))
  expect([states[page.id], states[table.id], states[connection.id]]).toEqual(['ready', 'ready', 'ready'])
  expect(states[outside.id]).toBe('draft')
  const agentPage = await store.createChange({ kind: 'add_page', route: '/agent' }, facts, 'agent')
  expect(agentPage.state).toBe('proposed')
  await expect(store.createChange({ kind: 'connect_page', route: '/agent', table: 'Class', use: 'shows' }, facts, 'human')).rejects.toThrow('does not apply')
  void root
})

test('a dependency that cannot be readied blocks the whole ready, and nothing is half done', async () => {
  const { root, store, facts } = await handProject(classesProject())
  const page = await store.createChange({ kind: 'add_page', route: '/events' }, facts, 'human')
  const connection = await store.createChange({ kind: 'connect_page', route: '/events', table: 'Class', use: 'shows' }, facts, 'human')
  await mkdir(join(root, 'app/events'), { recursive: true })
  await writeFile(join(root, 'app/events/page.tsx'), 'export default function Page() { return <p>Events</p> }\n')
  const later = await scanProject(root)
  await expect(store.transition(connection.id, 'ready', later)).rejects.toThrow()
  const states = Object.fromEntries((await store.changes(later)).map(change => [change.id, change.state]))
  expect(states[page.id]).not.toBe('ready')
  expect(states[connection.id]).not.toBe('ready')
})
