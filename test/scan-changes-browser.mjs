// What changed since the last scan: scan a small app, change it, rescan, and check the summary and the marks.
// Run: npm run build && node test/scan-changes-browser.mjs   (set SHOTS=<dir> to also save screenshots)
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'
import { scanFolder } from '../dist/server/scan.js'
import { readChanges } from '../dist/store/scan-digest.js'
import { defaults, preset } from '../dist/shared/preferences.js'

const files = {
  'package.json': JSON.stringify({ dependencies: { next: '15.0.0', '@prisma/client': '6.0.0' } }),
  'prisma/schema.prisma': 'model Book {\n id Int @id\n title String\n}\nmodel Order {\n id Int @id\n}',
  'lib/db.ts': "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n",
  'app/api/books/route.ts': "import { db } from '../../../lib/db'\nexport async function GET() { return Response.json(await db.book.findMany()) }\n",
}
const changed = {
  // An edit that adds a read, and a new route that writes.
  'app/api/books/route.ts': "import { db } from '../../../lib/db'\nexport async function GET() { const orders = await db.order.findMany(); return Response.json({ books: await db.book.findMany(), orders }) }\n",
  'app/api/orders/route.ts': "import { db } from '../../../lib/db'\nexport async function POST() { await db.order.create({ data: { id: 1 } }); return Response.json({ ok: true }) }\n",
}
const shots = process.env.SHOTS
if (shots) await mkdir(shots, { recursive: true })
const home = await mkdtemp(join(tmpdir(), 'pabalu-changes-'))
const write = async (root, set) => { for (const [file, text] of Object.entries(set)) { await mkdir(dirname(join(root, file)), { recursive: true }); await writeFile(join(root, file), text) } }
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []

async function run(level) {
  const root = join(home, level, 'shop'), preferencesFile = join(home, level + '.json')
  await write(root, files)
  await mkdir(join(home, 'sample'), { recursive: true })
  await writeFile(preferencesFile, JSON.stringify({ ...defaults, preferences: preset(level), onboarded: true, guessOffered: true }))
  const server = await openServer({ cwd: root, path: root, sample: join(home, 'sample'), preferencesFile, userDir: join(home, 'user-' + level), port: 0, assets: await loadAssets() })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(server.url)
    const banner = page.getByRole('region', { name: 'What changed since the last scan' })
    // 1. The first scan has nothing to compare, and says so rather than claiming "no changes".
    await banner.waitFor({ timeout: 60_000 })
    assert.match(await banner.innerText(), level === 'senior' ? /First scan/ : /first scan of this project/)
    await banner.getByRole('button', { name: 'Dismiss' }).click()
    assert.equal(await banner.count(), 0)

    // 2. Rescanning without a change finds none.
    await page.getByRole('button', { name: 'Rescan' }).click()
    await banner.waitFor({ timeout: 60_000 })
    assert.match(await banner.innerText(), level === 'senior' ? /No changes/ : /Nothing Pabalu can read has changed/)
    await banner.getByRole('button', { name: 'Dismiss' }).click()

    // 3. Change the app and rescan.
    await write(root, changed)
    await page.getByRole('button', { name: 'Rescan' }).click()
    await banner.waitFor({ timeout: 60_000 })
    const text = await banner.innerText()
    assert.match(text, level === 'senior' ? /~1 feature · \+1 feature · \+1 write/ : /1 feature changed · 1 new feature · 1 new write/)
    await banner.getByRole('button', { name: 'Details' }).click()
    const list = banner.getByRole('list', { name: 'Features that changed' })
    assert.equal(await list.locator('li').count(), 2)
    await list.locator('li', { hasText: 'POST' }).getByText('New', { exact: true }).waitFor()
    await list.locator('li', { hasText: 'GET' }).getByText('Changed', { exact: true }).waitFor()
    assert.match(await list.locator('li', { hasText: 'POST' }).innerText(), level === 'senior' ? /\+write Order\.create/ : /Writes Order\.create/)
    if (shots) await page.screenshot({ path: join(shots, 'scan-changes-' + level + '.png') })

    // What the MCP get_changes tool returns: a fresh read against the scan the app just saved, so nothing differs.
    const agent = await readChanges(root, (await scanFolder(root)).project.facts, preferencesFile)
    assert.equal(agent.compared, true)
    assert.equal(agent.empty, true)

    // 4. The same two features carry a chip in the feature list.
    const navigation = page.getByRole('navigation', { name: 'Project navigation' })
    assert.equal(await navigation.locator('.feature-list .change-chip').count(), 2)

    // 5. Reopening the saved scan shows the same summary.
    await page.goto(server.url)
    await banner.waitFor({ timeout: 60_000 })
    assert.match(await banner.innerText(), level === 'senior' ? /\+1 write/ : /1 new write/)
    await page.close()
  } finally { await server.close() }
}

try {
  await run('beginner')
  await run('senior')
  assert.deepEqual(errors, [])
  console.log('scan-changes-browser: ok')
} finally {
  await browser.close()
  await rm(home, { recursive: true, force: true })
}
