// Appearance is data only: every value is a validated enum, number or hex color, so a shared setup can't inject CSS.
import { blueprintTheme } from './blueprint.js'

export const colorKeys = ['surface', 'canvas', 'panel', 'ink', 'muted', 'border', 'grid', 'wire', 'accent', 'on-accent', 'selected', 'warning', 'warning-bg'] as const
export type ColorKey = typeof colorKeys[number]
export type Colors = Record<ColorKey, string>

export const colorNames: Record<ColorKey, string> = {
  surface: 'Background', canvas: 'Diagram background', panel: 'Panels', ink: 'Text', muted: 'Secondary text',
  border: 'Borders', grid: 'Diagram dots', wire: 'Arrows and boxes', accent: 'Accent', 'on-accent': 'Text on accent',
  selected: 'Selection', warning: 'Unknown and warning text', 'warning-bg': 'Unknown and warning background',
}

export interface Theme { id: string; name: string; colors: Colors; material?: 'glass' | 'blueprint' }

function theme(id: string, name: string, values: string, material?: Theme['material']): Theme {
  const list = values.split(' ')
  return { id, name, colors: Object.fromEntries(colorKeys.map((key, index) => [key, list[index]])) as Colors, ...(material && { material }) }
}

// Values follow colorKeys order.
const monoLight = theme('mono-light', 'Monochrome light', '#ffffff #f7f7f7 #eeeeee #222222 #555555 #bdbdbd #cecece #606060 #262626 #ffffff #dedede #424242 #eeeeee')
const monoDark = theme('mono-dark', 'Monochrome dark', '#202020 #151515 #292929 #f0f0f0 #b4b4b4 #595959 #393939 #a6a6a6 #ededed #171717 #393939 #e0e0e0 #363636')
const glassLight = theme('glass', 'Glass', '#f9fcff #eaf1f8 #dbe6f0 #172937 #435a6c #a4b5c5 #b4c5d5 #526c80 #225674 #ffffff #cce3f3 #6c4513 #fff0d5', 'glass')
const glassDark = theme('glass', 'Glass', '#172432 #101a25 #243443 #eaf3fa #b6cbd9 #576c7e #354959 #98b3c7 #b2ddf8 #102638 #304d63 #ffd899 #40311e', 'glass')
const blueprintLight = blueprintTheme('light'), blueprintDark = blueprintTheme('dark')
export const builtInThemes: readonly Theme[] = [
  monoLight, monoDark, blueprintLight, glassLight,
  theme('light', 'Graphite light', '#ffffff #f7faf7 #f1f5f1 #192e2b #4b625c #c5d2cb #c2d0c8 #506b60 #00695e #ffffff #ddf2e9 #854c00 #fff2da'),
  theme('dark', 'Graphite dark', '#1e2425 #181e1f #252d2e #eef3f3 #becaca #657477 #3e4d4e #aabcbc #8ce3d6 #142322 #263e3c #ffd295 #392d1b'),
  theme('midnight', 'Midnight', '#11172a #0b1020 #192139 #e8ecf8 #aab4cf #4b5878 #27314d #8e9dc4 #8fb6ff #0b1020 #223459 #ffc987 #3a2b1c'),
  theme('paper', 'Paper', '#f8f3e8 #f2ebdc #ebe2d0 #342c22 #5d5243 #b8a98f #d2c5ac #746652 #7a3e1d #fff8ee #e6d3b8 #793f00 #f7dfb5'),
  theme('forest', 'Forest', '#17211b #111a14 #1f2c24 #e6efe6 #aec0b1 #566b5b #2c3d31 #93ad98 #9bdc9f #10200f #29432f #f2c879 #3b301a'),
  theme('parul', 'Parul', '#21132b #170c20 #2c1a38 #fff3df #d3b9d6 #74517f #3f264d #c99bcf #ffc53d #2a1700 #4c2854 #ff9f8a #46202a'),
  theme('rose', 'Rose', '#fffafb #fbf1f4 #f7e8ed #35232a #684e58 #cfadb9 #e3cbd3 #82606c #a5245a #ffffff #f6d5e1 #804500 #fff0d6'),
  theme('contrast', 'High contrast', '#000000 #000000 #101010 #ffffff #e6e6e6 #bdbdbd #404040 #ffffff #66e0ff #000000 #003c4d #ffe14d #332b00'),
]

export const fonts = {
  system: { name: 'System', stack: '"Segoe UI", system-ui, sans-serif' },
  humanist: { name: 'Humanist', stack: 'Candara, Optima, "Noto Sans", sans-serif' },
  readable: { name: 'Easy reading', stack: 'Verdana, "DejaVu Sans", sans-serif' },
  serif: { name: 'Serif', stack: 'Georgia, "Noto Serif", serif' },
  mono: { name: 'Monospace', stack: 'ui-monospace, Consolas, monospace' },
} as const

export const densities = { compact: 0.65, normal: 1, roomy: 1.35 } as const
export const navPlaces = ['left', 'right', 'hidden'] as const
export const detailPlaces = ['right', 'left', 'bottom', 'hidden'] as const
export const sectionKeys = ['story', 'steps', 'step', 'source', 'decisions'] as const
export type SectionKey = typeof sectionKeys[number]
export const sectionNames: Record<SectionKey, string> = {
  story: 'What happens', steps: 'Steps', step: 'Selected step', source: 'Source code', decisions: 'Decisions',
}

export const limits = {
  size: [12, 19], radius: [0, 16], navWidth: [180, 420], detailWidth: [22, 55],
} as const
const maxThemes = 12

export interface Layout {
  nav: typeof navPlaces[number]
  details: typeof detailPlaces[number]
  navWidth: number
  detailWidth: number
  detailHeight?: number
  order: SectionKey[]
  hidden: SectionKey[]
}

export interface NamedLayout {
  name: string
  layout: Layout
  floating?: boolean
  tools?: ToolsDock
}

export const toolDockPlaces = ['left', 'right', 'bottom', 'floating'] as const
export const toolDockWidths = [220, 420] as const
export const workspaceTools = ['source', 'unknowns', 'changes'] as const
export type WorkspaceTool = typeof workspaceTools[number]
export const panelPlaces = ['tools', 'inspector', ...toolDockPlaces, 'hidden'] as const
export type PanelPlace = typeof panelPlaces[number]
export type PanelPosition = { place: PanelPlace; back?: PanelPlace }
export interface ToolsDock {
  inspectorGrouped?: boolean
  panels?: Partial<Record<WorkspaceTool, PanelPosition>>
  height?: number
  place: typeof toolDockPlaces[number]
  width?: number
  hidden?: boolean
  lastDock?: Exclude<ToolsDock['place'], 'floating'>
}
export const defaultToolsDock: ToolsDock = { place: 'bottom' }

export const maxNamedLayouts = 12
export const layoutNameLimit = 40

export interface Appearance {
  /** 'system' follows the operating system between Monochrome light and dark. */
  theme: string
  custom: Theme[]
  font: keyof typeof fonts
  size: number
  density: keyof typeof densities
  radius: number
  dots: boolean
  layout: Layout
  namedLayouts?: NamedLayout[]
}

export const defaultLayout: Layout = { nav: 'left', details: 'right', navWidth: 226, detailWidth: 26, order: [...sectionKeys], hidden: [] }

export const layoutPresets: readonly { name: string; layout: Layout }[] = [
  { name: 'Standard', layout: defaultLayout },
  { name: 'Reading', layout: { ...defaultLayout, details: 'left', detailWidth: 50, order: ['story', 'step', 'source', 'steps', 'decisions'] } },
  { name: 'Diagram focus', layout: { ...defaultLayout, nav: 'hidden', details: 'hidden' } },
  { name: 'Editor', layout: { ...defaultLayout, nav: 'right', details: 'bottom', order: ['source', 'step', 'steps', 'story', 'decisions'] } },
]

export const defaultAppearance: Appearance = {
  theme: 'blueprint', custom: [], font: 'system', size: 15, density: 'normal', radius: 6, dots: true, layout: defaultLayout,
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): value is T => typeof value === 'string' && (allowed as readonly string[]).includes(value)
const within = (value: unknown, [min, max]: readonly [number, number]): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max
const distinct = (values: readonly unknown[]) => new Set(values).size === values.length

function parseTheme(value: unknown): Theme | undefined {
  if (!object(value) || !object(value.colors)) return
  const { id, name, colors, material } = value
  if (material !== undefined && material !== 'glass' && material !== 'blueprint') return
  if (typeof id !== 'string' || !/^custom-[a-z0-9]{1,24}$/.test(id) || typeof name !== 'string' || name.length > 40 || /[\x00-\x1f]/.test(name)) return
  if (!colorKeys.every(key => typeof colors[key] === 'string' && /^#[0-9a-f]{6}$/i.test(colors[key]))) return
  return { id, name, colors: Object.fromEntries(colorKeys.map(key => [key, colors[key]])) as Colors, ...(material && { material }) }
}

export function parseAppearance(value: unknown): Appearance | undefined {
  if (!object(value) || !object(value.layout) || !Array.isArray(value.custom) || value.custom.length > maxThemes) return
  const custom = value.custom.map(parseTheme)
  if (!custom.every(item => item !== undefined) || !distinct(custom.map(item => item.id))) return
  const { theme, font, size, density, radius, dots } = value
  if (typeof theme !== 'string' || !['system', ...builtInThemes.map(item => item.id), ...custom.map(item => item.id)].includes(theme)) return
  if (!oneOf(font, Object.keys(fonts) as Appearance['font'][]) || !oneOf(density, Object.keys(densities) as Appearance['density'][])) return
  if (!within(size, limits.size) || !within(radius, limits.radius) || typeof dots !== 'boolean') return
  const layout = parseLayout(value.layout)
  if (!layout) return
  if (value.namedLayouts === undefined) return { theme, custom, font, size, density, radius, dots, layout }
  if (!Array.isArray(value.namedLayouts) || value.namedLayouts.length > maxNamedLayouts) return
  const namedLayouts = value.namedLayouts.map(item => {
    if (!object(item) || typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() ||
      item.name.length > layoutNameLimit || /[\x00-\x1f]/.test(item.name) ||
      (item.floating !== undefined && typeof item.floating !== 'boolean')) return
    const layout = parseLayout(item.layout)
    const tools = parseToolsDock(item.tools)
    if (layout && (item.tools === undefined || tools)) return {
      name: item.name, layout, floating: item.floating, ...(tools && { tools }),
    }
  })
  if (!namedLayouts.every(item => item !== undefined) || !distinct(namedLayouts.map(item => item.name.toLowerCase()))) return
  return { theme, custom, font, size, density, radius, dots, layout, namedLayouts }
}

function parseToolsDock(value: unknown): ToolsDock | undefined {
  if (!object(value)) return
  const { place, width, hidden, lastDock, inspectorGrouped, height } = value
  if (height !== undefined && !within(height, [104, 520])) return
  let panels: ToolsDock['panels']
  if (value.panels !== undefined) {
    if (!object(value.panels)) return
    panels = {}
    for (const [id, pos] of Object.entries(value.panels)) {
      if (!oneOf(id, workspaceTools) || !object(pos) || !oneOf(pos.place, panelPlaces) ||
        (pos.back !== undefined && !oneOf(pos.back, panelPlaces))) return
      panels[id] = { place: pos.place, back: pos.back }
    }
  }
  if (inspectorGrouped !== undefined && typeof inspectorGrouped !== 'boolean') return
  if (!oneOf(place, toolDockPlaces) || (width !== undefined && !within(width, toolDockWidths)) ||
    (hidden !== undefined && typeof hidden !== 'boolean') ||
    (lastDock !== undefined && !oneOf(lastDock, ['left', 'right', 'bottom'] as const))) return
  return { place, width, height, hidden, lastDock, inspectorGrouped, panels }
}

function parseLayout(value: unknown): Layout | undefined {
  if (!object(value)) return
  const { nav, details, navWidth, detailWidth, detailHeight, order, hidden } = value
  if (detailHeight !== undefined && !within(detailHeight, [104, 520])) return
  if (!oneOf(nav, navPlaces) || !oneOf(details, detailPlaces) || !within(navWidth, limits.navWidth) || !within(detailWidth, limits.detailWidth)) return
  if (!Array.isArray(order) || order.length !== sectionKeys.length || !distinct(order) || !order.every(key => oneOf(key, sectionKeys))) return
  if (!Array.isArray(hidden) || !distinct(hidden) || !hidden.every(key => oneOf(key, sectionKeys))) return
  return { nav, details, navWidth, detailWidth, ...(detailHeight !== undefined && { detailHeight }), order, hidden }
}

/** The title bar's text colour, as --chrome-ink in workbench.css: Glass draws its bar on the surface in both schemes, other themes on the ink in light mode. */
export function chromeInk(material: Theme['material'], colors: Colors, scheme: 'light' | 'dark'): string {
  return material === 'glass' || scheme === 'dark' ? colors.ink : colors.surface
}

export function activeTheme(appearance: Appearance, prefersDark: boolean): Theme {
  if (appearance.theme === 'system') return prefersDark ? monoDark : monoLight
  if (appearance.theme === 'glass') return prefersDark ? glassDark : glassLight
  if (appearance.theme === 'blueprint') return prefersDark ? blueprintDark : blueprintLight
  return [...appearance.custom, ...builtInThemes].find(item => item.id === appearance.theme) ?? monoLight
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(index => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

const pairs: readonly [ColorKey, ColorKey][] = [
  ['ink', 'surface'], ['ink', 'canvas'], ['ink', 'panel'], ['ink', 'selected'], ['muted', 'surface'], ['muted', 'panel'],
  ['accent', 'surface'], ['on-accent', 'accent'], ['warning', 'surface'], ['warning', 'warning-bg'],
]

export function contrastProblems(colors: Colors) {
  return pairs.flatMap(([text, background]) => {
    const ratio = contrast(colors[text], colors[background])
    return ratio < 4.5 ? [{ text, background, ratio }] : []
  })
}

/** A theme may restyle an unknown, never make it disappear. */
export function safeColors(colors: Colors): Colors {
  if (contrast(colors.warning, colors['warning-bg']) >= 3 && contrast(colors.warning, colors.surface) >= 3) return colors
  const source = (contrast(colors.surface, '#000000') > contrast(colors.surface, '#ffffff') ? monoLight : monoDark).colors
  const warning = contrast(source.warning, colors.surface) >= 3 ? source.warning
    : contrast('#000000', colors.surface) > contrast('#ffffff', colors.surface) ? '#000000' : '#ffffff'
  return { ...colors, warning, 'warning-bg': contrast(warning, source['warning-bg']) >= 3 ? source['warning-bg'] : colors.surface }
}
