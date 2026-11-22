import { readFile } from 'node:fs/promises'
import { get, request } from 'node:http'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parseArgs } from '../src/cli/args.js'
import { GitHub } from '../src/github/index.js'
import { runCli } from '../src/cli/run.js'
import { renderHtml } from '../src/server/html.js'
import { openServer } from '../src/server/index.js'
import { defaults, preset } from '../src/shared/preferences.js'
import { fixture } from './fixture.js'

test('CLI recognizes paths, exports and local server controls', () => {
  expect(parseArgs(['./folder with spaces', '--port', '0', '--no-open'])).toMatchObject({ path: './folder with spaces', port: 0, open: false })
  expect(parseArgs(['export', 'https://github.com/example/shop', '-o', 'shop.html'])).toMatchObject({ command: 'export', output: 'shop.html' })
  expect(parseArgs(['--help']).command).toBe('help')
  expect(parseArgs(['--version']).command).toBe('version')
  expect(() => parseArgs(['--port', '65536'])).toThrow()
  expect(() => parseArgs(['--unknown'])).toThrow()
})

test('CLI entry point prints help, version and the GitHub availability message', async () => {
  const run = async (...args: string[]) => {
    const lines: string[] = []
    await runCli(args, line => lines.push(line), { github: new GitHub() })
    return lines.join('\n')
  }
  expect((await run('--help'))).toContain('codebase-explainer export')
  const manifest = JSON.parse(await readFile('package.json', 'utf8'))
  expect((await run('--version')).trim()).toBe(manifest.version)
  expect((await run('github', 'login'))).toContain("GitHub login isn't configured. Continue as a guest")
})

test('export escapes repo text and uses the same inline application bundle', () => {
  const hostile = '</sCrIpT><img src=x onerror=alert(1)>&'
  const page = renderHtml({ script: 'window.start = true', css: 'body{}', notices: '' }, { mode: 'export', project: { name: hostile, facts: {features: [], models: [], pages: [], diagnostics: [], declaredRelations: [], possibleRelations: [], symbolHashes: {}}, sources: [], snippets: {} } })
  expect(page).not.toContain(hostile)
  expect(page).toContain('window.start = true')
  expect(page).toContain('contains code')
  const json = page.match(/<script[^>]+id="explainer-data"[^>]*>([^<]+)<\/script>/)![1]
  expect(JSON.parse(json).project.name).toBe(hostile)
})

test('only exports carry the license notices, as text', () => {
  const assets = { script: '', css: '', notices: 'Copyright <someone@example.com> </pre><b>markup</b> & co' }
  const project = { name: 'app', facts: {features: [], models: [], pages: [], diagnostics: [], declaredRelations: [], possibleRelations: [], symbolHashes: {}}, sources: [], snippets: {} }
  const page = renderHtml(assets, { mode: 'export', project })
  expect(page).toContain('Copyright &lt;someone@example.com&gt; &lt;/pre&gt;&lt;b&gt;markup&lt;/b&gt; &amp; co')
  expect(page).not.toContain('<b>markup</b>')
  expect(renderHtml(assets, { mode: 'local' })).not.toContain('license-notices"><summary>')
})

test('server rejects invalid security inputs and persists every setting on a new port', async () => {
  const dir = fixture({})
  const preferencesFile = join(dir, 'preferences.json')
  const assets = { script: '', css: '', notices: '' }
  const settings = { ...defaults, onboarded: true, guessOffered: true, preferences: { ...preset('senior'), opensOn: 'learn' as const, detail: 'main' as const, explanations: 'off' as const, glossary: true, guessFirst: true } }
  const first = await openServer({ cwd: dir, sample: dir, assets, preferencesFile, port: 0 })
  let second: Awaited<ReturnType<typeof openServer>> | undefined
  try {
    const headers = { Authorization: 'Bearer ' + first.token, Origin: first.origin }
    const api = (path: string, init?: RequestInit) => fetch(first.origin + '/api/' + path, init)
    expect((await fetch(first.origin)).headers.get('content-security-policy')).toMatch(/script-src 'sha256-/)
    expect((await api('state')).status).toBe(403)
    expect((await api('state', { headers: { ...headers, Origin: 'https://example.test' } })).status).toBe(403)
    const badHost = await new Promise<number | undefined>((resolve, reject) => {
      get(first.origin + '/api/state', { headers: { ...headers, Host: 'example.test' } }, response => {
        response.resume()
        resolve(response.statusCode)
      }).on('error', reject)
    })
    expect(badHost).toBe(403)
    expect((await api('source?file=..%2fsecret&line=1', { headers })).status).toBe(404)
    expect((await api('preferences', { method: 'POST', headers, body: 'a'.repeat(17000) })).status).toBe(413)
    const oversizedStream = await new Promise<number | undefined>((resolve, reject) => {
      const upload = request(first.origin + '/api/preferences', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      }, response => {
        response.resume()
        resolve(response.statusCode)
      })
      upload.on('error', reject)
      upload.write('a'.repeat(10_000))
      upload.end('b'.repeat(7_000))
    })
    expect(oversizedStream).toBe(413)
    expect((await api('preferences', { method: 'POST', headers: { Authorization: headers.Authorization }, body: JSON.stringify(settings) })).status).toBe(403)
    expect((await api('preferences', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(settings) })).status).toBe(200)
    expect(JSON.parse(await readFile(preferencesFile, 'utf8'))).toEqual(settings)
    second = await openServer({ cwd: dir, sample: dir, assets, preferencesFile, port: 0 })
    expect(second.origin).not.toBe(first.origin)
    expect(second.token).not.toBe(first.token)
    expect((await fetch(second.origin + '/api/state', { headers: { Authorization: headers.Authorization } })).status).toBe(403)
    const state = await fetch(second.origin + '/api/state', { headers: { Authorization: 'Bearer ' + second.token } })
    expect((await state.json()).settings).toEqual(settings)
  } finally {
    await Promise.all([first.close(), second?.close()])
  }
})
