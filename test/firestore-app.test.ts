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
