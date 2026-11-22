import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { CircleHelp, Database, GitBranch, Map as MapIcon, Menu, Palette, PanelRight, Settings as SettingsIcon, TriangleAlert } from 'lucide-react'
import { countOf, diagramSummary, featureName, featureStory, featureSummary, list, stepHeadline } from '../src/explain/index.js'
import { explainTeachingStep, preferredFeature } from '../src/explain/steps.js'
import type { Location } from '../src/shared/index.js'
import type { ProjectView } from '../src/shared/local.js'
import { preset, type Settings } from '../src/shared/preferences.js'
import type { SectionKey } from '../src/shared/appearance.js'
import { useAppearance } from './appearance.js'
import type { NoteTarget } from '../src/changes/operations.js'
import { Decisions } from './Decisions.js'
import { DesignPanel, type Connection } from './DesignPanel.js'
import { designFlowGraph, withPlans } from './designGraph.js'
import { useWorkspace } from './useWorkspace.js'
import { Canvas } from './Canvas.js'
import { appGraph, databaseGraph, databaseHub, flowGraph, mapGroups, mapPageSize, overviewPageSize, type Selection } from './graphs.js'
import { PreferenceFields } from './Onboarding.js'
import { Guess, ModelDetails, Source, StepExplanation } from './Reading.js'

type View = 'feature' | 'map' | 'database' | 'unknowns' | 'settings'

export function Workspace({ project, settings, save, onOpenProject, onExport, saving, onRescan }: {
  project: ProjectView; settings: Settings; save: (settings: Settings) => void; onOpenProject?: () => void; onExport?: () => void; saving: boolean; onRescan?: (project: ProjectView) => void
}) {
  const actions = useWorkspace(project, onRescan)
  const facts = project.facts
  const appearance = useAppearance()
  const { layout } = appearance.value
  const [peek, setPeek] = useState(false)
  const detailsHidden = layout.details === 'hidden' && !peek
  const detailsPlace = detailsHidden ? 'hidden' : layout.details === 'hidden' ? 'right' : layout.details
  const [view, setView] = useState<View>(facts.features.length ? 'feature' : facts.models.length ? 'database' : 'map')
  const [featureId, setFeatureId] = useState(preferredFeature(facts.features)?.id ?? '')
  const [mode, setMode] = useState(settings.preferences.opensOn)
  const [query, setQuery] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  const [connection, setConnection] = useState<Connection>()
  const [supportingId, setSupportingId] = useState('')
  const [expanded, setExpanded] = useState(new Set<string>())
  const [group, setGroup] = useState('')
  const [mapPage, setMapPage] = useState(0)
  const hub = useMemo(() => databaseHub(facts), [facts])
  const [modelFocus, setModelFocus] = useState(hub)
  const [expandedModels, setExpandedModels] = useState(new Set<string>())
  const [diagnostic, setDiagnostic] = useState<Location>()
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const [showSteps, setShowSteps] = useState(false)
  const feature = facts.features.find(feature => feature.id === featureId) ?? preferredFeature(facts.features)
  const dense = mode === 'design'
  const editable = dense && !!project.workspaceId
  const graphKey = view === 'feature' ? 'feature:' + (feature?.id ?? '') : view === 'database' ? 'database' : 'map:' + group
  const groups = useMemo(() => mapGroups(facts), [facts])
  const baseGraph = useMemo(() => {
    if (view === 'feature' && feature) return editable ? designFlowGraph(feature) : flowGraph(feature, settings.preferences.detail === 'main', dense, expanded)
    if (view === 'map') return appGraph(facts, groups, group, mapPage, dense)
    if (view === 'database') return databaseGraph(facts, dense, expandedModels, modelFocus)
  }, [view, feature, settings.preferences.detail, dense, expanded, facts, groups, group, mapPage, expandedModels, modelFocus, editable])
  const graph = useMemo(() => baseGraph && editable ? withPlans(baseGraph, view, feature?.id,
    actions.data?.changes ?? [], actions.data?.layout[graphKey]) : baseGraph,
  [baseGraph, editable, view, feature?.id, actions.data, graphKey])
  const selectedModel = selection?.kind === 'model' ? facts.models.find(model => model.name === selection.id) : undefined
  const selectedPage = selection?.kind === 'page' ? facts.pages.find(page => page.file === selection.id) : undefined
  const steps = graph?.steps ?? []
  const active = selection?.kind === 'step' ? steps.find(step => selection.ids.some(id => step.ids.includes(id)))
    : selection?.kind === 'step-summary' ? steps.find(step => step.id === selection.id) : steps.find(step => step.guard) ?? steps[0]
  const chosenSteps = feature && active ? (active.details ?? active.ids).flatMap(id => feature.nodes.find(node => node.id === id) ?? []) : []
  const explicitId = supportingId || (selection?.kind === 'step' && selection.ids.length === 1 && active?.kind !== 'helper' ? selection.ids[0] : '')
  const step = chosenSteps.find(node => node.id === explicitId) ?? (active?.kind === 'helper' ? undefined : chosenSteps[0])
  const allOutside = facts.features.flatMap(feature => (feature.outside ?? []).map(site => ({ site, feature })))
  const allUnknowns = facts.features.flatMap(feature => feature.unknowns.map(unknown => ({ unknown, feature })))
  const guess = view === 'feature' && feature && mode === 'learn' && settings.preferences.guessFirst
  const answer = feature ? answers[feature.id] : undefined
  const guessing = guess && !answer
  const search = query.trim().toLowerCase()
  const filtered = facts.features.filter(item => !search || (featureName(item) + ' ' + item.name + ' ' + item.file + ' ' + item.reads.join(' ') + ' ' + item.writes.map(write => write.model).join(' ')).toLowerCase().includes(search))
  const shown = showSteps || search ? filtered : filtered.slice(0, 20)
  const pageCount = Math.max(1, Math.ceil((groups.get(group)?.features.size ?? groups.size) / (group ? mapPageSize : overviewPageSize)))
  const currentTitle = view === 'feature' && feature ? featureName(feature)
    : { feature: 'Features', map: 'App map', database: 'Database', unknowns: 'Unknowns', settings: 'Settings' }[view]

  function navigate(next: View) {
    setView(next)
    setSelection(undefined)
    setConnection(undefined)
    setDiagnostic(undefined)
    setSupportingId('')
    setDrawer(false)
    if (next === 'database') setModelFocus(hub)
  }
  function openFeature(id: string) {
    navigate('feature')
    setFeatureId(id)
    setExpanded(new Set())
  }
  function focusGroup(id: string) {
    setGroup(id)
    setMapPage(0)
    setSelection(undefined)
    setConnection(undefined)
  }
  function select(item: Selection) {
    if (item.kind === 'feature' && !editable) openFeature(item.id)
    else if (item.kind === 'group' && !editable) focusGroup(item.id)
    else { setSelection(item); setSupportingId('') }
  }
  const selectedId = selection?.kind === 'feature' ? 'feature:' + selection.id
    : selection?.kind === 'group' ? selection.id
    : selection?.kind === 'plan' ? 'plan:' + selection.id
    : editable && selection?.kind === 'step' ? selection.ids[0]
    : view === 'feature'
    ? (step?.id && graph?.nodes.some(node => node.id === 'exit:' + step.id) ? 'exit:' + step.id : active?.id)
    : view === 'database' ? selectedModel?.name
    : selectedModel ? 'model:' + selectedModel.name : selectedPage ? 'page:' + selectedPage.file : undefined
  const noteStep = selection?.kind === 'step' && feature?.nodes.find(node => node.id === selection.ids[0])
  const noteTarget: NoteTarget | undefined = selection?.kind === 'plan' ? { kind: 'plan', id: selection.id }
    : selection?.kind === 'feature' || selection?.kind === 'group' || selection?.kind === 'page' || selection?.kind === 'model'
    ? { kind: selection.kind, id: selection.id }
    : feature && view === 'feature' ? noteStep
      ? { kind: 'step', id: noteStep.id, feature: feature.id } : { kind: 'feature', id: feature.id } : undefined
  const selectedSymbol = view === 'feature' ? feature?.id : selectedModel && selectedModel.file + '#' + selectedModel.name
  const position = graph?.nodes.find(node => node.id === selectedId)?.position
  function openSymbol(symbol: string, kind: 'feature' | 'model') {
    if (kind === 'feature') { openFeature(symbol); return }
    const model = facts.models.find(item => item.file + '#' + item.name === symbol)
    if (model) { navigate('database'); setModelFocus(model.name); setSelection({ kind: 'model', id: model.name }) }
  }
  function connect(from: string, to: string) {
    setConnection(previous => ({ from, to, key: (previous?.key ?? 0) + 1 }))
  }

  const decisions = !dense && project.workspaceId
    ? <Decisions actions={actions} facts={facts} selected={selectedSymbol} open={openSymbol} /> : null
  const featureSections: Record<SectionKey, ReactNode> = {
    decisions,
    story: feature && settings.preferences.explanations !== 'off' ? <section className="reading-block"><h2>What happens</h2>
      <p className="feature-story">{featureStory(feature)}</p>
      <details><summary>Data effects and trigger locations</summary>
        <ul>{featureSummary(feature).map(line => <li key={line}>{line}</li>)}</ul>
        {feature.triggers.length > 0 && <ul>{feature.triggers.map((trigger, index) =>
          <li className="location" key={index}>{trigger.file}:{trigger.line}</li>)}</ul>}
      </details>
    </section> : null,
    steps: <section className="reading-block">
      <h2>Steps</h2>
      <ol className="step-list">{steps.map(item => <li key={item.id}>
        <button className="text-button" aria-current={active?.id === item.id ? 'step' : undefined}
          onClick={() => select(!item.ids.length ? { kind: 'step-summary', id: item.id } : { kind: 'step', ids: item.ids })}>{item.title}</button>
      </li>)}</ol>
    </section>,
    step: feature && active ? <section className="reading-block">
      <h2>Selected step</h2>
      {(chosenSteps.length > 1 || active.helper) && <div className="fold-controls">
        <label>Step detail <select value={step?.id ?? ''} onChange={event => setSupportingId(event.target.value)}>
          {active.helper && <option value="">Helper overview</option>}
          {chosenSteps.map(node => <option key={node.id} value={node.id}>{stepHeadline(feature, node)} · Line {node.line}</option>)}
        </select></label>
        {active.helper && <button onClick={() => {
          setExpanded(new Set([...expanded, active.helper!]))
          const target = step ?? chosenSteps.find(node => node.kind !== 'external') ?? chosenSteps[0]
          setSelection(target && { kind: 'step', ids: [target.id] })
        }}>Expand {active.title}</button>}
      </div>}
      <StepExplanation data={explainTeachingStep(feature, active, step)} node={step} preferences={settings.preferences} />
    </section> : null,
    source: active ? <section className="reading-block"><Source project={project} site={step ?? active.site} /></section> : null,
  }

  return <div className={['workspace', dense ? 'dense' : '', 'nav-' + layout.nav, 'details-' + detailsPlace].join(' ')}>
    <a className="skip-link" href="#workspace-content">Skip to diagram and details</a>
    <header className="topbar">
      <button className="nav-toggle" aria-expanded={drawer} aria-controls="navigation" onClick={() => setDrawer(!drawer)}><Menu aria-hidden /> Navigation</button>
      <div className="project-name"><strong>Pabalu</strong><span className="muted">{project.name}{project.readOnly ? ' · Read-only' : ''}</span></div>
      <div className="button-row mode-switch" aria-label="Workspace mode">
        <button aria-pressed={mode === 'learn'} onClick={() => setMode('learn')}>Learn</button>
        <button aria-pressed={mode === 'design'} onClick={() => setMode('design')}>Design</button>
      </div>
      {project.workspaceId && <button disabled={actions.busy} onClick={() => void actions.act('rescan', {})}>Rescan</button>}
      {layout.details === 'hidden' && <button aria-pressed={peek} onClick={() => setPeek(!peek)}><PanelRight aria-hidden /> Details</button>}
      {appearance.update && <button aria-expanded={appearance.open} onClick={() => appearance.setOpen(!appearance.open)}><Palette aria-hidden /> Customize</button>}
      {onOpenProject && <button className="open-project" onClick={onOpenProject}>Open project</button>}
    </header>
    <nav className={'navigation ' + (drawer ? 'is-open' : '')} id="navigation" aria-label="Project navigation">
      <button aria-current={view === 'map' ? 'page' : undefined} onClick={() => navigate('map')}><MapIcon aria-hidden />App map</button>
      <button aria-current={view === 'database' ? 'page' : undefined} onClick={() => navigate('database')}><Database aria-hidden />Database</button>
      <button aria-current={view === 'unknowns' ? 'page' : undefined} onClick={() => navigate('unknowns')}><TriangleAlert aria-hidden />Unknowns <span className="count">{allUnknowns.length}</span></button>
      {onOpenProject && <button aria-current={view === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}><SettingsIcon aria-hidden />Settings</button>}
      <h2><GitBranch aria-hidden />Features</h2>
      <label className="sr-only" htmlFor="feature-search">Search features</label>
      <input id="feature-search" type="search" placeholder="Search features" value={query} onChange={event => setQuery(event.target.value)} />
      {!shown.length && <p className="muted">{search ? 'No matching features.' : 'No features found.'}</p>}
      <ul className="feature-list">{shown.map(item => <li key={item.id}>
        <button title={item.file} aria-current={view === 'feature' && item.id === featureId ? 'page' : undefined} onClick={() => openFeature(item.id)}>
          <span>{featureName(item)}</span><small dir="rtl"><bdi>{item.file}</bdi></small>
        </button>
      </li>)}</ul>
      {!search && filtered.length > 20 && <button onClick={() => setShowSteps(!showSteps)}>{showSteps ? 'Show fewer features' : 'Show all ' + filtered.length + ' features'}</button>}
    </nav>
    <main className="content" id="workspace-content" tabIndex={-1}>
      {actions.error && <p className="app-message warning" role="alert">{actions.error}</p>}
      {onRescan && !project.readOnly && !project.workspaceId && <p className="banner">Workspace storage is unavailable. Check the per-user storage directory.</p>}
      <div className="view-heading"><h1>{currentTitle}</h1>
        {view === 'feature' && feature && <p className="location path" title={feature.file + ':' + feature.line}><bdi>{feature.file}:{feature.line}</bdi></p>}
      </div>
      {view === 'settings' ? <><SettingsPanel settings={settings} save={save} saving={saving} />
          {onExport && <section className="full-panel"><h2>Export</h2><p>The HTML file contains code from this project and works offline.</p>
            <button disabled={saving} onClick={onExport}>Download HTML</button></section>}</> :
        view === 'unknowns' ? <section className="full-panel" aria-label="Scan findings">
          <h2>Unknown effects</h2>
          {!allUnknowns.length && <p>No unknown effects were reported in the server actions and route handlers that were traced. Other code, such as page rendering, is not traced.</p>}
          <ul className="findings">{allUnknowns.map(({ unknown, feature }, index) => <li key={index}>
            <p className="warning">Unknown · {featureName(feature)}</p>
            <p>{unknown.reason}</p>
            <button className="text-button location" onClick={() => setDiagnostic(unknown)}>{unknown.file}:{unknown.line}</button>
            <button className="text-button" onClick={() => openFeature(feature.id)}>Open {featureName(feature)}</button>
          </li>)}</ul>
          {allOutside.length > 0 && <><h2>Outside the database</h2>
            <p>Pabalu does not follow these, so data could be read or changed there without showing in the diagrams.</p>
            <ul className="findings">{allOutside.map(({ site, feature }, index) => <li key={index}>
              <p>{featureName(feature)}: {site.reason}</p>
              <button className="text-button location" onClick={() => setDiagnostic(site)}>{site.file}:{site.line}</button>
            </li>)}</ul></>}
          <h2>Scan diagnostics</h2>
          {facts.diagnostics.length ? <ul className="findings">{facts.diagnostics.map((item, index) => <li key={index}>
            <p>{item.message}</p><button className="text-button location" onClick={() => setDiagnostic(item)}>{item.file}:{item.line}</button>
            <p className="muted">{item.message.startsWith('Unsupported') ? 'Open a Next.js App Router project that uses Prisma or Supabase.' : 'Check this location, then open the folder again to rescan.'}</p>
          </li>)}</ul> : <p>No scan diagnostics were reported.</p>}
          {diagnostic && <Source project={project} site={diagnostic} />}
        </section> :
          <div className="diagram-layout">
            <div className={'diagram-column' + (graph?.scrollHeight ? ' diagram-scroll' : '')}>
              {!facts.features.length && <p className="banner">No features found. Open a Next.js App Router folder with route handlers or server actions.</p>}
              {!facts.models.length && <p className="banner warning">No database schema found. Pabalu reads Prisma schemas and Supabase SQL, so it can't see what this app does with its data.</p>}
              {detailsHidden && view === 'feature' && !!feature?.unknowns.length && <p className="banner warning">
                <TriangleAlert aria-hidden /> {countOf(feature.unknowns.length, 'unknown effect')}. <button className="text-button" onClick={() => navigate('unknowns')}>View unknowns</button>
              </p>}
              {!!facts.diagnostics.length && <p className="banner">
                {facts.diagnostics.some(item => item.message.startsWith('Unsupported')) ? 'Unsupported framework or ORM detected. ' : 'The scan reported diagnostics. '}
                <button className="text-button" onClick={() => navigate('unknowns')}>View scan diagnostics</button>
              </p>}
              {view === 'map' && <div className="diagram-toolbar">
                <label>Route group <select value={group} onChange={event => focusGroup(event.target.value)}>
                  <option value="">All groups</option>{[...groups.keys()].map(label => <option key={label}>{label}</option>)}
                </select></label>
                {editable && selection?.kind === 'group' && <button onClick={() => focusGroup(selection.id)}>Open {selection.id}</button>}
                {editable && selection?.kind === 'feature' && <button onClick={() => openFeature(selection.id)}>Open feature</button>}
                {pageCount > 1 && <div className="button-row">
                  <button disabled={mapPage === 0} onClick={() => setMapPage(mapPage - 1)}>Previous</button>
                  <span>{mapPage + 1} of {pageCount}</span>
                  <button disabled={mapPage + 1 >= pageCount} onClick={() => setMapPage(mapPage + 1)}>Next</button>
                </div>}
              </div>}
              {view === 'database' && facts.models.length > 0 && <div className="diagram-toolbar">
                <label>Focus model <select value={modelFocus} onChange={event => {
                  setModelFocus(event.target.value)
                  setSelection(event.target.value ? { kind: 'model', id: event.target.value } : undefined)
                }}>
                  <option value="">All models</option>{facts.models.map(model => <option key={model.name}>{model.name}</option>)}
                </select></label>
                {graph && 'hiddenNeighbors' in graph && typeof graph.hiddenNeighbors === 'number' && graph.hiddenNeighbors > 0 &&
                  <span className="muted">{graph.hiddenNeighbors} more connected models in All models</span>}
                {facts.possibleRelations.length > 0 && <span className="legend"><i />Possible link</span>}
              </div>}
              {view === 'feature' && expanded.size > 0 && <div className="diagram-toolbar"><button onClick={() => { setExpanded(new Set()); setSelection(undefined); setSupportingId('') }}>Collapse expanded steps</button></div>}
              {guessing && feature && <Guess key={feature.id} feature={feature} models={facts.models} onAnswer={answer => setAnswers({ ...answers, [feature.id]: answer })} />}
              {!guessing && graph && <Canvas key={graphKey + ':' + mode} graph={graph} selected={selectedId}
                onConnect={editable && !actions.busy && (view === 'database' || view === 'feature') ? connect : undefined}
                onMove={editable && actions.data ? (node, position) => actions.act('layout', { graph: graphKey, node, position }) : undefined}
                label={view === 'map' ? 'App map canvas' : view === 'database' ? 'Database diagram' : 'Feature flowchart'} onSelect={select} />}
            </div>
            <aside className="inspector" aria-label="Explanation and source">
              {editable && <DesignPanel view={view} facts={facts} feature={feature} table={selectedModel?.name}
                target={noteTarget} actions={actions} connection={connection} selectedPlan={selection?.kind === 'plan' ? selection.id : undefined} />}
              {editable && actions.data && selectedId && position && <details className="reading-block">
                <summary>Move selected box</summary>
                <form className="workspace-form" key={JSON.stringify([selectedId, position])} onSubmit={event => {
                  event.preventDefault()
                  const values = new FormData(event.currentTarget)
                  void actions.act('layout', { graph: graphKey, node: selectedId, position: { x: Number(values.get('x')), y: Number(values.get('y')) } })
                }}>
                  <label>Horizontal position <input type="number" name="x" step="any" min={-100000} max={100000} required defaultValue={position.x} /></label>
                  <label>Vertical position <input type="number" name="y" step="any" min={-100000} max={100000} required defaultValue={position.y} /></label>
                  <button disabled={actions.busy}>Save position</button>
                </form>
              </details>}
              {dense && project.readOnly && <section className="reading-block"><h2>Design</h2><p>Open a local folder to edit diagrams.</p></section>}
              {view === 'feature' && feature && <>
                {feature.unknowns.length > 0 && <p className="warning"><TriangleAlert aria-hidden /> {feature.unknowns.length} unknown {feature.unknowns.length === 1 ? 'effect' : 'effects'}. <button className="text-button" onClick={() => navigate('unknowns')}>View unknowns</button></p>}
                {!guessing && <>
                  {guess && answer && <Guess key={feature.id} feature={feature} models={facts.models} answer={answer} onAnswer={() => {}} />}
                  {layout.order.filter(key => !layout.hidden.includes(key)).map(key => <Fragment key={key}>{featureSections[key]}</Fragment>)}
                  {onOpenProject && !settings.guessOffered && mode === 'learn' && <section className="reading-block"><h2><CircleHelp aria-hidden /> Guess first</h2>
                    <p>Want to predict which tables change before you see the flow?</p>
                    <div className="button-row">
                      <button disabled={saving} onClick={() => save({ ...settings, guessOffered: true, preferences: { ...settings.preferences, guessFirst: true } })}>Enable Guess first</button>
                      <button disabled={saving} onClick={() => save({ ...settings, guessOffered: true })}>Dismiss</button>
                    </div>
                  </section>}
                </>}
              </>}
              {(view === 'map' || view === 'database') && <>
                {settings.preferences.explanations !== 'off' && <section className="reading-block"><h2>{view === 'map' ? 'App map summary' : 'Database summary'}</h2>
                  <ul>{diagramSummary(facts, view).map(line => <li key={line}>{line}</li>)}</ul>
                  <details><summary>Tables read and written</summary>
                    <p>Reads {list(facts.features.flatMap(feature => feature.reads)) || 'none'}.</p>
                    <p>Writes {list(facts.features.flatMap(feature => feature.writes.map(write => write.model))) || 'none'}.</p>
                  </details>
                </section>}
                {selectedModel && <section className="reading-block"><h2>Model details</h2>{view === 'database' && selectedModel.fields.length > 4 && <button onClick={() => {
                    setExpandedModels(previous => { const next = new Set(previous); if (!next.delete(selectedModel.name)) next.add(selectedModel.name); return next })
                  }}>{expandedModels.has(selectedModel.name) ? 'Show fewer fields on diagram' : 'Show all fields on diagram'} ({countOf(selectedModel.fields.length, 'field')})</button>}<ModelDetails model={selectedModel} facts={facts} onFeature={openFeature} />
                  <Source project={project} site={selectedModel} />
                </section>}
                {selectedPage && <section className="reading-block"><h2>Page details</h2><p>{selectedPage.route}</p><Source project={project} site={selectedPage} /></section>}
                {!selection && <p className="muted">{view === 'map' ? group ? 'Choose a feature to follow its steps, or choose a table to see its fields.' : 'Choose a route group to see pages, features and the data they touch.' : 'Choose a model to see fields and relations.'}</p>}
              </>}
              {(view !== 'feature' || !feature || guessing) && !layout.hidden.includes('decisions') && decisions}
            </aside>
          </div>}
    </main>
  </div>
}

function SettingsPanel({ settings, save, saving }: { settings: Settings; save: (settings: Settings) => void; saving: boolean }) {
  const [value, setValue] = useState(settings.preferences)
  return <form className="full-panel settings-panel" onSubmit={event => { event.preventDefault(); save({ ...settings, preferences: value }) }}>
    <label>Preset <select value={value.preset} onChange={event => setValue(preset(event.target.value === 'senior' ? 'senior' : 'beginner'))}>
      <option value="beginner">Beginner</option><option value="senior">Senior</option>
    </select></label>
    <PreferenceFields value={value} onChange={setValue} />
    <div className="button-row"><button className="primary" disabled={saving}>Save settings</button>
      <button type="button" disabled={saving} onClick={() => {
        const reset = preset(value.preset)
        setValue(reset)
        save({ ...settings, preferences: reset })
      }}>Reset</button></div>
  </form>
}
