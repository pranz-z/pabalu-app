import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { reviewProject } from '../src/review/index.js'
import { fixture } from './fixture.js'

test('built-in enumeration alone stays low-confidence while an imported entries call can reach a write', async () => {
  const source = (binding: string) => `'use server'
import { PrismaClient } from '@prisma/client'
${binding}
const db = new PrismaClient()
export async function save() {
  Object.entries({ client: db })
  return db.post.create({ data: {} })
}`
  const root = fixture({
    'prisma/schema.prisma': 'model Post {\n id Int @id\n}',
    'plain.ts': source(''),
    'custom.ts': source("import * as Object from 'adapter'"),
  })
  const facts = await scanProject(root)
  const rows = reviewProject(facts).findings.filter(row => row.check === 'write-with-unknowns')
  expect(rows.find(row => row.evidence[0].file === 'plain.ts')).toMatchObject({ confidence: 'low' })
  const custom = rows.find(row => row.evidence[0].file === 'custom.ts')
  expect(custom).toBeDefined()
  expect(custom?.confidence).toBeUndefined()
})
