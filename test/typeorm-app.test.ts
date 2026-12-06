import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const entities = {
  'src/entity/User.ts': "import { Entity, PrimaryGeneratedColumn, Column, OneToMany } from 'typeorm'\nimport { Post } from './Post'\n@Entity() export class User {\n  @PrimaryGeneratedColumn() id!: number\n  @Column() email!: string\n  @OneToMany(() => Post, p => p.author) posts!: Post[]\n}\n",
  'src/entity/Post.ts': "import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, OneToMany } from 'typeorm'\nimport { User } from './User'\nimport { Comment } from './Comment'\n@Entity() export class Post {\n  @PrimaryGeneratedColumn() id!: number\n  @Column() title!: string\n  @ManyToOne(() => User, u => u.posts, { onDelete: 'CASCADE' }) author!: User\n  @OneToMany(() => Comment, c => c.post) comments!: Comment[]\n}\n",
  'src/entity/Comment.ts': "import { Entity, PrimaryGeneratedColumn, Column, ManyToOne } from 'typeorm'\nimport { Post } from './Post'\n@Entity() export class Comment {\n  @PrimaryGeneratedColumn() id!: number\n  @Column() body!: string\n  @ManyToOne(() => Post, p => p.comments, { onDelete: 'CASCADE' }) post!: Post\n}\n",
  'src/data-source.ts': "import 'reflect-metadata'\nimport { DataSource } from 'typeorm'\nimport { User } from './entity/User'\nimport { Post } from './entity/Post'\nimport { Comment } from './entity/Comment'\nexport const AppDataSource = new DataSource({ type: 'sqlite', database: 'a.db', entities: [User, Post, Comment] })\n",
}

async function scan(source: Record<string, string>, extra: Record<string, string> = entities) {
  const facts = await scanProject(fixture({ 'package.json': JSON.stringify({ dependencies: { next: '15', typeorm: '0.3' } }), ...extra, ...source }), undefined, false, { workers: 1 })
  const get = (name: string) => facts.features.find(item => item.name === name)!
  return {
    facts,
    reads: (name: string) => get(name).nodes.filter(node => node.kind === 'read').map(node => node.model),
    writes: (name: string) => get(name).nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')),
    reasons: (name: string) => get(name).unknowns.map(item => item.reason),
  }
}

test('repositories: reads, relations, writes and cascades', async () => {
  const { facts, reads, writes, reasons } = await scan({
    'app/actions.ts': [
      "'use server'", "import { AppDataSource } from '../src/data-source'", "import { User } from '../src/entity/User'", "import { Post } from '../src/entity/Post'", "import { In } from 'typeorm'",
      "export async function list() { return AppDataSource.getRepository(User).find({ where: { id: In([1, 2]) } }) }",
      "export async function withPosts(id: number) { return AppDataSource.getRepository(User).findOne({ where: { id }, relations: { posts: { comments: true } } }) }",
      "export async function listByRelation() { return AppDataSource.getRepository(User).findBy({ posts: { title: 'x' } }) }",
      "export async function add(email: string) { const repo = AppDataSource.getRepository(User); const u = repo.create({ email }); await repo.save(u) }",
      "export async function rename(id: number) { await AppDataSource.getRepository(Post).update(id, { title: 'y' }) }",
      "export async function removeUser(id: number) { await AppDataSource.getRepository(User).delete(id) }",
      "export async function badRelation() { return AppDataSource.getRepository(User).find({ relations: ['nope'] }) }",
    ].join('\n'),
  })
  expect(facts.stack?.map(item => item.id)).toContain('typeorm')
  expect(facts.models.map(model => model.name)).toEqual(['Comment', 'Post', 'User'])
  expect(reads('list')).toEqual(['User'])
  expect(reads('withPosts')).toEqual(['User', 'Post', 'Comment'])
  expect(reads('listByRelation')).toEqual(['User', 'Post'])
  expect(writes('add')).toEqual(['User.upsert'])
  expect(writes('rename')).toEqual(['Post.update'])
  expect(writes('removeUser')).toEqual(['User.delete', 'Post.delete.cascade', 'Comment.delete.cascade'])
  for (const name of ['list', 'withPosts', 'listByRelation', 'add', 'rename', 'removeUser']) expect(reasons(name)).toEqual([])
  expect(reasons('badRelation').join(' ')).toContain("relation nope isn't on User")
})

test('managers, transactions and query builders', async () => {
  const { reads, writes, reasons } = await scan({
    'app/actions.ts': [
      "'use server'", "import { AppDataSource } from '../src/data-source'", "import { User } from '../src/entity/User'", "import { Post } from '../src/entity/Post'", "import { Comment } from '../src/entity/Comment'",
      "export async function viaManager() { return AppDataSource.manager.find(User) }",
      "export async function tx() { await AppDataSource.transaction(async m => { await m.save(Post, { title: 'a' }); await m.delete(Comment, 1) }) }",
      "export async function joined() { return AppDataSource.getRepository(Post).createQueryBuilder('p').leftJoinAndSelect('p.author', 'a').where('a.id = :id', { id: 1 }).getMany() }",
      "export async function qbUpdate() { await AppDataSource.createQueryBuilder().update(Post).set({ title: 'z' }).where('id = 1').execute() }",
      "export async function qbDelete() { await AppDataSource.createQueryBuilder().delete().from(User).where('id = 1').execute() }",
      "export async function qbInsert() { await AppDataSource.createQueryBuilder().insert().into(Comment).values({ body: 'c' }).execute() }",
      "export async function qbFrom() { return AppDataSource.createQueryBuilder().select('u').from(User, 'u').getMany() }",
    ].join('\n'),
  })
  expect(reads('viaManager')).toEqual(['User'])
  expect(writes('tx')).toEqual(['Post.upsert', 'Comment.delete'])
  expect(reads('joined')).toEqual(['Post', 'User'])
  expect(writes('qbUpdate')).toEqual(['Post.update'])
  expect(writes('qbDelete')).toEqual(['User.delete', 'Post.delete.cascade', 'Comment.delete.cascade'])
  expect(writes('qbInsert')).toEqual(['Comment.create'])
  expect(reads('qbFrom')).toEqual(['User'])
  for (const name of ['viaManager', 'tx', 'joined', 'qbUpdate', 'qbDelete', 'qbInsert', 'qbFrom']) expect(reasons(name)).toEqual([])
})

test('what Pabalu cannot follow is an unknown, not a guess', async () => {
  const { writes, reasons } = await scan({
    'app/actions.ts': [
      "'use server'", "import { AppDataSource } from '../src/data-source'", "import { User } from '../src/entity/User'",
      "export async function dynamic(entity: any) { await AppDataSource.getRepository(entity).delete(1) }",
      "export async function raw() { await AppDataSource.query('DELETE FROM user') }",
      "export async function sync() { await AppDataSource.getRepository(User).foo() }",
    ].join('\n'),
  })
  expect(writes('dynamic')).toEqual([])
  expect(reasons('dynamic').join(' ')).toContain("couldn't resolve the TypeORM entity")
  expect(reasons('raw').join(' ')).toContain("raw SQL")
  expect(reasons('sync').join(' ')).toContain('Unresolved TypeORM method')
})

test('a cascade option on a relation makes a save an unknown', async () => {
  const { writes, reasons } = await scan({
    'app/actions.ts': "'use server'\nimport { AppDataSource } from '../src/data-source'\nimport { Team } from '../src/entity/Team'\nexport async function saveTeam() { await AppDataSource.getRepository(Team).save({ name: 'x' } as any) }\n",
  }, {
    ...entities,
    'src/entity/Team.ts': "import { Entity, PrimaryGeneratedColumn, OneToMany } from 'typeorm'\nimport { User } from './User'\n@Entity() export class Team {\n  @PrimaryGeneratedColumn() id!: number\n  @OneToMany(() => User, u => (u as any).team, { cascade: true }) members!: User[]\n}\n",
  })
  expect(writes('saveTeam')).toEqual(['Team.upsert'])
  expect(reasons('saveTeam').join(' ')).toContain('cascade')
})

test('checking isInitialized before initialize is not an unknown', async () => {
  const { writes, reasons } = await scan({
    'app/actions.ts': "'use server'\nimport { AppDataSource } from '../src/data-source'\nimport { User } from '../src/entity/User'\nexport async function ready() { if (!AppDataSource.isInitialized) { await AppDataSource.initialize() }\n  await AppDataSource.getRepository(User).delete(1) }\n",
  })
  expect(writes('ready')).toContain('User.delete')
  expect(reasons('ready')).toEqual([])
})
