import { expect, test } from 'vitest'
import { compiler } from '../src/engine/project/compiler.js'
import { discover } from '../src/engine/project/files.js'
import { detectStack, firestoreModule } from '../src/engine/project/stack.js'
import { fixture } from './fixture.js'

const detect = (source: Record<string, string>) => {
  const files = new Map(Object.entries(source))
  return detectStack(files, compiler(files, [])).find(item => item.id === 'firestore')
}

test('detects Firestore from its own modules and files', () => {
  for (const module of ['firebase/firestore', 'firebase/firestore/lite', 'firebase-admin/firestore', '@google-cloud/firestore']) {
    expect(detect({ 'lib/db.ts': `import { x } from '${module}'` })?.evidence[0]).toMatchObject({ kind: 'import', detail: module })
  }
  expect(detect({ 'package.json': JSON.stringify({ dependencies: { '@google-cloud/firestore': '7' } }) })?.evidence)
    .toContainEqual({ file: 'package.json', line: 1, kind: 'dependency', detail: '@google-cloud/firestore' })
  expect(detect({ 'firestore.rules': '' })?.evidence[0].kind).toBe('schema')
  expect(detect({ 'firestore.indexes.json': '{}' })?.evidence[0].kind).toBe('config')
})

test('Firebase used only for Auth or Hosting is not Firestore', () => {
  expect(detect({
    'package.json': JSON.stringify({ dependencies: { firebase: '11', 'firebase-admin': '13' } }),
    'firebase.json': JSON.stringify({ hosting: { public: 'out' } }),
    'lib/auth.ts': "import { getAuth } from 'firebase/auth'\nimport { initializeApp } from 'firebase/app'\nimport admin from 'firebase-admin'",
  })).toBeUndefined()
  expect(firestoreModule('firebase/firestore')).toBe(true)
  expect(firestoreModule('firebase')).toBe(false)
  expect(firestoreModule('firebase/auth')).toBe(false)
  expect(firestoreModule('firebase-admin')).toBe(false)
})

test('the folder walk admits Firestore files and nothing secret', async () => {
  const root = fixture({
    'firestore.rules': 'rules_version = "2";',
    'firestore.indexes.json': '{}',
    'serviceAccount.json': '{"private_key":"x"}',
    '.env.local': 'FIREBASE_KEY=x',
    'app/page.tsx': 'export default function Page() { return null }',
  })
  const { files, others } = await discover(root, [])
  expect([...files.keys()]).toEqual(expect.arrayContaining(['firestore.rules', 'firestore.indexes.json']))
  expect([...files.keys()]).not.toContain('serviceAccount.json')
  expect([...files.keys(), ...others]).not.toContain('.env.local')
})

test('firebase.json joins the files only for a Firestore setup, with the rules path it names', async () => {
  const hosting = await discover(fixture({ 'firebase.json': JSON.stringify({ hosting: { public: 'out' } }) }), [])
  expect(hosting.files.has('firebase.json')).toBe(false)
  const custom = await discover(fixture({
    'firebase.json': JSON.stringify({ firestore: { rules: 'config/app.rules', indexes: 'config/idx.json' } }),
    'config/app.rules': 'service cloud.firestore {}',
    'config/idx.json': '{}',
  }), [])
  expect([...custom.files.keys()]).toEqual(expect.arrayContaining(['firebase.json', 'config/app.rules', 'config/idx.json']))
})

test('a rules or index file turns Firestore on only where the reader reads it', () => {
  expect(detect({ 'functions/firestore.rules': '', 'tools/firestore.indexes.json': '{}' })).toBeUndefined()
  expect(detect({ 'firebase.json': JSON.stringify({ firestore: { rules: 'config/firestore.rules' } }), 'config/firestore.rules': '' })?.evidence)
    .toContainEqual({ file: 'config/firestore.rules', line: 1, kind: 'schema', detail: 'config/firestore.rules' })
})
