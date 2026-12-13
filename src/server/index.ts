import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { basename, join, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import { configuredGitHub, repositoryInput, type GitHub } from '../github/index.js'
import { GitHubError, parseRepository, type Repository } from '../github/network.js'
import { mcpEntry } from '../mcp/config.js'
import { connectedAgents, sessionsDir } from '../mcp/sessions.js'
import type { LocalState, McpStatus, ProjectSource, SavedProject, ScanStatus } from '../shared/local.js'
import { parseAppearance } from '../shared/appearance.js'
import { parseSettings } from '../shared/preferences.js'
import { reviewRoute } from './review.js'
import { presence } from './presence.js'
import { appearanceStore } from '../store/appearance.js'
import { projectLibrary, resumeLimit, resumeSchema } from '../store/library.js'
import { projectStore, StoreError, type ProjectStore } from '../store/project.js'
import { attachAiFacts } from '../ai/load.js'
import { workspaceRoute } from './workspace.js'
import { preferenceStore, preferencesPath } from '../store/preferences.js'
import { loadChanges, recordScan } from '../store/scan-digest.js'
import { csp, renderHtml, type Assets } from './html.js'
import { HttpError, readBody } from './request.js'
import { exportView, resolveRoot, ScanError, scanFolder, scanRepository, snapshotSnippet, type Snapshot } from './scan.js'
import { savedScanSchema, scanCacheLimit, type SavedScan } from '../store/scan-cache.js'
import { readJson } from '../store/files.js'
import { fileURLToPath } from 'node:url'

interface Options {
  cwd: string
  selfSample?: string
  sample: string
  path?: string
  port: number
  assets: Assets
  preferencesFile?: string
  /** Runs shortly after the last open page goes away. */
  onPagesGone?: () => void
  userDir?: string
  github?: GitHub
  /** For tests: the scan time limit, a stop that acts like reaching it, and a wait before a scan's result is shown. */
  scan?: { timeoutMs?: number; stopWhen?: (progress: { traced: number; total: number }) => boolean; beforeReady?: () => Promise<void> }
}

export async function openServer(options: Options) {
  const token = randomBytes(32).toString('hex')
  const bearer = Buffer.from('Bearer ' + token)
  const preferencesFile = options.preferencesFile ?? preferencesPath()
  const preferences = preferenceStore(preferencesFile)
  const appearance = appearanceStore(preferencesFile)
  const library = projectLibrary(preferencesFile)
  const github = options.github ?? configuredGitHub()
  const initialRepo = options.path && repositoryInput(options.path) || undefined
  const page = renderHtml(options.assets, { mode: 'local' })
  const policy = csp(options.assets, 'local')
  let origin = ''
  let status: ScanStatus = { phase: 'idle' }
  let active: AbortController | undefined
  let snapshot: Snapshot | undefined
  // What a running local folder scan has traced so far. Never a project anyone can edit, save or export.
  let partialSnapshot: Snapshot | undefined
  let revision = 0
  let store: ProjectStore | undefined
  let workspaceQueue = Promise.resolve()
  let libraryWriteFailed = false

  const scans = new Set<Promise<void>>()
  const operations = new AbortController()

  async function persistScan(result: Snapshot) {
    const { library: saved, scannedAt } = result.project
    if (!saved || !scannedAt || (result.project.folder?.supported === false && !result.project.sampleEdition)) return
    try {
      const { name, facts, sources, folder, snippets } = exportView(result)
      const scannedBefore = !!(await library.get(saved.id))?.scannedAt
      await library.saveScan(saved.id, { scannedAt, project: { name, facts, sources, folder, ...(result.project.sampleEdition && { sampleVersion: 3 }) }, snippets: snippets ?? {} })
      result.project.scanSaved = true
      result.project.changes = await recordScan(preferencesFile, saved.id, result.project.facts, scannedAt, scannedBefore).catch(() => undefined)
    } catch { libraryWriteFailed = true }
  }

  function start(source: string | Repository, signIn = false, reuse = true, savedScan?: SavedScan): ScanStatus {
    operations.signal.throwIfAborted()
    active?.abort()
    snapshot = undefined
    partialSnapshot = undefined
    store = undefined
    const current = new AbortController()
    active = current
    status = { phase: 'scanning', message: reuse ? 'Opening project...' : 'Finding project files...' }
    const progress = (message: string) => {
      if (active === current && status.phase === 'scanning') status = { ...status, message }
    }
    const partial = {
      onUpdate: (next: Snapshot) => {
        if (active !== current || status.phase !== 'scanning') return
        partialSnapshot = next
        const { traced, total } = next.project.scanProgress!
        status = { phase: 'scanning', message: status.message, revision: ++revision, progress: { traced, total } }
      },
      ...(options.scan?.stopWhen && { stopWhen: options.scan.stopWhen }),
    }
    async function open(): Promise<{ result: Snapshot; entry: ProjectSource }> {
      const root = typeof source === 'string' ? await resolveRoot(source) : undefined
      const entry: ProjectSource = typeof source !== 'string' ? { kind: 'github', ...source, signIn }
        : options.selfSample && resolve(source) === resolve(options.selfSample) ? { kind: 'sample', edition: 'pabalu' }
        : resolve(source) === resolve(options.sample) ? { kind: 'sample' } : { kind: 'folder', path: root! }

      if (reuse) {
        const saved = !savedScan && await library.find(entry).catch(() => undefined)
        const cached = savedScan || (saved && await library.loadScan(saved.id).catch(() => undefined))
        const self = entry.kind === 'sample' && entry.edition
        const packaged = self && root === resolve(fileURLToPath(new URL('../examples/Pabalu', import.meta.url)))
        const bundled = packaged ? savedScanSchema.safeParse((await readJson(join(root!, '../pabalu-scan.json'), scanCacheLimit))?.value).data : undefined
        const stored = cached && (!self || (cached.project.sampleVersion === 3 && (!bundled || bundled.scannedAt === cached.scannedAt))) ? cached : undefined
        const selected = stored || bundled
        const changes = stored && saved && !self ? await loadChanges(preferencesFile, saved.id, stored.scannedAt).catch(() => undefined) : undefined
        if (selected) return { entry, result: {
          root: root ?? options.cwd, linesById: new Map(), savedSnippets: selected.snippets,
          project: { ...selected.project, scannedAt: selected.scannedAt, ...(stored && { fromSavedScan: true }), ...(changes && { changes }), ...(entry.kind === 'github' && { readOnly: true }) },
        } }

      }

      progress('Finding project files...')
      // Only a local folder shows its project while it is traced. Samples keep their own flow.
      const result = typeof source === 'string' ? await scanFolder(root!, progress, current.signal, true,
        { ...(options.scan?.timeoutMs && { timeoutMs: options.scan.timeoutMs }), ...(entry.kind === 'folder' && { partial }) })
        : await scanRepository(github, source, signIn, progress, current.signal)
      result.project.scannedAt = new Date().toISOString()
      return { result, entry }
    }
    const scan = open().then(async ({ result, entry }) => {
      await options.scan?.beforeReady?.()
      if (active !== current) return
      partialSnapshot = undefined
      // A scan stopped at the time limit stays read-only: it is listed in the library but never saved or checked.
      if (result.project.scanProgress) {
        try {
          const { id, resume } = await library.remember(result.project.name, entry)
          result.project.library = { id, resume }
          libraryWriteFailed = false
        } catch { libraryWriteFailed = true }
        if (active !== current) return
        snapshot = result
        status = { phase: 'ready', project: result.project }
        return
      }
      let nextStore: ProjectStore | undefined
      if (entry.kind === 'sample') result.project.sample = true
      if (entry.kind === 'sample' && entry.edition) {
        await attachAiFacts(result)
        result.project.sampleEdition = entry.edition
        result.project.readOnly = true
      }
      if (!result.project.readOnly) {
        try {
          nextStore = await projectStore(result.root, options.userDir)
          if (!result.project.fromSavedScan) await nextStore.rememberScan(result.project.facts.symbolHashes)
        } catch { nextStore = undefined }
      }
      if (active !== current) return
      store = nextStore
      if (store) result.project.workspaceId = randomUUID()
      if (result.project.folder?.supported !== false || result.project.sampleEdition) {
        try {
          const { id, resume } = await library.remember(result.project.name, entry)
          result.project.library = { id, resume }
          libraryWriteFailed = false
          if (active === current && !result.project.fromSavedScan) await persistScan(result)
        } catch { libraryWriteFailed = true }
      }
      // A GitHub scan checked its AI facts before the archive was deleted. A saved one has no archive left to check.
      if (!result.project.readOnly) {
        try { await attachAiFacts(result) } catch { delete result.project.aiFacts }
      }
      store?.useAiFacts(result.project.aiFacts ?? [])
      if (active !== current) return
      snapshot = result
      status = { phase: 'ready', project: result.project }
    }, (error: Error) => {
      if (active !== current) return
      partialSnapshot = undefined
      const fallback = typeof source === 'string'
        ? 'The scan could not finish. Check that the folder is readable and try again.'
        : 'The GitHub scan could not finish. Try opening the repository again.'
      status = { phase: 'error', message: error instanceof GitHubError || error instanceof ScanError ? error.message : fallback }
    }).finally(() => scans.delete(scan))
    scans.add(scan)
    return status
  }

  // Only a folder the last scan listed, never an arbitrary relative path.
  function nestedApp(path: unknown) {
    if (typeof path !== 'string' || !snapshot || snapshot.project.readOnly || !snapshot.project.folder?.apps.includes(path)) return
    return join(snapshot.root, path)
  }

  const pages = presence(options.onPagesGone)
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
        let projects: SavedProject[] = [], libraryUnavailable = libraryWriteFailed
        try { projects = await library.list() } catch { libraryUnavailable = true }
        const state: LocalState = { settings, scan: status, hasPath: !!options.path, folder: basename(options.cwd) || options.cwd, githubConfigured: github.configured, projects, libraryUnavailable }
        json(200, state)
      } else if ((method === 'GET' && path === '/api/review') || (method === 'POST' && path === '/api/review/accept')) {
        if (snapshot?.project.scanProgress) throw new HttpError(409, 'Wait for the scan to finish before reviewing.')
        json(200,await reviewRoute(req,method === 'POST',snapshot,preferencesFile))
      } else if (method === 'GET' && path === '/api/mcp') {
        const folder = snapshot && !snapshot.project.readOnly && resolve(snapshot.root) !== resolve(options.sample) ? snapshot.root : undefined
        const status: McpStatus = { connected: await connectedAgents(sessionsDir(options.userDir)), config: mcpEntry(folder), pinned: !!folder }
        json(200, status)
      } else if (method === 'GET' && path === '/api/alive') {
        pages.hold(res)
      } else if (method === 'GET' && path === '/api/appearance') {
        json(200, await appearance.read())
      } else if (method === 'POST' && path === '/api/appearance') {
        const value = parseAppearance(await readBody(req))
        if (!value) throw new HttpError(400, 'Invalid appearance values.')
        await appearance.write(value)
        json(200, value)
      } else if (method === 'POST' && path === '/api/preferences') {
        const settings = parseSettings(await readBody(req))
        if (!settings) throw new HttpError(400, 'Invalid preference values.')
        await preferences.write(settings)
        json(200, settings)
      } else if (method === 'POST' && path === '/api/library/open') {
        const input = await readBody(req) as { id?: unknown; refresh?: unknown; snapshotOnly?: unknown } | null
        const saved = typeof input?.id === 'string' && await library.get(input.id)
        if (!saved) throw new HttpError(404, 'This project is no longer in your library.')
        if (input?.refresh !== undefined && typeof input.refresh !== 'boolean') throw new HttpError(400, 'Choose whether to rescan the project.')
        const { source } = saved
        const reuse = input?.refresh !== true
        if (input?.snapshotOnly !== undefined && typeof input.snapshotOnly !== 'boolean') throw new HttpError(400, 'Invalid saved scan option.')
        const cached = input?.snapshotOnly && reuse ? await library.loadScan(saved.id).catch(() => undefined) : undefined
        if (input?.snapshotOnly && !cached) throw new HttpError(409, 'The saved scan is unavailable. Scan the project to create a new snapshot.')
        json(202, source.kind === 'github' ? start({ owner: source.owner, repo: source.repo, ref: source.ref }, source.signIn, reuse, cached)
          : start(source.kind === 'sample' ? (source.edition ? options.selfSample ?? options.sample : options.sample) : source.path, false, reuse, cached))
      } else if (method === 'POST' && path === '/api/library/resume') {
        const input = await readBody(req, resumeLimit) as { id?: unknown; resume?: unknown } | null
        const resume = resumeSchema.safeParse(input?.resume)
        if (typeof input?.id !== 'string' || !resume.success) throw new HttpError(400, 'The project view could not be saved.')
        if (!await library.saveResume(input.id, resume.data)) throw new HttpError(404, 'This project is no longer in your library.')
        const current = snapshot?.project.library
        if (current?.id === input.id) current.resume = resume.data
        json(200, { saved: true })
      } else if (method === 'POST' && path === '/api/library/remove') {
        const input = await readBody(req) as { id?: unknown } | null
        if (typeof input?.id !== 'string' || !/^[a-f0-9]{64}$/.test(input.id)) throw new HttpError(400, 'Choose a saved project.')
        await library.remove(input.id)
        if (snapshot?.project.library?.id === input.id) delete snapshot.project.library
        json(200, { removed: true })
      } else if (method === 'POST' && path === '/api/scan') {
        const input = await readBody(req) as { choice?: unknown; path?: unknown } | null
        if ((input?.choice === 'github' || input?.choice === 'repository') && typeof input.path === 'string') {
          json(202, start(parseRepository(input.path), input.choice === 'repository'))
          return
        }
        const folder = input?.choice === 'cwd' ? options.cwd
          : input?.choice === 'nested' ? nestedApp(input.path) : input?.choice === 'sample' ? options.selfSample ?? options.sample
          : input?.choice === 'path' && typeof input.path === 'string' && input.path.trim() &&
            input.path.length <= 4096 && !/^[\\/]{2}/.test(input.path.trim()) && !input.path.includes('\0') ? resolve(options.cwd, input.path.trim()) : undefined
        if (!folder) throw new HttpError(400, 'Choose a sample, the current folder, or a local folder path.')
        json(202, start(folder))
      } else if (method === 'POST' && path === '/api/scan/cancel') {
        await readBody(req)
        if (status.phase === 'scanning') {
          active?.abort()
          active = undefined
          partialSnapshot = undefined
          status = { phase: 'idle' }
        }
        json(200, status)
      } else if (method === 'POST' && path === '/api/github/login') {
        const input = await readBody(req) as { action?: unknown } | null
        const actions = { begin: () => github.begin(), poll: () => github.poll(), cancel: () => github.cancel(), logout: () => github.logout() }
        const action = input?.action
        if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw new HttpError(400, 'Choose a GitHub sign-in action.')
        json(200, await actions[action as keyof typeof actions]())
      } else if (method === 'POST' && path === '/api/github/repositories') {
        await readBody(req)
        json(200, await github.repositories(operations.signal))
      } else if (path === '/api/workspace' || path.startsWith('/api/workspace/')) {
        const current = snapshot
        const currentStore = store
        if (!current || current.project.readOnly) throw new HttpError(403, 'Open a local project to use workspace records.')
        if (!currentStore) throw new HttpError(503, 'Workspace storage is unavailable. Check the per-user storage directory.')
        const supplied = req.headers['x-pabalu-workspace']
        if (supplied !== undefined && supplied !== current.project.workspaceId) throw new HttpError(409, 'The open project changed. Reopen the workspace.')
        const update = (next?: Snapshot) => {
          operations.signal.throwIfAborted()
          if (snapshot?.project.workspaceId !== current.project.workspaceId) throw new HttpError(409, 'The open project changed. Reopen the workspace.')
          if (next) {
            next.project.workspaceId = current.project.workspaceId
            next.project.library = current.project.library
            next.project.scannedAt = new Date().toISOString()
            snapshot = next
            status = { phase: 'ready', project: next.project }
            return persistScan(next)
          }
        }
        const task = () => {
          update()
          return workspaceRoute(req, path, snapshot!, currentStore, update, operations.signal)
        }
        if (method === 'GET') json(200, await task())
        else {
          const work = workspaceQueue.then(task)
          workspaceQueue = work.then(() => {}, () => {})
          json(200, await work)
        }
      } else if (method === 'GET' && path === '/api/scan/partial') {
        if (!partialSnapshot || status.phase !== 'scanning') throw new HttpError(404, 'No scan is reporting its project.')
        json(200, partialSnapshot.project)
      } else if (method === 'GET' && path === '/api/export') {
        if (!snapshot) throw new HttpError(404, 'Open a project before exporting.')
        if (snapshot.project.scanProgress) throw new HttpError(409, 'Wait for the scan to finish before exporting.')
        const html = renderHtml(options.assets, { mode: 'export', project: exportView(snapshot), appearance: await appearance.read() })
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': 'attachment; filename="pabalu.html"' })
        res.end(html)
      } else if (method === 'GET' && path === '/api/source') {
        const query = new URLSearchParams(queryIndex === -1 ? '' : raw.slice(queryIndex + 1))
        const id = query.get('id') ?? ''
        const line = query.get('line') ?? ''
        const snippet = /^\d{1,9}$/.test(line) && snapshotSnippet(snapshot ?? partialSnapshot, id, Number(line))
        if (!snippet) throw new HttpError(404, 'This source snippet is unavailable.')
        json(200, snippet)
      } else {
        throw new HttpError(404, 'Route not found.')
      }
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      if (error instanceof HttpError || error instanceof GitHubError || error instanceof StoreError) json(error.status, { message: error.message })
      else if (error instanceof ScanError) json(422, { message: error.message })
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
  if (options.path) start(initialRepo ?? options.path)
  return {
    origin, token, url: origin + '/#token=' + token,
    async close() {
      pages.close()
      operations.abort()
      active?.abort()
      const closed = new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      await Promise.all([closed, github.close(), workspaceQueue, library.flush(), ...scans])
    },
  }
}
