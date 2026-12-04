import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { clientPromise } from './mongodb-fixtures.js'

const models = {
  'models/Log.ts': "import { Schema, model } from 'mongoose'\nexport default model('Log', new Schema({ text: String }))\n",
  'models/Post.ts': "import { Schema, model } from 'mongoose'\nexport default model('Post', new Schema({ title: String }))\n",
  'models/AuditLog.ts': "import { Schema, model } from 'mongoose'\nexport default model('AuditLog', new Schema({ text: String }))\n",
}
const user = (hooks: string) => "import { Schema, model } from 'mongoose'\nimport Log from './Log'\nimport AuditLog from './AuditLog'\nimport Post from './Post'\n" +
  "const UserSchema = new Schema({ email: String })\n" + hooks + "\nexport default model('User', UserSchema)\n"

async function features(hooks: string, body: string) {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { next: '15', mongoose: '8', mongodb: '6' } }),
    ...models, 'models/User.ts': user(hooks), 'lib/mongodb.ts': clientPromise,
    'app/actions.ts': "'use server'\nimport mongoose from 'mongoose'\nimport User from '../models/User'\nimport Post from '../models/Post'\nimport clientPromise from '../lib/mongodb'\n" + body,
  }), undefined, false, { workers: 1 })
  const get = (name: string) => facts.features.find(item => item.name === name)!
  return {
    get,
    effects: (name: string) => get(name).nodes.filter(node => node.kind === 'read' || node.kind === 'write').map(node => node.model + '.' + node.op),
    writes: (name: string) => get(name).writes.map(item => item.model + '.' + item.op + (item.conditional ? '?' : '')),
    reasons: (name: string) => get(name).unknowns.map(item => item.reason),
  }
}

test('transactions hold their reads and writes in one step, in each style', async () => {
  const { get, effects, reasons } = await features('', [
    "export async function sessioned() { const session = await mongoose.startSession(); await session.withTransaction(async () => { await User.findOne({}).session(session); await Post.create([{ title: 'a' }], { session }) }) }",
    "export async function connection() { await mongoose.connection.transaction(async session => { await User.findOne({}).session(session); await Post.create([{ title: 'a' }], { session }) }) }",
    "export async function driver() { const client = await clientPromise; await client.withSession(s => s.withTransaction(async () => { await client.db().collection('users').findOne({}); await client.db().collection('posts').insertOne({}) })) }",
  ].join('\n'))
  for (const name of ['sessioned', 'connection', 'driver']) {
    expect(get(name).nodes.filter(node => node.kind === 'transaction')).toHaveLength(1)
    expect(effects(name)).toEqual(['User.findUnique', 'Post.create'])
    expect(reasons(name)).toEqual([])
  }
})

test('a pre save hook runs before the save it guards', async () => {
  const { effects, reasons } = await features("UserSchema.pre('save', async function () { await AuditLog.create({ text: 'saved' }) })",
    "export async function signup() { await User.create({ email: 'a' }) }\nexport async function saved() { const u = new User({}); await u.save() }")
  expect(effects('signup')).toEqual(['AuditLog.create', 'User.create'])
  expect(effects('saved')).toEqual(['AuditLog.create', 'User.create'])
  expect(reasons('signup')).toEqual([])
})

test('which call fires which hook follows Mongoose', async () => {
  const hooks = [
    "UserSchema.pre('save', async function () { await AuditLog.create({ text: 'save' }) })",
    "UserSchema.pre('findOneAndUpdate', async function () { await Log.create({ text: 'update' }) })",
    "UserSchema.pre('deleteOne', { document: true, query: false }, async function () { await Post.deleteMany({}) })",
  ].join('\n')
  const { effects } = await features(hooks, [
    "export async function many() { await User.insertMany([{ email: 'a' }]) }",
    "export async function byId(id: string) { await User.findByIdAndUpdate(id, { email: 'b' }) }",
    "export async function removed(id: string) { const u = await User.findById(id); if (u) await u.deleteOne() }",
    "export async function queried() { await User.deleteOne({}) }",
  ].join('\n'))
  expect(effects('many')).toEqual(['User.create'])
  expect(effects('byId')).toEqual(['Log.create', 'User.update'])
  expect(effects('removed')).toEqual(['User.findUnique', 'Post.delete', 'User.delete'])
  expect(effects('queried')).toEqual(['User.delete'])
})

test('a hook write under a condition is conditional', async () => {
  const { writes } = await features("UserSchema.pre('save', async function () { if (this.isModified('email')) await Log.create({ text: 'email' }) })",
    "export async function signup() { await User.create({ email: 'a' }) }")
  expect(writes('signup')).toEqual(['Log.create?', 'User.create'])
})

test('this in a hook is the model: its constructor and other models resolve', async () => {
  const hooks = [
    "UserSchema.pre('save', async function () { await (this.constructor as any).countDocuments({}) })",
    "UserSchema.post('save', async function () { await this.model('Post').deleteMany({}) })",
  ].join('\n')
  const { effects, reasons } = await features(hooks, "export async function signup() { await User.create({ email: 'a' }) }")
  expect(effects('signup')).toEqual(['User.findMany', 'User.create', 'Post.delete'])
  expect(reasons('signup')).toEqual([])
})

test('middleware Pabalu cannot read is an unknown on writes, not reads', async () => {
  const { reasons } = await features("UserSchema.pre(/^find/, function () {})\nUserSchema.pre(['save', process.env.HOOK as any], function () {})",
    "export async function signup() { await User.create({ email: 'a' }) }\nexport async function list() { return User.find().lean() }")
  expect(reasons('signup')).toContain('Mongoose middleware on User may run more effects')
  expect(reasons('list')).toEqual([])
})

test('query middleware on an update runs where the query runs', async () => {
  const { writes } = await features("UserSchema.pre('findOneAndUpdate', async function () { await Log.create({ text: 'update' }) })",
    "export async function later(id: string, x: boolean) { const q = User.findByIdAndUpdate(id, { email: 'b' }); if (x) return; await q }\n" +
    "export async function never(id: string) { User.findByIdAndUpdate(id, { email: 'b' }) }")
  expect(writes('later')).toEqual(['Log.create?', 'User.update?'])
  expect(writes('never')).toEqual([])
})
