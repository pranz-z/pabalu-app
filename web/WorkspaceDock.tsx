import { useRef, useState } from 'react'
import { ChevronDown, Ellipsis, GripVertical, PanelBottom, PanelLeft, PanelRight, X } from 'lucide-react'
import type { InspectorDock } from '../src/shared/local.js'
import { layoutNameLimit, maxNamedLayouts, panelPlaces, toolDockWidths, workspaceTools, type NamedLayout, type PanelPlace, type ToolsDock, type WorkspaceTool } from '../src/shared/appearance.js'

export const dockMime = 'application/x-pabalu-dock'

export function DockTargets({ dragging, onDock }: { dragging: string; onDock: (side: InspectorDock['side']) => void }) {
  const [active, setActive] = useState<InspectorDock['side']>()
  return <div className="dock-targets" aria-hidden data-preview={active}>
    {(['left', 'right', 'bottom'] as const).map(side => {
      const Icon = side === 'left' ? PanelLeft : side === 'right' ? PanelRight : PanelBottom
      return <div key={side} data-side={side} data-active={active === side} onDragOver={event => {
        if (!event.dataTransfer.types.includes(dockMime)) return
        event.preventDefault()
        setActive(side)
      }} onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setActive(current => current === side ? undefined : current)
      }} onDrop={event => {
        if (event.dataTransfer.getData(dockMime) !== dragging) return
        event.preventDefault()
        onDock(side)
      }}><span><Icon aria-hidden />Dock {side}</span></div>
    })}
  </div>
}

export function dockGrid(inspector: InspectorDock['side'] | 'floating' | 'hidden', tools: ToolsDock, split: boolean, grouped: boolean, extra: PanelPlace[]) {
  const columns = [{ name: 'document', width: 'minmax(0, 1fr)' }]
  if (split) columns.push({ name: 'comparison', width: 'minmax(0, .85fr)' })
  if (!grouped && (inspector === 'left' || inspector === 'right')) {
    const panel = { name: 'inspector', width: 'var(--detail-width)' }
    if (inspector === 'left') columns.unshift(panel)
    else columns.push(panel)
  }
  if (!tools.hidden && (tools.place === 'left' || tools.place === 'right')) {
    const panel = { name: 'tools', width: 'min(var(--tools-width), 32%)' }
    if (tools.place === 'left') columns.unshift(panel)
    else columns.push(panel)
  }
  if (extra.includes('left')) columns.unshift({ name: 'extra-left', width: 'min(var(--tools-width), 26%)' })
  if (extra.includes('right')) columns.push({ name: 'extra-right', width: 'min(var(--tools-width), 26%)' })
  const row = (bottom?: string) => '"' + columns.map(c => (c.name === 'document' || c.name === 'comparison') && bottom ? bottom : c.name).join(' ') + '"'
  const rows = [row()], heights = ['minmax(0, 1fr)']
  if (!grouped && inspector === 'bottom') { rows.push(row('inspector')); heights.push('min(var(--inspector-height), 44%)') }
  if (extra.includes('bottom')) { rows.push(row('extra-bottom')); heights.push('auto') }
  if (tools.place === 'bottom' && !tools.hidden) { rows.push(row('tools')); heights.push('auto') }
  return { '--dock-columns': columns.map(c => c.width).join(' '), '--dock-rows': heights.join(' '), '--dock-areas': rows.join(' ') }
}

export function LayoutControls({ dock, inheritedSide, inheritedWidth, inheritedHeight, inspectorHidden, onDock, tools, defaultToolHeight, onTools, onMoveTool, layouts, onApply, onSave, onRemove }: {
  dock?: InspectorDock
  inheritedSide: InspectorDock['side']
  inheritedWidth: number
  inheritedHeight: number
  onDock: (dock?: InspectorDock) => void
  inspectorHidden: boolean
  tools: ToolsDock
  defaultToolHeight: number
  onTools: (dock: ToolsDock) => void
  onMoveTool: (id: WorkspaceTool, place: PanelPlace) => void
  layouts: NamedLayout[]
  onApply: (name: string) => void
  onSave?: (name: string) => void
  onRemove?: (name: string) => void
}) {
  const menu = useRef<HTMLDetailsElement>(null)
  const [name, setName] = useState('')
  const current = dock ?? { side: inheritedSide }
  const title = name.trim()
  const duplicate = layouts.some(layout => layout.name.toLowerCase() === title.toLowerCase())
  function close() {
    const element = menu.current
    if (!element) return
    element.open = false
    element.querySelector('summary')?.focus()
  }
  const place = (next?: InspectorDock) => {
    onDock(next)
    close()
  }

  return <details ref={menu} className="layout-menu" onKeyDown={event => {
    if (event.key === 'Escape' && menu.current?.open) {
      menu.current.open = false
      menu.current.querySelector('summary')?.focus()
    }
  }}>
    <summary role="button" aria-label="Layout options"><PanelRight aria-hidden /> Layout <ChevronDown aria-hidden /></summary>
    <div className="layout-options">
      {(['left', 'right', 'bottom'] as const).map(side =>
        <button key={side} onClick={() => place({ ...current, side, floating: false, hidden: false })}>Dock {side}</button>)}
      <button onClick={() => place({ ...current, floating: !current.floating, hidden: false })}>{current.floating ? 'Dock inspector' : 'Float inspector'}</button>
      <button onClick={() => place({ ...current, hidden: !inspectorHidden })}>{inspectorHidden ? 'Show inspector' : 'Hide inspector'}</button>
      {current.side === 'bottom'
        ? <label>Inspector height <input type="range" min="104" max="520" value={current.height ?? inheritedHeight}
          onChange={event => onDock({ ...current, height: event.currentTarget.valueAsNumber })} /></label>
        : <label>Inspector width <input type="range" min="22" max="55" value={current.width ?? inheritedWidth}
          onChange={event => onDock({ ...current, width: event.currentTarget.valueAsNumber })} /></label>}
      <section className="saved-layouts" aria-label="Tools dock controls">
        <label>Tools dock position <select value={tools.place} onChange={event => {
          const next = event.currentTarget.value as ToolsDock['place']
          onTools({ ...tools, place: next, hidden: false,
            lastDock: tools.place === 'floating' ? tools.lastDock : tools.place })
        }}>
          <option value="bottom">Bottom</option><option value="left">Left</option>
          <option value="right">Right</option><option value="floating">Floating</option>
        </select></label>
        {tools.place !== 'bottom' && <label>Tools dock width <input type="range" min={toolDockWidths[0]} max={toolDockWidths[1]} step="10"
          value={tools.width ?? 300} onChange={event => onTools({ ...tools, width: event.currentTarget.valueAsNumber })} /></label>}
        <button onClick={() => { onTools({ ...tools, hidden: !tools.hidden }); close() }}>
          {tools.hidden ? 'Show tools dock' : 'Hide tools dock'}
        </button>
        <details><summary>Individual panels</summary>
          {workspaceTools.map(id => <label key={id}>{id[0].toUpperCase() + id.slice(1)} position
            <select aria-label={id[0].toUpperCase() + id.slice(1) + ' position'} value={tools.panels?.[id]?.place ?? 'tools'}
              onChange={event => onMoveTool(id, event.currentTarget.value as PanelPlace)}>
              {panelPlaces.map(place => <option key={place} value={place}>{place === 'tools' ? 'Tools dock' : place[0].toUpperCase() + place.slice(1)}</option>)}
            </select></label>)}
        </details>
        <label>Bottom panel height <input type="range" min="104" max="520" value={tools.height ?? defaultToolHeight}
          onChange={event => onTools({ ...tools, height: event.currentTarget.valueAsNumber })} /></label>
      </section>
      <button onClick={() => place(undefined)}>Reset layout</button>
      {(layouts.length > 0 || onSave) && <section className="saved-layouts" aria-label="Saved layouts">
        <h2>Saved layouts</h2>
        {layouts.map(({ name }) => <div className="saved-layout-row" key={name}>
          <button aria-label={'Apply ' + name} onClick={() => { onApply(name); close() }}>{name}</button>
          {onRemove && <button aria-label={'Remove layout ' + name} onClick={() => onRemove(name)}><X aria-hidden /></button>}
        </div>)}
        {onSave && <form onSubmit={event => {
          event.preventDefault()
          if (title && !duplicate && layouts.length < maxNamedLayouts) { onSave(title); setName('') }
        }}>
          <label>Layout name <input value={name} maxLength={layoutNameLimit} onChange={event => setName(event.currentTarget.value)} /></label>
          <button disabled={!title || duplicate || layouts.length >= maxNamedLayouts}>Save layout</button>
          {duplicate && <small>A layout already uses this name.</small>}
          {layouts.length >= maxNamedLayouts && <small>Remove a layout to save another.</small>}
        </form>}
      </section>}
    </div>
  </details>
}

export function InspectorHeader({ floating, onDockBack, onExpand, onClose, onDrag, onPlace, onGroup, onHide, onDropTools }: {
  floating: boolean; onDockBack?: () => void; onExpand?: () => void; onClose?: () => void
  onDrag?: (dragging: boolean) => void
  onPlace?: (place: InspectorDock['side'] | 'floating') => void
  onGroup?: () => void
  onHide?: () => void
  onDropTools?: (id: string) => void
}) {
  return <header className="inspector-heading" onDragOver={event => {
    if (onDropTools && event.dataTransfer.types.includes(dockMime)) event.preventDefault()
  }} onDrop={event => {
    if (onDropTools && event.dataTransfer.types.includes(dockMime)) { event.preventDefault(); onDropTools(event.dataTransfer.getData(dockMime)) }
  }}>
    <strong draggable={!!onDrag} onDragStart={onDrag ? event => {
      event.dataTransfer.setData(dockMime, 'inspector')
      event.dataTransfer.effectAllowed = 'move'
      onDrag(true)
    } : undefined} onDragEnd={() => onDrag?.(false)}><GripVertical aria-hidden /> Inspector</strong>
    {floating && onDockBack && <button onClick={onDockBack}>Dock back</button>}
    {onPlace && <details className="panel-menu"><summary role="button" aria-label="Inspector options"><Ellipsis aria-hidden /></summary>
      <div onClick={event => { event.currentTarget.closest('details')!.open = false }}>
        {onExpand && <button onClick={onExpand}>Show full inspector</button>}
        {(['left', 'right', 'bottom'] as const).map(side => <button key={side} onClick={() => onPlace(side)}>Move inspector {side}</button>)}
        {!floating && <button onClick={() => onPlace('floating')}>Float inspector</button>}
        {onGroup && <button onClick={onGroup}>Group with tools</button>}
        <button onClick={onHide}>Hide inspector</button>
      </div></details>}
    {onClose && <button className="close-inspector" aria-label="Close inspector" onClick={onClose}><X aria-hidden /></button>}
  </header>
}

export const panelHeight = (value: number) => Math.round(Math.min(520, Math.max(104, value)))
export function DockDivider({ className, vertical, property, measure, onResize }: {
  className: string; vertical?: boolean; property: '--detail-width' | '--inspector-height' | '--tools-height' | '--tools-width'
  measure: (delta: number, size: number, span: number) => number
  onResize: (size: number) => void
}) {
  const start = useRef<{ id: number; pointer: number; size: number; span: number; grid: HTMLElement; previous: string }>(undefined)
  function finish() {
    const drag = start.current
    if (!drag) return
    if (drag.previous) drag.grid.style.setProperty(property, drag.previous)
    else drag.grid.style.removeProperty(property)
    start.current = undefined
  }
  return <div className={className} aria-hidden onPointerDown={event => {
    if (event.button !== 0 || start.current) return
    const panel = event.currentTarget.closest<HTMLElement>('[data-resizable-dock]')
    if (!panel?.parentElement) return
    const grid = panel.closest<HTMLElement>('.workspace-docks') ?? panel.parentElement
    const content = vertical ? panel.querySelector('.workspace-tool-content') ?? panel : panel
    start.current = { id: event.pointerId, pointer: vertical ? event.clientY : event.clientX, size: content.getBoundingClientRect()[vertical ? 'height' : 'width'],
      span: Math.max(1, vertical ? grid.clientHeight : grid.clientWidth), grid, previous: grid.style.getPropertyValue(property) }
    event.currentTarget.setPointerCapture(event.pointerId)
  }} onPointerMove={event => {
    const drag = start.current
    if (drag?.id !== event.pointerId) return
    const size = measure((vertical ? event.clientY : event.clientX) - drag.pointer, drag.size, drag.span)
    drag.grid.style.setProperty(property, size + (property === '--detail-width' ? '%' : 'px'))
  }} onPointerUp={event => {
    const drag = start.current
    if (drag?.id !== event.pointerId) return
    const size = measure((vertical ? event.clientY : event.clientX) - drag.pointer, drag.size, drag.span)
    finish()
    onResize(size)
  }} onLostPointerCapture={event => { if (start.current?.id === event.pointerId) finish() }} />
}
