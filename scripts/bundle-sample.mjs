// Ship the production sources used by this build, without local state or test projects.
import { cp, lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = join(root, 'dist', 'examples', 'Pabalu')
await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
for (const file of ['package.json', 'tsconfig.json', 'tsconfig.build.json', 'desktop/main.js',
  'desktop/preload.cjs', 'desktop/build.js', 'desktop/package.json', 'scripts/bundle-sample.mjs']) {
  await cp(join(root, file), join(target, file))
}
for (const [dir, allowed] of [['src', /\.ts$/], ['web', /\.(tsx?|css)$/], ['.github/workflows', /\.ya?ml$/]]) {
  await cp(join(root, dir), join(target, dir), {
    recursive: true,
    filter: async (path) => {
      const info = await lstat(path)
      return info.isDirectory() || (info.isFile() && allowed.test(path))
    },
  })
}


// These records were accepted through MCP. Only the curated sample directory ships.
await cp(join(root, 'sample-data/ai-facts'), join(target, '.pabalu/ai-facts'), { recursive: true })
const { scanFolder, exportView } = await import('../dist/server/scan.js')
const { attachAiFacts } = await import('../dist/ai/load.js')
const { gaps } = await import('../dist/ai/gaps.js')
const { hash } = await import('../dist/store/files.js')
const { savedScanSchema, scanCacheVersion } = await import('../dist/store/scan-cache.js')
// The offline build can wait longer than an interactive folder scan on hosted runners.
const snapshot = await attachAiFacts(await scanFolder(target, undefined, undefined, false, { timeoutMs: 10 * 60_000 }))
const views = snapshot.project.aiFacts ?? []
if (!views.length || snapshot.project.aiLoadFailures?.length || views.some(view => view.state !== 'checked')) {
  throw new Error('Bundled sample facts need source review: ' + JSON.stringify(views.filter(view => view.state !== 'checked').map(view => [view.fact.id, view.reason])))
}
let covered = 0
for (let page = 1; ; page++) {
  const result = gaps(snapshot.project.facts, views, page)
  if (result.unknowns.some(item => !item.filled)) throw new Error('Unexplained sample gaps: ' + JSON.stringify(result.unknowns.filter(item => !item.filled)))
  covered += result.unknowns.length
  if (page === result.pages) break
}
const { name, facts, sources, folder, snippets } = exportView(snapshot)
const seed = savedScanSchema.parse({ version: scanCacheVersion, id: hash(['sample', 'pabalu']), scannedAt: new Date().toISOString(),
  project: { name, facts, sources, folder, sampleVersion: 3 }, snippets })
await writeFile(join(target, '../pabalu-scan.json'), JSON.stringify(seed))
console.log('Pabalu sample: %d checked facts covering %d gap entries.', views.length, covered)
