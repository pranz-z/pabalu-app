import { useMemo, useState } from 'react'
import { CircleHelp, Database, GitBranch, Map as MapIcon, Menu, Settings as SettingsIcon, TriangleAlert } from 'lucide-react'
import { diagramSummary, explainStep, featureSummary, humanName } from '../src/explain/index.js'
import type { Location } from '../src/shared/index.js'
import type { ProjectView } from '../src/shared/local.js'
import { preset, type Settings } from '../src/shared/preferences.js'
import { Canvas } from './Canvas.js'
import { appGraph, databaseGraph, flowGraph, mapGroups, mapPageSize, overviewPageSize, type Selection } from './graphs.js'
import { PreferenceFields } from './Onboarding.js'
import { Guess, ModelDetails, preferredFeature, Source, StepExplanation } from './Reading.js'

type View = 'feature' | 'map' | 'database' | 'unknowns' | 'settings'

export function Workspace({ project, settings, save, onOpenProject, saving }: {
  project: ProjectView; settings: Settings; save: (settings: Settings) => void; onOpenProject?: () => void; saving: boolean
}) {
  const facts = project.facts
  const [view, setView] = useState<View>(facts.features.length ? 'feature' : facts.models.length ? 'database' : 'map')
  const [featureId, setFeatureId] = useState(preferredFeature(facts.features)?.id ?? '')
  const [mode, setMode] = useState(settings.preferences.opensOn)
  const [query, setQuery] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  const [supportingId, setSupportingId] = useState('')
  const [expanded, setExpanded] = useState(new Set<string>())
  const [group, setGroup] = useState('')
  const [mapPage, setMapPage] = useState(0)
  const [modelFocus, setModelFocus] = useState('')
  const [diagnostic, setDiagnostic] = useState<Location>()
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const [showSteps, setShowSteps] = useState(false)
  const feature = facts.features.find(feature => feature.id === featureId)
  const dense = mode === 'design'
  const groups = useMemo(() => mapGroups(facts), [facts])
  const graph = useMemo(() => {
    if (view === 'feature' && feature) return flowGraph(feature, settings.preferences.detail === 'main', dense, expanded)
    if (view === 'map') return appGraph(facts, groups, group, mapPage, dense)
    if (view === 'database') return databaseGraph(facts, dense)
  }, [view, feature, settings.preferences.detail, dense, expanded, facts, groups, group, mapPage])
  const selectedModel = selection?.kind === 'model' ? facts.models.find(model => model.name === selection.id) : undefined
  const selectedPage = selection?.kind === 'page' ? facts.pages.find(page => page.file === selection.id) : undefined
  const chosenSteps = feature && selection?.kind === 'step' ? feature.nodes.filter(node => selection.ids.includes(node.id)) : []
  const step = chosenSteps.find(node => node.id === supportingId) ?? chosenSteps[0] ?? feature?.nodes[0]
  const allUnknowns = facts.features.flatMap(feature => feature.unknowns.map(unknown => ({ unknown, feature })))
  const guess = view === 'feature' && feature && mode === 'learn' && settings.preferences.guessFirst
  const answer = feature ? answers[feature.id] : undefined
  const guessing = guess && !answer
  const search = query.trim().toLowerCase()
  const filtered = facts.features.filter(item => !search || (humanName(item.name) + ' ' + item.name + ' ' + item.file + ' ' + item.reads.join(' ') + ' ' + item.writes.map(write => write.model).join(' ')).toLowerCase().includes(search))
  const shown = showSteps || search ? filtered : filtered.slice(0, 20)
  const pageCount = Math.max(1, Math.ceil((groups.get(group)?.features.size ?? groups.size) / (group ? mapPageSize : overviewPageSize)))
  const currentTitle = view === 'feature' && feature ? humanName(feature.name)
    : { feature: 'Features', map: 'App map', database: 'Database', unknowns: 'Unknowns', settings: 'Settings' }[view]

  function navigate(next: View) {
    setView(next)
    setSelection(undefined)
    setDiagnostic(undefined)
    setSupportingId('')
    setDrawer(false)
    if (next === 'database') setModelFocus('')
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
  }
  function select(item: Selection) {
    if (item.kind === 'feature') openFeature(item.id)
    else if (item.kind === 'group') focusGroup(item.id)
    else { setSelection(item); setSupportingId('') }
  }
  const selectedId = view === 'feature' ? chosenSteps[0]?.id ?? step?.id : view === 'database' ? selectedModel?.name
    : selectedModel ? 'model:' + selectedModel.name : selectedPage ? 'page:' + selectedPage.file : undefined

  return <div className={'workspace ' + (dense ? 'dense' : '')}>
    <a className="skip-link" href="#workspace-content">Skip to diagram and details</a>
    <header className="topbar">
      <button className="nav-toggle" aria-expanded={drawer} aria-controls="navigation" onClick={() => setDrawer(!drawer)}><Menu aria-hidden /> Navigation</button>
      <div className="project-name"><strong>Codebase Explainer</strong><span className="muted">{project.name}</span></div>
      <div className="button-row mode-switch" aria-label="Workspace mode">
        <button aria-pressed={mode === 'learn'} onClick={() => setMode('learn')}>Learn</button>
        <button aria-pressed={mode === 'design'} onClick={() => setMode('design')}>Design</button>
      </div>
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
          <span>{humanName(item.name)}</span><small>{item.file}</small>
        </button>
      </li>)}</ul>
      {!search && filtered.length > 20 && <button onClick={() => setShowSteps(!showSteps)}>{showSteps ? 'Show fewer features' : 'Show all ' + filtered.length + ' features'}</button>}
    </nav>
    <main className="content" id="workspace-content" tabIndex={-1}>
      <div className="view-heading"><h1>{currentTitle}</h1>
        {view === 'feature' && feature && <p className="location">{feature.file}:{feature.line}</p>}
      </div>
      {view === 'settings' ? <SettingsPanel settings={settings} save={save} saving={saving} /> :
        view === 'unknowns' ? <section className="full-panel" aria-label="Scan findings">
          <h2>Unknown effects</h2>
          {!allUnknowns.length && <p>No unknown effects were reported. Open a feature to see its known effects.</p>}
          <ul className="findings">{allUnknowns.map(({ unknown, feature }, index) => <li key={index}>
            <p className="warning">Unknown · {humanName(feature.name)}</p>
            <p>{unknown.reason}</p>
            <button className="text-button location" onClick={() => setDiagnostic(unknown)}>{unknown.file}:{unknown.line}</button>
            <button className="text-button" onClick={() => openFeature(feature.id)}>Open {humanName(feature.name)}</button>
          </li>)}</ul>
          <h2>Scan diagnostics</h2>
          {facts.diagnostics.length ? <ul className="findings">{facts.diagnostics.map((item, index) => <li key={index}>
            <p>{item.message}</p><button className="text-button location" onClick={() => setDiagnostic(item)}>{item.file}:{item.line}</button>
            <p className="muted">{item.message.startsWith('Unsupported') ? 'Open a Next.js App Router project that uses Prisma.' : 'Check this location, then open the folder again to rescan.'}</p>
          </li>)}</ul> : <p>No scan diagnostics were reported.</p>}
          {diagnostic && <Source project={project} site={diagnostic} />}
        </section> :
          <div className="diagram-layout">
            <div className="diagram-column">
              {!facts.features.length && <p className="banner">No features found. Open a Next.js App Router folder with route handlers or server actions.</p>}
              {!facts.models.length && <p className="banner">No schema models found. Check that the project has a readable Prisma schema.</p>}
              {!!facts.diagnostics.length && <p className="banner">
                {facts.diagnostics.some(item => item.message.startsWith('Unsupported')) ? 'Unsupported framework or ORM detected. ' : 'The scan reported diagnostics. '}
                <button className="text-button" onClick={() => navigate('unknowns')}>View scan diagnostics</button>
              </p>}
              {view === 'map' && <div className="diagram-toolbar">
                <label>Route group <select value={group} onChange={event => focusGroup(event.target.value)}>
                  <option value="">All groups</option>{[...groups.keys()].map(label => <option key={label}>{label}</option>)}
                </select></label>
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
                {facts.possibleRelations.length > 0 && <span className="legend"><i />Possible link</span>}
              </div>}
              {guessing && feature && <Guess key={feature.id} feature={feature} models={facts.models} onAnswer={answer => setAnswers({ ...answers, [feature.id]: answer })} />}
              {!guessing && graph && <Canvas graph={graph} selected={selectedId} focusId={view === 'database' ? modelFocus : undefined}
                label={view === 'map' ? 'App map canvas' : view === 'database' ? 'Database diagram' : 'Feature flowchart'} onSelect={select} />}
            </div>
            <aside className="inspector" aria-label="Explanation and source">
              {dense && <section className="reading-block"><h2>Changes</h2><p>Diagram editing and change tracking arrive in a later phase. Select an item to inspect its code.</p></section>}
              {view === 'feature' && feature && <>
                {feature.unknowns.length > 0 && <p className="warning"><TriangleAlert aria-hidden /> {feature.unknowns.length} unknown {feature.unknowns.length === 1 ? 'effect' : 'effects'}. <button className="text-button" onClick={() => navigate('unknowns')}>View unknowns</button></p>}
                {!guessing && <>
                  {guess && answer && <Guess key={feature.id} feature={feature} models={facts.models} answer={answer} onAnswer={() => {}} />}
                  {settings.preferences.explanations !== 'off' && <section className="reading-block"><h2>Feature summary</h2>
                    <ul>{featureSummary(feature).map(line => <li key={line}>{line}</li>)}</ul>
                    {settings.preferences.explanations === 'full' && feature.triggers.length > 0 && <details><summary>Trigger locations</summary><ul>
                      {feature.triggers.map((trigger, index) => <li className="location" key={index}>{trigger.file}:{trigger.line}</li>)}
                    </ul></details>}
                  </section>}
                  <section className="reading-block">
                    <h2>{chosenSteps.length > 1 ? 'Supporting steps' : 'Selected step'}</h2>
                    {chosenSteps.length > 1 && <div className="fold-controls">
                      <label>Step in this group <select value={step?.id} onChange={event => setSupportingId(event.target.value)}>
                        {chosenSteps.map(node => <option key={node.id} value={node.id}>{explainStep(feature, node).what} · Line {node.line}</option>)}
                      </select></label>
                      <button onClick={() => {
                        setExpanded(new Set([...expanded, ...chosenSteps.map(node => node.id)]))
                        setSelection({ kind: 'step', ids: [step?.id ?? chosenSteps[0].id] })
                      }}>Expand these steps</button>
                    </div>}
                    {step && <>
                      <StepExplanation data={explainStep(feature, step)} node={step} preferences={settings.preferences} />
                      <Source project={project} site={step} />
                    </>}
                  </section>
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
                </section>}
                {selectedModel && <section className="reading-block"><h2>Model details</h2><ModelDetails model={selectedModel} facts={facts} onFeature={openFeature} />
                  <Source project={project} site={selectedModel} />
                </section>}
                {selectedPage && <section className="reading-block"><h2>Page details</h2><p>{selectedPage.route}</p><Source project={project} site={selectedPage} /></section>}
                {!selection && <p className="muted">{view === 'map' ? 'Choose a route group to see pages, features and the data they touch.' : 'Choose a model to see fields and relations.'}</p>}
              </>}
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
