// The Unknowns panel groups unknown effects by cause: each group shows its places, opens, and leads to the feature.
// Run: npm run build && node test/unknown-causes-browser.mjs   (set SHOTS=<dir> to also save screenshots)
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { openServer } from '../dist/server/index.js'
import { loadAssets } from '../dist/server/html.js'
import { defaults, preset } from '../dist/shared/preferences.js'
import { groupUnknowns } from '../dist/shared/causes.js'

const home = await mkdtemp(join(tmpdir(), 'pabalu-causes-'))
const path = relative => fileURLToPath(new URL(relative, import.meta.url))
const seed = JSON.parse(await readFile(path('../dist/examples/pabalu-scan.json'), 'utf8'))
const groups = groupUnknowns(seed.project.facts.features)
const total = groups.reduce((sum, group) => sum + group.unknowns, 0)
const shots = process.env.SHOTS
if (shots) await mkdir(shots, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []

async function check(level) {
  const preferencesFile = join(home, level + '.json')
  await writeFile(preferencesFile, JSON.stringify({ ...defaults, preferences: preset(level), onboarded: true, guessOffered: true }))
  const server = await openServer({ cwd: path('../sample'), sample: path('../sample'), selfSample: path('../dist/examples/Pabalu'),
    preferencesFile, userDir: join(home, 'user-' + level), port: 0, assets: await loadAssets() })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(server.url)
    await page.getByRole('button', { name: /Explore Pabalu/ }).first().click()
    await page.getByRole('button', { name: /project unknowns?$/ }).click({ timeout: 60000 })
    const panel = page.getByRole('region', { name: 'Scan findings' })
    await panel.waitFor()
    const cards = panel.locator('details.cause')
    assert.equal(await cards.count(), groups.length, 'one group per cause')
    assert.ok(groups.length > 1 && groups.length < total, 'the sample has fewer causes than unknowns')
    await panel.getByText(groups.length + ' causes · ' + total + ' unknowns').waitFor()
    const first = cards.first(), group = groups[0]
    assert.equal(await first.locator('.cause-title').innerText(), group.title)
    assert.match(await first.locator('summary').innerText(), new RegExp('\\b' + group.places.length + ' places?\\b'))
    assert.equal(await first.locator('li').first().isVisible(), false, 'groups start closed')
    await first.locator('summary').click()
    assert.equal(await first.locator('li').count(), group.places.length, 'every place is listed')
    await first.getByText(group.why[level]).waitFor()
    if (shots) await page.screenshot({ path: join(shots, 'unknowns-' + level + '.png') })
    await first.getByRole('button', { name: /^Open step in / }).first().click()
    await page.getByRole('region', { name: 'Feature flowchart' }).waitFor({ timeout: 30000 })
    assert.deepEqual(errors, [])
    console.log('ok  ', level + ':', groups.length, 'causes,', total, 'unknowns')
    await page.close()
  } finally { await server.close() }
}

try {
  for (const level of ['beginner', 'senior']) await check(level)
  console.log('ALL PASSED')
} finally {
  await browser.close()
  await rm(home, { recursive: true, force: true })
}
