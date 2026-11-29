import { aiReadNotice } from '../src/explain/index.js'
import type { AiFactView, AiMark } from '../src/shared/ai.js'
import type { Location } from '../src/shared/index.js'

const stateText = { checked: 'Cited code unchanged', outdated: 'Code changed since your agent read it', broken: 'Cited code is gone', retired: 'The parser now reads this code' }

/** Where an AI-read fact came from. All of it is plain text: nothing the agent wrote is rendered as markup or a link. */
export function AiFactDetails({ views, mark, onSource, onNote }: {
  views: AiFactView[]; mark: AiMark | undefined; onSource?: (site: Location) => void; onNote?: (factId: string) => void
}) {
  const view = mark && views.find(item => item.fact.id === mark.factId)
  if (!view) return null
  const { fact } = view
  // Every citation of the fact: its own, its steps' and its fields'.
  const citations = [...('citations' in fact ? fact.citations : []), ...('nodes' in fact ? fact.nodes ?? [] : []).flatMap(node => node.citations),
    ...(fact.kind === 'model' ? fact.fields.flatMap(field => field.citations) : [])]
  return <section className="reading-block ai-details" aria-label="AI-read">
    <h3><span className="ai-chip">AI-read</span></h3>
    <p>{aiReadNotice}</p>
    <p className="muted">{stateText[view.state]}{view.reason && view.state !== 'outdated' ? ': ' + view.reason : ''}. Written by {fact.client} on {fact.createdAt.slice(0, 10)}.</p>
    {fact.note && <><h4>What your agent is unsure about</h4><p>{fact.note}</p></>}
    <h4>Cited code</h4>
    <ul className="ai-citations">{citations.map((citation, index) => <li key={index}>
      {onSource ? <button className="location" onClick={() => onSource({ file: citation.file, line: citation.line })}>{citation.file}:{citation.line}</button>
        : <span className="location">{citation.file}:{citation.line}</span>}
      <code>{citation.quote}</code>
    </li>)}</ul>
    {onNote && <button onClick={() => onNote(fact.id)}>Add a note</button>}
  </section>
}
