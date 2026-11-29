import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { glossary } from '../src/explain/glossary.js'
import { explainStep, featureName, outsideSummary, unknownSummary } from '../src/explain/index.js'
import type { Feature, FlowNode, Location, Model, ProjectFacts } from '../src/shared/index.js'
import type { ProjectView, Snippet } from '../src/shared/local.js'
import type { Preferences } from '../src/shared/preferences.js'
import { api, bootstrap } from './api.js'

type ExplanationProps = { data: ReturnType<typeof explainStep>; node?: FlowNode; preferences: Preferences }

export function StepContext({ data, node, preferences }: ExplanationProps) {
  if (preferences.explanations === 'off' && node?.kind !== 'unknown') return null
  return <details className="step-context"><summary>Step details</summary>
    {data.rules && <p>{data.rules}</p>}
    {preferences.explanations === 'full' && data.why.map((comment, i) => <blockquote key={i}>{comment}</blockquote>)}
    {preferences.glossary && <p><strong>{data.concept}</strong> {glossary[data.concept]}</p>}
    {node && node.kind !== 'entry' && <code>{node.text}</code>}
  </details>
}

export function StepExplanation({ data, node, preferences, focused, title, badge }: ExplanationProps & {
  focused?: boolean; title?: string; badge?: ReactNode
}) {
  if (focused) return <div className="step-explanation">
    <h2>{title ?? data.title}</h2>{badge}
    {(preferences.explanations !== 'off' || node?.kind === 'unknown') && <p>{data.what}</p>}
  </div>
  return <div className="step-explanation">
    <h3>{data.title}</h3>
    {(preferences.explanations !== 'off' || node?.kind === 'unknown') && <dl>
      {preferences.explanations === 'full' && <><dt>What</dt><dd>{data.what}</dd></>}
      {(preferences.explanations === 'short' || node?.kind === 'unknown' && preferences.explanations === 'off') && <><dt>What</dt><dd>{data.what}</dd></>}
      {data.rules && <><dt>Rules</dt><dd>{data.rules}</dd></>}
      {preferences.explanations === 'full' && data.why.length > 0 && <>
        <dt>Why</dt><dd>{data.why.map((comment, i) => <blockquote key={i}>{comment}</blockquote>)}</dd>
      </>}
      {preferences.explanations !== 'off' && <><dt>Concept</dt><dd>{data.concept}{preferences.glossary && <span className="glossary-hint">{glossary[data.concept]}</span>}</dd></>}
    </dl>}
    {node && node.kind !== 'entry' && node.kind !== 'unknown' && <code className="code-detail">{node.text}</code>}
  </div>
}

export function Source({ project, site }: { project: ProjectView; site: Location }) {
  const source = project.sources.find(source => source.file === site.file)
  const id = source?.id
  const key = id ? id + ':' + site.line : ''
  const [result, setResult] = useState<{ key: string; snippet?: Snippet; error?: string }>()
  useEffect(() => {
    if (!id || bootstrap.mode !== 'local') return
    const request = new AbortController()
    void api<Snippet>('source?id=' + encodeURIComponent(id) + '&line=' + site.line, undefined, request.signal)
      .then(snippet => setResult({ key, snippet }), (error: Error) => {
        if (!request.signal.aborted) setResult({ key, error: error.message })
      })
    return () => request.abort()
  }, [id, key, site.line])
  const current = result?.key === key ? result : undefined
  const snippet = bootstrap.mode === 'export' ? project.snippets?.[key] : current?.snippet
  const code = useRef<HTMLPreElement>(null)
  const active = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const panel = code.current, line = active.current
    if (panel && line) panel.scrollTop = Math.max(0, line.offsetTop - panel.clientHeight / 2 + line.offsetHeight / 2)
  }, [snippet, site.line])
  return <section className="source">
    <h3>Source</h3>
    <p className="location path" title={site.file + ':' + site.line}><bdi>{site.file}:{site.line}</bdi></p>
    {snippet ? <pre ref={code} tabIndex={0} aria-label="Source code"><code>{snippet.lines.map((line, i) => {
      const number = snippet.start + i
      return <span key={number} ref={number === site.line ? active : undefined} className={number === site.line ? 'source-active' : ''}><span className="line-number">{number}</span> {line}</span>
    })}</code></pre> :
      <p className="muted" role="status">{current?.error || (!id || bootstrap.mode === 'export' ? 'A source excerpt is unavailable for this location.' : 'Loading source…')}</p>}
  </section>
}

export function ModelDetails({ model, facts, onFeature }: { model: Model; facts: ProjectFacts; onFeature: (id: string) => void }) {
  const uses = facts.features.filter(feature => feature.reads.includes(model.name) || feature.writes.some(write => write.model === model.name))
  const links = facts.possibleRelations.filter(relation => relation.from === model.name || relation.to === model.name)
  const relations = facts.declaredRelations.filter(relation => relation.from === model.name || relation.to === model.name)
  return <>
    <h3>{model.name}</h3>
    <p className="muted">{model.kind === 'model' ? 'Model' : model.kind === 'view' ? 'Database view' : 'Composite type'}{model.mappedName && ' · Stored as ' + model.mappedName}</p>
    <dl className="field-list">{model.fields.map(field => <div key={field.name}>
      <dt>{field.name}{field.ai && <> <span className="ai-chip">AI-read</span></>}</dt><dd>{field.type}{field.list ? '[]' : ''}{field.optional ? ' · Optional' : ''}{field.default && ' · Default: ' + field.default}</dd>
    </div>)}</dl>
    {relations.length > 0 && <><h4>Declared relations</h4><ul>{relations.map((link, index) => <li key={index}>{link.from}.{link.field} → {link.to}</li>)}</ul></>}
    {links.length > 0 && <><h4>Possible links</h4><ul>{links.map((link, index) => <li key={index}>{link.ai && <><span className="ai-chip">AI-read</span> </>}{link.from}.{link.field} → {link.to}. {link.ai ? 'Your agent says these are linked. Pabalu checked only the cited code.' : 'Possible link, not enforced by the database.'}</li>)}</ul></>}
    {uses.length > 0 && <><h4>Features using this model</h4><ul className="link-list">{uses.map(feature => <li key={feature.id}>
      <button className="text-button" onClick={() => onFeature(feature.id)}>{featureName(feature)}</button>
    </li>)}</ul></>}
  </>
}

export function Guess({ feature, models, answer, onAnswer }: {
  feature: Feature; models: Model[]; answer?: string[]; onAnswer: (answer: string[]) => void
}) {
  const choices = [...new Set([...models.filter(model => model.kind === 'model').map(model => model.name), ...feature.writes.map(write => write.model)])].sort()
  const [selected, setSelected] = useState<string[]>([])
  const writes = [...new Set(feature.writes.filter(write => !write.via).map(write => write.model))]
  const possible = [...new Set(feature.writes.filter(write => write.via).map(write => write.model))].filter(model => !writes.includes(model))
  if (answer) {
    const matched = writes.filter(model => answer.includes(model)), missed = writes.filter(model => !answer.includes(model))
    const extra = answer.filter(model => !writes.includes(model) && !possible.includes(model))
    return <section className="reading-block" aria-label="Guess results">
      <h3>Guess results</h3>
      <p>Correct: {matched.join(', ') || 'None'}. Missed: {missed.join(', ') || 'None'}.</p>
      {possible.length > 0 && <p>The database may also change: {possible.join(', ')}.</p>}
      {extra.length > 0 && <p>No write found for: {extra.join(', ')}.</p>}
      {!writes.length && !possible.length && !answer.length && <p>No writes were found for this feature.</p>}
      {feature.unknowns.length > 0 && <p className="warning">The answer may be incomplete. {unknownSummary(feature.unknowns.length)}</p>}
      {!!feature.outside?.length && <p className="warning">{outsideSummary(feature)}</p>}
    </section>
  }
  return <form className="guess" onSubmit={event => { event.preventDefault(); onAnswer(selected) }}>
    <fieldset><legend>Which tables will this feature write to?</legend>
    <p>Pick every table you think changes, or leave all boxes empty.</p>
    {choices.map(name => <label className="choice" key={name}><input type="checkbox" checked={selected.includes(name)}
      onChange={event => setSelected(event.target.checked ? [...selected, name] : selected.filter(item => item !== name))} /> {name}</label>)}
    </fieldset>
    {feature.unknowns.length > 0 && <p className="warning">There are unknown effects. The answer may be incomplete.</p>}
    {!!feature.outside?.length && <p className="warning">{outsideSummary(feature)}</p>}
    <button className="primary">Check answer</button>
  </form>
}
