import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Ellipsis, Search, Trash2 } from 'lucide-react'
import type { SavedProject } from '../src/shared/local.js'
import type { PresetName, Preferences } from '../src/shared/preferences.js'
import { GitHubAccess } from './GitHubAccess.js'
import { MiniSky } from './MiniSky.js'
import { desktop } from './desktop.js'

export type ProjectChoice = { choice: 'cwd' | 'sample' } | { choice: 'path' | 'github' | 'repository' | 'nested'; path: string }

export function PreferenceFields({ value, onChange }: { value: Preferences; onChange: (value: Preferences) => void }) {
  return <div className="preference-fields">
    <label>Opens on<select value={value.opensOn} onChange={event => onChange({ ...value, opensOn: event.target.value as Preferences['opensOn'] })}>
      <option value="learn">Learn</option><option value="design">Design</option>
    </select></label>
    <label>Explanations<select value={value.explanations} onChange={event => onChange({ ...value, explanations: event.target.value as Preferences['explanations'] })}>
      <option value="full">Full</option><option value="short">Short</option><option value="off">Off</option>
    </select></label>
    <label>Diagram detail<select value={value.detail} onChange={event => onChange({ ...value, detail: event.target.value as Preferences['detail'] })}>
      <option value="main">Main steps</option><option value="every">Every step</option>
    </select></label>
    <label className="choice"><input type="checkbox" checked={value.glossary} onChange={event => onChange({ ...value, glossary: event.target.checked })} /> Glossary hints</label>
    <label className="choice"><input type="checkbox" checked={value.guessFirst} onChange={event => onChange({ ...value, guessFirst: event.target.checked })} /> Guess first</label>
  </div>
}

export function ProjectPicker({ folder, onChoose, busy, githubConfigured }: { folder: string; onChoose: (choice: ProjectChoice) => void; busy: boolean; githubConfigured: boolean }) {
  const [path, setPath] = useState('')
  const [url, setUrl] = useState('')
  const [showFolder, setShowFolder] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const folderInput = useRef<HTMLInputElement>(null)
  useEffect(() => { if (showFolder) folderInput.current?.focus() }, [showFolder])
  return <div className="picker project-picker">
    <div className="button-row">
      <button className="primary" aria-expanded={desktop ? undefined : showFolder} disabled={busy} onClick={async () => {
        if (!desktop) { setShowFolder(!showFolder); return }
        try {
          setDialogError('')
          const chosen = await desktop.chooseFolder()
          if (chosen) onChoose({ choice: 'path', path: chosen })
        } catch { setDialogError('The folder picker could not open. Enter a folder path below.'); setShowFolder(true) }
      }} aria-label="Open a folder">Open a folder</button>
    </div>
    {dialogError && <p className="warning" role="alert">{dialogError}</p>}
    {showFolder && <div>
      <form onSubmit={event => { event.preventDefault(); if (path.trim()) onChoose({ choice: 'path', path }) }}>
        <label htmlFor="project-path">Local folder path</label>
        <div className="input-row"><input id="project-path" ref={folderInput} value={path} disabled={busy} onChange={event => setPath(event.target.value)} maxLength={4096} required />
          <button disabled={busy}>Open folder</button></div>
      </form>
      <button className="text-button" disabled={busy} onClick={() => onChoose({ choice: 'cwd' })}>Use current folder ({folder})</button>
    </div>}
    <form className="repository-picker" onSubmit={event => { event.preventDefault(); if (url.trim()) onChoose({ choice: 'github', path: url }) }}>
      <label htmlFor="repository-url">Or scan a public GitHub repository</label>
      <div className="input-row"><input id="repository-url" inputMode="url" maxLength={4096} disabled={busy} value={url} placeholder="https://github.com/owner/repo"
        onChange={event => setUrl(event.target.value)} required />
        <button className="explain" disabled={busy}>Scan</button></div>
    </form>
    <details className="github-account"><summary>Use your GitHub account</summary>
      <GitHubAccess configured={githubConfigured} disabled={busy} onRepo={name => onChoose({ choice: 'repository', path: 'github.com/' + name })} />
    </details>
  </div>
}

/** Beginner or Senior: the same preset the workbench settings offer, so it changes how Pabalu opens and explains projects. */
export function LevelChoice({ value, disabled, onChange }: { value: PresetName; disabled: boolean; onChange: (value: PresetName) => void }) {
  return <fieldset className="level-choice"><legend>Explain things for</legend>
    <div>{(['beginner', 'senior'] as const).map(level => <button key={level} type="button" aria-pressed={value === level} disabled={disabled} onClick={() => onChange(level)}>
      {level === 'beginner' ? 'Beginner' : 'Senior'}</button>)}</div>
  </fieldset>
}

function projectLocation(project: SavedProject) {
  const { source } = project
  if (source.kind === 'folder') return source.path
  if (source.kind === 'sample') return 'Bundled sample'
  return 'github.com/' + source.owner + '/' + source.repo + (source.ref ? ' · ' + source.ref : '')
}

export function ProjectLibrary({ projects, active, busy, onOpen, onRemove }: {
  projects: SavedProject[]; active?: string; busy: boolean; onOpen: (id: string, refresh?: boolean) => void; onRemove: (id: string) => Promise<void>
}) {
  const [remove, setRemove] = useState<SavedProject>()
  const confirmation = useRef<HTMLDialogElement>(null)
  const invoker = useRef<HTMLButtonElement | null>(null)
  useEffect(() => { if (remove) confirmation.current?.showModal() }, [remove])
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const shown = projects.filter(project => (project.name + ' ' + projectLocation(project)).toLowerCase().includes(needle))
  return <section className="projects-library" aria-labelledby="saved-projects">
    <div className="projects-library-heading"><h2 id="saved-projects">Recent projects</h2>
      <label className="search-field"><Search aria-hidden /><input type="search" aria-label="Find a project" placeholder="Find a project" value={query} onChange={event => setQuery(event.currentTarget.value)} /></label>
    </div>
    {!shown.length && projects.length > 0 && <p className="library-empty">No matching projects.</p>}
    <ul className="project-cards">
      {shown.map(project => {
        const meta = project.source.kind === 'folder' ? 'Local folder' : project.source.kind === 'github' ? 'GitHub · Read-only' : 'Bundled sample'
        const scan = project.hasSavedScan ? 'Saved scan' : 'Scan needed'
        const stamp = project.hasSavedScan && project.scannedAt ? project.scannedAt : project.openedAt
        const open = () => onOpen(project.id, !project.hasSavedScan)
        return <li key={project.id} aria-current={project.id === active ? 'true' : undefined} data-recent={!active && projects[0]?.id === project.id || undefined}>
          <button type="button" className="project-record-open" disabled={busy} onClick={open} aria-label={project.name + ' · ' + meta + ' · ' + scan}>
            <MiniSky name={project.name} /><span><strong>{project.name}</strong>
              <small title={projectLocation(project)}>{meta} · {scan}</small>
              {stamp && <time dateTime={stamp}>{(project.hasSavedScan ? '' : 'Opened ') + new Date(stamp).toLocaleString()}</time>}</span>
          </button>
          <div className="library-actions"><button disabled={busy} onClick={open} aria-label={project.hasSavedScan ? 'Reopen project' : 'Scan project'}>
            {project.hasSavedScan ? <ArrowRight aria-hidden /> : 'Scan project'}</button>
            <button disabled={busy} aria-label={'Actions for ' + project.name} title="Project actions" popoverTarget={'actions-' + project.id}
              onClick={event => {
                invoker.current = event.currentTarget
                const rect = event.currentTarget.getBoundingClientRect()
                const panel = document.getElementById('actions-' + project.id)!
                panel.style.right = Math.max(8, window.innerWidth - rect.right) + 'px'
                panel.style.top = Math.min(rect.bottom + 5, Math.max(8, window.innerHeight - 101)) + 'px'
              }}><Ellipsis aria-hidden /></button></div>
          <div popover="auto" id={'actions-' + project.id} className="project-action-popover" aria-label="Project actions">
            <button onClick={() => { document.getElementById('actions-' + project.id)?.hidePopover(); open() }}><ArrowRight aria-hidden />Open project</button>
            <button onClick={() => { document.getElementById('actions-' + project.id)?.hidePopover(); setRemove(project) }}><Trash2 aria-hidden />Remove from library</button>
          </div></li>})}
      {!needle && <li className="next-project"><span aria-hidden="true"><i /><i /><i /></span>Your next project will appear here as its own constellation.</li>}
    </ul>
    <dialog ref={confirmation} className="project-remove-dialog" aria-labelledby="remove-title"
      onClose={() => { setRemove(undefined); invoker.current?.focus() }}>
      {remove && <><h2 id="remove-title">Remove {remove.name}?</h2>
        <p>This removes the saved scan from your library. Your project files and design changes stay in place.</p>
        <div className="button-row"><button autoFocus disabled={busy} onClick={() => confirmation.current?.close()}>Cancel</button>
          <button className="primary" disabled={busy} onClick={() => void onRemove(remove.id).then(() => confirmation.current?.close())}>Remove from library</button></div></>}
    </dialog>
  </section>
}
