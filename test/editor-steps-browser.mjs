// Drives the diagram editor in the built app. Run by hand: node test/editor-steps-browser.mjs <project folder> <screenshot folder>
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
const home = mkdtempSync(join(tmpdir(), 'pb-steps-'))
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
await page.locator('.feature-list button').filter({ hasText: 'Logout' }).first().click()
await settle()
check('the steps diagram has the editor', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 1)
check('palette offers Step, Note and the reconnect connector', (await paletteTexts()).join('|') === 'Step|Note|Reconnect step')
await shot('1-steps')
const steps = nodes()
const count = await steps.count()
check('the flowchart has several steps', count >= 3, String(count))

// Redraw a line: from a step that leads somewhere to another step.
const edges = await page.locator('.react-flow__edge').count()
const from = nodes().filter({ hasText: 'Someone submits' }).first(), to = nodes().filter({ hasText: 'Sign out with NextAuth' }).first()
const h = await from.locator('.react-flow__handle.source').boundingBox(), t = await to.locator('.react-flow__handle.target').boundingBox()
console.log('  handles', JSON.stringify(h), JSON.stringify(t))
await closeMenus()
await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down()
await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 8 }); await page.mouse.up(); await settle()
await shot('3b-after-drag')
const items = await page.locator('.editor-menu [role=menuitem]').allInnerTexts()
check('a line offers the lines it can replace', items.length > 0 && items.every(text => /^Replace the line to/.test(text)), items.join('|') + ' ' + await notice())
await shot('4-menu')
if (items.length) {
  await page.locator('.editor-menu [role=menuitem]').first().click(); await page.waitForTimeout(1500); await settle()
  check('the reconnect is planned', await nodes().filter({ hasText: 'Reconnect step' }).count() === 1)
}

// Drop a step on a code step.
const target = steps.nth(1)
const tb = await target.boundingBox()
await dragShape('Step', page.locator('.react-flow__pane').first(), { x: tb.x - (await canvas.boundingBox()).x + 20, y: tb.y - (await canvas.boundingBox()).y + 10 })
await page.locator('.editor-ghost input').waitFor({ timeout: 5000 })
await page.locator('.editor-ghost input').fill('Write an audit line')
await page.keyboard.press('Enter'); await appears('Write an audit line'); await settle()
check('a planned step is drawn', await named('Write an audit line').count() === 1)
await shot('2-added')
await page.getByRole('button', { name: 'Undo' }).click(); await settle()
check('undo removes it', await named('Write an audit line').count() === 0)
await more()
await page.getByRole('button', { name: 'Redo' }).click(); await appears('Write an audit line'); await settle()

// Adding without a step chosen says why.
await canvas.click({ position: { x: 5, y: 5 } })
await openAdd(); await page.locator('.editor-palette-item', { hasText: 'Step' }).first().click(); await settle()
check('adding with no step chosen says why', /onto a step/.test(await notice()), await notice())

// Delete a code step plans its removal; the entry step cannot be removed.
const removable = steps.nth(2)
await removable.locator('button').first().click(); await settle()
await canvas.press('Delete'); await settle(); await page.waitForTimeout(800)
check('Delete on a step in the code plans a removal', await nodes().filter({ hasText: /Remove step|Planned/ }).count() >= 2, await notice())
await shot('3-removal')
await nodes().first().locator('button').first().click(); await settle()
await canvas.press('Delete'); await settle()
check('the first step cannot be removed', /first step/.test(await notice()), await notice())

// The sequence view stays read-only.
await page.getByRole('button', { name: 'Sequence' }).click(); await settle()
check('Sequence has no editor toolbar', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 0)
await page.getByRole('button', { name: 'Steps', exact: true }).click(); await settle()
check('Steps has it again', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 1)

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log(failed ? failed + ' FAILED' : 'ALL PASSED')
await browser.close()
server.kill()
process.exit(failed ? 1 : 0)
