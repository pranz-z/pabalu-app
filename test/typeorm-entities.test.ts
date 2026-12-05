import { expect, test } from 'vitest'
import type { Diagnostic } from '../src/shared/index.js'
import { compiler } from '../src/engine/project/compiler.js'
import { cascades, readEntities } from '../src/engine/typeorm/entities.js'

const files = {
  'src/entities/User.ts': [
    "import { Entity, PrimaryGeneratedColumn, Column, OneToMany, CreateDateColumn } from 'typeorm'",
    "import { Post } from './Post'",
    "@Entity('users') export class User {",
    "  @PrimaryGeneratedColumn() id!: number",
    "  @Column({ type: 'varchar', nullable: true }) name?: string",
    "  @Column({ default: 'x' }) email!: string",
    "  @CreateDateColumn() createdAt!: Date",
    "  @OneToMany(() => Post, post => post.author) posts!: Post[]",
    "}",
  ].join('\n'),
  'src/entities/Post.ts': [
    "import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn } from 'typeorm'",
    "import { User } from './User'",
    "@Entity() export class Post {",
    "  @PrimaryGeneratedColumn('uuid') id!: string",
    "  @Column() title!: string",
    "  @ManyToOne(() => User, user => user.posts, { onDelete: 'CASCADE' }) author!: User",
    "}",
  ].join('\n'),
  'src/other.ts': "import { Entity } from 'other-lib'\n@Entity() export class Fake { id = 1 }\n",
}

test('entities become models with typed fields and relations', () => {
  const diagnostics: Diagnostic[] = []
  const found = readEntities(compiler(new Map(Object.entries(files)), diagnostics), diagnostics)
  expect(found.models.map(model => model.name).sort()).toEqual(['Post', 'User'])
  const user = found.models.find(model => model.name === 'User')!
  expect(user.mappedName).toBe('users')
  expect(user.fields.map(field => [field.name, field.type, field.optional, field.list, !!field.key])).toEqual([
    ['id', 'number', false, false, true], ['name', 'varchar', true, false, false], ['email', 'string', false, false, false],
    ['createdAt', 'Date', false, false, false], ['posts', 'Post', true, true, false],
  ])
  expect(found.relations.map(link => link.from + '.' + link.field + '>' + link.to)).toEqual(['Post.author>User'])
  expect(found.models.find(model => model.name === 'Post')!.fields.find(field => field.name === 'author')!.foreignKey).toBe(true)
  expect(diagnostics).toEqual([])
})

test('deleting a user cascades to its posts only where the foreign key says so', () => {
  const diagnostics: Diagnostic[] = []
  const found = readEntities(compiler(new Map(Object.entries(files)), diagnostics), diagnostics)
  expect(cascades(found.links, 'User')).toEqual(['Post'])
  expect(cascades(found.links, 'Post')).toEqual([])
})

test('a clash with another reader gets a prefix and a bad relation target a diagnostic', () => {
  const diagnostics: Diagnostic[] = []
  const found = readEntities(compiler(new Map(Object.entries({
    ...files, 'src/entities/Bad.ts': "import { Entity, ManyToOne } from 'typeorm'\n@Entity() export class Bad { @ManyToOne(() => (globalThis as any).X) x!: unknown }\n",
  })), diagnostics), diagnostics, new Set(['User']))
  expect(found.models.map(model => model.name).sort()).toEqual(['Bad', 'Post', 'typeorm.User'])
  expect(diagnostics.map(item => item.message)).toEqual(['Cannot resolve the TypeORM relation target for Bad.x'])
})
