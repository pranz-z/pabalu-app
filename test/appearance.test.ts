import { expect, test } from 'vitest'
import { builtInThemes, contrast, contrastProblems, defaultAppearance, layoutPresets, parseAppearance, safeColors } from '../src/shared/appearance.js'
import { inspectFolder } from '../src/server/apps.js'
import { parseArgs } from '../src/cli/args.js'
import { windowArguments, windowCandidates } from '../src/cli/window.js'
import { appearanceStore } from '../src/store/appearance.js'
import { fixture } from './fixture.js'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { presence } from '../src/server/presence.js'

test.each(builtInThemes.map(theme => [theme.name, theme] as const))('%s is readable', (_, theme) => {
  expect(contrastProblems(theme.colors)).toEqual([])
  expect(safeColors(theme.colors)).toEqual(theme.colors)
})

test('every layout preset and the default are valid', () => {
  for (const { layout } of layoutPresets) expect(parseAppearance({ ...defaultAppearance, layout })).toBeDefined()
  expect(parseAppearance(defaultAppearance)).toEqual(defaultAppearance)
})

test('a shared setup cannot carry CSS, bad ranges or unknown values', () => {
  const colors = builtInThemes[0].colors
  const custom = (patch: object) => ({ ...defaultAppearance, custom: [{ id: 'custom-a', name: 'Mine', colors: { ...colors, ...patch } }] })
  expect(parseAppearance(custom({}))).toBeDefined()
  for (const bad of [
    custom({ ink: 'url(https://example.com/x)' }), custom({ ink: 'red;}body{display:none' }), custom({ ink: '#fff' }),
    { ...defaultAppearance, font: 'x; color: red' }, { ...defaultAppearance, size: 400 }, { ...defaultAppearance, theme: 'missing' },
    { ...defaultAppearance, layout: { ...defaultAppearance.layout, order: ['story'] } },
    { ...defaultAppearance, layout: { ...defaultAppearance.layout, nav: '__proto__' } },
  ]) expect(parseAppearance(bad)).toBeUndefined()
})

test('a theme cannot make unknowns invisible', () => {
  for (const color of ['#ffffff', '#000000', '#777777', '#006763', '#ffc53d']) {
    const safe = safeColors({ ...builtInThemes[0].colors, surface: color, warning: color, 'warning-bg': color })
    expect(contrast(safe.warning, safe['warning-bg'])).toBeGreaterThanOrEqual(3)
    expect(contrast(safe.warning, safe.surface)).toBeGreaterThanOrEqual(3)
  }
})

test('appearance persists and a damaged file falls back to the default', async () => {
  const root = fixture({ 'appearance.json': '{broken' })
  const file = join(root, 'preferences.json')
  expect(await appearanceStore(file).read()).toEqual(defaultAppearance)
  await appearanceStore(file).write({ ...defaultAppearance, theme: 'parul', size: 16 })
  expect(await appearanceStore(file).read()).toMatchObject({ theme: 'parul', size: 16 })
})

test('a repo that only contains apps points at them', () => {
  expect(inspectFolder(['src/index.ts', 'package.json', 'sample/app/page.tsx', 'sample/prisma/schema.prisma']))
    .toEqual({ supported: false, apps: ['sample'] })
  expect(inspectFolder(['apps/web/src/app/layout.tsx', 'apps/admin/app/(staff)/users/page.tsx', 'apps/web/prisma/schema/user.prisma']))
    .toEqual({ supported: false, apps: ['apps/admin', 'apps/web'] })
  expect(inspectFolder(['notes/readme.ts'])).toEqual({ supported: false, apps: [] })
})

test('an app at the top is supported', () => {
  for (const file of ['app/page.tsx', 'src/app/api/app/route.ts', 'prisma/schema.prisma']) expect(inspectFolder([file])).toEqual({ supported: true, apps: [] })
  expect(inspectFolder([], ['db/main.prisma']).supported).toBe(true)
})

test('opens as a window unless a browser tab is requested', () => {
  expect(parseArgs([])).toMatchObject({ browser: false, open: true })
  expect(parseArgs(['--browser'])).toMatchObject({ browser: true })
  expect(windowArguments('http://127.0.0.1:1/#token=a', 'profile')).toContain('--app=http://127.0.0.1:1/#token=a')
  expect(windowArguments('http://127.0.0.1:1/', 'profile')).toContain('--disable-sync')
  expect(windowCandidates('win32', { ProgramFiles: 'C:/Program Files' })[0]).toMatch(/chrome\.exe$/)
})

test('quits after the last page leaves, but not on a reload', async () => {
  const page = () => Object.assign(new EventEmitter(), { writeHead() {}, write() {}, end() {} }) as unknown as ServerResponse
  let gone = 0
  const pages = presence(() => { gone++ }, 40)
  const first = page()
  pages.hold(first)
  first.emit('close')
  const reloaded = page()
  pages.hold(reloaded)
  await new Promise(resolve => setTimeout(resolve, 90))
  expect(gone).toBe(0)
  reloaded.emit('close')
  await new Promise(resolve => setTimeout(resolve, 90))
  expect(gone).toBe(1)
  pages.close()
})
