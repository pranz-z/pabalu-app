// One part of a scan, in a worker thread. See inWorkers in index.ts.
import { parentPort, workerData } from 'node:worker_threads'
import type { ProjectFacts } from '../shared/index.js'
import { analyzeShard } from './index.js'

const { files, diagnostics, shard, count } = workerData as {
  files: [string, string][]; diagnostics: ProjectFacts['diagnostics']; shard: number; count: number
}
try {
  parentPort!.postMessage({ result: await analyzeShard(new Map(files), diagnostics, shard, count) })
} catch (error) {
  parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) })
}
