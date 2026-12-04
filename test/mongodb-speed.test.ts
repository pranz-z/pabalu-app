import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'

// Ordinary server code with many `let`s and loops, and no MongoDB calls: the MongoDB reader must not make it much slower.
const actions = { 'app/actions.ts': "'use server'\nimport { connect } from '../lib/db'\n" + Array.from({ length: 160 }, (_, index) => `export async function a${index}(items: number[]) {
  let total = 0
  let seen = 0
  for (let k = 0; k < items.length; k++) { let step = items[k]; if (step > 2) { total += step; seen++ } else { let other = step * 2; total -= other } }
  await connect()
  let label = 'x' + total
  return { total, seen, label }
}`).join('\n') }

async function seconds(mongo: boolean) {
  const db = mongo ? "import mongoose from 'mongoose'\nexport const connect = () => mongoose.connect('')\n" : 'export const connect = async () => undefined\n'
  const dependencies = mongo ? { next: '15', mongoose: '8' } : { next: '15' }
  const started = performance.now()
  const facts = await scanProject(fixture({ 'package.json': JSON.stringify({ dependencies }), 'lib/db.ts': db, ...actions }), undefined, false, { workers: 1 })
  expect((facts.stack ?? []).some(item => item.id === 'mongodb')).toBe(mongo)
  return (performance.now() - started) / 1000
}

test('the MongoDB reader does not slow down code that makes no MongoDB calls', async () => {
  await seconds(false)
  const plain = await seconds(false)
  const mongo = await seconds(true)

  expect(mongo).toBeLessThan(Math.max(plain * 2.5, plain + 1))
}, 300_000)
