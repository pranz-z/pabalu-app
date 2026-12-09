// The Library scrolls inside its own area, below the top bar, not the whole window.
// Run after npm run build: node test/library-scroll-browser.mjs
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'
import { defaults } from '../dist/shared/preferences.js'

const home = await mkdtemp(join(tmpdir(), 'pabalu-library-scroll-'))
const preferencesFile = join(home, 'preferences.json')
let browser, server
try {
  await mkdir(join(home, 'sample'), { recursive: true })
  await mkdir(join(home, 'empty'), { recursive: true })
  await writeFile(preferencesFile, JSON.stringify({ ...defaults, onboarded: true, guessOffered: true }))
  server = await openServer({ cwd: join(home, 'empty'), sample: join(home, 'sample'), preferencesFile, userDir: join(home, 'user'), assets: await loadAssets() })
  browser = await chromium.launch({ channel: 'chrome' })
  // Short enough that the Library's content is taller than the window.
  const page = await browser.newPage({ viewport: { width: 1280, height: 420 } })
  await page.goto(server.url)
  const board = page.locator('.library-board')
  await board.waitFor()

  const result = await page.evaluate(() => {
    const board = document.querySelector('.library-board')
    const header = document.querySelector('.library-chrome')
    const root = document.scrollingElement
    const style = getComputedStyle(board)
    return {
      windowScrolls: root.scrollHeight > root.clientHeight + 1,
      boardOverflows: board.scrollHeight > board.clientHeight + 1,
      overflowY: style.overflowY,
      boardTop: board.getBoundingClientRect().top,
      headerBottom: header.getBoundingClientRect().bottom,
      scrollbarColor: style.scrollbarColor,
    }
  })
  assert.equal(result.windowScrolls, false, 'the window itself must not scroll')
  assert.equal(result.boardOverflows, true, 'the short window should make the Library overflow')
  assert.equal(result.overflowY, 'auto', 'the Library area scrolls')
  assert.ok(result.boardTop >= result.headerBottom - 1, 'the scroll area starts below the top bar')
  assert.match(result.scrollbarColor, /(transparent|rgba\(0, 0, 0, 0\))$/, `the scrollbar track takes the page colour (got ${result.scrollbarColor})`)

  await board.evaluate(element => { element.scrollTop = element.scrollHeight })
  assert.ok(await board.evaluate(element => element.scrollTop > 0), 'the Library area scrolls down')
  console.log('library-scroll-browser: ok')
} finally {
  await browser?.close()
  await server?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
}
