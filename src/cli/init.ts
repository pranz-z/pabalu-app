import { randomUUID } from 'node:crypto'
import { lstat, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { instructions } from '../mcp/index.js'

const tag = '<!-- pabalu:start -->'
const key = 'pabalu'
const rule = [tag, '## Pabalu', '', instructions, '<!-- pabalu:end -->'].join('\n')

async function existing(path: string) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1 || info.size > 262_144 || await realpath(path) !== path) {
      throw new Error('Init requires regular configuration files in the project folder.')
    }
    const handle = await open(path, 'r')
    try {
      const opened = await handle.stat()
      if (opened.dev !== info.dev || opened.ino !== info.ino || await realpath(path) !== path) {
        throw new Error('A configuration file changed while init was reading it.')
      }
      const buffer = Buffer.alloc(262_145)
      const { bytesRead } = await handle.read(buffer)
      if (bytesRead > 262_144) throw new Error('A configuration file exceeds the init size limit.')
      return buffer.toString('utf8', 0, bytesRead)
    } finally { await handle.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export async function confirmInit() {
  if (!process.stdin.isTTY) throw new Error('Run init in an interactive terminal or use --yes.')
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try { return /^y(?:es)?$/i.test((await prompt.question('Merge these files? [y/N] ')).trim()) }
  finally { prompt.close() }
}

export async function initProject(path: string, yes: boolean, output: (line: string) => void, confirm = confirmInit) {
  const root = await realpath(resolve(path))
  if (!(await lstat(root)).isDirectory()) throw new Error('Choose a local project folder.')
  const configPath = join(root, '.mcp.json')
  const rulesPath = join(root, 'AGENTS.md')
  const [config, rules] = await Promise.all([existing(configPath), existing(rulesPath)])
  let parsed: unknown
  try { parsed = config === undefined ? {} : JSON.parse(config.replace(/^\uFEFF/, '')) }
  catch { throw new Error('Fix the invalid JSON in .mcp.json before running init.') }
  if (!object(parsed) || (Object.hasOwn(parsed, 'mcpServers') && !object(parsed.mcpServers))) {
    throw new Error('Use a JSON object for .mcp.json and its mcpServers property.')
  }
  const servers = object(parsed.mcpServers) ? parsed.mcpServers : {}
  // Inside the desktop app execPath is Pabalu.exe, which only behaves as Node with this variable set.
  const entry = { command: process.execPath, args: [fileURLToPath(new URL('./index.js', import.meta.url)), 'mcp', root],
    ...(process.versions.electron && { env: { ELECTRON_RUN_AS_NODE: '1' } }) }
  const previous = servers[key]
  const generatedByOlderInit = object(previous) && Object.keys(previous).length === 2 && previous.command === key &&
    Array.isArray(previous.args) && previous.args.length === 2 && previous.args[0] === 'mcp' && previous.args[1] === root
  const hasExisting = Object.hasOwn(servers, key) && !generatedByOlderInit
  output('.mcp.json\n' + JSON.stringify({ mcpServers: { [key]: entry } }, null, 2))
  output('The generated .mcp.json entry is machine-specific. It uses absolute Node, CLI, and project paths.')
  if (generatedByOlderInit) output('Replacing the previous generated MCP command.')
  if (hasExisting) output('Keeping the existing Pabalu MCP entry.')
  output('AGENTS.md\n' + rule)
  const eol = rules?.includes('\r\n') ? '\r\n' : '\n'
  const nextRules = (rules ?? '') + (rules ? (rules.endsWith(eol) ? eol : eol + eol) : '') + rule.replaceAll('\n', eol) + eol
  const files = [
    ...(!hasExisting ? [{ path: configPath, old: config, next: JSON.stringify({ ...parsed, mcpServers: { ...servers, [key]: entry } }, null, 2) + '\n' }] : []),
    ...(!rules?.includes(tag) ? [{ path: rulesPath, old: rules, next: nextRules }] : []),
  ]
  if (!files.length || (!yes && !await confirm())) return
  if (await realpath(root) !== root || (await Promise.all(files.map(file => existing(file.path)))).some((old, i) => old !== files[i].old)) {
    throw new Error('A configuration file changed. Run init again to review the updated files.')
  }
  for (const file of files) {
    if (file.old === undefined) {
      await writeFile(file.path, file.next, { flag: 'wx' })
      continue
    }
    const temp = file.path + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temp, file.next, { flag: 'wx' })
      if (await existing(file.path) !== file.old) throw new Error('A configuration file changed. Run init again.')
      await rename(temp, file.path)
    } finally { await rm(temp, { force: true }) }
  }
  output('Merged Pabalu setup.')
}
