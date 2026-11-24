/** The draw.io-style toolbar across the top of the editor. */
export function Toolbar({ canUndo, canRedo, tool, snap, notice, busy, onUndo, onRedo, onTool, onSnap, onZoom, onFit, onCopyAgent, onChecklist }: {
  busy: boolean; canUndo: boolean; canRedo: boolean; tool: 'select' | 'connect'; snap: boolean; notice: string
  onUndo(): void; onRedo(): void; onTool(tool: 'select' | 'connect'): void; onSnap(snap: boolean): void
  onZoom(percent: number): void; onFit(): void; onCopyAgent(): void; onChecklist(): void
}) {
  return <div className="editor-toolbar" role="toolbar" aria-label="Diagram editor">
    <button type="button" onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl+Z)">Undo</button>
    <button type="button" onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl+Y)">Redo</button>
    <span className="editor-divider" aria-hidden="true" />
    <button type="button" aria-pressed={tool === 'select'} onClick={() => onTool('select')}>Select</button>
    <button type="button" aria-pressed={tool === 'connect'} onClick={() => onTool('connect')} title="Drag from the edge of one box to another">Connect</button>
    <span className="editor-divider" aria-hidden="true" />
    <label>Zoom <select aria-label="Zoom" defaultValue="" onChange={event => { if (event.target.value) onZoom(Number(event.target.value)); event.target.value = '' }}>
      <option value="" disabled>100%</option>{[50, 75, 100, 150].map(value => <option key={value} value={value}>{value}%</option>)}</select></label>
    <button type="button" onClick={onFit}>Fit</button>
    <label className="editor-check"><input type="checkbox" checked={snap} onChange={event => onSnap(event.target.checked)} /> Grid</label>
    <span className="editor-spacer" />
    {busy ? <span className="editor-working" role="status">Working… checking the code</span> : notice && <span className="editor-notice" role="status">{notice}</span>}
    <button type="button" className="primary" onClick={onCopyAgent}>Copy for agent</button>
    <button type="button" onClick={onChecklist}>Export checklist</button>
  </div>
}
