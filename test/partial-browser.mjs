// Live workspace while scanning, and the stopped-scan bar. Run after npm run build: node test/partial-browser.mjs
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'
import { defaults } from '../dist/shared/preferences.js'

// The 60-action project of test/large-project.ts, smaller per helper so it scans quickly.
function chain(prefix) {
  const wrappers = Array.from({ length: 5 }, (_, index) => `${index === 0 ? 'export ' : ''}function ${prefix}${index}() { return ${prefix}${index + 1}() }`)
  return [...wrappers, `function ${prefix}5() {`, 'db.book.findMany()\n'.repeat(300), '}'].join('\n')
}
const files = {
  'prisma/schema.prisma': 'model Book {\n id Int @id\n}',
  'app/actions.ts': ["'use server'", "import {loadInventory0,loadShelf0,loadSection0} from '../helpers'",
    ...Array.from({ length: 60 }, (_, index) => `export async function openShelf${index}() { ${index === 0 ? 'loadInventory' : index <= 26 ? 'loadShelf' : 'loadSection'}0() }`)].join('\n'),
  'helpers.ts': ["import {PrismaClient} from '@prisma/client'", 'const db = new PrismaClient()', chain('loadInventory'), chain('loadShelf'), chain('loadSection')].join('\n'),
}

const home = await mkdtemp(join(tmpdir(), 'pabalu-partial-'))
const root = join(home, 'shelves'), preferencesFile = join(home, 'preferences.json')
let browser, server, release
try {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), text)
  }
  await mkdir(join(home, 'sample'), { recursive: true })
  await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true, guessOffered: true }))
  let stopping = true
  const hold = new Promise(resolve => { release = resolve })
  server = await openServer({ cwd: root, path: root, sample: join(home, 'sample'), preferencesFile, userDir: join(home, 'user'), assets: await loadAssets(),
    scan: { stopWhen: progress => stopping && progress.traced >= 40, beforeReady: () => stopping ? hold : Promise.resolve() } })
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(server.url)

  // 1. The workspace opens while the scan runs.
  const bar = page.locator(".scan-bar [role=\"status\"]")
  await bar.filter({ hasText: /Still scanning · [1-9]\d* of 60 features traced/ }).waitFor({ timeout: 20_000 })

  // 2. Untraced entries are listed but can't be opened.
  await page.getByText('Not traced yet').first().waitFor()
  assert.equal(await page.locator('button', { hasText: 'Not traced yet' }).count(), 0)

  // 3. Open a traced feature.
  const navigation = page.getByRole('navigation', { name: 'Project navigation' })
  const chosen = navigation.locator('.feature-list button').first()
  const name = (await chosen.locator('.feature-name').textContent()).trim()
  await chosen.click()
  await navigation.locator('.feature-list button[aria-current="page"]', { hasText: name }).waitFor()
  release()

  // 4. The scan stops at the limit and keeps what finished, with the same feature open.
  await bar.filter({ hasText: /Scan stopped at the 90-second limit · \d+ of 60 features traced/ }).waitFor({ timeout: 20_000 })
  await navigation.locator('.feature-list button[aria-current="page"]', { hasText: name }).waitFor()
  await page.getByText('Not traced (scan stopped)').first().waitFor()
  await navigation.getByRole('button', { name: 'Settings' }).or(page.getByRole('button', { name: 'Settings' })).first().click()
  assert.equal(await page.getByRole('button', { name: 'Download HTML' }).count(), 0)

  // 5. Scan again finishes the whole project.
  stopping = false
  await page.getByRole('button', { name: 'Scan again' }).click()
  await page.waitForFunction(() => !document.querySelector('.scan-bar') && document.querySelectorAll('.feature-list button').length > 0, undefined, { timeout: 30_000 })
  assert.equal(await page.getByText(/Not traced/).count(), 0)
  console.log('partial-browser: ok')
} finally {
  release?.()
  await browser?.close()
  await server?.close()
  await rm(home, { recursive: true, force: true })
}
