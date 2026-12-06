import type { Theme } from './appearance.js'

// Shared with the Pabalu site moodboard. Border, selection and the night grid are workbench tones.
export const blueprintTokens = {
  light: {
    paper: '#f4f1e8', panel: '#fffdf8', grid: '#e0d9c7', ink: '#121c33', muted: '#4f5a74',
    accent: '#1d3fd1', redline: '#c2361a', read: '#0b6f8f', write: '#a8470f', plan: '#5a6984',
    unknown: '#8a5a00', conflict: '#b3202b', border: '#b9b6ac', selection: '#e0e6fa',
  },
  dark: {
    paper: '#0d2150', panel: '#132b63', grid: '#294274', ink: '#eef3ff', muted: '#a9b8dc',
    accent: '#cfe0ff', redline: '#ff9a7a', read: '#7fd3f0', write: '#ffb27a', plan: '#a9b8dc',
    unknown: '#ffd27a', conflict: '#ff8f96', border: '#465d89', selection: '#294372',
  },
} as const

// Blueprint Glow brand layer (ADR-0031): one gradient for the mark, focus, the selected node,
// the path being explained and the Explain button border. Never behind text, never a surface, never a semantic ink.
export const brandGradientStops = {
  light: ['#1d3fd1', '#4f7bff', '#7fd3f0', '#ff9a7a'],
  dark: ['#6f8fff', '#8fb4ff', '#7fd3f0', '#ffb08f'],
} as const satisfies Record<keyof typeof blueprintTokens, readonly [string, string, string, string]>
export const brandGradientOffsets = [0, 40, 72, 100] as const

export function brandGradient(scheme: keyof typeof blueprintTokens, angle = 135): string {
  const stops = brandGradientStops[scheme].map((color, index) => color + ' ' + brandGradientOffsets[index] + '%')
  return 'linear-gradient(' + angle + 'deg, ' + stops.join(', ') + ')'
}

export const blueprintInks = ['redline', 'read', 'write', 'plan', 'conflict'] as const
export const blueprintTypography = {
  ui: '"Pabalu Archivo", "Segoe UI", system-ui, sans-serif',
  mono: '"JetBrains Mono", Consolas, ui-monospace, monospace',
}

export function blueprintTheme(scheme: keyof typeof blueprintTokens): Theme {
  const t = blueprintTokens[scheme]
  return {
    id: 'blueprint', name: 'Blueprint', material: 'blueprint',
    colors: {
      surface: t.panel, canvas: t.paper, panel: t.panel, ink: t.ink, muted: t.muted,
      border: t.border, grid: t.grid, wire: t.muted, accent: t.accent,
      'on-accent': scheme === 'light' ? t.panel : t.paper, selected: t.selection,
      warning: t.unknown, 'warning-bg': t.panel,
    },
  }
}
