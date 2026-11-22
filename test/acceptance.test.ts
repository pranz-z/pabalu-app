// Reviewer-owned acceptance test. Builders must not edit this file.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import type { ProjectFacts } from '../src/shared/index.js'

const files: Record<string, string> = {
  'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
  'prisma/schema.prisma': `generator client {
  provider = "prisma-client-js"
  output   = "../node_modules/.shop-client"
}
/** People who can sign in. */
model User {
  id       String    @id
  role     String    @default("MEMBER")
  version  Int       @default(0)
  lastSeen DateTime?
  passes   Pass[]
  bookings Booking[]
}
model Pass {
  id        String   @id
  userId    String
  expiresAt DateTime
  user      User     @relation(fields: [userId], references: [id])
}
model Room {
  id       String    @id
  name     String
  open     Boolean   @default(true)
  size     Int?
  bookings Booking[]
}
model Booking {
  id     String @id
  userId String
  roomId String
  status String
  user   User   @relation(fields: [userId], references: [id])
  room   Room   @relation(fields: [roomId], references: [id])
}
model Note {
  id       String @id
  authorId String
  body     String
}
`,
  'src/lib/db.ts': `import { PrismaClient } from '../../node_modules/.shop-client'
function createClient() {
  return new PrismaClient({ log: process.env.NODE_ENV === 'development' ? ['warn'] : [] })
}
const store = globalThis as unknown as { prisma?: PrismaClient }
export const prisma = store.prisma ?? createClient()
if (process.env.NODE_ENV !== 'production') store.prisma = prisma
`,
  'src/auth.ts': `import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import { prisma } from './lib/db'
export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [Credentials({
    async authorize(input) { return prisma.user.findUnique({ where: { id: String(input.id) } }) },
  })],
  callbacks: {
    jwt({ token, user }) { if (user) { token.sub = user.id; delete token.name } return token },
    session({ session, token }) { if (session.user && token.sub) session.user.id = token.sub; return session },
  },
})
`,
  'src/lib/access.ts': `import { redirect } from 'next/navigation'
import { auth } from '../auth'
import { prisma } from './db'
export async function requireUser() {
  const session = await auth()
  if (!session?.user?.id) redirect('/sign-in')
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, include: { passes: { orderBy: { expiresAt: 'desc' } } } })
  if (!user) redirect('/sign-in')
  return user
}
export async function requireStaff() {
  const user = await requireUser()
  if (user.role !== 'STAFF') throw new Error('Forbidden')
  return user
}
`,
  'src/lib/booking.ts': `import { prisma } from './db'
import type { Prisma } from '../../node_modules/.shop-client'
async function locked<T>(userId: string, run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async tx => {
        await tx.user.update({ where: { id: userId }, data: { version: { increment: 1 } } })
        return run(tx)
      }, { timeout: 15000 })
    } catch (error) {
      if (attempt >= 4 || !/locked|busy|P2034/i.test(String(error))) throw error
      await new Promise(resolve => setTimeout(resolve, 30 * (attempt + 1)))
    }
  }
}
export async function setBooking(userId: string, roomId: string, attending: boolean) {
  if (typeof attending !== 'boolean') throw new Error('Invalid')
  return locked(userId, async tx => {
    const existing = await tx.booking.findFirst({ where: { userId, roomId } })
    if (!attending) {
      return existing ? tx.booking.update({ where: { id: existing.id }, data: { status: 'CANCELLED' } }) : null
    }
    const now = new Date()
    const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } })
    const pass = await tx.pass.findFirst({ where: { userId, expiresAt: { gt: now } } })
    if (!pass || !room.open || pass.expiresAt.getTime() <= now.getTime()) throw new Error('Unavailable')
    if (existing && existing.status === 'ACTIVE') return existing
    if (room.size != null && await tx.booking.count({ where: { roomId, status: 'ACTIVE' } }) >= room.size) throw new Error('Room full')
    return tx.booking.upsert({ where: { id: existing?.id ?? 'new' }, create: { id: 'new', userId, roomId, status: 'ACTIVE' }, update: { status: 'ACTIVE' } })
  })
}
`,
  'src/lib/parse.ts': `function field(data: FormData, key: string, max: number) {
  const value = data.get(key)
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\\x00-\\x1f]/.test(value)) return null
  return value.trim()
}
export function parseRoom(data: FormData) {
  const id = field(data, 'id', 80)
  const name = field(data, 'name', 100)
  if (!id || !name) return null
  return { id, name, open: data.get('open') === 'on' }
}
`,
  'src/lib/session.ts': `import { cookies, headers } from 'next/headers'
import { SignJWT, jwtVerify } from 'jose'
import { redirect } from 'next/navigation'
import { prisma } from './db'
const secret = () => new TextEncoder().encode(process.env.SECRET ?? '')
export async function signed(userId: string) {
  const token = await new SignJWT({ userId }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(secret())
  const jar = await cookies()
  jar.set('session', token, { httpOnly: true, secure: process.env.NODE_ENV === 'production' })
}
export async function currentUser() {
  const jar = await cookies()
  const token = jar.get('session')?.value
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, secret())
    const user = await prisma.user.findFirst({ where: { id: String(payload.userId) } })
    if (!user) return null
    if (!user.lastSeen || Date.now() - user.lastSeen.getTime() > 60000) {
      await prisma.user.update({ where: { id: user.id }, data: { lastSeen: new Date() } })
    }
    return user
  } catch {
    return null
  }
}
export async function needUser() {
  const user = await currentUser()
  if (!user) redirect('/login')
  return user
}
export async function clientIp() {
  const forwarded = (await headers()).get('x-forwarded-for')
  return forwarded ? forwarded.split(',')[0]!.trim() : 'local'
}
`,
  'src/lib/limit.ts': `const store = new Map<string, { count: number; until: number }>()
export function allow(key: string) {
  const now = Date.now()
  const hit = store.get(key)
  if (!hit || hit.until < now) { store.set(key, { count: 1, until: now + 60000 }); return true }
  if (hit.count >= 5) return false
  hit.count++
  return true
}
`,
  'src/app/rooms/actions.ts': `'use server'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { signOut } from '@/auth'
import { requireStaff, requireUser } from '@/lib/access'
import { setBooking } from '@/lib/booking'
import { prisma } from '@/lib/db'
import { allow } from '@/lib/limit'
import { parseRoom } from '@/lib/parse'
import { clientIp, needUser, signed } from '@/lib/session'

export async function book(data: FormData) {
  const user = await requireUser()
  const roomId = data.get('roomId')
  const attending = data.get('attending')
  if (typeof roomId !== 'string' || !roomId || (attending !== 'true' && attending !== 'false')) redirect('/rooms?error=1')
  try { await setBooking(user.id, roomId, attending === 'true') }
  catch { redirect('/rooms?error=1') }
  redirect('/rooms')
}

export async function rename(data: FormData) {
  await requireStaff()
  const id = data.get('id')
  const name = data.get('name')
  const extra = data.get('extra')
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim() || name.length > 100 || /[\\x00-\\x1f]/.test(name + id) || Buffer.byteLength(name) > 200 || (extra !== null && extra !== 'on') || id === 'a' || id === 'b' || id === 'c' || id === 'd') redirect('/rooms?error=1')
  await prisma.room.update({ where: { id }, data: { name: name.trim(), ...(extra ? { open: true } : {}) } })
  revalidatePath('/rooms')
  redirect('/rooms?saved=1')
}

export async function saveRoom(data: FormData) {
  await requireStaff()
  const input = parseRoom(data)
  if (!input) redirect('/rooms?error=1')
  const { id, ...values } = input
  try {
    await prisma.$transaction(async tx => {
      await tx.room.update({ where: { id }, data: values })
    })
  } catch { redirect('/rooms?error=1') }
  redirect('/rooms?saved=1')
}

export async function addNote(data: FormData) {
  if (!allow(await clientIp())) return { error: 'Slow down' }
  const user = await needUser()
  const body = String(data.get('body') ?? '').trim()
  if (!body) return { error: 'Empty' }
  await prisma.note.create({ data: { id: randomUUID(), authorId: user.id, body: path.join(process.cwd(), body) } })
  await signed(user.id)
  return { ok: true }
}

export async function logout() {
  await signOut({ redirectTo: '/sign-in' })
}
`,
}

let root = ''
let facts: ProjectFacts

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'acceptance-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  facts = await scanProject(root)
}, 20_000)

afterAll(() => rmSync(root, { recursive: true, force: true }))

const expected = {
  book: { reads: ['Booking', 'Pass', 'Room', 'User'], writes: ['Booking.update?', 'Booking.upsert?', 'User.update'] },
  rename: { reads: ['Pass', 'User'], writes: ['Room.update'] },
  saveRoom: { reads: ['Pass', 'User'], writes: ['Room.update'] },
  addNote: { reads: ['User'], writes: ['Note.create?', 'User.update?'] },
  logout: { reads: [], writes: [] },
}

describe('an ordinary app', () => {
  test.each(Object.entries(expected))('%s is fully resolved', (name, want) => {
    const feature = facts.features.find(item => item.name === name)!
    expect(feature.unknowns).toEqual([])
    expect([...feature.reads].sort()).toEqual(want.reads)
    expect(feature.writes.map(write => `${write.model}.${write.op}${write.conditional ? '?' : ''}`).sort()).toEqual(want.writes)
  })

  test('declared relations are the owning sides only', () => {
    expect(facts.declaredRelations.map(item => `${item.from}.${item.field}>${item.to}`).sort())
      .toEqual(['Booking.room>Room', 'Booking.user>User', 'Pass.user>User'])
  })

  test('a conventional author column is a possible link', () => {
    expect(facts.possibleRelations.map(item => `${item.from}.${item.field}>${item.to}`)).toEqual(['Note.authorId>User'])
  })

  test('a flow stays small enough to draw', () => {
    for (const feature of facts.features) expect(feature.nodes.length).toBeLessThan(90)
  })
})
