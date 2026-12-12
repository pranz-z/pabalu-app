import { useState } from 'react'
import { X } from 'lucide-react'
import { causeTitle } from '../src/shared/causes.js'
import { changeLines, headline, type ScanChanges as Changes, type ScanDiff } from '../src/shared/scan-diff.js'
import type { PresetName } from '../src/shared/preferences.js'

const statusLabel = { new: 'New', removed: 'Removed', changed: 'Changed', edited: 'Edited' } as const

/** The change chips shown beside features and cause groups. */
export function changeMarks(changes: Changes | undefined) {
  const marks = new Map<string, 'new' | 'changed'>()
  if (changes && 'diff' in changes) for (const item of changes.diff.features) {
    if (item.status === 'new') marks.set(item.id, 'new')
    else if (item.status === 'changed') marks.set(item.id, 'changed')
  }
  return marks
}

function Details({ diff, level, onOpen }: { diff: ScanDiff; level: PresetName; onOpen?: (id: string) => void }) {
  const senior = level === 'senior'
  return <div className="changes-details">
    {diff.pages.added.length > 0 && <p><strong>{senior ? '+pages' : 'New pages'}:</strong> {diff.pages.added.join(', ')}</p>}
    {diff.pages.removed.length > 0 && <p><strong>{senior ? '-pages' : 'Pages removed'}:</strong> {diff.pages.removed.join(', ')}</p>}
    {diff.features.length > 0 && <ul className="findings" aria-label="Features that changed">{diff.features.map(item => <li key={item.id}>
      <span className={'change-chip change-' + item.status}>{statusLabel[item.status]}</span>{' '}
      {item.status === 'removed' ? <strong>{item.name}</strong> : <button className="text-button" onClick={() => onOpen?.(item.id)}>{item.name}</button>}
      <small className="muted"> {item.id.split('#')[0]}</small>
      {changeLines(item, level).map(line => <p key={line}>{line}</p>)}
    </li>)}</ul>}
    {diff.unknowns.length > 0 && <><h3>{senior ? 'Unknowns by cause' : 'Unknowns, by what stopped Pabalu'}</h3>
      <ul className="findings" aria-label="Unknowns that changed">{diff.unknowns.map(item => <li key={item.cause}>
        {causeTitle(item.cause)}{' '}<span className="muted">{item.added > 0 && '+' + item.added}{item.removed > 0 && '−' + item.removed}</span>
      </li>)}</ul></>}
  </div>
}

/** Shown when a project opens after a rescan: one line, a way to see the rest, and a way to put it away. */
export function ScanChangesBanner({ changes, level, onOpen, onDismiss }: { changes: Changes; level: PresetName; onOpen?: (id: string) => void; onDismiss: () => void }) {
  const [open, setOpen] = useState(false)
  if ('none' in changes) return <section className="banner scan-changes" aria-label="What changed since the last scan">
    <p role="status">{changes.none === 'first'
      ? level === 'senior' ? 'First scan. Nothing to compare.' : 'This is the first scan of this project, so there is nothing to compare yet. Rescan after your next change.'
      : level === 'senior' ? 'Scan format changed. Comparing from the next scan.' : 'Pabalu was updated since your last scan, so it cannot compare with it. It will from the next scan on.'}
      {' '}<button className="text-button" aria-label="Dismiss" onClick={onDismiss}><X aria-hidden /></button></p>
  </section>
  const { diff } = changes
  return <section className="banner scan-changes" aria-label="What changed since the last scan">
    <p role="status"><strong>{level === 'senior' ? 'Since last scan' : 'Since your last scan'}:</strong> {headline(diff, level)}{' '}
      {!diff.empty && <button className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>}{' '}
      <button className="text-button" aria-label="Dismiss" onClick={onDismiss}><X aria-hidden /></button></p>
    {open && <Details diff={diff} level={level} onOpen={onOpen} />}
  </section>
}
