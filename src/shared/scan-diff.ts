// What changed between two scans of one project. Only what Pabalu read is compared, never line numbers:
// a feature is its id, a read is its table, a write is table + operation, an unknown is its cause and file.
import type { Feature, ProjectFacts } from './index.js'
import type { PresetName } from './preferences.js'

export const digestVersion = 1

export interface FeatureDigest {
  /** The feature's id in that scan, which the app opens it by. The digest is keyed by a steadier form of it. */
  id: string
  name: string
  route?: string
  /** Hash of the entry's own code. It only tells "edited" apart from "unchanged". */
  hash?: string
  reads: string[]
  writes: string[]
  calls: string[]
  /** `cause|file` -> how many. A line that moved is the same unknown. */
  unknowns: Record<string, number>
}

/** The small, format-independent record kept for the next scan to compare with. */
export interface ScanDigest {
  version: typeof digestVersion
  features: Record<string, FeatureDigest>
  pages: string[]
}

export interface ListChange { added: string[]; removed: string[] }
export interface FeatureChange {
  id: string
  name: string
  status: 'new' | 'removed' | 'changed' | 'edited'
  reads: ListChange
  writes: ListChange
  calls: ListChange
  unknowns: { added: number; removed: number }
  routeBefore?: string
  routeAfter?: string
}
export interface CauseChange { cause: string; added: number; removed: number }
export interface DiffCounts {
  featuresNew: number; featuresRemoved: number; changed: number; edited: number
  writesAdded: number; writesRemoved: number; readsAdded: number; readsRemoved: number; callsAdded: number; callsRemoved: number
  unknownsAdded: number; unknownsRemoved: number; pagesAdded: number; pagesRemoved: number
}

/** What a project shows about change. `none` says why there is nothing to compare, so a missing diff is never read as "no changes". */
export type ScanChanges = { diff: ScanDiff } | { none: 'first' | 'updated' }

export interface ScanDiff {
  from: string
  to: string
  empty: boolean
  counts: DiffCounts
  features: FeatureChange[]
  pages: ListChange
  unknowns: CauseChange[]
}

// Building the reply is not a call the app makes.
const reply = new Set(['Response', 'NextResponse'])
const callKey = (node: Feature['nodes'][number]) =>
  node.kind === 'external' && node.call && !node.call.plumbing && !reply.has(node.call.module ?? '')
    ? (node.call.module ? node.call.module + ': ' : '') + node.call.name + (node.call.literal ? ' ' + node.call.literal : '') : undefined
const unique = (items: string[]) => [...new Set(items)].sort()

function featureDigest(feature: Feature, hash: string | undefined): FeatureDigest {
  const unknowns: Record<string, number> = Object.create(null)
  for (const item of feature.unknowns) {
    const key = (item.cause ?? 'reason:' + item.reason) + '|' + item.file
    unknowns[key] = (unknowns[key] ?? 0) + 1
  }
  return {
    id: feature.id, name: feature.name, ...(feature.route && { route: feature.route }), ...(hash && { hash }),
    reads: unique(feature.reads), writes: unique(feature.writes.map(write => write.model + '.' + write.op)),
    calls: unique(feature.nodes.flatMap(node => callKey(node) ?? [])), unknowns,
  }
}

export function digestOf(facts: ProjectFacts): ScanDigest {
  const features: Record<string, FeatureDigest> = Object.create(null)
  const seen = new Map<string, number>()
  for (const feature of facts.features) {
    // A handler registered by a call (`file#name@registerTool:6568`) carries its character offset, which moves when code above it changes.
    const steady = feature.id.replace(/(@[A-Za-z]+):\d+$/, '$1')
    const nth = seen.get(steady) ?? 0
    seen.set(steady, nth + 1)
    features[nth ? steady + '~' + (nth + 1) : steady] = featureDigest(feature, facts.symbolHashes[feature.id])
  }
  return { version: digestVersion, features, pages: unique(facts.pages.map(page => page.route)) }
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')

/** Reads a stored digest. Anything from another version or shape is refused rather than guessed at. */
export function parseDigest(value: unknown): ScanDigest | undefined {
  if (!value || typeof value !== 'object') return
  const { version, features, pages } = value as Partial<ScanDigest>
  if (version !== digestVersion || !features || typeof features !== 'object' || Array.isArray(features) || !strings(pages)) return
  const clean: Record<string, FeatureDigest> = Object.create(null)
  for (const [id, item] of Object.entries(features)) {
    if (!item || typeof item !== 'object') return
    const { id: realId, name, route, hash, reads, writes, calls, unknowns } = item as FeatureDigest
    if (typeof realId !== 'string' || typeof name !== 'string' || !strings(reads) || !strings(writes) || !strings(calls) || !unknowns || typeof unknowns !== 'object') return
    if (route !== undefined && typeof route !== 'string') return
    if (hash !== undefined && typeof hash !== 'string') return
    const counts: Record<string, number> = Object.create(null)
    for (const [key, count] of Object.entries(unknowns)) {
      if (!Number.isSafeInteger(count) || count < 1) return
      counts[key] = count
    }
    clean[id] = { id: realId, name, ...(route !== undefined && { route }), ...(hash !== undefined && { hash }), reads, writes, calls, unknowns: counts }
  }
  return { version, features: clean, pages }
}

function listChange(before: string[], after: string[]): ListChange {
  const had = new Set(before), has = new Set(after)
  return { added: after.filter(item => !had.has(item)), removed: before.filter(item => !has.has(item)) }
}

const empty = (): ListChange => ({ added: [], removed: [] })
const causeOf = (key: string) => key.slice(0, key.lastIndexOf('|'))

function unknownDelta(before: Record<string, number>, after: Record<string, number>) {
  let added = 0, removed = 0
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const change = (after[key] ?? 0) - (before[key] ?? 0)
    if (change > 0) added += change
    else removed -= change
  }
  return { added, removed }
}

function causeTotals(features: Record<string, FeatureDigest>) {
  const totals: Record<string, number> = Object.create(null)
  for (const item of Object.values(features)) for (const [key, count] of Object.entries(item.unknowns)) totals[causeOf(key)] = (totals[causeOf(key)] ?? 0) + count
  return totals
}

export function diffDigests(before: ScanDigest, after: ScanDigest, from: string, to: string): ScanDiff {
  const features: FeatureChange[] = []
  const counts: DiffCounts = {
    featuresNew: 0, featuresRemoved: 0, changed: 0, edited: 0, writesAdded: 0, writesRemoved: 0, readsAdded: 0, readsRemoved: 0,
    callsAdded: 0, callsRemoved: 0, unknownsAdded: 0, unknownsRemoved: 0, pagesAdded: 0, pagesRemoved: 0,
  }
  const total = (item: FeatureDigest) => Object.values(item.unknowns).reduce((sum, count) => sum + count, 0)
  for (const id of new Set([...Object.keys(before.features), ...Object.keys(after.features)]).values()) {
    const prior = before.features[id], next = after.features[id]
    if (!prior || !next) {
      const only = (prior ?? next)!
      const gone = !next
      features.push({ id: only.id, name: only.name, status: gone ? 'removed' : 'new',
        reads: gone ? { added: [], removed: only.reads } : { added: only.reads, removed: [] },
        writes: gone ? { added: [], removed: only.writes } : { added: only.writes, removed: [] },
        calls: gone ? { added: [], removed: only.calls } : { added: only.calls, removed: [] },
        unknowns: gone ? { added: 0, removed: total(only) } : { added: total(only), removed: 0 } })
      continue
    }
    const reads = listChange(prior.reads, next.reads), writes = listChange(prior.writes, next.writes), calls = listChange(prior.calls, next.calls)
    const unknowns = unknownDelta(prior.unknowns, next.unknowns)
    const routeMoved = prior.route !== next.route
    const effects = [reads, writes, calls].some(list => list.added.length || list.removed.length) || unknowns.added || unknowns.removed || routeMoved
    const edited = !effects && !!prior.hash && !!next.hash && prior.hash !== next.hash
    if (!effects && !edited) continue
    features.push({ id: next.id, name: next.name, status: effects ? 'changed' : 'edited', reads, writes, calls, unknowns,
      ...(routeMoved && { routeBefore: prior.route, routeAfter: next.route }) })
  }
  const order = { removed: 0, new: 1, changed: 2, edited: 3 }
  features.sort((a, b) => order[a.status] - order[b.status] || a.id.localeCompare(b.id))
  for (const item of features) {
    if (item.status === 'new') counts.featuresNew++
    else if (item.status === 'removed') counts.featuresRemoved++
    else if (item.status === 'changed') counts.changed++
    else counts.edited++
    counts.readsAdded += item.reads.added.length; counts.readsRemoved += item.reads.removed.length
    counts.writesAdded += item.writes.added.length; counts.writesRemoved += item.writes.removed.length
    counts.callsAdded += item.calls.added.length; counts.callsRemoved += item.calls.removed.length
    counts.unknownsAdded += item.unknowns.added; counts.unknownsRemoved += item.unknowns.removed
  }
  const pages = listChange(before.pages, after.pages)
  counts.pagesAdded = pages.added.length; counts.pagesRemoved = pages.removed.length
  const priorCauses = causeTotals(before.features), nextCauses = causeTotals(after.features)
  const unknowns = [...new Set([...Object.keys(priorCauses), ...Object.keys(nextCauses)])].sort().flatMap(cause => {
    const change = (nextCauses[cause] ?? 0) - (priorCauses[cause] ?? 0)
    return change ? [{ cause, added: Math.max(change, 0), removed: Math.max(-change, 0) }] : []
  })
  return { from, to, empty: !features.length && !pages.added.length && !pages.removed.length && !unknowns.length, counts, features, pages, unknowns }
}

const plural = (count: number, one: string, many = one + 's') => count + ' ' + (count === 1 ? one : many)

/** One line a person reads when a project opens. */
export function headline(diff: Pick<ScanDiff, 'counts' | 'empty'>, level: PresetName) {
  const { counts: c } = diff
  if (diff.empty) return level === 'senior' ? 'No changes.' : 'Nothing Pabalu can read has changed since the last scan.'
  if (level === 'senior') return [
    c.changed && '~' + plural(c.changed, 'feature'), c.featuresNew && '+' + plural(c.featuresNew, 'feature'), c.featuresRemoved && '-' + plural(c.featuresRemoved, 'feature'),
    c.pagesAdded && '+' + plural(c.pagesAdded, 'page'), c.pagesRemoved && '-' + plural(c.pagesRemoved, 'page'),
    c.writesAdded && '+' + plural(c.writesAdded, 'write'), c.writesRemoved && '-' + plural(c.writesRemoved, 'write'),
    c.readsAdded && '+' + plural(c.readsAdded, 'read'), c.readsRemoved && '-' + plural(c.readsRemoved, 'read'),
    c.callsAdded && '+' + plural(c.callsAdded, 'call'), c.callsRemoved && '-' + plural(c.callsRemoved, 'call'),
    c.unknownsAdded && '+' + plural(c.unknownsAdded, 'unknown'), c.unknownsRemoved && '-' + plural(c.unknownsRemoved, 'unknown'),
    !c.changed && !c.featuresNew && !c.featuresRemoved && !c.pagesAdded && !c.pagesRemoved && !c.unknownsAdded && !c.unknownsRemoved &&
      c.edited && plural(c.edited, 'edit') + ', same effects',
  ].filter(Boolean).join(' · ') || 'No changes.'
  return [
    c.changed && plural(c.changed, 'feature') + ' changed', c.featuresNew && plural(c.featuresNew, 'new feature'), c.featuresRemoved && plural(c.featuresRemoved, 'feature') + ' removed',
    c.pagesAdded && plural(c.pagesAdded, 'new page'), c.pagesRemoved && plural(c.pagesRemoved, 'page') + ' removed',
    c.writesAdded && plural(c.writesAdded, 'new write'), c.writesRemoved && plural(c.writesRemoved, 'write') + ' gone',
    c.readsAdded && plural(c.readsAdded, 'new read'), c.readsRemoved && plural(c.readsRemoved, 'read') + ' gone',
    c.callsAdded && plural(c.callsAdded, 'new call'), c.callsRemoved && plural(c.callsRemoved, 'call') + ' gone',
    c.unknownsAdded && plural(c.unknownsAdded, 'new unknown'), c.unknownsRemoved && plural(c.unknownsRemoved, 'unknown') + ' gone',
    !c.changed && !c.featuresNew && !c.featuresRemoved && !c.pagesAdded && !c.pagesRemoved && !c.unknownsAdded && !c.unknownsRemoved &&
      c.edited && plural(c.edited, 'feature') + ' edited, same effects',
  ].filter(Boolean).join(' · ') || 'Nothing Pabalu can read has changed since the last scan.'
}

const some = (items: string[], max = 6) => items.length > max ? items.slice(0, max).join(', ') + ' and ' + (items.length - max) + ' more' : items.join(', ')

/** What happened to one feature, as short lines. */
export function changeLines(change: FeatureChange, level: PresetName): string[] {
  const senior = level === 'senior'
  const lines: string[] = []
  const add = (list: ListChange, noun: string, nounPlural: string, beginnerAdded: string, beginnerRemoved: string) => {
    if (list.added.length) lines.push(senior ? '+' + noun + ' ' + some(list.added) : beginnerAdded + ' ' + some(list.added) + '.')
    if (list.removed.length) lines.push(senior ? '-' + noun + ' ' + some(list.removed) : beginnerRemoved + ' ' + some(list.removed) + '.')
    void nounPlural
  }
  if (change.status === 'edited') return [senior ? 'Edited. Same reads, writes, calls and unknowns.' : 'The code was edited, but Pabalu reads the same effects as before.']
  add(change.reads, 'read', 'reads', change.status === 'new' ? 'Reads' : 'Now also reads', 'No longer reads')
  add(change.writes, 'write', 'writes', change.status === 'new' ? 'Writes' : 'Now also writes', 'No longer writes')
  add(change.calls, 'call', 'calls', change.status === 'new' ? 'Calls' : 'Now also calls', 'No longer calls')
  if (change.unknowns.added) lines.push(senior ? '+' + plural(change.unknowns.added, 'unknown') : plural(change.unknowns.added, 'new unknown') + ' Pabalu could not trace.')
  if (change.unknowns.removed) lines.push(senior ? '-' + plural(change.unknowns.removed, 'unknown') : plural(change.unknowns.removed, 'unknown') + ' Pabalu could not trace ' + (change.unknowns.removed === 1 ? 'is' : 'are') + ' gone.')
  if (change.routeAfter !== change.routeBefore && change.status === 'changed')
    lines.push(senior ? 'route ' + (change.routeBefore ?? 'none') + ' → ' + (change.routeAfter ?? 'none') : 'The route moved from ' + (change.routeBefore ?? 'nowhere') + ' to ' + (change.routeAfter ?? 'nowhere') + '.')
  return lines
}
