import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { ProjectFacts } from '../shared/index.js'
import type { ProjectView, Snippet } from '../shared/local.js'

export interface Snapshot {
  project: ProjectView
  linesById: Map<string, string[]>
}

type WorkerMessage =
  | { phase: 'progress' | 'error'; message: string }
  | { phase: 'ready'; facts: ProjectFacts; sourceFiles: Map<string, string[]> }

export async function scanFolder(path: string, onProgress?: (message: string) => void, signal?: AbortSignal) {
  if (/^[\\/]{2}/.test(path)) throw new Error('Choose a local folder path.')
  const root = resolve(path)
  const info = await stat(root).catch(() => undefined)
  if (!info?.isDirectory()) throw new Error('That folder could not be found or opened. Check the path and try again.')
  signal?.throwIfAborted()
  return new Promise<Snapshot>((resolve, reject) => {
    const worker = new Worker(new URL('./scan-worker.js', import.meta.url), {
      workerData: root, resourceLimits: { maxOldGenerationSizeMb: 512, stackSizeMb: 8 },
    })
    const stop = () => finish(new Error('Scan cancelled.'))
    const timeout = setTimeout(() => finish(new Error('The scan took too long. Try opening a smaller folder.')), 90_000)
    function finish(error: Error | undefined, snapshot?: Snapshot) {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', stop)
      void worker.terminate()
      if (snapshot) resolve(snapshot)
      else reject(error)
    }
    signal?.addEventListener('abort', stop, { once: true })
    worker.on('message', (data: WorkerMessage) => {
      if (data.phase === 'progress') onProgress?.(data.message)
      if (data.phase === 'error') finish(new Error(data.message))
      if (data.phase === 'ready') {
        const linesById = new Map<string, string[]>()
        const sources = Array.from(data.sourceFiles, ([file, lines]) => {
          const id = randomUUID()
          linesById.set(id, lines)
          return { id, file, lines: lines.length }
        })
        finish(undefined, { project: { name: basename(root) || root, facts: data.facts, sources }, linesById })
      }
    })
    worker.once('error', () => finish(new Error('The scan worker stopped. Try opening a smaller folder.')))
    worker.once('exit', () => finish(new Error('The scan worker exited before returning results.')))
  })
}

export function snippetAt(lines: string[] | undefined, line: number): Snippet | undefined {
  if (!lines || !Number.isSafeInteger(line) || line < 1 || line > lines.length) return
  const start = Math.max(1, Math.min(line - 5, lines.length - 10))
  return { start, lines: lines.slice(start - 1, start + 10).map(text => text.length > 1200 ? text.slice(0, 1200) + '…' : text) }
}

export function exportView({ project, linesById }: Snapshot): ProjectView {
  const snippets: Record<string, Snippet> = {}
  const ids = new Map(project.sources.map(source => [source.file, source.id]))
  const { features, models, pages, diagnostics, declaredRelations, possibleRelations } = project.facts
  const locations = [
    ...features.flatMap(feature => [feature, ...feature.nodes, ...feature.nodes.flatMap(node => node.frames ?? []), ...feature.triggers, ...feature.unknowns]),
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
  return { ...project, snippets }
}
