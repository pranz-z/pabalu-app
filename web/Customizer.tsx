import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical, X } from 'lucide-react'
import {
  activeTheme, builtInThemes, colorKeys, colorNames, contrast, contrastProblems, defaultAppearance, densities, fonts, layoutPresets, limits, parseAppearance,
  sectionNames, type Appearance, type Colors, type Layout, type SectionKey, type Theme,
} from '../src/shared/appearance.js'
import { useAppearance } from './appearance.js'
import { AgentConnection } from './AgentConnection.js'
import { desktop } from './desktop.js'

type Tab = 'theme' | 'text' | 'layout' | 'connections'
const tabs: [Tab, string][] = [['theme', 'Colors'], ['text', 'Text and shape'], ['layout', 'Layout']]

export function Customizer({ projectId }: { projectId?: string }) {
  const { value, theme, update, error, open, setOpen } = useAppearance()
  const [tab, setTab] = useState<Tab>('theme')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (open) heading.current?.focus() }, [open])
  if (!open || !update) return null
  return <aside className="customizer" aria-label="Customize Pabalu" onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
    <div className="customizer-head">
      <h2 ref={heading} tabIndex={-1}>{desktop ? 'Settings' : 'Customize'}</h2>
      <button aria-label="Close customization" onClick={() => setOpen(false)}><X aria-hidden /></button>
    </div>
    <div className="customizer-tabs" aria-label="What to customize">
      {tabs.map(([key, label]) => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}
      {desktop && <button aria-pressed={tab === 'connections'} onClick={() => setTab('connections')}>Connections</button>}
    </div>
    {error && <p className="warning" role="alert">{error}</p>}
    <div className="customizer-body">
      {tab === 'theme' && <ThemeTab value={value} theme={theme} update={update} />}
      {tab === 'text' && <TextTab value={value} update={update} />}
      {tab === 'layout' && <LayoutTab layout={value.layout} update={layout => update({ ...value, layout })} />}
      {tab === 'connections' && <AgentConnection projectId={projectId} />}
    </div>
    {tab !== 'connections' && <SetupFile value={value} update={update} />}
  </aside>
}

function ThemeTab({ value, theme, update }: { value: Appearance; theme: Theme; update: (next: Appearance) => void }) {
  const custom = value.custom.find(item => item.id === value.theme)
  const problems = contrastProblems(theme.colors)
  const full = !custom && value.custom.length >= 12

  // Editing a built-in theme makes a copy, so the originals are always there to go back to.
  function edit(colors: Colors, name?: string) {
    if (custom) {
      update({ ...value, custom: value.custom.map(item => item.id === custom.id ? { ...item, colors, name: name ?? item.name } : item) })
    } else if (!full) {
      const id = 'custom-' + Date.now().toString(36)
      update({ ...value, theme: id, custom: [...value.custom, { ...theme, id, name: 'My ' + theme.name, colors }] })
    }
  }

  function fixContrast() {
    const colors = { ...theme.colors }
    for (const { text, background } of problems) {
      if (contrast(colors[text], colors[background]) >= 4.5) continue
      colors[text] = contrast('#000000', colors[background]) > contrast('#ffffff', colors[background]) ? '#000000' : '#ffffff'
    }
    edit(colors)
  }

  return <>
    <h3>Theme</h3>
    <div className="theme-list">
      <button aria-pressed={value.theme === 'system'} title="Monochrome follows your system’s light or dark setting" onClick={() => update({ ...value, theme: 'system' })}>
        <Swatch colors={activeTheme({ ...defaultAppearance, theme: 'system' }, false).colors} second={activeTheme({ ...defaultAppearance, theme: 'system' }, true).colors} />Match system
      </button>
      {[...builtInThemes, ...value.custom].map(item => {
        const night = activeTheme({ ...value, theme: item.id }, true)
        return <button key={item.id} aria-pressed={value.theme === item.id} onClick={() => update({ ...value, theme: item.id })}>
          <Swatch colors={item.colors} second={night !== item ? night.colors : undefined} />{item.name || 'Untitled theme'}
        </button>
      })}
    </div>
    {custom && <div className="customizer-row">
      <label>Theme name<input maxLength={40} value={custom.name} onChange={event => edit(custom.colors, event.target.value)} /></label>
      <button onClick={() => update({ ...value, theme: 'system', custom: value.custom.filter(item => item.id !== custom.id) })}>Delete this theme</button>
    </div>}
    <h3>Colors</h3>
    <p className="muted">{full ? 'You have 12 themes of your own. Delete one to make another.' : custom ? 'Changes apply as you make them.' : 'Changing a color saves your own copy of this theme.'}</p>
    <div className="color-list">
      {colorKeys.map(key => <label key={key}>
        <input type="color" disabled={full} value={theme.colors[key]} onChange={event => edit({ ...theme.colors, [key]: event.target.value })} />
        <span>{colorNames[key]}</span><code>{theme.colors[key]}</code>
      </label>)}
    </div>
    {problems.length > 0 && <div className="contrast-report" role="status">
      <p>Some text will be hard to read:</p>
      <ul>{problems.map(({ text, background, ratio }) => <li key={text + background}>
        {colorNames[text]} on {colorNames[background].toLowerCase()} is {ratio.toFixed(1)} to 1. It needs 4.5.
      </li>)}</ul>
      <button disabled={full} onClick={fixContrast}>Make text readable</button>
    </div>}
  </>
}

function Swatch({ colors, second }: { colors: Colors; second?: Colors }) {
  const parts = second ? [colors.surface, colors.accent, second.surface, second.accent] : [colors.surface, colors.panel, colors.ink, colors.accent]
  return <span className="swatch" aria-hidden="true">{parts.map((color, index) => <i key={index} style={{ background: color }} />)}</span>
}

function Slider({ label, unit, value, range, onChange }: { label: string; unit: string; value: number; range: readonly [number, number]; onChange: (value: number) => void }) {
  return <label className="slider">
    <span>{label}<small aria-hidden="true">{value}{unit}</small></span>
    <input type="range" aria-label={label} aria-valuetext={value + unit} min={range[0]} max={range[1]} step={1} value={value} onChange={event => onChange(Number(event.target.value))} />
  </label>
}

function TextTab({ value, update }: { value: Appearance; update: (next: Appearance) => void }) {
  return <div className="customizer-fields">
    <label>Font<select value={value.font} onChange={event => update({ ...value, font: event.target.value as Appearance['font'] })}>
      {Object.entries(fonts).map(([key, font]) => <option key={key} value={key}>{font.name}</option>)}
    </select></label>
    <Slider label="Text size" unit="px" value={value.size} range={limits.size} onChange={size => update({ ...value, size })} />
    <p className="muted">Diagram boxes keep their own font so labels never get cut off. Use the zoom buttons to enlarge a diagram.</p>
    <label>Spacing<select value={value.density} onChange={event => update({ ...value, density: event.target.value as Appearance['density'] })}>
      {Object.keys(densities).map(key => <option key={key} value={key}>{key[0].toUpperCase() + key.slice(1)}</option>)}
    </select></label>
    <Slider label="Corner roundness" unit="px" value={value.radius} range={limits.radius} onChange={radius => update({ ...value, radius })} />
    <label className="choice"><input type="checkbox" checked={value.dots} onChange={event => update({ ...value, dots: event.target.checked })} /> Grid behind diagrams</label>
  </div>
}

function LayoutTab({ layout, update }: { layout: Layout; update: (next: Layout) => void }) {
  const [dragged, setDragged] = useState<SectionKey>()
  function move(key: SectionKey, index: number) {
    const order = layout.order.filter(item => item !== key)
    order.splice(index, 0, key)
    update({ ...layout, order })
  }
  return <div className="customizer-fields">
    <h3>Arrangement</h3>
    <div className="layout-list">
      {layoutPresets.map(preset => <button key={preset.name} aria-pressed={JSON.stringify(preset.layout) === JSON.stringify(layout)} onClick={() => update(preset.layout)}>{preset.name}</button>)}
    </div>
    <label>Navigation<select value={layout.nav} onChange={event => update({ ...layout, nav: event.target.value as Layout['nav'] })}>
      <option value="left">Left</option><option value="right">Right</option><option value="hidden">Hidden</option>
    </select></label>
    {layout.nav !== 'hidden' && <Slider label="Navigation width" unit="px" value={layout.navWidth} range={limits.navWidth} onChange={navWidth => update({ ...layout, navWidth })} />}
    <label>Details panel<select value={layout.details} onChange={event => update({ ...layout, details: event.target.value as Layout['details'] })}>
      <option value="right">Right</option><option value="left">Left</option><option value="bottom">Below the diagram</option><option value="hidden">Hidden</option>
    </select></label>
    {(layout.details === 'left' || layout.details === 'right') &&
      <Slider label="Details width" unit="%" value={layout.detailWidth} range={limits.detailWidth} onChange={detailWidth => update({ ...layout, detailWidth })} />}
    <h3>Details sections</h3>
    <p className="muted">Drag to reorder, or use the arrows. Unknowns and warnings always show.</p>
    <ul className="section-list">
      {layout.order.map((key, index) => <li key={key} draggable className={dragged === key ? 'dragging' : ''}
        onDragStart={event => { setDragged(key); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', key) }}
        onDragEnd={() => setDragged(undefined)} onDragOver={event => { if (dragged) event.preventDefault() }}
        onDrop={event => { event.preventDefault(); if (dragged) move(dragged, index); setDragged(undefined) }}>
        <GripVertical aria-hidden />
        <label className="choice"><input type="checkbox" checked={!layout.hidden.includes(key)}
          onChange={event => update({ ...layout, hidden: event.target.checked ? layout.hidden.filter(item => item !== key) : [...layout.hidden, key] })} />{sectionNames[key]}</label>
        <button aria-label={'Move ' + sectionNames[key] + ' up'} disabled={index === 0} onClick={() => move(key, index - 1)}><ArrowUp aria-hidden /></button>
        <button aria-label={'Move ' + sectionNames[key] + ' down'} disabled={index === layout.order.length - 1} onClick={() => move(key, index + 1)}><ArrowDown aria-hidden /></button>
      </li>)}
    </ul>
  </div>
}

function SetupFile({ value, update }: { value: Appearance; update: (next: Appearance) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState('')
  const [previous, setPrevious] = useState<Appearance>()

  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'pabalu-setup.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function replace(next: Appearance, done: string) {
    setPrevious(value)
    update(next)
    setMessage(done)
  }

  async function load(file?: File) {
    if (!file) return
    let next: Appearance | undefined
    try { if (file.size <= 65_536) next = parseAppearance(JSON.parse(await file.text())) } catch { /* reported below */ }
    if (next) replace(next, 'Setup imported.')
    else setMessage("That file isn't a Pabalu setup. Choose a file made with Export setup.")
  }

  return <div className="customizer-foot">
    <div className="button-row">
      <button onClick={download}>Export setup</button>
      <button onClick={() => input.current?.click()}>Import setup</button>
      <button onClick={() => replace({ ...defaultAppearance, custom: value.custom }, 'Reset. Your own themes were kept.')}>Reset appearance</button>
    </div>
    <input ref={input} type="file" accept="application/json,.json" hidden aria-label="Setup file"
      onChange={event => { void load(event.target.files?.[0]); event.target.value = '' }} />
    {message && <p className="muted" role="status">{message} {previous &&
      <button className="text-button" onClick={() => { update(previous); setPrevious(undefined); setMessage('') }}>Undo</button>}</p>}
  </div>
}
