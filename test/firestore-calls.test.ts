import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const setup = {
  'package.json': '{}',
  'lib/firebase.ts': "import { getFirestore, collection } from 'firebase/firestore'\nexport const db = getFirestore()\nexport const ordersRef = collection(db, 'orders')\n",
  'lib/admin.ts': "import { getFirestore } from 'firebase-admin/firestore'\nexport const adb = getFirestore()\n",
}
const imports = "'use server'\nimport { collection, doc, query, where, getDoc, getDocs, getDocFromServer, getDocsFromServer, getCountFromServer, getAggregateFromServer, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore'\n" +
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
