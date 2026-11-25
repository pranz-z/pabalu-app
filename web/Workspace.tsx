import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleHelp, Database, GitBranch, Layers, Map as MapIcon, Server, Workflow, Menu, Palette, PanelRight, Settings as SettingsIcon, TriangleAlert } from 'lucide-react'
import { countOf, diagramSummary, featureName, featureStory, list, scanCoverage, stepHeadline } from '../src/explain/index.js'
import { explainTeachingStep, preferredFeature } from '../src/explain/steps.js'
import type { Feature, Location, Unknown } from '../src/shared/index.js'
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
import { EditorShell } from './editor/EditorShell.js'
import { editorView } from './editor/palette.js'
import { areaGraph, databaseGraph, databaseHub, flowGraph, infrastructureGraph, pageFlowGraph, pipelineGraph, structureGraph, systemGraph, type Selection } from './graphs.js'
import { PipelineDetails } from './PipelineDetails.js'
import { InfrastructureDetails } from './InfrastructureDetails.js'
import { structureView } from '../src/explain/structure.js'
import { featureSequence } from '../src/explain/sequence.js'
import { Sequence } from './Sequence.js'
import { StructureDetails } from './StructureDetails.js'
import { areaIdOf, systemView } from '../src/shared/system.js'
import { SystemDetails } from './SystemDetails.js'
import { pageFlow } from '../src/explain/pageflow.js'
import { api } from './api.js'
import { PreferenceFields } from './Onboarding.js'
import { Guess, ModelDetails, Source, StepExplanation } from './Reading.js'

type View = 'feature' | 'map' | 'structure' | 'infrastructure' | 'pipeline' | 'database' | 'unknowns' | 'settings'

export function Workspace({ project, settings, save, onOpenProject, onExport, onRefresh, saving, onRescan }: {
  project: ProjectView; settings: Settings; save: (settings: Settings) => void; onOpenProject?: () => void; onExport?: () => void; onRefresh?: (id: string) => void; saving: boolean; onRescan?: (project: ProjectView) => void
}) {
  const actions = useWorkspace(project, onRescan)
  const facts = project.facts
  const appearance = useAppearance()
  const { layout } = appearance.value
  const [peek, setPeek] = useState(false)
  const detailsHidden = layout.details === 'hidden' && !peek
  const detailsPlace = detailsHidden ? 'hidden' : layout.details === 'hidden' ? 'right' : layout.details
  const resume = project.library?.resume
  const defaultView = facts.features.length ? 'feature' : facts.models.length ? 'database' : 'map'
  const [view, setView] = useState<View>(resume?.view === 'feature' && !facts.features.length ? defaultView : resume?.view ?? defaultView)
  // Ranking every feature is slow on large projects, so it runs once per scan, not on every render.
  const preferred = useMemo(() => preferredFeature(facts.features), [facts])
  const [featureId, setFeatureId] = useState(() => facts.features.find(item => item.id === resume?.featureId)?.id ?? preferred?.id ?? '')
  const [mode, setMode] = useState(resume?.mode ?? settings.preferences.opensOn)
  const resumeQueue = useRef(Promise.resolve())
  const [resumeError, setResumeError] = useState(false)
  const [query, setQuery] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  const [connection, setConnection] = useState<Connection>()
  const [supportingId, setSupportingId] = useState('')
  const [expanded, setExpanded] = useState(new Set<string>())
  // Keyed by content, so a refresh that changes nothing in the names does not redraw the diagram.
  const labelsKey = JSON.stringify(actions.data?.labels)
  const system = useMemo(() => systemView(facts, actions.data?.labels), [facts, labelsKey])
  const [openGroup, setGroup] = useState(resume?.group ?? '')
  // A saved area that no longer exists falls back to the overview.
  const group = system.areas.some(item => item.id === openGroup) ? openGroup : ''
  const [flowFile, setFlowFile] = useState('')
  const flow = useMemo(() => view === 'map' && group && flowFile ? pageFlow(facts, flowFile, actions.data?.labels) : undefined,
    [view, group, flowFile, facts, labelsKey])
  const [openFolder, setOpenFolder] = useState('')
  const [featureMode, setFeatureMode] = useState<'steps' | 'sequence'>('steps')
  const [pick, setPick] = useState<{ id: string; index: number }>()
  const [after, setAfter] = useState<{ stepId: string; key: number }>()
  const structure = useMemo(() => view === 'structure' ? structureView(facts, actions.data?.labels) : undefined, [view, facts, labelsKey])
  const hub = useMemo(() => databaseHub(facts), [facts])
  const [modelFocus, setModelFocus] = useState(resume?.model && facts.models.some(item => item.name === resume.model) ? resume.model : hub)
  const [expandedModels, setExpandedModels] = useState(new Set<string>())
  const [diagnostic, setDiagnostic] = useState<Location>()
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const [showSteps, setShowSteps] = useState(false)
  const feature = facts.features.find(feature => feature.id === featureId) ?? preferred
  const dense = mode === 'design'
  const editable = dense && !!project.workspaceId
  const sequence = useMemo(() => view === 'feature' && featureMode === 'sequence' && feature ? featureSequence(feature) : undefined, [view, featureMode, feature])
  const sequenceIndex = pick && pick.id === feature?.id ? pick.index : undefined
  const sequenceItem = sequence && sequenceIndex !== undefined ? sequence.items[sequenceIndex] : undefined
  const graphKey = view === 'feature' ? 'feature:' + (feature?.id ?? '') : view === 'database' ? 'database' : view === 'structure' ? 'structure:' + openFolder : view === 'infrastructure' ? 'infrastructure' : view === 'pipeline' ? 'pipeline' : flow ? 'flow:' + flow.page.file : 'map:' + group
  const focusArea = (view === 'map' || view === 'structure') && selection?.kind === 'group' ? selection.id : ''
  const planChanges = (view === 'map' && group) || view === 'structure' || view === 'infrastructure' || view === 'pipeline' ? actions.data?.changes : undefined
  const baseGraph = useMemo(() => {
    if (view === 'feature' && feature) return editable ? designFlowGraph(feature) : flowGraph(feature, settings.preferences.detail === 'main', dense, expanded)
    if (view === 'map') return flow ? pageFlowGraph(flow, dense, planChanges) : group ? areaGraph(system, group, dense, planChanges) : systemGraph(system, focusArea, dense)
    if (view === 'pipeline' && facts.pipeline) return pipelineGraph(facts.pipeline, dense, planChanges)
    if (view === 'infrastructure' && facts.infrastructure) return infrastructureGraph(facts.infrastructure, dense, planChanges, (facts.stack ?? []).map(item => item.id))
    if (view === 'structure' && structure) return structureGraph(structure, focusArea, dense, openFolder, planChanges)
    if (view === 'database') return databaseGraph(facts, dense, expandedModels, modelFocus)
  }, [view, feature, settings.preferences.detail, dense, expanded, facts, system, group, flow, structure, openFolder, focusArea, planChanges, expandedModels, modelFocus, editable])
  const graph = useMemo(() => baseGraph && editable ? withPlans(baseGraph, view, feature?.id,
    actions.data?.changes ?? [], actions.data?.layout[graphKey]) : baseGraph,
  [baseGraph, editable, view, feature?.id, actions.data, graphKey])
  const editorKind = view === 'feature' && featureMode === 'sequence' ? undefined : editorView(view, flow ? '' : group, !!flow)
  // A new page dropped in an open area starts with that area's address, so the plan shows up in the area it was dropped on.
  const areaPrefix = useMemo(() => {
    const first = system.areas.find(item => item.id === group)?.pages[0]?.route.split('/')[1]
    return first && areaIdOf('/' + first + '/x') === group ? '/' + first + '/' : ''
  }, [system, group])
  const selectedModel = selection?.kind === 'model' ? facts.models.find(model => model.name === selection.id) : undefined
  const selectedPage = selection?.kind === 'page' ? facts.pages.find(page => page.file === selection.id) : undefined
  const steps = graph?.steps ?? []
  const active = selection?.kind === 'step' ? steps.find(step => selection.ids.some(id => step.ids.includes(id)))
    : selection?.kind === 'step-summary' ? steps.find(step => step.id === selection.id) : dense ? steps.find(step => step.guard) ?? steps[0] : undefined
  const chosenSteps = feature && active ? (active.details ?? active.ids).flatMap(id => feature.nodes.find(node => node.id === id) ?? []) : []
  const explicitId = supportingId || (selection?.kind === 'step' && selection.ids.length === 1 && active?.kind !== 'helper' ? selection.ids[0] : '')
  const step = chosenSteps.find(node => node.id === explicitId) ?? (active?.kind === 'helper' ? undefined : chosenSteps[0])
  const allOutside = facts.features.flatMap(feature => (feature.outside ?? []).map(site => ({ site, feature })))
  const findings = facts.features.filter(feature => feature.unknowns.length)
  const unknownCount = findings.reduce((total, feature) => total + feature.unknowns.length, 0)
  const guess = view === 'feature' && feature && mode === 'learn' && settings.preferences.guessFirst
  const answer = feature ? answers[feature.id] : undefined
  const guessing = guess && !answer
  const search = query.trim().toLowerCase()
  const filtered = facts.features.filter(item => !search || (featureName(item) + ' ' + item.name + ' ' + item.file + ' ' + item.reads.join(' ') + ' ' + item.writes.map(write => write.model).join(' ')).toLowerCase().includes(search))
  const shown = showSteps || search ? filtered : filtered.slice(0, 20)
  const currentTitle = view === 'feature' && feature ? featureName(feature)
    : { feature: 'Features', map: 'System', structure: 'Structure', infrastructure: 'Infrastructure', pipeline: 'Pipeline', database: 'Database', unknowns: 'Unknowns', settings: 'Settings' }[view]

  const libraryId = project.library?.id
  useEffect(() => {
    if (!libraryId || view === 'settings') return
    let active = true
    const entry = { view, mode, featureId, group, model: modelFocus }
    resumeQueue.current = resumeQueue.current.then(() => api('library/resume', { id: libraryId, resume: entry }))
      .then(() => { if (active) setResumeError(false) }, () => { if (active) setResumeError(true) })
    return () => { active = false }
  }, [libraryId, view, mode, featureId, group, modelFocus])

  function chooseMode(next: Settings['preferences']['opensOn']) {
    setMode(next)
    if (onOpenProject && !settings.onboarded) {
      save({ ...settings, onboarded: true, preferences: preset(next === 'design' ? 'senior' : 'beginner') })
    }
  }

  function navigate(next: View) {
    setView(next)
    setSelection(undefined)
    setConnection(undefined)
    setDiagnostic(undefined)
    setSupportingId('')
    setFlowFile('')
    setOpenFolder('')
    setDrawer(false)
    if (next === 'database') setModelFocus(hub)
  }
  function openFeature(id: string) {
    navigate('feature')
    setFeatureId(id)
    setExpanded(new Set())
  }
  function openFinding(feature: Feature, finding: Unknown) {
    openFeature(feature.id)
    const node = feature.nodes.find(node => node.kind === 'unknown' && node.file === finding.file &&
      node.line === finding.line && node.text === finding.reason)
    if (node) setSelection({ kind: 'step', ids: [node.id] })
  }

  function focusGroup(id: string) {
    setGroup(id)
    setFlowFile('')
    setSelection(undefined)
    setConnection(undefined)
  }
  function select(item: Selection) {
    if (item.kind === 'feature' && !editable) openFeature(item.id)
    else if (item.kind === 'group' && !editable && view !== 'structure') focusGroup(item.id)
    else if (item.kind === 'folder') { setOpenFolder(item.id); setSelection(item); setSupportingId('') }
    else { setSelection(item); setSupportingId('') }
  }
  const selectedId = selection?.kind === 'feature' ? 'feature:' + selection.id
    : selection?.kind === 'data-group' ? 'group:' + selection.id
    : selection?.kind === 'file' ? 'file:' + selection.id
    : selection?.kind === 'infra' ? selection.id
    : selection?.kind === 'pipeline' ? selection.id
    : selection?.kind === 'folder' ? 'folder:' + selection.id
    : selection?.kind === 'outside' ? 'outside:' + selection.id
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
  const story = feature && settings.preferences.explanations !== 'off' ? <section className="reading-block" aria-label="What happens">
    <h2>What happens</h2>
    <p className="feature-story">{featureStory(feature)}</p>
    <dl className="effect-summary">
      <dt>Reads</dt><dd>{list(feature.reads) || 'None found'}</dd>
      {(!feature.writes.length || feature.writes.some(write => !write.attempt && !write.via)) && <>
        <dt>Writes</dt><dd>{list(feature.writes.filter(write => !write.attempt && !write.via).map(write => write.model)) || 'None found'}</dd>
      </>}
      {feature.writes.some(write => write.attempt) && <><dt>Tries to write</dt><dd>{list(feature.writes.filter(write => write.attempt).map(write => write.model))}</dd></>}
      {!!feature.mayRead?.length && <><dt>May read</dt><dd>{list(feature.mayRead)}</dd></>}
      {feature.writes.some(write => write.via) && <><dt>May write</dt><dd>{list(feature.writes.filter(write => write.via).map(write => write.model))}</dd></>}
      <dt>Unknowns</dt><dd>{feature.unknowns.length
        ? <button className="text-button" onClick={() => navigate('unknowns')}>{countOf(feature.unknowns.length, 'unknown effect')}</button>
        : 'None reported'}</dd>
    </dl>
    {feature.triggers.length > 0 && <details><summary>Trigger locations</summary>
      <ul>{feature.triggers.map((trigger, index) => <li className="location" key={index}>{trigger.file}:{trigger.line}</li>)}</ul>
    </details>}
  </section> : null
  const showStory = !!story && !layout.hidden.includes('story') && !detailsHidden && !guessing
  const featureSections: Record<SectionKey, ReactNode> = {
    decisions,
    story: <div className={mode === 'learn' ? 'learn-desktop-story' : undefined}>{story}</div>,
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
        <button aria-pressed={mode === 'learn'} onClick={() => chooseMode('learn')}>Learn</button>
        <button aria-pressed={mode === 'design'} onClick={() => chooseMode('design')}>Design</button>
      </div>
      {project.fromSavedScan && project.scannedAt && <time className="muted" dateTime={project.scannedAt} title={new Date(project.scannedAt).toLocaleString()}>Saved scan</time>}
      {project.workspaceId && <button disabled={actions.busy} onClick={() => void actions.act('rescan', {})}>Rescan</button>}
      {onRefresh && libraryId && <button disabled={saving} onClick={() => onRefresh(libraryId)}>Rescan</button>}
      {layout.details === 'hidden' && <button aria-pressed={peek} onClick={() => setPeek(!peek)}><PanelRight aria-hidden /> Details</button>}
      {appearance.update && <button aria-expanded={appearance.open} onClick={() => appearance.setOpen(!appearance.open)}><Palette aria-hidden /> Customize</button>}
      {onOpenProject && <button className="open-project" onClick={onOpenProject}>Projects</button>}
    </header>
    <nav className={'navigation ' + (drawer ? 'is-open' : '')} id="navigation" aria-label="Project navigation">
      <button aria-current={view === 'map' ? 'page' : undefined} onClick={() => navigate('map')}><MapIcon aria-hidden />System</button>
      <button aria-current={view === 'structure' ? 'page' : undefined} onClick={() => navigate('structure')}><Layers aria-hidden />Structure</button>
      <button aria-current={view === 'infrastructure' ? 'page' : undefined} onClick={() => navigate('infrastructure')}><Server aria-hidden />Infrastructure</button>
      <button aria-current={view === 'pipeline' ? 'page' : undefined} onClick={() => navigate('pipeline')}><Workflow aria-hidden />Pipeline</button>
      <button aria-current={view === 'database' ? 'page' : undefined} onClick={() => navigate('database')}><Database aria-hidden />Database</button>
      <button aria-current={view === 'unknowns' ? 'page' : undefined} onClick={() => navigate('unknowns')}><TriangleAlert aria-hidden />Unknowns <span className="count">{unknownCount}</span></button>
      {onOpenProject && <button aria-current={view === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}><SettingsIcon aria-hidden />Settings</button>}
      <h2><GitBranch aria-hidden />Features</h2>
      <label className="sr-only" htmlFor="feature-search">Search features</label>
      <input id="feature-search" type="search" placeholder="Search features" value={query} onChange={event => setQuery(event.target.value)} />
      {!shown.length && <p className="muted">{search ? 'No matching features.' : 'No features found.'}</p>}
      <ul className="feature-list">{shown.map(item => <li key={item.id}>
        <button title={item.file} aria-current={view === 'feature' && item.id === featureId ? 'page' : undefined} onClick={() => openFeature(item.id)}>
          <span className="feature-name">{featureName(item)}</span>
          <span className="feature-meta"><span>{item.kind === 'page-render' ? 'Render' : item.kind === 'layout-render' ? 'Layout' : item.kind === 'metadata' ? 'Metadata' : item.method ? 'Handler' : 'Action'}</span>
            <small dir="rtl"><bdi>{item.file}</bdi></small></span>
        </button>
      </li>)}</ul>
      {!search && filtered.length > 20 && <button onClick={() => setShowSteps(!showSteps)}>{showSteps ? 'Show fewer features' : 'Show all ' + filtered.length + ' features'}</button>}
    </nav>
    <main className="content" id="workspace-content" tabIndex={-1}>
      {resumeError && <p className="banner warning" role="status">This project view could not be saved.</p>}
      {actions.error && <p className="app-message warning" role="alert">{actions.error}</p>}
      {onRescan && !project.readOnly && !project.workspaceId && <p className="banner">Workspace storage is unavailable. Check the per-user storage directory.</p>}
      <div className="view-heading"><h1>{currentTitle}</h1>
        {view === 'feature' && feature && <p className="location path" title={feature.file + ':' + feature.line}><bdi>{feature.file}:{feature.line}</bdi></p>}
      </div>
      {onOpenProject && !settings.onboarded && <section className="first-mode">
        <p><strong>Choose how to start.</strong> Learn follows the code. Design lets you draft changes.</p>
        <div className="button-row">
          <button className="primary" disabled={saving} onClick={() => chooseMode('learn')}>Start in Learn</button>
          <button disabled={saving} onClick={() => chooseMode('design')}>Start in Design</button>
          <button className="text-button" disabled={saving} onClick={() => save({ ...settings, onboarded: true })}>Dismiss</button>
        </div>
      </section>}
      {view === 'settings' ? <><SettingsPanel settings={settings} save={save} saving={saving} />
          {onExport && <section className="full-panel"><h2>Export</h2><p>The HTML file contains code from this project and works offline.</p>
            <button disabled={saving} onClick={onExport}>Download HTML</button></section>}</> :
        view === 'unknowns' ? <section className="full-panel" aria-label="Scan findings">
          <h2>Unknown effects</h2>
          {!unknownCount && <p>No unknown effects were reported in this scan. {scanCoverage}</p>}
          {findings.map(feature => <section className="feature-findings" key={feature.id}>
            <h3>{featureName(feature)} <span className="count">{feature.unknowns.length}</span></h3>
            <ul className="findings">{feature.unknowns.map((unknown, index) => <li key={index}>
              <p>{unknown.reason}</p>
              <button className="text-button location" onClick={() => setDiagnostic(unknown)}>{unknown.file}:{unknown.line}</button>
              <button className="text-button" onClick={() => openFinding(feature, unknown)}>Open step in {featureName(feature)}</button>
            </li>)}</ul>
          </section>)}
          {allOutside.length > 0 && <><h2>Outside the database</h2>
            <p>Pabalu does not follow these, so data could be read or changed there without showing in the diagrams.</p>
            <ul className="findings">{allOutside.map(({ site, feature }, index) => <li key={index}>
              <p>{featureName(feature)}: {site.reason}</p>
              <button className="text-button location" onClick={() => setDiagnostic(site)}>{site.file}:{site.line}</button>
            </li>)}</ul></>}
          <h2>Scan diagnostics</h2>
          {facts.diagnostics.length ? <ul className="findings">{facts.diagnostics.map((item, index) => <li key={index}>
            <p>{item.message}</p><button className="text-button location" onClick={() => setDiagnostic(item)}>{item.file}:{item.line}</button>
            <p className="muted">{item.message.startsWith('Unsupported') ? 'Open a supported Next.js App Router or Laravel project.' : 'Check this location, then open the folder again to rescan.'}</p>
          </li>)}</ul> : <p>No scan diagnostics were reported.</p>}
          {diagnostic && <Source project={project} site={diagnostic} />}
        </section> :
          <div className="diagram-layout">
            <div className={'diagram-column' + (graph?.scrollHeight ? ' diagram-scroll' : '')}>
              {!facts.features.length && <p className="banner">No features found. {scanCoverage}</p>}
              {!facts.models.length && <p className="banner warning">No database schema found. Pabalu reads Prisma schemas, SQL migrations for Supabase and PostgreSQL, and supported Laravel migrations.</p>}
              {detailsHidden && view === 'feature' && !!feature?.unknowns.length && <p className="banner warning">
                <TriangleAlert aria-hidden /> {countOf(feature.unknowns.length, 'unknown effect')}. <button className="text-button" onClick={() => navigate('unknowns')}>View unknowns</button>
              </p>}
              {!!facts.diagnostics.length && <p className="banner">
                {facts.diagnostics.some(item => item.message.startsWith('Unsupported')) ? 'Unsupported framework or ORM detected. ' : 'The scan reported diagnostics. '}
                <button className="text-button" onClick={() => navigate('unknowns')}>View scan diagnostics</button>
              </p>}
              {view === 'map' && <div className="diagram-toolbar">
                <label>Area <select value={group} onChange={event => focusGroup(event.target.value)}>
                  <option value="">All areas</option>{system.areas.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                {group && <nav aria-label="Breadcrumb" className="button-row">
                  <button className="text-button" onClick={() => focusGroup('')}>App</button><span aria-hidden>▸</span>
                  {flow ? <button className="text-button" onClick={() => setFlowFile('')}>{system.areas.find(item => item.id === group)?.name}</button>
                    : <span aria-current="page">{system.areas.find(item => item.id === group)?.name}</span>}
                  {flow && <><span aria-hidden>▸</span><span aria-current="page">{flow.page.route}</span></>}</nav>}
                <span className="muted"><b style={{ color: '#2f6fed' }}>━</b> shows <b style={{ color: '#d9480f' }}>━</b> saves <b style={{ color: '#7048e8' }}>━</b> shows and saves; dashed means may</span>
                {editable && !group && selection?.kind === 'group' && <button onClick={() => focusGroup(selection.id)}>Open {system.areas.find(item => item.id === selection.id)?.name ?? selection.id}</button>}
              </div>}
              {view === 'pipeline' && <div className="diagram-toolbar">
                <span className="muted">Seen in workflow files, package scripts and schedule settings. Pabalu cannot tell whether a run passed. Secrets show by name only.</span>
              </div>}
              {view === 'infrastructure' && <div className="diagram-toolbar">
                <span className="muted">Seen in config files and code. Pabalu cannot see what is deployed, and never reads a variable value.</span>
              </div>}
              {view === 'structure' && <div className="diagram-toolbar">
                <span className="muted"><b style={{ color: '#2f6fed' }}>━</b> shows <b style={{ color: '#d9480f' }}>━</b> saves <b style={{ color: '#7048e8' }}>━</b> shows and saves; dashed means may. A line from an area to a file means its code goes through the file.</span>
                {openFolder && <button onClick={() => { setOpenFolder(''); setSelection(undefined) }}>Show all folders</button>}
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
              {view === 'feature' && feature && !guessing && <div className="diagram-toolbar">
                <div className="button-row" role="group" aria-label="Diagram">
                  <button aria-pressed={featureMode === 'steps'} onClick={() => setFeatureMode('steps')}>Steps</button>
                  <button aria-pressed={featureMode === 'sequence'} onClick={() => setFeatureMode('sequence')}>Sequence</button>
                </div>
                {sequence && <span className="muted">In code order. {countOf(sequence.unknowns, 'unknown effect')}{sequence.otherChecks ? '; ' + countOf(sequence.otherChecks, 'other check') + ' left out' : ''}.</span>}
              </div>}
              {view === 'feature' && expanded.size > 0 && <div className="diagram-toolbar"><button onClick={() => { setExpanded(new Set()); setSelection(undefined); setSupportingId('') }}>Collapse expanded steps</button></div>}
              {mode === 'learn' && view === 'feature' && showStory && <div className="learn-mobile-story">{story}</div>}
              {guessing && feature && <Guess key={feature.id} feature={feature} models={facts.models} onAnswer={answer => setAnswers({ ...answers, [feature.id]: answer })} />}
              {!guessing && sequence && <Sequence sequence={sequence} selected={sequenceIndex} onSelect={index => setPick({ id: feature!.id, index })} />}
              {view === 'pipeline' && !facts.pipeline && <p className="banner">Rescan to read configuration. This scan was saved before Pabalu read workflow files.</p>}
              {view === 'infrastructure' && !facts.infrastructure && <p className="banner">Rescan to read configuration. This scan was saved before Pabalu read config files.</p>}
              {!guessing && graph && !sequence && editable && editorKind && project.workspaceId && <EditorShell key={graphKey + ':' + mode} view={editorKind} graph={graph} graphKey={graphKey}
                workspaceId={project.workspaceId} actions={actions} areaPrefix={view === 'map' ? areaPrefix : ''} feature={feature} tables={facts.models.filter(model => model.kind === 'model').map(model => model.name)}
                pagesOf={areaId => (view === 'structure' ? structure?.areas : system.areas)?.find(item => item.id === areaId)?.pages.map(page => page.route) ?? []}
                onInspect={item => item.kind === 'folder' ? setSelection(item) : select(item)}
                label={view === 'pipeline' ? 'Pipeline diagram' : view === 'infrastructure' ? 'Infrastructure diagram' : view === 'map' ? 'System flowchart canvas' : view === 'feature' ? 'Feature flowchart' : view === 'structure' ? 'Structure diagram' : 'Database diagram'} />}
              {!guessing && graph && !sequence && !(editable && editorKind && project.workspaceId) && <Canvas key={graphKey + ':' + mode} graph={graph} selected={selectedId}
                onConnect={editable && !actions.busy && (view === 'database' || view === 'feature' || (view === 'map' && !!group)) ? connect : undefined}
                onMove={editable && actions.data ? (node, position) => actions.act('layout', { graph: graphKey, node, position }) : undefined}
                label={view === 'pipeline' ? 'Pipeline diagram' : view === 'infrastructure' ? 'Infrastructure diagram' : view === 'structure' ? 'Structure diagram' : view === 'map' ? 'System flowchart canvas' : view === 'database' ? 'Database diagram' : 'Feature flowchart'} onSelect={select} />}
            </div>
            <aside className="inspector" aria-label="Explanation and source">
              {editable && editorKind && <div id="editor-properties" />}
              {editable && (editorKind
                ? <details className="reading-block"><summary>Advanced: create a change by form</summary>
                  <DesignPanel view={view} facts={facts} feature={feature} table={selectedModel?.name} route={flow?.page.route} after={after}
                    target={noteTarget} actions={actions} connection={connection} selectedPlan={selection?.kind === 'plan' ? selection.id : undefined} /></details>
                : <DesignPanel view={view} facts={facts} feature={feature} table={selectedModel?.name} route={flow?.page.route} after={after}
                  target={noteTarget} actions={actions} connection={connection} selectedPlan={selection?.kind === 'plan' ? selection.id : undefined} />)}
              {editable && !editorKind && actions.data && selectedId && position && <details className="reading-block">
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
                {!showStory && feature.unknowns.length > 0 && <p className="warning"><TriangleAlert aria-hidden /> {feature.unknowns.length} unknown {feature.unknowns.length === 1 ? 'effect' : 'effects'}. <button className="text-button" onClick={() => navigate('unknowns')}>View unknowns</button></p>}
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
              {sequenceItem && feature && <section className="reading-block">
                <h2>Selected {sequenceItem.type}</h2>
                <p>{sequenceItem.text}</p>
                <Source project={project} site={{ file: sequenceItem.file ?? feature.file, line: sequenceItem.line ?? feature.line }} />
                {editable && <button onClick={() => setAfter({ stepId: sequenceItem.stepId, key: (after?.key ?? 0) + 1 })}>Add a step after this</button>}
              </section>}
              {view === 'pipeline' && facts.pipeline && <PipelineDetails pipeline={facts.pipeline} selection={selection} />}
              {view === 'infrastructure' && facts.infrastructure && <InfrastructureDetails infra={facts.infrastructure} selection={selection} />}
              {view === 'structure' && structure && <StructureDetails structure={structure} facts={facts} selection={selection} onFeature={openFeature} />}
              {(view === 'map' || view === 'database') && <>
                {settings.preferences.explanations !== 'off' && <section className="reading-block"><h2>{view === 'map' ? 'System summary' : 'Database summary'}</h2>
                  <ul>{diagramSummary(facts, view).map(line => <li key={line}>{line}</li>)}</ul>
                  <details><summary>Tables read and written</summary>
                    <p>Reads {list(facts.features.flatMap(feature => feature.reads)) || 'none'}.</p>
                    <p>Writes {list(facts.features.flatMap(feature => feature.writes.map(write => write.model))) || 'none'}.</p>
                  </details>
                </section>}
                {view === 'map' && <SystemDetails system={system} facts={facts} selection={selection} editable={editable} actions={actions} onFeature={openFeature} flow={flow} onFlow={file => { setFlowFile(file); setSelection(undefined) }} />}
                {selectedModel && <section className="reading-block"><h2>Model details</h2>{view === 'database' && selectedModel.fields.length > 4 && <button onClick={() => {
                    setExpandedModels(previous => { const next = new Set(previous); if (!next.delete(selectedModel.name)) next.add(selectedModel.name); return next })
                  }}>{expandedModels.has(selectedModel.name) ? 'Show fewer fields on diagram' : 'Show all fields on diagram'} ({countOf(selectedModel.fields.length, 'field')})</button>}<ModelDetails model={selectedModel} facts={facts} onFeature={openFeature} />
                  <Source project={project} site={selectedModel} />
                </section>}
                {selectedPage && <section className="reading-block"><h2>Page details</h2><p>{selectedPage.route}</p><Source project={project} site={selectedPage} /></section>}
                {!selection && <p className="muted">{view === 'map' ? group ? 'Choose a page to see its features, or a table to see its fields.' : 'Choose an area to see its pages and the data they touch.' : 'Choose a model to see fields and relations.'}</p>}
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
