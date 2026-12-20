import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { clientPromise } from './mongodb-fixtures.js'

// The deferred minors from the MongoDB reader review, one test each.

async function scan(source: Record<string, string>) {
  const facts = await scanProject(fixture({ 'package.json': JSON.stringify({ dependencies: { next: '15', mongodb: '6', mongoose: '8' } }), ...source }), undefined, false, { workers: 1 })
  const get = (name: string) => facts.features.find(item => item.name === name)!
  return {
    facts,
    get,
    names: facts.models.map(item => item.name),
    messages: facts.diagnostics.map(item => item.message),
    reads: (name: string) => get(name).nodes.filter(node => node.kind === 'read').map(node => node.model + '.' + node.op),
    writes: (name: string) => get(name).writes.map(item => item.model + '.' + item.op),
    reasons: (name: string) => get(name).unknowns.map(item => item.reason),
  }
}

const userModel = "import mongoose from 'mongoose'\nconst UserSchema = new mongoose.Schema({ email: String })\nexport default mongoose.models.User || mongoose.model('User', UserSchema)\n"

test('two Mongoose models on one collection: a diagnostic names both, and driver access to it is an unknown, not the last model', async () => {
  const { messages, reads, writes, reasons, facts } = await scan({
    'lib/mongodb.ts': clientPromise,
    'models/Admin.ts': "import { Schema, model } from 'mongoose'\nexport default model('Admin', new Schema({ role: String }), 'people')\n",
    'models/Member.ts': "import { Schema, model } from 'mongoose'\nexport default model('Member', new Schema({ plan: String }, { collection: 'people' }))\n",
    'app/actions.ts': "'use server'\nimport clientPromise from '../lib/mongodb'\nimport Member from '../models/Member'\n" +
      "export async function listed() { return (await clientPromise).db().collection('people').find({}).toArray() }\n" +
      "export async function added() { await (await clientPromise).db().collection('people').insertOne({ role: 'a' }) }\n" +
      "export async function members() { return Member.find().lean() }\n",
  })
  const shared = facts.diagnostics.find(item => item.message.includes('people'))
  expect(shared?.message).toBe('The MongoDB collection people is stored by two Mongoose models, Admin and Member. Pabalu draws no edge for driver calls on it.')
  expect(shared?.file).toMatch(/models\/Member\.ts$/)
  expect(messages.filter(message => message.includes('people'))).toHaveLength(1)
  expect(reads('listed')).toEqual([])
  expect(writes('added')).toEqual([])
  const reason = 'The MongoDB collection people is stored by two Mongoose models, Admin and Member'
  expect(reasons('listed')).toContain(reason)
  expect(reasons('added')).toContain(reason)
  // The models themselves still resolve.
  expect(reads('members')).toEqual(['Member.findMany'])
  expect(reasons('members')).toEqual([])
})

test('a query awaited twice runs once', async () => {
  const { get, reads, writes, reasons } = await scan({
    'models/User.ts': userModel,
    'app/actions.ts': "'use server'\nimport User from '../models/User'\n" +
      "export async function twice() { const q = User.find(); const a = await q; const b = await q; return [a, b] }\n" +
      "export async function execTwice() { const q = User.findOne({}); await q.exec(); return q.exec() }\n" +
      "export async function writeTwice() { const q = User.deleteMany({}); await q; await q }\n" +
      "export async function branches(x: boolean) { const q = User.find(); if (x) return await q; return await q }\n" +
      "export async function separate() { await User.find(); await User.find() }\n",
  })
  expect(reads('twice')).toEqual(['User.findMany'])
  expect(reads('execTwice')).toEqual(['User.findUnique'])
  expect(get('writeTwice').nodes.filter(node => node.kind === 'write')).toHaveLength(1)
  expect(writes('writeTwice')).toEqual(['User.delete'])
  // Each branch runs the query once.
  expect(reads('branches')).toEqual(['User.findMany', 'User.findMany'])
  // Two queries are two reads.
  expect(reads('separate')).toEqual(['User.findMany', 'User.findMany'])
  for (const name of ['twice', 'execTwice', 'writeTwice', 'branches', 'separate']) expect(reasons(name)).toEqual([])
})

test('??=, ||= and &&= count as handle assignments', async () => {
  const { names } = await scan({
    'lib/nullish.ts': "import { MongoClient } from 'mongodb'\nlet client: MongoClient | undefined\n" +
      "export function nullish() { client ??= new MongoClient(process.env.URI!); return client.db().collection('alpha') }\n",
    'lib/or.ts': "import { MongoClient } from 'mongodb'\nconst g = globalThis as typeof globalThis & { _mongo?: Promise<MongoClient> }\n" +
      "export async function or() { g._mongo ||= new MongoClient(process.env.URI!).connect(); return (await g._mongo).db().collection('beta') }\n",
    'lib/and.ts': "import { MongoClient } from 'mongodb'\nlet client = new MongoClient(process.env.URI!)\n" +
      "export function and() { client &&= new MongoClient(process.env.URI!); return client.db().collection('gamma') }\n",
    'lib/not.ts': "import { MongoClient } from 'mongodb'\nimport { other } from 'somewhere'\nlet client: MongoClient | undefined\n" +
      "export function not() { client ??= other(); return client.db().collection('delta') }\n",
  })
  expect(names).toContain('alpha')
  expect(names).toContain('beta')
  expect(names).toContain('gamma')
  // A compound assignment of something that is not a handle still makes the variable untrusted.
  expect(names).not.toContain('delta')
})

test('the redirect check still runs on a tail return that also returns a query', async () => {
  const { get } = await scan({
    'models/User.ts': "import mongoose from 'mongoose'\nimport { redirect } from 'next/navigation'\n" +
      "const UserSchema = new mongoose.Schema({ email: String })\n" +
      // The hook's redirect is not its last statement, so its own body can't count as a redirecting tail.
      "UserSchema.pre('find', function () { redirect('/login'); return })\n" +
      "export default mongoose.models.User || mongoose.model('User', UserSchema)\n",
    'app/actions.ts': "'use server'\nimport User from '../models/User'\nimport { redirect } from 'next/navigation'\n" +
      "export async function mixed(x: boolean) { await User.create({ email: 'a' }); return x ? User.find() : redirect('/done') }\n",
  })
  // Every path ends in a redirect (the find hook redirects, as does the other branch), so the create is unconditional.
  expect(get('mixed').writes).toEqual([{ model: 'User', op: 'create', conditional: false }])
})

test('a hook fired after the action returned is never taken for the action\'s last statement', async () => {
  // The action ends in a throw, so it has no redirecting last statement; its early `return User.find()` runs the hook after it returned.
  const action = "'use server'\nimport User from '../models/User'\n" +
    "export async function act(x: boolean) { await User.create({ email: 'a' }); if (x) return User.find(); throw new Error('no') }\n"
  const user = (hook: string) => "import mongoose from 'mongoose'\nimport { redirect } from 'next/navigation'\n" +
    `const UserSchema = new mongoose.Schema({ email: String })\n${hook}\n` +
    "export default mongoose.models.User || mongoose.model('User', UserSchema)\n"
  const forms = [
    "UserSchema.pre('find', function () { redirect('/login') })",
    "UserSchema.pre('find', function () { redirect('/login'); return })",
    "UserSchema.post('find', function () { redirect('/login') })",
  ]
  for (const hook of forms) {
    const { get } = await scan({ 'models/User.ts': user(hook), 'app/actions.ts': action })
    // Whether the hook's redirect is its last statement must not matter: the action has no redirecting tail of its own.
    expect(get('act').writes, hook).toEqual([{ model: 'User', op: 'create', conditional: true }])
  }
})

// Leftovers from the Express validation.

test('findOneAndDelete and findOneAndRemove (and ById) read the document as well as delete it, on a model and on the driver', async () => {
  const { reads, writes } = await scan({
    'lib/mongodb.ts': clientPromise,
    'models/User.ts': userModel,
    'app/actions.ts': "'use server'\nimport clientPromise from '../lib/mongodb'\nimport User from '../models/User'\n" +
      "export async function a() { return User.findOneAndDelete({ email: 'x' }) }\n" +
      "export async function b() { return User.findOneAndRemove({ email: 'x' }).exec() }\n" +
      "export async function c(id: string) { return await User.findByIdAndDelete(id) }\n" +
      "export async function d(id: string) { return await User.findByIdAndRemove(id) }\n" +
      "export async function e() { return (await clientPromise).db().collection('users').findOneAndDelete({ email: 'x' }) }\n" +
      "export async function f() { await User.deleteOne({ email: 'x' }) }\n",
  })
  for (const name of ['a', 'b', 'c', 'd', 'e']) {
    expect(reads(name), name).toEqual(['User.findUnique'])
    expect(writes(name), name).toEqual(['User.delete'])
  }
  expect(reads('f')).toEqual([])
  expect(writes('f')).toEqual(['User.delete'])
})

test('a CommonJS require of mongoose adds no unknown the ES import does not', async () => {
  const app = async (model: string) => {
    const facts = await scanProject(fixture({
      'package.json': JSON.stringify({ dependencies: { express: '4.21.0', mongoose: '8' } }),
      'models/user.js': model,
      'app.js': "const express = require('express')\nconst User = require('./models/user')\nconst app = express()\napp.get('/users', async (req, res) => res.json(await User.find()))\n",
    }), undefined, false, { workers: 1 })
    const feature = facts.features.find(item => item.route === '/users')!
    return { models: facts.models.map(item => item.name), reads: feature.nodes.filter(node => node.kind === 'read').map(node => node.model), reasons: feature.unknowns.map(item => item.reason) }
  }
  const esm = await app("import mongoose from 'mongoose'\nimport { Schema } from 'mongoose'\nconst UserSchema = new Schema({ email: String })\nexport default mongoose.model('User', UserSchema)\n")
  const cjs = await app("const mongoose = require('mongoose')\nconst { Schema } = require('mongoose')\nconst UserSchema = new Schema({ email: String })\nmodule.exports = mongoose.model('User', UserSchema)\n")
  expect(esm.reasons).toEqual([])
  expect(cjs.models).toEqual(esm.models)
  expect(cjs.reads).toEqual(['User'])
  expect(cjs.reasons).toEqual(esm.reasons)
})
