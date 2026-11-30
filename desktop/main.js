// Desktop shell. All product logic stays in the core: this adds a window, native dialogs and a menu.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, session, shell } from 'electron'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAssets } from '../dist/server/html.js'
import { openServer } from '../dist/server/index.js'
import { activeTheme, defaultAppearance } from '../dist/shared/appearance.js'
import { initProject } from '../dist/cli/init.js'
import { preferencesPath } from '../dist/store/preferences.js'
import { projectLibrary } from '../dist/store/library.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const sample = fileURLToPath(new URL('../sample/', import.meta.url))
const maxRecent = 8
const integratedTitleBar = process.platform === 'win32'

// Lets tests run beside an installed copy without sharing its data or its single-instance lock.
if (process.env.PABALU_DESKTOP_DATA) app.setPath('userData', resolve(process.env.PABALU_DESKTOP_DATA))
app.setAppUserModelId('io.github.pranz-z.pabalu')

let window
let server
let quitting = false
let state = { recent: [], width: 1360, height: 880, maximized: false }
const stateFile = () => join(app.getPath('userData'), 'desktop.json')

function loadState() {
  try {
    const saved = JSON.parse(readFileSync(stateFile(), 'utf8'))
    if (Array.isArray(saved.recent)) state.recent = saved.recent.filter(item => typeof item === 'string').slice(0, maxRecent)
    for (const key of ['width', 'height']) if (Number.isInteger(saved[key]) && saved[key] >= 400 && saved[key] <= 10_000) state[key] = saved[key]
    state.maximized = saved.maximized === true
  } catch { /* first run, or a damaged file: use the defaults */ }
}

function saveState() {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(stateFile(), JSON.stringify(state))
  } catch { /* remembering the window is a convenience */ }
}

function isFolder(path) {
  try { return statSync(path).isDirectory() } catch { return false }
}

function folderArgument(argv, cwd) {
  for (const arg of argv) {
    if (arg.startsWith('-') || /^[\\/]{2}/.test(arg)) continue
    const path = resolve(cwd, arg)
    if (isFolder(path)) return path
  }
}

const launchArguments = () => process.argv.slice(app.isPackaged ? 1 : 2)

function remember(path) {
  state.recent = [path, ...state.recent.filter(item => item.toLowerCase() !== path.toLowerCase())].slice(0, maxRecent)
  saveState()
  buildMenu()
}

function openFolder(path) {
  if (!window || !path) return
  if (!isFolder(path)) {
    dialog.showErrorBox('Folder not found', path + '\n\nIt may have been moved or deleted.')
    state.recent = state.recent.filter(item => item !== path)
    saveState()
    buildMenu()
    return
  }
  remember(path)
  window.webContents.send('pabalu:open-project', { choice: 'path', path })
}

async function chooseFolder(title = 'Open a project') {
  if (!window) return
  const result = await dialog.showOpenDialog(window, { title, defaultPath: state.recent[0] ?? app.getPath('documents'), properties: ['openDirectory'] })
  return result.canceled ? undefined : result.filePaths[0]
}

async function connectAgent(projectId) {
  const project = typeof projectId === 'string' ? await projectLibrary(preferencesPath()).get(projectId) : undefined
  const folder = project?.source.kind === 'folder' && isFolder(project.source.path)
    ? project.source.path : await chooseFolder('Choose a project for the MCP server')
  if (!folder || !window) return
  const lines = []
  let confirmed
  try {
    await initProject(folder, false, line => lines.push(line), async () => {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', title: 'Connect an AI agent', buttons: ['Write these files', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
        message: 'Add Pabalu to ' + basename(folder) + '?', detail: lines.join('\n\n'),
      })
      confirmed = response === 0
      return confirmed
    })
  } catch (error) {
    dialog.showErrorBox('Could not connect the agent', error instanceof Error ? error.message : String(error))
    return
  }
  if (confirmed === false || !window) return
  await dialog.showMessageBox(window, {
    type: 'info', title: 'Connect an AI agent', message: confirmed ? 'Your agent can now use Pabalu.' : 'This project is already connected.',
    detail: 'Reload your agent in that folder, then say "apply my design changes", or ask it to explain the project with Pabalu.',
  })
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '&File', submenu: [
      { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: async () => openFolder(await chooseFolder()) },
      { label: 'Open Recent', enabled: state.recent.length > 0, submenu: [
        ...state.recent.map(path => ({ label: path.replaceAll('&', '&&'), click: () => openFolder(path) })),
        { type: 'separator' },
        { label: 'Clear Recent', click: () => { state.recent = []; saveState(); buildMenu() } },
      ] },
      { label: 'Explore Pabalu', click: () => window?.webContents.send('pabalu:open-project', { choice: 'sample' }) },
      { type: 'separator' },
      { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: '&View', submenu: [
      { role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { label: '&Help', submenu: [
      { label: 'About Pabalu', click: () => void dialog.showMessageBox(window, {
        title: 'About Pabalu', message: 'Pabalu ' + app.getVersion(),
        detail: 'Kapampangan for "let them know".\n\nKnow what your AI built. Let it know what to change.\n\nReads Next.js App Router projects that use Prisma or Supabase.\n\nCopyright 2026 Franz Michael Cayanan (pranz-z)\nApache License 2.0',
      }) },
    ] },
  ]))
  if (integratedTitleBar) window?.setMenuBarVisibility(false)
}

async function start() {
  loadState()
  buildMenu()
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === 'clipboard-sanitized-write'))
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write')

  const path = folderArgument(launchArguments(), process.cwd())
  server = await openServer({ cwd: app.getPath('documents'), sample, selfSample: fileURLToPath(new URL('../dist/examples/Pabalu/', import.meta.url)), path, port: 0, assets: await loadAssets() })
  if (path) remember(path)

  window = new BrowserWindow({
    width: state.width, height: state.height, minWidth: 360, minHeight: 480, show: false, title: 'Pabalu',
    ...(integratedTitleBar && { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#f4f4f4', height: 48 } }),
    icon: join(here, process.platform === 'win32' ? 'blueprint.ico' : 'icon.png'), backgroundColor: activeTheme(defaultAppearance, nativeTheme.shouldUseDarkColors).colors.surface,
    webPreferences: {
      preload: join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      webviewTag: false, devTools: !app.isPackaged,
      spellcheck: false, // Chromium would download dictionaries, and Pabalu works offline
    },
  })
  if (integratedTitleBar) window.setMenuBarVisibility(false)
  if (process.platform === 'win32') window.setAppDetails({
    appId: 'io.github.pranz-z.pabalu', appIconPath: join(here, 'blueprint.ico'), appIconIndex: 0,
    relaunchCommand: '"' + process.execPath + '"', relaunchDisplayName: 'Pabalu',
  })
  const contents = window.webContents
  const { origin } = server
  const fromApp = event => event.senderFrame === contents.mainFrame && new URL(event.senderFrame.url).origin === origin

  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://github.com/')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  const stayHome = (event, url) => { if (new URL(url).origin !== origin) event.preventDefault() }
  contents.on('will-navigate', stayHome)
  contents.on('will-redirect', stayHome)

  ipcMain.handle('pabalu:choose-folder', async event => {
    if (!fromApp(event)) return undefined
    const folder = await chooseFolder()
    if (folder) remember(folder)
    return folder
  })

  let connecting
  ipcMain.handle('pabalu:connect-agent', (event, projectId) => {
    if (!fromApp(event)) return
    connecting ??= connectAgent(projectId).finally(() => { connecting = undefined })
    return connecting
  })
  if (integratedTitleBar) {
    ipcMain.on('pabalu:caption-ink', (event, color) => {
      if (fromApp(event) && typeof color === 'string' && /^#[\da-f]{6}$/i.test(color)) window.setTitleBarOverlay({ symbolColor: color })
    })
    ipcMain.handle('pabalu:app-menu', (event, x, y) => {
      if (!fromApp(event) || !Number.isFinite(x) || !Number.isFinite(y)) return
      const menu = Menu.getApplicationMenu()
      if (!menu) return
      const zoom = contents.getZoomFactor()
      const [width, height] = window.getContentSize()
      return new Promise(done => menu.popup({ window,
        x: Math.round(Math.max(0, Math.min(width, x * zoom))),
        y: Math.round(Math.max(0, Math.min(height, y * zoom))), callback: () => done() }))
    })
  }

  window.once('ready-to-show', () => {
    if (state.maximized) window.maximize()
    window.show()
  })
  window.on('close', () => {
    state.maximized = window.isMaximized()
    const { width, height } = window.getNormalBounds()
    Object.assign(state, { width, height })
    saveState()
  })
  window.on('closed', () => { window = undefined })
  await window.loadURL(server.url)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv, cwd) => {
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
    const path = folderArgument(argv.slice(app.isPackaged ? 1 : 2), cwd)
    if (path) openFolder(path)
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', event => {
    if (quitting || !server) return
    event.preventDefault()
    quitting = true
    // A long scan must not keep the app alive after its window is gone.
    void Promise.race([server.close(), new Promise(done => setTimeout(done, 3000))]).finally(() => app.exit(0))
  })
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('Pabalu could not start', error instanceof Error ? error.message : String(error))
    app.exit(1)
  })
}
