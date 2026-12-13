// The first-run walkthrough on the bundled sample: every step, finish, replay and skip, then the user's own project.
// Run after npm run build: node test/first-run-browser.mjs [screenshot folder]
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'

const shots = process.argv[2] && resolve(process.argv[2])
const home = await mkdtemp(join(tmpdir(), 'pabalu-first-run-'))
const preferencesFile = join(home, 'preferences.json'), own = join(home, 'my-app')
let browser, server
try {
  await cp(resolve('sample'), own, { recursive: true })
  if (shots) await mkdir(shots, { recursive: true })
  server = await openServer({ cwd: home, sample: resolve('sample'), preferencesFile, userDir: join(home, 'user'), assets: await loadAssets() })
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  const shot = async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }) }
  const tour = page.getByRole('region', { name: 'Walk me through' })
  const stored = async () => JSON.parse(await readFile(preferencesFile, 'utf8')).tour
  const storedAs = async value => {
    for (let tries = 0; tries < 50; tries++) {
      if (await stored().catch(() => undefined) === value) return
      await page.waitForTimeout(100)
    }
    assert.equal(await stored(), value)
  }
  const at = async (number, title) => {
    await tour.getByRole('heading', { name: title, exact: true }).waitFor()
    await tour.getByText('Step ' + number + ' of 6').waitFor()
    await page.waitForTimeout(500)
  }

  // 1. Nothing to walk through before there is a project.
  await page.getByText('After your first scan, Pabalu walks you through one feature of your app.').waitFor()
  await shot('0-library')

  // 2. The first scan opens the walkthrough on a feature that changes data.
  await page.getByRole('button', { name: 'Explore Pabalu itself' }).click()
  await at(1, 'One feature from your app')
  await tour.getByText('it changes your data and Pabalu could follow it').waitFor()
  assert.equal(await page.getByText('Choose how to start.').count(), 0)
  await storedAs('pending')
  await shot('1-feature')

  const titles = ['Where it starts', 'What happens, in order', 'What it reads, changes and calls', "What Pabalu couldn't see", 'Explore the rest']
  for (const [index, title] of titles.entries()) {
    await tour.getByRole('button', { name: 'Next' }).click()
    await at(index + 2, title)
    if (index === 0) await tour.getByText(/Someone uses the page \//).waitFor()
    if (index === 1) {
      await tour.getByRole('button', { name: 'Play the path' }).click()
      await tour.getByRole('button', { name: 'Pause' }).click()
    }
    if (index === 2) await tour.getByText(/^It /).first().waitFor()
    await shot(index + 2 + '-' + ['start', 'order', 'data', 'unseen', 'explore'][index])
  }

  // 3. Back works, and finishing on the sample leaves it waiting for the user's own project.
  await tour.getByRole('button', { name: 'Back' }).click()
  await at(5, "What Pabalu couldn't see")
  await tour.getByRole('button', { name: 'Next' }).click()
  await tour.getByRole('button', { name: 'Start exploring' }).click()
  await tour.waitFor({ state: 'detached' })
  await storedAs('sample')

  // 4. Replay from the bar, then Skip: it never opens by itself again.
  await page.getByRole('button', { name: 'Walk me through' }).click()
  await at(1, 'One feature from your app')
  await tour.getByRole('button', { name: 'Skip' }).click()
  await tour.waitFor({ state: 'detached' })
  await storedAs('done')

  // 5. The user's own project does not open it after Skip; the button still does.
  await page.getByRole('button', { name: 'Projects' }).click()
  await page.getByRole('button', { name: 'Open a folder' }).click()
  await page.getByLabel('Local folder path').fill(own)
  await page.getByRole('button', { name: 'Open folder', exact: true }).click()
  await page.getByRole('button', { name: 'Walk me through' }).waitFor()
  await page.waitForTimeout(1000)
  assert.equal(await tour.count(), 0)
  await page.getByRole('button', { name: 'Walk me through' }).click()
  await at(1, 'One feature from your app')

  // 6. A narrow window shows the same panel.
  await page.setViewportSize({ width: 700, height: 900 })
  await page.waitForTimeout(600)
  await tour.getByRole('button', { name: 'Next' }).click()
  await at(2, 'Where it starts')
  await shot('7-narrow')
  assert.deepEqual(errors, [])
  console.log('First-run walkthrough passed.')
} finally {
  await browser?.close()
  await server?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
