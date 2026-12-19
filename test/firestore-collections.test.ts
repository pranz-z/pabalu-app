import { expect, test } from 'vitest'
import { compiler } from '../src/engine/project/compiler.js'
import { readFirestore } from '../src/engine/firestore/collections.js'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const web = "import { getFirestore, collection, doc, query, where, orderBy, addDoc, setDoc, updateDoc, collectionGroup, getDocs } from 'firebase/firestore'\nexport const db = getFirestore()\n"
const admin = "import { getFirestore } from 'firebase-admin/firestore'\nexport const adb = getFirestore()\n"

function read(source: Record<string, string>, taken = new Set<string>()) {
  const files = new Map(Object.entries(source))
  const diagnostics: { file: string; line: number; message: string }[] = []
  const result = readFirestore(compiler(files, []), files, diagnostics, taken)
  return { ...result, diagnostics, names: result.models.map(model => model.name), fields: (name: string) => result.models.find(model => model.name === name)?.fields.map(field => [field.name, field.seen]) }
}

test('both SDK styles name a collection', () => {
  expect(read({ 'lib/db.ts': web + "export const a = collection(db, 'orders')" }).names).toEqual(['orders'])
  expect(read({ 'lib/db.ts': admin + "export const a = adb.collection('orders')" }).names).toEqual(['orders'])
})

test('subcollections, one-literal paths and runtime paths', () => {
  const { names, relations } = read({ 'lib/db.ts': web + [
    "export const a = (uid: string, id: string) => doc(db, 'users', uid, 'orders', id)",
    "export const b = (x: string) => doc(db, 'users/' + x)",
    "export const c = doc(db, 'settings/global/flags/1')",
    "export const d = (name: string) => collection(db, name)",
  ].join('\n') })
  expect(names).toEqual(['users', 'users/{id}/orders', 'settings', 'settings/{id}/flags'])
  expect(relations.map(item => [item.from, item.field, item.to])).toEqual([
    ['users', '(subcollection)', 'users/{id}/orders'], ['settings', '(subcollection)', 'settings/{id}/flags'],
  ])
})

test('names come through constants, imported constants and constant objects', () => {
  const { names } = read({
    'lib/names.ts': "export const COLLECTIONS = { orders: 'orders', products: 'products' } as const\nexport const USERS = 'users'",
    'lib/db.ts': web + "import { COLLECTIONS, USERS } from './names'\nexport const a = collection(db, COLLECTIONS.orders)\nexport const b = collection(db, USERS)",
  })
  expect(names).toEqual(['orders', 'users'])
})

test('a reference exported in one file carries the collection and its written fields to another', () => {
  const result = read({
    'lib/firebase.ts': web + "export const ordersRef = collection(db, 'orders')",
    'app/actions.ts': "'use server'\nimport { addDoc, query, where, orderBy, getDocs } from 'firebase/firestore'\nimport { ordersRef } from '../lib/firebase'\n" +
      "export async function place() { await addDoc(ordersRef, { total: 1, status: 'new', id: 'x', ...{ hidden: 1 } }) }\n" +
      "export async function list() { return getDocs(query(ordersRef, where('customer', '==', 'a'), orderBy('address.city'))) }",
  })
  expect(result.names).toEqual(['orders'])
  expect(result.fields('orders')).toEqual([['total', 'code'], ['status', 'code'], ['customer', 'code'], ['address.city', 'code']])
})

test('setDoc, updateDoc and Admin writes add fields; index fields attach by collection ID', () => {
  const result = read({
    'lib/db.ts': web + admin.replace(/^import.*\n/, "import { getFirestore as adminStore } from 'firebase-admin/firestore'\n").replace('getFirestore()', 'adminStore()') +
      "export async function f(id: string) {\n  await setDoc(doc(db, 'orders', id), { paid: true }, { merge: true })\n  await updateDoc(doc(db, 'users', id, 'orders', id), 'shipped', true)\n  await adb.collection('orders').doc(id).update({ note: 'x' })\n}",
    'firestore.indexes.json': JSON.stringify({ indexes: [{ collectionGroup: 'orders', fields: [{ fieldPath: 'rank' }] }, { collectionGroup: 'missing', fields: [{ fieldPath: 'gone' }] }] }),
  })
  expect(result.names).toEqual(['orders', 'users', 'users/{id}/orders'])
  expect(result.fields('orders')).toEqual([['rank', 'index'], ['paid', 'code'], ['note', 'code']])
  expect(result.fields('users/{id}/orders')).toEqual([['rank', 'index'], ['shipped', 'code']])
})

test('rules collections come first, and code adds the rest', () => {
  const rules = "service cloud.firestore { match /databases/{database}/documents { match /products/{p} { allow read; } } }"
  const result = read({ 'firestore.rules': rules, 'lib/db.ts': web + "export const a = collection(db, 'orders')\nexport const b = collection(db, 'products')" })
  expect(result.names).toEqual(['products', 'orders'])
  expect(result.models[0]).toMatchObject({ file: 'firestore.rules', line: 1, store: 'firestore', kind: 'model' })
})

test('look-alike names from other modules add nothing', () => {
  expect(read({ 'lib/db.ts': "import { collection } from './local'\nexport const db = {}\nexport const a = collection(db, 'orders')" }).names).toEqual([])
  expect(read({ 'lib/db.ts': "const db = { collection: (name: string) => name }\nexport const a = db.collection('orders')" }).names).toEqual([])
})

test('a clash with another reader\'s model is renamed and noted', () => {
  const result = read({ 'lib/db.ts': web + "export const a = collection(db, 'orders')" }, new Set(['orders']))
  expect(result.names).toEqual(['orders (Firestore)'])
  expect(result.paths.get('orders')).toBe('orders (Firestore)')
  expect(result.diagnostics).toHaveLength(1)
})

test('the order does not depend on the order files are listed in', () => {
  const source = { 'b.ts': web + "export const b = collection(db, 'beta')", 'a.ts': web + "export const a = collection(db, 'alpha')" }
  const reversed = Object.fromEntries(Object.entries(source).reverse())
  expect(read(source).names).toEqual(['alpha', 'beta'])
  expect(read(reversed).names).toEqual(['alpha', 'beta'])
})

test('a scan lists the collections in the project facts', async () => {
  const root = fixture({ 'package.json': '{}', 'lib/db.ts': web + "export const a = collection(db, 'orders')" })
  const facts = await scanProject(root, undefined, false, { workers: 1 })
  expect(facts.models.map(model => [model.name, model.store])).toEqual([['orders', 'firestore']])
})

test('an awaited reference still gives its written fields', () => {
  const result = read({ 'lib/db.ts': admin + "export async function f(id: string) {\n  const ref = await adb.collection('games').doc(id)\n  await ref.update({ state: 1 })\n}" })
  expect(result.fields('games')).toEqual([['state', 'code']])
})

test('a getter function that returns the handle is a handle before tracing', () => {
  const result = read({ 'lib/db.ts': [
    "import { getFirestore, Firestore } from 'firebase-admin/firestore'",
    'export function getDb() { return getFirestore() }',
    'export const getDb2 = () => getFirestore()',
    'let cached: Firestore | null = null',
    'export function getDb3() { if (!cached) cached = getFirestore(); return cached }',
    "export const a = getDb().collection('orders')",
    "export const b = getDb2().collection('users')",
    "export const c = getDb3().collection('games').doc('x').collection('moves')",
  ].join('\n') })
  expect(result.names).toEqual(['orders', 'users', 'games', 'games/{id}/moves'])
})

test('a getter that may return something else is not a handle', () => {
  const result = read({ 'lib/db.ts': [
    "import { getFirestore } from 'firebase-admin/firestore'",
    'export function getDb(fake: boolean) { if (fake) return { collection: (name: string) => name }; return getFirestore() }',
    "export const a = getDb(false).collection('orders')",
  ].join('\n') })
  expect(result.names).toEqual([])
})

test('new Firestore() from firebase-admin/firestore is a handle before tracing', () => {
  const result = read({ 'lib/db.ts': "import { Firestore } from 'firebase-admin/firestore'\nconst db = new Firestore()\nexport const a = db.collection('orders')" })
  expect(result.names).toEqual(['orders'])
})

test('a Firestore collection and a Laravel model with the same name stay apart', async () => {
  const facts = await scanProject(fixture({
    'composer.json': '{"require":{"laravel/framework":"^12.0"}}',
    'database/migrations/2024_01_01_000000_create_records_table.php': "<?php\nuse Illuminate\\Database\\Migrations\\Migration;\nuse Illuminate\\Database\\Schema\\Blueprint;\nuse Illuminate\\Support\\Facades\\Schema;\nreturn new class extends Migration {\n    public function up(): void {\n        Schema::create('records', function (Blueprint $table) {\n            $table->id();\n        });\n    }\n};",
    'package.json': '{}',
    'lib/db.ts': admin + "export const a = adb.collection('records')",
  }), undefined, false, { workers: 1 })
  const names = facts.models.map(model => model.name)
  expect(new Set(names).size).toBe(names.length)
  expect(facts.models.filter(model => model.store === 'firestore').map(model => model.name)).toEqual(['records'])
  expect(names).toContain('laravel.records')
})

test('Firestore models have schema hashes, and a feature that uses Firestore changes when the rules change', async () => {
  const rules = (extra: string) => `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /orders/{id} { allow read; }${extra}\n  }\n}\n`
  const app = (extra: string) => ({
    'package.json': '{}',
    'firestore.rules': rules(extra),
    'lib/db.ts': admin,
    'app/actions.ts': "'use server'\nimport { adb } from '../lib/db'\nexport async function list() { return adb.collection('orders').get() }\nexport async function other() { return 1 }",
  })
  const before = await scanProject(fixture(app('')), undefined, false, { workers: 1 })
  const after = await scanProject(fixture(app('\n    match /users/{id} { allow read; }')), undefined, false, { workers: 1 })
  expect(before.symbolHashes['firestore.rules#orders']).toEqual(expect.any(String))
  const hash = (facts: typeof before, name: string) => facts.symbolHashes[facts.features.find(feature => feature.name === name)!.id]
  expect(hash(after, 'list')).not.toBe(hash(before, 'list'))
  expect(hash(after, 'other')).toBe(hash(before, 'other'))
})
