import { expect, test } from 'vitest'
import { readInfrastructure } from '../src/engine/infrastructure/index.js'

const read = (sources: Record<string, string> = {}, config: Record<string, string> = {}, stack?: Parameters<typeof readInfrastructure>[2]) =>
  readInfrastructure(new Map(Object.entries(sources)), new Map(Object.entries(config)), stack)

test('each hosting file is found with its evidence', () => {
  const result = read({}, { 'wrangler.jsonc': '{}', 'vercel.json': '{}', 'fly.toml': '', Dockerfile: 'FROM node' })
  expect(result.hosting.map(item => item.id)).toEqual(['cloudflare', 'container', 'fly', 'vercel'])
  expect(result.hosting[0]).toEqual({ id: 'cloudflare', label: 'Cloudflare', evidence: [{ file: 'wrangler.jsonc', line: 1 }] })
})

test('a Cloudflare adapter dependency counts and a vercel dependency does not', () => {
  const adapter = '{\n  "devDependencies": {\n    "@opennextjs/cloudflare": "1.0.0"\n  }\n}'
  expect(read({ 'package.json': adapter }).hosting).toEqual([{ id: 'cloudflare', label: 'Cloudflare', evidence: [{ file: 'package.json', line: 3 }] }])
  expect(read({ 'package.json': '{"dependencies":{"@vercel/analytics":"1"}}' }).hosting).toEqual([])
})

test('a Prisma provider, a supabase folder and the stack give the database', () => {
  const schema = 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n'
  expect(read({ 'prisma/schema.prisma': schema }).database).toEqual([{ id: 'prisma:postgresql', label: 'PostgreSQL via Prisma', evidence: [{ file: 'prisma/schema.prisma', line: 2 }] }])
  expect(read({}, { 'supabase/config.toml': '' }).database.map(item => item.id)).toEqual(['supabase'])
  expect(read({ 'supabase/migrations/001.sql': 'select 1' }).database.map(item => item.id)).toEqual(['supabase'])
  expect(read({}, {}, [{ id: 'neon', evidence: [{ file: 'package.json', line: 1, kind: 'dependency', detail: '@neondatabase/serverless' }] }]).database.map(item => item.id)).toEqual(['neon'])
})

test('only dependencies in the table are services', () => {
  const json = JSON.stringify({ dependencies: { stripe: '1', 'left-pad': '1', '@aws-sdk/client-s3': '1' }, devDependencies: { resend: '1' } }, null, 2)
  const services = read({ 'package.json': json }).services
  expect(services.map(item => item.id)).toEqual(['aws', 'stripe'])
  expect(services.find(item => item.id === 'aws')).toMatchObject({ label: 'AWS', kind: 'cloud', packages: ['@aws-sdk/client-s3'] })
  expect(services.find(item => item.id === 'stripe')).toMatchObject({ kind: 'payments', packages: ['stripe'], evidence: [{ file: 'package.json', line: 3 }] })
})

test('middleware and its matcher', () => {
  const literal = "export const config = { matcher: ['/admin/:path*', '/api/:path*'] }\nexport function middleware() {}"
  expect(read({ 'src/middleware.ts': literal }).middleware).toEqual({ file: 'src/middleware.ts', line: 1, matcher: ['/admin/:path*', '/api/:path*'] })
  expect(read({ 'middleware.ts': 'const m = []\nexport const config = { matcher: m }' }).middleware).toEqual({ file: 'middleware.ts', line: 2, matcher: undefined })
  expect(read({ 'app/page.tsx': '' }).middleware).toBeUndefined()
})

test('variables are listed, read or both, linked and flagged public', () => {
  const result = read({
    'package.json': '{"dependencies":{"stripe":"1"}}',
    'prisma/schema.prisma': 'datasource db {\n provider = "postgresql"\n url = env("DATABASE_URL")\n}',
    'app/page.ts': "const a = process.env.STRIPE_SECRET_KEY\nconst b = process.env['DATABASE_URL']\nconst c = import.meta.env.VITE_API\nconst d = process.env.NODE_ENV",
  }, { '.env.example': 'STRIPE_SECRET_KEY=\nNEXT_PUBLIC_SITE=\n# NOT_THIS=x\n' })
  const by = Object.fromEntries(result.variables.map(item => [item.name, item]))
  expect(Object.keys(by).sort()).toEqual(['DATABASE_URL', 'NEXT_PUBLIC_SITE', 'STRIPE_SECRET_KEY', 'VITE_API'])
  expect(by.STRIPE_SECRET_KEY).toMatchObject({ listed: true, read: true, service: 'stripe', public: false, files: ['.env.example', 'app/page.ts'] })
  expect(by.NEXT_PUBLIC_SITE).toMatchObject({ listed: true, read: false, public: true })
  expect(by.DATABASE_URL).toMatchObject({ listed: false, read: true, service: 'database' })
  expect(by.VITE_API).toMatchObject({ read: true, public: true })
})

test('no value is kept', () => {
  const result = read(
    { 'app/page.ts': "const k = process.env.STRIPE_SECRET_KEY ?? 'fallback-secret-value'" },
    { '.env.example': 'STRIPE_SECRET_KEY=sk_live_abc123\n' },
  )
  const text = JSON.stringify(result)
  expect(text).not.toContain('sk_live_abc123')
  expect(text).not.toContain('fallback-secret-value')
})

test('nothing found gives an empty infrastructure', () => {
  expect(read()).toEqual({ hosting: [], database: [], services: [], variables: [] })
})
