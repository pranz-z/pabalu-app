import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Folder, Plug, SlidersHorizontal } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import './style.css'
import './workbench.css'
import type { LocalState, ProjectResume, ProjectView, ScanStatus } from '../src/shared/local.js'
import { visiblePartial } from './scanProgress.js'
import { ScanScreen } from './ScanScreen.js'
import { shouldAutoOpen } from '../src/explain/tour.js'
import { defaults, preset, type PresetName, type Settings } from '../src/shared/preferences.js'
import { api, ApiError, bootstrap, downloadExport, stayConnected } from './api.js'
import { LevelChoice, ProjectLibrary, ProjectPicker, type ProjectChoice } from './Onboarding.js'
import { chromeInk, defaultAppearance, safeColors } from '../src/shared/appearance.js'
import { libraryDay } from './libraryDay.js'
import { AppearanceProvider, useAppearance } from './appearance.js'
import { WorkspaceBrand } from './WorkspaceBrand.js'
import { ConnectAgent } from './ConnectAgent.js'
import { Customizer } from './Customizer.js'
import { NotAnApp } from './NotAnApp.js'
import { desktop } from './desktop.js'
import { Workspace } from './Workspace.js'

if (bootstrap.mode === 'local' && desktop?.integratedTitleBar) document.documentElement.dataset.desktopFrame = 'true'

function LocalApp() {
  const appearance = useAppearance()
  const [state, setState] = useState<LocalState>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [connecting, setConnecting] = useState(false)
  const shouldPoll = (state: LocalState) => state.scan.phase === 'scanning'
  const poll = !state || shouldPoll(state)
  // The project a running scan has traced so far, fetched when the scan reports a new revision.
  const [kept, setPartial] = useState<{ revision: number; project: ProjectView }>()
  const partial = visiblePartial(state?.scan, kept)
  const revision = state?.scan.phase === 'scanning' ? state.scan.revision : undefined
  useEffect(() => {
    if (revision === undefined) {
      // A scan with no update yet is a new one: drop the previous scan's partial project.
      setPartial(undefined)
      if (state && state.scan.phase !== 'scanning' && state.scan.phase !== 'ready') carryFor.current = undefined
      return
    }
    const controller = new AbortController()
    api<ProjectView>('scan/partial', undefined, controller.signal)
      .then(project => { if (!controller.signal.aborted) setPartial({ revision, project }) }, () => {})
    return () => controller.abort()
  }, [revision, state?.scan.phase])
  // Where the user was in the partial project, so the finished one opens at the same place.
  const place = useRef<Pick<ProjectResume, 'view' | 'mode' | 'featureId'> | undefined>(undefined)
  const carryFor = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!poll || busy) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function request() {
      try {
        const next = await api<LocalState>('state', undefined, controller.signal)
        if (controller.signal.aborted) return
        setState(next)
        setError('')
        if (shouldPoll(next)) timer = setTimeout(request, 650)
      } catch (error) {
        if (!controller.signal.aborted) setError((error as Error).message)
      }
    }
    void request()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [poll, busy, refresh])

  useEffect(() => {
    const controller = new AbortController()
    stayConnected(controller.signal)
    return () => controller.abort()
  }, [])

  async function save(settings: Settings) {
    const next = await api<Settings>('preferences', settings)
    setState(previous => previous && { ...previous, settings: next })
  }

  async function choose(choice: ProjectChoice) {
    await startScan('scan', choice)
  }

  async function startScan(path: string, input: unknown) {
    const scan = await api<ScanStatus>(path, input)
    setState(previous => previous && { ...previous, scan })
    setPicking(false)
  }

  async function perform(task: () => Promise<void>, message = '') {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await task()
      setNotice(message)
    } catch (error) { setError((error as Error).message) }
    finally { setBusy(false) }
  }

  // File > Open in the desktop menu, or launching Pabalu again with a folder.
  useEffect(() => desktop?.onOpenProject(choice => void perform(() => choose(choice))), [])

  // File > Connect AI Agent in the desktop menu.
  useEffect(() => desktop?.onConnectAgent(() => setConnecting(true)), [])

  function showProjects() {
    setPicking(true)
    void api<LocalState>('state').then(next => setState(previous => previous && {
      ...previous, projects: next.projects, libraryUnavailable: next.libraryUnavailable,
    }), error => setError((error as Error).message))
  }

  const readyProject = state?.scan.phase === 'ready' ? state.scan.project : undefined
  // A project that finished after showing its partial view opens where the user was in it.
  const ready = useMemo(() => {
    if (!readyProject) return undefined
    const carried = carryFor.current === readyProject.name && place.current
    if (!carried || !readyProject.library) return readyProject
    return { ...readyProject, library: { ...readyProject.library, resume: { ...readyProject.library.resume, ...carried } } }
  }, [readyProject])
  const library = !!state && (picking || state.scan.phase === 'idle' || state.scan.phase === 'error')
  const day = library ? libraryDay(appearance.theme) : undefined
  // The title bar's buttons follow the bar they sit on: ink on the day paper here, the theme's own ink elsewhere.
  useEffect(() => {
    if (!desktop?.integratedTitleBar || !day) return
    desktop.setCaptionInk(day.ink)
    const colors = safeColors(appearance.theme.colors)
    const dark = parseInt(colors.surface.slice(1, 3), 16) + parseInt(colors.surface.slice(3, 5), 16) + parseInt(colors.surface.slice(5, 7), 16) < 384
    return () => desktop?.setCaptionInk(chromeInk(appearance.theme.material, colors, dark ? 'dark' : 'light'))
  }, [day?.ink, appearance.theme])
  const workspace = !library && (state?.scan.phase === 'scanning' && !!partial) || !library && state?.scan.phase === 'ready' && (state.scan.project.folder?.supported !== false || !!state.scan.project.sampleEdition)
  const notices = <>
    {error && <p className="app-message warning" role="alert">{error}</p>}
    {notice && <p className="app-message" role="status">{notice} <button className="text-button" onClick={() => setNotice('')}>Dismiss</button></p>}
  </>
  let content
  if (!state) content = <main className="setup"><h1>Pabalu</h1>
    {!error ? <p role="status">Connecting to the local server…</p> : <button onClick={() => setRefresh(refresh + 1)}>Try again</button>}
  </main>
  else if (picking || state.scan.phase === 'idle' || state.scan.phase === 'error') content = <div className="library-shell" data-day={day ? '' : undefined} style={day?.style}>
    <header className="library-chrome"><WorkspaceBrand /><span><Folder aria-hidden /> Projects</span>
      {(state.scan.phase === 'ready' || state.scan.phase === 'scanning') && <button onClick={() => setPicking(false)}>Back to project</button>}
      <button onClick={() => setConnecting(true)}><Plug aria-hidden /> Connect AI agent</button>
      <button onClick={() => appearance.setOpen(true)}><SlidersHorizontal aria-hidden /> Settings</button>
    </header>
    {notices}
    <main className="projects-page library-board">
    <section className="library-intro">
      <h1>See how your code fits together.</h1>
      <p className="lead">Open a project and Pabalu draws its features, routes and database as diagrams, with a plain explanation for every step.</p>
      <ProjectPicker folder={state.folder} githubConfigured={state.githubConfigured} busy={busy} onChoose={choice => void perform(() => choose(choice))} />
      {!state.projects?.length && shouldAutoOpen(state.settings, false) && <p className="muted">After your first scan, Pabalu walks you through one feature of your app.</p>}
      <LevelChoice value={state.settings.preferences.preset} disabled={busy}
        onChange={(level: PresetName) => void perform(() => save({ ...state.settings, preferences: preset(level) }), 'Settings saved.')} />
    </section>
    <div className="library-recent">
    {state.scan.phase === 'error' && <p className="warning" role="alert">{state.scan.message}</p>}
    {state.libraryUnavailable && <p className="warning" role="status">Saved projects are unavailable. Check the per-user preferences folder.</p>}
    <ProjectLibrary projects={state.projects ?? []} active={state.scan.phase === 'ready' ? state.scan.project.library?.id : undefined} busy={busy}
      onOpen={(id, refresh) => void perform(async () => {
        try { await startScan('library/open', { id, refresh, snapshotOnly: !refresh }) }
        catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            setState(previous => previous && { ...previous, projects: previous.projects.map(item => item.id === id ? { ...item, hasSavedScan: false } : item) })
          }
          throw error
        }
      })}
      onRemove={id => perform(async () => {
        await api('library/remove', { id })
        setState(await api<LocalState>('state'))
      }, 'Project removed from the library.')} />
    <p className="muted library-note">No AI needed to read your diagrams. Use Connect AI agent in the top bar if you want an agent to see the changes you plan.</p>
    <button className="sample-link text-button" disabled={busy} onClick={() => void perform(() => choose({ choice: 'sample' }))}>Explore Pabalu itself <ArrowRight aria-hidden /></button>
    <p className="muted">35 AI-read facts, cited and checked for existence, not reviewed.</p>
    </div>
  </main><footer className="workspace-status"><Folder aria-hidden /> Local project library</footer></div>
  else if (state.scan.phase === 'scanning' && partial) {
    carryFor.current = partial.project.name
    content = <Workspace key={'scanning:' + partial.project.name} project={partial.project} settings={state.settings} saving={busy} notices={notices}
      save={(settings, quiet) => void perform(() => save(settings), quiet ? '' : 'Settings saved.')} onOpenProject={showProjects} onConnectAgent={() => setConnecting(true)}
      scanning={{ onCancel: () => void perform(async () => {
        const scan = await api<ScanStatus>('scan/cancel', {})
        setState(previous => previous && { ...previous, scan })
      }) }}
      onPlace={next => { place.current = next }} />
  }
  else if (state.scan.phase === 'scanning') content = <ScanScreen scan={state.scan} busy={busy} onPick={() => setPicking(true)}
    retry={error ? () => setRefresh(refresh + 1) : undefined} onCancel={() => void perform(async () => {
      const scan = await api<ScanStatus>('scan/cancel', {})
      setState(previous => previous && { ...previous, scan })
    })} />
  // A folder no reader supports still opens when the user's agent has drawn some of it.
  else if (state.scan.project.folder?.supported === false && !state.scan.project.sampleEdition && !state.scan.project.aiFacts?.some(view => view.state === 'checked' || view.state === 'outdated')) content = <NotAnApp project={state.scan.project} busy={busy}
    onChoose={choice => void perform(() => choose(choice))} onOpenProject={showProjects} />
  else content = <Workspace key={ready!.workspaceId ?? ready!.library?.id ?? ready!.name} project={ready!} settings={state.settings} saving={busy} notices={notices}
    save={(settings, quiet) => void perform(() => save(settings), quiet ? '' : 'Settings saved.')} onOpenProject={showProjects} onConnectAgent={() => setConnecting(true)}
    onExport={ready!.scanProgress ? undefined : () => void perform(downloadExport)}
    onPlace={next => { place.current = next }}
    onRefresh={!state.scan.project.workspaceId && state.scan.project.library ? id => void perform(() => startScan('library/open', { id, refresh: true })) : undefined}
    onRescan={project => setState(previous => previous && { ...previous, scan: { phase: 'ready', project } })} />

  const projectName = state?.scan.phase === 'ready' ? state.scan.project.name : ''
  useEffect(() => { document.title = projectName ? projectName + ' - Pabalu' : 'Pabalu' }, [projectName])

  return <>
    {desktop?.integratedTitleBar && <div className={'window-caption' + (library || workspace ? ' responsive-caption' : '')}><WorkspaceBrand /></div>}
    {!library && !workspace && notices}
    {content}
    {connecting && <ConnectAgent onClose={() => setConnecting(false)} />}
    <Customizer />
  </>
}

createRoot(document.getElementById('root')!).render(bootstrap.mode === 'export'
  ? <AppearanceProvider fixed={bootstrap.appearance ?? defaultAppearance}>
      <Workspace project={bootstrap.project} settings={defaults} saving={false} save={() => {}} />
    </AppearanceProvider>
  : <AppearanceProvider><LocalApp /></AppearanceProvider>)
