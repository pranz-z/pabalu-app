import { constants } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { inside } from '../engine/project/files.js'

export function hash(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export async function directory(path: string, create = false): Promise<boolean> {
  try {
    if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error('The storage directory must be a real local directory.')
    return true
  } catch (error) {
    if (!missing(error)) throw error
    if (!create) return false
    await directory(dirname(path), true)
    await mkdir(path, { mode: 0o700 }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
    return directory(path)
  }
}

export async function canonical(path: string): Promise<string> {
  try { return await realpath(path) }
  catch (error) {
    if (!missing(error) || dirname(path) === path) throw error
    return join(await canonical(dirname(path)), basename(path))
  }
}

export function overlaps(root: string, user: string) {
  return inside(root, user) !== undefined
}

export async function readJson(path: string, cap = 65_536): Promise<{ value: unknown; hash: string } | undefined> {
  try {
    if (!await directory(dirname(path))) return
    const before = await lstat(path)
    if (!before.isFile() || before.nlink !== 1 || before.size > cap || await realpath(path) !== path) return
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const actual = await handle.stat()
      if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== before.dev || actual.ino !== before.ino || await realpath(path) !== path) return
      const buffer = Buffer.alloc(before.size + 1)
      let size = 0
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size !== before.size) return
      const bytes = buffer.subarray(0, size)
      return { value: JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')), hash: createHash('sha256').update(bytes).digest('hex') }
    } finally { await handle.close() }
  } catch (error) {
    if (!missing(error) && !(error instanceof SyntaxError)) throw error
    return undefined
  }
}

export async function jsonFiles(path: string) {
  if (!await directory(path)) return []
  return (await readdir(path, { withFileTypes: true })).filter(item => item.isFile() && item.name.endsWith('.json')).map(item => item.name).sort()
}

export async function writeJson(path: string, value: unknown, maxBytes?: number) {
  const raw = JSON.stringify(value, null, maxBytes === undefined ? 2 : undefined) + '\n'
  if (maxBytes !== undefined && Buffer.byteLength(raw) > maxBytes) throw new Error('The scan snapshot exceeds the storage limit.')
  await directory(dirname(path), true)
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, raw, { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
    return createHash('sha256').update(raw).digest('hex')
  } finally { await rm(temp, { force: true }) }
}

export async function removeRecord(path: string) {
  if (await directory(dirname(path))) await rm(path, { force: true })
}
