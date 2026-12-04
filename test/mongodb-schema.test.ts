import { expect, test } from 'vitest'
import type { Diagnostic } from '../src/shared/index.js'
import { compiler } from '../src/engine/project/compiler.js'
import { collectionName } from '../src/engine/mongodb/pluralize.js'
import { readMongoose } from '../src/engine/mongodb/schema.js'

function read(source: Record<string, string>) {
  const files = new Map(Object.entries(source))
  const diagnostics: Diagnostic[] = []
  const result = readMongoose(compiler(files, []), diagnostics)
  const model = (name: string) => result.models.find(item => item.name === name)!
  const fields = (name: string) => model(name).fields.map(field => [field.name, field.type, field.optional, field.list, !!field.key, !!field.foreignKey])
  return { ...result, diagnostics, model, fields }
}

const head = "import mongoose, { Schema, model, models } from 'mongoose'\n"

test('fields, types, arrays, nested objects and schemas, refs and timestamps', () => {
  const { fields, model } = read({
    'models/Item.ts': head + "export const itemSchema = new Schema({ sku: { type: String, required: true }, qty: Number })\n",
    'models/Post.ts': head + "import { itemSchema } from './Item'\n" +
      "const PostSchema = new Schema({ name: { type: String, required: true }, age: Number, tags: [String], owner: { type: Schema.Types.ObjectId, ref: 'User' }, address: { city: String }, items: [itemSchema] }, { timestamps: true })\n" +
      "export default model('Post', PostSchema)\n",
  })
  expect(fields('Post')).toEqual([
    ['_id', 'ObjectId', false, false, true, false],
    ['name', 'String', false, false, false, false],
    ['age', 'Number', true, false, false, false],
    ['tags', 'String', true, true, false, false],
    ['owner', 'ObjectId', true, false, false, true],
    ['address.city', 'String', true, false, false, false],
    ['items.sku', 'String', false, true, false, false],
    ['items.qty', 'Number', true, true, false, false],
    ['createdAt', 'Date', true, false, false, false],
    ['updatedAt', 'Date', true, false, false, false],
  ])
  expect(model('Post').refs).toEqual([['owner', 'User']])
  expect(model('Post').collection).toBe('posts')
})

test('_id: false, custom timestamps, required with a message, string types and unknown types', () => {
  const { fields } = read({
    'models/A.ts': head + "const s = new Schema({ a: { type: 'String', required: [true, 'needed'] }, b: mongoose.Schema.Types.Mixed, c: SomeType }, { _id: false, timestamps: { createdAt: 'made' } })\nexport default model('A', s)\n",
  })
  expect(fields('A')).toEqual([
    ['a', 'String', false, false, false, false],
    ['b', 'Mixed', true, false, false, false],
    ['c', 'unknown', true, false, false, false],
    ['made', 'Date', true, false, false, false],
    ['updatedAt', 'Date', true, false, false, false],
  ])
})

test('collection names follow Mongoose', () => {
  expect(collectionName('User')).toBe('users')
  expect(collectionName('Person')).toBe('people')
  expect(collectionName('Box')).toBe('boxes')
  expect(collectionName('Category')).toBe('categories')
  expect(collectionName('News')).toBe('news')
  const { model } = read({
    'models/M.ts': head + "const s = new Schema({})\nexport const M = model('Member', s, 'members')\nexport const A = model('Account', new Schema({}, { collection: 'accounts' }))\n",
  })
  expect(model('Member').collection).toBe('members')
  expect(model('Account').collection).toBe('accounts')
})

test('the models idiom, imported schemas and a name defined twice', () => {
  const { models, diagnostics, duplicates } = read({
    'models/User.ts': "import mongoose from 'mongoose'\nimport { UserSchema } from './schemas'\nexport default mongoose.models.User || mongoose.model('User', UserSchema)\n",
    'models/schemas.ts': "import { Schema } from 'mongoose'\nexport const UserSchema = new Schema({ email: String })\n",
    'models/Post.ts': head + "export default models.Post ?? model('Post', new Schema({ title: String }))\n",
    'other/User.ts': head + "export default model('User', new Schema({ nick: String }))\n",
  })
  expect(models.map(item => item.name)).toEqual(['Post', 'User'])
  expect(models.find(item => item.name === 'User')!.fields.map(field => field.name)).toEqual(['_id', 'email'])
  expect(diagnostics.map(item => item.message).join(' | ')).toContain('defined twice')
  expect([...duplicates]).toEqual(['User'])
})

test('a schema built by a function gives the model and a diagnostic', () => {
  const { fields, diagnostics } = read({
    'models/U.ts': head + "function build() { return new Schema({ a: String }) }\nexport default model('User', build())\n",
  })
  expect(fields('User')).toEqual([])
  expect(diagnostics.map(item => item.message)).toContain("Pabalu couldn't read every field of the User schema")
})

test('middleware hooks are recorded, and an open name marks the model', () => {
  const { model } = read({
    'models/U.ts': head + "const s = new Schema({ a: String })\n" +
      "s.pre('save', async function () {})\n" +
      "s.post(['deleteOne', 'findOneAndDelete'], function () {})\n" +
      "s.pre('deleteOne', { document: true, query: false }, function () {})\n" +
      "export default model('User', s)\n",
    'models/V.ts': head + "const s = new Schema({ a: String })\ns.pre(/^find/, function () {})\nexport default model('Visit', s)\n",
  })
  expect(model('User').hooks.map(hook => [hook.when, hook.name, hook.document, hook.query])).toEqual([
    ['pre', 'save', undefined, undefined],
    ['post', 'deleteOne', undefined, undefined],
    ['post', 'findOneAndDelete', undefined, undefined],
    ['pre', 'deleteOne', true, false],
  ])
  expect(model('User').openHooks).toBe(false)
  expect(model('Visit').openHooks).toBe(true)
})

test('model functions from other packages and look-alike objects give no model', () => {
  const { models } = read({
    'lib/a.ts': "import { model } from 'other-orm'\nconst store = { model: (n: string, s: unknown) => s }\nexport const A = model('A', {})\nexport const B = store.model('B', {})\n",
  })
  expect(models).toEqual([])
})

test('a require of mongoose works like an import', () => {
  const { fields } = read({
    'models/R.js': "const mongoose = require('mongoose')\nconst s = new mongoose.Schema({ title: String })\nmodule.exports = mongoose.model('Recipe', s)\n",
  })
  expect(fields('Recipe').map(item => item[0])).toEqual(['_id', 'title'])
})
