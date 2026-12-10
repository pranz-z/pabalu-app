import { describe, expect, it } from 'vitest'
import { causes, groupUnknowns } from '../src/shared/causes.js'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const at = (file: string, line: number, cause: string | undefined, reason = 'r') => ({ file, line, reason, ...(cause && { cause }) })

describe('groupUnknowns', () => {
  it('counts unknowns and distinct places per cause, most places first', () => {
    const groups = groupUnknowns([
      { id: 'a', unknowns: [at('x.ts', 1, 'typeorm.entity'), at('y.ts', 2, 'call.unresolved')] },
      { id: 'b', unknowns: [at('x.ts', 1, 'typeorm.entity'), at('x.ts', 9, 'typeorm.entity')] },
    ])
    expect(groups.map(group => [group.cause, group.unknowns, group.places.length])).toEqual([
      ['typeorm.entity', 3, 2], ['call.unresolved', 1, 1],
    ])
    expect(groups[0]!.places[0]!.items.map(item => item.feature)).toEqual(['a', 'b'])
    expect(groups[0]!.title).toBe(causes['typeorm.entity'].title)
    expect(groups[0]!.why?.beginner).not.toBe(groups[0]!.why?.senior)
  })

  it('keeps one group per package', () => {
    const groups = groupUnknowns([{ id: 'a', unknowns: [at('x.ts', 1, 'sweep.package:winston'), at('x.ts', 2, 'sweep.package:dayjs')] }])
    expect(groups.map(group => group.title)).toEqual([causes['sweep.package'].title + ': dayjs', causes['sweep.package'].title + ': winston'])
  })

  it('groups facts without a known cause by their reason text', () => {
    const groups = groupUnknowns([{ id: 'a', unknowns: [at('x.ts', 1, undefined, 'Old reason'), at('x.ts', 2, undefined, 'Old reason')] }])
    expect(groups).toMatchObject([{ title: 'Old reason', unknowns: 2 }])
    expect(groups[0]!.why).toBeUndefined()
  })

  it('breaks ties by unknowns, then title', () => {
    const groups = groupUnknowns([
      { id: 'a', unknowns: [at('x.ts', 1, 'call.unresolved'), at('x.ts', 2, 'assign.property')] },
      { id: 'b', unknowns: [at('x.ts', 1, 'call.unresolved'), at('x.ts', 3, 'assign.property')] },
    ])
    expect(groups.map(group => group.cause)).toEqual(['assign.property', 'call.unresolved'])
  })
})

describe('scan', () => {
  it('gives every unknown a known cause, naming the package', async () => {
    const root = fixture({
      'prisma/schema.prisma': 'model User {\n id String @id\n}\n',
      'app/actions.ts': "'use server'\nimport { PrismaClient } from '@prisma/client'\nimport * as redis from 'redis'\nconst db = new PrismaClient()\n" +
        'export async function a(name: string) { await redis.createClient().connect()\n await (db as any)[name].create({}) }',
    })
    const unknowns = (await scanProject(root)).features.flatMap(feature => feature.unknowns)
    expect(unknowns.map(item => item.cause?.split(':')[0]).filter(code => !code || !Object.hasOwn(causes, code))).toEqual([])
    expect(unknowns.map(item => item.cause)).toEqual(expect.arrayContaining(['sweep.package:redis', 'prisma.query']))
  })
})
