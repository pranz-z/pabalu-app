import { expect, test } from 'vitest'
import { activeTheme, builtInThemes, chromeInk, contrast, contrastProblems, defaultAppearance, layoutPresets, parseAppearance, safeColors } from '../src/shared/appearance.js'
import { blueprintInks, blueprintTokens } from '../src/shared/blueprint.js'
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

test('Match system uses neutral inks, surfaces and evidence colors in light and dark', () => {
  for (const dark of [false, true]) {
    const theme = activeTheme({ ...defaultAppearance, theme:'system' }, dark)
    expect(theme.name).toBe(dark ? 'Monochrome dark' : 'Monochrome light')
    for (const color of Object.values(theme.colors)) expect(color).toMatch(/^#([a-f0-9]{2})\1\1$/i)
    expect(contrastProblems(theme.colors)).toEqual([])
  }
  expect(activeTheme({ ...defaultAppearance, theme: 'mono-light' }, true).name).toBe('Monochrome light')
  expect(activeTheme({ ...defaultAppearance, theme: 'mono-dark' }, false).name).toBe('Monochrome dark')
})

test('Glass follows the system with readable palettes and survives a settings round trip', async () => {
  const glass = { ...defaultAppearance, theme: 'glass' }
  const store = appearanceStore(join(fixture({}), 'preferences.json'))
  await store.write(glass)
  expect(await store.read()).toEqual(glass)
  const light = activeTheme(glass, false), dark = activeTheme(glass, true)
  for (const theme of [light, dark]) {
    expect(theme).toMatchObject({ id: 'glass', name: 'Glass', material: 'glass' })
    expect(contrastProblems(theme.colors)).toEqual([])
  }
  expect(contrast(light.colors.surface, dark.colors.surface)).toBeGreaterThan(7)
})

test('the title bar ink matches the bar each material draws, so caption buttons stay visible', () => {
  for (const dark of [false, true]) {
    const scheme = dark ? 'dark' : 'light'
    const glass = activeTheme({ ...defaultAppearance, theme: 'glass' }, dark)
    // Liquid Glass draws a light bar in light mode and a deep one in dark: the bar text is the theme ink in both.
    expect(chromeInk(glass.material, glass.colors, scheme)).toBe(glass.colors.ink)
    for (const id of ['blueprint', 'system']) {
      const theme = activeTheme({ ...defaultAppearance, theme: id }, dark)
      expect(chromeInk(theme.material, theme.colors, scheme)).toBe(dark ? theme.colors.ink : theme.colors.surface)
    }
  }
})

test('the picker offers System, Monochrome light and dark, Blueprint and Glass only', () => {
  expect(builtInThemes.map(theme => theme.id)).toEqual(['mono-light', 'mono-dark', 'blueprint', 'glass'])
})

test('a saved retired theme moves to Monochrome in the same scheme and keeps the other settings', async () => {
  const expected = { light: 'mono-light', paper: 'mono-light', rose: 'mono-light', dark: 'mono-dark', midnight: 'mono-dark', forest: 'mono-dark', parul: 'mono-dark', contrast: 'mono-dark' }
  for (const [retired, kept] of Object.entries(expected)) {
    expect(parseAppearance({ ...defaultAppearance, theme: retired, size: 17 })).toEqual({ ...defaultAppearance, theme: kept, size: 17 })
  }
  const file = join(fixture({ 'appearance.json': JSON.stringify({ ...defaultAppearance, theme: 'midnight', density: 'compact' }) }), 'preferences.json')
  expect(await appearanceStore(file).read()).toMatchObject({ theme: 'mono-dark', density: 'compact' })
  expect(parseAppearance({ ...defaultAppearance, theme: 'toString' })).toBeUndefined()
})

test('custom Glass copies retain their material and only accept the known effect', () => {
  const custom = { id: 'custom-frost', name: 'My Glass', colors: builtInThemes[0].colors, material: 'glass' }
  const setup = { ...defaultAppearance, theme: custom.id, custom: [custom] }
  expect(parseAppearance(setup)).toEqual(setup)
  expect(parseAppearance({ ...setup, custom: [{ ...custom, material: 'blur(10px)' }] })).toBeUndefined()
})

test('Blueprint uses the approved paper and ink in both schemes and round-trips its selection', async () => {
  const setup = { ...defaultAppearance, theme: 'blueprint' }
  const store = appearanceStore(join(fixture({}), 'preferences.json'))
  await store.write(setup)
  expect(await store.read()).toEqual(setup)
  const day = activeTheme(setup, false), night = activeTheme(setup, true)
  expect(day.colors).toMatchObject({ canvas: '#f4f1e8', panel: '#fffdf8', grid: '#e0d9c7', ink: '#121c33', muted: '#4f5a74', accent: '#1d3fd1', warning: '#8a5a00' })
  expect(night.colors).toMatchObject({ canvas: '#0d2150', panel: '#132b63', ink: '#eef3ff', muted: '#a9b8dc', accent: '#cfe0ff', warning: '#ffd27a' })
  for (const theme of [day, night]) {
    expect(theme).toMatchObject({ id: 'blueprint', name: 'Blueprint', material: 'blueprint' })
    expect(contrastProblems(theme.colors)).toEqual([])
    const copy = { ...theme, id: 'custom-drawing', name: 'My Blueprint' }
    const saved = { ...setup, theme: copy.id, custom: [copy] }
    expect(parseAppearance(saved)).toEqual(saved)
  }
})

test('Blueprint evidence matches the site moodboard and stays readable on canvas and panel', () => {
  expect(blueprintTokens.light).toMatchObject({ redline: '#c2361a', read: '#0b6f8f', write: '#a8470f', plan: '#5a6984', conflict: '#b3202b' })
  expect(blueprintTokens.dark).toMatchObject({ redline: '#ff9a7a', read: '#7fd3f0', write: '#ffb27a', plan: '#a9b8dc', conflict: '#ff8f96' })
  for (const t of Object.values(blueprintTokens)) {
    for (const role of [...blueprintInks, 'unknown'] as const) {
      expect(contrast(t[role], t.paper)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t[role], t.panel)).toBeGreaterThanOrEqual(4.5)
    }
  }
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
  await appearanceStore(file).write({ ...defaultAppearance, theme: 'mono-dark', size: 16 })
  expect(await appearanceStore(file).read()).toMatchObject({ theme: 'mono-dark', size: 16 })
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
test('new profiles start in Blueprint and an explicit appearance survives reopening',async()=>{
  const path=join(fixture({}),'preferences.json')
  const store=appearanceStore(path)
  const first=await store.read()
  expect(first.theme).toBe('blueprint')
  expect(activeTheme(first,false).colors.canvas).toBe('#f4f1e8')
  expect(activeTheme(first,true).colors.canvas).toBe('#0d2150')
  await store.write({...first,theme:'mono-light'})
  expect((await appearanceStore(path).read()).theme).toBe('mono-light')
})
