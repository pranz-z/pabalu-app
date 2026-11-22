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
  expect(check.what).toBe('Check a condition')
  expect(check.why).toContain('An empty booking reference cannot be looked up.')
  const write = explainStep(feature, feature.nodes.find(node => node.kind === 'write')!)
  expect(write.what).toBe('Update a row in Booking')
  expect(write.why).toEqual([])
  expect(write.concept).toBe('Database write')
  expect(featureSummary(feature).join(' ')).toContain('Booking')
})
