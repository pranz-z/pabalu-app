import { expect, test } from 'vitest'
import { firebasePaths, readIndexes, readRules } from '../src/engine/firestore/rules.js'

const standard = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // users and their orders
    match /users/{userId} {
      allow read: if request.auth != null; /* } not a brace */
      match /orders/{orderId} {
        allow write: if false;
      }
    }
    match /{document=**} {
      allow read: if false;
    }
  }
}`

test('rules give collection paths with their match lines', () => {
  const { collections, problem } = readRules(standard, 'firestore.rules')
  expect(problem).toBeUndefined()
  expect(collections).toEqual([
    { path: 'users', file: 'firestore.rules', line: 5 },
    { path: 'users/{id}/orders', file: 'firestore.rules', line: 7 },
  ])
})

test('a path in one match implies its parent collection', () => {
  const text = "service cloud.firestore { match /databases/{database}/documents { match /posts/{postId}/comments/{c} { allow read; } } }"
  expect(readRules(text, 'firestore.rules').collections.map(item => item.path)).toEqual(['posts', 'posts/{id}/comments'])
})

test('a document path with a fixed id still names its collection', () => {
  const text = "service cloud.firestore { match /databases/{database}/documents { match /settings/global { allow read; } } }"
  expect(readRules(text, 'firestore.rules').collections.map(item => item.path)).toEqual(['settings'])
})

test('a rules file that cannot be read gives a problem and no collections', () => {
  expect(readRules('service cloud.firestore { match /databases/{database}/documents { match /users/{u} {', 'firestore.rules'))
    .toEqual({ collections: [], problem: expect.any(String) })
})

test('indexes give fields by collection ID', () => {
  const text = JSON.stringify({
    indexes: [{ collectionGroup: 'orders', queryScope: 'COLLECTION', fields: [{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'createdAt', order: 'DESCENDING' }] }],
    fieldOverrides: [{ collectionGroup: 'products', fieldPath: 'tags', indexes: [] }],
  }, null, 2)
  const { fields, problem } = readIndexes(text, 'firestore.indexes.json')
  expect(problem).toBeUndefined()
  expect(fields.map(({ collectionId, field }) => [collectionId, field])).toEqual([['orders', 'status'], ['orders', 'createdAt'], ['products', 'tags']])
  expect(fields.every(item => item.line > 1)).toBe(true)
  expect(readIndexes('{', 'firestore.indexes.json')).toEqual({ fields: [], problem: expect.any(String) })
})

test('firebase.json can name the rules and index files', () => {
  expect(firebasePaths(new Map([['firebase.json', JSON.stringify({ firestore: { rules: 'config/app.rules', indexes: 'config/idx.json' } })], ['config/app.rules', ''], ['config/idx.json', '{}']])))
    .toEqual({ rules: 'config/app.rules', indexes: 'config/idx.json' })
  expect(firebasePaths(new Map([['firestore.rules', ''], ['firestore.indexes.json', '{}']])))
    .toEqual({ rules: 'firestore.rules', indexes: 'firestore.indexes.json' })
  expect(firebasePaths(new Map())).toEqual({})
})

test('an index field without fieldPath does not shift the lines of the fields after it', () => {
  const text = JSON.stringify({
    indexes: [{ collectionGroup: 'orders', fields: [{ order: 'ASCENDING' }, { fieldPath: 'status' }] }],
    fieldOverrides: [{ collectionGroup: 'products', indexes: [] }, { collectionGroup: 'products', fieldPath: 'tags' }],
  }, null, 2)
  const lines = text.split('\n')
  const lineOf = (name: string) => lines.findIndex(line => line.includes(`"fieldPath": "${name}"`)) + 1
  expect(readIndexes(text, 'firestore.indexes.json').fields.map(({ field, line }) => [field, line]))
    .toEqual([['status', lineOf('status')], ['tags', lineOf('tags')]])
})
