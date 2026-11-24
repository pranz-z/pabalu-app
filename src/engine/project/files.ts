import { open, lstat, readdir, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import ignore, { type Ignore } from 'ignore'
import type { Diagnostic } from '../../shared/index.js'
import { laravelSource } from '../laravel/index.js'
import { postgresMigration, supabaseSql } from '../supabase/files.js'

export const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/i
/** Config files that say where an app is set up to run. They are kept apart from the source files. */
const configName = /^(?:wrangler\.(?:jsonc?|toml)|vercel\.json|netlify\.toml|fly\.toml|render\.yaml|railway\.(?:json|toml)|dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/i
/** The only `.env` files that are read, and only for the names in them. */
const envExample = /^\.env\.(?:example|sample|template|dist)$/i
const configLimit = 200_000
/** Workflow files, only at this exact place. */
const workflowFile = /^\.github\/workflows\/[^/]+\.ya?ml$/i
const skip = new Set(['.git', 'node_modules', '.next', '.output', '.nuxt', '.turbo', '.vercel', '.pabalu', 'dist', 'build', 'out', 'coverage'])

export function inside(root: string, target: string) {
  const path = relative(root, target)
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) return
  return path.split(sep).join('/')
}

export async function discover(root: string, diagnostics: Diagnostic[], fixedRoot = false) {
  const files = new Map<string, string>()
  const config = new Map<string, string>()
  const canonicalRoot = await realpath(resolve(root))
  if (fixedRoot && canonicalRoot !== root) throw new Error('The project root changed.')
  root = canonicalRoot
  async function read(path: string) {
    const absolute = join(root, path)
    try {
      const before = await lstat(absolute)
      if (!before.isFile() || await realpath(absolute) !== absolute) return
      const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const actual = await handle.stat()
        const after = await lstat(absolute)
        if (!actual.isFile() || !after.isFile() || actual.dev !== after.dev || actual.ino !== after.ino ||
            actual.dev !== before.dev || actual.ino !== before.ino || await realpath(absolute) !== absolute) return
        return await handle.readFile('utf8')
      } finally {
        await handle.close()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        diagnostics.push({ file: path, line: 1, message: 'Unable to read project file' })
      }
    }
  }

  const exclude = await read('.git/info/exclude')
  const stack: { directory: string; rules: { prefix: string; matcher: Ignore }[] }[] = [{
    directory: '', rules: exclude ? [{ prefix: '', matcher: ignore().add(exclude) }] : [],
  }]
  while (stack.length) {
    const { directory, rules } = stack.pop()!
    const prefix = directory ? directory + '/' : ''
    try {
      const absolute = join(root, directory)
      if (!(await lstat(absolute)).isDirectory() || await realpath(absolute) !== absolute) continue
      const local = await read(prefix + '.gitignore')
      const active = local ? [...rules, { prefix, matcher: ignore().add(local) }] : rules
      const entries = await readdir(absolute, { withFileTypes: true })
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const lower = entry.name.toLowerCase()
        if ((lower.startsWith('.env') && !envExample.test(lower)) || skip.has(lower) || entry.isSymbolicLink() ||
            (lower === 'vendor' && !prefix && entries.some(item => item.name === 'composer.json'))) continue
        const path = prefix + entry.name
        const directory = entry.isDirectory()
        let excluded = false
        for (const { prefix, matcher } of active) {
          const result = matcher.test(path.slice(prefix.length) + (directory ? '/' : ''))
          if (result.ignored || result.unignored) excluded = result.ignored
        }
        if (excluded) continue
        if (directory) stack.push({ directory: path, rules: active })
        else if (entry.isFile() && (sourceExtension.test(path) || path.endsWith('.prisma') || supabaseSql(path) || postgresMigration.test(path) || /(?:^|\/)supabase\/migrations\/[^/]+\.sql$/i.test(path) || path === 'tsconfig.json' || path === 'jsconfig.json' || path === 'package.json' || path === 'composer.json' || laravelSource.test(path))) {
          const content = await read(path)
          if (content !== undefined) files.set(path, content)
        } else if (entry.isFile() && ((prefix.split('/').length <= 2 && (configName.test(lower) || envExample.test(lower))) || path === 'supabase/config.toml' || workflowFile.test(path))) {
          const content = await read(path)
          if (content !== undefined) config.set(path, content.slice(0, configLimit))
        }
      }
    } catch {
      diagnostics.push({ file: directory || '.', line: 1, message: 'Unable to list project directory' })
    }
  }
  return { root, files: new Map([...files].sort(([a], [b]) => a.localeCompare(b))), config: new Map([...config].sort(([a], [b]) => a.localeCompare(b))) }
}
