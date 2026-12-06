import { useId, useState } from 'react'
import { Check, FilePenLine } from 'lucide-react'
import type { Change, Operation } from '../../src/changes/operations.js'
import { kindLabels, stateLabels } from './labels.js'
import type { BoxRef } from './palette.js'
import { buttonsFor, checkedAgainst } from './ui.js'

export type Action = 'ready' | 'unready' | 'approve' | 'done' | 'undone'
const actions: Record<string, Action | 'delete'> = {
  'Mark ready': 'ready', 'Back to draft': 'unready', Approve: 'approve', 'Mark done by hand': 'done', 'Mark not done': 'undone', Delete: 'delete',
}

/** The right-hand panel of the editor: what the selected boxes are and what can be done with them. */
export function Properties({ boxes, changes, busy, onAct, onRename, onEditField, onPlanRename, onPlanRemoval, onNote }: {
  boxes: BoxRef[]; changes: Change[]; busy: boolean
  onAct(changes: Change[], action: Action | 'delete'): void
  onRename(box: BoxRef, name: string): void
  onEditField(change: Change, operation: Extract<Operation, { kind: 'add_field' }>): void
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
  if (!change && box.ai) {
    return <section className="reading-block editor-properties"><h2>{box.name}</h2><p className="muted"><span className="ai-chip">AI-read</span> Your agent says this is a {box.kind}. Pabalu checked only that the cited code exists.</p>
      <p className="muted">Plans need code Pabalu reads. To add a note, open Advanced: create a change by form below and choose Note.</p></section>
  }
  if (!change) {
    return <section className="reading-block editor-properties"><h2>{box.name}</h2><p className="muted">In the code: {box.kind}.</p>
      <div className="button-row">
        {box.kind === 'table' && <><button type="button" className="primary" onClick={() => onPlanRename(box)}>Plan a rename</button><button type="button" className="primary" onClick={() => onPlanRemoval(box)}>Plan a removal</button></>}
        {box.kind === 'step' && !box.entry && <button type="button" className="primary" onClick={() => onPlanRemoval(box)}>Plan a removal</button>}
        {(box.kind === 'table' || box.kind === 'page' || box.kind === 'step') && <button type="button" className="explain" onClick={() => onNote(box)}>Add a note</button>}
      </div></section>
  }
  if (change.operation.kind === 'add_field') return <FieldProperties key={change.id + change.version} change={change} field={change.operation}
    busy={busy} onSave={op => onEditField(change, op)} onAction={label => onAct([change], actions[label])} />
  return <section className="reading-block editor-properties" aria-label="Planned change">
    <span className={'provenance draft-label state-' + change.state}>{stateLabels[change.state]} change</span>
    <h2>{kindLabels[change.operation.kind]}</h2>
    <label>Name <input key={change.id + box.name} defaultValue={box.name} onKeyDown={event => { if (event.key === 'Enter') onRename(box, event.currentTarget.value) }} /></label>
    <p>State <span className={'record-label state-' + change.state}>{stateLabels[change.state]}</span>{change.markedByHand && <span className="record-label">Marked by you</span>}</p>
    <p>Checked against code: <strong>{checkedAgainst(change)}</strong></p>
    <p><strong>Before</strong> {change.before}</p><p><strong>After</strong> {change.after}</p>
    {change.location && <p className="location">{change.location.file}:{change.location.line}</p>}
    {change.detail && <p className="warning">{change.detail}</p>}
    <div className="button-row">{buttonsFor(change).map(label => <button key={label} type="button" disabled={busy} onClick={() => onAct([change], actions[label])}>{label}</button>)}</div>
  </section>
}

type Field = Extract<Operation, { kind: 'add_field' }>
function FieldProperties({ change, field, busy, onSave, onAction }: {
  change: Change; field: Field; busy: boolean; onSave(next: Field): void; onAction(label: string): void
}) {
  const [name, setName] = useState(field.field)
  const [type, setType] = useState(field.type)
  const [optional, setOptional] = useState(field.optional)
  const typeChoices = useId()
  const editable = change.state === 'draft'
  const dirty = name !== field.field || type !== field.type || optional !== field.optional
  return <section className="reading-block editor-properties field-properties" aria-label="Planned change">
    <span className={'provenance draft-label state-' + change.state}><FilePenLine aria-hidden />{stateLabels[change.state]} change</span><h2>Add field</h2>
    <div className="field-model"><small>Model</small><strong>{field.table}</strong></div>
    <form onSubmit={event => { event.preventDefault(); if (dirty && editable) onSave({ ...field, field: name, type, optional }) }}>
      <label>Field name <input value={name} onChange={event => setName(event.target.value)} required maxLength={128}
        pattern="[A-Za-z_][A-Za-z_0-9]*" readOnly={!editable} /></label>
      <label>Type <input list={typeChoices} value={type} onChange={event => setType(event.target.value)} required maxLength={128}
        pattern="[A-Za-z_][A-Za-z_0-9]*" readOnly={!editable} /></label>
      <datalist id={typeChoices}>{['String', 'Int', 'BigInt', 'Float', 'Decimal', 'Boolean', 'DateTime', 'Json', 'Bytes'].map(value => <option key={value} value={value} />)}</datalist>
      <label className="field-optional"><input type="checkbox" checked={optional} disabled={!editable || field.list}
        onChange={event => setOptional(event.target.checked)} /> Optional field</label>
      {field.list && <p>Array field</p>}
      {dirty && editable && <button disabled={busy}>Save changes</button>}
    </form>
    {editable && <p className="handoff-hint">Mark this draft ready to include it in your agent handoff.</p>}
    {change.detail && <p className="warning">{change.detail}</p>}
    <div className="button-row">{buttonsFor(change).filter(label => label !== 'Delete').map(label =>
      <button key={label} className={label === 'Mark ready' ? 'primary' : undefined} disabled={busy || dirty} onClick={() => onAction(label)}>{label === 'Mark ready' && <Check aria-hidden />}{label}</button>)}</div>
    {change.location && <div className="field-origin"><small>Underlying model</small><p className="location">{change.location.file}:{change.location.line}</p></div>}
    <details><summary>Change details</summary><p><strong>Before</strong> {change.before}</p><p><strong>After</strong> {change.after}</p>
      <p>Checked against code: {checkedAgainst(change)}</p>
      <button type="button" disabled={busy} onClick={() => onAction('Delete')}>Delete</button>
    </details>
  </section>
}
