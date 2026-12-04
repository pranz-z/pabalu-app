import { expect, test } from 'vitest'
import { diagramSummary, explainStep, mongoNote, stepHeadline } from '../src/explain/index.js'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { clientPromise } from './mongodb-fixtures.js'

const manifest = JSON.stringify({ dependencies: { next: '15', mongoose: '8', mongodb: '6' } })
const mongooseApp = {
  'package.json': manifest,
  'lib/db.ts': "import mongoose from 'mongoose'\nexport async function dbConnect() { mongoose.set('strictQuery', true); await mongoose.connect(process.env.MONGODB_URI!) }\n",
  'models/User.ts': "import mongoose, { Schema, Types, isValidObjectId } from 'mongoose'\nconst UserSchema = new Schema({ email: String, team: Types.ObjectId })\n" +
    "export const valid = (id: string) => isValidObjectId(id)\nexport default mongoose.models.User || mongoose.model('User', UserSchema)\n",
  'app/actions.ts': "'use server'\nimport { Types } from 'mongoose'\nimport { dbConnect } from '../lib/db'\nimport User, { valid } from '../models/User'\n" +
    "export async function place(id: string) { await dbConnect(); if (!valid(id)) return; await User.create({ email: 'a', team: new Types.ObjectId(id) }) }\n" +
    "export async function list() { await dbConnect(); return User.find().lean() }\n" +
    "export async function later() { setTimeout(() => { User.create({ email: 'b' }) }, 10) }\n",
}
const driverApp = {
  'package.json': manifest,
  'lib/mongodb.ts': clientPromise,
  'app/actions.ts': "'use server'\nimport { ObjectId } from 'mongodb'\nimport clientPromise from '../lib/mongodb'\n" +
    "export async function remove(id: string) { const client = await clientPromise; await client.db().collection('posts').deleteOne({ _id: new ObjectId(id) }) }\n",
}

const scan = (files: Record<string, string>) => scanProject(fixture(files), undefined, false, { workers: 1 })

test('a Mongoose app has no unknown-package reason or unsupported-ORM diagnostic, and connection setup adds none', async () => {
  const facts = await scan(mongooseApp)
  const place = facts.features.find(item => item.name === 'place')!
  expect(place.writes.map(item => item.model + '.' + item.op)).toEqual(['User.create'])
  for (const name of ['place', 'list']) expect(facts.features.find(item => item.name === name)!.unknowns).toEqual([])
  expect(facts.diagnostics.map(item => item.message).join('\n')).not.toContain('Unsupported ORM used through mongoose')
  const driver = await scan(driverApp)
  expect(driver.features.find(item => item.name === 'remove')!.unknowns).toEqual([])
})

test('a model used in a callback the walk does not follow still may reach a database effect', async () => {
  const facts = await scan(mongooseApp)
  const later = facts.features.find(item => item.name === 'later')!
  expect(later.unknowns.map(item => item.reason).join('\n')).toMatch(/may reach/i)
})

test('MongoDB steps say document, and Prisma steps still say row', async () => {
  const facts = await scan(mongooseApp)
  const place = facts.features.find(item => item.name === 'place')!
  const list = facts.features.find(item => item.name === 'list')!
  const write = place.nodes.find(node => node.kind === 'write')!
  const read = list.nodes.find(node => node.kind === 'read')!
  expect(write.store).toBe('mongodb')
  expect(explainStep(place, write).what).toContain('User document')
  expect(explainStep(place, write).what).not.toMatch(/\brows?\b/)
  expect(stepHeadline(list, read)).toContain('User documents')
  const prisma = await scan({
    'prisma/schema.prisma': 'model Order {\n id String @id\n}',
    'app/actions.ts': "'use server'\nimport { PrismaClient } from '@prisma/client'\nconst db = new PrismaClient()\nexport async function place() { await db.order.create({ data: { id: 'a' } }) }\n",
  })
  const prismaPlace = prisma.features.find(item => item.name === 'place')!
  expect(explainStep(prismaPlace, prismaPlace.nodes.find(node => node.kind === 'write')!).what).toContain('Order row')
})

test('the Database summary has the MongoDB note only when a collection has no schema', async () => {
  expect(mongoNote).toBe('These MongoDB collections have no schema in your code. Pabalu lists the fields it saw.')
  expect(diagramSummary(await scan(driverApp), 'database')).toContain(mongoNote)
  expect(diagramSummary(await scan(mongooseApp), 'database')).not.toContain(mongoNote)
})

test('the infrastructure view shows MongoDB for a MongoDB app and not for Prisma on MongoDB', async () => {
  const facts = await scan(mongooseApp)
  const box = facts.infrastructure?.database.find(item => item.id === 'mongodb')
  expect(box).toMatchObject({ id: 'mongodb', label: 'MongoDB' })
  expect(box!.evidence.length).toBe(1)
  const prisma = await scan({
    'package.json': JSON.stringify({ dependencies: { next: '15', '@prisma/client': '6' } }),
    'prisma/schema.prisma': 'datasource db {\n  provider = "mongodb"\n  url = env("DATABASE_URL")\n}\nmodel Order {\n id String @id @map("_id")\n}',
    'app/actions.ts': "'use server'\nimport { PrismaClient } from '@prisma/client'\nconst db = new PrismaClient()\nexport async function place() { await db.order.create({ data: { id: 'a' } }) }\n",
  })
  expect(prisma.infrastructure?.database.map(item => item.id) ?? []).not.toContain('mongodb')
})
