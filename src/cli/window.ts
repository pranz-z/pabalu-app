import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { preferencesPath } from '../store/preferences.js'

// Chrome first: a new Edge profile greets people with a "Sync your profile" popup. Edge gets --disable-sync for that.
// Brave is left out: a new Brave profile opens with an analytics notice.
export function windowCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((root): root is string => !!root)
    return [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]
      .flatMap(parts => roots.map(root => join(root, ...parts)))
  }
  if (platform === 'darwin') {
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
  }
  return ['/usr/bin/google-chrome', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser']
}

export function windowArguments(url: string, profile: string) {
  return ['--app=' + url, '--user-data-dir=' + profile, '--window-size=1360,880', '--no-first-run', '--disable-sync', '--no-default-browser-check', '--disable-background-mode']
}

/**
 * Opens Pabalu in its own window with no tabs or address bar, using an installed Chromium browser and a
 * profile of its own. Returns false when there is none, so the caller can fall back to the default browser.
 * Detached, because two Pabalus share that browser process and the first to quit must not close the other's
 * window. Closing is detected by the page's connection, see server/presence.ts.
 */
export function openWindow(url: string): boolean {
  const program = windowCandidates(process.platform, process.env).find(path => existsSync(path))
  if (!program) return false
  const child = spawn(program, windowArguments(url, join(dirname(preferencesPath()), 'window', basename(program, '.exe'))), { shell: false, detached: true, stdio: 'ignore' })
  child.on('error', () => console.error('The app window could not open. Open the printed URL in your browser.'))
  child.unref()
  return true
}
