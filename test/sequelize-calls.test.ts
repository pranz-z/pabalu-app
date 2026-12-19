import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const models = {
  'lib/db.ts': [
    "import { Sequelize, DataTypes, Model } from 'sequelize'",
    "export const sequelize = new Sequelize('sqlite::memory:')",
    "export class User extends Model { static async active() { return this.findAll({ where: { active: true } }) } async rename(name: string) { return this.update({ name }) } }",
    "User.init({ name: DataTypes.STRING, active: DataTypes.BOOLEAN }, { sequelize })",
    "export const Post = sequelize.define('Post', { title: DataTypes.STRING })",
    "export const Comment = sequelize.define('Comment', { body: DataTypes.STRING }, { hooks: { afterCreate: () => {} } })",
    "export const Tag = sequelize.define('Tag', { label: DataTypes.STRING }, { defaultScope: { include: [{ all: true }] } })",
    "User.hasMany(Post, { as: 'posts', onDelete: 'CASCADE' })",
    "Post.belongsTo(User, { as: 'author' })",
    "Post.hasMany(Comment, { onDelete: 'CASCADE' })",
    "Post.belongsToMany(User, { through: 'Likes', as: 'likers' })",
  ].join('\n'),
}

async function scan(actions: string[], extra: Record<string, string> = models) {
  const files = { 'package.json': JSON.stringify({ dependencies: { next: '15', sequelize: '6' } }), ...extra, 'app/actions.ts': ["'use server'", "import { sequelize, User, Post, Comment, Tag } from '../lib/db'", ...actions].join('\n') }
  const facts = await scanProject(fixture(files), undefined, false, { workers: 1 })
  const get = (name: string) => facts.features.find(item => item.name === name)!
  return {
    facts,
    reads: (name: string) => [...new Set(get(name).nodes.filter(node => node.kind === 'read').map(node => node.model))].sort(),
    writes: (name: string) => get(name).nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort(),
    reasons: (name: string) => get(name).unknowns.map(item => item.reason),
    causes: (name: string) => get(name).unknowns.map(item => item.cause),
  }
}

test('instances: save, destroy, reload and methods the class declares', async () => {
  const { reads, writes, reasons } = await scan([
    "export async function built() { const u = User.build({ name: 'a' }); await u.save() }",
    "export async function constructed() { const u = new User({ name: 'a' }); await u.save() }",
    "export async function edited(id: number) { const u = await User.findByPk(id); if (!u) return; u.set('name', 'b'); await u.save(); await u.reload() }",
    "export async function removed(id: number) { const u = await User.findOne({ where: { id } }); await u?.destroy() }",
    "export async function custom() { return User.active() }",
    "export async function method(id: number) { const u = await User.findByPk(id); if (u) await u.rename('c') }",
    "export async function counted() { const { rows, count } = await Post.findAndCountAll({ include: ['author'] }); return { rows, count } }",
    "export async function named() { return sequelize.models.Post.count() }",
    "export async function byName() { return sequelize.model('Post').max('id') }",
  ])
  expect(writes('built')).toEqual(['User.create'])
  expect(writes('constructed')).toEqual(['User.create'])
  expect(reads('edited')).toEqual(['User'])
  expect(writes('edited')).toEqual(['User.update'])
  expect(writes('removed')).toEqual(['Comment.delete.cascade', 'Post.delete.cascade', 'User.delete'])
  expect(reads('custom')).toEqual(['User'])
  expect(writes('method')).toEqual(['User.update'])
  expect(reads('counted')).toEqual(['Post', 'User'])
  expect(reads('named')).toEqual(['Post'])
  expect(reads('byName')).toEqual(['Post'])
  for (const name of ['built', 'constructed', 'edited', 'removed', 'custom', 'method', 'counted', 'named', 'byName']) expect(reasons(name), name).toEqual([])
})

test('association accessors', async () => {
  const { reads, writes, reasons } = await scan([
    "export async function list(id: number) { const u = await User.findByPk(id); if (!u) return; return { posts: await u.getPosts(), n: await u.countPosts() } }",
    "export async function author(id: number) { const p = await Post.findByPk(id); if (!p) return; return p.getAuthor() }",
    "export async function write(id: number) { const u = await User.findByPk(id); if (!u) return; await u.createPost({ title: 't' }); await u.addPost(3) }",
    "export async function reassign(id: number) { const p = await Post.findByPk(id); if (p) await p.setAuthor(2) }",
    "export async function likes(id: number) { const p = await Post.findByPk(id); if (p) await p.addLiker(1) }",
    "export async function loaded(id: number) { const u = await User.findByPk(id, { include: [{ model: Post, as: 'posts' }] }); if (!u) return; for (const post of u.posts) await post.destroy() }",
  ])
  expect(reads('list')).toEqual(['Post', 'User'])
  expect(reads('author')).toEqual(['Post', 'User'])
  expect(writes('write')).toEqual(['Post.create', 'Post.update'])
  expect(writes('reassign')).toEqual(['Post.update'])
  expect(writes('loaded')).toEqual(['Comment.delete.cascade', 'Post.delete'])
  for (const name of ['list', 'author', 'write', 'reassign', 'loaded']) expect(reasons(name), name).toEqual([])
  expect(reasons('likes').join(' ')).toContain('through table Likes has no model')
})

test('transactions, bulk writes and upserts', async () => {
  const { writes, reasons } = await scan([
    "export async function managed() { await sequelize.transaction(async t => { await User.create({ name: 'a' }, { transaction: t }); await Post.destroy({ where: {}, transaction: t }) }) }",
    "export async function unmanaged() { const t = await sequelize.transaction(); try { await Post.update({ title: 'x' }, { where: { id: 1 }, transaction: t }); await t.commit() } catch { await t.rollback() } }",
    "export async function bulk() { await Post.bulkCreate([{ title: 'a' }], { updateOnDuplicate: ['title'] }); await User.increment('active', { where: {} }); await Post.upsert({ title: 'b' }) }",
    "export async function finder() { const [u, created] = await User.findOrCreate({ where: { name: 'a' } }); return created }",
  ])
  expect(writes('managed')).toEqual(['Comment.delete.cascade', 'Post.delete', 'User.create'])
  expect(writes('unmanaged')).toEqual(['Post.update'])
  expect(writes('bulk')).toEqual(['Post.upsert', 'Post.upsert', 'User.update'])
  expect(writes('finder')).toEqual(['User.create'])
  for (const name of ['managed', 'unmanaged', 'bulk', 'finder']) expect(reasons(name), name).toEqual([])
})

test('what Pabalu cannot follow is an unknown, not a guess', async () => {
  const { reads, writes, reasons, causes } = await scan([
    "export async function raw() { await sequelize.query('DELETE FROM posts') }",
    "export async function literal() { return Post.findAll({ attributes: [[sequelize.literal('(SELECT 1)'), 'x']] }) }",
    "export async function scoped() { return User.scope('admins').findAll() }",
    "export async function sync() { await sequelize.sync({ alter: true }) }",
    "export async function hooked() { await Comment.create({ body: 'x' }) }",
    "export async function defaultScope() { return Tag.findAll() }",
    "export async function notAssociated() { return Comment.findAll({ include: [User] }) }",
    "export async function badAlias() { return User.findAll({ include: ['nope'] }) }",
    "export async function dynamic(name: string) { return sequelize.models[name].destroy({ where: {} }) }",
    "export async function strange() { return User.someMethod() }",
    "export async function nested() { return User.create({ name: 'a', posts: [] }, { include: [{ model: Post, as: 'posts' }] }) }",
  ])
  expect(causes('raw')).toContain('sequelize.raw-sql')
  expect(causes('literal')).toContain('sequelize.raw-sql')
  expect(reads('scoped')).toEqual(['User'])
  expect(reasons('scoped').join(' ')).toContain('scopes')
  expect(reasons('sync').join(' ')).toContain('database schema')
  expect(writes('hooked')).toEqual(['Comment.create'])
  expect(causes('hooked')).toContain('sequelize.hooks')
  expect(reasons('defaultScope').join(' ')).toContain('default scope')
  expect(reasons('notAssociated').join(' ')).toContain("User isn't associated to Comment")
  expect(reasons('badAlias').join(' ')).toContain("association nope isn't on User")
  expect(writes('dynamic')).toEqual([])
  expect(causes('dynamic')).toContain('sequelize.model')
  expect(reasons('strange').join(' ')).toContain('Unresolved Sequelize method')
  expect(reasons('nested').join(' ')).toContain('nested creates')
})

test('CommonJS models and a project with no models', async () => {
  const stub = { 'lib/db.ts': 'export const sequelize = 1; export const User = 1; export const Post = 1; export const Comment = 1; export const Tag = 1\n' }
  const cjs = await scan(["import Account from '../lib/account.js'", 'export async function list() { return Account.findAll() }'], {
    ...stub,
    'lib/account.js': "const { Sequelize, DataTypes } = require('sequelize')\nconst sequelize = new Sequelize('sqlite::memory:')\nconst Account = sequelize.define('Account', { name: DataTypes.STRING })\nmodule.exports = Account\n",
  })
  expect(cjs.facts.models.map(model => [model.name, model.mappedName])).toEqual([['Account', 'Accounts']])
  const list = cjs.facts.features.find(item => item.name === 'list')!
  // Either the read is found, or the call is an unknown: never nothing.
  expect(cjs.reads('list').length + list.unknowns.length).toBeGreaterThan(0)
  const none = await scan(["import { Sequelize } from 'sequelize'", "const db = new Sequelize('x')", "export async function go() { return db.query('SELECT 1') }"], stub)
  expect(none.facts.models).toEqual([])
  expect(none.causes('go')).toContain('sequelize.no-models')
})
