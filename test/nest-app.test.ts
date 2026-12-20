import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { summary } from './express-fixtures.js'
import { nestApp, nestKey } from './nest-fixtures.js'

test('the Nest.js fixture app matches its answer key', async () => {
  const facts = await scanProject(fixture(nestApp), undefined, false, { workers: 1 })
  expect(facts.stack?.map(item => item.id)).toContain('nestjs')
  expect(summary(facts)).toEqual(nestKey)
  expect(facts.diagnostics.filter(item => item.message.startsWith('Unsupported framework'))).toEqual([])
  const create = facts.features.find(feature => feature.route === '/api/users' && feature.method === 'POST')!
  expect(create.name).toBe('create')
  expect(create.unknowns.find(item => item.cause === 'call.unresolved')?.line).toBe(16)
})

test('a Nest.js repository injected with @InjectRepository is read by the TypeORM reader', async () => {
  const facts = await scanProject(fixture({
    'package.json': JSON.stringify({ dependencies: { '@nestjs/core': '10', '@nestjs/common': '10', '@nestjs/typeorm': '10', typeorm: '0.3' } }),
    'src/cat.entity.ts': [
      "import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm'",
      '@Entity()',
      'export class Cat { @PrimaryGeneratedColumn() id: number; @Column() name: string }',
    ].join('\n'),
    'src/cats.service.ts': [
      "import { Injectable } from '@nestjs/common'",
      "import { InjectRepository } from '@nestjs/typeorm'",
      "import { Repository } from 'typeorm'",
      "import { Cat } from './cat.entity'",
      '@Injectable()',
      'export class CatsService {',
      '  constructor(@InjectRepository(Cat) private readonly cats: Repository<Cat>) {}',
      '  list() { return this.cats.find() }',
      '  add(name: string) { return this.cats.save({ name }) }',
      '}',
    ].join('\n'),
    'src/cats.controller.ts': [
      "import { Body, Controller, Get, Post } from '@nestjs/common'",
      "import { CatsService } from './cats.service'",
      "@Controller('cats')",
      'export class CatsController {',
      '  constructor(private readonly service: CatsService) {}',
      '  @Get() list() { return this.service.list() }',
      "  @Post() add(@Body('name') name: string) { return this.service.add(name) }",
      '}',
    ].join('\n'),
  }), undefined, false, { workers: 1 })
  expect(summary(facts)).toEqual({
    'GET /cats': { file: 'src/cats.controller.ts', reads: ['Cat'], writes: [], unknowns: [] },
    'POST /cats': { file: 'src/cats.controller.ts', reads: [], writes: ['Cat.upsert'], unknowns: [] },
  })
})
