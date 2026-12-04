import { expect, test } from 'vitest'
import { compiler } from '../src/engine/project/compiler.js'
import { detectStack, mongoModule } from '../src/engine/project/stack.js'

const stack = (source: Record<string, string>) => {
  const files = new Map(Object.entries(source))
  return detectStack(files, compiler(files, []))
}
const detect = (source: Record<string, string>) => stack(source).find(item => item.id === 'mongodb')

test('detects MongoDB from mongoose and mongodb imports and dependencies', () => {
  for (const module of ['mongoose', 'mongodb']) {
    expect(detect({ 'lib/db.ts': `import x from '${module}'` })?.evidence[0]).toMatchObject({ kind: 'import', detail: module })
    expect(detect({ 'package.json': JSON.stringify({ dependencies: { [module]: '8' } }) })?.evidence)
      .toContainEqual({ file: 'package.json', line: 1, kind: 'dependency', detail: module })
  }
})

test('Prisma on MongoDB stays a Prisma project', () => {
  expect(detect({
    'prisma/schema.prisma': 'datasource db {\n  provider = "mongodb"\n  url = env("DATABASE_URL")\n}\nmodel User {\n  id String @id @map("_id")\n}',
    'lib/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()",
  })).toBeUndefined()
})

test('mongoModule names only the two MongoDB packages', () => {
  expect(mongoModule('mongoose')).toBe('mongoose')
  expect(mongoModule('mongodb')).toBe('mongodb')
  expect(mongoModule('mongodb-memory-server')).toBeUndefined()
  expect(mongoModule('@auth/mongodb-adapter')).toBeUndefined()
})

test('Firestore is listed before MongoDB', () => {
  const ids = stack({ 'lib/a.ts': "import { getFirestore } from 'firebase/firestore'\nimport mongoose from 'mongoose'" }).map(item => item.id)
  expect(ids.indexOf('firestore')).toBeLessThan(ids.indexOf('mongodb'))
  expect(ids.indexOf('firestore')).toBeGreaterThanOrEqual(0)
})
