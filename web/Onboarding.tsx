import { useEffect, useRef, useState } from 'react'
import { featureName } from '../src/explain/index.js'
import type { LocalState, ProjectView } from '../src/shared/local.js'
import { preset, type Preferences, type PresetName } from '../src/shared/preferences.js'
import { explainTeachingStep, mainSteps, preferredFeature } from '../src/explain/steps.js'
import { GitHubAccess } from './GitHubAccess.js'
import { desktop } from './desktop.js'
import { StepExplanation } from './Reading.js'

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
  return <div className="picker">
    <div className="button-row">
      {desktop ? <button className="primary" disabled={busy} onClick={async () => {
        const chosen = await desktop?.chooseFolder()
        if (chosen) onChoose({ choice: 'path', path: chosen })
      }}>Choose folder…</button>
        : <button className="primary" disabled={busy} onClick={() => onChoose({ choice: 'cwd' })}>Use this folder</button>}
      <button disabled={busy} onClick={() => onChoose({ choice: 'sample' })}>Open the sample app</button>
    </div>
    {!desktop && <p className="muted">Current folder: {folder}</p>}
    <form onSubmit={event => { event.preventDefault(); if (path.trim()) onChoose({ choice: 'path', path }) }}>
      <label htmlFor="project-path">Local folder path</label>
      <div className="input-row"><input id="project-path" value={path} disabled={busy} onChange={event => setPath(event.target.value)} maxLength={4096} required />
      <button disabled={busy}>Open folder</button></div>
    </form>
    <form onSubmit={event => { event.preventDefault(); if (url.trim()) onChoose({ choice: 'github', path: url }) }}>
      <label htmlFor="repository-url">GitHub URL</label>
      <div className="input-row"><input id="repository-url" inputMode="url" maxLength={4096} disabled={busy} value={url} onChange={event => setUrl(event.target.value)} required />
      <button disabled={busy}>Open GitHub URL</button></div>
    </form>
    <GitHubAccess configured={githubConfigured} disabled={busy}
      onRepo={name => onChoose({ choice: 'repository', path: 'github.com/' + name })} />
  </div>
}

export function Onboarding({ state, preview, onFinish, busy }: {
  state: LocalState; preview?: ProjectView; onFinish: (value: Preferences, choice?: ProjectChoice) => void; busy: boolean
}) {
  const [page, setPage] = useState(1)
  const [value, setValue] = useState(() => preset('beginner'))
  const [customize, setCustomize] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [page])
  const choosePreset = (name: PresetName) => { setValue(preset(name)); setCustomize(false) }
  function next(preferences: Preferences) {
    setValue(preferences)
    if (state.hasPath) onFinish(preferences)
    else setPage(3)
  }
  const feature = preview && preferredFeature(preview.facts.features)
  const steps = feature ? mainSteps(feature) : []
  const step = steps.find(step => step.guard) ?? steps.find(step => step.kind === 'write' || step.kind === 'helper') ?? steps[1] ?? steps[0]
  const node = feature?.nodes.find(node => node.id === step?.id)
  const title = page === 1 ? 'Start' : page === 2 ? 'How should it look?' : 'Project'
  return <main className="setup">
    <p className="muted">Pabalu</p>
    <h1 ref={heading} tabIndex={-1}>{title}</h1>
    {state.scan.phase === 'error' && <p className="warning" role="alert">{state.scan.message}</p>}
    {page === 1 && <>
      <p>Explore how a project works, from the pages that start a feature to the tables it changes.</p>
      <div className="button-row">
        <button className="primary" onClick={() => setPage(2)}>Continue as guest</button>
      </div>
      <GitHubAccess configured={state.githubConfigured} onSignedIn={() => setPage(2)} />
    </>}
    {page === 2 && <>
      <div className="button-row" aria-label="View presets">
        <button aria-pressed={!customize && value.preset === 'beginner'} onClick={() => choosePreset('beginner')}>Beginner</button>
        <button aria-pressed={!customize && value.preset === 'senior'} onClick={() => choosePreset('senior')}>Senior</button>
        <button aria-pressed={customize} onClick={() => setCustomize(true)}>Customize</button>
      </div>
      <dl className="preset-descriptions">
        <div><dt>Beginner</dt><dd>Learn mode with main steps, full explanations, and glossary hints.</dd></div>
        <div><dt>Senior</dt><dd>Design mode with every step and short explanations.</dd></div>
        <div><dt>Customize</dt><dd>Choose which details and hints to show.</dd></div>
      </dl>
      {customize && <PreferenceFields value={value} onChange={setValue} />}
      <section className={'preview ' + (value.opensOn === 'design' ? 'dense' : '')} aria-label="Live preview">
        <h2>Live preview</h2>
        <p className="muted">{value.opensOn === 'learn' ? 'Learn' : 'Design'} · {value.detail === 'main' ? 'Main steps' : 'Every step'}</p>
        {feature && step ? <><p>{featureName(feature)}</p><StepExplanation data={explainTeachingStep(feature, step, node)} node={node} preferences={value} /></>
          : <p role="status">{state.previewPending || state.scan.phase === 'scanning' ? 'Loading a real step for the preview…' : 'No preview is available. Continue to open a project.'}</p>}
      </section>
      <div className="button-row">
        <button className="primary" disabled={busy} onClick={() => next(value)}>Continue</button>
        <button disabled={busy} onClick={() => next(preset('beginner'))}>Skip</button>
        <button disabled={busy} onClick={() => setPage(1)}>Back</button>
      </div>
    </>}
    {page === 3 && <>
      <ProjectPicker folder={state.folder} githubConfigured={state.githubConfigured} busy={busy} onChoose={choice => onFinish(value, choice)} />
      <button disabled={busy} onClick={() => setPage(2)}>Back</button>
    </>}
  </main>
}
