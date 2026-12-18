// A Swift project in the app: screens on the map, the moves between them and what a tap does.
// Run after npm run build: node test/flutter-browser.mjs [screenshot folder]
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'

const files = {
  'Package.swift': '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "MyApp")\n',
  'Sources/MyApp.swift': `import SwiftUI

@main
struct MyApp: App {
  var body: some Scene { WindowGroup { Home() } }
}
`,
  'Sources/Home.swift': `import SwiftUI
import FirebaseFirestore

struct Home: View {
  @State private var showDone = false

  var body: some View {
    Button("Save") { save() }
      .task { _ = try? await Firestore.firestore().collection("posts").getDocuments() }
      .sheet(isPresented: $showDone) { Done() }
  }

  func save() {
    Firestore.firestore().collection("likes").addDocument(data: ["at": 1])
    showDone = true
  }
}
`,
  'Sources/Done.swift': 'import SwiftUI\nstruct Done: View {\n  var body: some View { Text("Done") }\n}\n',
}

const shots = process.argv[2] && resolve(process.argv[2])
const home = await mkdtemp(join(tmpdir(), 'pabalu-swift-'))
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
  await page.getByText('Someone taps Save. It creates a likes document. It can open Done.').waitFor()
  await shot('1-tap')
  await page.getByRole('button', { name: 'System' }).click()
  await page.waitForTimeout(1500)
  await page.getByText('1 screen · 2 features').waitFor()
  await page.getByText('Choose an area to see its screens').waitFor()
  await page.getByText('opens', { exact: true }).first().waitFor()
  await shot('2-system')

  // The screen itself: its features, and the screen it opens.
  await page.locator('.react-flow__node', { hasText: '1 screen · 2 features' }).dblclick()
  await page.locator('.react-flow__node', { hasText: 'Screen' }).first().waitFor()
  await page.waitForTimeout(1000)
  await shot('3-area')
  assert.deepEqual(errors, [])
  console.log('Swift walkthrough passed.')
} finally {
  await browser?.close()
  await server?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
