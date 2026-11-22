import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { defaultAppearance, parseAppearance, type Appearance } from '../shared/appearance.js'

/** Kept beside the preferences but in its own file, so saving a setting and saving a theme can't overwrite each other. */
export function appearanceStore(preferencesFile: string) {
  const file = join(dirname(preferencesFile), 'appearance.json')
  let pending: Promise<void> = Promise.resolve()
  return {
    async read(): Promise<Appearance> {
      await pending
      try {
        return parseAppearance(JSON.parse(await readFile(file, 'utf8'))) ?? defaultAppearance
      } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return defaultAppearance
        throw error
      }
    },
    write(value: Appearance) {
      const next = pending.then(async () => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        const temp = file + '.' + randomUUID() + '.tmp'
        try {
          await writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' })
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
