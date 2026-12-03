// Times one scan and fingerprints its result, to compare two builds on the same source.
//   node scripts/measure-scan.mjs <dist> <projectDir> <workers|auto>
//     Runs scanProject from <dist>/engine/index.js. Prints seconds, counts and SHA-256 of the full facts.
//   node scripts/measure-scan.mjs <dist> <projectDir> --app [--limit <ms>]
//     Runs scanFolder from <dist>/server/scan.js, the app's path (scan worker, 512 MB, time limit).
// Builds from before partial results take the limit as scanFolder's fifth argument; later ones take options.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [dist, dir, mode, ...rest] = process.argv.slice(2)
if (!dist || !dir || !mode) {
  console.error('Usage: node scripts/measure-scan.mjs <dist> <projectDir> <workers|auto|--app> [--limit <ms>]')
  process.exit(2)
}
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const counts = features => Object.fromEntries(['reads', 'writes', 'unknowns'].map(key => [key, features.reduce((sum, feature) => sum + (feature[key]?.length ?? 0), 0)]))
const started = performance.now()
const seconds = () => +((performance.now() - started) / 1000).toFixed(1)

if (mode === '--app') {
  const at = rest.indexOf('--limit')
  const limit = at >= 0 ? Number(rest[at + 1]) : 90_000
  const { scanFolder } = await import(pathToFileURL(join(resolve(dist), 'server/scan.js')).href)
  const partial = existsSync(join(resolve(dist), 'server/partial.js'))
  try {
    const snapshot = await scanFolder(resolve(dir), undefined, undefined, false, partial ? { timeoutMs: limit, partial: { onUpdate: () => {} } } : limit)
    const { facts, scanProgress } = snapshot.project
    console.log(JSON.stringify({ ok: true, seconds: seconds(), limit, features: facts.features.length,
      ...(scanProgress && { stopped: scanProgress.stopped, traced: scanProgress.traced, total: scanProgress.total }) }))
  } catch (error) {
    console.log(JSON.stringify({ ok: false, seconds: seconds(), limit, error: error.message }))
  }
} else {
  const { scanProject } = await import(pathToFileURL(join(resolve(dist), 'engine/index.js')).href)
  let workers = 1
  const facts = await scanProject(resolve(dir), undefined, false, { ...(mode !== 'auto' && { workers: Number(mode) }), onWorkers: count => { workers = count } })
  console.log(JSON.stringify({ seconds: seconds(), workers, features: facts.features.length, ...counts(facts.features), featuresSha: sha(facts.features), factsSha: sha(facts) }))
}
