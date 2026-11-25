import type { Change } from '../../src/changes/operations.js'
import { kindLabels, stateLabels } from './labels.js'
import type { BoxRef } from './palette.js'
import { buttonsFor, checkedAgainst } from './ui.js'

export type Action = 'ready' | 'unready' | 'approve' | 'done' | 'undone'
const actions: Record<string, Action | 'delete'> = {
  'Mark ready': 'ready', 'Back to draft': 'unready', Approve: 'approve', 'Mark done by hand': 'done', 'Mark not done': 'undone', Delete: 'delete',
}

/** The right-hand panel of the editor: what the selected boxes are and what can be done with them. */
export function Properties({ boxes, changes, busy, onAct, onRename, onPlanRename, onPlanRemoval, onNote }: {
  boxes: BoxRef[]; changes: Change[]; busy: boolean
  onAct(changes: Change[], action: Action | 'delete'): void
  onRename(box: BoxRef, name: string): void
  onPlanRename(box: BoxRef): void
  onPlanRemoval(box: BoxRef): void
  onNote(box: BoxRef): void
}) {
  if (!boxes.length) return <section className="reading-block editor-properties"><h2>Properties</h2><p className="muted">Select a box to see it here. Drag shapes from the palette to plan something new.</p></section>
  const planned = boxes.flatMap(box => changes.find(change => change.id === box.changeId) ?? [])
  if (boxes.length > 1) {
    const all = planned.length === boxes.length
    return <section className="reading-block editor-properties"><h2>{boxes.length} boxes selected</h2>
      {all ? <div className="button-row">
        <button type="button" disabled={busy} onClick={() => onAct(planned.filter(change => !change.ready), 'ready')}>Mark ready</button>
        <button type="button" disabled={busy} onClick={() => onAct(planned.filter(change => change.ready && !change.approved && change.state !== 'done'), 'unready')}>Back to draft</button>
        <button type="button" disabled={busy} onClick={() => onAct(planned, 'delete')}>Delete</button></div>
        : <p className="muted">Some of these are already in the code. Select only planned boxes to act on them together.</p>}
    </section>
  }
  const [box] = boxes
  const change = planned[0]
  if (!change) {
    return <section className="reading-block editor-properties"><h2>{box.name}</h2><p className="muted">In the code: {box.kind}.</p>
      <div className="button-row">
        {box.kind === 'table' && <><button type="button" onClick={() => onPlanRename(box)}>Plan a rename</button><button type="button" onClick={() => onPlanRemoval(box)}>Plan a removal</button></>}
        {box.kind === 'step' && !box.entry && <button type="button" onClick={() => onPlanRemoval(box)}>Plan a removal</button>}
        {(box.kind === 'table' || box.kind === 'page' || box.kind === 'step') && <button type="button" onClick={() => onNote(box)}>Add a note</button>}
      </div></section>
  }
  return <section className="reading-block editor-properties" aria-label="Planned change">
    <h2>{kindLabels[change.operation.kind]}</h2>
    <label>Name <input key={change.id + box.name} defaultValue={box.name} aria-label="Name" onKeyDown={event => { if (event.key === 'Enter') onRename(box, event.currentTarget.value) }} /></label>
    <p>State <span className={'record-label state-' + change.state}>{stateLabels[change.state]}</span>{change.markedByHand && <span className="record-label">Marked by you</span>}</p>
    <p>Checked against code: <strong>{checkedAgainst(change)}</strong></p>
    <p><strong>Before</strong> {change.before}</p><p><strong>After</strong> {change.after}</p>
    {change.location && <p className="location">{change.location.file}:{change.location.line}</p>}
    {change.detail && <p className="warning">{change.detail}</p>}
    <div className="button-row">{buttonsFor(change).map(label => <button key={label} type="button" disabled={busy} onClick={() => onAct([change], actions[label])}>{label}</button>)}</div>
  </section>
}
