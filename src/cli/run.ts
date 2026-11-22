import { spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAssets, renderHtml } from '../server/html.js'
import { openServer } from '../server/index.js'
import { exportView, scanFolder } from '../server/scan.js'
import { help, parseArgs } from './args.js'

function openBrowser(url: string) {
  const [program, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url]
  const child = spawn(program, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => console.error('Open the printed URL in your browser.'))
  child.on('exit', code => { if (code) console.error('Open the printed URL in your browser.') })
  child.unref()
}

export async function runCli(argv: string[], output = console.log) {
  const args = parseArgs(argv)
  if (args.command === 'help') { output(help); return }
  if (args.command === 'version') {
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    output(pkg.version)
    return
  }
  if (args.command !== 'open' && args.command !== 'export') return
  if (args.path && /^[a-z][a-z\d+.-]*:\/\//i.test(args.path)) {
    if (/^https?:\/\/github\.com\//i.test(args.path)) {
      output('Opening GitHub repositories arrives in the next phase.')
      return
    }
    throw new Error('Use a local folder path or a github.com URL.')
  }
  const assets = await loadAssets()
  if (args.command === 'export') {
    if (/^[\\/]{2}/.test(args.output)) throw new Error('Choose a local export file path.')
    const target = resolve(args.output)
    const project = exportView(await scanFolder(args.path ?? process.cwd()))
    await writeFile(target, renderHtml(assets, { mode: 'export', project }), { flag: 'wx' }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('The output file already exists. Choose a different path with -o.')
      throw error
    })
    output('Exported ' + target + '. This file contains code from the scanned project.')
    return
  }
  const server = await openServer({ cwd: process.cwd(), sample: fileURLToPath(new URL('../../sample/', import.meta.url)),
    path: args.path, port: args.port, assets })
  output('Open ' + server.url)
  if (args.open) openBrowser(server.url)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.close() })
}

