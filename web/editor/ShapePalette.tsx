import { useRef } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { shapeMime } from '../Canvas.js'
import type { PaletteItem } from './palette.js'

/** The shapes and connectors the open diagram can plan. A shape is dragged onto the canvas, or added at its centre by Enter or Space. */
export function ShapePalette({ items, tool, onAdd, onConnect }: { items: PaletteItem[]; tool: 'select' | 'connect'; onAdd(item: PaletteItem): void; onConnect(): void }) {
  const menu = useRef<HTMLDetailsElement>(null)
  const close = () => { if (menu.current) menu.current.open = false }
  return <details ref={menu} className="editor-palette panel-menu" aria-label="Shapes" onKeyDown={event => {
    if (event.key === 'Escape') { close(); menu.current?.querySelector('summary')?.focus() }
  }}>
    <summary aria-label="Add" role="button"><Plus aria-hidden /> Add <ChevronDown aria-hidden /></summary>
    <div className="editor-palette-items">
      {items.filter(item => item.kind === 'shape').map(item => <button key={item.id} type="button" className="editor-palette-item" draggable
        title={item.onto ? 'Drag onto a ' + item.onto.join(' or ') : 'Drag onto the canvas, or press Enter to add it in the middle'}
        onDragStart={event => { event.dataTransfer.setData(shapeMime, item.id); event.dataTransfer.effectAllowed = 'copy' }}
        onDragEnd={close} onClick={() => { close(); onAdd(item) }}>
        <span className={'editor-thumb thumb-' + item.id} aria-hidden="true" />{item.label}
      </button>)}
      {items.some(item => item.kind === 'connector') && <>
        <p className="editor-palette-heading">Connectors</p>
        {items.filter(item => item.kind === 'connector').map(item => <button key={item.id} type="button" className="editor-palette-item" aria-pressed={tool === 'connect'}
          title="Turn on the connect tool, then drag from the edge of one box to another" onClick={() => { close(); onConnect() }}>
          <span className="editor-thumb thumb-connector" aria-hidden="true" />{item.label}
        </button>)}
      </>}
    </div>
  </details>
}
