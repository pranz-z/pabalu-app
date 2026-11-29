import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { Header } from 'tar'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { runCli as RunCli } from '../src/cli/run.js'
import type { openServer as OpenServer } from '../src/server/index.js'
import { defaults } from '../src/shared/preferences.js'
import type { LocalState } from '../src/shared/local.js'
import { fixture } from './fixture.js'
import { GitHub } from '../src/github/index.js'
import { parseRepository } from '../src/github/network.js'

const repo = { owner: 'example', repo: 'library', ref: 'feature/review' }
const clientId = 'example-client'
const sentinel = 'SENTINEL_ACCESS_TOKEN'
const device = { device_code: 'internal-device-code', user_code: 'TEST-CODE', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }
const response = (value: unknown) => Response.json(value)
function keychain() {
  let value: string | null = null
  return { read: async () => value, write: async (next: string) => { value = next }, remove: async () => { value = null } }
}
function member(path: string, type: Header['type'] = 'File', content = 'hello') {
  const body = Buffer.from(content)
  const header = new Header()
  Object.assign(header, { path, type, size: body.length, mode: 0o644, linkpath: ['SymbolicLink', 'Link'].includes(type) ? 'target' : '' })
  header.encode()
  return Buffer.concat([header.block!, body, Buffer.alloc((512 - body.length % 512) % 512)])
}
const pack = (...members: Buffer[]) => gzipSync(Buffer.concat([...members, Buffer.alloc(1024)]))
const archive = (...args: Parameters<typeof member>) => pack(member(...args))

test('only accepts GitHub repository URLs with an optional git suffix and tree ref', () => {
  expect(parseRepository('github.com/example/library.git/tree/feature%2Freview')).toEqual(repo)
  expect(parseRepository('https://github.com/example/library')).toEqual({ owner: 'example', repo: 'library' })
  for (const url of ['http://github.com/example/library', 'https://github.com:443/example/library', 'https://github.com/other/../example/library',
    'https://github.com.evil.test/example/library', 'https://github.com@example.test/example/library', 'github.com/example/library/blob/main/a',
    'github.com/example/library?token=x', 'github.com/example/library/tree/a%2F..%2Fb', 'github.com/example/library/tree/a%255Cb']) {
    expect(() => parseRepository(url)).toThrow(/GitHub repository URL/)
  }
})

test('device polling observes intervals, handles slow down, stores credentials and refreshes', async () => {
  const credentials = keychain()
  let now = 0
  const calls: string[] = []
  const replies = [device, { error: 'authorization_pending' }, { error: 'slow_down' },
    { access_token: sentinel, expires_in: 10, refresh_token: 'refresh-secret', refresh_token_expires_in: 1000 },
    { access_token: 'updated-token', expires_in: 100, refresh_token: 'updated-refresh', refresh_token_expires_in: 1000 }]
  const github = new GitHub({ clientId, credentials, now: () => now, fetch: async (url, init) => {
    calls.push(String(url) + ' ' + String(init?.body))
    expect(init?.redirect).toBe('manual')
    return response(replies.shift())
  } })
  expect(await github.begin()).toMatchObject({ phase: 'pending', code: 'TEST-CODE', retryAfter: 5000 })
  expect(JSON.stringify(await github.poll())).not.toContain(device.device_code)
  expect(calls).toHaveLength(1)
  now = 5000
  expect(await github.poll()).toMatchObject({ phase: 'pending', retryAfter: 5000 })
  now = 10000
  expect(await github.poll()).toMatchObject({ phase: 'pending', retryAfter: 10000 })
  now = 20000
  expect(await github.poll()).toEqual({ phase: 'signed-in' })
  expect(await credentials.read()).toContain(sentinel)
  now = 31000
  expect(await github.token()).toBe('updated-token')
  expect(calls.at(-1)).toContain('grant_type=refresh_token')
  expect(calls.join(' ')).not.toContain('client_secret')
  await github.logout()
  expect(await credentials.read()).toBeNull()
})

test.each(['access_denied', 'expired_token', 'incorrect_device_code', 'incorrect_client_credentials', 'device_flow_disabled', 'unsupported_grant_type', 'unexpected'])(
  'device flow ends with a safe message for %s', async error => {
    let now = 0
    const github = new GitHub({ clientId, credentials: keychain(), now: () => now,
      fetch: async url => response(String(url).endsWith('/code') ? device : { error, error_description: sentinel }) })
    await github.begin()
    now = 5000
    const state = await github.poll()
    expect(state).toMatchObject({ phase: 'guest', message: expect.any(String) })
    expect(JSON.stringify(state)).not.toContain(sentinel)
    expect(await github.poll()).toMatchObject({ phase: 'guest' })
  })

test('archives strip authorization at redirects and remove temporary sources on failure', async () => {
  let root = ''
  const locations: string[] = []
  const github = new GitHub({ fetch: async (url, init) => {
    const target = new URL(String(url))
    locations.push(target.hostname)
    const headers = new Headers(init?.headers)
    if (target.hostname === 'api.github.com') {
      expect(headers.get('authorization')).toBe('Bearer ' + sentinel)
      expect(target.pathname).toBe('/repos/example/library/tarball/feature%2Freview')
      return new Response(null, { status: 302, headers: { Location: 'https://codeload.github.com/example/library/legacy.tar.gz/main?token=archive-only' } })
    }
    expect(headers.has('authorization')).toBe(false)
    return new Response(archive('library-root/app/route.ts'))
  } })
  await expect(github.withArchive(repo, sentinel, undefined, async folder => {
    root = folder
    expect(await readFile(join(folder, 'app', 'route.ts'), 'utf8')).toBe('hello')
    throw new Error('scan failed')
  })).rejects.toThrow('scan failed')
  expect(locations).toEqual(['api.github.com', 'codeload.github.com'])
  await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' })
})

test.each([
  ['../outside', 'File'], ['/absolute/file', 'File'], ['root/a/../../escape', 'File'],
  ['root/folder\\name', 'File'], ['root/NUL.txt', 'File'], ['root/file:stream', 'File'],
  ['root/link', 'SymbolicLink'], ['root/link', 'Link'], ['root/device', 'CharacterDevice'],
] as const)('rejects unsafe archive entry %s (%s)', async (path, type) => {
  const github = new GitHub({ fetch: async () => new Response(archive(path, type)) })
  await expect(github.withArchive(repo, undefined, undefined, async () => { throw new Error('unexpected scan') }))
    .rejects.toThrow(/unsafe or invalid archive/)
})

test('local expiry and cancellation never send an extra device poll', async () => {
  let now = 0
  let calls = 0
  const github = new GitHub({ clientId, credentials: keychain(), now: () => now,
    fetch: async () => { calls++; return response({ ...device, expires_in: 4 }) } })
  await github.begin()
  now = 4000
  expect(await github.poll()).toMatchObject({ phase: 'guest', message: expect.stringContaining('expired') })
  await github.begin()
  await github.cancel()
  expect(await github.poll()).toEqual({ phase: 'guest' })
  expect(calls).toBe(2)
})

test('a locked keychain keeps login in guest mode, with no credentials persisted', async () => {
  const unavailable = async () => { throw new Error(sentinel) }
  const github = new GitHub({ clientId, credentials: { read: unavailable, write: unavailable, remove: unavailable },
    fetch: async () => { throw new Error('unexpected fetch') } })
  expect(await github.begin()).toEqual({ phase: 'guest', message: expect.stringContaining('OS keychain is unavailable') })
  await expect(github.repositories()).rejects.toThrow('OS keychain is unavailable')
  await expect(github.logout()).rejects.toThrow('OS keychain is unavailable')

  let now = 0
  const failedWrite = new GitHub({ clientId, credentials: { ...keychain(), write: unavailable }, now: () => now,
    fetch: async url => response(String(url).endsWith('/code') ? device : { access_token: sentinel }) })
  await failedWrite.begin()
  now = 5000
  expect(await failedWrite.poll()).toEqual({ phase: 'guest', message: expect.stringContaining('OS keychain is unavailable') })
  expect(await failedWrite.token(false)).toBeUndefined()
})

test('an invalid refresh token clears the expired credential and allows a new login', async () => {
  const credentials = keychain()
  await credentials.write(JSON.stringify({ access: sentinel, expires: 1000, refresh: 'revoked-refresh' }))
  const github = new GitHub({ clientId, credentials, now: () => 2000,
    fetch: async url => response(String(url).endsWith('/code') ? device : { error: 'bad_refresh_token', error_description: sentinel }) })
  await expect(github.repositories()).rejects.toThrow('sign-in expired')
  expect(await credentials.read()).toBeNull()
  expect(await github.begin()).toMatchObject({ phase: 'pending', code: 'TEST-CODE' })
})

test.each([
  'https://elsewhere.test/example/library/tar.gz/main',
  'http://codeload.github.com/example/library/tar.gz/main',
  'https://codeload.github.com:8443/example/library/tar.gz/main',
  'https://codeload.github.com.example.test/example/library/tar.gz/main',
  'https://codeload.github.com/login/oauth/access_token',
  'https://github.com/login/device/code',
  'https://api.github.com/user',
  'https://codeload.github.com/example/library/tar.gz/main?token=' + sentinel,
])('blocks unsafe archive redirect %s before issuing another request', async location => {
  let calls = 0
  const github = new GitHub({ fetch: async () => {
    calls++
    return new Response(null, { status: 302, headers: { Location: location } })
  } })
  await expect(github.withArchive(repo, sentinel, undefined, async () => {})).rejects.toThrow('cannot be used safely')
  expect(calls).toBe(1)
})

test.each([
  [404, {}, /may be private/],
  [403, { 'x-ratelimit-remaining': '0' }, /limiting requests/],
  [429, {}, /limiting requests/],
  [413, {}, /too large/],
] as const)('describes GitHub %s with a safe message', async (status, headers, pattern) => {
  const github = new GitHub({ fetch: async () => new Response(sentinel, { status, headers }) })
  await expect(github.open(repo, false, undefined, async () => {})).rejects.toThrow(pattern)
})

test('describes an offline request without exposing the fetch error', async () => {
  const github = new GitHub({ fetch: async () => { throw new Error(sentinel) } })
  await expect(github.open(repo, false, undefined, async () => {})).rejects.toThrow('Check your internet connection')
})

test('enforces compressed, expanded and entry limits', async () => {
  const fullSize = new Response(null, { headers: { 'content-length': String(33 * 1024 * 1024) } })
  const chunk = new Uint8Array(1024 * 1024)
  // An incompressible gzip stream is unnecessary here: an oversized first chunk
  // is rejected by the compressed-byte counter before it reaches gzip.
  const noLength = new Response(new Uint8Array(33 * 1024 * 1024))
  const expansion = new Response(gzipSync(Buffer.concat(Array.from({ length: 97 }, () => chunk))))
  const entry = member('root/a', 'File', '')
  const tooMany = new Response(pack(...Array.from({ length: 20_001 }, (_, index) => {
    // Select distinct names so path validation does not stop before the limit.
    return index ? member('root/a' + index, 'File', '') : entry
  })))
  for (const body of [fullSize, noLength, expansion, tooMany]) {
    const github = new GitHub({ fetch: async () => body })
    await expect(github.open(repo, false, undefined, async () => {})).rejects.toThrow('too large')
  }
}, 30_000) // builds 97 MB and 20,001 tar entries: about 1s alone, over 5s when the suite runs in parallel

function pax(key: string, value: string) {
  const payload = key + '=' + value + '\n'
  let length = Buffer.byteLength(payload) + 2
  while (length !== Buffer.byteLength(payload) + String(length).length + 1) length = Buffer.byteLength(payload) + String(length).length + 1
  return length + ' ' + payload
}

test('accepts Git-style PAX metadata while rejecting path overrides and collisions', async () => {
  const metadata = member('pax_global_header', 'GlobalExtendedHeader', pax('comment', 'a'.repeat(40)))
  const extended = (path: string) => member('root/PaxHeader', 'ExtendedHeader', pax('path', path))
  const source = member('root/placeholder')
  const github = new GitHub({ fetch: async () => new Response(pack(metadata, extended('root/app/route.ts'), source, member('root/.env.local'))) })
  let root = ''
  await github.open(repo, false, undefined, async folder => {
    root = folder
    expect(await readFile(join(folder, 'app', 'route.ts'), 'utf8')).toBe('hello')
    await expect(access(join(folder, '.env.local'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const body of [
    pack(extended('root/../escape.ts'), source),
    pack(member('root/src/index.ts'), member('root/SRC/other.ts')),
    pack(member('root/folder.ts'), member('root/folder.ts/nested.ts')),
    pack(member('root/a'), member('other/b')),
  ]) {
    const bad = new GitHub({ fetch: async () => new Response(body) })
    await expect(bad.open(repo, false, undefined, async () => {})).rejects.toThrow('unsafe or invalid archive')
  }
})

test('abort removes the checkout even when it interrupts the scan', async () => {
  const github = new GitHub({ fetch: async () => new Response(archive('root/app/route.ts')) })
  const controller = new AbortController()
  let root = ''
  await expect(github.open(repo, false, controller.signal, async folder => {
    root = folder
    controller.abort()
    controller.signal.throwIfAborted()
  })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' })
})

const sourceArchive = () => new Response(archive('library-root/app/api/orders/route.ts',
  'File', "export function GET() { return Response.json({ status: process.env.APP_STATUS ?? 'synthetic' }) }"))
const assets = { script: 'window.start = true', css: 'body{}', notices: '' }

describe('built GitHub entry points', () => {
  let build: string | undefined
  let runCli: typeof RunCli
  let openServer: typeof OpenServer
  let BuiltGitHub: typeof GitHub

  beforeAll(async () => {
    build = await mkdtemp(resolve('.pabalu-github-test-'))
    const compiler = resolve('node_modules/typescript/bin/tsc')
    await promisify(execFile)(process.execPath, [compiler, '-p', 'tsconfig.build.json', '--outDir', join(build, 'dist')])
    const load = (path: string) => import(pathToFileURL(join(build!, 'dist', path)).href)
    ;({ runCli } = await load('cli/run.js'))
    ;({ openServer } = await load('server/index.js'))
    ;({ GitHub: BuiltGitHub } = await load('github/index.js'))
  }, 30_000)

  afterAll(async () => {
    if (build?.startsWith(resolve('.pabalu-github-test-'))) await rm(build, { recursive: true, force: true })
  })

test('CLI export opens a public repository without app configuration or credentials', async () => {
  const root = fixture({})
  const outputFile = join(root, 'output.html')
  const lines: string[] = []
  const github = new BuiltGitHub({ fetch: async (url, init) => {
    expect(String(url)).toBe('https://api.github.com/repos/example/library/tarball/feature%2Freview')
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    return sourceArchive()
  } })
  await runCli(['export', 'github.com/example/library.git/tree/feature/review', '-o', outputFile], line => lines.push(line), { github, assets })
  const html = await readFile(outputFile, 'utf8')
  expect(lines).toEqual([expect.stringContaining('Exported ')])
  expect(html).toContain('example/library')
  expect(html).toContain('app/api/orders/route.ts')
  expect(html).toContain('synthetic')
  expect(html).toContain("connect-src 'none'")
})

test('local HTTP sign-in, installation pagination, private scan, export and logout expose no credential', async () => {
  const root = fixture({})
  const preferencesFile = join(root, 'preferences.json')
  await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true }))
  let now = 0
  const credentials = keychain()
  const urls: string[] = []
  const github = new BuiltGitHub({ clientId, credentials, now: () => now, fetch: async (input, init) => {
    const url = new URL(String(input))
    urls.push(url.pathname + url.search)
    if (url.pathname === '/login/device/code') return response(device)
    if (url.pathname === '/login/oauth/access_token') return response({ access_token: sentinel })
    if (url.hostname === 'codeload.github.com') {
      expect(new Headers(init?.headers).has('authorization')).toBe(false)
      return sourceArchive()
    }
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + sentinel)
    if (url.pathname === '/user/installations') return response({ installations: [{ id: 42, token: sentinel }] })
    if (url.pathname === '/user/installations/42/repositories') {
      if (url.searchParams.get('page') === '1') return Response.json({ repositories: [{ full_name: 'example/handbook', private: false }] }, {
        headers: { Link: '<https://elsewhere.test/never-follow>; rel="next"' },
      })
      return response({ repositories: [{ full_name: 'example/library', private: true, token: sentinel }] })
    }
    expect(url.pathname).toBe('/repos/example/library/tarball')
    return new Response(null, { status: 302, headers: { Location: 'https://codeload.github.com/example/library/legacy.tar.gz/main?token=archive-only' } })
  } })
  const server = await openServer({ cwd: root, sample: root, port: 0, assets, preferencesFile, github })
  try {
    const request = async (path: string, body?: unknown) => {
      const res = await fetch(server.origin + '/api/' + path, {
        headers: { Authorization: 'Bearer ' + server.token, Origin: server.origin, 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      })
      const text = await res.text()
      expect(res.ok, text).toBe(true)
      expect(text).not.toContain(sentinel)
      expect(text).not.toContain(device.device_code)
      expect(text).not.toContain('archive-only')
      return text
    }
    expect(JSON.parse(await request('github/login', { action: 'begin' }))).toMatchObject({ code: 'TEST-CODE' })
    now = 5000
    expect(JSON.parse(await request('github/login', { action: 'poll' }))).toEqual({ phase: 'signed-in' })
    expect(JSON.parse(await request('github/repositories', {}))).toEqual([
      { name: 'example/handbook', private: false }, { name: 'example/library', private: true },
    ])
    await request('scan', { choice: 'repository', path: 'github.com/example/library' })
    let state: LocalState | undefined
    for (let tries = 0; tries < 100; tries++) {
      state = JSON.parse(await request('state'))
      if (state?.scan.phase !== 'scanning') break
      await delay(30)
    }
    expect(state?.scan).toMatchObject({ phase: 'ready', project: { name: 'example/library', readOnly: true } })
    const readOnly = await fetch(server.origin + '/api/workspace/change', {
      method: 'POST', headers: { Authorization: 'Bearer ' + server.token, Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'add_table', table: 'Book' }),
    })
    expect(readOnly.status).toBe(403)
    const review = JSON.parse(await request('review'))
    expect(review.review.findings).toHaveLength(1)
    const [finding] = review.review.findings
    expect(finding).toMatchObject({ check: 'variable-not-listed', evidence: [{ variable: 'APP_STATUS' }] })
    const accepted = { [finding.id]: 'Checked deployment setup' }
    expect(JSON.parse(await request('review/accept', {
      project: review.project, id: finding.id, note: accepted[finding.id],
    })).accepted).toEqual(accepted)
    const html = await request('export')
    expect(html).toContain('synthetic')
    expect(html).toContain('Read-only export')
    await request('github/login', { action: 'logout' })
    expect(await credentials.read()).toBeNull()
    const requests = urls.length
    await request('library/open', { id: state?.projects[0].id })
    for (let tries = 0; tries < 100; tries++) {
      state = JSON.parse(await request('state'))
      if (state?.scan.phase !== 'scanning') break
      await delay(30)
    }
    expect(state?.scan).toMatchObject({ phase:'ready', project:{ name:'example/library', readOnly:true, fromSavedScan:true } })
    expect(JSON.parse(await request('review')).accepted).toEqual(accepted)
    expect(urls).toHaveLength(requests)
    expect(await request('export')).toContain('synthetic')
    expect(urls.filter(url => url.startsWith('/user/'))).toEqual([
      '/user/installations?per_page=100&page=1',
      '/user/installations/42/repositories?per_page=100&page=1',
      '/user/installations/42/repositories?per_page=100&page=2',
    ])
  } finally {
    await server.close()
  }
})
})

