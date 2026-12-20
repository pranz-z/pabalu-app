import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { parse as parseYaml } from 'yaml'

/** Where the files of a workspace package that lies outside the opened folder are placed in the scan. */
export const mountFolder = '_workspace'

const packageLimit = 300
const manifestLimit = 256 * 1024
const levelsUp = 6
const globDepth = 4
const hidden = new Set(['node_modules', 'dist', 'build', 'out', 'coverage'])

export interface WorkspacePackage {
  name: string
  /** Folder of the package, relative to the monorepo root, with forward slashes. */
  dir: string
  manifest: Record<string, unknown>
}

export interface Monorepo {
  /** Absolute, canonical folder that holds the workspace configuration. */
  root: string
  /** Folder that was opened, relative to the monorepo root ('' when it is the root). */
  base: string
  packages: WorkspacePackage[]
  /** `turbo.json` or `nx.json` next to the configuration. A hint only: it adds no packages by itself beyond the usual folders. */
  tool?: 'turbo' | 'nx'
}

/** A text file that is a plain regular file of at most `manifestLimit` bytes, or undefined. */
async function readSmall(path: string) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > manifestLimit || await realpath(path) !== path) return
    return await readFile(path, 'utf8')
  } catch {
    return
  }
}

async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  const text = await readSmall(path)
  if (text === undefined) return
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  } catch {
    return
  }
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** The workspace globs of a folder: `package.json` `workspaces` (array or `{ packages }`) and `pnpm-workspace.yaml`. */
async function workspaceGlobs(dir: string) {
  const manifest = await readJson(join(dir, 'package.json'))
  const declared = manifest?.workspaces
  const globs = strings(Array.isArray(declared) ? declared : (declared as { packages?: unknown } | undefined)?.packages)
  const yaml = await readSmall(join(dir, 'pnpm-workspace.yaml'))
  if (yaml !== undefined) {
    try { globs.push(...strings((parseYaml(yaml) as { packages?: unknown } | null)?.packages)) } catch { /* A broken file adds nothing. */ }
  }
  return { globs, manifest }
}

function segmentPattern(segment: string) {
  return new RegExp('^' + segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$')
}

/** Folders under `base` that a workspace glob names: literal names, `*` and `**`. */
async function expand(base: string, glob: string): Promise<string[]> {
  const parts = posix.normalize(glob.replace(/^\.\//, '').replace(/\/+$/, '')).split('/').filter(Boolean)
  if (!parts.length || parts.includes('..') || /^[a-z]:/i.test(parts[0])) return []
  const found: string[] = []
  async function list(dir: string) {
    try {
      const entries = await readdir(join(base, dir), { withFileTypes: true })
      return entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.') && !hidden.has(entry.name)).map(entry => entry.name)
    } catch {
      return []
    }
  }
  async function walk(dir: string, at: number, depth: number): Promise<void> {
    if (found.length > packageLimit * 4) return
    if (at === parts.length) { if (dir) found.push(dir); return }
    const part = parts[at]
    if (part === '**') {
      await walk(dir, at + 1, depth)
      if (depth < globDepth) for (const name of await list(dir)) await walk(dir ? dir + '/' + name : name, at, depth + 1)
    } else if (/[*?]/.test(part)) {
      const pattern = segmentPattern(part)
      for (const name of await list(dir)) if (pattern.test(name)) await walk(dir ? dir + '/' + name : name, at + 1, depth)
    } else {
      await walk(dir ? dir + '/' + part : part, at + 1, depth)
    }
  }
  await walk('', 0, 0)
  return found
}

async function readPackages(root: string, globs: string[], tool?: Monorepo['tool']): Promise<WorkspacePackage[]> {
  const included = new Set<string>(), excluded: string[] = []
  for (const glob of globs) {
    if (glob.startsWith('!')) excluded.push(glob.slice(1))
    else for (const dir of await expand(root, glob)) included.add(dir)
  }
  for (const glob of excluded) for (const dir of await expand(root, glob)) included.delete(dir)
  const packages: WorkspacePackage[] = []
  for (const dir of [...included].sort()) {
    if (packages.length >= packageLimit) break
    const absolute = join(root, dir)
    try {
      if (await realpath(absolute) !== absolute) continue
    } catch {
      continue
    }
    const manifest = await readJson(join(absolute, 'package.json'))
    if (manifest && typeof manifest.name === 'string' && manifest.name) packages.push({ name: manifest.name, dir, manifest })
  }
  return packages
}

/**
 * The monorepo that holds `opened`, when there is one: the opened folder itself, or the nearest parent whose
 * workspace configuration lists the opened folder as a package. Nothing is read outside a parent that does.
 */
export async function findMonorepo(opened: string): Promise<Monorepo | undefined> {
  let dir = opened
  for (let level = 0; level <= levelsUp; level++) {
    const { globs, manifest } = await workspaceGlobs(dir)
    // A package's own `turbo.json` extends the root one (`"extends": ["//"]`); it is not a root.
    const turbo = await readJson(join(dir, 'turbo.json'))
    const tool = turbo && !('extends' in turbo) ? 'turbo' as const : await readSmall(join(dir, 'nx.json')) !== undefined ? 'nx' as const : undefined
    // Turborepo and Nx only say that the folder is a monorepo; their usual folders stand in when no workspace list exists.
    const lists = globs.length ? globs : manifest && tool ? ['apps/*', 'packages/*', 'libs/*'] : []
    if (lists.length) {
      const packages = await readPackages(dir, lists, tool)
      const base = level === 0 ? '' : opened.slice(dir.length + 1).split(/[\\/]/).join('/')
      if (level === 0 ? packages.length : packages.some(item => item.dir === base)) return { root: dir, base, packages, ...(tool && { tool }) }
    }
    const parent = dirname(dir)
    if (parent === dir) return
    dir = parent
  }
}

/** The names a manifest depends on, in every section. */
export function dependencyNames(manifest: Record<string, unknown> | undefined) {
  const names = new Set<string>()
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const list = manifest?.[section]
    if (list && typeof list === 'object') for (const name of Object.keys(list)) names.add(name)
  }
  return names
}

/** The packages an app reaches: those it depends on, those they depend on, and so on. */
export function reachedPackages(app: Record<string, unknown> | undefined, packages: WorkspacePackage[]) {
  const byName = new Map(packages.map(item => [item.name, item]))
  const reached = new Map<string, WorkspacePackage>()
  const queue = [...dependencyNames(app)]
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const found = byName.get(name)
    if (!found || reached.has(name)) continue
    reached.set(name, found)
    queue.push(...dependencyNames(found.manifest))
  }
  return [...reached.values()].sort((a, b) => a.dir.localeCompare(b.dir))
}

const sourceTail = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
/** Folders that hold compiled output; the source is looked for under `src`. */
const output = /^(?:dist|build|lib|out|esm|cjs)\//

/** The file in `files` that a path inside a package stands for: the file itself, its TypeScript source, or the source of its compiled output. */
function sourceFor(dir: string, target: string, files: ReadonlyMap<string, string>) {
  const clean = posix.normalize(target.replace(/^\.\//, ''))
  if (!clean || clean.startsWith('..') || posix.isAbsolute(clean)) return
  const stem = clean.replace(/\.d\.[cm]?ts$/, '').replace(sourceTail, '')
  const bases = [stem]
  if (output.test(stem)) bases.push('src/' + stem.replace(output, ''))
  for (const base of bases) {
    const direct = dir + '/' + clean
    if (base === stem && files.has(direct) && sourceTail.test(clean) && !/\.d\.[cm]?ts$/.test(clean)) return direct
    for (const extension of extensions) if (files.has(dir + '/' + base + extension)) return dir + '/' + base + extension
    for (const extension of extensions) if (files.has(dir + '/' + base + '/index' + extension)) return dir + '/' + base + '/index' + extension
  }
}

const conditions = ['types', 'source', 'import', 'module', 'default', 'require', 'node', 'browser']

/** The target an `exports` value stands for, trying the conditions in order. */
function condition(value: unknown, pick: (target: string) => string | undefined): string | undefined {
  if (typeof value === 'string') return pick(value)
  if (Array.isArray(value)) {
    for (const item of value) { const found = condition(item, pick); if (found) return found }
    return
  }
  if (value && typeof value === 'object') {
    for (const key of conditions) {
      if (!(key in value)) continue
      const found = condition((value as Record<string, unknown>)[key], pick)
      if (found) return found
    }
  }
}

/**
 * TypeScript `paths` entries for the workspace packages whose manifest is in `files` (as `<folder>/package.json`,
 * other than the project's own): `name` and `name/*` mapped to the package's source files. Targets are absolute
 * under `root` and have no extension, which TypeScript tries itself.
 */
export function workspacePaths(files: ReadonlyMap<string, string>, root: string) {
  const paths: Record<string, string[]> = Object.create(null)
  const target = (file: string) => root + '/' + file.replace(sourceTail, '')
  for (const [file, text] of files) {
    if (!file.endsWith('/package.json')) continue
    const dir = file.slice(0, -'/package.json'.length)
    let manifest: Record<string, unknown>
    try { manifest = JSON.parse(text) } catch { continue }
    const name = manifest?.name
    if (typeof name !== 'string' || !name) continue
    const exported = manifest.exports
    const map: Record<string, unknown> | undefined = typeof exported === 'string' || Array.isArray(exported) ? { '.': exported }
      : exported && typeof exported === 'object' ? (Object.keys(exported).some(key => key.startsWith('.')) ? exported as Record<string, unknown> : { '.': exported }) : undefined
    const pick = (value: string) => sourceFor(dir, value, files)
    // The package itself: `exports["."]`, then `types`, `main`, and the usual index files.
    const entry = (map && '.' in map ? condition(map['.'], pick) : undefined) ??
      [manifest.types, manifest.typings, manifest.module, manifest.main].map(value => typeof value === 'string' ? pick(value) : undefined).find(Boolean) ??
      ['src/index', 'index', 'lib/index'].map(value => sourceFor(dir, value, files)).find(Boolean)
    if (entry) paths[name] = [target(entry)]
    // Deep imports: the subpaths `exports` names, else the folder itself and its `src`.
    if (map) {
      for (const [key, value] of Object.entries(map)) {
        if (key === '.' || !key.startsWith('./')) continue
        if (key.includes('*')) {
          const wildcard = typeof value === 'string' ? value : condition(value, found => found)
          if (typeof wildcard === 'string' && wildcard.includes('*')) {
            const clean = posix.normalize(wildcard.replace(/^\.\//, ''))
            const stem = clean.replace(sourceTail, '')
            if (!clean.startsWith('..')) paths[name + '/' + key.slice(2)] = [root + '/' + dir + '/' + stem]
          }
        } else {
          const found = condition(value, pick)
          if (found) paths[name + '/' + key.slice(2)] = [target(found)]
        }
      }
    } else {
      paths[name + '/*'] = [root + '/' + dir + '/*', root + '/' + dir + '/src/*']
    }
  }
  return paths
}
