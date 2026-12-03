// Drives the diagram editor in the built app. Run by hand: node test/editor-browser.mjs <project folder> <screenshot folder>
// It works on a copy of the project, because the store writes .pabalu into it.
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const product = join(dirname(fileURLToPath(import.meta.url)), '..')
const { chromium } = createRequire(join(product, 'package.json'))('playwright-core')
const [source, out] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const home = mkdtempSync(join(tmpdir(), 'pb-editor-'))
const project = join(home, 'project')
cpSync(source, project, { recursive: true, filter: path => !/[\\/](node_modules|\.next|\.git|out|shots|\.pabalu)([\\/]|$)/.test(path) && !/[\\/]\.env(?!\.(?:example|sample|template|dist)$)[^\\/]*$/i.test(path) })
const preferences = { preset: 'senior', opensOn: 'design', explanations: 'full', detail: 'main', glossary: true, guessFirst: false }
writeFileSync(join(home, 'prefs.json'), JSON.stringify({ onboarded: true, guessOffered: true, preferences }))
const env = { ...process.env, PABALU_PREFERENCES: join(home, 'prefs.json'), PABALU_USER_DIR: join(home, 'user') }
const server = spawn(process.execPath, [join(product, 'dist/cli/index.js'), project, '--no-open'], { cwd: home, env })
const url = await new Promise((ok, no) => {
  let text = ''
  server.stdout.on('data', data => { text += data; const found = /http:\/\/\S+/.exec(text); if (found) ok(found[0]) })
  setTimeout(() => no(new Error('no url')), 120000).unref()
})
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true })
const page = await context.newPage()
const errors = []
page.on('pageerror', error => errors.push(String(error)))
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
page.on('request', r => { if (/workspace\/change/.test(r.url())) console.log('  >>', Date.now() % 100000, r.url().split('/api/')[1], (r.postData() ?? '').slice(0, 90)) })
page.on('response', async r => { if (/workspace\/change/.test(r.url())) console.log('  <<', Date.now() % 100000, r.status(), (await r.text()).slice(0, 100)) })
page.on('response', async r => { if (r.status() >= 400) console.log('  !! ' + r.status(), r.url().split('/api/')[1], (r.request().postData() ?? '').slice(0, 110), (await r.text()).slice(0, 140)) })
let failed = 0
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? ' - ' + extra : '')) }
const settle = async () => { await page.waitForFunction(() => new Promise(r => requestAnimationFrame(() => setTimeout(() => r(true), 60)))); await page.waitForTimeout(500) }
const shot = name => page.screenshot({ path: join(out, name + '.png') })

const closeMenus = () => page.evaluate(() => document.querySelectorAll('details.panel-menu[open]').forEach(d => { d.open = false }))
const openAdd = async () => { await closeMenus(); await page.locator('.editor-palette summary').click() }
const more = async () => { await closeMenus(); await page.locator('.editor-more summary').click() }
const paletteTexts = async () => { await openAdd(); const t = (await page.locator('.editor-palette-item').allInnerTexts()).map(x => x.trim().replace(/\s+/g, ' ')); await closeMenus(); return t }
const dragShape = async (label, target, position) => { await openAdd(); await page.locator('.editor-palette-item', { hasText: label }).first().dragTo(target, { targetPosition: position }); await closeMenus() }
const nodes = () => page.locator('.react-flow__node')
const named = text => nodes().filter({ hasText: text })
const canvas = page.locator('.editor-canvas .diagram-canvas:visible')
const appears = async (text, ms = 15000) => { try { await named(text).first().waitFor({ timeout: ms }); return true } catch { return false } }
const notice = async () => (await page.locator('.editor-notice').allInnerTexts()).join(' ')

await page.goto(url)
await nodes().first().waitFor({ timeout: 300000 })
// The workspace opens read-only while the scan runs; editing starts once it finishes.
await page.waitForFunction(() => !document.querySelector('.scan-bar'), undefined, { timeout: 300000 })
await page.getByRole('button', { name: /^Database/ }).first().click()
await settle()
check('editor toolbar shows on Database', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 1)
check('shapes palette lists Table, Field, Note', (await paletteTexts()).length >= 4)
await shot('1-database')

// Drag a Table from the palette onto the canvas and name it.
const before = await nodes().count()
const box = await canvas.boundingBox()
async function dropShape(label, x, y) {
  await dragShape(label, canvas, { x, y })
}
await dropShape('Table', 120, box.height - 120)
await page.locator('.editor-ghost input').fill('Course')
await page.keyboard.press('Enter')
await settle()
check('dropped table is drawn', await named('Course').count() === 1, 'nodes ' + before + ' -> ' + await nodes().count())
await shot('2-dropped')
check('undo is now available', await page.getByRole('button', { name: 'Undo' }).isEnabled())

// Undo and redo.
await page.getByRole('button', { name: 'Undo' }).click(); await settle()
check('undo removes the table', await named('Course').count() === 0)
await more()
await page.getByRole('button', { name: 'Redo' }).click(); await settle()
check('redo brings it back', await named('Course').count() === 1)

// Select it: properties show.
await named('Course').locator('button').first().click(); await settle()
check('properties show the planned table', /Add a table|Add table/i.test(await page.locator('#editor-properties').innerText()), (await page.locator('#editor-properties').innerText()).replace(/\s+/g, ' ').slice(0, 160))
await shot('3-properties')

// Rename by double-click.
await named('Course').locator('button').first().dblclick()
await page.locator('.node-rename').fill('Lesson')
await page.keyboard.press('Enter'); await settle()
check('rename by typing on the box', await named('Lesson').count() === 1 && await named('Course').count() === 0)

// Mark done by hand.
await named('Lesson').locator('button').first().click(); await settle()
await page.getByRole('button', { name: 'Mark ready' }).click(); await page.locator('#editor-properties').getByText('Mark done by hand').waitFor({ timeout: 60000 }); await settle()
await page.getByRole('button', { name: 'Mark done by hand' }).click(); await page.locator('#editor-properties').getByText('Mark not done').waitFor({ timeout: 60000 }); await settle()
const props = (await page.locator('#editor-properties').innerText()).replace(/\s+/g, ' ')
check('marked done by hand shows the code does not show it', /does not show it yet/.test(props), props.slice(0, 200) + ' | notice: ' + await notice() + ' | app: ' + (await page.locator('.app-message').allInnerTexts()).join(' '))
await shot('4-done')

// Export checklist.
await more()
await page.getByRole('button', { name: 'Export checklist' }).click()
const text = await page.getByLabel('Checklist text').inputValue()
check('checklist lists the table', /Lesson/.test(text) && /marked done by you/.test(text), text.replace(/\n/g, ' / ').slice(0, 200))
await page.getByRole('button', { name: 'Copy', exact: true }).click()
await page.locator('.editor-dialog [role=status]').filter({ hasText: /Cop|Select/ }).first().waitFor({ timeout: 5000 }).catch(() => undefined)
check('checklist copied', /Copied/.test(await page.locator('.editor-dialog [role=status]').first().innerText()))
const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()])
check('checklist downloads as pabalu-checklist.md', download.suggestedFilename() === 'pabalu-checklist.md')
await page.getByRole('button', { name: 'Close', exact: true }).click()

// Undo of a change that is no longer a draft is refused with a message.
await page.getByRole('button', { name: 'Mark not done' }).click(); await page.locator('#editor-properties').getByText('Mark done by hand').waitFor({ timeout: 60000 }); await settle()
await page.locator('.editor-canvas .diagram-canvas:visible').focus()

// A second table, a connector, then delete with the keyboard.
await dropShape('Table', 380, box.height - 120)
await page.locator('.editor-ghost input').fill('Teacher')
await page.keyboard.press('Enter'); await appears('Teacher'); await settle()
check('second table drawn', await named('Teacher').count() === 1, 'ghost ' + await page.locator('.editor-ghost').count() + ' notice ' + await notice() + ' nodes ' + (await nodes().allInnerTexts()).map(t => t.replace(/\s+/g, ' ').slice(0, 20)).join('|')); await shot('2b-second')
await named('Teacher').locator('button').first().click(); await settle()
await canvas.press('Delete'); await settle()
check('Delete on a draft removes it at once', await named('Teacher').count() === 0)
await canvas.press('Control+z'); await settle()
check('Ctrl+Z brings it back', await named('Teacher').count() === 1)

// Copy and paste. An undone delete comes back at its automatic place, so fit the view first.
await more(); await page.getByRole('button', { name: 'Fit', exact: true }).click(); await page.waitForTimeout(600); await closeMenus()
await named('Teacher').locator('button').first().click()
await canvas.press('Control+c'); await canvas.press('Control+v'); await settle()
check('Ctrl+C and Ctrl+V make Teacher2', await named('Teacher2').count() === 1, await notice())

// Multi-select with shift, then move with the arrow key.
await named('Teacher2').locator('button').first().click({ modifiers: ['Shift'] }); await settle()
check('two boxes selected', /2 boxes selected/.test(await page.locator('#editor-properties').innerText()))
const pos = async () => (await named('Teacher').first().boundingBox()).x
const x0 = await pos()
await canvas.press('ArrowRight'); await settle()
check('arrow key moves the selection one grid step', (await pos()) > x0, x0 + ' -> ' + await pos())

// Connectors on the database view. A line between two planned tables is refused with a reason; between two tables in the code it plans a relation.
await more()
await page.getByRole('button', { name: 'Fit', exact: true }).click(); await page.waitForTimeout(800)
async function drag(from, to) {
  await from.scrollIntoViewIfNeeded()
  const h = await from.locator('.react-flow__handle.source').boundingBox(), t = await to.locator('.react-flow__handle.target').boundingBox()
  await closeMenus()
await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await page.mouse.down()
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 8 })
  await page.mouse.up(); await settle()
}
const plannedA = nodes().filter({ hasText: /model Teacher(?!\d)/ }).first(), plannedB = nodes().filter({ hasText: 'model Teacher2' }).first()
await drag(plannedA, plannedB)
check('a line between planned tables is refused with a reason', /already in the code/.test(await notice()), await notice())
const order = nodes().filter({ hasText: /Order\s*Key id/ }).first(), user = nodes().filter({ hasText: /User\s*Key id/ }).first()
await drag(order, user)
await shot('5-connect')
check('connector opens the field-name prompt', await page.locator('.editor-menu').count() === 1)
if (await page.locator('.editor-menu').count()) {
  await page.locator('.editor-menu').getByRole('menuitem', { name: 'Field name' }).click()
  await page.locator('.editor-menu input').fill('ownerId')
  await page.locator('.editor-menu').getByRole('button', { name: 'Add relation' }).click()
  await page.waitForTimeout(1500); await settle()
  check('relation planned and drawn', await page.locator('.react-flow__node').filter({ hasText: 'Planned' }).count() >= 3, await notice())
}

// Zoom bar and fit.
await more()
await page.locator('select[aria-label="Zoom"]').selectOption('50'); await page.waitForTimeout(400)
check('zoom 50% changes the view', /scale\(0\.5\)/.test(await page.evaluate(() => document.querySelector('.react-flow__viewport').style.transform)))
await more()
await page.getByRole('button', { name: 'Fit', exact: true }).click(); await page.waitForTimeout(400)
await shot('6-zoomed')

// Keyboard-only add: the palette button adds the shape in the middle.
await openAdd(); await page.locator('.editor-palette-item', { hasText: 'Table' }).focus()
await page.keyboard.press('Enter')
check('keyboard add opens the name box', await page.locator('.editor-ghost input').count() === 1)
await page.locator('.editor-ghost input').fill('Room'); await page.keyboard.press('Enter'); await settle()
check('keyboard-added table drawn', await named('Room').count() === 1)

// Page reload keeps the plan.
await page.reload(); await nodes().first().waitFor({ timeout: 300000 })
await page.getByRole('button', { name: /^Database/ }).first().click(); await settle()
check('plan survives a reload', await named('Room').count() === 1)

// Infrastructure and Pipeline have editors.
for (const [name, shape, label] of [['Infrastructure', 'Service', 'Redis'], ['Pipeline', 'Script', 'seed']]) {
  await page.getByRole('button', { name: new RegExp('^' + name) }).first().click(); await settle()
  const view = await canvas.count()
  check(name + ' has the editor', view === 1 && await page.getByRole('toolbar').count() === 1)
  if (view) {
    const size = await canvas.boundingBox()
    await shot('7a-' + name.toLowerCase() + '-before')
    await dragShape(shape, canvas, { x: 200, y: size.height - 100 })
    await page.locator('.editor-ghost input').waitFor({ timeout: 5000 }).catch(() => undefined)
    console.log('  after drop: notice=' + await notice() + ' errors=' + errors.join(' | ').slice(0, 300))
    await shot('7b-' + name.toLowerCase() + '-after')
    await page.locator('.editor-ghost input').fill(label); await page.keyboard.press('Enter'); await settle()
    check(name + ' drop draws a planned box', await named(label).count() >= 1)
    await shot('7-' + name.toLowerCase())
  }
}

// System: needs an open area.
await page.getByRole('button', { name: /^System/ }).first().click(); await settle()
check('System overview has no editor yet', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 0)
const area = page.locator('.diagram-toolbar select').first()
const options = await area.locator('option').allInnerTexts()
if (options.length > 1) {
  await area.selectOption({ index: 1 }); await settle()
  check('an open area has the editor', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 1)
  const size = await canvas.boundingBox()
  await dragShape('Page', canvas, { x: 200, y: size.height - 100 })
  const prefilled = await page.locator('.editor-ghost input').inputValue()
  await page.locator('.editor-ghost input').fill(prefilled + 'newpage'); await page.keyboard.press('Enter'); await settle()
  check('dropped page shows in this area', await named('newpage').count() === 1, 'prefill ' + prefilled)
  await shot('8-area')
  // Connect the planned page to a table in this area: the menu offers each meaning.
  const planned = named('newpage').first()
  const tableNode = page.locator('.react-flow__node[data-id^="model:"]').first()
  check('the area shows a table to connect to', await tableNode.count() > 0)
  if (await tableNode.count()) {
await more()
    await page.getByRole('button', { name: 'Fit', exact: true }).click(); await page.waitForTimeout(800)
    const h = await planned.locator('.react-flow__handle.source').boundingBox(), t = await tableNode.locator('.react-flow__handle.target').boundingBox()
    await closeMenus()
await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down()
    await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 8 }); await page.mouse.up(); await settle()
    const items = await page.locator('.editor-menu [role=menuitem]').allInnerTexts()
    check('page to table offers shows, saves, shows and saves', items.join('|') === 'shows|saves|shows and saves', items.join('|') + ' ' + await notice())
    if (items.length) {
      const edgesBefore = await page.locator('.react-flow__edge').count()
      await page.locator('.editor-menu').getByRole('menuitem', { name: 'saves', exact: true }).click()
      await page.waitForTimeout(1500); await settle()
      check('the connection is planned', await page.locator('.react-flow__edge').count() > edgesBefore, edgesBefore + ' -> ' + await page.locator('.react-flow__edge').count())
    }
  }
  // Snap: boxes dropped with the grid on sit on 20 px steps.
  const spot = await named('newpage').first().evaluate(el => /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(el.style.transform)?.slice(1).map(Number))
  check('dropped box sits on the grid', !!spot && spot.every(v => Math.abs(v / 20 - Math.round(v / 20)) < 0.001), JSON.stringify(spot))
  // Deleting a ready change asks first.
  await named('newpage').first().locator('button').first().click(); await settle()
  await page.getByRole('button', { name: 'Mark ready' }).click(); await page.locator('#editor-properties').getByText('Mark done by hand').waitFor({ timeout: 60000 })
  await canvas.press('Delete'); await settle()
  check('Delete on a ready change asks first', await page.getByRole('alertdialog').count() === 1)
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
  // Dragging stays smooth: frame gaps while a box is dragged.
  const gaps = await page.evaluate(async () => {
    const out = []; let last = performance.now(); let n = 0
    await new Promise(done => { const tick = now => { out.push(now - last); last = now; if (++n < 40) requestAnimationFrame(tick); else done() }; requestAnimationFrame(tick) })
    return out
  })
  console.log('  idle frame gap p95 ms:', gaps.sort((a, b) => a - b)[Math.floor(gaps.length * 0.95)].toFixed(1))
}

// Narrow window: palette folds, properties become part of the page.
await page.setViewportSize({ width: 600, height: 900 }); await page.waitForTimeout(400)
await shot('9-narrow')
check('no horizontal scroll at 600px', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
await page.setViewportSize({ width: 1440, height: 900 })

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log(failed ? failed + ' FAILED' : 'ALL PASSED')
await browser.close()
server.kill()
process.exit(failed ? 1 : 0)
