import { reviewProject } from '../review/index.js'
import { reviewMarkdown } from '../review/markdown.js'
import { spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { configuredGitHub, repositoryInput, type GitHub } from '../github/index.js'
import { githubLoginUnavailable, githubRevoke, githubVerification } from '../shared/github.js'
import { loadAssets, renderHtml, type Assets } from '../server/html.js'
import { openServer } from '../server/index.js'
import { exportView, scanFolder, scanRepository } from '../server/scan.js'
import { startMcp } from '../mcp/index.js'
import { initProject } from './init.js'
import { help, parseArgs } from './args.js'
import { openWindow } from './window.js'

function openBrowser(url: string) {
  const [program, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url]
  const child = spawn(program, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => console.error('Open the printed URL in your browser.'))
  child.on('exit', code => { if (code) console.error('Open the printed URL in your browser.') })
  child.unref()
}

interface Options { github?: GitHub; assets?: Assets; signal?: AbortSignal; confirm?: () => Promise<boolean> }

async function githubCommand(github: GitHub, action: 'login' | 'logout' | 'repos', output: (line: string) => void, signal?: AbortSignal) {
  if (!github.configured) { output(githubLoginUnavailable); return }
  try {
    if (action === 'logout') {
      const result = await github.logout()
      if (result.phase === 'guest' && result.message) output(result.message)
      return
    }
    if (action === 'repos') {
      const repos = await github.repositories(signal)
      if (!repos.length) output('The GitHub App has access to no repositories for this account.')
      for (const repo of repos) output(repo.name + (repo.private ? ' (private)' : ''))
      return
    }
    let state = await github.begin()
    if (state.phase === 'pending') output('Open ' + githubVerification + ' and enter code ' + state.code + '.')
    while (state.phase === 'pending') {
      if (state.message) output(state.message)
      await delay(state.retryAfter, undefined, { signal })
      state = await github.poll()
    }
    if (state.phase === 'signed-in') output('Signed in to GitHub.')
    else if (state.message) output(state.message)
  } finally {
    if (action === 'logout') output('To revoke access on GitHub, visit ' + githubRevoke)
  }
}

export async function runCli(argv: string[], output = console.log, options: Options = {}) {
  const args = parseArgs(argv)
  if (args.command === 'help') { output(help); return }
  if (args.command === 'version') {
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    output(pkg.version)
    return
  }
  if (args.command === 'mcp' || args.command === 'init') {
    if (args.path && (/^[\\/]{2}|^[a-z][a-z0-9+.-]*:\/\//i.test(args.path) || repositoryInput(args.path))) {
      throw new Error('Choose a local project folder.')
    }
    const root = resolve(args.path ?? process.cwd())
    if (args.command === 'mcp') return startMcp(root, options.signal)
    return initProject(root, args.yes, output, options.confirm)
  }
  const github = options.github ?? configuredGitHub()
  if (args.command === 'github') {
    const stop = () => { void github.close() }
    options.signal?.addEventListener('abort', stop, { once: true })
    if (options.signal?.aborted) stop()
    try { await githubCommand(github, args.action, output, options.signal) }
    finally { options.signal?.removeEventListener('abort', stop); await github.close() }
    return
  }
  if (args.command === 'review') {
    const repo = args.path && repositoryInput(args.path)
    try {
      const snapshot = await (repo ? scanRepository(github,repo,false,undefined,options.signal) : scanFolder(args.path ?? process.cwd(),undefined,options.signal))
      const report = reviewProject(snapshot.project.facts)
      const body = args.json ? JSON.stringify(report,null,2) : reviewMarkdown(report)
      if (args.output) await writeFile(resolve(args.output),body,{flag:'wx'})
      else output(body)
      return report.findings.some(f => f.check === args.failOn) ? 1 : 0
    } finally { await github.close() }
  }
  if (args.command !== 'open' && args.command !== 'export') return
  const repo = args.path ? repositoryInput(args.path) : undefined
  const assets = options.assets ?? await loadAssets()
  if (args.command === 'export') {
    if (/^[\\/]{2}/.test(args.output)) throw new Error('Choose a local export file path.')
    const target = resolve(args.output)
    const stop = () => { void github.close() }
    options.signal?.addEventListener('abort', stop, { once: true })
    let project
    try {
      project = exportView(await (repo ? scanRepository(github, repo, false, undefined, options.signal)
        : scanFolder(args.path ?? process.cwd(), undefined, options.signal)))
    } finally {
      options.signal?.removeEventListener('abort', stop)
      await github.close()
    }
    options.signal?.throwIfAborted()
    await writeFile(target, renderHtml(assets, { mode: 'export', project }), { flag: 'wx' }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('The output file already exists. Choose a different path with -o.')
      throw error
    })
    output('Exported ' + target + '. This file contains code from the scanned project.')
    return
  }
  let windowed = false
  const onPagesGone = () => {
    if (!windowed) return
    output('Window closed. Pabalu stopped.')
    void server.close().finally(() => process.exit(0))
  }
  const server = await openServer({ onPagesGone, cwd: process.cwd(), selfSample: fileURLToPath(new URL('../examples/Pabalu/', import.meta.url)), sample: fileURLToPath(new URL('../../sample/', import.meta.url)),
    path: args.path, port: args.port, assets, github })
  output('Open ' + server.url)
  if (args.open) {
    windowed = !args.browser && openWindow(server.url)
    if (windowed) output('Pabalu is open in its own window. Close it to quit.')
    else openBrowser(server.url)
  }
  const stop = () => { void server.close() }
  options.signal?.addEventListener('abort', stop, { once: true })
  if (options.signal?.aborted) stop()
  return server
}

