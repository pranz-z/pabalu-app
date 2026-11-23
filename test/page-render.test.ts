import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { entryHeadline, featureStory } from '../src/explain/index.js'
import { fixture } from './fixture.js'

const prisma = {
  'prisma/schema.prisma': 'model Item {\n id String @id\n}\nmodel Flag {\n id String @id\n}',
  'db.ts': "import { PrismaClient } from '@prisma/client'; export const db = new PrismaClient()",
}

test('links a page render and its Prisma reads to the app route', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/(catalog)/items/page.tsx': `
      import {db} from '../../../db';
      export default async function Page() {
        await db.item.findMany();
        return <main>Items</main>;
      }
    `,
  }))
  const feature = facts.features.find(item => item.id === 'app/(catalog)/items/page.tsx#default@render')
  expect(feature).toMatchObject({ kind: 'page-render', route: '/items', reads: ['Item'], writes: [], unknowns: [] })
  expect(facts.pages[0].featureIds).toContain(feature?.id)
  expect(entryHeadline(feature!)).toContain('renders /items')
  expect(featureStory(feature!)).toContain('renders /items')
})

test('traces a Supabase query in a rendered server component through its props', async () => {
  const facts = await scanProject(fixture({
    'supabase/migrations/001.sql': 'create table inventory(id int); create table other(id int);',
    'app/page.tsx': `
      import { Inventory } from './Inventory'
      export default function Page() {
        const unused = <Inventory name="other" />
        const panel = <Inventory name="inventory" />
        return <main>{panel}</main>
      }
    `,
    'app/Inventory.tsx': `
      import { createClient } from '@supabase/supabase-js'
      export async function Inventory({ name }: {name: string}) {
        const client = createClient('placeholder', 'placeholder')
        const {data} = await client.from(name).select('id')
        return <section>{data?.length}</section>
      }
    `,
  }))
  const feature = facts.features.find(item => item.id === 'app/page.tsx#default@render')
  expect(feature).toMatchObject({ reads: ['inventory'], writes: [], unknowns: [] })
  expect(feature?.nodes).toContainEqual(expect.objectContaining({ kind: 'read', file: 'app/Inventory.tsx' }))
})

test('keeps a form action and a client component out of server-render effects', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/page.tsx': `
      import {db} from '../db'
      import Client from './Client'
      import {save} from './actions'
      export default async function Page() {
        await db.item.findMany()
        return <form action={save}><Client /></form>
      }
    `,
    'app/actions.ts': "'use server'; import {db} from '../db'; export async function save(){ await db.flag.deleteMany() }",
    'app/Client.tsx': "'use client'; import {db} from '../db'; export default function Client(){ db.flag.findMany(); return null }",
  }))
  const render = facts.features.find(item => item.id === 'app/page.tsx#default@render')
  expect(render).toMatchObject({ reads: ['Item'], writes: [], unknowns: [] })
  expect(facts.features.find(item => item.name === 'save')?.writes).toMatchObject([{ model: 'Flag', op: 'deleteMany' }])
})

test('reports an unresolved server component as a located unknown', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/page.tsx': "import Missing from './missing'; export default function Page(){return <Missing />}",
  }))
  expect(facts.features.find(item => item.id === 'app/page.tsx#default@render')?.unknowns)
    .toContainEqual(expect.objectContaining({ file: 'app/page.tsx', line: 1, reason: expect.stringMatching(/component/i) }))
})

test('skips client-marked pages and pages with no render effects', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/page.tsx': 'export default function Page(){ return <main /> }',
    'app/client/page.tsx': "'use client'; import {db} from '../../db'; export default function Page(){ db.flag.findMany(); return null }",
  }))
  expect(facts.pages.map(page => page.route).sort()).toEqual(['/', '/client'])
  expect(facts.features).toEqual([])
})

test('passes literal text and the default page props object into the render', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/page.tsx': `
      import { db } from '../db'
      async function Panel({children}: {children?: string}) {
        if (children) await db.item.findMany()
        else await db.flag.findMany()
        return null
      }
      export default function Page(props = null) {
        return props ? <Panel>Inventory</Panel> : null
      }
    `,
  }))
  expect(facts.features.find(item => item.kind === 'page-render')).toMatchObject({ reads: ['Item'], unknowns: [] })
})

test('traces the primary Suspense content and treats fallback writes as conditional', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/page.tsx': `
      import { Suspense } from 'react'
      import { db } from '../db'
      async function Panel() { await db.item.findMany(); return null }
      async function Fallback() { await db.flag.deleteMany(); return null }
      export default function Page() {
        return <Suspense fallback={<Fallback />}><Panel /></Suspense>
      }
    `,
  }))
  expect(facts.features.find(item => item.kind === 'page-render')).toMatchObject({
    reads: ['Item'], writes: [{ model: 'Flag', op: 'deleteMany', conditional: true }], unknowns: [],
  })
})

test('keeps a re-exported client page out of the server-render path', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/page.tsx': "export { default } from './Client'",
    'app/Client.tsx': "'use client'; import {db} from '../db'; export default function Client(){ db.flag.findMany(); return null }",
  }))
  expect(facts.pages.map(page => page.route)).toEqual(['/'])
  expect(facts.features).toEqual([])
})

test('treats known Next.js presentation tags as wrappers and still traces their server children', async () => {
  const facts = await scanProject(fixture({
    ...prisma,
    'app/page.tsx': `
      import Link from 'next/link'
      import Image from 'next/image'
      import Opaque from 'external-server-widget'
      import { db } from '../db'
      async function Panel() { await db.item.findMany(); return null }
      export default function Page() {
        return <main><Link href="/"><Panel /></Link><Image alt="" src="/photo.jpg" /><Opaque /></main>
      }
    `,
  }))
  const render = facts.features.find(item => item.kind === 'page-render')!
  expect(render.reads).toEqual(['Item'])
  expect(render.unknowns).toEqual([
    expect.objectContaining({ reason: expect.stringMatching(/server component/) }),
  ])
})
