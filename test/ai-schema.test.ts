import { expect, test } from 'vitest'
import { aiBatch, aiFactInput } from '../src/shared/ai.js'

const citation = { file: 'main.py', line: 3, quote: 'db.insert(users)' }
const feature = {
  kind: 'feature', name: 'create_user', route: '/users', method: 'POST', citations: [citation],
  nodes: [{ key: 'save', kind: 'write', text: 'Inserts a user', model: 'users', op: 'insert', citations: [citation] }],
  edges: [],
}

test('accepts a minimal feature fact', () => {
  expect(aiFactInput.safeParse(feature).success).toBe(true)
})

test('rejects unknown fields', () => {
  expect(aiFactInput.safeParse({ ...feature, state: 'checked' }).success).toBe(false)
})

test('rejects a secret in a quote', () => {
  const leaked = { ...citation, quote: 'api_key = "abcd1234efgh"' }
  expect(aiFactInput.safeParse({ ...feature, citations: [leaked] }).success).toBe(false)
})

test('rejects 51 facts', () => {
  expect(aiBatch.safeParse(Array.from({ length: 50 }, () => feature)).success).toBe(true)
  expect(aiBatch.safeParse(Array.from({ length: 51 }, () => feature)).success).toBe(false)
})

test('rejects a citation with no quote', () => {
  const { quote: _quote, ...bare } = citation
  expect(aiFactInput.safeParse({ ...feature, citations: [bare] }).success).toBe(false)
})

test('rejects endLine more than 50 past line', () => {
  expect(aiFactInput.safeParse({ ...feature, citations: [{ ...citation, endLine: 53 }] }).success).toBe(true)
  expect(aiFactInput.safeParse({ ...feature, citations: [{ ...citation, endLine: 54 }] }).success).toBe(false)
  expect(aiFactInput.safeParse({ ...feature, citations: [{ ...citation, endLine: 2 }] }).success).toBe(false)
})

test('a fill names its unknown and cannot carry an entry node', () => {
  const fill = { kind: 'fill', unknown: { file: 'app/a.ts', line: 4, reason: 'Supabase Storage is not read' },
    text: 'Uploads the avatar to the avatars bucket', citations: [citation] }
  expect(aiFactInput.safeParse(fill).success).toBe(true)
  const entry = { ...fill, nodes: [{ key: 'x', kind: 'entry', text: 'start', citations: [citation] }] }
  expect(aiFactInput.safeParse(entry).success).toBe(false)
})

test('a quote needs at least 8 characters that are not spaces', () => {
  expect(aiFactInput.safeParse({ ...feature, citations: [{ ...citation, quote: '(' }] }).success).toBe(false)
  expect(aiFactInput.safeParse({ ...feature, citations: [{ ...citation, quote: 'a b c d e f g' }] }).success).toBe(false)
  expect(aiFactInput.safeParse({ ...feature, citations: [{ ...citation, quote: 'db.users' }] }).success).toBe(true)
})
