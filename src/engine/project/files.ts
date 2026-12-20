import { open, lstat, readdir, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import ignore, { type Ignore } from 'ignore'
import type { Diagnostic } from '../../shared/index.js'
import { flutterSource } from '../flutter/index.js'
import { swiftApp, swiftIgnored, swiftSource } from '../swift/index.js'
import { laravelSource } from '../laravel/index.js'
import { postgresMigration, supabaseSql } from '../supabase/files.js'
import { sqlMigration } from '../sqlmigrations/index.js'
import { findMonorepo, mountFolder, reachedPackages } from './workspaces.js'
import { followExtends } from './extends.js'

export const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/i
/** Config files that say where an app is set up to run. They are kept apart from the source files. */
const configName = /^(?:wrangler\.(?:jsonc?|toml)|vercel\.json|netlify\.toml|fly\.toml|render\.yaml|railway\.(?:json|toml)|dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/i
/** The only `.env` files that are read, and only for the names in them. */
const envExample = /^\.env\.(?:example|sample|template|dist)$/i
const configLimit = 200_000
/** Workflow files, only at this exact place. */
const workflowFile = /^\.github\/workflows\/[^/]+\.ya?ml$/i
/** Firestore's rules and index files, read as the Firestore reader's schema evidence. */
const firestoreFile = /(?:^|\/)firestore\.(?:rules|indexes\.json)$/

/** The rules and index paths a `firebase.json` names, when it sets up Firestore. Hosting-only files give nothing. */
function firestoreSetup(text: string, folder: string): string[] | undefined {
  try {
    const firestore = JSON.parse(text)?.firestore
    if (!firestore || typeof firestore !== 'object') return
    return [firestore.rules, firestore.indexes].filter((item): item is string => typeof item === 'string')
      .map(item => posix.normalize(folder + item)).filter(item => !item.startsWith('..') && !posix.isAbsolute(item))
  } catch {
    return
  }
}

const skip = new Set(['Pods', 'Carthage', 'DerivedData', '.build', '.swiftpm', '.dart_tool', '.git', 'node_modules', '.next', '.output', '.nuxt', '.turbo', '.vercel', '.pabalu', 'dist', 'build', 'out', 'coverage'])

export function inside(root: string, target: string) {
  const path = relative(root, target)
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) return
  return path.split(sep).join('/')
}

/** Reads a regular file inside root without following links, checking it is the same file before and after opening. */
async function readExact(root: string, path: string) {
  const absolute = join(root, path)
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
}

const citedFileLimit = 1024 * 1024
const minifiedLine = 5000
/** Names that usually hold keys or credentials. They are never listed or read for an AI fact. */
const keyFile = /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*credentials[^/]*|[^/]*secrets?\.[^/]*|[^/]*\.(?:pem|key|p12|pfx|keystore|jks|crt|cer|der|kdbx|asc|gpg)|\.?(?:npmrc|pypirc|netrc|htpasswd|pgpass))$/i

/** False for paths an AI fact may never cite: anything inside a dot folder, dot files, key files and minified bundles. */
export function citablePath(path: string) {
  return !path.split('/').some(part => part.startsWith('.')) && !keyFile.test(path) && !/\.min\.[^/]+$/i.test(path)
}

/** A file an AI fact cites. Undefined unless it is a citable, readable, unminified text file of at most 1 MiB. */
export async function readProjectFile(root: string, path: string): Promise<string | undefined> {
  const normal = normalizeCitedPath(path)
  if (!normal || !citablePath(normal)) return
  try {
    const canonicalRoot = await realpath(resolve(root))
    const info = await lstat(join(canonicalRoot, normal))
    if (!info.isFile() || info.size > citedFileLimit) return
    const content = await readExact(canonicalRoot, normal)
    if (content === undefined || content.length > citedFileLimit || content.includes('\u0000')) return
    if (content.split('\n').some(line => line.length > minifiedLine)) return
    return content
  } catch {
    return undefined
  }
}

/** A project-relative path with forward slashes, or undefined for anything that could leave the root. */
export function normalizeCitedPath(path: string): string | undefined {
  const slashed = path.trim().replace(/\\/g, '/')
  if (!slashed || slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return
  const parts = slashed.split('/').filter(part => part && part !== '.')
  if (!parts.length || parts.includes('..')) return
  return parts.join('/')
}

const unparsedLimit = 20_000

/** Reads the files of one folder tree. `root` is canonical. */
async function walkTree(root: string, diagnostics: Diagnostic[]) {
  const files = new Map<string, string>()
  const config = new Map<string, string>()
  const others: string[] = []
  const named: string[] = []
  async function read(path: string) {
    try {
      return await readExact(root, path)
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
        else if (entry.isFile() && firestoreFile.test(path)) {
          const content = await read(path)
          if (content !== undefined) files.set(path, content)
        } else if (entry.isFile() && entry.name === 'firebase.json' && citablePath(path)) {
          const content = await read(path)
          const paths = content === undefined ? undefined : firestoreSetup(content, prefix)
          if (paths) {
            files.set(path, content!)
            named.push(...paths)
          } else if (others.length < unparsedLimit) others.push(path)
        }
        else if (entry.isFile() && (sourceExtension.test(path) || path.endsWith('.prisma') || supabaseSql(path) || postgresMigration.test(path) || (sqlMigration.test(path) && !/^(?:supabase|prisma|drizzle)\//i.test(path)) || /(?:^|\/)supabase\/migrations\/[^/]+\.sql$/i.test(path) || path === 'tsconfig.json' || path === 'jsconfig.json' || path === 'package.json' || path === 'composer.json' || path === 'pubspec.yaml' || laravelSource.test(path) || flutterSource.test(path) || (swiftSource.test(path) && !swiftIgnored(path)))) {
          const content = await read(path)
          if (content !== undefined) files.set(path, content)
        } else if (entry.isFile() && ((prefix.split('/').length <= 2 && (configName.test(lower) || envExample.test(lower))) || path === 'supabase/config.toml' || workflowFile.test(path))) {
          const content = await read(path)
          if (content !== undefined) config.set(path, content.slice(0, configLimit))
        } else if (entry.isFile() && citablePath(path) && others.length < unparsedLimit) {
          others.push(path)
        }
      }
    } catch {
      diagnostics.push({ file: directory || '.', line: 1, message: 'Unable to list project directory' })
    }
  }
  // A non-default rules or index path named by firebase.json.
  for (const path of named) {
    if (files.has(path) || !citablePath(path)) continue
    const content = await read(path)
    if (content !== undefined) files.set(path, content)
  }
  return { files, config, others }
}

/** The most files a scan takes from workspace packages that lie outside the opened folder. */
const workspaceFileLimit = 2000

/**
 * In a monorepo, adds the manifests and sources of workspace packages to `files`.
 * Opened at the monorepo root, every package is already in `files`; only their manifests are added.
 * Opened at one app, the packages it depends on (and theirs) are read from outside the folder and placed under `_workspace/`.
 */
async function addWorkspace(root: string, files: Map<string, string>, diagnostics: Diagnostic[]) {
  const monorepo = await findMonorepo(root)
  if (!monorepo) return
  // A package's manifest, and its tsconfig for the aliases it sets.
  const manifest = async (folder: string, key: string) => {
    for (const name of ['package.json', 'tsconfig.json']) {
      const at = key.slice(0, -'package.json'.length) + name
      if (files.has(at)) continue
      try {
        const text = await readExact(join(monorepo.root, folder), name)
        if (text !== undefined) files.set(at, text)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') diagnostics.push({ file: at, line: 1, message: 'Unable to read project file' })
      }
    }
  }
  if (!monorepo.base) {
    for (const item of monorepo.packages) await manifest(item.dir, item.dir + '/package.json')
    return monorepo
  }
  let app: Record<string, unknown> | undefined
  try { app = JSON.parse(files.get('package.json') ?? '{}') } catch { /* A broken manifest reaches nothing. */ }
  let budget = workspaceFileLimit
  for (const item of reachedPackages(app, monorepo.packages)) {
    if (item.dir === monorepo.base) continue
    if (item.dir.startsWith(monorepo.base + '/')) {
      await manifest(item.dir, item.dir.slice(monorepo.base.length + 1) + '/package.json')
      continue
    }
    const place = mountFolder + '/' + item.dir
    const local: Diagnostic[] = []
    const tree = await walkTree(join(monorepo.root, item.dir), local)
    for (const problem of local) diagnostics.push({ ...problem, file: place + '/' + problem.file })
    let skipped = false
    for (const [path, text] of tree.files) {
      if (!(sourceExtension.test(path) || path.endsWith('.prisma') || path === 'package.json' || path === 'tsconfig.json')) continue
      if (budget <= 0) { skipped = true; continue }
      budget--
      files.set(place + '/' + path, text)
    }
    if (skipped) diagnostics.push({ file: place, line: 1, message: 'Workspace package has more files than a scan reads' })
  }
  return monorepo
}

export async function discover(root: string, diagnostics: Diagnostic[], fixedRoot = false) {
  const canonicalRoot = await realpath(resolve(root))
  if (fixedRoot && canonicalRoot !== root) throw new Error('The project root changed.')
  root = canonicalRoot
  const { files, config, others } = await walkTree(root, diagnostics)
  const monorepo = await addWorkspace(root, files, diagnostics)
  // `extends` in a tsconfig: the aliases of a shared base config.
  await followExtends(files, root, monorepo, async absolute => {
    const top = monorepo?.root ?? root
    const path = inside(top, absolute)
    return path === undefined ? undefined : await readExact(top, path)
  })
  // Plain SQL files are only read in a project that names a MySQL or SQLite client; elsewhere they stay unparsed, as before.
  const usesSql = [...files].some(([path, content]) => path.endsWith('package.json') && /"(?:mysql2|better-sqlite3|sqlite3|sqlite|@planetscale\/database|@libsql\/client(?:\/[^"]*)?)"/.test(content))
  if (!usesSql) {
    for (const path of [...files.keys()]) {
      if (sqlMigration.test(path) && !supabaseSql(path) && !postgresMigration.test(path) && !/(?:^|\/)supabase\/migrations\//i.test(path)) {
        files.delete(path)
        if (others.length < unparsedLimit) others.push(path)
      }
    }
  }
  // The Swift files of a Flutter or React Native app (its ios folder) are not a Swift app, so they are not part of what is read.
  if (![...files].some(([path, text]) => swiftSource.test(path) && swiftApp(text))) for (const path of [...files.keys()]) if (swiftSource.test(path)) { files.delete(path); if (others.length < unparsedLimit) others.push(path) }
  return { root, others: others.sort((a, b) => a.localeCompare(b)), files: new Map([...files].sort(([a], [b]) => a.localeCompare(b))), config: new Map([...config].sort(([a], [b]) => a.localeCompare(b))) }
}
