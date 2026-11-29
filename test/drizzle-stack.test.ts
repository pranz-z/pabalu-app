import { expect, test } from 'vitest'
import { compiler } from '../src/engine/project/compiler.js'
import { detectStack, drizzleModule } from '../src/engine/project/stack.js'

test('detects Drizzle from independent evidence', () => {
  const detect = (source: Record<string, string>) => {
    const files = new Map(Object.entries(source))
    return detectStack(files, compiler(files, [])).find(item => item.id === 'drizzle')
  }
  for (const [section, dependency] of [['dependencies', 'drizzle-orm'], ['devDependencies', 'drizzle-kit']]) {
    expect(detect({ 'package.json': JSON.stringify({ [section]: { [dependency]: '1' } }) })?.evidence)
      .toContainEqual({ file: 'package.json', line: 1, kind: 'dependency', detail: dependency })
  }
  expect(detect({ 'db.ts': "import { drizzle } from 'drizzle-orm/libsql'" })?.evidence[0].kind).toBe('import')
  for (const ext of ['ts', 'js', 'mjs', 'cjs']) {
    expect(detect({ ['drizzle.config.' + ext]: '' })?.evidence[0].kind).toBe('config')
  }
  expect(detect({})).toBeUndefined()
  expect(drizzleModule('drizzle-orm/pg-core')).toBe(true)
  expect(drizzleModule('drizzle')).toBe(false)
})
