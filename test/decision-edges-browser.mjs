// Lines out of a decision diamond leave from different points, turn at right angles and never cross.
// Run: npm run build && node test/decision-edges-browser.mjs   (set SHOTS=<dir> to also save screenshots)
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { openServer } from '../dist/server/index.js'
import { loadAssets } from '../dist/server/html.js'
import { defaults } from '../dist/shared/preferences.js'

const home = await mkdtemp(join(tmpdir(), 'pabalu-decision-'))
const sample = join(home, 'Workshop Sample')
await cp(fileURLToPath(new URL('../sample', import.meta.url)), sample, { recursive: true,
  filter: path => !/[\\/](node_modules|\.next|\.git|\.pabalu)([\\/]|$)/.test(path) })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const shots = process.env.SHOTS
if (shots) await mkdir(shots, { recursive: true })

/** Reads each diamond and the lines that start on its outline, in flow coordinates. */
const read = page => page.evaluate(() => {
  const flowOf = node => {
    const [, x, y] = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(node.style.transform) ?? []
    return { x: Number(x), y: Number(y), width: node.offsetWidth, height: node.offsetHeight }
  }
  const diamonds = [...document.querySelectorAll('.react-flow__node')].filter(node => node.querySelector('.node-card[data-shape=decision]'))
  const paths = [...document.querySelectorAll('.react-flow__edge-path')].map(path => {
    const numbers = (path.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
    return Array.from({ length: numbers.length / 2 }, (_, i) => ({ x: numbers[i * 2], y: numbers[i * 2 + 1] }))
  })
  return diamonds.map(node => {
    const box = flowOf(node), cx = box.x + box.width / 2, cy = box.y + box.height / 2
    // A line belongs to the diamond when it starts on its bounding box (the layout starts old lines inside it, new ones on a tip).
    const out = paths.filter(points => points.length > 1 && points[0].x >= box.x - 2 && points[0].x <= box.x + box.width + 2 &&
      points[0].y >= box.y - 2 && points[0].y <= box.y + box.height + 2 && !(points[0].y === cy && points[0].x === cx))
    return { label: node.innerText.slice(0, 40), out }
  })
})

const crosses = (a, b) => {
  const segments = points => points.slice(1).map((p, i) => [points[i], p])
  const touch = ([p, q], [r, s]) => {
    const horizontal = p.y === q.y, other = r.y === s.y
    if (horizontal === other) return horizontal ? p.y === r.y && Math.max(Math.min(p.x, q.x), Math.min(r.x, s.x)) < Math.min(Math.max(p.x, q.x), Math.max(r.x, s.x)) : p.x === r.x && Math.max(Math.min(p.y, q.y), Math.min(r.y, s.y)) < Math.min(Math.max(p.y, q.y), Math.max(r.y, s.y))
    const [h, v] = horizontal ? [[p, q], [r, s]] : [[r, s], [p, q]]
    return Math.min(h[0].x, h[1].x) < v[0].x && v[0].x < Math.max(h[0].x, h[1].x) && Math.min(v[0].y, v[1].y) < h[0].y && h[0].y < Math.max(v[0].y, v[1].y)
  }
  return segments(a).some(s => segments(b).some(t => touch(s, t)))
}

/** 'main' is the short Learn path; 'every' lists every call, which has decisions whose two outcomes both continue. */
async function check(detail, opensOn = 'learn') {
  const preferencesFile = join(home, 'preferences-' + detail + opensOn + '.json')
  await writeFile(preferencesFile, JSON.stringify({ ...defaults, preferences: { ...defaults.preferences, detail, opensOn }, onboarded: true, guessOffered: true }))
  const server = await openServer({ cwd: sample, sample, preferencesFile, userDir: join(home, 'user-' + detail + opensOn), port: 0, assets: await loadAssets() })
  try {
  const page = await browser.newPage({ viewport: { width: 1440, height: shots ? 1900 : 900 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  await page.getByRole('button', { name: /Explore Pabalu itself|Try the (bundled )?sample/i }).first().click()
  await page.getByRole('navigation', { name: 'Project navigation' }).getByRole('button', { name: /Reserve seat/ }).click({ timeout: 30000 })
  await page.waitForSelector('.react-flow__node', { timeout: 60000 })
  if (opensOn === 'design') await page.getByRole('button', { name: 'Design', exact: true }).first().click()
  await page.waitForTimeout(1200)
  if (shots) {
    await page.getByRole('region', { name: 'Feature flowchart' }).screenshot({ path: join(shots, 'reserve-seat-' + detail + '-' + opensOn + '.png') })
    // Each diamond with the lines under it, so the lines are readable at full size.
    const found = await page.locator('.react-flow__node:has(.node-card[data-shape=decision])').all()
    for (const [index, node] of found.entries()) {
      await node.scrollIntoViewIfNeeded().catch(() => {})
      const box = await node.boundingBox()
      if (!box || box.y + box.height + 200 > 1900 || box.y < 20) continue
      await page.screenshot({ path: join(shots, detail + '-' + opensOn + '-decision-' + (index + 1) + '.png'), fullPage: true, clip: { x: Math.max(0, box.x - 160), y: Math.max(0, box.y - 20), width: box.width + 320, height: box.height + 200 } })
    }
  }
  const diamonds = (await read(page)).filter(diamond => diamond.out.length)
  assert.ok(diamonds.length > 0, 'Reserve seat shows at least one decision with lines out of it')
  let branched = 0
  for (const { label, out } of diamonds) {
    for (const points of out) for (let i = 1; i < points.length; i++) {
      assert.ok(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y, label + ': every line segment is horizontal or vertical')
    }
    if (out.length < 2) continue
    branched++
    const starts = out.map(points => points[0].x + ',' + points[0].y)
    assert.equal(new Set(starts).size, out.length, label + ': each outcome leaves from its own point (' + starts.join(' | ') + ')')
    for (let a = 0; a < out.length; a++) for (let b = a + 1; b < out.length; b++) assert.equal(crosses(out[a], out[b]), false, label + ': two outcomes do not cross or overlap')
  }
  assert.ok(branched > 0, 'at least one decision has two outcomes')
  assert.deepEqual(errors, [])
  console.log('ok  ', detail + '/' + opensOn + ':', diamonds.length, 'decision(s), ' + branched + ' with two outcomes: separate exits, right angles, no crossings')
  } finally { await server.close() }
}

try {
  for (const [detail, opensOn] of [['main', 'learn'], ['every', 'learn'], ['every', 'design']]) await check(detail, opensOn)
  console.log('ALL PASSED')
} finally {
  await browser.close()
}
