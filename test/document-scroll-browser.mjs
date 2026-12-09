// Every document view scrolls: nothing is hidden below the bottom panel, and the last Review finding can be reached.
// Run: npm run build && node test/document-scroll-browser.mjs
import assert from 'node:assert/strict'
import { cp, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { openServer } from '../dist/server/index.js'
import { loadAssets } from '../dist/server/html.js'
import { defaults } from '../dist/shared/preferences.js'

const home = await mkdtemp(join(tmpdir(), 'pabalu-scroll-'))
const sample = join(home, 'Workshop Sample')
await cp(fileURLToPath(new URL('../sample', import.meta.url)), sample, { recursive: true,
  filter: path => !/[\\/](node_modules|\.next|\.git|\.pabalu)([\\/]|$)/.test(path) })
const preferencesFile = join(home, 'preferences.json')
await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true, guessOffered: true }))
const server = await openServer({ cwd: sample, sample, preferencesFile, userDir: join(home, 'user'), port: 0, assets: await loadAssets() })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const nav = page => page.getByRole('navigation', { name: 'Project navigation' })
// The document column clips (overflow: hidden), so its content must never be taller than it: the inner surface scrolls instead.
const clipped = page => page.evaluate(() => {
  const column = document.querySelector('.diagram-column')
  return column ? column.scrollHeight - column.clientHeight : 0
})
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 560 }]) {
    const page = await browser.newPage({ viewport })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(server.url)
    // The second page reopens the sample the first one chose.
    const sampleButton = page.getByRole('button', { name: /Explore Pabalu itself|Try the (bundled )?sample/i }).first()
    await Promise.race([sampleButton.waitFor({ timeout: 60000 }).then(() => sampleButton.click()), page.waitForSelector('.react-flow__node', { timeout: 60000 })])
    await page.waitForSelector('.react-flow__node', { timeout: 60000 })
    await page.getByRole('button', { name: 'Design', exact: true }).first().click()
    const size = viewport.width + 'x' + viewport.height

    await nav(page).getByRole('button', { name: /^Review/ }).click()
    const review = page.getByRole('region', { name: 'Structure check' })
    await review.waitFor()
    const last = review.locator('article').last()
    assert.ok(await review.locator('article').count() > 1, size + ': the sample has several findings')
    assert.ok(await clipped(page) <= 1, size + ': Review is not clipped by the document column')
    await review.hover()
    await page.mouse.wheel(0, 5000)
    await page.waitForTimeout(300)
    const lastBox = await last.boundingBox()
    const columnBox = await page.locator('.diagram-column').boundingBox()
    assert.ok(lastBox && lastBox.y + lastBox.height <= columnBox.y + columnBox.height + 1,
      size + ': the mouse wheel brings the last finding into view')
    console.log('ok  ', size, 'Review scrolls to its last finding')

    for (const view of ['System', 'Structure', 'Database', 'Infrastructure', 'Pipeline']) {
      await nav(page).getByRole('button', { name: view, exact: true }).click()
      await page.waitForTimeout(400)
      assert.ok(await clipped(page) <= 1, size + ': ' + view + ' is not clipped by the document column')
    }
    await nav(page).getByRole('button', { name: /Reserve seat/ }).click()
    await page.waitForTimeout(400)
    assert.ok(await clipped(page) <= 1, size + ': a feature page is not clipped by the document column')
    console.log('ok  ', size, 'other document views are not clipped')
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('ALL PASSED')
} finally {
  await browser.close()
  await server.close()
}
