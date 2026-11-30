import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** A running `pabalu mcp` process whose client finished the MCP initialize handshake. */
export interface ConnectedAgent {
  /** What the client said about itself in the handshake. Self-reported, not verified. */
  client: string
  version: string
  /** The project folder this server reads. */
  root: string
  since: string
}

/** The heartbeat is the file's modified time. A file older than this belongs to a process that stopped. */
export const staleAfterMs = 15_000
const beatMs = 5_000
const safeName = /^[A-Za-z0-9._ -]{1,60}$/
const safeVersion = /^[A-Za-z0-9._+-]{1,40}$/

export function sessionsDir(userDir?: string) {
  if (userDir) return join(userDir, 'mcp-sessions')
  if (process.env.PABALU_USER_DIR) return join(resolve(process.env.PABALU_USER_DIR), 'mcp-sessions')
  const config = process.platform === 'win32' ? process.env.LOCALAPPDATA
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME
  return join(config || join(homedir(), '.config'), 'pabalu', 'mcp-sessions')
}

/** Names and versions come from the client. Anything odd is dropped, never shown. */
export function clean(name: unknown, version: unknown) {
  if (typeof name !== 'string' || !safeName.test(name)) return
  return { client: name, version: typeof version === 'string' && safeVersion.test(version) ? version : '' }
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/**
 * Records that this process has a connected client and keeps the record fresh until it ends.
 * Returns a function that removes the record. Failures are silent: the connection works without it.
 */
export async function announce(dir: string, agent: { client: string; version: string; root: string }, pid = process.pid) {
  const file = join(dir, pid + '.json')
  const record: ConnectedAgent & { pid: number } = { ...agent, pid, since: new Date().toISOString() }
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } finally { await rm(temp, { force: true }) }
    timer = setInterval(() => { const now = new Date(); void utimes(file, now, now).catch(() => {}) }, beatMs)
    timer.unref()
  } catch { /* remembering the connection is a convenience */ }
  return async () => {
    clearInterval(timer)
    await rm(file, { force: true }).catch(() => {})
  }
}

/** Agents with a live Pabalu MCP process right now. Records of stopped processes are ignored and cleaned up. */
export async function connectedAgents(dir: string, now = Date.now()): Promise<ConnectedAgent[]> {
  let names: string[]
  try { names = await readdir(dir) } catch { return [] }
  const agents: ConnectedAgent[] = []
  for (const name of names) {
    if (!/^\d{1,10}\.json$/.test(name)) continue
    const file = join(dir, name)
    try {
      const info = await stat(file)
      if (!info.isFile() || info.size > 4096) continue
      const record = JSON.parse(await readFile(file, 'utf8')) as Partial<ConnectedAgent & { pid: number }>
      const named = clean(record.client, record.version)
      const live = Number.isInteger(record.pid) && now - info.mtimeMs <= staleAfterMs && alive(record.pid!)
      if (!live) { if (now - info.mtimeMs > staleAfterMs * 4 || !alive(Number(name.slice(0, -5)))) await rm(file, { force: true }); continue }
      if (!named || typeof record.root !== 'string' || typeof record.since !== 'string' || record.root.length > 4096) continue
      agents.push({ ...named, root: record.root, since: record.since })
    } catch { /* unreadable or half-written: not connected as far as anyone can tell */ }
  }
  return agents.sort((a, b) => a.since.localeCompare(b.since))
}
