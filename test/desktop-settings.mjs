// Run against local Electron, or pass the path to a packaged Pabalu.exe.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium, _electron } from 'playwright-core'
import { defaults } from '../dist/shared/preferences.js'

const home = await realpath(await mkdtemp(join(tmpdir(), 'pabalu-window-')))
const project = join(home, 'Workshop Sample'), preferences = join(home, 'preferences.json')
const executable = resolve(process.argv[2] || 'desktop/node_modules/electron/dist/electron.exe')
const pictures = process.argv[3] && resolve(process.argv[3])
const run = promisify(execFile)
try {
  const framework = join(process.env.WINDIR, 'Microsoft.NET', process.arch === 'ia32' ? 'Framework' : 'Framework64', 'v4.0.30319')
  const helper = join(home, 'DesktopDialog.exe')
  const references = ['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(name => '/reference:' + join(framework, 'WPF', name + '.dll'))
  await run(join(framework, 'csc.exe'), ['/nologo', '/out:' + helper, ...references, resolve('test/DesktopDialog.cs')], { windowsHide: true })
  await cp(resolve('sample'), project, { recursive: true, filter: path => !/[\\/](node_modules|\.next|\.git|\.pabalu)([\\/]|$)/.test(path) })
  await writeFile(preferences, JSON.stringify({ ...defaults, onboarded: true, guessOffered: true }))
  if (pictures) await mkdir(pictures, { recursive: true })
  for (const local of [false, true]) {
    const profile = join(home, local ? 'workspace' : 'library')
    const child = spawn(executable, [...(process.argv[2] ? [] : [resolve('desktop/main.js')]), '--remote-debugging-port=0',
      '--disable-background-networking', ...(local ? [project] : [])], {
      stdio: 'ignore', cwd: home, env: { ...process.env,
        PABALU_DESKTOP_DATA: profile, PABALU_PREFERENCES: preferences, PABALU_USER_DIR: join(home, 'state') },
    })
    const exited = new Promise((done, fail) => { child.once('exit', done); child.once('error', fail) })
    let browser
    try {
      let port
      for (let i = 0; i < 120 && !port && child.exitCode === null; i++) {
        port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0]
        if (!port) await delay(100)
      }
      assert.ok(port, 'Pabalu did not start')
      browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
      const processInfo = await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo')
      const pid = processInfo.processInfo.find(process => process.type === 'browser').id
      const context = browser.contexts()[0], page = context.pages()[0] ?? await context.waitForEvent('page')
      page.setDefaultTimeout(7000)
      const button = name => page.getByRole('button', { name, exact: true })
      const dialog = (title, action) => run(helper, [String(pid), title, action], { windowsHide: true, timeout: 20000 })
      await button('Settings').waitFor({ timeout: 20000 })
      assert.equal(await page.evaluate(() => navigator.windowControlsOverlay?.visible ?? false), true, 'native captions must share the app toolbar')
      await button('Pabalu menu').waitFor()
      assert.equal(await button('Pabalu menu').getAttribute('aria-expanded'), 'false')
      const available = await page.evaluate(() => navigator.windowControlsOverlay.getTitlebarAreaRect().right)
      const settings = await button('Settings').boundingBox()
      assert.ok(settings.x + settings.width <= available, 'Settings must clear the native caption buttons')
      const height = await page.evaluate(() => innerHeight)
      await page.keyboard.press('Alt')
      assert.equal(await page.evaluate(() => innerHeight), height, 'Alt must not reveal a separate menu row')
      if (!local) {
        await button('Open a folder').click()
        await dialog('Open a project', 'Cancel')
      } else {
        if (pictures) await page.screenshot({ path: join(pictures, 'project-settings.png') })
        await button('Pabalu menu').focus()
        await page.keyboard.press('Enter')
        await page.getByRole('button', { name: 'Pabalu menu', expanded: true }).waitFor()
      }
    } finally {
      await browser?.close()
      child.kill()
      await exited
    }
  }
  console.log('Windows title bar, caption clearance, real folder dialogs and the Pabalu menu verified.')
  if (!process.argv[2]) {
    // CDP keyboard events bypass native accelerators. Send input through Electron itself.
    const app = await _electron.launch({ executablePath: executable, cwd: home,
      args: [resolve('desktop/main.js'), '--disable-background-networking'], env: { ...process.env,
        PABALU_DESKTOP_DATA: join(home, 'menu'), PABALU_PREFERENCES: preferences, PABALU_USER_DIR: join(home, 'state') } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor()
      const menu = page.getByRole('button', { name: 'Pabalu menu', exact: true })
      await menu.waitFor()
      await app.evaluate(({ Menu }) => {
        globalThis.openedNativeMenu = new Promise(done => Menu.getApplicationMenu().once('menu-will-show', () =>
          done(Menu.getApplicationMenu().items.map(item => item.label.replace('&', '')))))
      })
      await menu.click()
      assert.deepEqual(await app.evaluate(() => Promise.race([
        globalThis.openedNativeMenu, new Promise(done => setTimeout(() => done([]), 3500)),
      ])), ['File', 'Edit', 'View', 'Help'])
      await app.evaluate(({ Menu, BrowserWindow }) => Menu.getApplicationMenu().closePopup(BrowserWindow.getAllWindows()[0]))
      await page.getByRole('button', { name: 'Pabalu menu', expanded: false }).waitFor()
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        window.focus()
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Alt' })
        window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Alt' })
      })
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMenuBarVisible()), false)
      await app.evaluate(({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents
        contents.sendInputEvent({ type: 'keyDown', keyCode: 'O', modifiers: ['control'] })
        contents.sendInputEvent({ type: 'keyUp', keyCode: 'O', modifiers: ['control'] })
      })
      const mainPid = await app.evaluate(() => process.pid)
      await run(helper, [String(mainPid), 'Open a project', 'Cancel'], { windowsHide: true, timeout: 20000 })
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(600, 690))
      await page.locator('.window-caption:visible').waitFor()
      assert.equal(await menu.count(), 1)
      const bounds = await menu.boundingBox()
      const right = await page.evaluate(() => navigator.windowControlsOverlay.getTitlebarAreaRect().right)
      assert.ok(bounds.x + bounds.width <= right)
      const caption = name => run(helper, [String(mainPid), 'Pabalu', name], { windowsHide: true, timeout: 20000 })
      await caption('Maximize')
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()), true)
      await caption('Restore')
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()), false)
      await caption('Minimize')
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), true)
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
      console.log('Real native menu, Ctrl+O, Alt, compact caption, maximize, restore and minimize verified.')
    } finally { await app.close() }
  }
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
