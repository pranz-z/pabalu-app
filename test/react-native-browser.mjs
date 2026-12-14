// A React Native project in the app: screens on the map, the moves between them and what a tap does.
// Run after npm run build: node test/react-native-browser.mjs [screenshot folder]
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'

const files = {
  'package.json': JSON.stringify({ dependencies: { expo: '53', 'expo-router': '5', 'react-native': '0.79', firebase: '11' } }),
  'lib/db.ts': "import { getFirestore } from 'firebase/firestore'\nexport const db = getFirestore()\n",
  'app/index.tsx': `import { useEffect } from 'react'
import { Pressable, Text } from 'react-native'
import { router, Link } from 'expo-router'
import { addDoc, collection, getDocs } from 'firebase/firestore'
import { db } from '../lib/db'
export default function Home() {
  useEffect(() => { getDocs(collection(db, 'posts')) }, [])
  async function save() { await addDoc(collection(db, 'likes'), { at: 1 }); router.push('/done') }
  return <><Pressable onPress={save}><Text>Save</Text></Pressable><Link href="/done">Done</Link></>
}
`,
  'app/done.tsx': "import { Text } from 'react-native'\nexport default function Done() { return <Text>Done</Text> }\n",
}

const shots = process.argv[2] && resolve(process.argv[2])
const home = await mkdtemp(join(tmpdir(), 'pabalu-native-'))
const own = join(home, 'my-app')
let browser, server
try {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(own, path)), { recursive: true })
    await writeFile(join(own, path), text)
  }
  if (shots) await mkdir(shots, { recursive: true })
  server = await openServer({ cwd: home, sample: resolve('sample'), preferencesFile: join(home, 'preferences.json'), userDir: join(home, 'user'), assets: await loadAssets() })
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  const shot = async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }) }

  await page.getByRole('button', { name: 'Open a folder' }).click()
  await page.getByLabel('Local folder path').fill(own)
  await page.getByRole('button', { name: 'Open folder', exact: true }).click()
  await page.getByRole('button', { name: 'Walk me through' }).waitFor()
  const skip = page.getByRole('button', { name: 'Skip' })
  await skip.waitFor()
  await skip.click()
  await shot('1-map')
  // Learn: what a tap does, in screen words.
  await page.getByText('Someone taps Save. It creates a likes document. It can open /done.').waitFor()
  await shot('1-tap')
  await page.getByRole('button', { name: 'System' }).click()
  await page.waitForTimeout(1500)
  await page.getByText('1 screen · 2 features').waitFor()
  await page.getByText('Choose an area to see its screens').waitFor()
  await page.getByText('opens', { exact: true }).first().waitFor()
  await shot('2-system')

  // The screen itself: its features, and the screen it opens.
  await page.getByRole('button', { name: 'Walk me through' }).focus()
  await page.locator('.react-flow__node', { hasText: '1 screen · 2 features' }).dblclick()
  await page.locator('.react-flow__node', { hasText: 'Screen' }).first().waitFor()
  await page.waitForTimeout(1000)
  await shot('3-area')
  assert.deepEqual(errors, [])
  console.log('React Native walkthrough passed.')
} finally {
  await browser?.close()
  await server?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
