import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

const kyselyBase = {
  'package.json': JSON.stringify({ dependencies: { next: '15', kysely: '0.28' } }),
  'db/types.ts': 'export interface DB { posts: { id: number; title: string; userId: number }; users: { id: number; name: string }; messages: { id: number; postId: number } }',
}

async function kysely(files: Record<string, string>) {
  const facts = await scanProject(fixture({ ...kyselyBase, ...files }), undefined, false, { workers: 1 })
  const feature = facts.features.find(item => item.file.startsWith('app/'))!
  return {
    facts,
    reads: [...new Set(feature.nodes.filter(node => node.kind === 'read').map(node => node.model))].sort(),
    writes: feature.nodes.filter(node => node.kind === 'write').map(node => node.model + '.' + node.op + (node.via ? '.' + node.via : '')).sort(),
    reasons: feature.unknowns.map(item => item.reason),
    where: feature.unknowns.map(item => item.file + ':' + item.line + ':' + (item as any).column),
  }
}

test('Kysely: sql re-exported through the app, and callbacks inside select arrays', async () => {
  const result = await kysely({
    'db/index.ts': "import { Kysely } from 'kysely'\nimport type { DB } from './types'\nexport const db = new Kysely<DB>({} as any)\nexport { sql } from 'kysely'\n",
    'app/page.tsx': [
      "import { db, sql } from '../db'",
      "export default async function Page() { const rows = await db.selectFrom('posts').innerJoin('users', 'users.id', 'posts.userId').select(['posts.id', sql<boolean>`posts.title is not null`.as('titled'), (eb) => eb.selectFrom('messages').select(eb.fn.countAll<string>().as('n')).whereRef('messages.postId', '=', 'posts.id').as('count')]).execute(); return <p>{rows.length}</p> }",
    ].join('\n'),
  })
  expect(result.reads).toEqual(['messages', 'posts', 'users'])
  expect([result.where, result.reasons]).toEqual([[], []])
})
