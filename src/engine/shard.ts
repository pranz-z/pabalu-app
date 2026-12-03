// One part of a scan, in a worker thread. See inWorkers in index.ts.
import { parentPort, workerData } from 'node:worker_threads'
import type { ProjectFacts } from '../shared/index.js'
import { analyzeShard, type AnalysisHooks, type ShardMessage } from './index.js'

const { files, diagnostics, shard, count, progress } = workerData as {
  files: [string, string][]; diagnostics: ProjectFacts['diagnostics']; shard: number; count: number; progress?: boolean
}
const post = (message: ShardMessage) => parentPort!.postMessage(message)
const hooks: AnalysisHooks = progress ? { skeleton: skeleton => post({ skeleton }), feature: feature => post({ feature }) } : {}
try {
  post({ result: await analyzeShard(new Map(files), diagnostics, shard, count, hooks) })
} catch (error) {
  post({ error: error instanceof Error ? error.message : String(error) })
}
