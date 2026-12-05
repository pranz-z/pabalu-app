// Runs the approved workspace walkthrough against the built app and a private copy of the sample.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { openServer } from '../dist/server/index.js'
import { loadAssets } from '../dist/server/html.js'
import { defaults } from '../dist/shared/preferences.js'
import { defaultAppearance } from '../dist/shared/appearance.js'
import { appearanceStore } from '../dist/store/appearance.js'
import { projectLibrary } from '../dist/store/library.js'
import { verifyBoard } from './board-geometry.mjs'

const home = await mkdtemp(join(tmpdir(), 'pabalu-boards-'))
const sample = join(home, 'Workshop Sample')
await cp(fileURLToPath(new URL('../sample', import.meta.url)), sample, { recursive: true,
  filter: path => !/[\\/](node_modules|\.next|\.git|\.pabalu)([\\/]|$)/.test(path) })
const preferencesFile = join(home, 'preferences.json')
await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true, guessOffered: true }))
// The original boards use Graphite light. Run the same geometry checks against the new default too.
if (process.env.PABALU_BOARD_THEME === 'graphite') await appearanceStore(preferencesFile).write({ ...defaultAppearance, theme: 'light' })
const assets = process.argv[3]
  ? await (await import(pathToFileURL(resolve(process.argv[3], 'dist/server/html.js')).href)).loadAssets()
  : await loadAssets()
const server = await openServer({ cwd: sample, sample, preferencesFile, userDir: join(home, 'user'), port: 0, assets })
let browser
const failures = []
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 822 }, colorScheme: 'light' })
  const page = await context.newPage()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin })
  page.setDefaultTimeout(3500)
  page.on('pageerror', error => failures.push(error.message))
  const byButton = (name, root = page) => root.getByRole('button', { name, exact: typeof name === 'string' })
  const shot = async (name, target = page) => {
    const previous = target.viewportSize()
    const size = name.startsWith('05-') ? { width: 388, height: 687 } : { width: 1440, height: 822 }
    const resized = size.width !== previous.width || size.height !== previous.height
    if (resized) await target.setViewportSize(size)
    if (name.startsWith('05-')) await target.mouse.move(0, 0)
    try {
      await target.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      await check(name + ' reference board', () => verifyBoard(target, name))
      if (process.argv[2]) {
        await mkdir(process.argv[2], { recursive: true })
        await target.screenshot({ path: join(process.argv[2], name + '.png') })
      }
    } finally { if (resized) await target.setViewportSize(previous) }
  }
  async function check(name, action) {
    try { await action(); console.log('ok', name) }
    catch (error) { failures.push(name + ': ' + error.message); console.error('FAIL', failures.at(-1)) }
  }
  const nav = page.getByRole('navigation', { name: 'Project navigation' })
  const inspector = page.getByRole('complementary', { name: 'Explanation and source' })
  const status = page.getByRole('contentinfo')
  await page.goto(server.url)
  await check('library shell and explicit folder picker', async () => {
    await page.getByRole('banner').getByText('Pabalu', { exact: true }).waitFor()
    await status.getByText('Local project library').waitFor()
    assert.equal(await page.getByLabel('Local folder path').isVisible(), false)
    await byButton('Open a folder').click()
    await page.getByLabel('Local folder path').waitFor()
    await byButton('Open a folder').click()
  })
  await byButton(/Explore Pabalu itself|Try the (bundled )?sample/i).click()
  await byButton('System', nav).click({ timeout: 20000 })
  const initialTab = byButton('Close Reserve seat', page.getByRole('navigation', { name: 'Open documents' }))
  if (await initialTab.count()) await initialTab.click()
  await nav.getByRole('button', { name: /Reserve seat/ }).click({ timeout: 20000 })
  await byButton('Database', nav).click()
  await byButton('Reserve seat', page.getByRole('navigation', { name: 'Open documents' })).click()
  await check('desktop frame, Explorer filter and persistent status', async () => {
    const tabs = await page.getByRole('navigation', { name: 'Open documents' }).boundingBox()
    const panel = await inspector.boundingBox()
    assert.ok(Math.abs(tabs.y - panel.y) < 3, 'inspector must start at the document tab strip')
    assert.ok(Math.abs(tabs.x + tabs.width - panel.x) < 75, 'tabs must end beside the inspector')
    const heading = await page.getByRole('heading', { name: 'Reserve seat', exact: true }).boundingBox()
    const modes = await page.getByRole('group', { name: 'Diagram', exact: true }).boundingBox()
    assert.ok(Math.abs(modes.y + modes.height / 2 - heading.y - heading.height / 2) < 28)
    const search = page.getByRole('searchbox', { name: 'Search features' })
    await search.fill('database')
    assert.equal(await byButton('System', nav).isVisible(), false)
    await byButton('Database', nav).waitFor()
    await search.clear()
    await status.getByText('Saved scan', { exact: true }).waitFor()
    await byButton(/project unknowns/i, status).click()
    await page.getByRole('region', { name: 'Scan findings' }).waitFor()
    await byButton(/project unknowns/i, status).click()
  })
  await check('selected write, transaction and source', async () => {
    const flow = page.getByRole('region', { name: 'Feature flowchart' })
    await byButton(/Create a Booking row/, flow).click()
    await inspector.getByText('From code', { exact: true }).waitFor()
    await inspector.getByRole('heading', { name: 'Database effect' }).waitFor()
    await inspector.getByText('Transaction', { exact: true }).waitFor()
    await flow.getByText('Database transaction', { exact: true }).waitFor()
    await shot('01-learn')
    await byButton('Expand bottom panel').click()
    await page.getByRole('region', { name: 'Source dock' }).waitFor()
    await byButton('Collapse bottom panel').click()
    assert.equal(await page.getByRole('region', { name: 'Source dock' }).isVisible(), false)
    await byButton('View source', inspector).click()
    await page.getByRole('region', { name: 'Source dock' }).getByText(/actions\.ts:17/).waitFor()
    const source = page.getByRole('region', { name: 'Source dock' })
    const height = (await source.boundingBox()).height
    const divider = await page.locator('.workspace-tools .bottom-divider').boundingBox()
    await page.mouse.move(divider.x + divider.width / 2, divider.y + 2)
    await page.mouse.down()
    try {
      await page.mouse.move(divider.x + divider.width / 2, divider.y - 45, { steps: 8 })
      assert.ok((await source.boundingBox()).height >= height + 30, 'the source divider follows the pointer before release')
    } finally { await page.mouse.up() }
    assert.ok((await source.boundingBox()).height >= height + 30, 'dragging the bottom divider resizes the open tool')
    await byButton('Close source').click()
  })
  await check('tab grouping and floating', async () => {
    await byButton('Inspector options', inspector).click()
    await byButton('Group with tools', inspector).click()
    const tools = page.getByRole('group', { name: 'Workspace tools' })
    await byButton('Inspector', tools).click()
    await byButton('View source', inspector).waitFor()
    await byButton('Inspector options', inspector).click()
    await byButton('Float inspector', inspector).click()
    await page.locator('.details-floating .inspector').waitFor()
    const handle = await inspector.locator('.inspector-heading strong').boundingBox()
    await page.mouse.move(handle.x + 12, handle.y + handle.height / 2)
    await page.mouse.down()
    try {
      await page.mouse.move(handle.x + 40, handle.y + handle.height / 2, { steps: 5 })
      const zone = page.locator('.dock-targets [data-side=right]')
      await zone.waitFor()
      const target = await zone.boundingBox()
      await page.mouse.move(target.x + target.width - 12, target.y + target.height / 2, { steps: 8 })
      await shot('03-floating')
    } finally { await page.mouse.up() }
    await page.locator('.details-right .inspector').waitFor()
    await byButton('Inspector options', inspector).click()
    await byButton('Float inspector', inspector).click()
    await byButton('Dock back', inspector).click()
    await byButton('Layout options').click()
    await byButton('Reset layout').click()
  })
  await check('reopening a different document restores the original tab selection', async () => {
    const stored = page.waitForResponse(response => response.url().endsWith('/api/library/resume') &&
      response.ok() && response.request().postDataJSON().resume.view === 'database')
    await byButton('Open Booking model', inspector).click()
    await stored
    await page.reload()
    const tabs = page.getByRole('navigation', { name: 'Open documents' })
    await byButton('Reserve seat', tabs).click()
    await inspector.getByRole('heading', { name: 'Database effect' }).waitFor()
    await byButton('View source', inspector).click()
    await page.getByRole('region', { name: 'Source dock' }).getByText(/actions\.ts:17/).waitFor()
    await byButton('Close source').click()
  })
  await check('project library scan and last document', async () => {
    await byButton('Projects').click()
    const row = page.getByRole('row', { name: /Workshop Sample/i })
    await row.getByText('Reserve seat', { exact: true }).waitFor()
    await row.getByText('Saved scan', { exact: true }).waitFor()
    assert.ok(await row.locator('time').getAttribute('datetime'))
    const library = projectLibrary(preferencesFile)
    const primary = await library.find({ kind: 'sample' })
    const snapshot = await library.loadScan(primary.id)
    // The other two rows on Board 4 are illustrative. Seed only this temporary library.
    for (const [name, source, view] of [
      ['Service demo', { kind: 'github', owner: 'example', repo: 'service-demo', signIn: false }, 'pipeline'],
      ['Inventory demo', { kind: 'folder', path: join(home, 'Inventory demo') }, 'database'],
    ]) {
      const record = await library.remember(name, source)
      await library.saveScan(record.id, { scannedAt: snapshot.scannedAt, project: { ...snapshot.project, name }, snippets: snapshot.snippets })
      await library.saveResume(record.id, { mode: 'learn', view })
    }
    await library.remember(primary.name, primary.source)
    const launch = await openServer({ cwd: sample, sample, preferencesFile, userDir: join(home, 'user'), port: 0, assets })
    try {
      const projects = await page.context().newPage()
      await projects.goto(launch.url)
      await projects.getByRole('row', { name: /Inventory demo/ }).waitFor()
      await shot('04-projects', projects)
      await projects.close()
    } finally { await launch.close() }
    await row.getByRole('button', { name: /^Workshop Sample/i }).click()
    await status.getByText('Saved scan', { exact: true }).waitFor()
  })
  if (await page.getByRole('heading', { name: 'Projects', exact: true }).isVisible()) await byButton('Back to project').click()
  await check('a single tool can change docks and dock back', async () => {
    const tools = page.getByRole('group', { name: 'Workspace tools' })
    await byButton('Source', tools).dragTo(inspector.locator('.inspector-heading'))
    await inspector.getByRole('region', { name: 'Source dock' }).waitFor()
    assert.equal(await byButton('Source', tools).count(), 0)
    await byButton(/Unknowns/, tools).waitFor()
    await byButton('Layout options').click()
    await page.getByText('Individual panels', { exact: true }).click()
    await page.getByLabel('Source position', { exact: true }).selectOption('floating')
    await byButton('Layout options').click()
    const floating = page.getByRole('region', { name: 'Floating panels' })
    await floating.getByRole('region', { name: 'Source dock' }).waitFor()
    await byButton('Dock Source back', floating).click()
    await inspector.getByRole('region', { name: 'Source dock' }).waitFor()
    await byButton('Layout options').click()
    await byButton('Reset layout').click()
  })
  await check('draft field appears in its model, inspector and Changes', async () => {
    await byButton('Database', nav).click()
    await page.getByLabel('Focus model').selectOption('Booking')
    await byButton('Design').click()
    const advanced = inspector.locator('details').filter({ has: page.locator('summary', { hasText: 'Advanced' }) }).first()
    await advanced.locator('summary').first().click()
    await advanced.getByText('Create a change', { exact: true }).click()
    const form = advanced.locator('form').first()
    await form.getByLabel('Change type').selectOption('add_field')
    await form.locator('label').filter({ hasText: /^Table\s/ }).locator('select').selectOption('Booking')
    await form.getByLabel('Field name').fill('note')
    await form.getByLabel('Prisma type').fill('String')
    await form.getByLabel('Field shape').selectOption('optional')
    await byButton('Save draft', form).click()
    await advanced.locator('summary').first().click()
    const model = page.locator('.react-flow__node[data-id="Booking"]')
    const field = byButton(/note.*Draft/i, model)
    await field.click()
    await inspector.getByRole('heading', { name: 'Add field', exact: true }).waitFor()
    const tools = page.getByRole('group', { name: 'Workspace tools' })
    if (await byButton(/Changes/, tools).getAttribute('aria-expanded') !== 'true') await byButton(/Changes/, tools).click()
    const drawer = page.getByRole('region', { name: 'Changes dock' })
    await drawer.getByText(/Booking\.note/).first().waitFor()
    await page.waitForFunction(() => {
      const field = document.querySelector('.inline-field')
      const canvas = field?.closest('.diagram-canvas')?.getBoundingClientRect()
      const box = field?.getBoundingClientRect()
      return box && canvas && box.bottom <= canvas.bottom && box.top >= canvas.top
    }, undefined, { timeout: 2200 })
    await shot('02-design')
    const properties = inspector.getByRole('region', { name: 'Planned change' })
    const identifier = await field.getAttribute('data-change-id')
    assert.ok(identifier)
    await properties.getByLabel('Type', { exact: true }).fill('Int')
    await properties.getByLabel('Optional field').uncheck()
    await byButton('Save changes', properties).click()
    await byButton(/note.*Int.*Draft/i, model).waitFor()
    assert.equal(await field.getAttribute('data-change-id'), identifier)
    await byButton('Mark ready', inspector).first().click()
    await byButton(/note.*Ready/i, model).waitFor()
    await drawer.getByText('Ready', { exact: true }).first().waitFor()
    await byButton('Copy ready changes', drawer).click()
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Booking\.note[\s\S]*Int/)
    await byButton('Export checklist', drawer).click()
    const checklist = page.getByRole('dialog', { name: 'Checklist of planned changes' })
    assert.match(await checklist.getByLabel('Checklist text').inputValue(), /Booking\.note/)
    await byButton('Close', checklist).click()
  })
  await check('the Add menu leaves room for the ER diagram', async () => {
    const toolbar = page.getByRole('toolbar', { name: 'Diagram editor' })
    const model = page.locator('.react-flow__node[data-id="Booking"]')
    await model.locator('.diagram-node-button').click()
    await byButton('Add', toolbar).click()
    await byButton('Field', toolbar).click()
    const field = inspector.getByRole('form', { name: 'Add field' })
    await field.getByLabel('Field name').fill('reference')
    await field.getByLabel('Type', { exact: true }).fill('String')
    await field.getByLabel('Optional field').check()
    await byButton('Save draft', field).click()
    await byButton(/reference.*String\?.*Draft/i, model).waitFor()
    const canvas = await page.getByRole('region', { name: 'Database diagram' }).boundingBox()
    assert.ok(canvas.height > 260, 'editor tools must leave room to read the model')
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(server.url)
  await check('compact list, sheet and focus return', async () => {
    await page.getByRole('combobox', { name: 'Workspace mode' }).selectOption('learn')
    await byButton('Navigation').click()
    await nav.getByRole('searchbox').fill('Reserve seat')
    await nav.getByRole('button', { name: /Reserve seat/ }).click()
    assert.equal(await byButton('List').getAttribute('aria-pressed'), 'true', 'phone feature documents open in List')
    const list = page.getByRole('region', { name: 'Steps in execution order' })
    const row = byButton(/Create a Booking row/, list)
    const viewport = page.viewportSize()
    assert.ok((await list.boundingBox()).y < 230)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width)
    assert.ok((await row.boundingBox()).height >= 44)
    await shot('05-compact-list')
    await row.click()
    await byButton('View source', inspector).waitFor()
    assert.ok(await inspector.evaluate(el => el.contains(document.activeElement)))
    const footer = await status.boundingBox()
    const sheet = await inspector.boundingBox()
    assert.ok(sheet.y + sheet.height <= footer.y + 1, 'sheet must leave the status bar visible')
    await shot('05-compact-inspector')
    await byButton('Close inspector', inspector).click()
    assert.equal(await row.evaluate(el => el === document.activeElement), true)
    await row.click()
    await byButton('View source', inspector).click()
    await page.getByRole('region', { name: 'Source dock' }).getByText(/actions\.ts:17/).waitFor()
    await byButton('Close source').click()
    assert.equal(await row.evaluate(el => el === document.activeElement), true)
  })
  assert.deepEqual(failures, [])
} finally {
  await browser?.close()
  await server.close()
  await rm(home, { recursive: true, force: true })
}
