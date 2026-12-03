import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { onTestFinished } from 'vitest'

export function fixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'pabalu-engine-'))
  onTestFinished(() => {
    const absolute = resolve(root)
    if (dirname(absolute) !== resolve(tmpdir())) throw new Error('Invalid fixture path')
    // Windows can briefly hold a just-scanned folder under full-suite load; rmSync retries EPERM and EBUSY.
    rmSync(absolute, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  for (const [file, content] of Object.entries(files)) {
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return root
}
