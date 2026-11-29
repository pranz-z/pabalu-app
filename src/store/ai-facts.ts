import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { aiFact, type AiFact, type AiLoadFailure } from '../shared/ai.js'
import { canonical, jsonFiles, readJson, removeRecord, writeJson } from './files.js'

const batchCap = 1024 * 1024
const batchName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/
const batch = z.strictObject({ version: z.literal(1), facts: z.array(aiFact).max(2000) })

/** AI-read facts in `.pabalu/ai-facts/`, one file per accepted batch. Every file is re-checked when read. */
export async function aiFactStore(path: string) {
  const root = await canonical(resolve(path))
  const dir = join(root, '.pabalu', 'ai-facts')
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>) => {
    const next = queue.then(task)
    queue = next.catch(() => {})
    return next
  }

  async function batches() {
    const found: { name: string; facts: AiFact[] }[] = []
    const failures: AiLoadFailure[] = []
    for (const name of await jsonFiles(dir)) {
      const file = '.pabalu/ai-facts/' + name
      if (!batchName.test(name)) { failures.push({ file, reason: 'not an AI fact batch file' }); continue }
      const raw = await readJson(join(dir, name), batchCap)
      if (!raw) { failures.push({ file, reason: 'unreadable, not JSON or over 1 MiB' }); continue }
      const parsed = batch.safeParse(raw.value)
      if (!parsed.success) { failures.push({ file, reason: 'not a valid AI fact batch' }); continue }
      found.push({ name, facts: parsed.data.facts })
    }
    return { found, failures }
  }

  return {
    async list(): Promise<{ facts: AiFact[]; failures: AiLoadFailure[] }> {
      const { found, failures } = await batches()
      const seen = new Set<string>()
      const facts: AiFact[] = []
      for (const { name, facts: items } of found) {
        for (const item of items) {
          if (seen.has(item.id)) { failures.push({ file: '.pabalu/ai-facts/' + name, reason: 'repeats the fact ' + item.id }); continue }
          seen.add(item.id)
          facts.push(item)
        }
      }
      return { facts, failures }
    },
    add(facts: AiFact[]): Promise<void> {
      return serial(async () => { if (facts.length) await writeJson(join(dir, randomUUID() + '.json'), { version: 1, facts }) })
    },
    remove(filter: { ids?: string[]; client?: string }): Promise<number> {
      return serial(async () => {
        const ids = new Set(filter.ids ?? [])
        const drop = (item: AiFact) => ids.has(item.id) || (filter.client !== undefined && item.client === filter.client)
        let removed = 0
        for (const { name, facts } of (await batches()).found) {
          const kept = facts.filter(item => !drop(item))
          if (kept.length === facts.length) continue
          removed += facts.length - kept.length
          if (kept.length) await writeJson(join(dir, name), { version: 1, facts: kept })
          else await removeRecord(join(dir, name))
        }
        return removed
      })
    },
  }
}
export type AiFactStore = Awaited<ReturnType<typeof aiFactStore>>
