import type { ReactNode } from 'react'
import { Ellipsis, GitBranch, MousePointer2, Undo2 } from 'lucide-react'

export function Toolbar({ children, canUndo, canRedo, tool, snap, notice, busy, onUndo, onRedo, onTool, onSnap, onZoom, onFit, onCopyAgent, onChecklist }: {
  children: ReactNode
  busy: boolean; canUndo: boolean; canRedo: boolean; tool: 'select' | 'connect'; snap: boolean; notice: string
  onUndo(): void; onRedo(): void; onTool(tool: 'select' | 'connect'): void; onSnap(snap: boolean): void
  onZoom(percent: number): void; onFit(): void; onCopyAgent(): void; onChecklist(): void
}) {
  return <div className="editor-toolbar" role="toolbar" aria-label="Diagram editor">
    <button type="button" aria-pressed={tool === 'select'} onClick={() => onTool('select')}><MousePointer2 aria-hidden /> Select</button>
    {children}
    <button type="button" aria-pressed={tool === 'connect'} onClick={() => onTool('connect')} title="Drag from the edge of one box to another"><GitBranch aria-hidden /> Connect</button>
    <button type="button" onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl+Z)"><Undo2 aria-hidden /> Undo</button>
    <details className="panel-menu editor-more"><summary role="button" aria-label="More editor tools"><Ellipsis aria-hidden /></summary><div>
    <button type="button" onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl+Y)">Redo</button>
    <label>Zoom <select aria-label="Zoom" defaultValue="" onChange={event => { if (event.target.value) onZoom(Number(event.target.value)); event.target.value = '' }}>
      <option value="" disabled>100%</option>{[50, 75, 100, 150].map(value => <option key={value} value={value}>{value}%</option>)}</select></label>
    <button type="button" onClick={onFit}>Fit</button>
    <label className="editor-check"><input type="checkbox" checked={snap} onChange={event => onSnap(event.target.checked)} /> Grid</label>
    <button type="button" className="primary" onClick={onCopyAgent}>Copy for agent</button>
    <button type="button" onClick={onChecklist}>Export checklist</button>
    </div></details>
    {busy ? <span className="editor-working" role="status">Working… checking the code</span> : notice && <span className="editor-notice" role="status">{notice}</span>}
  </div>
}
