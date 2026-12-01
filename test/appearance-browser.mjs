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
    await page.waitForFunction(scheme => document.documentElement.style.colorScheme === scheme, scheme)
  }
  await page.goto(server.url)
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'blueprint')
  for (const [scheme,canvas] of [['light','#f4f1e8'],['dark','#0d2150']]) {
    await media(scheme)
    assert.equal(await page.locator('html').evaluate(el=>el.style.getPropertyValue('--canvas')),canvas)
    assert.ok(await page.locator('.workspace-brand img').first().evaluate(img=>img.complete && img.naturalWidth > 0))
    await capture('blueprint-first-run-' + scheme)
  }
  await media('light')
  await button('Settings').click()
  const switching=page.waitForResponse(res=>res.url().endsWith('/api/appearance') && res.request().method()==='POST' && res.ok())
  await button('Match system').click()
  await switching
  await button('Close customization').click()
  await button('Explore Pabalu itself').click()
  const nav = page.getByRole('navigation', { name: 'Project navigation' })
  await nav.getByRole('button', { name: /Reserve seat/ }).click({ timeout: 20000 })
  const flow = page.getByRole('region', { name: 'Feature flowchart' })
  await flow.getByRole('button', { name: /Create a Booking row/ }).click()
  for (const scheme of ['light', 'dark']) {
    await media(scheme)
    for (const selector of ['.topbar', '.navigation', '.diagram-canvas', '.mode-switch [aria-pressed=true]']) await neutral(selector, 'backgroundColor')
    await neutral('.workspace-brand', 'color')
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
  await button('Projects').click()
  assert.match(await style('.library-chrome', 'backdropFilter'), /blur/)
  await capture('glass-projects')
  await button('Reopen project').click()
  await flow.waitFor()
  const rgb = color => page.evaluate(color => {
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).join()
  }, color)
  const resolved = (selector, key) => style(selector, key).then(rgb)
  const ink = () => page.locator('html').evaluate(el => el.style.getPropertyValue('--ink')).then(rgb)
  for (const scheme of ['light', 'dark']) {
    await media(scheme)
    assert.match(await style('.topbar', 'backdropFilter'), /blur/)
    assert.equal(await style('.diagram-canvas', 'backdropFilter'), 'none')
    assert.equal(await style('.node-card', 'backdropFilter'), 'none')
    assert.equal(await style('.react-flow', 'colorScheme'), scheme)
    // Liquid Glass: the bar text is the theme ink in both schemes, and the chevron by the logo follows it.
    assert.equal(await resolved('.topbar', 'color'), await ink())
    assert.equal(await resolved('.workspace-brand', 'color'), await resolved('.topbar', 'color'))
    assert.match(await style('.mode-switch [aria-pressed=true]', 'backgroundImage'), /gradient/)
    await capture('glass-' + scheme)
  }
  // A dark theme on a light system keeps a dark diagram: React Flow no longer paints its own #141414 or follows the system.
  assert.equal(await style('.react-flow', 'backgroundColor'), 'rgba(0, 0, 0, 0)')
  await media('light', 'reduce')
  assert.equal(await style('.topbar', 'backdropFilter'), 'none')
  assert.equal(await style('.modular-workspace', 'backgroundImage'), 'none')
  await media('light', 'no-preference', 'active')
  assert.equal(await style('.topbar', 'backdropFilter'), 'none')
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-contrast', value: 'more' }] })
  assert.equal(await style('.topbar', 'backdropFilter'), 'none')
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-contrast', value: 'no-preference' }] })
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await page.locator('.mode-switch button').first().hover()
  await page.mouse.down()
  assert.equal(await style('.mode-switch button:active', 'transform'), 'none')
  await page.mouse.up()
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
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
  // The export's CSP hashes its styles: a refused stylesheet shows up as a console error, not a page error.
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto(pathToFileURL(exported).href)
  await page.waitForFunction(() => document.documentElement.dataset.material === 'glass')
  await page.getByText('Read-only export.', { exact: false }).first().waitFor()
  assert.match(await style('.topbar', 'backdropFilter'), /blur/)
  assert.deepEqual(errors, [])
  console.log('Monochrome light/dark, diagrams, Liquid Glass light/dark, theme-scheme chrome, saved selection, reduced transparency, forced colors, more contrast, reduced motion, phone sheet and offline export verified.')
} finally {
  await browser?.close()
  await server.close()
  await rm(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
