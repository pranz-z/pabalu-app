// The zoom bar's Fit button brings every box back into view, in reading and in the editor.
// Run: npm run build && node test/fit-browser.mjs
import assert from 'node:assert/strict'
import { cp, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { openServer } from '../dist/server/index.js'
import { loadAssets } from '../dist/server/html.js'
import { defaults } from '../dist/shared/preferences.js'

const home = await mkdtemp(join(tmpdir(), 'pabalu-fit-'))
const sample = join(home, 'Workshop Sample')
await cp(fileURLToPath(new URL('../sample', import.meta.url)), sample, { recursive: true,
  filter: path => !/[\\/](node_modules|\.next|\.git|\.pabalu)([\\/]|$)/.test(path) })
const preferencesFile = join(home, 'preferences.json')
await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true, guessOffered: true }))
const server = await openServer({ cwd: sample, sample, preferencesFile, userDir: join(home, 'user'), port: 0, assets: await loadAssets() })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  // The sample is Pabalu itself on this branch, the Workshop Sample on older builds.
  await page.getByRole('button', { name: /Explore Pabalu itself|Try the (bundled )?sample/i }).first().click()
  await page.waitForSelector('.react-flow__node', { timeout: 60000 })
  const percent = async () => Number((await page.locator('.zoom-percentage').first().innerText()).replace('%', ''))
  const allInside = () => page.evaluate(() => {
    const canvas = document.querySelector('.diagram-canvas').getBoundingClientRect()
    return [...document.querySelectorAll('.react-flow__node')].every(node => {
      const box = node.getBoundingClientRect()
      return box.left >= canvas.left - 1 && box.right <= canvas.right + 1 && box.top >= canvas.top - 1 && box.bottom <= canvas.bottom + 1
    })
  })
  const fitButton = () => page.locator('.react-flow__controls-fitview').first()

  for (const mode of ['Learn', 'Design']) {
    await page.getByRole('button', { name: mode, exact: true }).first().click()
    await page.getByRole('button', { name: 'System', exact: true }).first().click()
    await page.waitForTimeout(800)
    const zoomIn = page.locator('.react-flow__controls-zoomin').first()
    for (let i = 0; i < 4 && await zoomIn.isEnabled(); i++) { await zoomIn.click(); await page.waitForTimeout(120) }
    await page.waitForTimeout(400)
    const before = await percent()
    assert.equal(await allInside(), false, mode + ': zooming in should push boxes out of view first')
    await fitButton().click()
    await page.waitForTimeout(600)
    assert.notEqual(await percent(), before, mode + ': Fit changes the zoom')
    assert.equal(await allInside(), true, mode + ': after Fit every box is inside the canvas')
    console.log('ok  ', mode, 'Fit from', before + '% to', (await percent()) + '%')
  }
  assert.deepEqual(errors, [])
  console.log('ALL PASSED')
} finally {
  await browser.close()
  await server.close()
}
