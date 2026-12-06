import { expect, test } from 'vitest'
import { brandGradient, brandGradientStops, blueprintTokens } from '../src/shared/blueprint.js'
import { brandIcon, constellationSvg } from '../src/shared/brand.js'

test('the Blueprint Glow gradient matches the spec in both schemes', () => {
  expect(brandGradient('light')).toBe('linear-gradient(135deg, #1d3fd1 0%, #4f7bff 40%, #7fd3f0 72%, #ff9a7a 100%)')
  expect(brandGradient('dark')).toBe('linear-gradient(135deg, #6f8fff 0%, #8fb4ff 40%, #7fd3f0 72%, #ffb08f 100%)')
})

test('Blueprint tokens are unchanged by the brand layer', () => {
  expect(blueprintTokens.light.accent).toBe('#1d3fd1')
  expect(blueprintTokens.light.redline).toBe('#c2361a')
  expect(brandGradientStops.light[0]).toBe(blueprintTokens.light.accent)
})

test('the Constellation mark carries the night gradient on a navy tile for the favicon', () => {
  const svg = decodeURIComponent(brandIcon.split(',')[1])
  expect(svg).toContain('#0d2150')
  for (const color of brandGradientStops.dark) expect(svg).toContain(color)
  expect(constellationSvg('light')).not.toContain('<rect')
})
