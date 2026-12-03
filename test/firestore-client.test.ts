import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const firebase = "import { initializeApp, getApps } from 'firebase/app'\nimport { getFirestore } from 'firebase/firestore'\nconst app = getApps()[0] ?? initializeApp({})\nexport const db = getFirestore(app)\n"

async function scan(source: Record<string, string>) {
  const facts = await scanProject(fixture({ 'package.json': '{}', ...source }), undefined, false, { workers: 1 })
  const feature = (name: string) => facts.features.find(item => item.name === name)!
  return {
    reasons: (name: string) => feature(name).unknowns.map(item => item.reason).join(' | '),
    outside: (name: string) => (feature(name).outside ?? []).map(item => item.reason).join(' | '),
  }
}

test('a handle exported from one file is followed into a server action', async () => {
  const { reasons } = await scan({
    'lib/firebase.ts': firebase,
    'app/actions.ts': "'use server'\nimport { db } from '../lib/firebase'\nexport async function probe() { return (db as any).custom() }",
  })
  expect(reasons('probe')).toContain('Unknown Firestore method custom')
})

test('aliased imports and the Admin namespace give a handle', async () => {
  const { reasons } = await scan({
    'app/actions.ts': "'use server'\nimport { getFirestore as gf } from 'firebase/firestore'\nimport * as admin from 'firebase-admin'\nimport adminDefault from 'firebase-admin'\n" +
      "export async function aliased() { return (gf() as any).custom() }\n" +
      "export async function namespace() { return (admin.firestore() as any).custom() }\n" +
      "export async function fromDefault() { return (adminDefault.firestore() as any).custom() }",
  })
  expect(reasons('aliased')).toContain('Unknown Firestore method custom')
  expect(reasons('namespace')).toContain('Unknown Firestore method custom')
  expect(reasons('fromDefault')).toContain('Unknown Firestore method custom')
})

test('a local getFirestore and a typed parameter are not trusted as handles', async () => {
  const { reasons } = await scan({
    'lib/local.ts': "export function getFirestore() { return { custom: () => 1 } }",
    'app/actions.ts': "'use server'\nimport type { Firestore } from 'firebase-admin/firestore'\nimport { getFirestore } from '../lib/local'\n" +
      "export async function local() { return getFirestore().custom() }\n" +
      "export async function typed(db: Firestore) { return (db as any).custom() }",
  })
  expect(reasons('local')).not.toContain('Firestore')
  expect(reasons('typed')).not.toContain('Unknown Firestore method')
})

test('data-only Firestore helpers and app setup are not unknown packages', async () => {
  const { reasons } = await scan({
    'lib/firebase.ts': firebase,
    'app/actions.ts': "'use server'\nimport { serverTimestamp, increment, where, collection, query } from 'firebase/firestore'\nimport { db } from '../lib/firebase'\n" +
      "export async function build() { const at = serverTimestamp(); const n = increment(1); const q = query(collection(db, 'orders'), where('a', '==', 1)); return [at, n, q] }",
  })
  expect(reasons('build')).not.toMatch(/Uses firebase/)
})

test('Firebase app setup stays an unknown package when Firestore is not used', async () => {
  const { reasons } = await scan({
    'app/actions.ts': "'use server'\nimport { initializeApp } from 'firebase/app'\nexport async function setup() { return initializeApp({}) }",
  })
  expect(reasons('setup')).toContain('Uses firebase/app')
})

test('the handle passed to an unknown function may reach database effects', async () => {
  const { reasons } = await scan({
    'lib/firebase.ts': firebase,
    'app/actions.ts': "'use server'\nimport { db } from '../lib/firebase'\nimport { pass } from 'opaque'\nexport async function escape() { pass(db) }",
  })
  expect(reasons('escape')).toMatch(/may reach database effects/i)
})

test('a handle from a destructured require is followed, in the trace and the collection list', async () => {
  const facts = await scanProject(fixture({
    'package.json': '{}',
    'lib/server.ts': "import { initializeApp, getApps } from 'firebase-admin/app'\nconst { getFirestore } = require('firebase-admin/firestore')\nif (getApps().length < 1) initializeApp()\nexport const db = getFirestore()\nexport const gamesRef = db.collection('games')\n",
    'app/actions.ts': "'use server'\nimport { FieldValue } from 'firebase-admin/firestore'\nimport { gamesRef } from '../lib/server'\nexport async function nudge(id: string) { const ref = gamesRef.doc(id); await ref.get(); await ref.update({ state: 1, at: FieldValue.serverTimestamp() }) }",
  }), undefined, false, { workers: 1 })
  expect(facts.models.map(model => model.name)).toEqual(['games'])
  const nudge = facts.features.find(item => item.name === 'nudge')!
  expect(nudge.reads).toEqual(['games'])
  expect(nudge.writes.map(item => item.model + '.' + item.op)).toEqual(['games.update'])
  expect(nudge.unknowns.map(item => item.reason)).toEqual([])
})

test('a require of another package is not a Firestore handle', async () => {
  const { reasons } = await scan({
    'lib/firebase.ts': firebase,
    'lib/other.ts': "const { getFirestore } = require('not-firestore')\nexport const db = getFirestore()\n",
    'app/actions.ts': "'use server'\nimport { db } from '../lib/other'\nexport async function probe() { return db.custom() }",
  })
  expect(reasons('probe')).not.toContain('Unknown Firestore method')
})

test('an app that only uses admin.firestore() is a Firestore app', async () => {
  const facts = await scanProject(fixture({
    'package.json': '{}',
    'lib/admin.ts': "import admin from 'firebase-admin'\nexport const db = admin.firestore()\n",
    'app/actions.ts': "'use server'\nimport { db } from '../lib/admin'\nexport async function save(id: string) { await db.collection('orders').doc(id).set({ a: 1 }) }",
  }), undefined, false, { workers: 1 })
  expect(facts.models.map(model => model.name)).toEqual(['orders'])
  const save = facts.features.find(item => item.name === 'save')!
  expect(save.writes.map(item => item.model + '.' + item.op)).toEqual(['orders.upsert'])
  expect(save.unknowns.map(item => item.reason)).toEqual([])
})
