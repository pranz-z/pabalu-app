// Reviewer-owned acceptance test. Builders must not edit this file.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'

async function scan(body: string, setup = '') {
  const root = mkdtempSync(join(tmpdir(), 'precision-'))
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  put('prisma/schema.prisma', 'model User {\n id String @id\n status String\n at DateTime\n}\nmodel Log {\n id String @id\n text String\n}\n')
  put('app/actions.ts', `'use server'
import { PrismaClient, type Prisma } from '@prisma/client'
import { writeFile } from 'node:fs/promises'
const prisma = new PrismaClient()
${setup}
export async function a(input: any) {
${body}
}
`)
  try { return (await scanProject(root)).features.find(item => item.name === 'a')! }
  finally { rmSync(root, { recursive: true, force: true }) }
}

test.each([
  ['data table', 'const m = META[input.status]; return m.label.toLowerCase()', "const META: Record<string, { label: string }> = { OPEN: { label: 'Open' }, DONE: { label: 'Done' } }"],
  ['inline data table', "return ({ Monthly: 'p0', Yearly: 'p1' } as Record<string, string>)[input.name] ?? null", ''],
  ['list lookup', 'return `${MONTHS[new Date(input.at).getUTCMonth()]}`', "const MONTHS = ['Jan', 'Feb', 'Mar']"],
  ['role table', "return ROLES[input.role as 'A']?.includes(input.cap) ?? false", "const ROLES = { A: ['read', 'write'], B: ['read'] }"],
  ['error subclass', "if (!input) throw new ShopError('Missing'); return 1", "class ShopError extends Error { constructor(message: string) { super(message); this.name = 'ShopError' } }"],
  ['date helpers', 'return day(input.at).getTime() <= day(new Date()).getTime()', "function day(value: string | Date) { const d = typeof value === 'string' ? new Date(value) : value; return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) }"],
  ['string callbacks', "const out: string[] = []; for (const t of String(input.text).split(',')) { const s = t.trim().toUpperCase(); if (s.startsWith('X')) out.push(s.slice(1)) } return out", ''],
  ['platform sinks', "console.warn('send', input.id); await fetch('https://example.com', { method: 'POST', body: JSON.stringify({ id: input.id }) }); await writeFile('out.json', JSON.stringify(input, null, 2))", ''],
])('%s has no unknowns', async (_, body, setup) => {
  expect((await scan(body, setup)).unknowns).toEqual([])
})

test('a logged write through a helper after a query is exact', async () => {
  const feature = await scan(
    "const u = await prisma.user.findFirst({ where: { id: input.id } }); if (!u) throw new Error('none'); await prisma.$transaction(async tx => { await audit(tx, u.at) })",
    "async function audit(tx: Prisma.TransactionClient, at: Date) { await tx.log.create({ data: { id: 'x', text: at.toISOString() } }) }",
  )
  expect(feature.unknowns).toEqual([])
  expect(feature.writes).toEqual([{ model: 'Log', op: 'create', conditional: false }])
})
