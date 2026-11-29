import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const source = {
  'package.json': JSON.stringify({ dependencies: { next: '15', stripe: '1' } }),
  'app/page.tsx': "export default function Page() { return <p>{process.env.STRIPE_KEY}</p> }\n",
}

test('a static Drizzle dialect identifies its database with config evidence', async () => {
  const facts = await scanProject(fixture({ ...source, 'drizzle.config.ts': "export default {\n dialect: 'postgresql' }" }))
  expect(facts.infrastructure?.database).toContainEqual({id:'drizzle:postgresql',label:'PostgreSQL via Drizzle',evidence:[{file:'drizzle.config.ts',line:2}]})
})

test('a scan reads config files and variable names', async () => {
  const facts = await scanProject(fixture({ ...source, 'wrangler.jsonc': '{}', '.env.example': 'STRIPE_KEY=\n' }))
  expect(facts.infrastructure?.hosting.map(item => item.id)).toEqual(['cloudflare'])
  expect(facts.infrastructure?.services.map(item => item.id)).toEqual(['stripe'])
  expect(facts.infrastructure?.variables).toEqual([{ name: 'STRIPE_KEY', listed: true, read: true, files: ['.env.example', 'app/page.tsx'], public: false, service: 'stripe' }])
})

test('other env files are never read and no value is kept', async () => {
  const root = fixture({
    ...source,
    '.env': 'SECRET_ONLY_IN_ENV=abc123secretvalue\n', '.env.local': 'LOCAL_ONLY=localvalue99\n', '.env.production': 'PROD_ONLY=prodvalue77\n',
    '.env.example': 'STRIPE_KEY=sk_live_valueXYZ\n',
  })
  const text = JSON.stringify(await scanProject(root))
  for (const value of ['abc123secretvalue', 'localvalue99', 'prodvalue77', 'sk_live_valueXYZ', 'SECRET_ONLY_IN_ENV', 'LOCAL_ONLY', 'PROD_ONLY']) {
    expect(text, value).not.toContain(value)
  }
})

test('config files do not reach the source viewer', async () => {
  let seen: string[] = []
  await scanProject(fixture({ ...source, 'wrangler.jsonc': '{}', 'vercel.json': '{}', Dockerfile: 'FROM node', '.env.example': 'A=\n' }), files => { seen = [...files.keys()] })
  expect(seen.sort()).toEqual(['app/page.tsx', 'package.json'])
})

test('feature results are identical with and without config files', async () => {
  const code = { ...source, 'prisma/schema.prisma': 'model Note {\n id String @id\n}\n', 'app/api/notes/route.ts': "import { PrismaClient } from '@prisma/client'\nconst db = new PrismaClient()\nexport async function GET() { return Response.json(await db.note.findMany()) }\n" }
  const withConfig = await scanProject(fixture({ ...code, 'wrangler.jsonc': '{}', '.env.example': 'X=\n', 'supabase/config.toml': '' }))
  const without = await scanProject(fixture(code))
  expect(JSON.stringify(withConfig.features)).toBe(JSON.stringify(without.features))
  expect(withConfig.symbolHashes).toEqual(without.symbolHashes)
  expect(JSON.stringify(withConfig.models)).toBe(JSON.stringify(without.models))
})

test('a monorepo keeps its config one level down', async () => {
  const facts = await scanProject(fixture({ ...source, 'web/wrangler.jsonc': '{}', 'a/b/c/fly.toml': '' }))
  expect(facts.infrastructure?.hosting.map(item => item.id)).toEqual(['cloudflare'])
})
