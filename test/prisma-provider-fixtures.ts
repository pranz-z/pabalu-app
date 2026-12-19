// Three small Next.js App Router apps on Prisma, one per non-PostgreSQL provider.
// Each schema uses the provider's own features (native types, maps, composite keys,
// many-to-many, self-relations, referential actions). The answer keys are in
// test/prisma-providers.test.ts and were written from this source by hand.

const client = [
  "import { PrismaClient } from '@prisma/client'",
  'const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }',
  'export const prisma = globalForPrisma.prisma ?? new PrismaClient()',
  "if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma",
  '',
].join('\n')

const tsconfig = JSON.stringify({ compilerOptions: { strict: true, jsx: 'preserve', baseUrl: '.', paths: { '@/*': ['./*'] } } })

const pkg = JSON.stringify({ dependencies: { next: '15.5.0', react: '19.1.0', '@prisma/client': '6.16.0' }, devDependencies: { prisma: '6.16.0' } })

// A bookshop on MySQL: enums, @db.* native types, a MySQL-only prefix index and full-text index,
// an implicit many-to-many (Book/Author), an explicit one (BookGenre), a self-relation (Genre tree).
export const mysqlApp: Record<string, string> = {
  'package.json': pkg,
  'tsconfig.json': tsconfig,
  'lib/prisma.ts': client,
  'prisma/schema.prisma': `generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["fullTextIndex"]
}

datasource db {
  provider = "mysql"
  url      = env("DATABASE_URL")
}

enum Role {
  READER
  EDITOR
  ADMIN
}

enum OrderStatus {
  PENDING
  PAID
  SHIPPED
}

model User {
  id        Int      @id @default(autoincrement())
  email     String   @unique @db.VarChar(255)
  name      String?  @db.VarChar(120)
  role      Role     @default(READER)
  bio       String?  @db.Text
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamp(6)
  orders    Order[]
  reviews   Review[]

  @@map("users")
}

model Book {
  id      Int         @id @default(autoincrement())
  isbn    String      @unique @db.Char(13)
  title   String      @db.VarChar(255)
  summary String?     @db.MediumText
  price   Decimal     @db.Decimal(10, 2)
  stock   Int         @default(0) @db.UnsignedSmallInt
  authors Author[]
  genres  BookGenre[]
  lines   OrderLine[]
  reviews Review[]

  @@index([title(length: 50)])
  @@fulltext([title, summary])
  @@map("books")
}

model Author {
  id    Int    @id @default(autoincrement())
  name  String @db.VarChar(160)
  books Book[]

  @@map("authors")
}

model Genre {
  id       Int         @id @default(autoincrement())
  slug     String      @unique @db.VarChar(64)
  parentId Int?        @map("parent_id")
  parent   Genre?      @relation("GenreTree", fields: [parentId], references: [id], onDelete: SetNull)
  children Genre[]     @relation("GenreTree")
  books    BookGenre[]

  @@map("genres")
}

model BookGenre {
  bookId  Int   @map("book_id")
  genreId Int   @map("genre_id")
  book    Book  @relation(fields: [bookId], references: [id], onDelete: Cascade)
  genre   Genre @relation(fields: [genreId], references: [id], onDelete: Cascade)

  @@id([bookId, genreId])
  @@map("book_genres")
}

model Order {
  id     Int         @id @default(autoincrement())
  userId Int         @map("user_id")
  status OrderStatus @default(PENDING)
  total  Decimal     @db.Decimal(10, 2)
  user   User        @relation(fields: [userId], references: [id], onDelete: Restrict)
  lines  OrderLine[]

  @@index([userId])
  @@map("orders")
}

model OrderLine {
  orderId  Int   @map("order_id")
  lineNo   Int   @map("line_no") @db.UnsignedTinyInt
  bookId   Int   @map("book_id")
  quantity Int   @db.UnsignedSmallInt
  order    Order @relation(fields: [orderId], references: [id], onDelete: Cascade)
  book     Book  @relation(fields: [bookId], references: [id], onDelete: Restrict)

  @@id([orderId, lineNo])
  @@map("order_lines")
}

model Review {
  id     Int     @id @default(autoincrement())
  userId Int
  bookId Int
  stars  Int     @db.TinyInt
  body   String? @db.Text
  user   User    @relation(fields: [userId], references: [id], onDelete: Cascade)
  book   Book    @relation(fields: [bookId], references: [id], onDelete: Cascade)

  @@unique([userId, bookId], map: "one_review_per_book")
}
`,
  'app/books/page.tsx': `import { prisma } from '@/lib/prisma'

export default async function BooksPage() {
  const books = await prisma.book.findMany({
    include: { authors: true, genres: { include: { genre: true } } },
    orderBy: { title: 'asc' },
  })
  return <ul>{books.map(book => <li key={book.id}>{book.title}</li>)}</ul>
}
`,
  'app/genres/page.tsx': `import { prisma } from '@/lib/prisma'

export default async function GenresPage() {
  const roots = await prisma.genre.findMany({ where: { parentId: null }, include: { children: true } })
  return <ul>{roots.map(genre => <li key={genre.id}>{genre.slug} ({genre.children.length})</li>)}</ul>
}
`,
  'app/actions.ts': `'use server'
import { prisma } from '@/lib/prisma'

export async function createBook(form: FormData) {
  const author = String(form.get('author'))
  await prisma.book.create({
    data: {
      isbn: String(form.get('isbn')),
      title: String(form.get('title')),
      price: String(form.get('price')),
      authors: { connectOrCreate: { where: { id: Number(form.get('authorId')) }, create: { name: author } } },
    },
  })
}

export async function rateBook(userId: number, bookId: number, stars: number) {
  await prisma.review.upsert({
    where: { userId_bookId: { userId, bookId } },
    create: { userId, bookId, stars },
    update: { stars },
  })
}

export async function placeOrder(userId: number, bookId: number, price: string) {
  await prisma.$transaction([
    prisma.order.create({ data: { userId, total: price, status: 'PENDING' } }),
    prisma.book.update({ where: { id: bookId }, data: { stock: { decrement: 1 } } }),
  ])
}
`,
  'app/api/users/[id]/orders/route.ts': `import { prisma } from '@/lib/prisma'

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const orders = await prisma.order.findMany({
    where: { userId: Number(id), status: 'PAID' },
    include: { lines: { include: { book: true } } },
  })
  return Response.json(orders)
}
`,
  'app/api/users/[id]/route.ts': `import { prisma } from '@/lib/prisma'

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await prisma.user.delete({ where: { id: Number(id) } })
  return new Response(null, { status: 204 })
}
`,
  'app/api/reports/route.ts': `import { prisma } from '@/lib/prisma'

export async function GET() {
  const rows = await prisma.$queryRaw<{ title: string; sold: number }[]>\`SELECT b.title, SUM(l.quantity) AS sold FROM books b JOIN order_lines l ON l.book_id = b.id GROUP BY b.id\`
  return Response.json(rows)
}
`,
}

// A task tracker on SQLite: no enums and no native types, cuid() and autoincrement() ids,
// a composite id (Membership), a named compound unique, two relations to User, a self-relation
// (subtasks) and an implicit many-to-many (Task/Label).
export const sqliteApp: Record<string, string> = {
  'package.json': pkg,
  'tsconfig.json': tsconfig,
  'lib/prisma.ts': client,
  'prisma/schema.prisma': `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "sqlite"
  url      = "file:./dev.db"
}

model Workspace {
  id        String       @id @default(cuid())
  name      String
  slug      String       @unique
  createdAt DateTime     @default(now())
  members   Membership[]
  projects  Project[]
}

model User {
  id          String       @id @default(cuid())
  email       String       @unique
  name        String?
  memberships Membership[]
  assigned    Task[]       @relation("Assignee")
  created     Task[]       @relation("Creator")
}

/// SQLite has no enums, so role and status are strings.
model Membership {
  workspaceId String
  userId      String
  role        String    @default("member")
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([workspaceId, userId])
}

model Project {
  id          Int       @id @default(autoincrement())
  workspaceId String
  name        String
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  tasks       Task[]

  @@unique([workspaceId, name], name: "projectName")
  @@map("projects")
}

model Task {
  id         Int       @id @default(autoincrement())
  projectId  Int
  title      String
  status     String    @default("todo")
  assigneeId String?
  creatorId  String
  parentId   Int?
  dueAt      DateTime? @map("due_at")
  project    Project   @relation(fields: [projectId], references: [id], onDelete: Cascade)
  assignee   User?     @relation("Assignee", fields: [assigneeId], references: [id], onDelete: SetNull)
  creator    User      @relation("Creator", fields: [creatorId], references: [id])
  parent     Task?     @relation("Subtasks", fields: [parentId], references: [id], onDelete: Cascade)
  subtasks   Task[]    @relation("Subtasks")
  labels     Label[]

  @@index([projectId, status])
  @@map("tasks")
}

model Label {
  id    Int    @id @default(autoincrement())
  name  String @unique
  color String @default("#888888")
  tasks Task[]
}
`,
  'app/[workspace]/page.tsx': `import { prisma } from '@/lib/prisma'

export default async function WorkspacePage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace: slug } = await params
  const workspace = await prisma.workspace.findUnique({
    where: { slug },
    include: {
      projects: { include: { tasks: { where: { status: { not: 'done' } }, include: { assignee: true, labels: true } } } },
      members: { include: { user: true } },
    },
  })
  return <h1>{workspace?.name}</h1>
}
`,
  'app/actions.ts': `'use server'
import { prisma } from '@/lib/prisma'

export async function createTask(projectId: number, userId: string, title: string, labels: string[]) {
  await prisma.task.create({
    data: {
      title,
      project: { connect: { id: projectId } },
      creator: { connect: { id: userId } },
      labels: { connectOrCreate: labels.map(name => ({ where: { name }, create: { name } })) },
    },
  })
}

export async function saveLabel(name: string, color: string) {
  await prisma.label.upsert({ where: { name }, create: { name, color }, update: { color } })
}

export async function renameProject(workspaceId: string, name: string, next: string) {
  await prisma.project.update({ where: { projectName: { workspaceId, name } }, data: { name: next } })
}

export async function mergeProjects(from: number, to: number) {
  await prisma.$transaction(async tx => {
    await tx.task.updateMany({ where: { projectId: from }, data: { projectId: to } })
    await tx.project.delete({ where: { id: from } })
  })
}
`,
  'app/api/stats/route.ts': `import { prisma } from '@/lib/prisma'

export async function GET() {
  const byStatus = await prisma.task.groupBy({ by: ['status'], _count: true })
  const overdue = await prisma.$queryRaw<{ n: number }[]>\`SELECT COUNT(*) AS n FROM tasks WHERE due_at < datetime('now')\`
  return Response.json({ byStatus, overdue })
}
`,
  'app/api/workspaces/[id]/route.ts': `import { prisma } from '@/lib/prisma'

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await prisma.workspace.delete({ where: { id } })
  return new Response(null, { status: 204 })
}
`,
}

// A small CRM on SQL Server: multi-schema (@@schema "hr" and "sales"), @db.UniqueIdentifier,
// @db.NVarChar(Max), @db.Money, uuid() and cuid() ids, a string primary key, a self-relation
// that SQL Server requires to be NoAction, a named compound unique and an implicit
// many-to-many (Contact/Deal). SQL Server has no enums, so the deal stage is a string.
export const sqlserverApp: Record<string, string> = {
  'package.json': pkg,
  'tsconfig.json': tsconfig,
  'lib/prisma.ts': client,
  'prisma/schema.prisma': `generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["multiSchema"]
}

datasource db {
  provider = "sqlserver"
  url      = env("DATABASE_URL")
  schemas  = ["hr", "sales"]
}

model Department {
  code      String     @id @db.NVarChar(10)
  name      String     @db.NVarChar(100)
  employees Employee[]

  @@schema("hr")
}

model Employee {
  id             String     @id @default(uuid()) @db.UniqueIdentifier
  email          String     @unique @db.NVarChar(320)
  fullName       String     @map("full_name") @db.NVarChar(200)
  active         Boolean    @default(true) @db.Bit
  hiredAt        DateTime   @default(now()) @map("hired_at") @db.DateTime2
  managerId      String?    @map("manager_id") @db.UniqueIdentifier
  departmentCode String     @map("department_code") @db.NVarChar(10)
  manager        Employee?  @relation("Reports", fields: [managerId], references: [id], onDelete: NoAction, onUpdate: NoAction)
  reports        Employee[] @relation("Reports")
  department     Department @relation(fields: [departmentCode], references: [code])
  accounts       Account[]

  @@map("employees")
  @@schema("hr")
}

model Account {
  id       Int       @id @default(autoincrement())
  name     String    @db.NVarChar(200)
  notes    String?   @db.NVarChar(Max)
  ownerId  String    @map("owner_id") @db.UniqueIdentifier
  owner    Employee  @relation(fields: [ownerId], references: [id])
  contacts Contact[]
  deals    Deal[]

  @@map("accounts")
  @@schema("sales")
}

model Contact {
  id        String @id @default(cuid())
  accountId Int    @map("account_id")
  email     String @db.VarChar(320)
  account   Account @relation(fields: [accountId], references: [id], onDelete: Cascade)
  deals     Deal[]

  @@unique([accountId, email], name: "accountEmail")
  @@schema("sales")
}

model Deal {
  id        Int       @id @default(autoincrement())
  accountId Int       @map("account_id")
  title     String    @db.NVarChar(200)
  amount    Decimal   @db.Money
  stage     String    @default("lead") @db.VarChar(20)
  account   Account   @relation(fields: [accountId], references: [id], onDelete: Cascade)
  contacts  Contact[]

  @@schema("sales")
}
`,
  'app/org/page.tsx': `import { prisma } from '@/lib/prisma'

export default async function OrgPage() {
  const departments = await prisma.department.findMany({
    include: { employees: { where: { active: true }, include: { manager: true, reports: true } } },
  })
  return <ul>{departments.map(d => <li key={d.code}>{d.name}</li>)}</ul>
}
`,
  'app/actions.ts': `'use server'
import { prisma } from '@/lib/prisma'

export async function hire(email: string, fullName: string, code: string, name: string) {
  await prisma.employee.create({
    data: { email, fullName, department: { connectOrCreate: { where: { code }, create: { code, name } } } },
  })
}

export async function saveContact(accountId: number, email: string) {
  await prisma.contact.upsert({
    where: { accountEmail: { accountId, email } },
    create: { accountId, email },
    update: {},
  })
}

export async function closeDeal(dealId: number, accountId: number, note: string) {
  await prisma.$transaction([
    prisma.deal.update({ where: { id: dealId }, data: { stage: 'won' } }),
    prisma.account.update({ where: { id: accountId }, data: { notes: note } }),
  ])
}
`,
  'app/api/pipeline/route.ts': `import { prisma } from '@/lib/prisma'

export async function GET() {
  const deals = await prisma.deal.findMany({
    where: { stage: { not: 'lost' } },
    include: { contacts: true, account: { select: { name: true, owner: true } } },
  })
  const totals = await prisma.$queryRaw<{ stage: string; total: number }[]>\`SELECT stage, SUM(amount) AS total FROM sales.Deal GROUP BY stage\`
  return Response.json({ deals, totals })
}
`,
  'app/api/accounts/[id]/route.ts': `import { prisma } from '@/lib/prisma'

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await prisma.account.delete({ where: { id: Number(id) } })
  return new Response(null, { status: 204 })
}
`,
}
