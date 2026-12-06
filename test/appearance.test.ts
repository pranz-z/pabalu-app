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

test('the title bar ink matches the bar each material draws, so caption buttons stay visible', () => {
  for (const dark of [false, true]) {
    const scheme = dark ? 'dark' : 'light'
    for (const id of ['blueprint', 'system']) {
      const theme = activeTheme({ ...defaultAppearance, theme: id }, dark)
      expect(chromeInk(theme.material, theme.colors, scheme)).toBe(dark ? theme.colors.ink : theme.colors.surface)
    }
  }
})

test('the picker offers System, Monochrome light and dark, Blueprint only', () => {
  expect(builtInThemes.map(theme => theme.id)).toEqual(['mono-light', 'mono-dark', 'blueprint'])
})

test('a saved retired theme moves to Monochrome in the same scheme and keeps the other settings', async () => {
  const expected = { light: 'mono-light', paper: 'mono-light', rose: 'mono-light', dark: 'mono-dark', midnight: 'mono-dark', forest: 'mono-dark', parul: 'mono-dark', contrast: 'mono-dark', glass: 'system' }
  for (const [retired, kept] of Object.entries(expected)) {
    expect(parseAppearance({ ...defaultAppearance, theme: retired, size: 17 })).toEqual({ ...defaultAppearance, theme: kept, size: 17 })
  }
  const file = join(fixture({ 'appearance.json': JSON.stringify({ ...defaultAppearance, theme: 'midnight', density: 'compact' }) }), 'preferences.json')
  expect(await appearanceStore(file).read()).toMatchObject({ theme: 'mono-dark', density: 'compact' })
  expect(parseAppearance({ ...defaultAppearance, theme: 'toString' })).toBeUndefined()
})

test('a custom copy made from Glass keeps its colours and drops the frosted effect, other effects stay rejected', () => {
  const custom = { id: 'custom-frost', name: 'My Glass', colors: builtInThemes[0].colors, material: 'glass' }
  const setup = { ...defaultAppearance, theme: custom.id, custom: [custom] }
  expect(parseAppearance(setup)?.custom[0]).toEqual({ id: 'custom-frost', name: 'My Glass', colors: builtInThemes[0].colors })
  expect(parseAppearance({ ...setup, custom: [{ ...custom, material: 'blur(10px)' }] })).toBeUndefined()
})
