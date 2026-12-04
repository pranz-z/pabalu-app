import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { clientPromise } from './mongodb-fixtures.js'

const setup = {
  'package.json': JSON.stringify({ dependencies: { next: '15', mongoose: '8', mongodb: '6' } }),
  'models/User.ts': "import mongoose from 'mongoose'\nconst UserSchema = new mongoose.Schema({ email: String })\nexport default mongoose.models.User || mongoose.model('User', UserSchema)\n",
  'models/Post.ts': "import { Schema, model, models } from 'mongoose'\n" +
    "const PostSchema = new Schema({ title: String, owner: { type: Schema.Types.ObjectId, ref: 'User' }, tag: String })\n" +
    "export default models.Post || model('Post', PostSchema)\n",
  'lib/mongodb.ts': clientPromise,
  'lib/admin.ts': "import { getFirestore } from 'firebase-admin/firestore'\nexport const adb = getFirestore()\n",
}
const imports = "'use server'\nimport User from '../models/User'\nimport Post from '../models/Post'\nimport clientPromise from '../lib/mongodb'\nimport { adb } from '../lib/admin'\n" +
  "async function col(name: string) { return (await clientPromise).db().collection(name) }\n"

async function features(body: string) {
  const facts = await scanProject(fixture({ ...setup, 'app/actions.ts': imports + body }), undefined, false, { workers: 1 })
  const get = (name: string) => facts.features.find(item => item.name === name)!
  return {
    facts,
    get,
    reads: (name: string) => get(name).nodes.filter(node => node.kind === 'read').map(node => node.model + '.' + node.op),
    writes: (name: string) => get(name).writes.map(item => item.model + '.' + item.op),
    reasons: (name: string) => get(name).unknowns.map(item => item.reason),
  }
}

test('Mongoose reads each read the model', async () => {
  const methods = ['find', 'findOne', 'findById', 'countDocuments', 'estimatedDocumentCount', 'exists', 'distinct', 'aggregate']
  const { reads, writes, reasons } = await features(methods.map(name => `export async function r_${name}() { return await User.${name}({} as any) }`).join('\n'))
  const one = new Set(['findOne', 'findById', 'exists'])
  for (const name of methods) {
    expect(reads('r_' + name)).toEqual([one.has(name) ? 'User.findUnique' : 'User.findMany'])
    expect(writes('r_' + name)).toEqual([])
    expect(reasons('r_' + name)).toEqual([])
  }
})

test('populate reads the model the ref names; a field with no ref cannot be resolved', async () => {
  const { reads, reasons } = await features([
    "export async function populated() { return Post.find().populate('owner').lean() }",
    "export async function plain() { return Post.find().populate('tag').lean() }",
  ].join('\n'))
  expect(reads('populated')).toEqual(['Post.findMany', 'User.findMany'])
  expect(reasons('populated')).toEqual([])
  expect(reasons('plain')).toContain('Cannot resolve the populated model')
})

test('aggregate lookups read the joined collection; $out is an unknown', async () => {
  const { reads, reasons } = await features([
    "export async function joined() { return Post.aggregate([{ $match: {} }, { $lookup: { from: 'users', localField: 'owner', foreignField: '_id', as: 'o' } }]) }",
    "export async function out() { return Post.aggregate([{ $out: 'copy' }]) }",
  ].join('\n'))
  expect(reads('joined')).toEqual(['Post.findMany', 'User.findMany'])
  expect(reasons('joined')).toEqual([])
  expect(reasons('out')).toContain("Pabalu doesn't follow MongoDB $out and $merge")
})

test('Mongoose writes', async () => {
  const { writes, reasons } = await features([
    "export async function made() { await User.create({ email: 'a' }); await User.insertMany([{ email: 'b' }]) }",
    "export async function fresh() { const user = new User({ email: 'a' }); await user.save() }",
    "export async function loaded(id: string) { const user = await User.findById(id); if (!user) return; user.email = 'b'; await user.save() }",
    "export async function given(user: { save(): Promise<void> }) { await user.save() }",
    "export async function hydrated(raw: object) { await User.hydrate(raw).save() }",
    "export async function changed(id: string) { await User.updateOne({}, { email: 'a' }); await User.updateMany({}, {}); await User.findOneAndUpdate({}, {}); await User.findByIdAndUpdate(id, {}); await User.replaceOne({}, {}); await User.findOneAndReplace({}, {}) }",
    "export async function upserted() { await User.updateOne({}, { email: 'a' }, { upsert: true }) }",
    "export async function removed(id: string) { await User.deleteOne({}); await User.deleteMany({}); await User.findOneAndDelete({}); await User.findByIdAndDelete(id) }",
    "export async function bulk() { await User.bulkWrite([{ insertOne: { document: {} } }, { updateOne: { filter: {}, update: {} } }, { deleteMany: { filter: {} } }]) }",
  ].join('\n'))
  expect(writes('made')).toEqual(['User.create'])
  expect(writes('fresh')).toEqual(['User.create'])
  expect(writes('loaded')).toEqual(['User.update'])
  expect(writes('given')).toEqual([])
  expect(writes('hydrated')).toEqual(['User.upsert'])
  expect(writes('changed')).toEqual(['User.update'])
  expect(writes('upserted')).toEqual(['User.upsert'])
  expect(writes('removed')).toEqual(['User.delete'])
  expect(writes('bulk')).toEqual(['User.create', 'User.update', 'User.delete'])
  for (const name of ['made', 'fresh', 'loaded', 'hydrated', 'changed', 'upserted', 'removed', 'bulk']) expect(reasons(name)).toEqual([])
})

test('driver reads and writes', async () => {
  const { reads, writes, reasons } = await features([
    "export async function listed() { return (await col('posts')).find({}).sort({ at: -1 }).limit(5).toArray() }",
    "export async function first() { return (await col('posts')).find({}).next() }",
    "export async function looped() { for await (const d of (await col('posts')).find()) console.log(d) }",
    "export async function single() { const c = await col('posts'); await c.findOne({}); await c.countDocuments(); await c.distinct('title') }",
    "export async function inserted() { const c = await col('posts'); await c.insertOne({ title: 'a' }); await c.insertMany([]) }",
    "export async function changed() { await (await col('posts')).updateOne({}, { $set: { title: 'b' } }) }",
    "export async function upserted() { await (await col('posts')).updateOne({}, { $set: { title: 'b' } }, { upsert: true }) }",
    "export async function removed() { await (await col('posts')).deleteMany({}) }",
  ].join('\n'))
  expect(reads('listed')).toEqual(['Post.findMany'])
  expect(reads('first')).toEqual(['Post.findMany'])
  expect(reads('looped')).toEqual(['Post.findMany'])
  expect(reads('single')).toEqual(['Post.findUnique', 'Post.findMany', 'Post.findMany'])
  expect(writes('inserted')).toEqual(['Post.create'])
  expect(writes('changed')).toEqual(['Post.update'])
  expect(writes('upserted')).toEqual(['Post.upsert'])
  expect(writes('removed')).toEqual(['Post.delete'])
  for (const name of ['listed', 'first', 'looped', 'single', 'inserted', 'changed', 'upserted', 'removed']) expect(reasons(name)).toEqual([])
})

test('the clientPromise handler reads posts, and a driver write to users is a User write', async () => {
  const { reads, writes, reasons } = await features([
    "export async function handler() { const client = await clientPromise; return client.db().collection('posts').find({}).toArray() }",
    "export async function signup() { const client = await clientPromise; await client.db().collection('users').insertOne({ email: 'a' }) }",
  ].join('\n'))
  expect(reads('handler')).toEqual(['Post.findMany'])
  expect(reasons('handler')).toEqual([])
  expect(writes('signup')).toEqual(['User.create'])
  expect(reasons('signup')).toEqual([])
})

test('a query or cursor never run records nothing; a returned or exec-ed query runs', async () => {
  const { get, reads, writes, reasons } = await features([
    "export async function idle() { const q = User.find({}); void q }",
    "export async function cursor() { const c = (await col('posts')).find(); void c }",
    "export async function returned() { return User.find().lean() }",
    "export async function executed() { await User.find().exec() }",
    "export async function chained() { return User.find().then(list => list.length) }",
    "export async function together() { const [a, b] = await Promise.all([User.countDocuments(), Post.countDocuments()]); return a + b }",
  ].join('\n'))
  expect(writes('idle')).toEqual([])
  expect(reads('idle')).toEqual([])
  expect(reads('cursor')).toEqual([])
  expect(reads('returned')).toEqual(['User.findMany'])
  expect(reads('executed')).toEqual(['User.findMany'])
  expect(reads('chained')).toEqual(['User.findMany'])
  expect(reads('together')).toEqual(['User.findMany', 'Post.findMany'])
  for (const name of ['idle', 'cursor', 'returned', 'executed', 'chained', 'together']) expect(reasons(name)).toEqual([])
})

test('a write inside a branch is conditional', async () => {
  const { get } = await features("export async function maybe(x: boolean) { if (x) await User.create({ email: 'a' }) }")
  expect(get('maybe').writes).toEqual([{ model: 'User', op: 'create', conditional: true }])
})

test('look-alikes and Firestore in the same app draw no MongoDB edge', async () => {
  const { facts, reads, writes } = await features([
    "export async function lookalike() { const store = { find: () => 1, create: () => 2, save: () => 3 }; store.find(); store.create(); store.save() }",
    "export async function orders() { return adb.collection('orders').get() }",
  ].join('\n'))
  expect(reads('lookalike')).toEqual([])
  expect(writes('lookalike')).toEqual([])
  expect(reads('orders')).toEqual(['orders.findMany'])
  expect(facts.models.filter(model => model.store === 'mongodb').map(model => model.name).sort()).toEqual(['Post', 'User'])
})

test('change streams, admin calls and collections found only while tracing are unknowns', async () => {
  const { reasons, writes } = await features([
    "export async function watched() { (await col('posts')).watch() }",
    "export async function indexed() { await (await col('posts')).createIndex({ title: 1 }) }",
    "export async function traced() { await (await col('events')).insertOne({}) }",
  ].join('\n'))
  expect(reasons('watched')).toContain("Pabalu doesn't follow MongoDB change streams")
  expect(reasons('indexed')).toContain("Pabalu doesn't follow MongoDB collection admin calls")
  expect(reasons('traced')).toContain('Pabalu found the collection events only while tracing')
  expect(writes('traced')).toEqual([])
})

test('an aggregation pipeline built with push still gives its lookups and $out', async () => {
  const { reads, reasons } = await features([
    "export async function pushed(near: boolean) { const steps: any[] = []; if (near) steps.push({ $lookup: { from: 'users', localField: 'owner', foreignField: '_id', as: 'o' } }); steps.push({ $sort: { at: -1 } }); return Post.aggregate(steps) }",
    "export async function copied() { const steps: any[] = [{ $match: {} }]; steps.push({ $out: 'copy' }); return Post.aggregate(steps) }",
  ].join('\n'))
  expect(reads('pushed')).toEqual(['Post.findMany', 'User.findMany'])
  expect(reasons('pushed')).toEqual([])
  expect(reasons('copied')).toContain("Pabalu doesn't follow MongoDB $out and $merge")
})

test('a Mongoose update or delete runs where it is awaited or exec-ed, not where it is built', async () => {
  const { get, writes, reasons } = await features([
    "export async function later(x: boolean) { const q = User.updateMany({}, { email: 'a' }); if (x) return; await q.exec() }",
    "export async function never() { User.deleteMany({}) }",
    "export async function awaitedLater(x: boolean) { const q = User.deleteMany({}); if (x) await q }",
    "export async function returnedWrite(id: string) { return User.findByIdAndUpdate(id, { email: 'a' }) }",
    "export async function together() { await Promise.all([User.deleteOne({}), Post.updateOne({}, {}, { upsert: true })]) }",
  ].join('\n'))
  expect(get('later').writes).toEqual([{ model: 'User', op: 'update', conditional: true }])
  expect(writes('never')).toEqual([])
  expect(get('awaitedLater').writes).toEqual([{ model: 'User', op: 'delete', conditional: true }])
  expect(writes('returnedWrite')).toEqual(['User.update'])
  expect(writes('together')).toEqual(['User.delete', 'Post.upsert'])
  for (const name of ['later', 'never', 'awaitedLater', 'returnedWrite', 'together']) expect(reasons(name)).toEqual([])
})

test('a document updateOne or deleteOne runs where it is awaited, not where it is built', async () => {
  const { get, writes } = await features([
    "export async function docLater(id: string, x: boolean) { const u = await User.findById(id); if (!u) return; const q = u.deleteOne(); if (x) await q }",
    "export async function docNever(id: string) { const u = await User.findById(id); if (u) u.updateOne({ email: 'a' }) }",
  ].join('\n'))
  expect(get('docLater').writes).toEqual([{ model: 'User', op: 'delete', conditional: true }])
  expect(writes('docNever')).toEqual([])
})

test('a model looked up by a runtime name in a callback the walk does not follow is still flagged', async () => {
  const { reasons } = await features([
    "import mongoose from 'mongoose'",
    "export async function dyn(name: string) { setTimeout(() => { mongoose.model(name).deleteMany({}) }, 1) }",
    "export async function dynModels(name: string) { setTimeout(() => { mongoose.models[name].deleteMany({}) }, 1) }",
  ].join('\n'))
  expect(reasons('dyn').length).toBeGreaterThan(0)
  expect(reasons('dynModels').length).toBeGreaterThan(0)
})
