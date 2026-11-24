import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { entryHeadline, featureName } from '../src/explain/index.js'
import { areaGraph } from '../web/graphs.js'
import { systemView } from '../src/shared/system.js'
import { fixture } from './fixture.js'

const data = {
  'prisma/schema.prisma': 'model LayoutConfig {\n id String @id\n}\nmodel MetadataConfig {\n id String @id\n}\nmodel PageData {\n id String @id\n}',
  'db.ts': "import { PrismaClient } from '@prisma/client'; export const db = new PrismaClient()",
}

test('links a shared server layout and its dynamic metadata to pages without copying effects', async () => {
  const facts = await scanProject(fixture({
    ...data,
    'app/layout.tsx': `
      import { db } from '../db'
      export async function generateMetadata() {
        await db.metadataConfig.findMany()
        return { title: 'Server metadata' }
      }
      export default async function Layout({ children }) {
        await db.layoutConfig.findMany()
        return <main>{children}</main>
      }
    `,
    'app/(main)/layout.tsx': `
      import { db } from '../../db'
      export default async function Layout({ children }) {
        await db.layoutConfig.findMany()
        return <section>{children}</section>
      }
    `,
    'app/(main)/products/page.tsx': `
      import { db } from '../../../db'
      export default async function Page() {
        await db.pageData.findMany()
        return <article />
      }
    `,
    'app/(outside)/others/page.tsx': "'use client'; export default function Page(){return null}",
    'app/(outside)/route.ts': "export function GET(){return Response.json({})}",
    'app/_templates/layout.tsx': `
      import { db } from '../../db'
      export default async function Layout() { await db.pageData.deleteMany(); return null }
    `,
  }))
  const layout = facts.features.find(feature => feature.id === 'app/layout.tsx#default@layout')!
  const group = facts.features.find(feature => feature.id === 'app/(main)/layout.tsx#default@layout')!
  const metadata = facts.features.find(feature => feature.id === 'app/layout.tsx#generateMetadata@metadata')!
  const page = facts.features.find(feature => feature.id === 'app/(main)/products/page.tsx#default@render')!
  expect(layout).toMatchObject({ kind:'layout-render', reads:['LayoutConfig'], unknowns:[] })
  expect(group).toMatchObject({ kind:'layout-render', reads:['LayoutConfig'], unknowns:[] })
  expect(metadata).toMatchObject({ kind:'metadata', reads:['MetadataConfig'], unknowns:[] })
  expect(page).toMatchObject({ kind:'page-render', reads:['PageData'], unknowns:[] })
  expect(facts.features.filter(feature => feature.file.includes('_templates'))).toEqual([])
  expect(facts.pages.find(item => item.route === '/products')?.featureIds).toEqual(expect.arrayContaining([layout.id, group.id, metadata.id, page.id]))
  expect(facts.pages.find(item => item.route === '/others')?.featureIds).toEqual(expect.arrayContaining([layout.id, metadata.id]))
  expect(facts.pages.find(item => item.route === '/others')?.featureIds).not.toContain(group.id)
  const handler = facts.features.find(feature => feature.method === 'GET')!
  expect(facts.pages.flatMap(item => item.featureIds)).not.toContain(handler.id)
  const graph = areaGraph(systemView(facts), '/products', false)
  for (const table of ['PageData', 'LayoutConfig', 'MetadataConfig']) {
    expect(graph.edges).toContainEqual(expect.objectContaining({ source:'page:' + page.file, target:'model:' + table }))
  }
  expect(featureName(layout)).toMatch(/layout/i)
  expect(entryHeadline(metadata)).toMatch(/metadata/i)
})

test('follows re-exported dynamic page metadata and leaves static metadata out', async () => {
  const facts = await scanProject(fixture({
    ...data,
    'app/products/[slug]/page.tsx': `
      export { loader as generateMetadata } from './metadata'
      export default function Page() { return <article /> }
    `,
    'app/products/[slug]/metadata.ts': `
      import { db } from '../../../db'
      export async function loader({params}) {
        const {slug} = await params
        await db.metadataConfig.findUnique({where:{id:slug}})
        return { title: 'Details' }
      }
    `,
    'app/legal/page.tsx': "export const metadata = {title:'Legal'}; export default function Page(){return null}",
    'app/(unused)/layout.tsx': `
      import { db } from '../../db'
      export default async function Layout() { await db.layoutConfig.findMany(); return <main /> }
    `,
  }))
  expect(facts.features).toHaveLength(1)
  expect(facts.features[0]).toMatchObject({ file:'app/products/[slug]/page.tsx', kind:'metadata',
    route:'/products/[slug]', reads:['MetadataConfig'], unknowns:[] })
  expect(facts.pages.find(page => page.route === '/products/[slug]')?.featureIds).toEqual([facts.features[0].id])
})
