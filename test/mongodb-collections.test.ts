import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { clientPromise } from './mongodb-fixtures.js'

async function scan(source: Record<string, string>) {
  const facts = await scanProject(fixture({ 'package.json': JSON.stringify({ dependencies: { next: '15', mongodb: '6', mongoose: '8' } }), ...source }), undefined, false, { workers: 1 })
  const model = (name: string) => facts.models.find(item => item.name === name)
  return { facts, model, names: facts.models.map(item => item.name), messages: facts.diagnostics.map(item => item.message) }
}

test('the clientPromise file gives the route handler collection and its fields', async () => {
  const { model } = await scan({
    'lib/mongodb.ts': clientPromise,
    'app/api/posts/route.ts': "import clientPromise from '../../../lib/mongodb'\nexport async function GET() {\n  const client = await clientPromise\n  const posts = await client.db('blog').collection('posts').find({ published: true }).toArray()\n  return Response.json(posts)\n}\nexport async function POST() {\n  const db = (await clientPromise).db()\n  await db.collection('posts').insertOne({ title: 'a', published: false })\n  return Response.json({})\n}\n",
  })
  const posts = model('posts')!
  expect(posts).toMatchObject({ store: 'mongodb', kind: 'model' })
  expect(posts.fields.map(field => [field.name, field.type, field.optional, field.seen ?? null, !!field.key])).toEqual([
    ['_id', 'ObjectId', false, null, true],
    ['published', 'unknown', true, 'code', false],
    ['title', 'unknown', true, 'code', false],
  ])
})

test('a connectToDatabase helper returning { client, db } gives its collections', async () => {
  const { names } = await scan({
    'lib/db.ts': "import { MongoClient, Db } from 'mongodb'\nlet cached: Db | undefined\nexport async function connectToDatabase() {\n  const client = await MongoClient.connect(process.env.URI!)\n  const db = client.db('shop')\n  return { client, db }\n}\n",
    'app/actions.ts': "'use server'\nimport { connectToDatabase } from '../lib/db'\nexport async function list() { const { db } = await connectToDatabase(); return db.collection('orders').find({}).toArray() }\n",
  })
  expect(names).toContain('orders')
})

test('a variable that is not always a handle is not trusted', async () => {
  const { names } = await scan({
    'lib/db.ts': "import { MongoClient } from 'mongodb'\nimport { other } from 'somewhere'\nlet db = new MongoClient('x').db()\nif (Math.random()) db = other()\nexport const found = db.collection('ghosts')\n",
  })
  expect(names).not.toContain('ghosts')
})

test('a Mongoose model and a driver collection of the same data are one model', async () => {
  const { names, model, facts } = await scan({
    'models/User.ts': "import mongoose from 'mongoose'\nconst UserSchema = new mongoose.Schema({ email: String })\nexport default mongoose.models.User || mongoose.model('User', UserSchema)\n",
    'lib/mongodb.ts': clientPromise,
    'app/api/users/route.ts': "import clientPromise from '../../../lib/mongodb'\nexport async function POST() { await (await clientPromise).db().collection('users').insertOne({ email: 'a', extra: 1 }); return Response.json({}) }\n",
  })
  expect(names).toEqual(['User'])
  expect(model('User')!.fields.map(field => field.name)).toEqual(['_id', 'email'])
  expect(facts.models[0].store).toBe('mongodb')
})

test('Mongoose connection collections are listed', async () => {
  const { names } = await scan({
    'lib/log.ts': "import mongoose from 'mongoose'\nexport const a = mongoose.connection.collection('logs')\nexport const b = mongoose.connection.db.collection('events')\n",
  })
  expect(names).toEqual(['logs', 'events'])
})

test('Firestore collections in the same project are not MongoDB collections', async () => {
  const { model } = await scan({
    'lib/admin.ts': "import { getFirestore } from 'firebase-admin/firestore'\nexport const adb = getFirestore()\nexport const orders = adb.collection('orders')\n",
    'lib/mongo.ts': "import mongoose from 'mongoose'\nexport const logs = mongoose.connection.collection('logs')\n",
  })
  expect(model('orders')?.store).toBe('firestore')
  expect(model('logs')?.store).toBe('mongodb')
})

test('a name another reader uses gets a MongoDB suffix', async () => {
  const { names, messages } = await scan({
    'prisma/schema.prisma': 'model User {\n id String @id\n}',
    'models/User.ts': "import { Schema, model } from 'mongoose'\nexport default model('User', new Schema({ a: String }))\n",
  })
  expect(names).toEqual(['User', 'User (MongoDB)'])
  expect(messages.join(' | ')).toContain('shown as User (MongoDB)')
})

test('relations come from refs, and a ref to no model is a diagnostic', async () => {
  const { facts, messages } = await scan({
    'models/a.ts': "import { Schema, model } from 'mongoose'\nexport const User = model('User', new Schema({ name: String }))\nexport const Post = model('Post', new Schema({ author: { type: Schema.Types.ObjectId, ref: 'User' }, tag: { type: Schema.Types.ObjectId, ref: 'Tag' } }))\n",
  })
  expect(facts.declaredRelations.map(item => [item.from, item.field, item.to])).toEqual([['Post', 'author', 'User']])
  expect(messages.join(' | ')).toContain('Tag')
})

test('models come first in file order, then driver collections by first use', async () => {
  const { names } = await scan({
    'models/b.ts': "import { Schema, model } from 'mongoose'\nexport default model('Beta', new Schema({}))\n",
    'models/a.ts': "import { Schema, model } from 'mongoose'\nexport default model('Alpha', new Schema({}))\n",
    'lib/x.ts': "import mongoose from 'mongoose'\nexport const z = mongoose.connection.collection('zeta')\nexport const y = mongoose.connection.collection('eta')\n",
  })
  expect(names).toEqual(['Alpha', 'Beta', 'zeta', 'eta'])
})

test('the clientPromise file with a let alias of global, as MongoDB\'s Next.js example writes it, gives its collection', async () => {
  const letAlias = clientPromise.replace('const globalWithMongo = global', 'let globalWithMongo = global').replace('let client: MongoClient', 'let client')
  expect(letAlias).toContain('let globalWithMongo = global')
  const { names } = await scan({
    'lib/mongodb.ts': letAlias,
    'lib/actions.ts': "'use server'\nimport clientPromise from './mongodb'\nexport async function list() { const client = await clientPromise; return client.db().collection('notes').find().toArray() }\n",
  })
  expect(names).toEqual(['notes'])
})

test('a let alias of global that is reassigned to something else is not trusted', async () => {
  const changed = clientPromise.replace('const globalWithMongo = global', 'let globalWithMongo = global')
    .replace('  if (!globalWithMongo._mongoClientPromise) {', '  if (process.env.SWAP) globalWithMongo = {} as any\n  if (!globalWithMongo._mongoClientPromise) {')
  expect(changed).toContain('globalWithMongo = {} as any')
  const { names } = await scan({
    'lib/mongodb.ts': changed,
    'lib/actions.ts': "'use server'\nimport clientPromise from './mongodb'\nexport async function list() { const client = await clientPromise; return client.db().collection('notes').find().toArray() }\n",
  })
  expect(names).toEqual([])
})
