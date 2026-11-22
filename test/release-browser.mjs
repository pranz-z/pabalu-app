import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'
import { defaults } from '../dist/shared/preferences.js'
import { largeProjectFiles } from './large-project.ts'

const scenario = process.argv[2]
assert.ok(['arrows', 'order', 'scan-error', 'large'].includes(scenario), 'Choose arrows, order, scan-error or large.')
assert.ok(process.env.CHROME_PATH, 'Set CHROME_PATH to a local Chromium executable.')

const landingFiles = {
  'prisma/schema.prisma': 'model Book {\n id Int @id\n}',
  'helpers.ts': `
    import { PrismaClient } from '@prisma/client'
    const db = new PrismaClient()
    export async function loadBooks() { return db.book.findMany() }
    export async function saveBook(id) { return db.book.create({ data: { id } }) }
  `,
  'app/actions.ts': `
    'use server'
    import { loadBooks, saveBook } from '../helpers'
    export async function addBook(id) {
      if (!id) throw new Error('Book ID required')
      await loadBooks()
      await saveBook(id)
      return 'Saved'
    }
    ${Array.from({ length: 24 }, (_, i) => `export async function openShelf${i}() { return ${i} }`).join('\n')}
  `,
}

async function checkLanding(page, url, holdMeasurements) {
  let releaseWorkspace
  const gate = new Promise(resolve => { releaseWorkspace = resolve })
  await page.route('**/api/workspace', async route => {
    await gate
    await route.continue()
  })
  if (holdMeasurements) await page.addInitScript(() => {
    // Deliver card resize notifications only after the workspace response.
    const NativeObserver = window.ResizeObserver
    const pending = []
    let held = true
    window.releaseCardMeasurements = () => {
      held = false
      for (const deliver of pending.splice(0)) deliver()
    }
    window.ResizeObserver = class extends NativeObserver {
      constructor(callback) {
        super((entries, observer) => {
          if (!held) { callback(entries, observer); return }
          const cards = entries.filter(entry => entry.target.matches('.react-flow__node'))
          const other = entries.filter(entry => !entry.target.matches('.react-flow__node'))
          if (cards.length) pending.push(() => callback(cards, observer))
          if (other.length) callback(other, observer)
        })
      }
    }
  })
  try {
    await page.goto(url)
    const canvas = page.getByRole('region', { name: 'Feature flowchart' })
    const arrows = canvas.locator('.react-flow__edge-path[marker-end]')
    await canvas.getByRole('button', { name: /Load books/ }).waitFor()
    assert.equal(await canvas.locator('.react-flow__node').count(), 7)
    await arrows.nth(5).waitFor({ state: 'visible', timeout: 5000 })
    assert.equal(await arrows.count(), 6)
    const workspace = page.waitForResponse('**/api/workspace')
    releaseWorkspace()
    assert.equal((await workspace).status(), 200)
    await page.getByText('No decisions for this symbol.').waitFor()
    assert.equal(await arrows.count(), 6)
    if (holdMeasurements) await page.evaluate(() => window.releaseCardMeasurements())
  } finally {
    releaseWorkspace()
  }
}

const root = await mkdtemp(join(tmpdir(), 'explainer-browser-'))
let server, browser
try {
  const project = join(root, 'project')
  const files = scenario === 'large' ? largeProjectFiles() : landingFiles
  for (const [relative, content] of Object.entries(files)) {
    const file = join(project, relative)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  const preferencesFile = join(root, 'preferences.json')
  await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true }))
  server = await openServer({ path: project, cwd: project, sample: project, port: 0, preferencesFile,
    userDir: join(root, 'user-state'), assets: await loadAssets() })
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH,
    args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] })
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route(url => url.protocol !== 'file:' && url.origin !== server.origin, route => route.abort())
  const errors = []
  async function newPage() {
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()) })
    return page
  }
  const page = await newPage()
  let summary
  if (scenario === 'arrows') {
    await checkLanding(page, server.url, true)
    await checkLanding(await newPage(), server.url, false)
    summary = 'Landing arrows: 6 edges across 7 nodes before and after workspace data, with and without delayed card measurements.'
  } else if (scenario === 'scan-error') {
    const message = 'The scan results exceed the local app size limit. Open a smaller folder.'
    await page.route('**/api/state', route => route.fulfill({ json: {
      settings: defaults, scan: { phase: 'error', message }, hasPath: true, folder: 'library', githubConfigured: false,
    } }))
    await page.goto(server.url)
    await page.getByRole('alert').filter({ hasText: message }).waitFor()
    await page.getByRole('button', { name: 'Continue as guest' }).click()
    await page.unroute('**/api/state')
    await page.getByRole('button', { name: 'Skip' }).click()
    await page.getByRole('heading', { name: 'Open a project' }).waitFor()
    await page.getByRole('alert').filter({ hasText: message }).waitFor()
    await page.getByRole('button', { name: 'Open folder' }).waitFor()
    await page.getByRole('button', { name: 'Use this folder' }).click()
    await page.getByRole('heading', { name: 'What happens' }).waitFor()
    await rename(project, join(root, 'moved'))
    const rescan = page.waitForResponse('**/api/workspace/rescan')
    await page.getByRole('button', { name: 'Rescan' }).click()
    assert.equal((await rescan).status(), 422)
    await page.getByRole('alert').filter({ hasText: 'The project root changed. Reopen the project.' }).waitFor()
    summary = 'First-run scan error, recovery controls and a failed rescan are visible.'
  } else if (scenario === 'large') {
    await page.goto(server.url)
    await page.getByRole('button', { name: 'Show all 60 features' }).waitFor()
    await page.getByRole('heading', { name: 'What happens' }).waitFor()
    const response = await fetch(server.origin + '/api/export', { headers: { Authorization: 'Bearer ' + server.token } })
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.ok(Buffer.byteLength(html) < 5_000_000)
    const output = join(root, 'explainer.html')
    await writeFile(output, html)
    await page.close()
    await context.setOffline(true)
    const exported = await newPage()
    await exported.goto(pathToFileURL(output).href)
    await exported.getByText('Read-only export.', { exact: false }).waitFor()
    await exported.getByRole('button', { name: 'Show all 60 features' }).waitFor()
    await exported.getByRole('heading', { name: 'What happens' }).waitFor()
    summary = 'The 12,400-node project opened in Chromium and its ' + Buffer.byteLength(html) + '-byte export opened offline.'
  } else {
    await page.goto(server.url)
    await page.getByText('No decisions for this symbol.').waitFor()
    const headings = await page.getByRole('complementary').getByRole('heading').allTextContents()
    assert.deepEqual(headings.filter(heading => ['What happens', 'Steps', 'Decisions'].includes(heading)),
      ['What happens', 'Steps', 'Decisions'])
    summary = 'Learn section order: What happens, Steps, Decisions.'
  }
  if (scenario === 'scan-error') {
    assert.equal(errors.length, 1)
    assert.match(errors[0], /^Failed to load resource:.*422/)
  } else assert.deepEqual(errors, [])
  console.log(summary)
} finally {
  await browser?.close()
  await server?.close()
  await rm(root, { recursive: true, force: true })
}
