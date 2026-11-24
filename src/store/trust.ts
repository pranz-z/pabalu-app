import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { canonical, hash, overlaps, readJson, removeRecord, writeJson } from './files.js'
import { digest, symbol } from './records.js'

const baseline = z.record(symbol, digest)
const decisionTrust = z.strictObject({
  hash: digest,
  origin: z.enum(['human', 'at_time', 'reconstructed']).optional(),
  confirmed: z.boolean().optional(),
})
type DecisionTrust = z.infer<typeof decisionTrust>
const marks = ['ready', 'approved', 'checked', 'done'] as const
type Mark = typeof marks[number]
export type Trust = DecisionTrust & Partial<Record<Mark, boolean>>

function userDirectory() {
  if (process.env.PABALU_USER_DIR) return resolve(process.env.PABALU_USER_DIR)
  const config = process.platform === 'win32' ? process.env.LOCALAPPDATA
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME
  return resolve(config || join(homedir(), '.config'), 'pabalu', 'projects')
}

export async function projectTrust(root: string, user = userDirectory()) {
  const directory = await canonical(resolve(user))
  if (overlaps(root, directory)) throw new Error('User trust storage must be outside the project.')
  const path = join(directory, hash(process.platform === 'win32' ? root.toLowerCase() : root))
  if (overlaps(root, await canonical(path))) throw new Error('User trust storage must be outside the project.')
  const scan = join(path, 'baseline.json')
  const file = (kind: Mark | 'decisions', id: string) => join(path, kind, id + '.json')
  const matches = async (kind: Mark, id: string, hash: string) => (await readJson(file(kind, id)))?.value === hash
  return {
    async baseline() {
      const result = baseline.safeParse((await readJson(scan, 4_000_000))?.value)
      return result.data
    },
    remember: (hashes: Record<string, string>) => writeJson(scan, hashes),
    mark: (kind: Mark, id: string, hash: string) => writeJson(file(kind, id), hash),
    unmark: (kind: Mark, id: string) => removeRecord(file(kind, id)),
    clearChange: (id: string) => Promise.all(marks.map(kind => removeRecord(file(kind, id)))),
    async read(kind: 'decisions' | 'changes', id: string, hash: string): Promise<Trust | undefined> {
      if (kind === 'decisions') {
        const result = decisionTrust.safeParse((await readJson(file(kind, id)))?.value)
        return result.success && result.data.hash === hash ? result.data : undefined
      }
      if (!await matches('ready', id, hash)) return
      const [approved, checked, done] = await Promise.all([
        matches('approved', id, hash), matches('checked', id, hash), matches('done', id, hash),
      ])
      return { hash, ready: true, approved, checked, done }
    },
    writeDecision: (id: string, value: DecisionTrust) => writeJson(file('decisions', id), value),
  }
}
