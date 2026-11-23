import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import type { scanProject as ScanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const schema = 'model Note {\n id String @id\n title String\n}\nmodel Log {\n id String @id\n}\n'
const prisma = "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n"
const actions = Array.from({ length: 9 }, (_, i) => `export async function step${i}(x: any) {
  if (!x) throw new Error('Missing input ${i}')
  ${i % 3 === 0 ? "await db.note.create({ data: { id: String(x), title: 'a' } })" : i % 3 === 1 ? "await db.log.deleteMany({ where: { id: x } })" : 'return helper(x)'}
}`).join('\n')

// Worker threads need built JavaScript, so this checks the compiled engine.
test('a scan split across workers gives exactly the result of one thread', async () => {
  const root = fixture({
    'prisma/schema.prisma': schema,
    'lib/db.ts': prisma,
    'lib/helper.ts': "import { db } from './db'\nexport async function helper(x: any) { return db.note.findMany({ where: { title: x } }) }\n",
    'app/actions.ts': "'use server'\nimport { db } from '../lib/db'\nimport { helper } from '../lib/helper'\n" + actions,
    'app/api/notes/route.ts': "import { db } from '../../../lib/db'\nexport async function GET() { return Response.json(await db.note.findMany()) }\nexport async function POST() { return Response.json(await db.note.count()) }\n",
    'app/page.tsx': "import { db } from '../lib/db'\nexport default async function Page() { const notes = await db.note.findMany(); return <p>{notes.length}</p> }\n",
  })
  await mkdir(resolve('.work'), { recursive: true })
  const build = await mkdtemp(resolve('.work/parallel-scan-'))
  try {
    await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
    const { scanProject }: { scanProject: typeof ScanProject } = await import(pathToFileURL(join(build, 'engine/index.js')).href)
    const single = await scanProject(root, undefined, false, { workers: 1 })
    expect(single.features.length).toBeGreaterThan(9)
    for (const workers of [2, 3, 5]) {
      let used = 0
      const split = await scanProject(root, undefined, false, { workers, onWorkers: count => { used = count } })
      expect(used).toBe(workers)
      expect(JSON.stringify(split)).toBe(JSON.stringify(single))
    }
  } finally {
    await rm(build, { recursive: true, force: true })
  }
}, 120_000)
