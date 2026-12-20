import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { clientPromise } from './mongodb-fixtures.js'

// MongoDB collections in the schema hashes, so "what changed since the last scan" sees Mongoose schema changes.

const manifest = JSON.stringify({ dependencies: { next: '15', mongodb: '6', mongoose: '8' } })
const scan = (files: Record<string, string>) => scanProject(fixture({ 'package.json': manifest, ...files }), undefined, false, { workers: 1 })
type Facts = Awaited<ReturnType<typeof scan>>
const hash = (facts: Facts, name: string) => facts.symbolHashes[facts.features.find(feature => feature.name === name)!.id]
const modelHash = (facts: Facts, name: string) => {
  const model = facts.models.find(item => item.name === name)!
  return facts.symbolHashes[model.file + '#' + model.name]
}

// The schema sits in its own file, which the action never imports: it finds the model by name.
const schema = (fields: string) => `import { Schema } from 'mongoose'\nexport const UserSchema = new Schema({ ${fields} })\n`
const app = (fields: string) => ({
  'models/userSchema.ts': schema(fields),
  'models/User.ts': "import mongoose from 'mongoose'\nimport { UserSchema } from './userSchema'\nmongoose.model('User', UserSchema)\n",
  'lib/mongodb.ts': clientPromise,
  'app/actions.ts': "'use server'\nimport mongoose from 'mongoose'\nimport clientPromise from '../lib/mongodb'\n" +
    "export async function list() { return mongoose.models.User.find().lean() }\n" +
    "export async function recent() { return (await clientPromise).db().collection('logs').find({ level: 1 }).toArray() }\n" +
    'export async function other() { return 1 }\n',
})

test('Mongoose models and driver collections have schema hashes that follow their fields, not their lines', async () => {
  const before = await scan(app('email: String'))
  const after = await scan(app('email: String, name: String'))
  const moved = await scan(app('\n\n  email: String'))
  const retyped = await scan(app('email: Number'))
  expect(modelHash(before, 'User')).toEqual(expect.any(String))
  expect(modelHash(before, 'logs')).toEqual(expect.any(String))
  expect(modelHash(after, 'User')).not.toBe(modelHash(before, 'User'))
  expect(modelHash(retyped, 'User')).not.toBe(modelHash(before, 'User'))
  expect(modelHash(moved, 'User')).toBe(modelHash(before, 'User'))
  expect(modelHash(after, 'logs')).toBe(modelHash(before, 'logs'))
})

test('a feature that uses MongoDB changes its hash when a Mongoose schema file changes; one that does not keeps it', async () => {
  const before = await scan(app('email: String'))
  const after = await scan(app('email: String, name: String'))
  expect(hash(after, 'list')).not.toBe(hash(before, 'list'))
  expect(hash(after, 'recent')).not.toBe(hash(before, 'recent'))
  expect(hash(after, 'other')).toBe(hash(before, 'other'))
})
