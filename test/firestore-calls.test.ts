import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const setup = {
  'package.json': '{}',
  'lib/firebase.ts': "import { getFirestore, collection } from 'firebase/firestore'\nexport const db = getFirestore()\nexport const ordersRef = collection(db, 'orders')\n",
  'lib/admin.ts': "import { getFirestore } from 'firebase-admin/firestore'\nexport const adb = getFirestore()\n",
}
const imports = "'use server'\nimport { collection, doc, query, where, getDoc, getDocs, getDocFromServer, getDocsFromServer, getCountFromServer, getAggregateFromServer, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc, runTransaction, writeBatch, collectionGroup } from 'firebase/firestore'\n" +
  "import { db, ordersRef } from '../lib/firebase'\nimport { adb } from '../lib/admin'\n"

async function features(body: string) {
  const facts = await scanProject(fixture({ ...setup, 'app/actions.ts': imports + body }), undefined, false, { workers: 1 })
  const get = (name: string) => facts.features.find(item => item.name === name)!
  return {
    get,
    reads: (name: string) => get(name).nodes.filter(node => node.kind === 'read').map(node => node.model + '.' + node.op),
    writes: (name: string) => get(name).writes.map(item => item.model + '.' + item.op),
    reasons: (name: string) => get(name).unknowns.map(item => item.reason),
  }
}

test('web SDK reads', async () => {
  const { reads, reasons } = await features([
    "export async function one(id: string) { return getDoc(doc(db, 'orders', id)) }",
    "export async function many() { return getDocs(query(ordersRef, where('status', '==', 'new'))) }",
    "export async function server(id: string) { await getDocFromServer(doc(ordersRef, id)); await getDocsFromServer(ordersRef) }",
    "export async function counted() { await getCountFromServer(ordersRef); await getAggregateFromServer(ordersRef, {}) }",
    "export async function listen() { return onSnapshot(ordersRef, () => {}) }",
  ].join('\n'))
  expect(reads('one')).toEqual(['orders.findUnique'])
  expect(reads('many')).toEqual(['orders.findMany'])
  expect(reads('server')).toEqual(['orders.findUnique', 'orders.findMany'])
  expect(reads('counted')).toEqual(['orders.findMany', 'orders.findMany'])
  expect(reads('listen')).toEqual(['orders.findMany'])
  for (const name of ['one', 'many', 'server', 'counted', 'listen']) expect(reasons(name)).toEqual([])
})

test('web SDK writes', async () => {
  const { writes, reasons } = await features([
    "export async function add() { await addDoc(ordersRef, { total: 1 }) }",
    "export async function replace(id: string) { await setDoc(doc(db, 'orders', id), { total: 1 }) }",
    "export async function merge(id: string) { await setDoc(doc(db, 'orders', id), { total: 1 }, { merge: true }) }",
    "export async function change(id: string) { await updateDoc(doc(db, 'orders', id), { total: 2 }) }",
    "export async function remove(id: string) { await deleteDoc(doc(db, 'orders', id)) }",
  ].join('\n'))
  expect(writes('add')).toEqual(['orders.create'])
  expect(writes('replace')).toEqual(['orders.upsert'])
  expect(writes('merge')).toEqual(['orders.update'])
  expect(writes('change')).toEqual(['orders.update'])
  expect(writes('remove')).toEqual(['orders.delete'])
  for (const name of ['add', 'replace', 'merge', 'change', 'remove']) expect(reasons(name)).toEqual([])
})

test('Admin SDK reads and writes', async () => {
  const { reads, writes, reasons } = await features([
    "export async function one(id: string) { return adb.collection('orders').doc(id).get() }",
    "export async function many() { return adb.collection('orders').where('status', '==', 'new').orderBy('total').limit(5).get() }",
    "export async function counted() { return adb.collection('orders').count().get() }",
    "export async function both(id: string) { return adb.getAll(adb.collection('orders').doc(id), adb.collection('users').doc(id)) }",
    "export async function listen() { return adb.collection('orders').onSnapshot(() => {}) }",
    "export async function add() { await adb.collection('orders').add({ total: 1 }) }",
    "export async function replace(id: string) { await adb.collection('orders').doc(id).set({ total: 1 }); await adb.collection('users').doc(id).create({}) }",
    "export async function merge(id: string) { await adb.collection('orders').doc(id).set({ total: 1 }, { merge: true }) }",
    "export async function change(id: string) { await adb.collection('orders').doc(id).update({ total: 2 }) }",
    "export async function remove(id: string) { await adb.collection('orders').doc(id).delete(); await adb.recursiveDelete(adb.collection('users')) }",
  ].join('\n'))
  expect(reads('one')).toEqual(['orders.findUnique'])
  expect(reads('many')).toEqual(['orders.findMany'])
  expect(reads('counted')).toEqual(['orders.findMany'])
  expect(reads('both')).toEqual(['orders.findUnique', 'users.findUnique'])
  expect(reads('listen')).toEqual(['orders.findMany'])
  expect(writes('add')).toEqual(['orders.create'])
  expect(writes('replace')).toEqual(['orders.upsert', 'users.upsert'])
  expect(writes('merge')).toEqual(['orders.update'])
  expect(writes('change')).toEqual(['orders.update'])
  expect(writes('remove')).toEqual(['orders.delete', 'users.delete'])
  for (const name of ['one', 'many', 'counted', 'both', 'listen', 'add', 'replace', 'merge', 'change', 'remove']) expect(reasons(name)).toEqual([])
})

test('a conditional write is conditional, and a query never run records nothing', async () => {
  const { get } = await features([
    "export async function maybe(x: boolean) { if (x) await addDoc(ordersRef, { total: 1 }) }",
    "export async function idle() { const q = query(ordersRef, where('status', '==', 'new')) }",
  ].join('\n'))
  expect(get('maybe').writes).toEqual([{ model: 'orders', op: 'create', conditional: true }])
  expect(get('idle')).toMatchObject({ reads: [], writes: [], unknowns: [] })
})

test('a look-alike object, a runtime path and a bulk writer', async () => {
  const { get, reasons } = await features([
    "export async function lookalike() { const store = { get: () => 1, add: (x: unknown) => x, set: (x: unknown) => x }; store.get(); store.add(1); store.set(2) }",
    "export async function runtime(name: string) { return getDocs(collection(db, name)) }",
    "export async function bulk() { const writer = adb.bulkWriter(); return writer }",
  ].join('\n'))
  expect(get('lookalike')).toMatchObject({ reads: [], writes: [] })
  expect(reasons('runtime')).toContain('Cannot resolve the Firestore collection')
  expect(reasons('bulk')).toContain("Pabalu doesn't follow Firestore bulk writers")
})

test('a collection seen only while tracing is reported, with no edge', async () => {
  const { get, reasons } = await features(
    "function col(name: string) { return collection(db, name) }\n" +
    "export async function late() { return getDocs(col('archive')) }\n" +
    "export async function known() { return getDocs(col('orders')) }",
  )
  expect(get('late').reads).toEqual([])
  expect(reasons('late')).toContain('Pabalu found the collection archive only while tracing')
  expect(get('known').reads).toEqual(['orders'])
  expect(reasons('known')).toEqual([])
})

test('a transaction shows its reads and writes inside one step, in both SDK styles', async () => {
  const { get } = await features([
    "export async function web(id: string) { await runTransaction(db, async tx => { await tx.get(doc(db, 'orders', id)); tx.update(doc(db, 'users', id), { seen: true }) }) }",
    "export async function admin(id: string) { await adb.runTransaction(async tx => { await tx.get(adb.collection('orders').doc(id)); tx.set(adb.collection('users').doc(id), { seen: true }, { merge: true }) }) }",
  ].join('\n'))
  for (const name of ['web', 'admin']) {
    const feature = get(name)
    expect(feature.nodes.some(node => node.kind === 'transaction')).toBe(true)
    expect(feature.reads).toEqual(['orders'])
    expect(feature.writes.map(item => item.model + '.' + item.op)).toEqual(['users.update'])
    expect(feature.unknowns).toEqual([])
  }
})

test('a batch writes at commit, and a batch never committed records nothing', async () => {
  const { get } = await features([
    "export async function web(id: string) { const batch = writeBatch(db); batch.set(doc(db, 'orders', id), { a: 1 }); batch.update(doc(db, 'users', id), { b: 1 }); batch.delete(doc(db, 'orders', id)); await batch.commit() }",
    "export async function admin(id: string) { const batch = adb.batch(); batch.create(adb.collection('orders').doc(id), {}); await batch.commit() }",
    "export async function forgotten(id: string) { const batch = writeBatch(db); batch.set(doc(db, 'orders', id), { a: 1 }) }",
  ].join('\n'))
  expect(get('web').writes.map(item => item.model + '.' + item.op)).toEqual(['orders.upsert', 'users.update', 'orders.delete'])
  const commit = get('web').nodes.filter(node => node.kind === 'write').map(node => node.line)
  expect(new Set(commit).size).toBe(1)
  expect(get('admin').writes.map(item => item.model + '.' + item.op)).toEqual(['orders.upsert'])
  expect(get('forgotten')).toMatchObject({ reads: [], writes: [], unknowns: [] })
})

test('the same collection ID under two parents, and collection groups', async () => {
  const { get, reasons } = await features([
    "export async function nested(uid: string, id: string) { await updateDoc(doc(db, 'users', uid, 'orders', id), { a: 1 }) }",
    "export async function grouped() { return getDocs(collectionGroup(db, 'orders')) }",
    "export async function missing() { return getDocs(collectionGroup(db, 'missing')) }",
  ].join('\n'))
  expect(get('nested').writes.map(item => item.model)).toEqual(['users/{id}/orders'])
  expect(get('grouped').reads.sort()).toEqual(['orders', 'users/{id}/orders'])
  expect(reasons('missing')).toContain('Cannot resolve the Firestore collection')
})

test('a helper given the collection name finds a collection only the trace sees', async () => {
  const facts = await scanProject(fixture({
    ...setup,
    'lib/fetch.ts': "import { collection, getDocs } from 'firebase/firestore'\nimport { db } from './firebase'\nexport function getAll(name: string) { return getDocs(collection(db, name)) }",
    'app/actions.ts': "'use server'\nimport { getAll } from '../lib/fetch'\nexport async function list() { return getAll('invoices') }",
  }), undefined, false, { workers: 1 })
  const feature = facts.features.find(item => item.name === 'list')!
  expect(feature.reads).toEqual([])
  expect(feature.unknowns.map(item => item.reason)).toContain('Pabalu found the collection invoices only while tracing')
})

test('a batch write queued on one branch is a may write, with no false unknown', async () => {
  const { get, reasons } = await features([
    "export async function maybe(id: string, x: boolean) { const batch = writeBatch(db); if (x) batch.set(doc(db, 'orders', id), { a: 1 }); await batch.commit() }",
    "export async function either(id: string, x: boolean) { const batch = writeBatch(db); if (x) batch.set(doc(db, 'orders', id), { a: 1 }); else batch.delete(doc(db, 'users', id)); await batch.commit() }",
  ].join('\n'))
  expect(get('maybe').writes).toEqual([{ model: 'orders', op: 'upsert', conditional: true }])
  expect(reasons('maybe')).toEqual([])
  expect(get('either').writes).toEqual([{ model: 'orders', op: 'upsert', conditional: true }, { model: 'users', op: 'delete', conditional: true }])
  expect(reasons('either')).toEqual([])
})

test('a batch filled in a loop settles, with no false unknowns', async () => {
  const { get, reasons } = await features([
    "export async function many(ids: string[]) { const batch = writeBatch(db); for (const id of ids) batch.set(doc(db, 'orders', id), { a: 1 }); await batch.commit() }",
    "function queue(batch: any, ref: any) { batch.delete(ref) }",
    "export async function twice(id: string) { const batch = writeBatch(db); queue(batch, doc(db, 'orders', id)); queue(batch, doc(db, 'users', id)); await batch.commit() }",
  ].join('\n'))
  expect(get('many').writes.map(item => item.model + '.' + item.op)).toEqual(['orders.upsert'])
  expect(reasons('many')).toEqual([])
  expect(get('twice').writes.map(item => item.model + '.' + item.op)).toEqual(['orders.delete', 'users.delete'])
  expect(reasons('twice')).toEqual([])
})
