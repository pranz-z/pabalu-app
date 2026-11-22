import type { FormEvent } from 'react'
import { projectSymbols } from '../src/shared/workspace.js'
import type { ProjectFacts } from '../src/shared/index.js'
import type { WorkspaceActions } from './useWorkspace.js'

export function Decisions({ actions, facts, selected, open }: {
  actions: WorkspaceActions; facts: ProjectFacts; selected?: string; open: (symbol: string, kind: 'feature' | 'model') => void
}) {
  const { data, busy, act } = actions
  if (!data) return <section className="reading-block"><h2>Decisions</h2><p role="status">Loading decisions...</p></section>
  const known = projectSymbols(facts)
  const linked = selected ? data.decisions.filter(decision => decision.symbols.includes(selected)) : data.decisions
  const names = new Map(known.map(item => [item.id, item.name]))

  async function write(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const text = (key: string) => String(values.get(key) ?? '').trim()
    if (await act('decision', { choice: text('choice'), summary: text('summary'), reason: text('reason'),
      alternatives: text('alternatives') || undefined, tradeoff: text('tradeoff') || undefined, symbols: values.getAll('symbol') })) form.reset()
  }

  return <section className="reading-block">
    <h2>Decisions</h2>
    {!linked.length && <p>No decisions for {selected ? 'this symbol' : 'this project'}.</p>}
    <ul className="workspace-records">{linked.map(item => <li key={item.id}>
      <strong>{item.choice}</strong> <span className="record-label">{item.label}</span>
      <p>{item.summary}</p><p>{item.reason}</p>
      {item.alternatives && <p><strong>Rejected alternatives</strong> {item.alternatives}</p>}
      {item.tradeoff && <p><strong>Trade-off</strong> {item.tradeoff}</p>}
      <p className="muted">{item.symbols.map(id => names.get(id) ?? id).join(', ')}</p>
      {item.label === 'Outdated' && <p className="muted">Review the current code and write a new decision.</p>}
      {(item.label === 'AI, at the time' || item.label === 'AI, reconstructed') &&
        <button disabled={busy} onClick={() => void act('decision-confirm', { id: item.id, version: item.version })}>Confirm</button>}
    </li>)}</ul>
    {!!known.length && <details>
      <summary>Write a decision</summary>
      <form className="workspace-form" onSubmit={write} key={selected}>
        <label>Choice <input name="choice" required maxLength={2000} /></label>
        <label>Plain summary <textarea name="summary" required maxLength={2000} /></label>
        <label>Reason <textarea name="reason" required maxLength={2000} /></label>
        <label>Rejected alternatives <textarea name="alternatives" maxLength={2000} /></label>
        <label>Trade-off <textarea name="tradeoff" maxLength={2000} /></label>
        <label>Linked symbols <select name="symbol" multiple required defaultValue={selected ? [selected] : []} size={Math.min(6, Math.max(2, known.length))}>
          {known.map(item => <option key={item.id} value={item.id}>{item.name} ({item.file})</option>)}
        </select></label>
        <button disabled={busy}>Save decision</button>
      </form>
    </details>}
    <details>
      <summary>Unexplained code ({data.unexplained.length})</summary>
      {data.unexplained.length ? <ul className="step-list">{data.unexplained.map(item => <li key={item.id}>
        <button className="text-button" onClick={() => open(item.id, item.kind)}>{item.name}</button>
        <div className="location">{item.file}:{item.line}</div>
      </li>)}</ul> : <p>Every feature and model has a linked decision.</p>}
    </details>
  </section>
}
