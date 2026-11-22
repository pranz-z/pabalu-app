import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { defaults, parseSettings, type Settings } from '../shared/preferences.js'

export function preferencesPath() {
  const override = process.env.CODEBASE_EXPLAINER_PREFERENCES
  if (override) return resolve(override)
  const config = process.platform === 'win32' ? process.env.LOCALAPPDATA
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME
  return join(config || join(homedir(), '.config'), 'codebase-explainer', 'preferences.json')
}

export function preferenceStore(file: string) {
  let pending: Promise<void> = Promise.resolve()
  return {
    async read(): Promise<Settings> {
      await pending
      try {
        return parseSettings(JSON.parse(await readFile(file, 'utf8'))) ?? defaults
      } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return defaults
        throw error
      }
    },
    write(settings: Settings) {
      const next = pending.then(async () => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        const temp = file + '.' + randomUUID() + '.tmp'
        try {
          await writeFile(temp, JSON.stringify(settings) + '\n', { mode: 0o600, flag: 'wx' })
          await rename(temp, file)
        } finally {
          await rm(temp, { force: true })
        }
      })
      pending = next.catch(() => {})
      return next
    },
  }
}
