import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { Header } from 'tar'
import { discard, GitHubError, responseChunks, tooLarge } from './network.js'

const compressedLimit = 32 * 1024 * 1024
const expandedLimit = 96 * 1024 * 1024
const entryLimit = 20_000
const invalid = () => new GitHubError('GitHub returned an unsafe or invalid archive. Try another repository or ref.', 422)
const utf8 = new TextDecoder('utf-8', { fatal: true })

async function expand(response: Response, signal: AbortSignal) {
  if (Number(response.headers.get('content-length')) > compressedLimit) {
    await discard(response)
    throw tooLarge()
  }
  const blocks: Buffer[] = []
  let compressed = 0
  let expanded = 0
  async function* input() {
    for await (const chunk of responseChunks(response, signal)) {
      compressed += chunk.length
      if (compressed > compressedLimit) throw tooLarge()
      yield chunk
    }
  }
  await pipeline(Readable.from(input()), createGunzip(), new Writable({
    write(chunk: Buffer, _encoding, done) {
      expanded += chunk.length
      if (expanded > expandedLimit) { done(tooLarge()); return }
      blocks.push(chunk)
      done()
    },
  }), { signal })
  return Buffer.concat(blocks, expanded)
}

function pathParts(path: string, directory: boolean) {
  const parts = (directory ? path.replace(/\/$/, '') : path).split('/')
  if (path.length > 2048 || parts.length > 64 || parts.some(part => !part || part.length > 255 || part === '.' || part === '..' ||
    /[\\:*?"<>|\x00-\x1f\x7f\uFFFD]/u.test(part) || /[. ]$/.test(part) ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)/i.test(part))) throw invalid()
  return parts
}

const paxMetadata = new Set(['comment', 'mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'charset', 'hdrcharset'])
function paxPath(body: Buffer, global: boolean) {
  if (!body.length || body.length > 64 * 1024) throw invalid()
  let offset = 0
  let path: string | undefined
  const keys = new Set<string>()
  while (offset < body.length) {
    const space = body.indexOf(32, offset)
    if (space < offset || space - offset > 6) throw invalid()
    const length = body.subarray(offset, space).toString('ascii')
    const end = offset + Number(length)
    if (!/^[1-9]\d*$/.test(length) || end <= space + 2 || end > body.length || body[end - 1] !== 10) throw invalid()
    const item = utf8.decode(body.subarray(space + 1, end - 1))
    const equal = item.indexOf('=')
    const key = item.slice(0, equal)
    if (equal < 1 || keys.has(key)) throw invalid()
    keys.add(key)
    if (!global && key === 'path') path = item.slice(equal + 1)
    else if (!paxMetadata.has(key)) throw invalid()
    offset = end
  }
  return path
}

interface Member { parts: string[]; body: Buffer; directory: boolean }
function members(data: Buffer, signal: AbortSignal) {
  const result: Member[] = []
  const paths = new Map<string, { name: string; file: boolean; explicit: boolean }>()
  let root: string | undefined
  let pending: { path?: string } | undefined
  let entries = 0
  for (let offset = 0; offset + 512 <= data.length;) {
    signal.throwIfAborted()
    if (data.subarray(offset, offset + 512).every(byte => byte === 0)) {
      if (!root || pending || data.length - offset < 1024 || data.length % 512 || data.subarray(offset).some(byte => byte !== 0)) throw invalid()
      return result
    }
    if (++entries > entryLimit) throw tooLarge()
    const flag = data[offset + 156]
    const header = new Header(data, offset)
    const size = header.size
    const start = offset + 512
    const directory = flag === 53
    const rawSize = data.subarray(offset + 124, offset + 136).toString('latin1').replace(/^[ ]+|[\x00 ]+$/g, '')
    if (!header.cksumValid || !header.path || !/^[0-7]+$/.test(rawSize) || size !== Number.parseInt(rawSize, 8)) throw invalid()
    const headerParts = pathParts(header.path, directory)
    offset = start + Math.ceil(size / 512) * 512
    if (offset > data.length) throw invalid()
    const body = data.subarray(start, start + size)
    if (flag === 120 || flag === 103) {
      if (pending || header.linkpath) throw invalid()
      const path = paxPath(body, flag === 103)
      if (flag === 120) pending = { path }
      continue
    }
    if (![0, 48, 53].includes(flag) || header.linkpath) throw invalid()
    const parts = pending?.path === undefined ? headerParts : pathParts(pending.path, directory)
    pending = undefined
    root ??= parts[0]
    if (parts[0] !== root || (parts.length === 1 && !directory)) throw invalid()
    for (let depth = 1; depth <= parts.length; depth++) {
      const name = parts.slice(0, depth).join('/')
      const key = name.normalize('NFC').toLowerCase()
      const known = paths.get(key)
      const explicit = depth === parts.length
      const file = explicit && !directory
      if (known && (known.name !== name || known.file || (explicit && (known.explicit || file)))) throw invalid()
      if (explicit || !known) paths.set(key, { name, file, explicit })
      if (paths.size > entryLimit) throw tooLarge()
    }
    if (parts.length > 1 && !parts.slice(1).some(part => part.toLowerCase().startsWith('.env') || part.toLowerCase() === '.git')) {
      result.push({ parts: parts.slice(1), body, directory })
    }
  }
  throw invalid()
}

export async function withExtractedArchive<T>(response: Response, signal: AbortSignal, use: (root: string) => Promise<T>) {
  let entries: Member[]
  try { entries = members(await expand(response, signal), signal) }
  catch (error) {
    signal.throwIfAborted()
    if (error instanceof GitHubError) throw error
    throw invalid()
  }
  const temp = await mkdtemp(join(tmpdir(), 'explainer-github-')).catch(() => {
    throw new GitHubError('Could not create a temporary folder for the GitHub repository.', 500)
  })
  try {
    for (const { parts, body, directory } of entries) {
      signal.throwIfAborted()
      const target = join(temp, ...parts)
      try {
        await mkdir(directory ? target : join(temp, ...parts.slice(0, -1)), { recursive: true })
        if (!directory) await writeFile(target, body, { flag: 'wx', mode: 0o600, signal })
      } catch {
        signal.throwIfAborted()
        throw new GitHubError('Could not unpack the GitHub repository into a temporary folder.', 500)
      }
    }
    signal.throwIfAborted()
    entries = []
    return await use(temp)
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {
      throw new GitHubError('Could not remove the temporary GitHub repository folder.', 500)
    })
  }
}
