import { expect, test } from 'vitest'
import { explainStep, featureSummary, humanName } from '../src/explain/index.js'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

test('explains real rules, source comments and data effects in plain English', async () => {
  const root = fixture({
    'app/orders/actions.ts': "'use server';\nimport { PrismaClient } from '@prisma/client';\nconst db = new PrismaClient();\nexport async function changeRsvp(id: string) {\n// An empty booking reference cannot be looked up.\nif (!id) throw new Error('Booking required');\nreturn db.booking.update({ where: { id }, data: { confirmed: true } });\n}",
    'prisma/schema.prisma': 'model Booking {\n id String @id\n confirmed Boolean\n}',
  })
  const [feature] = (await scanProject(root)).features
  expect(humanName(feature.name)).toBe('Change rsvp')
  const check = explainStep(feature, feature.nodes.find(node => node.kind === 'check')!)
  expect(check.what).toContain('Booking required')
  expect(check.what).toContain('id is missing')
  expect(check.why).toContain('An empty booking reference cannot be looked up.')
  const write = explainStep(feature, feature.nodes.find(node => node.kind === 'write')!)
  expect(write.what).toBe('It updates the Booking row where id matches and changes confirmed to true.')
  expect(write.why).toEqual([])
  expect(write.concept).toBe('Database write')
  expect(featureSummary(feature).join(' ')).toContain('Booking')
})

test('the no-schema banner speaks of Firestore only when the project uses Firestore', async () => {
  const { schemaBanner } = await import('../src/explain/index.js')
  const plain = { models: [], stack: [] } as unknown as Parameters<typeof schemaBanner>[0]
  expect(schemaBanner(plain)).toBe('No database schema found. Pabalu reads Prisma schemas, SQL migrations for Supabase and PostgreSQL, and supported Laravel migrations.')
  expect(schemaBanner(plain)).not.toMatch(/Firestore/)
  const firestore = { models: [], stack: [{ id: 'firestore', evidence: [] }] } as unknown as Parameters<typeof schemaBanner>[0]
  expect(schemaBanner(firestore)).toMatch(/Firestore/)
  expect(schemaBanner({ ...firestore, models: [{ name: 'orders' }] } as unknown as Parameters<typeof schemaBanner>[0])).toBeUndefined()
})
