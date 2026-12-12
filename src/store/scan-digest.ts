import { dirname, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { canonical, readJson, writeJson } from './files.js'
import { projectLibrary } from './library.js'
import { preferencesPath } from './preferences.js'
import { headline, type ScanChanges, type ScanDiff } from '../shared/scan-diff.js'
import type { ProjectFacts } from '../shared/index.js'

const digestLimit = 4_000_000

export async function digestFile(preferencesFile: string, id: string) {
  return join(await canonical(dirname(resolve(preferencesFile))), 'scan-cache', id + '.digest.json')
}

type Stored = { record: unknown; changes: ScanChanges }

/** What changed between the stored record and these facts. Reads and writes nothing. */
export function compareStored(stored: unknown, facts: ProjectFacts, scannedAt: string, scannedBefore: boolean) {
  return new Promise<Stored>((done, fail) => {
    const worker = new Worker(new URL('./diff-worker.js', import.meta.url), { workerData: { stored, facts, scannedAt, scannedBefore } })
    worker.once('message', done)
    worker.once('error', fail)
    worker.once('exit', () => fail(new Error('The comparison stopped.')))
  })
}

export async function readDigest(preferencesFile: string, id: string): Promise<unknown> {
  return (await readJson(await digestFile(preferencesFile, id), digestLimit))?.value
}

/** Keeps the digest of a finished scan and says what changed since the one kept before it. */
export async function recordScan(preferencesFile: string, id: string, facts: ProjectFacts, scannedAt: string, scannedBefore: boolean): Promise<ScanChanges> {
  const { record, changes } = await compareStored(await readDigest(preferencesFile, id), facts, scannedAt, scannedBefore)
  await writeJson(await digestFile(preferencesFile, id), record, digestLimit)
  return changes
}

/** What the saved scan changed, for a project reopened without a rescan. */
export async function loadChanges(preferencesFile: string, id: string, scannedAt: string): Promise<ScanChanges | undefined> {
  const record = await readDigest(preferencesFile, id) as { scannedAt?: unknown; diff?: ScanDiff } | undefined
  if (record?.scannedAt !== scannedAt) return
  return record.diff && Array.isArray(record.diff.features) && record.diff.counts ? { diff: record.diff } : { none: 'first' }
}

const featureLimit = 200

/** What a fresh read of the folder changed since the scan the Pabalu app last saved for it. Saves nothing. */
export async function readChanges(root: string, facts: ProjectFacts, preferencesFile = preferencesPath()): Promise<Record<string, unknown>> {
  const project = await projectLibrary(preferencesFile).find({ kind: 'folder', path: root })
  const stored = project && await readDigest(preferencesFile, project.id)
  const changes = stored ? (await compareStored(stored, facts, new Date().toISOString(), true)).changes : undefined
  if (!changes || 'none' in changes) return { compared: false, reason: stored
    ? 'The saved scan is from an older Pabalu format and cannot be compared.' : 'Pabalu has no earlier saved scan of this folder. Scan it in the app first.' }
  const { diff } = changes
  return { compared: true, summary: headline(diff, 'senior'), ...diff, features: diff.features.slice(0, featureLimit), omittedFeatures: Math.max(0, diff.features.length - featureLimit) }
}
