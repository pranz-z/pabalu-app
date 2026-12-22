import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { pluralize, tableName, underscore } from '../src/engine/sequelize/names.js'
import { fixture } from './fixture.js'

const scan = (files: Record<string, string>, deps: Record<string, string> = { next: '15', sequelize: '6' }) =>
  scanProject(fixture({ 'package.json': JSON.stringify({ dependencies: deps }), ...files }), undefined, false, { workers: 1 })

test('default table names follow the regular English plural only', () => {
  expect(pluralize('User')).toBe('Users')
  expect(pluralize('Category')).toBe('Categories')
  expect(pluralize('Day')).toBe('Days')
  expect(pluralize('Address')).toBe('Addresses')
  expect(pluralize('Box')).toBe('Boxes')
  expect(pluralize('Watch')).toBe('Watches')
  expect(pluralize('OrderItem')).toBe('OrderItems')
  // Endings with their own rule in `inflection`: no guess.
  for (const name of ['Status', 'Person', 'Child', 'Leaf', 'Knife', 'Matrix', 'Index', 'Analysis', 'Hero', 'Quiz', 'Mouse', 'Species', 'News', 'Woman', 'Datum', 'Data', 'Media', 'Settings', 'Ox'])
    expect(pluralize(name), name).toBeUndefined()
  expect(underscore('OrderItems')).toBe('order_items')
  expect(underscore('HTTPLogs')).toBeUndefined()
  expect(tableName('OrderItem', { underscored: true })).toBe('order_items')
  expect(tableName('OrderItem', { freezeTableName: true, underscored: true })).toBe('OrderItem')
  expect(tableName('Status', {})).toBeUndefined()
  expect(tableName('Status', { tableName: 'statuses' })).toBe('statuses')
})

test('models from define, Model.init and the factory style, with their fields', async () => {
  const facts = await scan({
    'db.ts': "import { Sequelize, DataTypes, Model } from 'sequelize'\nexport const sequelize = new Sequelize('sqlite::memory:')\n" +
      "export const Post = sequelize.define('Post', { title: { type: DataTypes.STRING(120), allowNull: false }, body: DataTypes.TEXT, views: { type: DataTypes.INTEGER, defaultValue: 0 } })\n" +
      "export class Comment extends Model {}\nComment.init({ text: DataTypes.STRING }, { sequelize, tableName: 'post_comments' })\n" +
      "class Draft extends Model {}\nDraft.init({ ...shared }, { sequelize, modelName: 'PostDraft' })\nconst shared = {}\n",
    'models/status.js': "module.exports = (sequelize, DataTypes) => sequelize.define('Status', { label: DataTypes.STRING })\n",
    'models/note.js': "module.exports = (db, DataTypes) => db.define('Note', { label: DataTypes.STRING })\n",
  })
  expect(facts.models.map(model => [model.name, model.mappedName ?? null]).sort()).toEqual([['Comment', 'post_comments'], ['Post', 'Posts'], ['PostDraft', 'PostDrafts'], ['Status', null]])
  const post = facts.models.find(model => model.name === 'Post')!
  expect(post.fields.map(item => [item.name, item.type, item.optional, item.default ?? null])).toEqual([['title', 'STRING', false, null], ['body', 'TEXT', true, null], ['views', 'INTEGER', true, '0']])
  const messages = facts.diagnostics.map(item => item.message)
  expect(messages).toContain('Pabalu does not compute the default table name of Sequelize model Status')
  expect(messages).toContain('Cannot read a Sequelize attribute of PostDraft')
  // A `define` on a parameter not named like a Sequelize instance is not a model.
  expect(facts.models.some(model => model.name === 'Note')).toBe(false)
})

test('global define options and unreadable options leave no guessed table name', async () => {
  const facts = await scan({
    'db.ts': "import { Sequelize, DataTypes } from 'sequelize'\nexport const sequelize = new Sequelize(process.env.URL!, { define: { underscored: true } })\n" +
      "export const LineItem = sequelize.define('LineItem', { qty: DataTypes.INTEGER })\nexport const Thing = sequelize.define('Thing', {}, opts)\nconst opts = {}\n",
  })
  expect(facts.models.map(model => [model.name, model.mappedName ?? null]).sort()).toEqual([['LineItem', 'line_items'], ['Thing', null]])
  const unread = await scan({
    'db.ts': "import { Sequelize, DataTypes } from 'sequelize'\nconst options = { define: { freezeTableName: true } }\nexport const sequelize = new Sequelize('x', options)\nexport const User = sequelize.define('User', { name: DataTypes.STRING })\n",
  })
  expect(unread.models.map(model => [model.name, model.mappedName ?? null])).toEqual([['User', null]])
})

test('associations become relations on the side that holds the key', async () => {
  const facts = await scan({
    'db.ts': [
      "import { Sequelize, DataTypes, Model } from 'sequelize'", "const sequelize = new Sequelize('sqlite::memory:')",
      "export const User = sequelize.define('User', { name: DataTypes.STRING })",
      "export const Profile = sequelize.define('Profile', { bio: DataTypes.TEXT })",
      "export class Project extends Model {}", "Project.init({ title: DataTypes.STRING }, { sequelize })",
      "export const Member = sequelize.define('Member', {})",
      "User.hasOne(Profile)", "Profile.belongsTo(User)",
      "User.hasMany(Project, { foreignKey: { name: 'ownerId' }, as: 'projects' })",
      "User.belongsToMany(Project, { through: Member })", "Project.belongsToMany(User, { through: 'Member' })",
      "User.belongsToMany(Project, { through: 'Stars', as: 'starred' })",
      "User.hasMany(somethingElse)",
    ].join('\n'),
  })
  expect(facts.declaredRelations.map(link => link.from + '>' + link.to + ':' + link.field).sort()).toEqual([
    'Member>Project:Project', 'Member>User:User', 'Profile>User:User', 'Project>User:ownerId',
  ])
  expect(facts.diagnostics.map(item => item.message)).toContain('Cannot resolve the Sequelize association User.hasMany')
})

test('sequelize-typescript classes', async () => {
  const facts = await scan({
    'models.ts': [
      "import { Table, Column, Model, DataType, ForeignKey, BelongsTo, HasMany, PrimaryKey, AllowNull, BelongsToMany } from 'sequelize-typescript'",
      "@Table({ tableName: 'teams' }) export class Team extends Model { @PrimaryKey @Column(DataType.INTEGER) id!: number; @AllowNull(false) @Column name!: string; @HasMany(() => Player) players!: Player[]; @BelongsToMany(() => Sponsor, () => Deal) sponsors!: Sponsor[] }",
      "@Table export class Player extends Model { @ForeignKey(() => Team) @Column({ type: DataType.INTEGER }) teamId!: number; @BelongsTo(() => Team) team!: Team }",
      "@Table({ modelName: 'Sponsor', freezeTableName: true }) export class Sponsor extends Model { @Column label!: string }",
      "@Table export class Deal extends Model { @ForeignKey(() => Team) @Column teamId!: number; @ForeignKey(() => Sponsor) @Column sponsorId!: number }",
      'class Plain extends Model {}',
    ].join('\n'),
  }, { next: '15', 'sequelize-typescript': '2', sequelize: '6' })
  expect(facts.models.map(model => [model.name, model.mappedName ?? null]).sort()).toEqual([['Deal', 'Deals'], ['Player', 'Players'], ['Sponsor', 'Sponsor'], ['Team', 'teams']])
  expect(facts.models.find(model => model.name === 'Team')!.fields.map(item => [item.name, item.type, item.optional, !!item.key])).toEqual([['id', 'INTEGER', false, true], ['name', 'string', false, false]])
  expect(facts.models.find(model => model.name === 'Player')!.fields[0].foreignKey).toBe(true)
  expect(facts.declaredRelations.map(link => link.from + '>' + link.to).sort()).toEqual(['Deal>Sponsor', 'Deal>Team', 'Player>Team'])
})

test('sequelize-typescript classes that share a base class, and hooks written as decorators', async () => {
  // Found by scanning Outline: every model extends a project class, and none was read.
  const facts = await scan({
    'models/base.ts': "import { Column, CreatedAt, DataType, Model as SequelizeModel, PrimaryKey } from 'sequelize-typescript'\nclass Model extends SequelizeModel {}\nexport default class IdModel extends Model { @PrimaryKey @Column(DataType.UUID) id!: string; @CreatedAt createdAt!: Date }\n",
    'models/star.ts': "import { AfterCreate, BelongsTo, Column, DataType, ForeignKey, Table } from 'sequelize-typescript'\nimport IdModel from './base'\nimport User from './user'\n@Table({ tableName: 'stars', modelName: 'star' })\nexport default class Star extends IdModel { @Column(DataType.STRING) index!: string; @BelongsTo(() => User, 'userId') user!: User; @ForeignKey(() => User) @Column(DataType.UUID) userId!: string; @AfterCreate static async log() { await User.create({}) } }\n",
    'models/user.ts': "import { Column, Table } from 'sequelize-typescript'\nimport IdModel from './base'\n@Table({ tableName: 'users', modelName: 'user' })\nexport default class User extends IdModel { @Column name!: string }\n",
    'app/api/stars/route.ts': "import Star from '../../../models/star'\nimport User from '../../../models/user'\nexport async function GET() { return Response.json(await Star.findAll()) }\nexport async function POST() { return Response.json(await Star.create({})) }\nexport async function PUT() { return Response.json(await User.create({})) }\n",
  }, { next: '15', 'sequelize-typescript': '2', sequelize: '6' })
  expect(facts.models.map(model => [model.name, model.mappedName, model.fields.map(item => item.name)]).sort()).toEqual([['star', 'stars', ['id', 'index', 'userId']], ['user', 'users', ['id', 'name']]])
  expect(facts.declaredRelations.map(link => link.from + '>' + link.to + ':' + link.field)).toEqual(['star>user:userId'])
  const route = (method: string) => facts.features.find(item => item.method === method)!
  expect(route('GET').reads).toEqual(['star'])
  expect(route('POST').writes.map(write => write.model + "." + write.op)).toEqual(['star.create'])
  expect(route('POST').unknowns.map(item => item.cause)).toContain('sequelize.hooks')
  expect(route('PUT').unknowns.map(item => item.cause)).not.toContain('sequelize.hooks')
})

test('associations in a file that only imports the models, and a driver given as dialectModule', async () => {
  // Both found by the blind holdout: the relation was missed without a word, and the `require` was a false unknown.
  const facts = await scan({
    'config/database.js': "import { Sequelize } from 'sequelize'\nconst sequelize = new Sequelize('db', 'u', 'p', { dialect: 'mysql', dialectModule: require('mysql2') })\nexport default sequelize\n",
    'models/recipe.js': "import { DataTypes } from 'sequelize'\nimport sequelize from '../config/database.js'\nconst Recipe = sequelize.define('Recipe', { title: DataTypes.STRING }, { tableName: 'Recipe' })\nexport default Recipe\n",
    'models/restaurant.js': "import { DataTypes } from 'sequelize'\nimport sequelize from '../config/database.js'\nconst Restaurant = sequelize.define('Restaurant', { name: DataTypes.STRING })\nexport default Restaurant\n",
    'models/index.js': "import Recipe from './recipe.js'\nimport Restaurant from './restaurant.js'\nRecipe.belongsTo(Restaurant, { foreignKey: 'restaurant_id', as: 'restaurant' })\nRestaurant.hasMany(Recipe, { foreignKey: 'restaurant_id', as: 'recipes' })\nexport { Recipe, Restaurant }\n",
    'app/api/recipes/route.js': "import { Recipe, Restaurant } from '../../../models'\nexport async function GET() { return Response.json(await Recipe.findAll({ include: [{ model: Restaurant, as: 'restaurant' }] })) }\n",
  }, { next: '15', sequelize: '6', mysql2: '3' })
  expect(facts.declaredRelations.map(link => link.from + '>' + link.to + ':' + link.field)).toEqual(['Recipe>Restaurant:restaurant_id'])
  const route = facts.features.find(item => item.method === 'GET')!
  expect([...new Set(route.nodes.filter(node => node.kind === 'read').map(node => node.model))].sort()).toEqual(['Recipe', 'Restaurant'])
  expect(route.unknowns).toEqual([])
})
