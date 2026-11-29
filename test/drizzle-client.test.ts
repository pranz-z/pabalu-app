import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

test('follows imported clients, restricts helpers and reports escaped capabilities', async () => {
  const facts = await scanProject(fixture({
    'lib/db.ts': "import { drizzle as make } from 'drizzle-orm/node-postgres'; export const db = make('url')",
    'schema.ts': "import { pgTable, integer } from 'drizzle-orm/pg-core'; export const users = pgTable('users',{id:integer()})",
    'app/actions.ts': `'use server'
import { db } from '../lib/db'
import { users } from '../schema'
import { eq } from 'drizzle-orm'
import { drizzle } from 'other-driver'
import { pass } from 'opaque'
export async function probe() { return db.custom() }
export async function escape() { pass(db) }
export async function expression(x: number) { return eq(users.id, x) }
export async function other() { return drizzle().custom() }`,
  }))
  const reasons = (name: string) => facts.features.find(f => f.name === name)!.unknowns.map(u => u.reason).join(' ')
  expect(reasons('probe')).toContain('Unknown Drizzle client method custom')
  expect(reasons('escape')).toMatch(/may reach.*client/i)
  expect(reasons('escape')).not.toContain('Prisma')
  expect(reasons('expression')).toBe('')
  expect(reasons('other')).not.toContain('Drizzle')
})
