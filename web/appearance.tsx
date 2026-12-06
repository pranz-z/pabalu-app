import { blueprintInks, blueprintTokens, blueprintTypography, brandGradient, brandGradientStops } from '../src/shared/blueprint.js'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { activeTheme, chromeInk, colorKeys, defaultAppearance, densities, fonts, safeColors, type Appearance, type Theme } from '../src/shared/appearance.js'
import { api } from './api.js'
import { desktop } from './desktop.js'

interface AppearanceState {
  value: Appearance
  theme: Theme
  /** Absent in exports, which are read-only. */
  update?: (next: Appearance) => void
  error: string
  open: boolean
  setOpen: (open: boolean) => void
}

const Context = createContext<AppearanceState | undefined>(undefined)

export function useAppearance() {
  const state = useContext(Context)
  if (!state) throw new Error('useAppearance needs an AppearanceProvider')
  return state
}

function apply(value: Appearance, theme: Theme) {
  const root = document.documentElement
  const colors = safeColors(theme.colors)
  root.dataset.theme = theme.id
  root.dataset.material = theme.material ?? 'solid'
  root.toggleAttribute('data-chromatic', Object.values(colors).some(color => !/^#([a-f\d]{2})\1\1$/i.test(color)))
  for (const key of colorKeys) root.style.setProperty('--' + key, colors[key])
  if (!value.dots) root.style.setProperty('--grid', 'transparent')
  const scheme = parseInt(colors.surface.slice(1, 3), 16) + parseInt(colors.surface.slice(3, 5), 16) + parseInt(colors.surface.slice(5, 7), 16) < 384 ? 'dark' : 'light'
  const drawing = theme.material === 'blueprint'
  if (desktop?.integratedTitleBar) desktop.setCaptionInk(chromeInk(theme.material, colors, scheme))
  root.style.setProperty('color-scheme', scheme)
  for (const ink of blueprintInks) {
    if (drawing) root.style.setProperty('--blueprint-' + ink, blueprintTokens[scheme][ink])
    else root.style.removeProperty('--blueprint-' + ink)
  }
  // The Blueprint Glow brand layer exists only in Blueprint; other themes keep their solid accent.
  if (drawing) root.style.setProperty('--brand-gradient', brandGradient(scheme))
  else root.style.removeProperty('--brand-gradient')
  brandGradientStops[scheme].forEach((color, index) => {
    if (drawing) root.style.setProperty('--brand-' + (index + 1), color)
    else root.style.removeProperty('--brand-' + (index + 1))
  })
  root.style.setProperty('--ui-font', drawing && value.font === 'system' ? blueprintTypography.ui : fonts[value.font].stack)
  if (drawing) root.style.setProperty('--mono', blueprintTypography.mono)
  else root.style.removeProperty('--mono')
  root.style.setProperty('--text', value.size + 'px')
  root.style.setProperty('--density', String(densities[value.density]))
  root.style.setProperty('--radius', value.radius + 'px')
  root.style.setProperty('--nav-width', value.layout.navWidth + 'px')
  root.style.setProperty('--detail-width', value.layout.detailWidth + '%')
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colors.canvas)
}

export function AppearanceProvider({ fixed, children }: { fixed?: Appearance; children: ReactNode }) {
  const [value, setValue] = useState(fixed ?? defaultAppearance)
  const [ready, setReady] = useState(!!fixed)
  const [prefersDark, setPrefersDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const changed = useRef<Appearance>(undefined)

  useEffect(() => {
    if (fixed) return
    const controller = new AbortController()
    api<Appearance>('appearance', undefined, controller.signal).then(saved => {
      if (!changed.current) setValue(saved)
      setReady(true)
    }, () => { if (!controller.signal.aborted) setReady(true) })
    return () => controller.abort()
  }, [fixed])

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const update = () => setPrefersDark(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const theme = activeTheme(value, prefersDark)
  useLayoutEffect(() => { apply(value, theme) }, [value, theme])

  // Dragging a color or slider fires continuously: save once it pauses, and before the window closes.
  useEffect(() => {
    const next = changed.current
    if (!next) return
    const save = () => {
      changed.current = undefined
      api('appearance', next).then(() => setError(''), (failure: Error) => setError('Appearance was not saved. ' + failure.message))
    }
    const timer = setTimeout(save, 350)
    const flush = () => { clearTimeout(timer); save() }
    window.addEventListener('pagehide', flush, { once: true })
    return () => { clearTimeout(timer); window.removeEventListener('pagehide', flush) }
  }, [value])

  const update = fixed || !ready ? undefined : (next: Appearance) => { changed.current = next; setValue(next) }
  return <Context.Provider value={{ value, theme, update, error, open, setOpen }}>{children}</Context.Provider>
}
