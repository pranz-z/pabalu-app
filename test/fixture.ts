import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { onTestFinished } from 'vitest'

export function fixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'explainer-engine-'))
  onTestFinished(() => {
    const absolute = resolve(root)
    if (dirname(absolute) !== resolve(tmpdir())) throw new Error('Invalid fixture path')
    rmSync(absolute, { recursive: true, force: true })
  })
  for (const [file, content] of Object.entries(files)) {
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return root
}
