import { isMobile } from '../shared/index.js'
import { parentPort, workerData } from 'node:worker_threads'
import { scanProject } from '../engine/index.js'
import { inspectFolder } from './apps.js'

const port = parentPort
if (!port) throw new Error('Scan worker requires a parent.')
// A string is a plain scan. With partial set, the worker also reports the project as it is traced.
const { root, partial } = typeof workerData === 'string' ? { root: workerData as string, partial: false } : workerData as { root: string; partial: boolean }

try {
  const sourceFiles = new Map<string, string[]>()
  let bytes = 0
  let paths: string[] = []
  const facts = await scanProject(root, files => {
    paths = [...files.keys()]
    port.postMessage({ phase: 'progress', message: 'Tracing features and database effects...' })
    for (const [file, text] of files) {
      if (!/\.(?:[cm]?[jt]s|[jt]sx|prisma|sql|php)$/i.test(file)) continue
      const size = Buffer.byteLength(text)
      if (size > 512_000 || size + bytes > 12_000_000 || sourceFiles.size >= 3000) continue
      bytes += size
      sourceFiles.set(file, text.split(/\r\n?|\n/))
    }
    if (partial) port.postMessage({ phase: 'sources', sourceFiles })
  }, true, partial ? {
    onSkeleton: skeleton => port.postMessage({ phase: 'skeleton', skeleton, folder: inspectFolder(paths, skeleton.facts.schemaFiles, skeleton.facts.stack?.some(item => item.id === 'laravel') || isMobile(skeleton.facts)) }),
    onFeature: event => port.postMessage({ phase: 'feature', event }),
  } : {})
  if (Buffer.byteLength(JSON.stringify(facts)) > 16_000_000) throw new Error('The scan results exceed the local app size limit. Open a smaller folder.')
  port.postMessage({ phase: 'ready', folder: inspectFolder(paths, facts.schemaFiles, facts.stack?.some(item => item.id === 'laravel') || isMobile(facts) || facts.features.some(f => /@(handle|registerTool):\d+$/.test(f.id))), facts, sourceFiles })
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code
  port.postMessage({ phase: 'error', message: code === 'ENOENT' || code === 'ENOTDIR'
    ? 'That folder could not be found. Check the path and try again.'
    : error instanceof Error && error.message.startsWith('The scan results exceed') ? error.message
      : 'The scan could not finish. Check that the folder is readable and try again.' })
}
