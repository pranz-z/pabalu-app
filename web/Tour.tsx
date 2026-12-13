import { useEffect, useRef, type ReactNode } from 'react'
import type { TourContent, TourPick } from '../src/explain/tour.js'

export const tourSteps = ['One feature from your app', 'Where it starts', 'What happens, in order', 'What it reads, changes and calls', "What Pabalu couldn't see", 'Explore the rest'] as const

/** The guide panel. The diagram beside it is the real one; the workspace moves it to match the step. */
export function Tour({ step, content, because, note, playing, onStep, onPlay, onClose, onView }: {
  step: number; content?: TourContent; because?: TourPick['because']; note?: string; playing: boolean
  onStep: (step: number) => void; onPlay: () => void; onClose: (finished: boolean) => void
  onView: (view: 'database' | 'map' | 'unknowns') => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [step])
  if (!content) return <section className="reading-block tour" aria-label="Walk me through">
    <h2 ref={heading} tabIndex={-1}>Pabalu didn't find a feature it can walk you through.</h2>
    {note && <p className="muted">{note}</p>}
    <div className="button-row">
      <button onClick={() => onView('database')}>Database</button>
      <button onClick={() => onView('map')}>Map</button>
      <button onClick={() => onView('unknowns')}>Unknowns</button>
      <button className="text-button" onClick={() => onClose(false)}>Close</button>
    </div>
  </section>
  const lines = (label: string, items: string[]) => <><h3>{label}</h3><ul>{items.map(item => <li key={item}>{item}</li>)}</ul></>
  const body: ReactNode[] = [
    <>
      <p>This is <strong>{content.name}</strong>. {content.does}</p>
      <p>Pabalu picked it because {because}. It read your code. It never ran your app.</p>
    </>,
    <p>{content.start}</p>,
    <>
      <p>Each box is one step, from top to bottom. Press Play the path to watch them.</p>
      <button className="explain" onClick={onPlay}>{playing ? 'Pause' : 'Play the path'}</button>
    </>,
    <>
      {lines('Reads', [content.reads])}
      {lines('Changes', content.changes)}
      {lines('Calls', content.calls)}
    </>,
    <>
      <p>{content.gapIntro}</p>
      {content.gaps.map(group => <div className="tour-gap" key={group.cause}>
        <h3>{group.title}</h3>
        {group.why ? <p>{group.why.beginner}</p> : null}
        <ul>{group.places.map(place => <li className="location" key={place.file + ':' + place.line}>{place.file}:{place.line}</li>)}</ul>
      </div>)}
    </>,
    <>
      <p>Your app has {content.featureCount} {content.featureCount === 1 ? 'feature' : 'features'}. Pick any one on the left.</p>
      <p>Unknowns shows everything Pabalu couldn't see. Database shows your tables. Design lets you sketch changes. None of this edits your code.</p>
      <p>Replay this any time with <strong>Walk me through</strong>.</p>
    </>,
  ]
  const last = step === tourSteps.length - 1
  return <section className="reading-block tour" aria-label="Walk me through">
    <p className="muted tour-count" role="status">Walk me through · Step {step + 1} of {tourSteps.length}</p>
    <h2 ref={heading} tabIndex={-1}>{tourSteps[step]}</h2>
    {note && <p className="warning">{note}</p>}
    {body[step]}
    <div className="button-row tour-buttons">
      <button disabled={!step} onClick={() => onStep(step - 1)}>Back</button>
      {last ? <button className="primary" onClick={() => onClose(true)}>Start exploring</button>
        : <><button className="primary" onClick={() => onStep(step + 1)}>Next</button>
          <button className="text-button" onClick={() => onClose(false)}>Skip</button></>}
    </div>
  </section>
}
