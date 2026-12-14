import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, CodeXml, Database, Ellipsis, Folder, GitBranch, GripVertical, Layers, ListTree, Map as MapIcon, Menu, Palette, PanelRight, Plug, RotateCw, Save, Search, Server, SlidersHorizontal, SquareSplitHorizontal, TriangleAlert, Workflow, X } from 'lucide-react'
import { WorkspaceBrand } from './WorkspaceBrand.js'
import type { Viewport } from '@xyflow/react'
import { countOf, diagramSummary, featureName, featureStory, firestoreNote, mongoNote, humanName, list, scanCoverage, stepHeadline } from '../src/explain/index.js'
import { explainTeachingStep, preferredFeature } from '../src/explain/steps.js'
import type { Feature, Location, Unknown } from '../src/shared/index.js'
import { framesFor } from '../src/shared/index.js'
import { scanBarText } from './scanProgress.js'
import { ScanConstellation } from './ScanConstellation.js'
import type { DocumentMemory, InspectorDock, ProjectDocument, ProjectResume, ProjectView, ProjectViewId, SavedViewport } from '../src/shared/local.js'
import { preset, type Settings } from '../src/shared/preferences.js'
import { UnknownCauses } from './UnknownCauses.js'
import { changeMarks, ScanChangesBanner } from './ScanChanges.js'
import { defaultToolsDock, maxNamedLayouts, toolDockWidths, workspaceTools, type PanelPlace, type SectionKey, type ToolsDock, type WorkspaceTool } from '../src/shared/appearance.js'
import { useAppearance } from './appearance.js'
import type { NoteTarget } from '../src/changes/operations.js'
import { Decisions } from './Decisions.js'
import { DesignPanel, type Connection } from './DesignPanel.js'
import { designFlowGraph, withPlans } from './designGraph.js'
import { useWorkspace } from './useWorkspace.js'
import { Canvas, CanvasSession } from './Canvas.js'
import { EditorShell } from './editor/EditorShell.js'
import { editorView } from './editor/palette.js'
import { areaGraph, databaseGraph, databaseHub, flowGraph, infrastructureGraph, markAiCards, markChangedCards, pageFlowGraph, pipelineGraph, structureGraph, systemGraph, type Selection } from './graphs.js'
import { routeDecisions } from './shapes.js'
import { aiFindings, withAiFacts } from '../src/shared/ai-merge.js'
import { AiFactDetails } from './AiFactDetails.js'
import { useReview, ReviewDocument } from './Review.js'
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
import { Guess, ModelDetails, Source, StepContext, StepExplanation } from './Reading.js'
import { DockDivider, dockGrid, dockMime, DockTargets, InspectorHeader, LayoutControls, panelHeight } from './WorkspaceDock.js'
import { WorkspaceComparison } from './WorkspaceComparison.js'
import { FeatureExplorer } from './FeatureExplorer.js'
import { Tour } from './Tour.js'
import { pickTourFeature, shouldAutoOpen, tourContent } from '../src/explain/tour.js'
import { ToolTabs, toolTitles, type PanelId } from './WorkspaceTools.js'

type View = ProjectViewId | 'settings'
const viewTitles = { feature: 'Features', map: 'System', structure: 'Structure', infrastructure: 'Infrastructure', pipeline: 'Pipeline', review: 'Review', database: 'Database', unknowns: 'Unknowns', settings: 'Settings' }
const documentKey = (document: { view: View; featureId?: string }) =>
  document.view === 'feature' ? 'feature:' + (document.featureId ?? '') : document.view
function documentTitle(document: ProjectDocument, features: Feature[]) {
  const feature = document.view === 'feature' && features.find(item => item.id === document.featureId)
  return feature ? featureName(feature) : viewTitles[document.view]
}
export function Workspace({ project, settings, save, onOpenProject, onConnectAgent, onExport, onRefresh, saving, onRescan, notices, scanning, onPlace }: {
  project: ProjectView; settings: Settings; save: (settings: Settings, quiet?: boolean) => void; onOpenProject?: () => void; onConnectAgent?: () => void; onExport?: () => void; onRefresh?: (id: string) => void; saving: boolean; onRescan?: (project: ProjectView) => void
  notices?: ReactNode
  /** Set while the project is still being scanned. */
  scanning?: { onCancel: () => void }
  /** Reports where the user is, so a finished scan can open at the same place. */
  onPlace?: (place: Pick<ProjectResume, 'view' | 'mode' | 'featureId'>) => void
}) {
  // A project still being scanned, or one stopped at the time limit, shows only what was traced.
  const scanProgress = project.scanProgress
  const actions = useWorkspace(project, onRescan)
  // Views draw AI-read facts too, each marked. Every plan still goes to the server, which checks it against parser facts alone.
  const facts = useMemo(() => withAiFacts(project.facts, project.aiFacts ?? []), [project.facts, project.aiFacts])
  const review = useReview(project)
  const appearance = useAppearance()
  const resume = project.library?.resume
  const [changesDismissed, setChangesDismissed] = useState<string>()
  const changeMark = useMemo(() => changeMarks(project.changes), [project.changes])
  const modular = !!onOpenProject
  const [layoutName, setLayoutName] = useState(resume?.layoutName)
  const namedLayouts = appearance.value.namedLayouts ?? []
  const namedLayout = namedLayouts.find(item => item.name === layoutName)
  const layout = namedLayout?.layout ?? appearance.value.layout
  const [comparison, setComparison] = useState<ProjectDocument | undefined>(resume?.comparison)
  const [choosingComparison, setChoosingComparison] = useState(false)
  const [dock, setDock] = useState<InspectorDock | undefined>(resume?.inspector)
  const [toolsOverride, setToolsDock] = useState<ToolsDock | undefined>(resume?.tools)
  const toolsDock = toolsOverride ?? namedLayout?.tools ?? defaultToolsDock
  const [tool, setTool] = useState<'source' | 'changes' | 'unknowns' | 'inspector'>()
  const defaultToolHeight = tool === 'changes' ? 150 : 200
  const [query, setQuery] = useState('')
  const [draggingDock, setDraggingDock] = useState<PanelId>()
  const [panelTabs, setPanelTabs] = useState<Partial<Record<PanelPlace, WorkspaceTool>>>({})
  const [inspectOpen, setInspectOpen] = useState(false)
  const [fullFloating, setFullFloating] = useState(false)
  const inspectorElement = useRef<HTMLElement>(null)
  const [propertiesHost, setPropertiesHost] = useState<HTMLDivElement | null>(null)
  const inspectorTrigger = useRef<HTMLElement | null>(null)
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 899px)').matches)
  useEffect(() => {
    const media = matchMedia('(max-width: 899px)')
    const update = () => setCompact(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [peek, setPeek] = useState(false)
  const detailsHidden = (dock ? !!dock.hidden : layout.details === 'hidden') && !peek
  const inheritedSide = layout.details === 'hidden' ? 'right' : layout.details
  const detailsPlace = detailsHidden ? 'hidden' : (dock?.floating ?? namedLayout?.floating) ? 'floating' : dock?.side ?? inheritedSide
  useEffect(() => { if (detailsPlace !== 'floating') setFullFloating(false) }, [detailsPlace])
  const groupedInspector = modular && !compact && toolsDock.inspectorGrouped && !detailsHidden && detailsPlace !== 'floating'
  const defaultView = facts.features.length ? 'feature' : project.sampleEdition === 'pabalu' ? 'pipeline' : facts.models.length ? 'database' : 'map'
  const [view, setView] = useState<View>(resume?.view === 'feature' && !facts.features.length ? defaultView : resume?.view ?? defaultView)
  // Ranking every feature is slow on large projects, so it runs once per scan, not on every render.
  const preferred = useMemo(() => preferredFeature(facts.features), [facts])
  const [featureId, setFeatureId] = useState(() => facts.features.find(item => item.id === resume?.featureId)?.id ?? preferred?.id ?? '')
  const initialDocument = resume?.documents?.find(item => documentKey(item) === documentKey({ view: resume.view, featureId: resume.featureId }))?.state
  const [mode, setMode] = useState(resume?.mode ?? settings.preferences.opensOn)
  const resumeQueue = useRef(Promise.resolve())
  const [resumeError, setResumeError] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [selection, setSelection] = useState<Selection | undefined>(() => {
    const saved = initialDocument?.selection
    if (saved?.kind === 'step') {
      const feature = facts.features.find(item => item.id === featureId)
      const ids = saved.ids.filter(id => feature?.nodes.some(node => node.id === id))
      if (ids.length) return { kind: 'step', ids }
    } else if (saved) return saved
    if (resume?.view === 'feature' && resume.featureId === featureId && resume.step &&
      facts.features.find(item => item.id === featureId)?.nodes.some(node => node.id === resume.step)) return { kind: 'step', ids: [resume.step] }
    if (resume?.view === 'database' && resume.model && facts.models.some(model => model.name === resume.model)) return { kind: 'model', id: resume.model }
  })
  const [connection, setConnection] = useState<Connection>()
  const [supportingId, setSupportingId] = useState(initialDocument?.supportingId ?? '')
  const [expanded, setExpanded] = useState(() => new Set(initialDocument?.expanded))
  // Keyed by content, so a refresh that changes nothing in the names does not redraw the diagram.
  const labelsKey = JSON.stringify(actions.data?.labels)
  const system = useMemo(() => systemView(facts, actions.data?.labels), [facts, labelsKey])
  const [openGroup, setGroup] = useState(resume?.group ?? '')
  // A saved area that no longer exists falls back to the overview.
  const group = system.areas.some(item => item.id === openGroup) ? openGroup : ''
  const [flowFile, setFlowFile] = useState(() => facts.pages.find(page => page.file === resume?.flowFile)?.file ?? '')
  const flow = useMemo(() => view === 'map' && group && flowFile ? pageFlow(facts, flowFile, actions.data?.labels) : undefined,
    [view, group, flowFile, facts, labelsKey])
  const [openFolder, setOpenFolder] = useState(resume?.folder ?? '')
  const [presentation, setFeatureMode] = useState<DocumentMemory['presentation']>(modular && compact ? 'list' : resume?.presentation)
  const featureMode = presentation ?? (modular && compact ? 'list' : 'steps')
  const [pick, setPick] = useState<{ id: string; index: number } | undefined>(() =>
    initialDocument?.sequenceIndex === undefined ? undefined : { id: featureId, index: initialDocument.sequenceIndex })
  const [after, setAfter] = useState<{ stepId: string; key: number }>()
  const structure = useMemo(() => view === 'structure' ? structureView(facts, actions.data?.labels) : undefined, [view, facts, labelsKey])
  const hub = useMemo(() => databaseHub(facts), [facts])
  const [modelFocus, setModelFocus] = useState(resume?.model && facts.models.some(item => item.name === resume.model) ? resume.model : hub)
  const [expandedModels, setExpandedModels] = useState(new Set<string>())
  const [diagnostic, setDiagnostic] = useState<Location>()
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const feature = facts.features.find(feature => feature.id === featureId) ?? preferred
  const currentDocument = documentKey({ view, featureId: feature?.id })
  const [tourStep, setTourStep] = useState<number>()
  const tourPick = useMemo(() => modular ? pickTourFeature(facts) : undefined, [facts])
  const tour = useMemo(() => tourPick && tourContent(facts, tourPick.feature), [facts, tourPick])
  const onSample = !!(project.sample || project.sampleEdition)
  const [documents, setDocuments] = useState<ProjectDocument[]>(() => {
    const saved = (resume?.documents ?? []).filter(item => item.view !== 'feature' || facts.features.some(feature => feature.id === item.featureId))
    if (view === 'unknowns' || view === 'settings') return saved
    const initial: ProjectDocument = { view, ...(view === 'feature' && feature && { featureId: feature.id }) }
    return saved.some(item => documentKey(item) === currentDocument) ? saved : [...saved.slice(-15), initial]
  })
  const [documentStates] = useState(() => new Map((resume?.documents ?? []).flatMap(document =>
    document.state ? [[documentKey(document), document.state] as const] : [])))
  const [viewports, setViewports] = useState<SavedViewport[]>(resume?.viewports ?? [])
  const shownDocuments = documents.filter(item => item.view !== 'feature' || facts.features.some(feature => feature.id === item.featureId))
  const comparisonKey = comparison ? documentKey(comparison) : undefined
  const otherDocument = shownDocuments.find(item => documentKey(item) === comparisonKey && comparisonKey !== currentDocument)
  const split = !!otherDocument && !compact && view !== 'settings' && view !== 'unknowns'
  const dense = mode === 'design'
  const editable = dense && !!project.workspaceId
  const sequence = useMemo(() => view === 'feature' && featureMode === 'sequence' && feature ? featureSequence(feature) : undefined, [view, featureMode, feature])
  const sequenceIndex = pick && pick.id === feature?.id ? pick.index : undefined
  const sequenceItem = sequence && sequenceIndex !== undefined ? sequence.items[sequenceIndex] : undefined
  const graphKey = view === 'feature' ? 'feature:' + (feature?.id ?? '') : view === 'database' ? 'database' : view === 'structure' ? 'structure:' + openFolder : view === 'infrastructure' ? 'infrastructure' : view === 'pipeline' ? 'pipeline' : flow ? 'flow:' + flow.page.file : 'map:' + group
  // Feature editors lay out individual calls. Architecture views use the same coordinate space in both modes.
  const viewportKey = view === 'feature' ? graphKey + ':' + mode : graphKey
  function canvasSession(key: string) {
    const saved = viewports.find(item => item.key === key)
    const previousMode = !saved && key === graphKey && view !== 'feature'
      ? viewports.findLast(item => item.key === graphKey + ':learn' || item.key === graphKey + ':design') : undefined
    return {
      initial: saved ?? previousMode,
      save: (value: Viewport) => {
        const { x, y, zoom } = value
        if (key.length > 4200 || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom) ||
          Math.abs(x) > 10000000 || Math.abs(y) > 10000000 || zoom < 0.25 || zoom > 2) return
        setViewports(items => {
          const previous = items.find(item => item.key === key)
          if (previous?.x === x && previous.y === y && previous.zoom === zoom) return items
          return [...items.filter(item => item.key !== key).slice(-11), { key, x, y, zoom }]
        })
      },
    }
  }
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
  const graph = useMemo(() => {
    const planned = baseGraph && editable ? withPlans(baseGraph, view, feature?.id, actions.data?.changes ?? [], actions.data?.layout[graphKey], modular) : baseGraph
    // Learn and Design both draw decisions: every outcome leaves its own tip, whichever graph the view was built from.
    const marked = planned && markAiCards(view === 'feature' && planned ? routeDecisions(planned) : planned, facts, view === 'structure' ? structure : view === 'map' ? system : undefined)
    return marked && (view === 'map' || view === 'structure') ? markChangedCards(marked, changeMark, facts, system) : marked
  }, [baseGraph, editable, view, feature?.id, actions.data, graphKey, facts, structure, system, changeMark])
  const editorKind = view === 'feature' && featureMode !== 'steps' ? undefined : editorView(view, flow ? '' : group, !!flow)
  // A new page dropped in an open area starts with that area's address, so the plan shows up in the area it was dropped on.
  const areaPrefix = useMemo(() => {
    const first = system.areas.find(item => item.id === group)?.pages[0]?.route.split('/')[1]
    return first && areaIdOf('/' + first + '/x') === group ? '/' + first + '/' : ''
  }, [system, group])
  const selectedModel = selection?.kind === 'model' ? facts.models.find(model => model.name === selection.id) : undefined
  const selectedPage = selection?.kind === 'page' ? facts.pages.find(page => page.file === selection.id) : undefined
  const steps = graph?.steps ?? []
  const shortTitles = useMemo(() => new Map(graph?.nodes.map(node => [node.id, node.data.compactTitle])), [graph])
  const active = selection?.kind === 'step' ? steps.find(step => selection.ids.some(id => step.ids.includes(id)))
    : selection?.kind === 'step-summary' ? steps.find(step => step.id === selection.id) : dense ? steps.find(step => step.guard) ?? steps[0] : undefined
  const chosenSteps = feature && active ? (active.details ?? active.ids).flatMap(id => feature.nodes.find(node => node.id === id) ?? []) : []
  const explicitId = supportingId || (selection?.kind === 'step' && selection.ids.length === 1 && active?.kind !== 'helper' ? selection.ids[0] : '')
  const step = chosenSteps.find(node => node.id === explicitId) ?? (active?.kind === 'helper' ? undefined : chosenSteps[0])
  // Learn mode walks the same ordered steps the step list shows.
  const stepIndex = active ? steps.findIndex(item => item.id === active.id) : -1
  const goToStep = (index: number) => {
    const item = steps[index]
    if (item) select(!item.ids.length ? { kind: 'step-summary', id: item.id } : { kind: 'step', ids: item.ids })
  }
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return
    if (stepIndex >= steps.length - 1) { setPlaying(false); return }
    const timer = setTimeout(() => goToStep(stepIndex + 1), 2200)
    return () => clearTimeout(timer)
  }, [playing, stepIndex, steps.length])
  useEffect(() => setPlaying(false), [feature && feature.id, view])
  const allOutside = facts.features.flatMap(feature => (feature.outside ?? []).map(site => ({ site, feature })))
  const findings = facts.features.filter(feature => feature.unknowns.length)
  const aiFound = project.aiFacts || project.aiLoadFailures ? aiFindings(project.aiFacts ?? [], project.aiLoadFailures) : undefined
  const unknownCount = findings.reduce((total, feature) => total + feature.unknowns.length, 0)
  // The quiz is graded against parser facts only: an agent's claim is never an answer key.
  const guess = view === 'feature' && feature && !feature.ai && mode === 'learn' && settings.preferences.guessFirst && tourStep === undefined
  const answer = feature ? answers[feature.id] : undefined
  const guessing = guess && !answer
  const currentTitle = view === 'feature' && feature ? featureName(feature)
    : viewTitles[view]
  const candidates = shownDocuments.filter(document => documentKey(document) !== currentDocument)
  const comparisonState = comparisonKey ? documentStates.get(comparisonKey) : undefined
  const documentState: DocumentMemory = useMemo(() => ({
    selection: selection?.kind === 'step' ? { kind: 'step', ids: selection.ids.slice(0, 32) } : selection,
    ...(view === 'feature' && { supportingId: supportingId || undefined, presentation, sequenceIndex,
      expanded: expanded.size ? [...expanded].slice(-32) : undefined }),
    ...(view === 'map' && { group: group || undefined, flowFile: flowFile || undefined }),
    ...(view === 'structure' && { folder: openFolder || undefined }),
    ...(view === 'database' && { model: modelFocus || undefined }),
  }), [view, selection, supportingId, presentation, sequenceIndex, expanded, group, flowFile, openFolder, modelFocus])

  const libraryId = project.library?.id
  useEffect(() => {
    if (view !== 'settings') onPlace?.({ view, mode, ...(feature && { featureId: feature.id }) })
  }, [view, mode, feature?.id])
  const savedStep = view === 'feature' && selection?.kind === 'step' ? selection.ids[0] : undefined
  useEffect(() => {
    if (!libraryId || view === 'settings') return
    let active = true
    const tabs = documents.map(item => ({ ...item, state: documentKey(item) === currentDocument ? documentState : documentStates.get(documentKey(item)) }))
    const entry = { view, mode, featureId, title: currentTitle.slice(0, 1024), group, model: modelFocus, documents: tabs, inspector: dock, step: savedStep, presentation,
      layoutName, comparison: otherDocument, viewports, flowFile, folder: openFolder, tools: toolsOverride }
    resumeQueue.current = resumeQueue.current.then(() => api('library/resume', { id: libraryId, resume: entry }))
      .then(() => { if (active) setResumeError(false) }, () => { if (active) setResumeError(true) })
    return () => { active = false }
  }, [libraryId, view, mode, featureId, currentTitle, group, modelFocus, documents, currentDocument, documentState, documentStates, dock,
    savedStep, presentation, layoutName, comparison, viewports, flowFile, openFolder, toolsOverride])

  function changeDock(next?: InspectorDock) {
    setDock(next)
    setPeek(false)
    if (next && toolsDock.inspectorGrouped && !next.floating) setToolsDock({ ...toolsDock, inspectorGrouped: false })
    if (!next) {
      setLayoutName(undefined)
      setToolsDock(undefined)
      setPanelTabs({})
      setTool(undefined)
    }
  }
  function saveLayout(name: string) {
    if (!appearance.update || namedLayouts.length >= maxNamedLayouts ||
      namedLayouts.some(item => item.name.toLowerCase() === name.toLowerCase())) return
    appearance.update({ ...appearance.value, namedLayouts: [...namedLayouts, {
      name, layout: { ...layout, details: detailsPlace === 'floating' ? dock?.side ?? inheritedSide : detailsPlace,
        detailWidth: dock?.width ?? layout.detailWidth, detailHeight: dock?.height ?? layout.detailHeight }, floating: detailsPlace === 'floating', tools: toolsDock,
    }] })
  }

  function chooseMode(next: Settings['preferences']['opensOn']) {
    setMode(next)
    if (onOpenProject && !settings.onboarded) {
      save({ ...settings, onboarded: true, preferences: preset(next === 'design' ? 'senior' : 'beginner') })
    }
  }

  function navigate(next: View, nextFeature = feature?.id ?? '') {
    const destination = documentKey({ view: next, featureId: nextFeature })
    setDrawer(false)
    if (destination === currentDocument) return
    if (destination === comparisonKey && view !== 'settings' && view !== 'unknowns') {
      setComparison({ view, ...(view === 'feature' && feature && { featureId: feature.id }) })
    }
    if (view !== 'settings' && view !== 'unknowns') documentStates.set(currentDocument, documentState)
    const previous = documentStates.get(destination)
    setView(next)
    if (next === 'feature') setFeatureId(nextFeature)
    setSelection(previous?.selection)
    setConnection(undefined)
    setDiagnostic(undefined)
    setSupportingId(previous?.supportingId ?? '')
    setFlowFile(previous?.flowFile ?? '')
    setOpenFolder(previous?.folder ?? '')
    setTool(undefined)
    setInspectOpen(false)
    if (next === 'map') setGroup(previous?.group ?? '')
    if (next === 'feature') {
      setFeatureMode(modular && compact ? 'list' : previous?.presentation)
      setExpanded(new Set(previous?.expanded))
      setPick(previous?.sequenceIndex === undefined ? undefined : { id: nextFeature, index: previous.sequenceIndex })
    }
    if (next === 'database') setModelFocus(previous?.model ?? hub)
    if (next !== 'settings' && next !== 'unknowns') setDocuments(items => items.some(item => documentKey(item) === destination)
      ? items : [...items.slice(-15), { view: next, ...(next === 'feature' && { featureId: nextFeature }) }])
  }
  function openFeature(id: string) {
    navigate('feature', id)
  }
  function closeDocument(document: ProjectDocument) {
    const key = documentKey(document)
    const rest = shownDocuments.filter(item => documentKey(item) !== key)
    if (currentDocument === key) {
      const next = rest[Math.max(0, shownDocuments.findIndex(item => documentKey(item) === key) - 1)]
      if (next) navigate(next.view, next.featureId)
      else navigate('unknowns')
    }
    documentStates.delete(key)
    setComparison(item => item && documentKey(item) === key ? undefined : item)
    setDocuments(rest)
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
    else {
      setSelection(item)
      setSupportingId('')
      if (groupedInspector) setTool('inspector')
      else setPanelTabs(tabs => tabs.inspector ? { ...tabs, inspector: undefined } : tabs)
      if (modular && compact) showInspector()
      else if (modular && inspectorElement.current) inspectorElement.current.scrollTop = 0
    }
  }
  function openTour() {
    setTourStep(0)
    setPlaying(false)
    setMode('learn')
    setFeatureMode('steps')
    if (tourPick) navigate('feature', tourPick.feature.id)
    setSelection(undefined)
    if (groupedInspector) setTool('inspector')
    setPanelTabs(tabs => tabs.inspector ? { ...tabs, inspector: undefined } : tabs)
    if (compact) showInspector()
    else setPeek(true)
  }
  function goTour(next: number) {
    setPlaying(false)
    setTourStep(next)
    if (tourPick && next < 5) navigate('feature', tourPick.feature.id)
  }
  function closeTour(finished: boolean) {
    setTourStep(undefined)
    setPlaying(false)
    setPeek(false)
    setInspectOpen(false)
    // Finishing on the bundled sample leaves the walkthrough waiting for the user's own project.
    if (tourPick) save({ ...settings, onboarded: true, tour: finished && onSample && settings.tour !== 'done' ? 'sample' : 'done' }, true)
  }
  // It opens by itself on a finished scan, or one that stopped at the time limit, never while a scan is running.
  useEffect(() => {
    if (!modular || scanning || !shouldAutoOpen(settings, onSample) || (!tourPick && (onSample || scanProgress))) return
    openTour()
    if (tourPick && settings.tour !== 'pending') save({ ...settings, onboarded: true, tour: 'pending' }, true)
  }, [])
  // The diagram follows the step: the first box, the first change, or the first thing Pabalu could not see.
  useEffect(() => {
    if (tourStep === undefined || view !== 'feature' || feature?.id !== tourPick?.feature.id) return
    const item = tourStep === 1 || tourStep === 2 ? steps[0] : tourStep === 3 ? steps.find(step => step.kind === 'write')
      : tourStep === 4 ? steps.find(step => step.kind === 'unknown' || step.hasUnknown) : undefined
    setSelection(!item ? undefined : item.ids.length ? { kind: 'step', ids: item.ids } : { kind: 'step-summary', id: item.id })
  }, [tourStep, view, feature?.id, steps.length])
  // A narrow window keeps the inspector closed, which would hide the walkthrough.
  useEffect(() => { if (compact && tourStep !== undefined) setInspectOpen(true) }, [compact, tourStep])
  function showInspector() {
    inspectorTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setInspectOpen(true)
  }
  function closeInspector() {
    setInspectOpen(false)
    inspectorTrigger.current?.focus()
  }
  useEffect(() => {
    if (modular && compact && inspectOpen) inspectorElement.current?.focus({ preventScroll: true })
  }, [modular, compact, inspectOpen])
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
  // A note on anything AI-read is a note on that fact: the server never treats it as a parser step, table or page.
  const aiNoteMark = selection?.kind === 'model' ? facts.models.find(model => model.name === selection.id)?.ai
    : selection?.kind === 'page' ? facts.pages.find(page => page.file === selection.id)?.ai
    : view === 'feature' ? (noteStep || undefined)?.ai ?? (!noteStep ? feature?.ai : undefined) : undefined
  const noteTarget: NoteTarget | undefined = aiNoteMark ? { kind: 'ai_fact', id: aiNoteMark.factId }
    : selection?.kind === 'plan' ? { kind: 'plan', id: selection.id }
    : selection?.kind === 'feature' || selection?.kind === 'group' || selection?.kind === 'page' || selection?.kind === 'model'
    ? { kind: selection.kind, id: selection.id }
    : feature && view === 'feature' ? noteStep
      ? { kind: 'step', id: noteStep.id, feature: feature.id } : { kind: 'feature', id: feature.id } : undefined
  const selectedSymbol = view === 'feature' ? feature?.id : selectedModel && selectedModel.file + '#' + selectedModel.name
  const position = graph?.nodes.find(node => node.id === selectedId)?.position
  const sourceSite = diagnostic ?? (view === 'feature'
    ? sequenceItem && feature ? { file: sequenceItem.file ?? feature.file, line: sequenceItem.line ?? feature.line } : step ?? active?.site
    : selectedModel ?? selectedPage)
  const stepFill = step?.kind === 'unknown' && feature
    ? [...feature.unknowns, ...(feature.outside ?? [])].find(item => item.file === step.file && item.line === step.line && item.fill)?.fill : undefined
  const stepModel = step?.model && facts.models.find(model => model.name === step.model)
  const transaction = feature && step && framesFor(feature, step).findLast(frame => frame.boundary === 'transaction')
  const transactionWrites = transaction && feature ? [...new Set(feature.nodes.filter(node => node.kind === 'write' && !node.attempt && !node.via &&
    framesFor(feature, node).some(frame => frame.key === transaction.key)).flatMap(node => node.model ?? []))] : []
  function panelHost(id: WorkspaceTool, place = toolsDock.panels?.[id]?.place ?? 'tools'): PanelPlace {
    if (compact || (place === 'inspector' && groupedInspector)) return 'tools'
    if (place === 'tools' || place === 'hidden' || place === 'inspector') return place
    if (place !== 'floating' && place === toolsDock.place && !toolsDock.hidden) return 'tools'
    if (place !== 'floating' && place === detailsPlace && !groupedInspector) return 'inspector'
    return place
  }
  function movePanel(id: WorkspaceTool, place: PanelPlace) {
    const previous = toolsDock.panels?.[id]
    setToolsDock({ ...toolsDock, ...(place === 'tools' && { hidden: false }), panels: { ...toolsDock.panels,
      [id]: { place, back: place === 'floating' ? (previous?.place === 'floating' ? previous.back : previous?.place ?? 'tools') : undefined } } })
    if (place === 'inspector' && detailsHidden) { setDock({ ...dock, side: dock?.side ?? inheritedSide, hidden: false }); setPeek(true) }
    const host = panelHost(id, place)
    if (host === 'tools') setTool(id)
    else { if (tool === id) setTool(undefined); setPanelTabs(tabs => ({ ...tabs, [host]: id })) }
    setDraggingDock(undefined)
  }
  function openTool(id: WorkspaceTool, toggle = false) {
    const host = panelHost(id)
    if (host === 'hidden') { movePanel(id, 'tools'); return }
    setInspectOpen(false)
    if (host === 'tools') {
      if (toolsDock.hidden) setToolsDock({ ...toolsDock, hidden: false })
      setTool(toggle && tool === id && !toolsDock.hidden ? undefined : id)
    } else {
      if (host === 'inspector' && detailsHidden) setPeek(true)
      setPanelTabs(tabs => ({ ...tabs, [host]: toggle && host === 'inspector' && tabs[host] === id ? undefined : id }))
    }
  }
  const openSource = () => openTool('source')
  function groupInspector() {
    setDock({ ...dock, side: dock?.side ?? inheritedSide, floating: false, hidden: false })
    setToolsDock({ ...toolsDock, hidden: false, inspectorGrouped: true })
    setTool('inspector')
    setDraggingDock(undefined)
  }
  function toggleFindings() {
    if (view === 'settings' || view === 'unknowns') { navigate('unknowns'); return }
    openTool('unknowns', true)
  }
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
  const stepKinds = { entry: 'Start', check: 'Check', stop: 'Stop', read: 'Read', write: 'Write', transaction: 'Group',
    external: 'Call', unknown: 'Unknown', helper: 'Helper', finish: 'Finish' }
  const explanation = feature && active ? explainTeachingStep(feature, active, step) : undefined
  const selectedTitle = step && active?.id === step.id ? shortTitles.get(step.id) : undefined
  const databaseEffect = modular && stepModel && <section className="effect-block db-effect">
    <h3>Database effect</h3><dl className="effect-summary">
      <dt>Operation</dt><dd>{step?.attempt ? 'Attempted ' : step?.via ? 'Possible ' : ''}{step?.op === 'create' ? 'Create row' : step?.op ?? active?.kind}</dd>
      <dt>Table</dt><dd><button className="text-button" aria-label={'Open ' + stepModel.name + ' model'} onClick={() => openSymbol(stepModel.file + '#' + stepModel.name, 'model')}>{stepModel.name} <ArrowRight aria-hidden /></button></dd>
    </dl></section>
  const featureSections: Record<SectionKey, ReactNode> = {
    decisions: modular && decisions && (active || sequenceItem) ? <details className="reading-block"><summary>Decisions</summary>{decisions}</details> : decisions,
    story: modular && story && (active || sequenceItem)
      ? <details className="reading-block"><summary>Feature overview</summary>{story}</details>
      : <div className={mode === 'learn' ? 'learn-desktop-story' : undefined}>{story}</div>,
    steps: <section className="reading-block" aria-label={modular ? 'Steps in execution order' : 'Steps'}>
      <h2>{modular ? 'Steps in execution order' : 'Steps'}</h2>
      <ol className="step-list">{steps.map(item => {
        const label = modular && item.kind !== 'check' && item.kind !== 'read' ? shortTitles.get(item.id) ?? item.title : item.title
        return <li key={item.id}>
        <button className="text-button" aria-current={active?.id === item.id ? 'step' : undefined}
          aria-label={label === item.title ? undefined : label + '. ' + item.title}
          onClick={() => select(!item.ids.length ? { kind: 'step-summary', id: item.id } : { kind: 'step', ids: item.ids })}><span>{label}</span>
          {modular && <small>{item.hasUnknown ? 'Unknown' : item.kind === 'stop' && /^Go to /.test(item.title) ? 'Finish' : stepKinds[item.kind]}</small>}</button>
      </li>})}</ol>
    </section>,
    step: feature && active && explanation ? <section className="reading-block selected-effect">
      {!modular && <h2>Selected step</h2>}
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
      <StepExplanation data={explanation} node={step} preferences={settings.preferences} focused={modular} title={selectedTitle}
        badge={step?.ai ? <span className="ai-chip">AI-read</span> : <span className={'provenance' + (step?.kind === 'unknown' || active.hasUnknown ? ' warning' : '')}>
          <CodeXml aria-hidden />{step?.kind === 'unknown' || active.hasUnknown ? 'Unknown' : 'From code'}</span>} />
      {stepFill && <div className="ai-fill"><span className="ai-chip">AI-read</span> <strong>Your agent says:</strong> {stepFill.text}
        <AiFactDetails views={project.aiFacts ?? []} mark={stepFill} /></div>}
      <AiFactDetails views={project.aiFacts ?? []} mark={step?.ai} />
      {!compact && databaseEffect}
      {modular && steps.length > 1 && stepIndex >= 0 && <div className="path-so-far"><h3>The path so far</h3>
        <ol>{steps.map((item, index) => <li key={item.id} data-state={index < stepIndex ? 'done' : index === stepIndex ? 'current' : 'next'}>
          <button className="text-button" aria-current={index === stepIndex ? 'step' : undefined} onClick={() => { setPlaying(false); goToStep(index) }}>
            {shortTitles.get(item.id) ?? item.title}</button></li>)}</ol></div>}
    </section> : null,
    source: sourceSite ? <section className="reading-block">{modular
      ? <><h3>Source</h3><p className="location">{sourceSite.file}:{sourceSite.line}</p><button onClick={openSource}><CodeXml aria-hidden /> View source</button>
        {transaction && <div className="effect-block"><h3>Transaction</h3><p>{transactionWrites.length
          ? 'This transaction includes writes to ' + list(transactionWrites) + '. Its changes commit together.' : 'This step runs inside a database transaction.'}</p></div>}</>
      : <Source project={project} site={sourceSite} />}</section> : null,
  }

  const findingsPanel = <section className="full-panel" aria-label="Scan findings">
    <h2>Unknown effects</h2>
    {!unknownCount && <p>No unknown effects were reported in this scan. {scanCoverage}</p>}
    {!!unknownCount && <UnknownCauses features={findings} level={settings.preferences.preset} changes={project.changes && 'diff' in project.changes ? project.changes.diff.unknowns : undefined} onPlace={setDiagnostic}
      onOpen={(feature, unknown) => { openFinding(feature, unknown); setTool(undefined) }} />}
    {aiFound && (aiFound.broken.length > 0 || aiFound.retired > 0 || aiFound.failures.length > 0 || aiFound.outdated > 0) && <section aria-label="AI-read facts">
      <h2><span className="ai-chip">AI-read</span> Facts from your agent that need attention</h2>
      {aiFound.outdated > 0 && <p>{countOf(aiFound.outdated, 'fact')} cite code that changed since your agent read it. They are drawn faded. Ask your agent to read them again.</p>}
      {aiFound.broken.length > 0 && <><p>These are not drawn because their cited code is gone or no longer fits:</p>
        <ul className="findings">{aiFound.broken.map(item => <li key={item.id}><p>{item.kind}: {item.reason}</p></li>)}</ul></>}
      {aiFound.retired > 0 && <p>{countOf(aiFound.retired, 'fact')} replaced by the parser, which now reads that code.</p>}
      {aiFound.failures.length > 0 && <><p>These files in .pabalu/ai-facts could not be read and are ignored:</p>
        <ul className="findings">{aiFound.failures.map(item => <li key={item.file}><p>{item.file}: {item.reason}</p></li>)}</ul></>}
    </section>}
    {allOutside.length > 0 && <><h2>Outside the database</h2>
      <p>Pabalu does not follow these, so data could be read or changed there without showing in the diagrams.</p>
      <ul className="findings">{allOutside.map(({ site, feature }, index) => <li key={index}>
        <p>{featureName(feature)}: {site.reason}</p>
        {site.fill && <p className="ai-fill"><span className="ai-chip">AI-read</span> Your agent says: {site.fill.text}</p>}
        <button className="text-button location" onClick={() => setDiagnostic(site)}>{site.file}:{site.line}</button>
      </li>)}</ul></>}
    <h2>Scan diagnostics</h2>
    {facts.diagnostics.length ? <ul className="findings">{facts.diagnostics.map((item, index) => <li key={index}>
      <p>{item.message}</p><button className="text-button location" onClick={() => setDiagnostic(item)}>{item.file}:{item.line}</button>
      <p className="muted">{item.message.startsWith('Unsupported') ? 'Open a supported Next.js App Router or Laravel project.' : 'Check this location, then open the folder again to rescan.'}</p>
    </li>)}</ul> : <p>No scan diagnostics were reported.</p>}
    {diagnostic && <Source project={project} site={diagnostic} />}
  </section>

  const architecture = [
    { view: 'map', label: 'System', Icon: MapIcon }, { view: 'structure', label: 'Structure', Icon: Layers },
    { view: 'database', label: 'Database', Icon: Database }, { view: 'infrastructure', label: 'Infrastructure', Icon: Server },
    { view: 'pipeline', label: 'Pipeline', Icon: Workflow }, {view:'review',label:'Review',Icon:ListTree},
  ] as const
  const areaName = view === 'feature' && feature ? system.areas.find(area => area.featureIds.includes(feature.id))?.name : undefined
  const breadcrumb = view === 'feature' ? 'Features' + (areaName ? ' / ' + (areaName.startsWith('/') && areaName.length > 1 ? humanName(areaName.slice(1)) : areaName) : '') :
    view === 'settings' || view === 'unknowns' ? 'Project' : 'Architecture / ' + viewTitles[view]
  const documentBar = modular && shownDocuments.length > 0 && <div className="document-bar">
    <nav className="workspace-tabs" aria-label="Open documents">
      {shownDocuments.map(document => {
        const title = documentTitle(document, facts.features)
        const key = documentKey(document)
        return <div className="workspace-tab" key={key} data-active={key === currentDocument}>
          <button aria-current={key === currentDocument ? 'page' : undefined} onClick={() => navigate(document.view, document.featureId)}>{document.view === 'feature' ? <GitBranch aria-hidden /> :
            document.view === 'database' ? <Database aria-hidden /> : <ListTree aria-hidden />}{title}</button>
          <button className="tab-close" aria-label={'Close ' + title} onClick={() => closeDocument(document)}><X aria-hidden /></button>
        </div>
      })}
    </nav>
    {!compact && view !== 'settings' && view !== 'unknowns' && <div className="split-tools">
      {choosingComparison && <label>Compare with <select value={comparisonKey ?? ''} onChange={event => {
        setComparison(candidates.find(item => documentKey(item) === event.target.value))
        setChoosingComparison(false)
      }}>
        <option value="">Select a document</option>
        {candidates.map(item => <option key={documentKey(item)} value={documentKey(item)}>{documentTitle(item, facts.features)}</option>)}
      </select></label>}
      <button aria-label="Split view" title={candidates.length ? 'Compare with another tab' : 'Open another tab to compare'}
        aria-expanded={choosingComparison} disabled={!candidates.length}
        onClick={() => setChoosingComparison(!choosingComparison)}><SquareSplitHorizontal aria-hidden /></button>
    </div>}
  </div>
  const presentations = view === 'feature' && feature && !guessing && <div className="feature-view-tools">
    <div className="button-row" role="group" aria-label="Diagram">
      <button aria-pressed={featureMode === 'steps'} onClick={() => setFeatureMode('steps')}>Steps</button>
      <button aria-pressed={featureMode === 'sequence'} onClick={() => setFeatureMode('sequence')}>Sequence</button>
      {modular && <button aria-pressed={featureMode === 'list'} onClick={() => setFeatureMode('list')}>List</button>}
    </div>
    {!modular && compact && !detailsHidden && <button aria-expanded={inspectOpen} onClick={inspectOpen ? closeInspector : showInspector}>Inspector</button>}
    {sequence && <span className="muted">In code order. {countOf(sequence.unknowns, 'unknown effect')}{sequence.otherChecks ? '; ' + countOf(sequence.otherChecks, 'other check') + ' left out' : ''}.</span>}
  </div>
  const modelFocusControl = view === 'database' && facts.models.length > 0 && <div className="model-focus">
    <label>{modular ? <><Search aria-hidden /><span>Focus on {modelFocus || 'all models'}</span><ChevronDown aria-hidden /></> : 'Focus model '}
    <select aria-label="Focus model" value={modelFocus} onChange={event => {
      setModelFocus(event.target.value)
      setSelection(event.target.value ? { kind: 'model', id: event.target.value } : undefined)
    }}>
      <option value="">All models</option>{facts.models.map(model => <option key={model.name}>{model.name}</option>)}
    </select></label>
    {graph && 'hiddenNeighbors' in graph && typeof graph.hiddenNeighbors === 'number' && graph.hiddenNeighbors > 0 &&
      <span className="muted">{graph.hiddenNeighbors} more connected models in All models</span>}
  </div>
  const stepControls = modular && mode === 'learn' && view === 'feature' && feature && steps.length > 1 && <div className="step-controls" role="group" aria-label="Walk through the steps">
    <button type="button" aria-label="Previous step" disabled={stepIndex <= 0} onClick={() => { setPlaying(false); goToStep(stepIndex - 1) }}><ChevronLeft aria-hidden /></button>
    <span className="step-count" role="status">{stepIndex < 0 ? countOf(steps.length, 'step') : 'Step ' + (stepIndex + 1) + ' of ' + steps.length}</span>
    <button type="button" aria-label="Next step" disabled={stepIndex >= steps.length - 1} onClick={() => { setPlaying(false); goToStep(stepIndex + 1) }}><ChevronRight aria-hidden /></button>
    <button type="button" className="primary" onClick={() => { if (playing) setPlaying(false); else { if (stepIndex >= steps.length - 1) goToStep(0); setPlaying(true) } }}>{playing ? 'Pause' : 'Play the path'}</button>
  </div>
  const documentHeader = <>
    {documentBar}
    <div className="view-heading">
      <div>{modular && <p className="document-path">{breadcrumb}</p>}<h1>{currentTitle}</h1>
        {!modular && view === 'feature' && feature && <p className="location path">{feature.file}:{feature.line}</p>}</div>
      {presentations}{modelFocusControl}{stepControls}
    </div>
  </>
  const availableTools = workspaceTools.filter(id => view !== 'unknowns' || id !== 'unknowns')
  const toolsAt = (place: PanelPlace) => availableTools.filter(id => panelHost(id) === place)
  const extraPanels = (['left', 'right', 'bottom', 'floating'] as const).filter(place => toolsAt(place).length)
  const inspectorTabs = toolsAt('inspector')
  const activeInspectorTool = inspectorTabs.find(id => id === panelTabs.inspector)
  const firstBottomTool = toolsAt('tools').find(id => id !== 'source' || !!sourceSite) ?? (groupedInspector ? 'inspector' : undefined)
  function dropPanel(id: PanelId, place: PanelPlace) {
    if (id === 'inspector') {
      if (place === 'tools') groupInspector()
      else if (place === 'left' || place === 'right' || place === 'bottom') changeDock({ ...dock, side: place, floating: false, hidden: false })
    } else if (id === 'tools') {
      if (place === 'inspector') {
        setToolsDock({ ...toolsDock, hidden: false, inspectorGrouped: true, place: detailsPlace === 'hidden' ? inheritedSide : detailsPlace })
        setTool('inspector')
      } else if (place === 'left' || place === 'right' || place === 'bottom') setToolsDock({ ...toolsDock, place, hidden: false })
    } else movePanel(id, place)
    setDraggingDock(undefined)
  }
  function toolContent(id: WorkspaceTool | 'inspector' | undefined) {
    if (!id || id === 'inspector' || view === 'settings') return null
    if (id === 'source') return <section className="workspace-tool-content" aria-label="Source dock" tabIndex={-1} ref={element => {
      if (compact && element && !element.contains(document.activeElement)) element.focus({ preventScroll: true })
    }}>
      {sourceSite ? <Source project={project} site={sourceSite} /> : <p>Select a cited step or model to see its source.</p>}
      <button onClick={() => {
        const host = panelHost(id)
        if (host === 'tools') setTool(undefined)
        else if (host === 'inspector') setPanelTabs(tabs => ({ ...tabs, inspector: undefined }))
        else movePanel(id, 'tools')
        if (compact) inspectorTrigger.current?.focus()
      }}>Close source</button></section>
    if (view === 'unknowns' || view === 'review') return null
    if (id === 'unknowns') return <div className="workspace-tool-content">{findingsPanel}</div>
    return <section className="workspace-tool-content" aria-label="Changes dock">
      <DesignPanel recordsOnly readOnly={!editable} view={view} facts={facts} feature={feature} table={selectedModel?.name} route={flow?.page.route}
        target={noteTarget} actions={actions} selectedPlan={selection?.kind === 'plan' ? selection.id : undefined} />
    </section>
  }
  function toolTabs(host: PanelPlace, active?: WorkspaceTool | 'inspector', children?: ReactNode, grip?: ReactNode) {
    return <ToolTabs ids={toolsAt(host)} host={host} active={active} sourceAvailable={!!sourceSite} counts={{ changes: actions.data?.changes.length ?? 0, unknowns: unknownCount }}
      inspector={host === 'inspector' || (host === 'tools' && !!groupedInspector)} grip={grip}
      onChoose={id => {
        if (id !== 'inspector') openTool(id, true)
        else if (host === 'inspector') setPanelTabs(tabs => ({ ...tabs, inspector: undefined }))
        else setTool('inspector')
      }}
      onDrag={compact ? undefined : setDraggingDock} onDrop={id => dropPanel(id, host)}>{children}</ToolTabs>
  }
  const floatingSummary = modular && !compact && detailsPlace === 'floating' && !fullFloating && !editable && !activeInspectorTool && active && sourceSite && !guessing
  function dockBack() {
    setDock({ ...dock, side: dock?.side ?? inheritedSide, floating: false })
    if (toolsDock.inspectorGrouped) setTool('inspector')
  }
  const inspector = <aside ref={inspectorElement} tabIndex={-1} hidden={!!groupedInspector && tool !== 'inspector'} className="inspector" data-resizable-dock aria-label="Explanation and source"
    onKeyDown={event => { if (compact && event.key === 'Escape') closeInspector() }}>
    {modular && <InspectorHeader floating={detailsPlace === 'floating'}
      onDockBack={floatingSummary ? undefined : dockBack} onExpand={floatingSummary ? () => setFullFloating(true) : undefined}
      onClose={compact ? closeInspector : undefined}
      onGroup={!compact && !groupedInspector ? groupInspector : undefined}
      onPlace={compact ? undefined : place => changeDock({ ...dock, side: place === 'floating' ? dock?.side ?? inheritedSide : place, floating: place === 'floating' })}
      onHide={() => changeDock({ ...dock, side: dock?.side ?? inheritedSide, hidden: true })}
      onDropTools={id => { if (id === 'tools' || workspaceTools.some(tool => tool === id)) dropPanel(id as PanelId, 'inspector') }}
      onDrag={compact ? undefined : active => setDraggingDock(active ? 'inspector' : undefined)} />}
    {modular && !compact && !groupedInspector && (detailsPlace === 'left' || detailsPlace === 'right') &&
      <DockDivider className="inspector-divider" property="--detail-width"
        measure={(delta, width, span) => Math.round(Math.min(55, Math.max(22, (width + delta * (detailsPlace === 'left' ? 1 : -1)) / span * 100)))}
        onResize={width => setDock({ ...dock, side: detailsPlace, width })} />}
    {modular && !compact && !groupedInspector && detailsPlace === 'bottom' && <DockDivider vertical className="bottom-divider" property="--inspector-height"
      measure={(delta, height) => panelHeight(height - delta)} onResize={height => setDock({ ...dock, side: 'bottom', height })} />}
    {tourStep !== undefined && <Tour step={tourStep} content={tour} because={tourPick?.because} playing={playing}
      note={scanProgress?.stopped ? 'The scan stopped early: ' + scanProgress.traced + ' of ' + scanProgress.total + ' features traced.' : undefined}
      onStep={goTour} onClose={closeTour} onView={next => { closeTour(false); navigate(next) }}
      onPlay={() => { if (playing) setPlaying(false); else { if (stepIndex >= steps.length - 1) goToStep(0); setPlaying(true) } }} />}
    {tourStep === undefined && !!inspectorTabs.length && <>{toolTabs('inspector', activeInspectorTool)}{toolContent(activeInspectorTool)}</>}
    {tourStep === undefined && floatingSummary && <section className="floating-selection"><h2>{selectedTitle ?? explanation?.title ?? active.title}</h2>
      <button className="location" aria-label="View source" title={sourceSite.file + ':' + sourceSite.line} onClick={openSource}>{sourceSite.file.split('/').at(-1)}:{sourceSite.line}</button>
      <button onClick={dockBack}><PanelRight aria-hidden /> Dock back</button>
    </section>}
    <div hidden={tourStep !== undefined || !!activeInspectorTool || !!floatingSummary}>
    {editable && editorKind && <div id="editor-properties" ref={setPropertiesHost} />}
    {editable && view !== 'settings' && view !== 'unknowns' && view !== 'review' && (editorKind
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
        {(modular && (active || sequenceItem) ? [...layout.order.filter(key => key !== 'story'), 'story' as const] : layout.order)
          .filter(key => !layout.hidden.includes(key))
          .map(key => <Fragment key={key}>{modular && key === 'steps'
            ? !active && !sequenceItem && !compact && featureMode !== 'list' && <section className="reading-block">
              <h2>Steps</h2><button className="explain" onClick={() => setFeatureMode('list')}>View steps in order</button>
            </section>
            : featureSections[key]}</Fragment>)}
        {compact && !layout.hidden.includes('step') && databaseEffect}
        {modular && explanation && !layout.hidden.includes('step') && <StepContext data={explanation} node={step} preferences={settings.preferences} />}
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
      {!modular && <Source project={project} site={{ file: sequenceItem.file ?? feature.file, line: sequenceItem.line ?? feature.line }} />}
      {editable && <button onClick={() => setAfter({ stepId: sequenceItem.stepId, key: (after?.key ?? 0) + 1 })}>Add a step after this</button>}
    </section>}
    {view === 'pipeline' && facts.pipeline && <PipelineDetails pipeline={facts.pipeline} selection={selection} />}
    {view === 'infrastructure' && facts.infrastructure && <InfrastructureDetails infra={facts.infrastructure} selection={selection} />}
    {view === 'structure' && structure && <StructureDetails structure={structure} facts={facts} selection={selection} onFeature={openFeature} />}
    {(view === 'map' || view === 'database') && <>
      {settings.preferences.explanations !== 'off' && !(modular && editable && selection?.kind === 'plan') && <section className="reading-block"><h2>{view === 'map' ? 'System summary' : 'Database summary'}</h2>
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
        <AiFactDetails views={project.aiFacts ?? []} mark={selectedModel.ai} />
        {modular ? <button onClick={openSource}>View source</button> : <Source project={project} site={selectedModel} />}
      </section>}
      {selectedPage && <section className="reading-block"><h2>{system.mobile ? 'Screen' : 'Page'} details</h2><p>{selectedPage.route}</p><Source project={project} site={selectedPage} /></section>}
      {!selection && <p className="muted">{view === 'map' ? group ? 'Choose a ' + (system.mobile ? 'screen' : 'page') + ' to see its features, or a table to see its fields.' : 'Choose an area to see its ' + (system.mobile ? 'screens' : 'pages') + ' and the data they touch.' : 'Choose a model to see fields and relations.'}</p>}
    </>}
    {(view !== 'feature' || !feature || guessing) && !layout.hidden.includes('decisions') && decisions}
    </div>
  </aside>

  return <div className={['workspace', modular ? 'modular-workspace' : '', dense ? 'dense' : '', 'nav-' + layout.nav, 'details-' + detailsPlace,
    groupedInspector ? 'grouped-inspector' : '', inspectOpen ? 'inspect-open' : ''].join(' ')} style={{
      '--nav-width': layout.navWidth + 'px', '--detail-width': (dock?.width ?? layout.detailWidth) + '%',
      '--inspector-height': (dock?.height ?? layout.detailHeight ?? 200) + 'px',
    } as CSSProperties}>
    <a className="skip-link" href="#workspace-content">Skip to diagram and details</a>
    <header className="topbar">
      <button className="nav-toggle" aria-label="Navigation" aria-expanded={drawer} aria-controls="navigation" onClick={() => setDrawer(!drawer)}><Menu aria-hidden /></button>
      <WorkspaceBrand />
      {modular ? <button className="project-switcher" aria-label="Projects" title="Switch project" onClick={onOpenProject}>
        <Folder aria-hidden /><span>{project.name}</span><ChevronDown aria-hidden /></button> : <span>{project.name}</span>}
      {project.readOnly && <small>Read-only</small>}
      {modular && compact ? <select className="compact-mode-switch" aria-label="Workspace mode" value={mode}
        onChange={event => chooseMode(event.target.value === 'design' ? 'design' : 'learn')}>
        <option value="learn">Learn</option><option value="design">Design</option>
      </select> : <div className="button-row mode-switch" aria-label="Workspace mode">
        <button aria-pressed={mode === 'learn'} onClick={() => chooseMode('learn')}>Learn</button>
        <button aria-pressed={mode === 'design'} onClick={() => chooseMode('design')}>Design</button>
      </div>}
      {modular && <LayoutControls dock={dock ?? (namedLayout?.floating ? { side: inheritedSide, floating: true } : undefined)}
        inheritedSide={inheritedSide} inheritedWidth={layout.detailWidth} inheritedHeight={layout.detailHeight ?? 200} inspectorHidden={detailsHidden} onDock={changeDock}
        tools={toolsDock} defaultToolHeight={defaultToolHeight} onTools={setToolsDock} onMoveTool={movePanel}
        layouts={namedLayouts} onApply={name => { setLayoutName(name); setDock(undefined); setToolsDock(undefined); setPeek(false) }}
        onSave={appearance.update ? saveLayout : undefined}
        onRemove={appearance.update ? name => appearance.update?.({ ...appearance.value, namedLayouts: namedLayouts.filter(item => item.name !== name) }) : undefined} />}
      <div className="topbar-actions">{modular && !scanning && <button onClick={openTour}>Walk me through</button>}{(project.workspaceId || (onRefresh && libraryId)) && <button disabled={actions.busy || saving} onClick={() => {
          if (project.workspaceId) void actions.act('rescan', {})
          else if (libraryId) onRefresh?.(libraryId)
        }}><RotateCw aria-hidden />Rescan</button>}
        {detailsHidden && <button aria-pressed={peek} onClick={() => { setPeek(true); if (compact) showInspector() }}><PanelRight aria-hidden /> Details</button>}
        {onConnectAgent && <button aria-label="Connect AI agent" title="Connect AI agent" onClick={onConnectAgent}><Plug aria-hidden /></button>}
        {modular && <button aria-label="Settings" title="Settings" onClick={() => navigate('settings')}><SlidersHorizontal aria-hidden /></button>}
      </div>
      {modular && compact && <details className="compact-menu panel-menu"><summary role="button" aria-label="Workspace options"><Ellipsis aria-hidden /></summary>
        <div onClick={event => { event.currentTarget.closest('details')!.open = false }}>
          {!scanning && <button onClick={openTour}>Walk me through</button>}<button onClick={() => navigate('settings')}>Settings</button>{(project.workspaceId || (onRefresh && libraryId)) && <button disabled={actions.busy || saving} onClick={() => {
          if (project.workspaceId) void actions.act('rescan', {})
          else if (libraryId) onRefresh?.(libraryId)
        }}><RotateCw aria-hidden />Rescan</button>}
          <button onClick={() => { setPeek(true); showInspector() }}>Inspector</button>
          {sourceSite && <button onClick={openSource}>Source</button>}
          <button onClick={toggleFindings}>Project unknowns</button>
          <button onClick={() => openTool('changes')}>Changes</button>
        </div></details>}
    </header>
    <nav className={'navigation ' + (drawer ? 'is-open' : '')} id="navigation" aria-label="Project navigation">
      {modular && <h2 className="explorer-title">Explorer</h2>}
      <label className="search-field"><Search aria-hidden /><input type="search" aria-label="Search features" placeholder={modular ? 'Find in project' : 'Search features'}
        value={query} onChange={event => setQuery(event.currentTarget.value)} /></label>
      <div className="architecture-tree">
        {modular && <h2 className="tree-heading"><ChevronDown aria-hidden />Architecture</h2>}
        {architecture.filter(item => (!modular || item.label.toLowerCase().includes(query.toLowerCase().trim())) && !(scanProgress && item.view === 'review')).map(({ view: target, label, Icon }) =>
          <button key={target} aria-current={view === target ? 'page' : undefined} onClick={() => navigate(target)}><Icon aria-hidden />{label}{target === 'review' && <span className="count">{review.count}</span>}</button>)}
        {!modular && <button aria-current={view === 'unknowns' ? 'page' : undefined} onClick={() => navigate('unknowns')}><TriangleAlert aria-hidden />Unknowns <span className="count">{unknownCount}</span></button>}
      </div>
      <FeatureExplorer facts={facts} areas={system.areas} grouped={modular} query={query} marks={changeMark}
        {...(scanProgress && { untraced: scanProgress.untraced, stopped: !!scanProgress.stopped })}
        current={view === 'feature' ? feature?.id : undefined} recent={feature?.id} onOpen={openFeature} />
      {compact && modular && shownDocuments.length > 0 && <details className="drawer-documents"><summary>Open documents</summary>
        {shownDocuments.map(item => <button key={documentKey(item)} onClick={() => navigate(item.view, item.featureId)}>{documentTitle(item, facts.features)}</button>)}</details>}
    </nav>
    <main className="content" id="workspace-content" tabIndex={-1}>
      {scanProgress && <div className="scan-bar">
        {scanning && !scanProgress.stopped && <ScanConstellation compact traced={scanProgress.traced} total={scanProgress.total} />}
        <p role="status">{scanBarText(scanProgress)}{scanning && !scanProgress.stopped && scanProgress.untraced[0] && <span className="scan-next"> · Next: {scanProgress.untraced[0].route ?? scanProgress.untraced[0].name}</span>}</p>
        {scanning ? <button onClick={scanning.onCancel}>Cancel scan</button>
          : scanProgress.stopped && libraryId && onRefresh && <button disabled={saving} onClick={() => onRefresh(libraryId)}><RotateCw aria-hidden />Scan again</button>}
      </div>}
      {notices}
      {project.changes && !scanProgress && changesDismissed !== (project.scannedAt ?? '') && ('diff' in project.changes || !project.fromSavedScan) &&
        <ScanChangesBanner changes={project.changes} level={settings.preferences.preset} onOpen={openFeature} onDismiss={() => setChangesDismissed(project.scannedAt ?? '')} />}
      {resumeError && <p className="banner warning" role="status">This project view could not be saved.</p>}
      {actions.error && <p className="app-message warning" role="alert">{actions.error}</p>}
      {onRescan && !project.readOnly && !project.workspaceId && <p className="banner">Workspace storage is unavailable. Check the per-user storage directory.</p>}
      {onOpenProject && !settings.onboarded && tourStep === undefined && <section className="first-mode">
        <p><strong>Choose how to start.</strong> Learn follows the code. Design lets you draft changes.</p>
        <div className="button-row">
          <button className="primary" disabled={saving} onClick={() => chooseMode('learn')}>Start in Learn</button>
          <button disabled={saving} onClick={() => chooseMode('design')}>Start in Design</button>
          <button className="text-button" disabled={saving} onClick={() => save({ ...settings, onboarded: true })}>Dismiss</button>
        </div>
      </section>}
      <div className={'workspace-docks tools-' + (compact ? 'bottom' : toolsDock.place) + (view === 'unknowns' || view === 'settings' ? ' utility-page' : '')}
        style={modular ? { '--tools-width': (toolsDock.width ?? 300) + 'px', '--tools-height': (toolsDock.height ?? defaultToolHeight) + 'px', ...dockGrid(detailsPlace, toolsDock, split, !!groupedInspector, extraPanels) } as CSSProperties : undefined}>
      {(view === 'settings' || view === 'unknowns') && documentHeader}
      {view === 'settings' ? <><SettingsPanel settings={settings} save={save} saving={saving} />
          {appearance.update && <section className="full-panel"><h2>Appearance</h2><button onClick={() => appearance.setOpen(true)}><Palette aria-hidden /> Customize</button></section>}
          {onExport && <section className="full-panel"><h2>Export</h2><p>The HTML file contains code from this project and works offline.{project.aiFacts?.length ? ' This export also contains AI-read claims, labelled as such.' : ''}</p>
            <button disabled={saving} onClick={onExport}>Download HTML</button></section>}</> :
        view === 'review' ? <div className="workspace-document-area"><div className="diagram-column">{documentHeader}<div className="document-surface"><ReviewDocument state={review} open={e=>{
          if (e.feature) { navigate('feature',e.feature); setFeatureMode('steps'); if(e.node) { setSelection({kind:'step',ids:[e.node]}); setSupportingId(e.node) } }
          else if(e.model) { navigate('database'); setModelFocus(e.model); setSelection({kind:'model',id:e.model}) }
          else if(e.variable) { navigate('infrastructure'); const service=facts.infrastructure?.variables.find(v=>v.name===e.variable)?.service
            setSelection({kind:'infra',id:service==='database'?'database:'+(facts.infrastructure?.database[0]?.id??'none'):service?'service:'+service:'app'}) }
          else { navigate('pipeline'); setSelection({kind:'pipeline',id:'script:test'}) }
          setDiagnostic(e); showInspector()
        }}/></div></div></div> :
        view === 'unknowns' ? findingsPanel :
          <div className={'workspace-document-area' + (split ? ' has-comparison' : '')}>
          <CanvasSession.Provider value={modular ? canvasSession(viewportKey) : undefined}><div className="diagram-layout">
            <div className={'diagram-column' + (graph?.scrollHeight ? ' diagram-scroll' : '')}>
              {documentHeader}
              <div className="document-surface">
              {!facts.features.length && <p className="banner">No features found. {scanCoverage}</p>}
              {view === 'database' && facts.models.some(model => model.store === 'firestore') && <p className="banner">{firestoreNote}</p>}
              {view === 'database' && facts.models.some(model => model.noSchema) && <p className="banner">{mongoNote}</p>}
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
                <span className="muted"><b style={{ color: 'var(--flow-read)' }}>━</b> shows <b style={{ color: 'var(--flow-write)' }}>━</b> saves <b style={{ color: 'var(--flow-both)' }}>━</b> shows and saves; dashed means may</span>
                {editable && !group && selection?.kind === 'group' && <button onClick={() => focusGroup(selection.id)}>Open {system.areas.find(item => item.id === selection.id)?.name ?? selection.id}</button>}
              </div>}
              {view === 'pipeline' && <div className="diagram-toolbar">
                <span className="muted">Seen in workflow files, package scripts and schedule settings. Pabalu cannot tell whether a run passed. Secrets show by name only.</span>
              </div>}
              {view === 'infrastructure' && <div className="diagram-toolbar">
                <span className="muted">Seen in config files and code. Pabalu cannot see what is deployed, and never reads a variable value.</span>
              </div>}
              {view === 'structure' && <div className="diagram-toolbar">
                <span className="muted"><b style={{ color: 'var(--flow-read)' }}>━</b> shows <b style={{ color: 'var(--flow-write)' }}>━</b> saves <b style={{ color: 'var(--flow-both)' }}>━</b> shows and saves; dashed means may. A line from an area to a file means its code goes through the file.</span>
                {openFolder && <button onClick={() => { setOpenFolder(''); setSelection(undefined) }}>Show all folders</button>}
              </div>}
              {view === 'feature' && expanded.size > 0 && <div className="diagram-toolbar"><button onClick={() => { setExpanded(new Set()); setSelection(undefined); setSupportingId('') }}>Collapse expanded steps</button></div>}
              {!modular && mode === 'learn' && view === 'feature' && showStory && <div className="learn-mobile-story">{story}</div>}
              {guessing && feature && <Guess key={feature.id} feature={feature} models={facts.models} onAnswer={answer => setAnswers({ ...answers, [feature.id]: answer })} />}
              {!guessing && sequence && <Sequence sequence={sequence} selected={sequenceIndex} onSelect={index => {
                setPick({ id: feature!.id, index })
                if (modular && compact) showInspector()
              }} />}
              {view === 'pipeline' && !facts.pipeline && <p className="banner">Rescan to read configuration. This scan was saved before Pabalu read workflow files.</p>}
              {view === 'infrastructure' && !facts.infrastructure && <p className="banner">Rescan to read configuration. This scan was saved before Pabalu read config files.</p>}
              {!guessing && graph && !sequence && editable && editorKind && project.workspaceId && <EditorShell key={graphKey + ':' + mode} view={editorKind} graph={graph} graphKey={graphKey}
                target={propertiesHost} initialSelection={selectedId}
                workspaceId={project.workspaceId} actions={actions} areaPrefix={view === 'map' ? areaPrefix : ''} feature={feature} tables={facts.models.filter(model => model.kind === 'model').map(model => model.name)}
                pagesOf={areaId => (view === 'structure' ? structure?.areas : system.areas)?.find(item => item.id === areaId)?.pages.map(page => page.route) ?? []}
                onInspect={item => item.kind === 'folder' ? setSelection(item) : select(item)}
                label={view === 'pipeline' ? 'Pipeline diagram' : view === 'infrastructure' ? 'Infrastructure diagram' : view === 'map' ? 'System flowchart canvas' : view === 'feature' ? 'Feature flowchart' : view === 'structure' ? 'Structure diagram' : 'Database diagram'} />}
              {!guessing && view === 'feature' && featureMode === 'list' && <div className="workspace-step-list">{featureSections.steps}</div>}
              {!guessing && graph && !sequence && !(view === 'feature' && featureMode === 'list') && !(editable && editorKind && project.workspaceId) && <Canvas key={graphKey + ':' + mode} graph={graph} selected={selectedId}
                onConnect={editable && !actions.busy && (view === 'database' || view === 'feature' || (view === 'map' && !!group)) ? connect : undefined}
                onMove={editable && actions.data ? (node, position) => actions.act('layout', { graph: graphKey, node, position }) : undefined}
                label={view === 'pipeline' ? 'Pipeline diagram' : view === 'infrastructure' ? 'Infrastructure diagram' : view === 'structure' ? 'Structure diagram' : view === 'map' ? 'System flowchart canvas' : view === 'database' ? 'Database diagram' : 'Feature flowchart'} onSelect={select} />}
              {modular && view === 'database' && <div className="relation-key"><span>Declared relation</span>
                {graph?.edges.some(edge => edge.label === 'Possible link') && <span className="possible">Possible link</span>}
                {editable && <span className="planned">Planned change</span>}</div>}
            </div></div>
            {!groupedInspector && inspector}
          </div></CanvasSession.Provider>
          {split && otherDocument && <CanvasSession.Provider key={comparisonKey} value={canvasSession('compare:' + comparisonKey)}>
            <WorkspaceComparison document={otherDocument} title={documentTitle(otherDocument, facts.features)} facts={facts}
              system={system} group={comparisonState?.group} model={comparisonState?.model}
              mainSteps={settings.preferences.detail === 'main'}
              revealFeature={mode !== 'learn' || !settings.preferences.guessFirst || !!answers[otherDocument.featureId ?? '']}
              onActivate={item => {
                navigate(otherDocument.view, otherDocument.featureId)
                if (item) setSelection(item)
              }}
              onClose={() => { setComparison(undefined); setChoosingComparison(false) }} />
          </CanvasSession.Provider>}
          </div>}
      {modular && view !== 'settings' && (!toolsDock.hidden || compact) && <div className="workspace-tools" data-resizable-dock>
        {toolTabs('tools', tool, <>
          {!compact && toolsDock.place === 'floating' && <button onClick={() => setToolsDock({ ...toolsDock, place: toolsDock.lastDock ?? 'bottom' })}>Dock tools back</button>}
          {!compact && (toolsDock.place === 'bottom'
            ? <button className="hide-tools toggle-bottom" aria-label={tool ? 'Collapse bottom panel' : 'Expand bottom panel'} aria-expanded={!!tool}
              disabled={!tool && !firstBottomTool} onClick={() => setTool(tool ? undefined : firstBottomTool)}><ChevronDown aria-hidden /></button>
            : <button className="hide-tools" aria-label="Hide tools dock" onClick={() => setToolsDock({ ...toolsDock, hidden: true })}><X aria-hidden /></button>)}
        </>, !compact && <span className="tools-grip" draggable title="Drag tools dock" onDragStart={event => {
          event.dataTransfer.setData(dockMime, 'tools')
          event.dataTransfer.effectAllowed = 'move'
          setDraggingDock('tools')
        }} onDragEnd={() => setDraggingDock(undefined)}><GripVertical aria-hidden /></span>)}
        {!compact && (toolsDock.place === 'left' || toolsDock.place === 'right') && <DockDivider className="tools-divider" property="--tools-width" measure={(delta, width) => {
          const [minimum, maximum] = toolDockWidths
          return Math.round(Math.min(maximum, Math.max(minimum, width + delta * (toolsDock.place === 'left' ? 1 : -1))))
        }} onResize={width => setToolsDock({ ...toolsDock, width })} />}
        {groupedInspector && inspector}
        {!compact && tool && toolsDock.place === 'bottom' && <DockDivider vertical className="bottom-divider" property="--tools-height"
          measure={(delta, height) => panelHeight(height - delta)} onResize={height => setToolsDock({ ...toolsDock, height })} />}
        {tool !== 'inspector' && toolsAt('tools').some(id => id === tool) && toolContent(tool)}
      </div>}
      {modular && !compact && view !== 'settings' && extraPanels.map(place => {
        const ids = toolsAt(place)
        const active = ids.find(id => id === panelTabs[place]) ?? ids[0]
        return <section className="extra-panels" data-place={place} key={place} aria-label={place[0].toUpperCase() + place.slice(1) + ' panels'}>
          {toolTabs(place, active, place === 'floating' && <button onClick={() => movePanel(active, toolsDock.panels?.[active]?.back ?? 'tools')}>Dock {toolTitles[active]} back</button>)}
          {toolContent(active)}
        </section>
      })}
      {draggingDock && !compact && <DockTargets dragging={draggingDock} onDock={side => dropPanel(draggingDock, side)} />}
      </div>
    </main>
    {modular && <footer className="workspace-status"><Save aria-hidden /><span title={project.scannedAt && new Date(project.scannedAt).toLocaleString()}>{project.scanSaved || project.fromSavedScan ? 'Saved scan' : 'Current scan'}</span>
      {project.scannedAt && <time className="sr-only" dateTime={project.scannedAt}>{new Date(project.scannedAt).toLocaleString()}</time>}
      <span className="status-project">{project.name}</span><button onClick={toggleFindings}><TriangleAlert aria-hidden /> {countOf(unknownCount, 'project unknown')}</button>
    </footer>}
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
