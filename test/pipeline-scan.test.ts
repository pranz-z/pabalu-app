import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const code = {
  'package.json': JSON.stringify({ dependencies: { next: '15' }, scripts: { lint: 'eslint .', dev: 'next dev' } }),
  'prisma/schema.prisma': 'model Note {\n id String @id\n}\n',
  'app/api/notes/route.ts': "import { PrismaClient } from '@prisma/client'\nconst db = new PrismaClient()\nexport async function GET() { return Response.json(await db.note.findMany()) }\n",
}
const workflow = 'name: CI\non: [push, pull_request]\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run lint\n'

test('a scan reads the workflow and the scripts', async () => {
  const facts = await scanProject(fixture({ ...code, '.github/workflows/ci.yml': workflow }))
  expect(facts.pipeline?.workflows.map(item => [item.name, item.readable])).toEqual([['CI', true]])
  expect(facts.pipeline?.scripts.map(item => [item.name, item.runBy.length])).toEqual([['lint', 1], ['dev', 0]])
})

test('workflow files do not reach the source viewer', async () => {
  let seen: string[] = []
  await scanProject(fixture({ ...code, '.github/workflows/ci.yml': workflow }), files => { seen = [...files.keys()] })
  expect(seen.some(file => file.startsWith('.github'))).toBe(false)
})

test('feature results and infrastructure are identical with and without workflow files', async () => {
  const withFiles = await scanProject(fixture({ ...code, '.github/workflows/ci.yml': workflow }))
  const without = await scanProject(fixture(code))
  expect(JSON.stringify(withFiles.features)).toBe(JSON.stringify(without.features))
  expect(withFiles.symbolHashes).toEqual(without.symbolHashes)
  expect(JSON.stringify(withFiles.infrastructure)).toBe(JSON.stringify(without.infrastructure))
})

test('only workflows directly under .github/workflows at the root are read', async () => {
  const facts = await scanProject(fixture({ ...code, '.github/workflows/sub/deep.yml': workflow, 'web/.github/workflows/ci.yml': workflow, '.github/workflows/notes.txt': 'x' }))
  expect(facts.pipeline?.workflows).toEqual([])
})
