import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Ellipsis, Folder, FolderOpen, Globe, Layers, Save, Search } from 'lucide-react'
import type { SavedProject } from '../src/shared/local.js'
import type { Preferences } from '../src/shared/preferences.js'
import { GitHubAccess } from './GitHubAccess.js'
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
  const [showGitHub, setShowGitHub] = useState(false)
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
      }} aria-label="Open a folder"><FolderOpen aria-hidden /> Open folder</button>
      <button aria-label="Open a GitHub repository" disabled={busy} aria-expanded={showGitHub} onClick={() => setShowGitHub(!showGitHub)}><Globe aria-hidden /> Open GitHub repository</button>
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
    {showGitHub && <div className="repository-picker">
      <form onSubmit={event => { event.preventDefault(); if (url.trim()) onChoose({ choice: 'github', path: url }) }}>
        <label htmlFor="repository-url">GitHub URL</label>
        <div className="input-row"><input id="repository-url" inputMode="url" maxLength={4096} disabled={busy} value={url} onChange={event => setUrl(event.target.value)} required />
          <button disabled={busy}>Open GitHub URL</button></div>
      </form>
      <GitHubAccess configured={githubConfigured} disabled={busy}
        onRepo={name => onChoose({ choice: 'repository', path: 'github.com/' + name })} />
    </div>}
  </div>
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
  const [remove, setRemove] = useState('')
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const shown = projects.filter(project => (project.name + ' ' + projectLocation(project)).toLowerCase().includes(needle))
  const views = { feature: 'Feature', map: 'System', structure: 'Structure', infrastructure: 'Infrastructure', pipeline: 'Pipeline', review: 'Review', database: 'Database', unknowns: 'Unknowns' }
  return <section className="projects-library" aria-labelledby="saved-projects">
    <div className="projects-library-heading"><h2 id="saved-projects">Saved projects</h2>
      <label className="search-field"><Search aria-hidden /><input type="search" aria-label="Find a project" placeholder="Find a project" value={query} onChange={event => setQuery(event.currentTarget.value)} /></label>
    </div>
    {!shown.length && <p className="library-empty">{projects.length ? 'No matching projects.' : 'Your saved projects will appear here after the first scan.'}</p>}
    {!!shown.length && <table className="library-table"><thead><tr><th>Project</th><th>Last view</th><th>Scan</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
      {shown.map(project => {
        const Icon = project.source.kind === 'sample' ? Layers : project.source.kind === 'github' ? Globe : Folder
        const lastView = project.resume?.title || (project.resume ? views[project.resume.view] : '—')
        const scan = project.hasSavedScan ? 'Saved scan' : 'Scan needed'
        const open = () => onOpen(project.id, !project.hasSavedScan)
        return <tr key={project.id} aria-current={project.id === active ? 'true' : undefined}
          data-recent={!active && projects[0]?.id === project.id || undefined} onClick={event => {
          if (!busy && remove !== project.id && !(event.target as HTMLElement).closest('button')) open()
        }}>
          <td><button type="button" className="project-record-open" disabled={busy} onClick={open}
            aria-label={project.name + ' · ' + (project.resume ? views[project.resume.view] + ' · ' : '') + lastView + ' · ' + scan}>
            <Icon aria-hidden /><span><strong>{project.name}</strong><small title={projectLocation(project)}>{project.source.kind === 'folder' ? 'Local folder'
              : project.source.kind === 'github' ? 'GitHub repository · Read-only' : 'Bundled sample'}</small></span>
          </button></td>
          <td>{lastView}</td><td>{project.hasSavedScan ? <><span className="scan-state"><Save aria-hidden />Saved scan</span>
            {project.scannedAt && <time dateTime={project.scannedAt}>{new Date(project.scannedAt).toLocaleString()}</time>}</>
            : <span title="This project has no saved scan available.">Scan needed</span>}</td>
          <td><div className="library-actions"><button disabled={busy} onClick={open} aria-label={project.hasSavedScan ? 'Reopen project' : 'Scan project'}>
            {project.hasSavedScan ? <ArrowRight aria-hidden /> : 'Scan project'}</button>
            <button disabled={busy} aria-label={'Remove ' + project.name + ' from library'} title="Remove from library" onClick={() => setRemove(project.id)}><Ellipsis aria-hidden /></button></div>
      {remove === project.id && <div className="project-remove">
        <p>Remove {project.name} from this list? Its files and design changes stay in place.</p>
        <div className="button-row">
          <button type="button" disabled={busy} onClick={() => void onRemove(project.id).then(() => setRemove(''))}>Remove from library</button>
          <button type="button" disabled={busy} onClick={() => setRemove('')}>Cancel</button>
        </div>
      </div>}</td></tr>})}</tbody></table>}
  </section>
}
