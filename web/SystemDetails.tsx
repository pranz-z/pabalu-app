import { useState, type FormEvent } from 'react'
import { countOf, featureName } from '../src/explain/index.js'
import type { ProjectFacts } from '../src/shared/index.js'
import { areaIdOf, type SystemView } from '../src/shared/system.js'
import type { PageFlow } from '../src/explain/pageflow.js'
import type { Selection } from './graphs.js'
import type { WorkspaceActions } from './useWorkspace.js'

function NameForm({ current, label, onSave, busy }: { current: string; label: string; onSave: (name: string) => Promise<boolean>; busy: boolean }) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
    if (name) await onSave(name)
  }
  return <form className="workspace-form" onSubmit={submit}>
    <label>{label} <input name="name" defaultValue={current} maxLength={80} required /></label>
    <button disabled={busy}>Save name</button>
  </form>
}

/** What the system view says about the selected area, data group, outside effect or page, and the edits for it. */
export function SystemDetails({ system, facts, selection, editable, actions, onFeature, flow, onFlow }: {
  system: SystemView; facts: ProjectFacts; selection?: Selection; editable: boolean; actions: WorkspaceActions; onFeature: (id: string) => void
  flow?: PageFlow; onFlow: (file: string) => void
}) {
  const [newArea, setNewArea] = useState(false)
  const label = (body: unknown) => actions.act('label', body)
  const area = selection?.kind === 'group' ? system.areas.find(item => item.id === selection.id) : undefined
  const group = selection?.kind === 'data-group' ? system.groups.find(item => item.id === selection.id) : undefined
  const outside = selection?.kind === 'outside' ? system.outside.find(item => item.id === selection.id) : undefined
  const page = selection?.kind === 'page' ? facts.pages.find(item => item.file === selection.id) : undefined
  const pageArea = page && system.areas.find(item => item.pages.includes(page))
  const word = system.mobile ? 'screen' : 'page'
  async function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!page) return
    const values = new FormData(event.currentTarget)
    const chosen = String(values.get('area') ?? '')
    const target = chosen === '__new' ? String(values.get('newArea') ?? '').trim() : chosen
    if (target) await label({ kind: 'move', route: page.route, area: target.startsWith('/') ? target : '/' + target })
  }
  return <>
    {system.missingMoves.length > 0 && <section className="reading-block">
      <h2>Moved {word}s not found</h2>
      <ul>{system.missingMoves.map(route => <li key={route}><p className="warning">{route} is saved as moved, but no page has this address now.</p>
        {editable && <button disabled={actions.busy} onClick={() => void label({ kind: 'move', route, area: areaIdOf(route) })}>Clear this move</button>}</li>)}</ul>
    </section>}
    {area && <section className="reading-block">
      <h2>{area.name}</h2>
      <p>{countOf(area.pages.length, word)} and {countOf(area.featureIds.length, 'feature')}.
        {area.unknowns > 0 && ' ' + countOf(area.unknowns, 'unknown effect') + ' in this area.'}</p>
      {area.sharedUnknowns > 0 && <p className="muted">{area.sharedUnknowns} of these belong to features that other areas also use, so they appear there too.</p>}
      {area.outside > 0 && <p className="muted">{countOf(area.outside, 'effect')} outside the database that Pabalu does not follow.</p>}
      <ul>{area.pages.map(item => <li key={item.file}>{item.route}</li>)}</ul>
      {system.areaLinks.some(link => link.area === area.id) && <><h3>Data this area uses</h3>
        <ul>{system.areaLinks.filter(link => link.area === area.id).map(link => <li key={link.group}>
          {system.groups.find(item => item.id === link.group)?.name}: {[
            link.use.shows && link.use.saves ? 'shows and saves' : link.use.shows ? 'shows' : link.use.saves ? 'saves' : '',
            [link.use.mayShow && 'may show', link.use.maySave && 'may save'].filter(Boolean).join(', '),
          ].filter(Boolean).join(', ')}</li>)}</ul></>}
      {editable && <NameForm key={area.id} current={area.name} label="Area name" busy={actions.busy} onSave={name => label({ kind: 'area', area: area.id, name })} />}
    </section>}
    {group && <section className="reading-block">
      <h2>{group.name}</h2>
      {group.outdated && <p className="warning">This name was saved for different tables. Check that it still fits.</p>}
      <p>{group.tables.join(', ')}</p>
      {editable && <NameForm key={group.id + group.tables.join()} current={group.name} label="Group name" busy={actions.busy}
        onSave={name => label({ kind: 'group', tables: group.tables, name })} />}
    </section>}
    {outside && <section className="reading-block">
      <h2>{outside.label}</h2>
      <p>Pabalu does not follow this, so data could be read or changed there without showing in the diagram.</p>
      <ul>{outside.featureIds.map(id => facts.features.find(item => item.id === id)).flatMap(item => item ? [item] : []).map(item =>
        <li key={item.id}><button className="text-button" onClick={() => onFeature(item.id)}>{featureName(item)}</button></li>)}</ul>
    </section>}
    {flow && <section className="reading-block">
      <h2>What happens on {flow.page.route}</h2>
      {flow.unknowns > 0 && <p className="warning">{countOf(flow.unknowns, 'unknown effect')} on this {word}.</p>}
      <ul>{flow.page.featureIds.map(id => facts.features.find(item => item.id === id)).flatMap(item => item ? [item] : []).map(item => {
        const lines = flow.arrows.filter(arrow => arrow.featureIds.includes(item.id)).map(arrow =>
          arrow.label + ': ' + (flow.stores.find(store => store.id === arrow.store)?.tables.join(', ') ?? arrow.store))
        return <li key={item.id}><button className="text-button" onClick={() => onFeature(item.id)}>{featureName(item)}</button>
          {lines.length > 0 ? <ul>{lines.map(line => <li key={line}>{line}</li>)}</ul> : <span className="muted"> shows or saves no tables</span>}</li>
      })}</ul>
      {flow.outside.length > 0 && <p>Outside the database: {flow.outside.map(item => item.label).join(', ')}. Pabalu does not know what is sent or received.</p>}
    </section>}
    {page && <section className="reading-block">
      <h2>Features on this {word}</h2>
      {!flow && <button onClick={() => onFlow(page.file)}>Open data flow</button>}
      {page.featureIds.length ? <ul>{page.featureIds.map(id => facts.features.find(item => item.id === id)).flatMap(item => item ? [item] : []).map(item =>
        <li key={item.id}><button className="text-button" onClick={() => onFeature(item.id)}>{featureName(item)}</button></li>)}</ul> : <p className="muted">No features were found for this {word}.</p>}
      {editable && <form className="workspace-form" key={page.file + (pageArea?.id ?? '')} onSubmit={move}>
        <label>Show this {word} in <select name="area" defaultValue={pageArea?.id ?? ''} onChange={event => setNewArea(event.target.value === '__new')}>
          {system.areas.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          <option value="__new">A new area...</option></select></label>
        {newArea && <label>New area address <input name="newArea" required maxLength={200} placeholder="/access" /></label>}
        <button disabled={actions.busy}>Move {word}</button>
      </form>}
    </section>}
  </>
}
