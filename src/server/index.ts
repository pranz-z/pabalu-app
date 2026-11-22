import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { basename, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { LocalState, ScanStatus } from '../shared/local.js'
import { parseSettings } from '../shared/preferences.js'
import { preferenceStore, preferencesPath } from '../store/preferences.js'
import { csp, renderHtml, type Assets } from './html.js'
import { HttpError, readBody } from './request.js'
import { scanFolder, snippetAt, type Snapshot } from './scan.js'

interface Options {
  cwd: string
  sample: string
  path?: string
  port: number
  assets: Assets
  preferencesFile?: string
}

export async function openServer(options: Options) {
  const token = randomBytes(32).toString('hex')
  const bearer = Buffer.from('Bearer ' + token)
  const preferences = preferenceStore(options.preferencesFile ?? preferencesPath())
  const page = renderHtml(options.assets, { mode: 'local' })
  const policy = csp(options.assets, 'local')
  let origin = ''
  let status: ScanStatus = { phase: 'idle' }
  let active: AbortController | undefined
  let snapshot: Snapshot | undefined
  let preview: Snapshot | undefined
  let previewPending = true
  const previewController = new AbortController()

  function start(folder: string) {
    active?.abort()
    snapshot = undefined
    const current = new AbortController()
    active = current
    status = { phase: 'scanning', message: 'Finding project files...' }
    void scanFolder(folder, message => {
      if (active === current) status = { phase: 'scanning', message }
    }, current.signal).then(result => {
      if (active !== current) return
      snapshot = result
      status = { phase: 'ready', project: result.project }
    }, (error: Error) => {
      if (active === current) status = { phase: 'error', message: error.message }
    })
  }

  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', policy)
    const json = (code: number, value: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...(code === 413 && { Connection: 'close' }) })
      res.end(JSON.stringify(value))
    }
    try {
      const method = req.method
      const { host, origin: origins, authorization } = req.headersDistinct
      if (host?.length !== 1 || host[0] !== origin.slice('http://'.length) || (origins?.length ?? 0) > 1 ||
          (authorization?.length ?? 0) > 1 ||
          (req.headers.origin !== undefined && req.headers.origin !== origin) ||
          (method === 'POST' && req.headers.origin !== origin)) throw new HttpError(403, 'Request origin is forbidden.')
      const raw = req.url ?? ''
      if (!raw.startsWith('/') || raw.startsWith('//')) throw new HttpError(404, 'Route not found.')
      const queryIndex = raw.indexOf('?')
      const path = queryIndex === -1 ? raw : raw.slice(0, queryIndex)
      if (method === 'GET' && path === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(page)
        return
      }
      const supplied = Buffer.from(req.headers.authorization ?? '')
      if (supplied.length !== bearer.length || !timingSafeEqual(supplied, bearer)) throw new HttpError(403, 'Open the URL printed by the CLI to unlock this session.')

      if (method === 'GET' && path === '/api/state') {
        const settings = await preferences.read()
        const state: LocalState = { settings, scan: status, hasPath: !!options.path, folder: basename(options.cwd) || options.cwd }
        if (!settings.onboarded && (status.phase !== 'ready' || !status.project.facts.features.length)) {
          if (preview) state.preview = preview.project
          state.previewPending = previewPending
        }
        json(200, state)
      } else if (method === 'POST' && path === '/api/preferences') {
        const settings = parseSettings(await readBody(req))
        if (!settings) throw new HttpError(400, 'Invalid preference values.')
        await preferences.write(settings)
        json(200, settings)
      } else if (method === 'POST' && path === '/api/scan') {
        const input = await readBody(req) as { choice?: unknown; path?: unknown } | null
        const folder = input?.choice === 'cwd' ? options.cwd : input?.choice === 'sample' ? options.sample
          : input?.choice === 'path' && typeof input.path === 'string' && input.path.trim() &&
            input.path.length <= 4096 && !/^[\\/]{2}/.test(input.path.trim()) && !input.path.includes('\0') ? resolve(options.cwd, input.path.trim()) : undefined
        if (!folder) throw new HttpError(400, 'Choose a sample, the current folder, or a local folder path.')
        if (status.phase === 'scanning') throw new HttpError(409, 'A scan is already running. Wait for it to finish, then try again.')
        start(folder)
        json(202, status)
      } else if (method === 'GET' && path === '/api/source') {
        const query = new URLSearchParams(queryIndex === -1 ? '' : raw.slice(queryIndex + 1))
        const id = query.get('id') ?? ''
        const line = query.get('line') ?? ''
        const snippet = /^\d{1,9}$/.test(line) && snippetAt(snapshot?.linesById.get(id), Number(line))
        if (!snippet) throw new HttpError(404, 'This source snippet is unavailable.')
        json(200, snippet)
      } else {
        throw new HttpError(404, 'Route not found.')
      }
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      if (error instanceof HttpError) json(error.status, { message: error.message })
      else json(500, { message: 'The local server could not complete the request. Check your preferences folder and try again.' })
    }
  })
  server.setTimeout(15_000, socket => socket.destroy())
  server.maxConnections = 64
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, '127.0.0.1', () => {
      server.removeListener('error', reject)
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      resolve()
    })
  })
  if (options.path) start(options.path)
  void preferences.read().then(settings => {
    if (!settings.onboarded && !previewController.signal.aborted) {
      return scanFolder(options.sample, undefined, previewController.signal).then(result => { preview = result })
    }
  }).catch(() => {}).finally(() => { previewPending = false })
  return {
    origin, token, url: origin + '/#token=' + token,
    close() {
      previewController.abort()
      active?.abort()
      return new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}
