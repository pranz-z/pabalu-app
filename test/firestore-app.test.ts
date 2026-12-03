import { expect, test } from 'vitest'
import { diagramSummary, explainStep, firestoreNote, stepHeadline } from '../src/explain/index.js'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const clientNote = "Firestore calls run in client code. Pabalu follows server code, so their reads and writes aren't shown."

const app = {
  'package.json': JSON.stringify({ dependencies: { next: '15', firebase: '11' } }),
  'lib/firebase.ts': "import { getFirestore, collection } from 'firebase/firestore'\nexport const db = getFirestore()\nexport const ordersRef = collection(db, 'orders')\n",
  'components/client-db.ts': "import { getDocs } from 'firebase/firestore'\nimport { ordersRef } from '../lib/firebase'\nexport const loadAll = () => getDocs(ordersRef)\n",
  'components/Orders.tsx': "'use client'\nimport { getDocs } from 'firebase/firestore'\nimport { ordersRef } from '../lib/firebase'\nimport { loadAll } from './client-db'\nexport function Orders() {\n  getDocs(ordersRef)\n  loadAll()\n  return null\n}\n",
  'app/actions.ts': "'use server'\nimport { addDoc, getDocs } from 'firebase/firestore'\nimport { ordersRef } from '../lib/firebase'\nexport async function place() { await addDoc(ordersRef, { total: 1 }) }\nexport async function list() { return getDocs(ordersRef) }\n",
}

test('Firestore calls in client code give one note with their places; server calls do not count', async () => {
  const facts = await scanProject(fixture(app), undefined, false, { workers: 1 })
  const notes = facts.diagnostics.filter(item => item.message.includes(clientNote))
  expect(notes).toHaveLength(1)
  expect(notes[0].message).toBe(`2 ${clientNote} components/client-db.ts:3, components/Orders.tsx:6`)
  expect(notes[0]).toMatchObject({ file: 'components/client-db.ts', line: 3 })
})

test('Firestore steps say document, and Prisma steps still say row', async () => {
  const facts = await scanProject(fixture(app), undefined, false, { workers: 1 })
  const place = facts.features.find(item => item.name === 'place')!
  const list = facts.features.find(item => item.name === 'list')!
  const write = place.nodes.find(node => node.kind === 'write')!
  const read = list.nodes.find(node => node.kind === 'read')!
  expect(write.store).toBe('firestore')
  expect(explainStep(place, write).what).toContain('orders document')
  expect(explainStep(place, write).what).not.toMatch(/\brows?\b/)
  expect(stepHeadline(list, read)).toContain('orders documents')
  expect(explainStep(list, read).what).toContain('orders documents')

  const prisma = await scanProject(fixture({
    'prisma/schema.prisma': 'model Order {\n id String @id\n total Int\n}',
    'app/actions.ts': "'use server'\nimport { PrismaClient } from '@prisma/client'\nconst db = new PrismaClient()\nexport async function place() { await db.order.create({ data: { id: 'a', total: 1 } }) }\nexport async function list() { return db.order.findMany() }\n",
  }), undefined, false, { workers: 1 })
  const prismaPlace = prisma.features.find(item => item.name === 'place')!
  const prismaList = prisma.features.find(item => item.name === 'list')!
  expect(explainStep(prismaPlace, prismaPlace.nodes.find(node => node.kind === 'write')!).what).toContain('Order row')
  expect(stepHeadline(prismaList, prismaList.nodes.find(node => node.kind === 'read')!)).toContain('Order rows')
})

test('the infrastructure view shows Cloud Firestore only when Firestore is used', async () => {
  const facts = await scanProject(fixture(app), undefined, false, { workers: 1 })
  expect(facts.infrastructure?.database).toContainEqual({ id: 'firestore', label: 'Cloud Firestore', evidence: [{ file: 'app/actions.ts', line: 2 }] })
  const auth = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { next: '15', firebase: '11' } }),
    'app/actions.ts': "'use server'\nimport { getAuth } from 'firebase/auth'\nexport async function who() { return getAuth() }\n",
  }), undefined, false, { workers: 1 })
  expect(auth.infrastructure?.database.map(item => item.id) ?? []).not.toContain('firestore')
})

test('the Database summary says Firestore has no schema, only for Firestore apps', async () => {
  const facts = await scanProject(fixture(app), undefined, false, { workers: 1 })
  expect(firestoreNote).toBe('Firestore has no schema. Pabalu lists the fields it saw in your code and index file.')
  expect(diagramSummary(facts, 'database')).toContain(firestoreNote)
  expect(diagramSummary(facts, 'map')).not.toContain(firestoreNote)
  const prisma = await scanProject(fixture({ 'prisma/schema.prisma': 'model Order {\n id String @id\n}' }), undefined, false, { workers: 1 })
  expect(diagramSummary(prisma, 'database')).not.toContain(firestoreNote)
})

/*
 * A small Firestore app with its answer key, written from the spec before the scan was run.
 * Rules name users, users/{id}/orders, products and settings; the code adds the top-level orders.
 */
const shop = {
  'package.json': JSON.stringify({ dependencies: { next: '15', firebase: '11', 'firebase-admin': '13' } }),
  'firestore.rules': [
    "rules_version = '2';",
    'service cloud.firestore {',
    '  match /databases/{database}/documents {',
    '    match /users/{uid} {',
    '      allow read: if request.auth.uid == uid;',
    '      match /orders/{orderId} {',
    '        allow read: if request.auth.uid == uid;',
    '      }',
    '    }',
    '    match /products/{productId} { allow read; }',
    '    match /settings/{name} { allow read; }',
    '  }',
    '}',
  ].join('\n'),
  'firestore.indexes.json': JSON.stringify({
    indexes: [{ collectionGroup: 'orders', queryScope: 'COLLECTION_GROUP', fields: [{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] }],
    fieldOverrides: [{ collectionGroup: 'products', fieldPath: 'tags', indexes: [] }],
  }, null, 2),
  'lib/firebase.ts': [
    "import { initializeApp, getApps } from 'firebase/app'",
    "import { getFirestore, collection } from 'firebase/firestore'",
    "const app = getApps()[0] ?? initializeApp({ projectId: 'demo' })",
    'export const db = getFirestore(app)',
    "export const ordersRef = collection(db, 'orders')",
  ].join('\n'),
  'lib/admin.ts': "import { getFirestore } from 'firebase-admin/firestore'\nexport const adb = getFirestore()\n",
  'app/actions.ts': [
    "'use server'",
    "import { addDoc, collection, collectionGroup, doc, getDocs, orderBy, query, runTransaction, where } from 'firebase/firestore'",
    "import { db, ordersRef } from '../lib/firebase'",
    'export async function placeOrder(uid: string, total: number) {',
    "  await addDoc(ordersRef, { uid, total, status: 'new' })",
    '}',
    'export async function listProducts() {',
    "  return getDocs(query(collection(db, 'products'), where('active', '==', true)))",
    '}',
    'export async function checkout(uid: string, orderId: string) {',
    '  await runTransaction(db, async tx => {',
    "    const ref = doc(db, 'users', uid, 'orders', orderId)",
    '    await tx.get(ref)',
    "    tx.update(ref, { status: 'paid' })",
    "    tx.update(doc(db, 'users', uid), { lastOrder: orderId })",
    '  })',
    '}',
    'export async function recentOrders() {',
    "  return getDocs(query(collectionGroup(db, 'orders'), orderBy('createdAt')))",
    '}',
    'export async function byName(name: string) {',
    '  return getDocs(collection(db, name))',
    '}',
  ].join('\n'),
  'app/archive.ts': [
    "'use server'",
    "import { adb } from '../lib/admin'",
    'export async function archiveUser(uid: string) {',
    '  const batch = adb.batch()',
    "  batch.update(adb.collection('users').doc(uid), { archived: true })",
    "  batch.delete(adb.collection('products').doc('old'))",
    '  await batch.commit()',
    '}',
  ].join('\n'),
  'app/api/settings/route.ts': [
    "import { adb } from '../../../lib/admin'",
    'export async function GET() {',
    "  const snap = await adb.collection('settings').doc('global').get()",
    '  return Response.json(snap.data())',
    '}',
    'export async function POST(request: Request) {',
    '  const body = await request.json()',
    "  await adb.collection('settings').doc('global').set({ theme: body.theme }, { merge: true })",
    '  return Response.json({ ok: true })',
    '}',
  ].join('\n'),
  'components/LiveOrders.tsx': [
    "'use client'",
    "import { onSnapshot } from 'firebase/firestore'",
    "import { ordersRef } from '../lib/firebase'",
    'export function LiveOrders() {',
    '  onSnapshot(ordersRef, () => {})',
    '  return null',
    '}',
  ].join('\n'),
}

const key = {
  models: [
    { name: 'users', fields: [['lastOrder', 'code'], ['archived', 'code']] },
    { name: 'users/{id}/orders', fields: [['status', 'index'], ['createdAt', 'index']] },
    { name: 'products', fields: [['tags', 'index'], ['active', 'code']] },
    { name: 'settings', fields: [['theme', 'code']] },
    { name: 'orders', fields: [['status', 'index'], ['createdAt', 'index'], ['uid', 'code'], ['total', 'code']] },
  ],
  relations: [['users', '(subcollection)', 'users/{id}/orders']],
  features: {
    placeOrder: { reads: [], writes: ['orders.create'], unknowns: [] },
    listProducts: { reads: ['products'], writes: [], unknowns: [] },
    checkout: { reads: ['users/{id}/orders'], writes: ['users/{id}/orders.update', 'users.update'], unknowns: [] },
    recentOrders: { reads: ['orders', 'users/{id}/orders'], writes: [], unknowns: [] },
    byName: { reads: [], writes: [], unknowns: ['Cannot resolve the Firestore collection'] },
    archiveUser: { reads: [], writes: ['users.update', 'products.delete'], unknowns: [] },
    GET: { reads: ['settings'], writes: [], unknowns: [] },
    POST: { reads: [], writes: ['settings.update'], unknowns: [] },
  } as Record<string, { reads: string[]; writes: string[]; unknowns: string[] }>,
  client: `1 ${clientNote} components/LiveOrders.tsx:5`,
}

test('the fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(shop), undefined, false, { workers: 1 })
  expect(facts.models.map(model => ({ name: model.name, fields: model.fields.map(field => [field.name, field.seen]) }))).toEqual(key.models)
  expect(facts.declaredRelations.map(item => [item.from, item.field, item.to])).toEqual(key.relations)
  const found = Object.fromEntries(facts.features.map(feature => [feature.name, {
    reads: [...feature.reads].sort(),
    writes: feature.writes.map(item => item.model + '.' + item.op),
    unknowns: feature.unknowns.map(item => item.reason),
  }]))
  expect(found).toEqual(key.features)
  expect(facts.diagnostics.map(item => item.message)).toContain(key.client)
})

test('the fixture app scans the same on one worker and on three', async () => {
  const root = fixture(shop)
  const one = await scanProject(root, undefined, false, { workers: 1 })
  const three = await scanProject(root, undefined, false, { workers: 3 })
  expect(JSON.stringify(three)).toBe(JSON.stringify(one))
})
