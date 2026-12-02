import { useState, type FormEvent } from 'react'
import { stepHeadline } from '../src/explain/index.js'
import type { Change, ChangeState, NoteTarget, Operation } from '../src/changes/operations.js'
import type { Feature, ProjectFacts } from '../src/shared/index.js'
import type { WorkspaceActions } from './useWorkspace.js'
import { kindLabels } from './editor/labels.js'
import { ChecklistDialog } from './editor/ChecklistDialog.js'
import { summary } from './editor/checklist.js'

const kinds = kindLabels
const labels: Record<ChangeState, string> = {
  proposed: 'Proposed', draft: 'Draft', ready: 'Ready', pending: 'Pending', matches_code: 'Matches code',
  needs_human_check: 'Needs human check', conflict: 'Conflict', done: 'Done',
}
const schemaKinds = [
  'add_table', 'remove_table', 'rename_table', 'add_field', 'remove_field', 'rename_field',
  'add_relation', 'remove_relation', 'rename_relation',
] as const
const flowKinds = ['add_step', 'remove_step', 'reconnect_step'] as const
const pageKinds = ['add_page', 'connect_page', 'add_outside_call'] as const
const sharedKinds = ['add_shared_file'] as const
const infraKinds = ['add_service'] as const
const pipelineKinds = ['add_script', 'add_ci_step'] as const

export type Connection = { from: string; to: string; key: number }
/** The address of the page a connection starts from, in the area view. */
function pageRoute(from: string, facts: ProjectFacts) {
  if (from.startsWith('plan-page:')) return from.slice('plan-page:'.length)
  return from.startsWith('page:') ? facts.pages.find(page => page.file === from.slice('page:'.length))?.route ?? '' : ''
}
type Editing = {
  view: 'database' | 'feature' | 'map' | 'structure' | 'infrastructure' | 'pipeline'
  facts: ProjectFacts
  feature?: Feature
  table?: string
  /** The address of the page whose data flow is open. */
  route?: string
  /** A sequence message to add a step after. */
  after?: { stepId: string; key: number }
  target?: NoteTarget
  connection?: Connection
}

export function DesignPanel({ actions, selectedPlan, recordsOnly, readOnly, ...props }: Editing & {
  actions: WorkspaceActions; selectedPlan?: string; recordsOnly?: boolean; readOnly?: boolean
}) {
  const { data, busy, act } = actions
  const [confirmDelete, setConfirmDelete] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [checklistOpen, setChecklistOpen] = useState(false)
  const ready = data?.changes.filter(change => change.ready && ['ready', 'pending', 'needs_human_check'].includes(change.state)) ?? []
  function transition(change: Change, action: string) {
    void act('change-action', { id: change.id, version: change.version, action })
  }
  if (recordsOnly) return <section className="reading-block changes-list">
    <header><h2>Changes in this project</h2>{!!data?.changes.length && <button onClick={() => setChecklistOpen(true)}>Export checklist</button>}</header>
    {!data ? <p role="status">{readOnly ? 'No project changes are available.' : 'Loading changes…'}</p> : data.changes.length === 0 ? <p className="muted">No changes yet.</p>
      : data.changes.map(change => {
        const op = change.operation
        return <details key={change.id} className={'change-row' + (selectedPlan === change.id ? ' is-selected' : '')}>
          <summary><strong>{op.kind === 'add_field' ? 'Add ' + op.table + '.' + op.field : summary(op)}</strong>
            <span>{op.kind === 'add_field' ? (op.optional ? 'Optional ' : '') + op.type + (op.list ? '[]' : '') : kinds[op.kind]}</span>
            <span>{change.author === 'human' ? 'You' : 'Agent'}</span><span className={'record-label state-' + change.state}>{labels[change.state]}</span></summary>
          <div><p><strong>Before</strong> {change.before}</p><p><strong>After</strong> {change.after}</p>
            {change.location && <p className="location">{change.location.file}:{change.location.line}</p>}
            {change.detail && <p>{change.detail}</p>}
            {!readOnly && ['draft', 'proposed'].includes(change.state) && <button disabled={busy} onClick={() => transition(change, 'ready')}>Mark ready</button>}
          </div>
        </details>
      })}
    {!!ready.length && !readOnly && <div className="button-row"><button onClick={async () => {
      const text = ready.map(change => [summary(change.operation), change.after,
        change.location && change.location.file + ':' + change.location.line].filter(Boolean).join('\n')).join('\n\n')
      try { await navigator.clipboard.writeText(text); setCopyStatus('Ready changes copied.') }
      catch { setChecklistOpen(true); setCopyStatus('Select the ready changes in the checklist to copy them.') }
    }}>Copy ready changes</button><span role="status">{copyStatus}</span></div>}
    {checklistOpen && data && <ChecklistDialog changes={data.changes} onClose={() => setChecklistOpen(false)} />}
  </section>
  return <section className="reading-block">
    <h2>Changes</h2>
    {data ? <>
      <details className="change-creator" key={props.connection?.key ?? props.after?.key} open={props.connection || props.after ? true : undefined}>
        <summary>Create a change</summary>
        <EditForm key={JSON.stringify([props.view, props.feature?.id, props.table, props.route, props.after?.key, props.connection?.key])} {...props} actions={actions} />
      </details>
      {!!ready.length && !readOnly && <div className="agent-handoff">
        <p>Send this prompt to your connected agent to apply the ready changes.</p>
        <div className="button-row"><code>apply my design changes</code>
          <button type="button" onClick={() => void (async () => {
            try {
              await navigator.clipboard.writeText('apply my design changes')
              setCopyStatus('Agent prompt copied.')
            } catch { setCopyStatus('Copy the prompt from the text above.') }
          })()}>Copy agent prompt</button></div>
        <p role="status">{copyStatus}</p>
      </div>}
      {!data.changes.length && <p className="muted">No changes yet.</p>}
      <ul className="workspace-records">{data.changes.map(change => <li key={change.id} className={selectedPlan === change.id ? 'chosen-record' : undefined}>
        <strong>{change.operation.kind === 'add_field' ? 'Add ' + change.operation.table + '.' + change.operation.field : kinds[change.operation.kind]}</strong> <span className={'record-label state-' + change.state}>{labels[change.state]}</span>
        {change.approved && <span className="record-label">Approved</span>}
        <p><strong>Before</strong> {change.before}</p><p><strong>After</strong> {change.after}</p>
        {change.location && <p className="location">{change.location.file}:{change.location.line}</p>}
        {change.detail && <p className="warning">{change.detail}</p>}
        {!readOnly && <div className="button-row">
          {(change.state === 'draft' || change.state === 'proposed') &&
            <button disabled={busy} onClick={() => transition(change, 'ready')}>Mark ready</button>}
          {change.ready && !change.approved && ['ready', 'pending', 'needs_human_check'].includes(change.state) &&
            <button disabled={busy} onClick={() => transition(change, 'approve')}>Approve</button>}
          {change.state === 'needs_human_check' && <button disabled={busy} onClick={() => transition(change, 'done')}>Confirm done</button>}
          {confirmDelete !== change.id && <button disabled={busy} onClick={() => setConfirmDelete(change.id)}>Delete</button>}
        </div>}
        {confirmDelete === change.id && <div className="project-remove">
          <p>Delete this change from the plan?</p>
          <div className="button-row">
            <button disabled={busy} onClick={() => {
              void act('change-action', { id: change.id, version: change.version, action: 'delete' }).then(deleted => {
                if (deleted) setConfirmDelete('')
              })
            }}>Delete change</button>
            <button disabled={busy} onClick={() => setConfirmDelete('')}>Cancel</button>
          </div>
        </div>}
      </li>)}</ul>
    </> : <p role="status">{readOnly ? 'No project changes are available.' : 'Loading changes...'}</p>}
  </section>
}

function EditForm({ view, facts, feature, table: selected, route: openRoute, after, target, connection, actions }: Editing & { actions: WorkspaceActions }) {
  const available: Operation['kind'][] = view === 'database' ? [...schemaKinds] : view === 'feature' && feature ? [...flowKinds] : view === 'map' ? [...pageKinds] : view === 'structure' ? [...sharedKinds] : view === 'infrastructure' ? [...infraKinds] : view === 'pipeline' ? [...pipelineKinds] : []
  if (target) available.push('note')
  const [kind, setKind] = useState<Operation['kind'] | undefined>(connection ? view === 'database' ? 'add_relation' : view === 'map' ? 'connect_page' : 'reconnect_step' : view === 'map' && openRoute ? 'add_outside_call' : after ? 'add_step' : undefined)
  const [table, setTable] = useState(connection?.from ?? selected ?? facts.models.find(model => model.kind === 'model')?.name ?? '')
  const [from, setFrom] = useState(connection?.from ?? '')
  const chosen = kind && available.includes(kind) ? kind : available[0]
  const tables = facts.models.filter(model => model.kind === 'model')
  const fields = tables.find(model => model.name === table)?.fields ?? []
  const relations = facts.declaredRelations.filter(link => link.from === table)
  const sqlSchema = !!facts.models.find(model => model.name === table)?.file.endsWith('.sql')
  const nodes = feature?.nodes ?? []
  const outgoing = [...new Set(feature?.edges.filter(edge => edge.from === from).map(edge => edge.to))]
  const stepOptions = (ids?: string[]) => nodes.filter(node => !ids || ids.includes(node.id)).map(node =>
    <option key={node.id} value={node.id}>{stepHeadline(feature!, node)} (line {node.line})</option>)
  const name = (label: string, key: string) => <label>{label} <input name={key} required maxLength={128} pattern="[A-Za-z_][A-Za-z_0-9]*" /></label>
  const schema = chosen && (schemaKinds as readonly string[]).includes(chosen)
  const hasTable = !!tables.length
  if (!chosen) return <p>Select a node to add a note.</p>

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const text = (key: string) => String(values.get(key) ?? '').trim()
    let operation: Operation
    switch (chosen) {
      case 'add_table': operation = { kind: chosen, table: text('tableName') }; break
      case 'remove_table': operation = { kind: chosen, table }; break
      case 'rename_table': operation = { kind: chosen, table, to: text('to') }; break
      case 'add_field':
        operation = { kind: chosen, table, field: text('fieldName'), type: text('type'), optional: text('shape') === 'optional',
          list: text('shape') === 'list', default: text('default') || undefined }; break
      case 'remove_field':
      case 'remove_relation': operation = { kind: chosen, table, field: text('field') }; break
      case 'rename_field':
      case 'rename_relation': operation = { kind: chosen, table, field: text('field'), to: text('to') }; break
      case 'add_relation': operation = { kind: chosen, table, field: text('fieldName'), to: text('to') }; break
      case 'add_step': operation = { kind: chosen, feature: feature!.id, after: text('after') || undefined, text: text('text') }; break
      case 'remove_step': operation = { kind: chosen, feature: feature!.id, step: text('step') }; break
      case 'reconnect_step':
        operation = { kind: chosen, feature: feature!.id, from, previous: text('previous'), to: text('to') }; break
      case 'add_page': operation = { kind: chosen, route: text('route') }; break
      case 'add_script': operation = { kind: chosen, name: text('scriptName') }; break
      case 'add_ci_step': operation = { kind: chosen, script: text('scriptName') }; break
      case 'add_service': operation = { kind: chosen, name: text('serviceName') }; break
      case 'add_shared_file': operation = { kind: chosen, route: text('route'), file: text('file') }; break
      case 'add_outside_call': operation = { kind: chosen, route: text('route'), service: text('service') }; break
      case 'connect_page': operation = { kind: chosen, route: text('route'), table: text('tableName'), use: text('use') as 'shows' | 'saves' | 'shows_and_saves' }; break
      case 'note': if (!target) return; operation = { kind: chosen, target, text: text('text') }; break
      default: return
    }
    if (await actions.act('change', operation)) form.reset()
  }

  return <form className="workspace-form" key={chosen} onSubmit={create}>
    <label>Change type <select value={chosen} onChange={event => setKind(event.target.value as Operation['kind'])}>
      {available.map(kind => <option key={kind} value={kind}>{kinds[kind]}</option>)}
    </select></label>
    {schema && (chosen === 'add_table' ? name('Table name', 'tableName') : <>
      <label>Table <select value={table} onChange={event => setTable(event.target.value)} required>
        {!hasTable && <option value="">No tables found</option>}{tables.map(model => <option key={model.name}>{model.name}</option>)}
      </select></label>
      {chosen === 'rename_table' && name('New table name', 'to')}
      {(chosen === 'add_field' || chosen === 'add_relation') && name('Field name', 'fieldName')}
      {chosen === 'add_field' && <>
        {name(sqlSchema ? 'Column type' : 'Prisma type', 'type')}
        <label>Field shape <select name="shape"><option value="required">Required</option><option value="optional">Optional</option><option value="list">List</option></select></label>
        <label>Default value <input name="default" maxLength={2000} placeholder={sqlSchema ? 'SQL expression' : 'Prisma expression'} /></label>
      </>}
      {(chosen === 'remove_field' || chosen === 'rename_field') && <label>Field <select key={table} name="field" required>
        <option value="">Choose a field</option>{fields.filter(field => !relations.some(link => link.field === field.name)).map(field => <option key={field.name}>{field.name}</option>)}
      </select></label>}
      {chosen === 'add_relation' && <label>Target table <select name="to" required defaultValue={connection?.to ?? ''}>
        <option value="">Choose a target</option>{tables.map(model => <option key={model.name}>{model.name}</option>)}
      </select></label>}
      {(chosen === 'remove_relation' || chosen === 'rename_relation') && <label>Relation <select key={table} name="field" required>
        <option value="">Choose a relation</option>{relations.map(link => <option key={link.field} value={link.field}>{link.field} ({link.to})</option>)}
      </select></label>}
      {chosen === 'rename_field' && name('New field name', 'to')}
      {chosen === 'rename_relation' && name('New relation name', 'to')}
    </>)}
    {(chosen === 'add_page' || chosen === 'connect_page' || chosen === 'add_outside_call' || chosen === 'add_shared_file') && <label>Page address <input name="route" required maxLength={512} pattern="/[^\s]*"
      placeholder="/classes" defaultValue={chosen === 'connect_page' && connection ? pageRoute(connection.from, facts) : chosen === 'add_page' ? '' : openRoute ?? ''} list="known-routes" />
      <datalist id="known-routes">{[...new Set(facts.pages.map(page => page.route))].map(route => <option key={route} value={route} />)}</datalist></label>}
    {(chosen === 'add_script' || chosen === 'add_ci_step') && <label>Script name <input name="scriptName" required maxLength={60} placeholder={chosen === 'add_script' ? 'db:seed' : 'lint'} /></label>}
    {chosen === 'add_service' && <label>Service name <input name="serviceName" required maxLength={60} placeholder="stripe" /></label>}
    {chosen === 'add_shared_file' && <label>File path <input name="file" required maxLength={200} placeholder="lib/emails.ts" /></label>}
    {chosen === 'add_outside_call' && <label>Service name <input name="service" required maxLength={60} placeholder="stripe" /></label>}
    {chosen === 'connect_page' && <>
      <label>Table <select name="tableName" required defaultValue={connection?.to.startsWith('model:') ? connection.to.slice('model:'.length) : ''}>
        <option value="">Choose a table</option>{tables.map(model => <option key={model.name}>{model.name}</option>)}</select></label>
      <label>The page <select name="use"><option value="shows">shows this data</option><option value="saves">saves into it</option>
        <option value="shows_and_saves">shows and saves it</option></select></label>
    </>}
    {chosen === 'add_step' && <label>After step <select name="after" defaultValue={after?.stepId ?? ''}><option value="">Start of flow</option>{stepOptions()}</select></label>}
    {chosen === 'remove_step' && <label>Step <select name="step" required><option value="">Choose a step</option>
      {stepOptions(nodes.filter(node => node.kind !== 'entry').map(node => node.id))}</select></label>}
    {chosen === 'reconnect_step' && <>
      <label>From step <select value={from} onChange={event => setFrom(event.target.value)} required>
        <option value="">Choose a step</option>{stepOptions([...new Set(feature?.edges.map(edge => edge.from))])}</select></label>
      <label>Replace connection to <select key={from} name="previous" required defaultValue={outgoing.length === 1 ? outgoing[0] : ''}>
        <option value="">Choose the previous step</option>{stepOptions(outgoing)}</select></label>
      <label>Connect to <select key={from} name="to" required defaultValue={connection?.to ?? ''}>
        <option value="">Choose the new step</option>{stepOptions(nodes.filter(node => node.id !== from && !outgoing.includes(node.id)).map(node => node.id))}</select></label>
    </>}
    {chosen === 'note' && target && <p className="muted">Note on {target.kind === 'step' ? stepHeadline(feature!, nodes.find(node => node.id === target.id)!) : target.kind === 'plan' ? 'selected change' : target.kind === 'ai_fact' ? 'the selected AI-read fact' : target.id}</p>}
    {(chosen === 'add_step' || chosen === 'note') && <label>{chosen === 'note' ? 'Note' : 'Step description'} <textarea name="text" maxLength={2000} required /></label>}
    <button disabled={actions.busy || Boolean(schema && chosen !== 'add_table' && !hasTable)}>Save draft</button>
  </form>
}
