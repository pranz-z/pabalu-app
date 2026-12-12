import { groupUnknowns } from '../src/shared/causes.js'
import { countOf, featureName } from '../src/explain/index.js'
import type { Feature, Location, Unknown } from '../src/shared/index.js'
import type { PresetName } from '../src/shared/preferences.js'

/** Unknowns under the blind spot that made them: each cause opens to its places, each place to the features it affects. */
export function UnknownCauses({ features, level, onPlace, onOpen, changes = [] }: {
  /** How each cause changed in the last rescan. */
  changes?: { cause: string; added: number; removed: number }[]
  features: Feature[]; level: PresetName; onPlace: (site: Location) => void; onOpen: (feature: Feature, unknown: Unknown) => void
}) {
  const groups = groupUnknowns(features)
  const byId = new Map(features.map(feature => [feature.id, feature]))
  const changeOf = new Map(changes.map(item => [item.cause, [item.added && '+' + item.added, item.removed && '−' + item.removed].filter(Boolean).join(' ')]))
  const total = groups.reduce((sum, group) => sum + group.unknowns, 0)
  return <>
    <p>{countOf(groups.length, 'cause')} · {countOf(total, 'unknown')}</p>
    {groups.map(group => <details className="cause" key={group.cause}>
      <summary><span className="cause-title">{group.title}</span>{' '}
        {changeOf.get(group.cause) && <span className="change-chip" title="Since the last scan">{changeOf.get(group.cause)}</span>}{' '}
        <span className="muted">{countOf(group.places.length, 'place')}{group.unknowns > group.places.length && ' · ' + countOf(group.unknowns, 'unknown')}</span></summary>
      {group.why && <p>{group.why[level]}</p>}
      <ul className="findings">{[...group.places].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line).map(place => {
        const reasons = [...new Set(place.items.map(item => item.unknown.reason))]
        const fills = [...new Map(place.items.flatMap(item => item.unknown.fill ? [[item.unknown.fill.text, item.unknown.fill] as const] : [])).values()]
        return <li key={place.file + ':' + place.line}>
          <button className="text-button location" onClick={() => onPlace(place)}>{place.file}:{place.line}</button>
          {reasons.map(reason => <p key={reason}>{reason}</p>)}
          {fills.map(fill => <p className="ai-fill" key={fill.text}><span className="ai-chip">AI-read{fill.state === 'outdated' ? ' · outdated' : ''}</span> Your agent says: {fill.text}</p>)}
          {place.items.map((item, index) => {
            const feature = byId.get(item.feature)!
            return <button className="text-button" key={item.feature + index} onClick={() => onOpen(feature, item.unknown)}>Open step in {featureName(feature)}</button>
          })}
        </li>
      })}</ul>
    </details>)}
  </>
}
