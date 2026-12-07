import type { CSSProperties } from 'react'
import { blueprintTheme, brandGradient, brandGradientStops } from '../src/shared/blueprint.js'
import { colorKeys, safeColors, type Theme } from '../src/shared/appearance.js'

/** The Library is drawn on drafting paper in Blueprint, whatever the system scheme: the day tokens, set on the screen only. Other themes are left alone. */
export function libraryDay(theme: Theme): { style: CSSProperties; ink: string } | undefined {
  if (theme.material !== 'blueprint') return
  const colors = safeColors(blueprintTheme('light').colors)
  const style: Record<string, string> = { colorScheme: 'light', '--brand-gradient': brandGradient('light') }
  for (const key of colorKeys) style['--' + key] = colors[key]
  brandGradientStops.light.forEach((color, index) => { style['--brand-' + (index + 1)] = color })
  return { style: style as CSSProperties, ink: colors.ink }
}
