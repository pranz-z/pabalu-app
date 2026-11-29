import type { AiFactState, AiFactView } from '../shared/ai.js'
import type { ProjectFacts, Unknown } from '../shared/index.js'

export const gapPageSize = 200

export interface Gaps {
  unparsed: { folder: string; count: number; sample: string[] }[]
  unknowns: (Unknown & { feature: string; filled: boolean })[]
  refresh: { id: string; state: AiFactState; reason?: string }[]
  page: number
  pages: number
}

/** What the parser did not read, as a paged to-do list for the user's agent. Names and locations only, never file contents. */
export function gaps(facts: ProjectFacts, views: AiFactView[], page = 1): Gaps {
  const folders = new Map<string, string[]>()
  for (const file of facts.unparsedFiles ?? []) {
    const parts = file.split('/')
    const folder = parts.length === 1 ? '.' : parts.slice(0, Math.min(2, parts.length - 1)).join('/')
    folders.set(folder, [...folders.get(folder) ?? [], file])
  }
  const unparsed = [...folders].sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, files]) => ({ folder, count: files.length, sample: [...files].sort().slice(0, 5) }))
  const fills = views.filter(view => view.state === 'checked' || view.state === 'outdated').flatMap(view => view.fact.kind === 'fill' ? [view.fact.unknown] : [])
  const unknowns = facts.features.flatMap(feature => [...feature.unknowns, ...(feature.outside ?? [])].map(({ fill: _fill, ...item }) => ({
    ...item, feature: feature.id,
    filled: fills.some(target => target.file === item.file && target.line === item.line && target.reason === item.reason),
  })))
  const pages = Math.max(1, Math.ceil((unparsed.length + unknowns.length) / gapPageSize))
  const current = Math.min(Math.max(1, Math.floor(page)), pages)
  const start = (current - 1) * gapPageSize
  const end = start + gapPageSize
  return {
    unparsed: unparsed.slice(start, end),
    unknowns: unknowns.slice(Math.max(0, start - unparsed.length), Math.max(0, end - unparsed.length)),
    refresh: views.filter(view => view.state === 'outdated' || view.state === 'broken')
      .map(view => ({ id: view.fact.id, state: view.state, ...(view.reason && { reason: view.reason }) })),
    page: current, pages,
  }
}
