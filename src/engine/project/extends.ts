import { dirname, isAbsolute, join, posix, resolve } from 'node:path'
import { ts } from 'ts-morph'
import type { Monorepo } from './workspaces.js'
import { mountFolder } from './workspaces.js'

const configName = /(?:^|\/)(?:ts|js)config\.json$/
const maxDepth = 10

interface Resolved { baseUrl?: string; paths?: Record<string, string[]> }

/**
 * Follows `extends` in the tsconfig files of a scan and rewrites each one that extends something into a plain
 * config with the `baseUrl` and `paths` the whole chain gives, so the compiler needs no knowledge of `extends`.
 * An `extends` is a relative file (with or without `.json`, or a folder with a tsconfig), a workspace package
 * name (`@acme/tsconfig/base.json`), or an array of these; later entries win, and a child's `paths` replace the
 * parent's. `baseUrl` and `paths` are resolved relative to the config that declares them. Cycles, missing files,
 * absolute paths, files outside the repository and packages that are not in the workspace are ignored.
 *
 * `read(absolute)` returns the text of a regular file or undefined. `root` is the opened folder, or the monorepo root.
 */
export async function followExtends(
  files: Map<string, string>,
  opened: string,
  monorepo: Monorepo | undefined,
  read: (absolute: string) => Promise<string | undefined>,
) {
  const top = monorepo?.root ?? opened
  const base = monorepo?.base ?? ''
  const packages = monorepo?.packages ?? []
  const inTop = (absolute: string) => {
    const rel = posix.relative(top.replaceAll('\\', '/'), absolute.replaceAll('\\', '/'))
    return rel && !rel.startsWith('..') && !posix.isAbsolute(rel) && !/^[a-z]:/i.test(rel) ? rel : undefined
  }
  const diskOf = (key: string) => {
    if (!monorepo || !base) return join(top, key)
    return key.startsWith(mountFolder + '/') ? join(top, key.slice(mountFolder.length + 1)) : join(top, base, key)
  }
  const keyOf = (absolute: string) => {
    const rel = inTop(absolute)
    if (rel === undefined) return
    if (!monorepo || !base) return rel
    if (rel === base) return ''
    return rel.startsWith(base + '/') ? rel.slice(base.length + 1) : mountFolder + '/' + rel
  }
  const cache = new Map<string, Promise<Record<string, unknown> | undefined>>()
  const load = (absolute: string) => {
    let found = cache.get(absolute)
    if (!found) {
      found = (async () => {
        if (inTop(absolute) === undefined) return
        try {
          const text = await read(absolute)
          if (text === undefined) return
          const parsed = ts.parseConfigFileTextToJson(absolute, text)
          return !parsed.error && parsed.config && typeof parsed.config === 'object' ? parsed.config as Record<string, unknown> : undefined
        } catch {
          return
        }
      })()
      cache.set(absolute, found)
    }
    return found
  }
  const firstExisting = async (candidates: string[]) => {
    for (const candidate of candidates) {
      const config = await load(candidate)
      if (config) return { absolute: candidate, config }
    }
  }
  const locate = (reference: string, from: string) => {
    const withJson = (path: string) => [path, path + '.json', join(path, 'tsconfig.json')]
    if (/^\.\.?(?:[\\/]|$)/.test(reference)) return withJson(resolve(dirname(from), reference))
    if (isAbsolute(reference) || /^[a-z]:/i.test(reference) || !reference) return []
    // A workspace package by name, then the path inside it; the longest name wins.
    const owner = packages.filter(item => reference === item.name || reference.startsWith(item.name + '/'))
      .sort((a, b) => b.name.length - a.name.length)[0]
    if (!owner) return []
    const folder = join(top, owner.dir)
    const rest = reference.slice(owner.name.length + 1)
    return rest ? withJson(resolve(folder, rest)) : [join(folder, 'tsconfig.json')]
  }

  async function chain(absolute: string, config: Record<string, unknown>, seen: string[]): Promise<Resolved> {
    let merged: Resolved = {}
    if (seen.length < maxDepth) {
      const declared = config.extends
      const list = typeof declared === 'string' ? [declared] : Array.isArray(declared) ? declared.filter((item): item is string => typeof item === 'string') : []
      for (const reference of list) {
        const parent = await firstExisting(locate(reference, absolute))
        if (!parent || seen.includes(parent.absolute) || parent.absolute === absolute) continue
        const result = await chain(parent.absolute, parent.config, [...seen, absolute])
        merged = { baseUrl: result.baseUrl ?? merged.baseUrl, paths: result.paths ?? merged.paths }
      }
    }
    const options = config.compilerOptions as Record<string, unknown> | undefined
    if (options && typeof options === 'object') {
      const own = typeof options.baseUrl === 'string' ? resolve(dirname(absolute), options.baseUrl) : undefined
      if (own) merged.baseUrl = own
      if (options.paths && typeof options.paths === 'object') {
        const from = own ?? merged.baseUrl ?? dirname(absolute)
        const paths: Record<string, string[]> = Object.create(null)
        for (const [pattern, targets] of Object.entries(options.paths)) {
          if (!Array.isArray(targets)) continue
          paths[pattern] = targets.filter((target): target is string => typeof target === 'string' && !isAbsolute(target) && !/^[a-z]:/i.test(target))
            .map(target => resolve(from, target))
        }
        merged.paths = paths
      }
    }
    return merged
  }

  for (const [key, text] of [...files]) {
    if (!configName.test(key)) continue
    let config: Record<string, unknown> | undefined
    try {
      const parsed = ts.parseConfigFileTextToJson(key, text)
      config = !parsed.error && parsed.config && typeof parsed.config === 'object' ? parsed.config : undefined
    } catch { /* A broken config stays as it is. */ }
    if (!config || !('extends' in config)) continue
    const absolute = diskOf(key)
    const resolved = await chain(absolute, config, [])
    if (!resolved.baseUrl && !resolved.paths) continue
    const dir = posix.dirname(key) === '.' ? '' : posix.dirname(key)
    const relative = (to: string) => posix.relative(dir || '.', to) || '.'
    const baseKey = resolved.baseUrl ? keyOf(resolved.baseUrl) : undefined
    const baseDir = baseKey === undefined ? dir : baseKey
    const paths: Record<string, string[]> = Object.create(null)
    for (const [pattern, targets] of Object.entries(resolved.paths ?? {})) {
      paths[pattern] = targets.flatMap(target => {
        const targetKey = keyOf(target)
        return targetKey === undefined ? [] : [posix.relative(baseDir || '.', targetKey) || '.']
      })
    }
    const own = (config.compilerOptions && typeof config.compilerOptions === 'object' ? config.compilerOptions : {}) as Record<string, unknown>
    files.set(key, JSON.stringify({ ...config, extends: undefined, compilerOptions: { ...own, baseUrl: relative(baseDir), ...(resolved.paths && { paths }) } }))
  }
}
