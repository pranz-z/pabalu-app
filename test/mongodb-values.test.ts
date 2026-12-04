import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { clientPromise } from './mongodb-fixtures.js'

const user = "import mongoose from 'mongoose'\nconst UserSchema = new mongoose.Schema({ email: String })\nexport default mongoose.models.User || mongoose.model('User', UserSchema)\n"

async function scan(source: Record<string, string>) {
  const facts = await scanProject(fixture({ 'package.json': JSON.stringify({ dependencies: { next: '15', mongoose: '8', mongodb: '6' } }), ...source }), undefined, false, { workers: 1 })
  return (name: string) => facts.features.find(item => item.name === name)!.unknowns.map(item => item.reason).join(' | ')
}

test('a model from the models idiom and a lookup by name are Mongoose models', async () => {
  const reasons = await scan({
    'models/User.ts': user,
    'app/actions.ts': "'use server'\nimport mongoose from 'mongoose'\nimport User from '../models/User'\n" +
      "export async function imported() { return (User as any).custom() }\n" +
      "export async function looked() { return (mongoose.model('User') as any).custom() }\n" +
      "export async function fromModels() { return (mongoose.models.User as any).custom() }\n",
  })
  for (const name of ['imported', 'looked', 'fromModels']) expect(reasons(name)).toContain('Unknown MongoDB method custom')
})

test('a lookup of a name defined twice cannot be resolved', async () => {
  const reasons = await scan({
    'models/User.ts': user,
    'other/User.ts': "import { Schema, model } from 'mongoose'\nexport default model('User', new Schema({ nick: String }))\n",
    'app/actions.ts': "'use server'\nimport mongoose from 'mongoose'\nexport async function looked() { return (mongoose.model('User') as any).custom() }\n",
  })
  expect(reasons('looked')).toContain('Cannot resolve the Mongoose model User')
})

test('the clientPromise handle gives a collection value', async () => {
  const reasons = await scan({
    'lib/mongodb.ts': clientPromise,
    'app/actions.ts': "'use server'\nimport clientPromise from '../lib/mongodb'\nexport async function probe() { const client = await clientPromise; return (client.db().collection('posts') as any).custom() }\n",
  })
  expect(reasons('probe')).toContain('Unknown MongoDB method custom')
})

test('a typed parameter and a look-alike object are not MongoDB values', async () => {
  const reasons = await scan({
    'models/User.ts': user,
    'app/actions.ts': "'use server'\nimport type { Collection } from 'mongodb'\n" +
      "export async function typed(col: Collection) { return (col as any).custom() }\n" +
      "export async function lookalike() { const store = { find: () => 1, custom: () => 2 }; return store.custom() }\n",
  })
  expect(reasons('typed')).not.toContain('MongoDB')
  expect(reasons('lookalike')).not.toContain('MongoDB')
})

test('a model passed to an unknown function may reach database effects', async () => {
  const reasons = await scan({
    'models/User.ts': user,
    'app/actions.ts': "'use server'\nimport { pass } from 'opaque'\nimport User from '../models/User'\nexport async function escape() { pass(User) }\n",
  })
  expect(reasons('escape')).toMatch(/may reach database effects/i)
})
