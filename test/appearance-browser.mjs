import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { openServer } from '../dist/server/index.js'
import { defaults } from '../dist/shared/preferences.js'
import { loadAssets } from '../dist/server/html.js'

const home = await mkdtemp(join(tmpdir(), 'pabalu-themes-'))
const sample = join(home, 'Workshop Sample'), preferencesFile = join(home, 'preferences.json')
const pictures = process.argv[2]
await cp(fileURLToPath(new URL('../sample', import.meta.url)), sample, { recursive: true,
  filter: path => !/[\\/](node_modules|\.next|\.git|\.pabalu)([\\/]|$)/.test(path) })
await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true, guessOffered: true }))
const assets = process.argv[3] ? await (await import(pathToFileURL(resolve(process.argv[3], 'dist/server/html.js')).href)).loadAssets() : await loadAssets()
const server = await openServer({ cwd: sample, sample, preferencesFile, userDir: join(home, 'state'), port: 0, assets })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 822 }, colorScheme: 'light' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(4000)
  const button = name => page.getByRole('button', { name, exact: true })
  const style = (selector, key) => page.locator(selector).first().evaluate((el, key) => getComputedStyle(el)[key], key)
  async function capture(name) {
    if (!pictures) return
    await mkdir(pictures, { recursive: true })
    await page.screenshot({ path: join(pictures, name + '.png') })
  }
  // Canvas resolves rgb(), light-dark() and color-mix() into the same RGBA space.
  async function neutral(selector, property) {
    const color = await style(selector, property)
    const [r, g, b, a] = await page.evaluate(color => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data]
    }, color)
    assert.ok(a && r === g && g === b, selector + ' ' + property + ' should be neutral, got ' + color)
  }
  const session = await context.newCDPSession(page)
  async function media(scheme, transparency = 'no-preference', forced = 'none') {
    await session.send('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-transparency', value: transparency },
      { name: 'forced-colors', value: forced },
    ] })
    await page.waitForFunction(({ scheme, transparency, forced }) =>
      matchMedia('(forced-colors: ' + forced + ')').matches && matchMedia('(prefers-reduced-transparency: ' + transparency + ')').matches &&
      (forced === 'active' || getComputedStyle(document.documentElement).colorScheme === scheme), { scheme, transparency, forced })
  }
  await page.goto(server.url)
  await button('Try the sample').click()
  const nav = page.getByRole('navigation', { name: 'Project navigation' })
  await nav.getByRole('button', { name: /Reserve seat/ }).click({ timeout: 20000 })
  const flow = page.getByRole('region', { name: 'Feature flowchart' })
  await flow.getByRole('button', { name: /Create a Booking row/ }).click()
  for (const scheme of ['light', 'dark']) {
    await media(scheme)
    for (const selector of ['.topbar', '.navigation', '.diagram-canvas', '.mode-switch [aria-pressed=true]']) await neutral(selector, 'backgroundColor')
    await neutral('.workspace-brand svg', 'color')
    await neutral('.workspace-status button', 'color')
    await capture('monochrome-' + scheme)
  }
  await button('Sequence').click()
  await neutral('.sequence marker[id$=shows] path', 'fill')
  await neutral('.sequence marker[id$=saves] path', 'fill')
  await button('Steps').click()
  await button('Projects').click()
  await media('light')
  await neutral('.library-chrome', 'backgroundColor')
  await neutral('.project-picker .primary', 'backgroundColor')
  await capture('monochrome-projects')
  await button('Settings').click()
  await button('Glass').waitFor()
  assert.equal(await button('Connections').count(), 0)
  assert.equal(await button('Pabalu menu').count(), 0)
  const saved = page.waitForResponse(res => res.url().endsWith('/api/appearance') && res.request().method() === 'POST' && res.ok())
  await button('Glass').click()
  await saved
  await button('Close customization').click()
  await page.reload()
  await page.waitForFunction(() => document.documentElement.dataset.material === 'glass')
  // Reload restores the open project. Return to the library to inspect its chrome.
  await button('Projects').click()
  assert.match(await style('.library-chrome', 'backdropFilter'), /blur/)
  await capture('glass-projects')
  await button('Reopen project').click()
  await flow.waitFor()
  for (const scheme of ['light', 'dark']) {
    await media(scheme)
    assert.match(await style('.topbar', 'backdropFilter'), /blur/)
    assert.equal(await style('.diagram-canvas', 'backdropFilter'), 'none')
    assert.equal(await style('.node-card', 'backdropFilter'), 'none')
    await capture('glass-' + scheme)
  }
  await media('light', 'reduce')
  assert.equal(await style('.topbar', 'backdropFilter'), 'none')
  assert.equal(await style('.modular-workspace', 'backgroundImage'), 'none')
  await media('light', 'no-preference', 'active')
  assert.equal(await style('.topbar', 'backdropFilter'), 'none')
  await media('light')
  await page.setViewportSize({ width: 388, height: 687 })
  await button('List').click()
  await page.getByRole('region', { name: 'Steps in execution order' }).getByRole('button', { name: /Create a Booking row/ }).click()
  assert.match(await style('.inspect-open .inspector', 'backdropFilter'), /blur/)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 388)
  await capture('glass-phone')
  await button('Close inspector').click()
  await page.setViewportSize({ width: 1440, height: 822 })
  await button('Settings').click()
  assert.equal(await button('Connect MCP server').count(), 0)
  const download = page.waitForEvent('download')
  await button('Download HTML').click()
  const exported = join(home, 'export.html')
  await (await download).saveAs(exported)
  await page.goto(pathToFileURL(exported).href)
  await page.waitForFunction(() => document.documentElement.dataset.material === 'glass')
  await page.getByText('Read-only export.', { exact: false }).first().waitFor()
  assert.equal(await button('Pabalu menu').count(), 0)

  await page.goto(server.url)
  await button('Projects').click()
  await button('Settings').click()
  await button('Blueprint').waitFor()
  const blueprintSaved = page.waitForResponse(res => res.url().endsWith('/api/appearance') && res.request().method() === 'POST' && res.ok())
  await button('Blueprint').focus()
  await page.keyboard.press('Enter')
  await blueprintSaved
  await button('Close customization').click()
  await session.send('DOM.enable')
  await session.send('CSS.enable')
  const { root } = await session.send('DOM.getDocument')
  const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.projects-heading p' })
  const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId })
  assert.ok(fonts.length && fonts.every(font => !/Archivo.*Black/i.test(font.postScriptName)), 'Body copy resolved to a display-only font: ' + fonts.map(font => font.postScriptName).join(', '))
  await capture('blueprint-projects')
  await page.reload()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'blueprint')
  await nav.getByRole('button', { name: /Reserve seat/ }).click()
  await button('Steps').click()
  await flow.getByRole('button', { name: /Create a Booking row/ }).click()
  const drawingGrid = '.diagram-canvas .react-flow__background pattern path'
  const schemes = [
    ['light', 'rgb(244, 241, 232)', 'rgb(11, 111, 143)', 'rgb(168, 71, 15)', 'rgb(194, 54, 26)', 'rgb(138, 90, 0)'],
    ['dark', 'rgb(13, 33, 80)', 'rgb(127, 211, 240)', 'rgb(255, 178, 122)', 'rgb(255, 154, 122)', 'rgb(255, 210, 122)'],
  ]
  for (const [scheme, paper, read, write, note, unknown] of schemes) {
    await media(scheme)
    assert.equal(await style('.diagram-canvas', 'backgroundColor'), paper)
    assert.equal(await style('.diagram-canvas .react-flow', 'backgroundColor'), paper)
    assert.equal(await style('.diagram-canvas .react-flow__background', 'backgroundColor'), paper)
    assert.equal(await style('.topbar', 'backdropFilter'), 'none')
    assert.equal(await style('.node-card[data-tone=read] .node-shape .shape-outline', 'stroke'), read)
    assert.equal(await style('.node-card[data-tone=write] .node-shape .shape-outline', 'stroke'), write)
    assert.equal(await style('.workspace-status button', 'color'), unknown)
    assert.notEqual(await style(drawingGrid, 'stroke'), 'none')
    await capture('blueprint-' + scheme)
    await button('Sequence').click()
    assert.equal(await style('.sequence marker[id$=shows] path', 'fill'), read)
    assert.equal(await style('.sequence marker[id$=saves] path', 'fill'), write)
    assert.equal(await style('.sequence g[role=button] rect[stroke]', 'stroke'), note)
    await button('Steps').click()
  }
  await button('Settings').click()
  await button('Customize').click()
  await button('Text and shape').click()
  await page.getByRole('checkbox', { name: /behind diagrams/ }).uncheck()
  await button('Close customization').click()
  await nav.getByRole('button', { name: /Reserve seat/ }).click()
  assert.equal(await style(drawingGrid, 'stroke'), 'rgba(0, 0, 0, 0)')
  await button('Settings').click()
  const drawingExport = page.waitForEvent('download')
  await button('Download HTML').click()
  const drawingFile = join(home, 'blueprint.html')
  await (await drawingExport).saveAs(drawingFile)
  await page.goto(pathToFileURL(drawingFile).href)
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'blueprint')
  await page.getByText('Read-only export.', { exact: false }).first().waitFor()
  assert.deepEqual(errors, [])
  console.log('Monochrome light/dark, diagrams, Glass light/dark, saved selection, reduced transparency, forced colors, phone sheet and offline export verified.')
  console.log('Blueprint light/dark, approved semantic inks, drafting grid, keyboard selection, saved appearance and offline export verified.')
} finally {
  await browser?.close()
  await server.close()
  await rm(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
