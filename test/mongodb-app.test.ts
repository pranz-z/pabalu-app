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

/**
 * A small MongoDB app with its answer key, written from the spec before the scan was run.
 * Four Mongoose models (one with a pre('save') hook, one with a ref, a nested object and a sub-schema list),
 * the canonical clientPromise file, a driver-only collection (stats), and `users` used in both styles.
 */
const blog = {
  'package.json': manifest,
  'lib/mongodb.ts': clientPromise,
  'lib/db.ts': "import mongoose from 'mongoose'\nexport async function dbConnect() { await mongoose.connect(process.env.MONGODB_URI!) }\n",
  'models/AuditLog.ts': [
    "import mongoose, { Schema } from 'mongoose'",
    'const AuditLogSchema = new Schema({ action: { type: String, required: true } }, { timestamps: true })',
    "export default mongoose.models.AuditLog || mongoose.model('AuditLog', AuditLogSchema)",
  ].join('\n'),
  'models/User.ts': [
    "import mongoose, { Schema } from 'mongoose'",
    "import AuditLog from './AuditLog'",
    'const UserSchema = new Schema({ email: { type: String, required: true }, name: String })',
    "UserSchema.pre('save', async function () {",
    "  await AuditLog.create({ action: 'user saved' })",
    '})',
    "export default mongoose.models.User || mongoose.model('User', UserSchema)",
  ].join('\n'),
  'models/Post.ts': [
    "import { Schema, model, models } from 'mongoose'",
    'const commentSchema = new Schema({ body: String, at: Date })',
    'const PostSchema = new Schema({',
    '  title: { type: String, required: true },',
    "  author: { type: Schema.Types.ObjectId, ref: 'User' },",
    '  meta: { views: Number },',
    '  comments: [commentSchema],',
    '  published: { type: Boolean, default: false },',
    '}, { timestamps: true })',
    "export default models.Post || model('Post', PostSchema)",
  ].join('\n'),
  'models/Tag.ts': "import { Schema, model, models } from 'mongoose'\nexport default models.Tag || model('Tag', new Schema({ name: String }))\n",
  'app/actions.ts': [
    "'use server'",
    "import mongoose from 'mongoose'",
    "import { dbConnect } from '../lib/db'",
    "import clientPromise from '../lib/mongodb'",
    "import User from '../models/User'",
    "import Post from '../models/Post'",
    "import Tag from '../models/Tag'",
    'export async function createPost(title: string, authorId: string) {',
    '  await dbConnect()',
    '  const author = await User.findById(authorId)',
    "  if (!author) throw new Error('No author')",
    '  await Post.create({ title, author: author._id })',
    '}',
    'export async function listPosts() {',
    '  await dbConnect()',
    "  return Post.find({ published: true }).populate('author').lean()",
    '}',
    'export async function publish(id: string) {',
    '  await dbConnect()',
    '  await Post.findByIdAndUpdate(id, { published: true })',
    '}',
    'export async function removeUser(id: string) {',
    '  await dbConnect()',
    '  const session = await mongoose.startSession()',
    '  await session.withTransaction(async () => {',
    '    await Post.deleteMany({ author: id }).session(session)',
    '    await User.findByIdAndDelete(id).session(session)',
    '  })',
    '  await session.endSession()',
    '}',
    'export async function renameUser(id: string, name: string) {',
    '  await dbConnect()',
    '  const user = await User.findById(id)',
    '  if (!user) return',
    '  user.name = name',
    '  await user.save()',
    '}',
    'export async function addTag(name: string) {',
    '  await Tag.updateOne({ name }, { name }, { upsert: true })',
    '}',
    'export async function byName(name: string) {',
    '  const client = await clientPromise',
    '  return client.db().collection(name).find().toArray()',
    '}',
  ].join('\n'),
  'app/api/stats/route.ts': [
    "import clientPromise from '../../../lib/mongodb'",
    'export async function GET() {',
    '  const client = await clientPromise',
    '  const db = client.db()',
    "  const stats = await db.collection('stats').find({ day: { $gte: 1 } }).sort({ day: -1 }).toArray()",
    "  const users = await db.collection('users').countDocuments()",
    '  return Response.json({ stats, users })',
    '}',
    'export async function POST(request: Request) {',
    '  const body = await request.json()',
    '  const client = await clientPromise',
    "  await client.db().collection('stats').insertOne({ day: body.day, visits: 1 })",
    '  return Response.json({ ok: true })',
    '}',
  ].join('\n'),
}

type Row = [name: string, type: string, list: boolean, optional: boolean]
const id: Row = ['_id', 'ObjectId', false, false]
const stamps: Row[] = [['createdAt', 'Date', false, true], ['updatedAt', 'Date', false, true]]
const key = {
  models: [
    { name: 'AuditLog', noSchema: undefined, fields: [id, ['action', 'String', false, false], ...stamps] },
    { name: 'Post', noSchema: undefined, fields: [id, ['title', 'String', false, false], ['author', 'ObjectId', false, true], ['meta.views', 'Number', false, true],
      ['comments.body', 'String', true, true], ['comments.at', 'Date', true, true], ['published', 'Boolean', false, true], ...stamps] },
    { name: 'Tag', noSchema: undefined, fields: [id, ['name', 'String', false, true]] },
    { name: 'User', noSchema: undefined, fields: [id, ['email', 'String', false, false], ['name', 'String', false, true]] },
    { name: 'stats', noSchema: true, fields: [id, ['day', 'unknown', false, true], ['visits', 'unknown', false, true]] },
  ],
  relations: [['Post', 'author', 'User']],
  features: {
    createPost: { reads: ['User'], writes: ['Post.create'], unknowns: [] },
    listPosts: { reads: ['Post', 'User'], writes: [], unknowns: [] },
    publish: { reads: [], writes: ['Post.update'], unknowns: [] },
    removeUser: { reads: ['User'], writes: ['Post.delete', 'User.delete'], unknowns: [] },
    renameUser: { reads: ['User'], writes: ['AuditLog.create?', 'User.update?'], unknowns: [] },
    addTag: { reads: [], writes: ['Tag.upsert'], unknowns: [] },
    byName: { reads: [], writes: [], unknowns: ['Cannot resolve the MongoDB collection'] },
    GET: { reads: ['User', 'stats'], writes: [], unknowns: [] },
    POST: { reads: [], writes: ['stats.create'], unknowns: [] },
  } as Record<string, { reads: string[]; writes: string[]; unknowns: string[] }>,
}

test('the fixture app matches its answer key', async () => {
  const facts = await scan(blog)
  expect(facts.models.map(model => ({ name: model.name, noSchema: model.noSchema, fields: model.fields.map(field => [field.name, field.type, field.list, field.optional]) }))).toEqual(key.models)
  expect(facts.models.every(model => model.store === 'mongodb')).toBe(true)
  expect(facts.declaredRelations.map(item => [item.from, item.field, item.to])).toEqual(key.relations)
  const found = Object.fromEntries(facts.features.map(feature => [feature.name, {
    reads: [...feature.reads].sort(),
    writes: feature.writes.map(item => item.model + '.' + item.op + (item.conditional ? '?' : '')),
    unknowns: feature.unknowns.map(item => item.reason),
  }]))
  expect(found).toEqual(key.features)
  expect(facts.features.find(item => item.name === 'removeUser')!.nodes.filter(node => node.kind === 'transaction')).toHaveLength(1)
})

test('the fixture app scans the same on one worker and on three', async () => {
  const root = fixture(blog)
  const one = await scanProject(root, undefined, false, { workers: 1 })
  const three = await scanProject(root, undefined, false, { workers: 3 })
  expect(JSON.stringify(three)).toBe(JSON.stringify(one))
})
