import { checks, type CheckId } from '../review/types.js'

export type Arguments =
  | { command: 'help' | 'version' }
  | { command: 'github'; action: 'login' | 'logout' | 'repos' }
  | { command: 'open'; path?: string; port: number; open: boolean; browser: boolean }
  | { command: 'mcp'; path?: string }
  | { command: 'init'; path?: string; yes: boolean }
  | { command: 'review'; path?: string; output?: string; json: boolean; failOn?: CheckId }
  | { command: 'export'; path?: string; output: string }

export function parseArgs(args: string[]): Arguments {
  if (args[0] === 'github') {
    const action = args[1]
    if (action === '--help' || action === '-h') return { command: 'help' }
    if (args.length !== 2 || (action !== 'login' && action !== 'logout' && action !== 'repos')) {
      throw new Error('Use github login, github logout, or github repos.')
    }
    return { command: 'github', action }
  }
  const first = args[0]
  const command = first === 'review' || first === 'export' || first === 'mcp' || first === 'init' ? first : 'open'
  let index = command === 'open' ? 0 : 1
  let json = false
  let failOn: CheckId | undefined
  let yes = false
  let path: string | undefined
  let output: string | undefined
  let port = 0
  let open = true
  let browser = false
  let positional = false
  for (; index < args.length; index++) {
    const arg = args[index]
    if (!positional) {
      if (arg === '--') { positional = true; continue }
      if (arg === '--help' || arg === '-h') return { command: 'help' }
      if (arg === '--version' || arg === '-v') return { command: 'version' }
      if (arg === '--yes' && command === 'init') { yes = true; continue }
      if (arg === '--no-open' && command === 'open') { open = false; continue }
      if (arg === '--browser' && command === 'open') { browser = true; continue }
      if ((arg === '--port' || arg.startsWith('--port=')) && command === 'open') {
        const raw = arg === '--port' ? args[++index] : arg.slice(7)
        if (!raw || !/^\d{1,5}$/.test(raw) || Number(raw) > 65535) throw new Error('Use --port with a number from 0 to 65535.')
        port = Number(raw)
        continue
      }
      if (command === 'review' && arg === '--json') { json = true; continue }
      if (command === 'review' && arg === '--fail-on') {
        const value = args[++index]
        failOn = checks.find(id => id === value)
        if (!failOn) throw new Error('Give --fail-on a known review check id.')
        continue
      }
      if ((arg === '-o' || arg === '--output') && (command === 'export' || command === 'review')) {
        output = args[++index]
        if (!output || output.startsWith('-')) throw new Error('Give -o an output file path.')
        continue
      }
      if (arg.startsWith('-')) throw new Error('Unknown option ' + arg + '. See --help.')
    }
    if (path !== undefined) throw new Error('Choose one project path or URL.')
    path = arg
  }
  if (command === 'mcp') return { command, path }
  if (command === 'init') return { command, path, yes }
  if (command === 'review') return { command, path, output, json, failOn }
  return command === 'open' ? { command, path, port, open, browser } : { command, path, output: output ?? 'pabalu.html' }
}

export const help = `Usage
  pabalu [path|github-url] [--port <number>] [--browser | --no-open]
  pabalu review [path|github-url] [-o file] [--json] [--fail-on <check-id>]
  pabalu export [path|github-url] [-o pabalu.html]
  pabalu github <login|logout|repos>
  pabalu mcp [path]
  pabalu init [path] [--yes]
  pabalu --help
  pabalu --version

Open a local Next.js App Router or supported Laravel project. With no path, choose a folder or
try the sample in the browser. A port of 0 selects an available local port.
Pabalu opens in its own window when Chrome or Edge is installed. Closing
that window quits Pabalu. Use --browser for a normal browser tab.
Export defaults to the current folder and contains source excerpts.
Open public GitHub repositories as a guest. GitHub login for private
repositories requires PABALU_GITHUB_CLIENT_ID.`
