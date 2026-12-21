// Prisma 7/8 style apps: the `prisma-client` generator with a custom output, a driver adapter,
// `$extends`, both `$transaction` forms, and `prisma.config.ts` naming the schema. Fixtures only.

const pkg = JSON.stringify({ dependencies: { next: '16.0.0', react: '19.1.0', '@prisma/client': '8.0.0', '@prisma/adapter-pg': '8.0.0' }, devDependencies: { prisma: '8.0.0' } })
const tsconfig = JSON.stringify({ compilerOptions: { strict: true, jsx: 'preserve', baseUrl: '.', paths: { '@/*': ['./*'], '@db/*': ['./generated/prisma/*'] } } })

const schema = (output: string) => `generator client {
  provider = "prisma-client"
  output   = "${output}"
}

datasource db {
  provider = "postgresql"
}

model User {
  id    Int    @id @default(autoincrement())
  email String @unique
  posts Post[]
}

model Post {
  id       Int    @id @default(autoincrement())
  title    String
  authorId Int
  author   User   @relation(fields: [authorId], references: [id], onDelete: Cascade)
}

model AuditLog {
  id      Int    @id @default(autoincrement())
  message String
}
`

const actions = `'use server'
import { prisma } from '@/lib/prisma'

export async function listPosts() {
  return prisma.post.findMany({ include: { author: true } })
}

export async function createBoth(email: string) {
  return prisma.$transaction([
    prisma.user.create({ data: { email } }),
    prisma.auditLog.create({ data: { message: 'created ' + email } }),
  ])
}

export async function renameAndLog(id: number, title: string) {
  return prisma.$transaction(async tx => {
    await tx.post.update({ where: { id }, data: { title } })
    await tx.auditLog.create({ data: { message: 'renamed ' + id } })
  })
}

export async function removeUser(id: number) {
  await prisma.user.delete({ where: { id } })
}
`

const clientFile = (imports: string, construct: string) => `${imports}
${construct}
`

const expected = {
  models: ['AuditLog', 'Post', 'User'],
}

// Prisma 8 default shape: generated client at ../generated/prisma/client, built with the pg adapter.
export const adapterApp: Record<string, string> = {
  'package.json': pkg,
  'tsconfig.json': tsconfig,
  'prisma/schema.prisma': schema('../generated/prisma'),
  'lib/prisma.ts': clientFile(
    "import { PrismaPg } from '@prisma/adapter-pg'\nimport { PrismaClient } from '../generated/prisma/client'",
    "const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })\nexport const prisma = new PrismaClient({ adapter })"),
  'app/actions.ts': actions,
}

// The same, imported through a tsconfig alias and extended with a query extension.
export const aliasExtendsApp: Record<string, string> = {
  ...adapterApp,
  'lib/prisma.ts': clientFile(
    "import { PrismaPg } from '@prisma/adapter-pg'\nimport { PrismaClient } from '@db/client'",
    `const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
const base = new PrismaClient({ adapter })
export const prisma = base.$extends({ result: { user: { label: { needs: { email: true }, compute: (user: { email: string }) => user.email } } } }).$extends({})`),
}

// A \`query\` extension can run any code around every call, so Pabalu must say it cannot see through it.
export const queryExtendsApp: Record<string, string> = {
  ...adapterApp,
  'lib/prisma.ts': clientFile(
    "import { PrismaPg } from '@prisma/adapter-pg'\nimport { PrismaClient } from '../generated/prisma/client'",
    `const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL })
export const prisma = new PrismaClient({ adapter }).$extends({ query: { user: { async findMany({ args, query }) { return query(args) } } } })`),
}

// prisma.config.ts names a schema that is not in a default place.
export const configApp: Record<string, string> = {
  ...adapterApp,
  'prisma/schema.prisma': undefined as unknown as string,
  'db/main.prisma': schema('../generated/prisma'),
  'prisma.config.ts': `import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: 'db/main.prisma',
})
`,
}
delete (configApp as Record<string, string | undefined>)['prisma/schema.prisma']

// prisma.config.ts names a folder: the multi-file schema.
export const folderApp: Record<string, string> = {
  ...adapterApp,
  'prisma.config.ts': `import path from 'node:path'
import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: path.join('db', 'schema'),
})
`,
  'db/schema/base.prisma': `generator client {
  provider = "prisma-client"
  output   = "../../generated/prisma"
}

datasource db {
  provider = "postgresql"
}
`,
  'db/schema/user.prisma': `model User {
  id    Int    @id @default(autoincrement())
  email String @unique
  posts Post[]
}
`,
  'db/schema/post.prisma': `model Post {
  id       Int    @id @default(autoincrement())
  title    String
  authorId Int
  author   User   @relation(fields: [authorId], references: [id], onDelete: Cascade)
}

model AuditLog {
  id      Int    @id @default(autoincrement())
  message String
}
`,
}
delete (folderApp as Record<string, string | undefined>)['prisma/schema.prisma']
export { expected }
