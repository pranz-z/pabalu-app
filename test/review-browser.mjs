import assert from 'node:assert/strict'
import { mkdtemp,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { openServer } from '../dist/server/index.js'
import { loadAssets } from '../dist/server/html.js'
import { defaults } from '../dist/shared/preferences.js'

const home = await mkdtemp(join(tmpdir(),'pabalu-review-'))
const sample = resolve('sample'), preferencesFile = join(home,'preferences.json')
let browser, server
try {
  await writeFile(preferencesFile,JSON.stringify({...defaults,onboarded:true,guessOffered:true}))
  server = await openServer({cwd:sample,path:sample,sample,preferencesFile,userDir:join(home,'user'),assets:await loadAssets()})
  browser = await chromium.launch({channel:'chrome'})
  const page = await browser.newPage({viewport:{width:1440,height:900}})
  const review = page.getByRole('navigation',{name:'Project navigation'}).getByRole('button',{name:/^Review/})
  await page.goto(server.url)
  await review.click({timeout:5000})
  const row = page.locator('article').filter({hasText:'Check sign-in before writing Booking'}).first()
  await row.getByRole('button',{name:'Open',exact:true}).first().click()
  await page.getByRole('heading',{name:'Update contact',exact:true}).first().waitFor()
  await review.click()
  await row.getByLabel('Optional note').fill('Reviewed by owner')
  await row.getByRole('button',{name:'Accept',exact:true}).click()
  await page.getByText('Reviewed by owner',{exact:true}).waitFor({state:'attached'})
  const rescan=page.waitForResponse(r=>r.url().includes('/rescan') && r.ok())
  await page.getByRole('button',{name:'Rescan',exact:true}).first().click()
  await rescan
  await page.reload()
  await review.click()
  await page.getByText(/^Accepted \(/).click()
  assert.ok(await page.getByText('Reviewed by owner',{exact:true}).isVisible())
  console.log('Review evidence opened and Accepted note survived rescan and reload.')
} finally {
  await browser?.close()
  await server?.close()
  await rm(home,{recursive:true,force:true})
}
