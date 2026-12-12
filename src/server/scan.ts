import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { citationsOf } from '../ai/check.js'
import { attachAiFacts } from '../ai/load.js'
import type { GitHub } from '../github/index.js'
import type { Repository } from '../github/network.js'
import type { FeatureEvent, ScanSkeleton } from '../engine/index.js'
import type { ProjectFacts } from '../shared/index.js'
import type { FolderInfo, ProjectView, Snippet } from '../shared/local.js'
import { PartialScan } from './partial.js'

export interface Snapshot {
  project: ProjectView
  root: string
  linesById: Map<string, string[]>
  savedSnippets?: Record<string, Snippet>
}

export class ScanError extends Error {}

type WorkerMessage =
  | { phase: 'progress' | 'error'; message: string }
  | { phase: 'sources'; sourceFiles: Map<string, string[]> }
  | { phase: 'skeleton'; skeleton: ScanSkeleton; folder: FolderInfo }
  | { phase: 'feature'; event: FeatureEvent }
  | { phase: 'ready'; folder: FolderInfo; facts: ProjectFacts; sourceFiles: Map<string, string[]> }

export interface ScanFolderOptions {
  timeoutMs?: number
  /** Report the project as it is traced, and keep what finished when the time limit is reached. */
  partial?: {
    onUpdate: (snapshot: Snapshot) => void
    /** For tests: stop exactly as if the time limit had been reached. */
    stopWhen?: (progress: { traced: number; total: number }) => boolean
  }
}

export async function resolveRoot(path: string, fixedRoot = false) {
  if (/^[\\/]{2}/.test(path)) throw new ScanError('Choose a local folder path.')
  const root = await realpath(resolve(path)).catch(() => undefined)
  if (fixedRoot && root !== path) throw new ScanError('The project root changed. Reopen the project.')
  const info = root && await stat(root).catch(() => undefined)
  if (!root || !info || !info.isDirectory()) throw new ScanError('That folder could not be found or opened. Check the path and try again.')
  return root
}

export async function scanFolder(path: string, onProgress?: (message: string) => void, signal?: AbortSignal, fixedRoot = false, options: ScanFolderOptions = {}) {
  // Older callers passed the time limit as a number here; refuse it rather than scan with the default.
  if (typeof options !== 'object' || options === null) throw new TypeError('scanFolder options must be an object')
  const { timeoutMs = 90_000, partial } = options
  const root = await resolveRoot(path, fixedRoot)
  signal?.throwIfAborted()
  return new Promise<Snapshot>((resolve, reject) => {
    const worker = new Worker(new URL('./scan-worker.js', import.meta.url), {
      workerData: partial ? { root, partial: true } : root, resourceLimits: { maxOldGenerationSizeMb: 512, stackSizeMb: 8 },
    })
    const stop = () => finish(new ScanError('Scan cancelled.'))
    const assembled = partial && new PartialScan(root, basename(root) || root)
    // At the limit, a scan that already knows its project keeps what finished.
    const limit = () => assembled && assembled.ready ? finish(undefined, assembled.view('time-limit'))
      : finish(new ScanError('The scan took too long. Try opening a smaller folder.'))
    const timeout = setTimeout(limit, timeoutMs)
    let lastUpdate = 0
    let pending: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      clearTimeout(pending)
      pending = undefined
      if (finished || !assembled?.ready) return
      lastUpdate = Date.now()
      partial!.onUpdate(assembled.view())
    }
    const changed = (now = false) => {
      if (now || Date.now() - lastUpdate >= 500) update()
      else pending ??= setTimeout(update, 500 - (Date.now() - lastUpdate))
    }
    let finished = false
    function finish(error: Error | undefined, snapshot?: Snapshot) {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      clearTimeout(pending)
      signal?.removeEventListener('abort', stop)
      void worker.terminate().then(() => {
        if (snapshot) resolve(snapshot)
        else reject(error)
      }, () => reject(new ScanError('Could not stop the scan worker.')))
    }
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    worker.on('message', (data: WorkerMessage) => {
      if (data.phase === 'progress') onProgress?.(data.message)
      if (assembled && data.phase === 'sources') assembled.sources(data.sourceFiles)
      if (assembled && data.phase === 'skeleton') {
        assembled.skeleton(data.skeleton, data.folder)
        changed(true)
      }
      if (assembled && data.phase === 'feature') {
        assembled.feature(data.event)
        if (partial.stopWhen?.(assembled.progress)) return limit()
        changed()
      }
      if (data.phase === 'error') finish(new ScanError(data.message))
      if (data.phase === 'ready') {
        const linesById = new Map<string, string[]>()
        const sources = Array.from(data.sourceFiles, ([file, lines]) => {
          const id = randomUUID()
          linesById.set(id, lines)
          return { id, file, lines: lines.length }
        })
        finish(undefined, { project: { name: basename(root) || root, folder: data.folder, facts: data.facts, sources }, root, linesById })
      }
    })
    worker.once('error', () => finish(new ScanError('The scan worker stopped. Try opening a smaller folder.')))
    worker.once('exit', () => finish(new ScanError('The scan worker exited before returning results.')))
  })
}

export function scanRepository(github: GitHub, repo: Repository, signIn: boolean, progress?: (message: string) => void, signal?: AbortSignal) {
  progress?.('Downloading the GitHub repository...')
  return github.open(repo, signIn, signal, async root => {
    progress?.('Finding project files...')
    // The archive is deleted after this callback, so its AI facts are checked now.
    const snapshot = await attachAiFacts(await scanFolder(root, progress, signal))
    return { ...snapshot, project: { ...snapshot.project, name: repo.owner + '/' + repo.repo, readOnly: true } }
  })
}

export function snippetAt(lines: string[] | undefined, line: number): Snippet | undefined {
  if (!lines || !Number.isSafeInteger(line) || line < 1 || line > lines.length) return
  const start = Math.max(1, Math.min(line - 5, lines.length - 10))
  return { start, lines: lines.slice(start - 1, start + 10).map(text => text.length > 1200 ? text.slice(0, 1200) + '…' : text) }
}

export function snapshotSnippet(snapshot: Snapshot | undefined, id: string, line: number) {
  return snippetAt(snapshot?.linesById.get(id), line) ?? snapshot?.savedSnippets?.[id + ':' + line]
}

export function exportView({ project, linesById, savedSnippets }: Snapshot): ProjectView {
  const snippets: Record<string, Snippet> = { ...savedSnippets }
  const ids = new Map(project.sources.map(source => [source.file, source.id]))
  const { features, models, pages, diagnostics, declaredRelations, possibleRelations } = project.facts
  const cited = (project.aiFacts ?? []).filter(view => view.state === 'checked' || view.state === 'outdated').flatMap(view => citationsOf(view.fact))
  const locations = [
    ...cited,
    ...features.flatMap(feature => [feature, ...feature.nodes, ...(feature.frameTable ?? []), ...feature.triggers, ...feature.unknowns, ...(feature.outside ?? [])]),
    ...models.flatMap(model => [model, ...model.fields]),
    ...pages, ...diagnostics, ...declaredRelations, ...possibleRelations,
  ]
  let bytes = 0
  for (const { file, line } of locations) {
    const id = ids.get(file)
    if (!id) continue
    const key = id + ':' + line
    if (Object.hasOwn(snippets, key)) continue
    const snippet = snippetAt(linesById.get(id), line)
    if (!snippet) continue
    bytes += Buffer.byteLength(JSON.stringify(snippet))
    if (bytes > 12_000_000) break
    snippets[key] = snippet
  }
  const { workspaceId: _workspaceId, library: _library, fromSavedScan: _fromSavedScan, changes: _changes, ...portable } = project
  // The names of every unparsed file stay on this machine: a shared export lists only what it shows.
  const { unparsedFiles: _unparsed, ...facts } = portable.facts
  return { ...portable, facts, readOnly: true, snippets }
}
