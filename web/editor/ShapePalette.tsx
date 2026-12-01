import { useRef } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { shapeMime } from '../Canvas.js'
import type { PaletteId, PaletteItem } from './palette.js'
import { shapePath, type Shape } from '../shapes.js'

/** The flowchart symbol each planned box is drawn with, shown small in the palette. */
const symbols: Partial<Record<PaletteId, Shape>> = {
  table: 'database', field: 'process', page: 'display', 'outside-call': 'data', service: 'subroutine', script: 'subroutine',
  'ci-step': 'process', note: 'annotation', step: 'process', 'shared-file': 'document',
}

function Symbol({ id }: { id: PaletteId }) {
  const shape = symbols[id]
  if (!shape) return <span className={'editor-thumb thumb-' + id} aria-hidden="true" />
  const [outline, line] = shapePath(shape, 56, 36)
  return <svg className={'editor-symbol symbol-' + id} width={28} height={18} viewBox="0 0 56 36" aria-hidden="true"><path className="shape-outline" d={outline} />{line && <path className="shape-line" d={line} />}</svg>
}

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
        <Symbol id={item.id} />{item.label}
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
