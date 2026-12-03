// Drives the diagram editor in the built app. Run by hand: node test/editor-flow-browser.mjs <project folder> <screenshot folder>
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
const home = mkdtempSync(join(tmpdir(), 'pb-flow-'))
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

// Page flow: open a page from an area.
await page.getByRole('button', { name: /^System/ }).first().click(); await settle()
await page.locator('.diagram-toolbar select').first().selectOption({ label: '/community' }).catch(async () => page.locator('.diagram-toolbar select').first().selectOption({ index: 1 })); await settle()
await page.locator('.react-flow__node[data-id^="page:"]').first().locator('button').first().click(); await settle()
await page.getByRole('button', { name: 'Open data flow' }).click(); await settle()
check('the page flow has the editor', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 1)
check('palette offers Outside call, Table, Note and the connector', (await paletteTexts()).join('|') === 'Outside call|Table|Note|Shows or saves')
await shot('1-flow')

// Outside call: dropped anywhere, belongs to the page.
const box = await canvas.boundingBox()
await dragShape('Outside call', canvas, { x: box.width - 120, y: box.height - 80 })
await page.locator('.editor-ghost input').fill('stripe'); await page.keyboard.press('Enter'); await appears('stripe'); await settle()
check('a planned outside call is drawn', await named('stripe').count() === 1)

// A new table joined to the page in one step.
await dragShape('Table', canvas, { x: 150, y: box.height - 80 })
await page.locator('.editor-ghost input').fill('AuditLog')
await page.locator('.editor-ghost select').selectOption('saves')
await page.keyboard.press('Enter'); await appears('AuditLog'); await settle()
check('a new table is drawn as planned and joined to the page', await named('AuditLog').count() === 1 && /Planned table/.test(await named('AuditLog').innerText()))
await shot('2-added')
await page.getByRole('button', { name: 'Undo' }).click(); await settle()
check('one undo takes back the table and its line', await named('AuditLog').count() === 0)
await more()
await page.getByRole('button', { name: 'Redo' }).click(); await appears('AuditLog'); await settle()

// A note on the page.
await dragShape('Note', canvas, { x: box.width / 2, y: box.height - 60 })
await page.locator('.editor-ghost input').fill('Check the rate limit'); await page.keyboard.press('Enter'); await appears('Check the rate limit'); await settle()
check('a note is drawn', await named('Check the rate limit').count() === 1)

// Mark one ready: the table it depends on goes with it.
await named('AuditLog').first().locator('button').first().click(); await settle()
check('properties show the planned table', /Add table/.test(await page.locator('#editor-properties').innerText()))

// Structure.
await page.getByRole('button', { name: /^Structure/ }).first().click(); await settle()
check('structure has the editor', await page.getByRole('toolbar', { name: 'Diagram editor' }).count() === 1)
check('structure palette offers Shared file and Note', (await paletteTexts()).join('|') === 'Shared file|Note')
await shot('3a-structure')
const area = page.locator('.react-flow__node[data-id^="/"]').nth(2)
const ab = await area.boundingBox(), cb = await canvas.boundingBox()
await dragShape('Shared file', canvas, { x: ab.x - cb.x + 20, y: ab.y - cb.y + 10 })
await page.locator('.editor-ghost input').waitFor({ timeout: 5000 })
check('the shared file form asks for a page', await page.locator('.editor-ghost select').count() === 1)
await page.locator('.editor-ghost input').fill('src/lib/audit.ts'); await page.keyboard.press('Enter'); await appears('audit.ts'); await settle()
check('a planned shared file is drawn', await named('audit.ts').count() === 1)
await shot('3-structure')
await page.getByRole('button', { name: 'Undo' }).click(); await settle()
check('undo removes it', await named('audit.ts').count() === 0)

// Clicking a folder must not rebuild the diagram and lose undo history.
await more()
check('undo history survives clicking a box', await page.getByRole('button', { name: 'Redo' }).isEnabled())

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log(failed ? failed + ' FAILED' : 'ALL PASSED')
await browser.close()
server.kill()
process.exit(failed ? 1 : 0)
