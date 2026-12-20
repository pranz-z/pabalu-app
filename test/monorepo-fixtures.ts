// Two fixture monorepos. The answer keys are in monorepo-packages.test.ts and were written before the first scan.

/** pnpm workspaces + Turborepo, Drizzle in packages/db. `exports` map with a deep import, and a workspace package that `db` itself depends on. */
export const pnpmRepo: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'acme', private: true, devDependencies: { turbo: '2' } }),
  'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - \"packages/*\"\n  - '!packages/legacy'\n",
  'turbo.json': JSON.stringify({ tasks: { build: {} } }),
  'apps/web/package.json': JSON.stringify({ name: '@acme/web', dependencies: { next: '15', '@acme/db': 'workspace:*' } }),
  'apps/web/app/api/posts/route.ts': [
    "import { db } from '@acme/db'",
    "import { posts, audit } from '@acme/db/schema'",
    'export async function GET() { return Response.json(await db.select().from(posts)) }',
    'export async function POST(req: Request) { const body = await req.json(); await db.insert(posts).values({ title: body.title, authorId: body.authorId }); await db.insert(audit).values({ note: "post" }); return new Response(null, { status: 201 }) }',
  ].join('\n'),
  'apps/web/app/api/users/route.ts': [
    "import { db, users } from '@acme/db'",
    'export async function GET() { return Response.json(await db.select().from(users)) }',
  ].join('\n'),
  'apps/web/app/api/ghost/route.ts': [
    "import { ghost } from '@acme/ghost'",
    'export async function GET() { return Response.json(await ghost.fetchAll()) }',
  ].join('\n'),
  'apps/docs/package.json': JSON.stringify({ name: '@acme/docs', dependencies: { next: '15', '@acme/ui': 'workspace:*' } }),
  'apps/docs/app/page.tsx': "import { Button } from '@acme/ui'\nexport default function Page() { return <Button /> }",
  'packages/ui/package.json': JSON.stringify({ name: '@acme/ui', main: './index.tsx' }),
  'packages/ui/index.tsx': 'export function Button() { return <button /> }',
  'packages/db/package.json': JSON.stringify({
    name: '@acme/db', exports: { '.': { types: './src/index.ts', default: './src/index.ts' }, './schema': './src/schema.ts' },
    dependencies: { 'drizzle-orm': '0.44', pg: '8', '@acme/env': 'workspace:*' },
  }),
  'packages/db/src/schema.ts': [
    "import { pgTable, integer, text } from 'drizzle-orm/pg-core'",
    "export const users = pgTable('users', { id: integer('id').primaryKey(), email: text('email') })",
    "export const posts = pgTable('posts', { id: integer('id').primaryKey(), title: text('title'), authorId: integer('author_id').references(() => users.id) })",
    "export const audit = pgTable('audit', { id: integer('id').primaryKey(), note: text('note') })",
  ].join('\n'),
  'packages/db/src/index.ts': [
    "import { drizzle } from 'drizzle-orm/node-postgres'",
    "import { databaseUrl } from '@acme/env'",
    "import * as schema from './schema'",
    'export const db = drizzle(databaseUrl, { schema })',
    "export * from './schema'",
  ].join('\n'),
  'packages/env/package.json': JSON.stringify({ name: '@acme/env', main: './src/index.ts' }),
  'packages/env/src/index.ts': 'export const databaseUrl = process.env.DATABASE_URL!',
  'packages/legacy/package.json': JSON.stringify({ name: '@acme/legacy' }),
  'packages/legacy/index.ts': "import { db } from '@acme/db'\nexport async function dropAll() { await db.delete(null as any) }",
}

/** npm workspaces (object form), Prisma in packages/data, `main` only, and a deep import by file path. */
export const npmRepo: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'shop', private: true, workspaces: { packages: ['apps/*', 'packages/*'] } }),
  'apps/site/package.json': JSON.stringify({ name: 'site', dependencies: { next: '15', '@shop/data': '*' } }),
  'apps/site/app/api/posts/route.ts': [
    "import { prisma } from '@shop/data'",
    "import { touchUser } from '@shop/data/src/audit'",
    'export async function GET() { return Response.json(await prisma.post.findMany()) }',
    'export async function POST(req: Request) { const body = await req.json(); const post = await prisma.post.create({ data: { title: body.title, authorId: 1 } }); await touchUser(1); return Response.json(post) }',
  ].join('\n'),
  'apps/other/package.json': JSON.stringify({ name: 'other', dependencies: { next: '15' } }),
  'apps/other/app/page.tsx': 'export default function Page() { return <p>hi</p> }',
  'packages/data/package.json': JSON.stringify({ name: '@shop/data', main: './src/index.ts', dependencies: { '@prisma/client': '6' } }),
  'packages/data/src/index.ts': "import { PrismaClient } from '@prisma/client'\nexport const prisma = new PrismaClient()\n",
  'packages/data/src/audit.ts': "import { prisma } from './index'\nexport async function touchUser(id: number) { await prisma.user.update({ where: { id }, data: { email: 'x' } }) }\n",
  'packages/data/prisma/schema.prisma': [
    'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}',
    'generator client {\n  provider = "prisma-client-js"\n}',
    'model User {\n  id Int @id\n  email String\n  posts Post[]\n}',
    'model Post {\n  id Int @id\n  title String\n  authorId Int\n  author User @relation(fields: [authorId], references: [id])\n}',
  ].join('\n\n'),
}
