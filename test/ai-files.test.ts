import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { normalizeCitedPath, readProjectFile } from '../src/engine/project/files.js'
import { fixture } from './fixture.js'

test('lists unparsed files but not secrets or ignored files', async () => {
  const root = fixture({
    'main.py': 'print(1)\n', '.env': 'KEY=1\n', '.env.local': 'KEY=2\n', '.gitignore': 'ignored.py\n',
    'ignored.py': 'x = 1\n', 'node_modules/x.py': 'x = 1\n', 'app/route.ts': 'export function GET() {}\n',
  })
  const facts = await scanProject(root)
  expect(facts.unparsedFiles).toEqual(['main.py'])
})

test('a project with nothing unparsed has no unparsedFiles field', async () => {
  const facts = await scanProject(fixture({ 'app/route.ts': 'export function GET() {}\n' }))
  expect(facts).not.toHaveProperty('unparsedFiles')
})

test('refuses binary and oversized files', async () => {
  const root = fixture({ 'ok.py': 'x = 1\n', 'bin.dat': 'a\0b' })
  writeFileSync(join(root, 'big.txt'), 'x'.repeat(1024 * 1024 + 1))
  expect(await readProjectFile(root, 'ok.py')).toBe('x = 1\n')
  expect(await readProjectFile(root, 'bin.dat')).toBeUndefined()
  expect(await readProjectFile(root, 'big.txt')).toBeUndefined()
  expect(await readProjectFile(root, 'missing.py')).toBeUndefined()
})

test('normalizes citation paths', () => {
  expect(normalizeCitedPath('.\\src\\a.py')).toBe('src/a.py')
  expect(normalizeCitedPath('./src//a.py')).toBe('src/a.py')
  for (const bad of ['../x', 'src/../x', 'C:/x', 'c:\\x', '/x', '\\\\host\\x', '']) expect(normalizeCitedPath(bad)).toBeUndefined()
})

test('dot folders and key files are never listed or readable for citations', async () => {
  const root = fixture({
    'main.py': 'x = 1\n', '.vscode/settings.json': '{}\n', '.aws/credentials': '[default]\n', 'keys/deploy.pem': 'MIIE\n',
    'config/credentials.json': '{}\n', 'id_rsa': 'key\n', 'certs/site.key': 'key\n', 'app/route.ts': 'export function GET() {}\n',
  })
  const facts = await scanProject(root)
  expect(facts.unparsedFiles).toEqual(['main.py'])
  for (const file of ['.vscode/settings.json', '.aws/credentials', 'keys/deploy.pem', 'config/credentials.json', 'id_rsa', 'certs/site.key']) {
    expect(await readProjectFile(root, file)).toBeUndefined()
  }
})

test('minified files are not readable for citations', async () => {
  const root = fixture({ 'public/vendor.min.js': 'var a=1;\n', 'public/bundle.js': 'x'.repeat(5001) + '\n', 'ok.js': 'var a = 1\n' })
  expect(await readProjectFile(root, 'public/vendor.min.js')).toBeUndefined()
  expect(await readProjectFile(root, 'public/bundle.js')).toBeUndefined()
  expect(await readProjectFile(root, 'ok.js')).toBe('var a = 1\n')
})
