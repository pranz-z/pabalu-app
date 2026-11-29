import { expect,test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { reviewProject } from '../src/review/index.js'
import { fixture } from './fixture.js'

test('local session helpers guard only paths that stop when the session is missing',async()=>{
  const root=fixture({
    'prisma/schema.prisma':'model Book {\n id Int @id\n}',
    'lib/db.ts':"import { PrismaClient } from '@prisma/client'; export const db=new PrismaClient()",
    'lib/session.ts':`import {getServerSession} from 'next-auth'
import {redirect} from 'next/navigation'
export async function enforced(){const s=await getServerSession();if(!s) redirect('/login');return s}
export async function delegated(){await enforced()}
export async function unchecked(){const s=await getServerSession();return s}
export async function optional(){const s=await getServerSession();if(!s)return null;return s}
export async function bypass(flag:boolean){if(flag)return;await enforced()}`,
    'app/api/books/route.ts':`import {db} from '../../../lib/db'
import {delegated,unchecked,optional,bypass} from '../../../lib/session'
export async function POST(){await delegated();await db.book.create({data:{id:1}})}
export async function PUT(){await unchecked();await db.book.create({data:{id:2}})}
export async function PATCH(){if(!await optional())return;await db.book.update({})}
export async function DELETE(){await optional();await db.book.delete({})}
export async function OPTIONS(){await bypass(Math.random()>0.5);await db.book.delete({})}`,
  })
  const scan=await scanProject(root)
  expect(scan.features.filter(f=>f.writes.length)).toHaveLength(5)
  const rows=reviewProject(scan).findings.filter(f=>f.check==='write-without-auth')
  expect(rows.flatMap(f=>f.evidence.filter(e=>e.model).map(e=>e.feature!.split('#')[1])).sort()).toEqual(['DELETE','OPTIONS','PUT'])
})
test('Supabase helper must test the returned identity, not the response envelope',async()=>{
  const root=fixture({
    'supabase/migrations/01.sql':'create table public.notes(id integer primary key);',
    'app/api/books/route.ts':`
import {createClient} from '@supabase/supabase-js'
const db=createClient('url','key')
async function enforce(){const {data:{user}}=await db.auth.getUser();if(!user)throw Error()}
async function envelope(){const response=await db.auth.getUser();if(!response)throw Error()}
export async function POST(){await enforce();await db.from('notes').insert({id:1})}
export async function PUT(){await envelope();await db.from('notes').insert({id:2})}`,
  })
  const scan=await scanProject(root)
  expect(scan.features.filter(f=>f.writes.length)).toHaveLength(2)
  expect(reviewProject(scan).findings.filter(f=>f.check==='write-without-auth').map(f=>f.evidence[0].feature)).toEqual(['app/api/books/route.ts#PUT'])
})

test('NextAuth user guard dominates the write through a local helper',async()=>{
  const root=fixture({
    'prisma/schema.prisma':'model Book {\n id Int @id\n}',
    'lib/auth.ts':"import NextAuth from 'next-auth';export const {auth}=NextAuth({providers:[]})",
    'app/api/books/route.ts':`
import {auth} from '../../../lib/auth'
import {PrismaClient} from '@prisma/client'
const db=new PrismaClient()
async function enforce(){const session=await auth();if(!session?.user?.id)throw Error()}
export async function POST(){await enforce();await db.book.delete({})}
export async function PUT(){await auth();await db.book.delete({})}`,
  })
  const scan=await scanProject(root)
  expect(scan.features.filter(f=>f.writes.length)).toHaveLength(2)
  expect(reviewProject(scan).findings.filter(f=>f.check==='write-without-auth').map(f=>f.evidence[0].feature)).toEqual(['app/api/books/route.ts#PUT'])
})

test('signed cookie helper must return a verified identity and reject verification failure',async()=>{
  const root=fixture({
    'prisma/schema.prisma':'model Book {\n id Int @id\n}',
    'lib/session.ts':`import {jwtVerify} from 'jose'
import {cookies} from 'next/headers'
async function verify(token){try{const {payload}=await jwtVerify(token,key);return payload.sub}catch{return null}}
async function preference(token){try{const {payload}=await jwtVerify(token,key);return payload.theme}catch{return null}}
export async function user(){const jar=await cookies();const token=jar.get('ticket')?.value;if(!token)return null;const id=await verify(token);if(!id)return null;return id}
export async function theme(){const jar=await cookies();const theme=await preference(jar.get('appearance')?.value);if(!theme)throw Error()}`,
    'app/api/books/route.ts':`import {PrismaClient} from '@prisma/client'
import {user,theme} from '../../../lib/session'
const db=new PrismaClient()
export async function POST(){if(!await user())return;await db.book.delete({})}
export async function PUT(){await theme();await db.book.delete({})}`,
  })
  const scan=await scanProject(root)
  expect(scan.features.filter(f=>f.writes.length)).toHaveLength(2)
  expect(reviewProject(scan).findings.filter(f=>f.check==='write-without-auth').map(f=>f.evidence[0].feature)).toEqual(['app/api/books/route.ts#PUT'])
})

test('transaction write inherits an enforced guard through a rethrowing wrapper',async()=>{
  const root=fixture({
    'prisma/schema.prisma':'model Book {\n id Int @id\n}',
    'app/api/books/route.ts':`import {getServerSession} from 'next-auth'
import {PrismaClient} from '@prisma/client'
const db=new PrismaClient()
async function gate(){if(!await getServerSession())throw Error()}
async function strict(){try{return await gate()}catch(e){throw e}}
async function loose(){try{return await gate()}catch(e){return null}}
export async function POST(){await db.$transaction(async tx=>{await strict();await tx.book.deleteMany({})})}
export async function PUT(){await db.$transaction(async tx=>{await loose();await tx.book.deleteMany({})})}`,
  })
  const scan=await scanProject(root)
  expect(scan.features.filter(f=>f.writes.length)).toHaveLength(2)
  expect(reviewProject(scan).findings.filter(f=>f.check==='write-without-auth').flatMap(f=>f.evidence.filter(e=>e.model).map(e=>e.feature))).toEqual(['app/api/books/route.ts#PUT'])
})

test('session cookie requires the MAC of the same decoded payload and an exit on mismatch',async()=>{
  const read=(compare:string)=>`async function read(){const jar=await cookies();const raw=jar.get('ticket')?.value
if(!raw)return null
const [encoded,signature]=raw.split('.')
const expected=sign(encoded,await key())
if(!timingSafeEqual(Buffer.from(signature),Buffer.from(${compare})))return null
try {const payload=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));if(payload.exp<Date.now())return null;return payload}catch{return null}}`
  const head=`import {cookies} from 'next/headers'
import {createHmac,timingSafeEqual} from 'node:crypto'
async function key(){return process.env.SESSION_KEY}
function sign(data,key){return createHmac('sha256',key).update(data).digest('base64url')}
`
  const root=fixture({
    'prisma/schema.prisma':'model Book {\n id Int @id\n}',
    'lib/valid.ts':head+'export '+read('expected'),
    'lib/invalid.ts':head+'export '+read('signature'),
    'app/api/books/route.ts':`import {PrismaClient} from '@prisma/client'
import {read as valid} from '../../../lib/valid'
import {read as invalid} from '../../../lib/invalid'
const db=new PrismaClient()
export async function POST(){if(!await valid())return;await db.book.deleteMany({})}
export async function PUT(){if(!await invalid())return;await db.book.deleteMany({})}
async function guard(){if(!await valid())throw Error()}
export async function PATCH(){try{await guard()}catch{return {error:true}}await db.book.deleteMany({})}
export async function DELETE(){try{await guard()}catch{}await db.book.deleteMany({})}`,
  })
  const scan=await scanProject(root)
  expect(scan.features.filter(f=>f.writes.length)).toHaveLength(4)
  expect(reviewProject(scan).findings.filter(f=>f.check==='write-without-auth').flatMap(f=>f.evidence.filter(e=>e.model).map(e=>e.feature)).sort()).toEqual(['app/api/books/route.ts#DELETE','app/api/books/route.ts#PUT'])
})
