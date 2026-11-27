import { useMemo, useState } from 'react'
import { ChevronDown, FileCode, Folder, GitBranch, Route } from 'lucide-react'
import { featureName, humanName } from '../src/explain/index.js'
import type { Feature, ProjectFacts } from '../src/shared/index.js'
import { areaIdOf, type SystemArea } from '../src/shared/system.js'

export function FeatureExplorer({ facts, areas, current, recent, grouped, query, onOpen }: {
  facts: ProjectFacts; areas: SystemArea[]; current?: string; recent?: string; grouped: boolean; query: string; onOpen: (id: string) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const [expanded, setExpanded] = useState(new Map<string, boolean>())
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const entries = useMemo(() => {
    const areasByFeature = new Map<string, SystemArea[]>()
    for (const area of areas) for (const id of area.featureIds) {
      const matches = areasByFeature.get(id) ?? []
      matches.push(area)
      areasByFeature.set(id, matches)
    }
    const routes = new Map<string, string[]>()
    for (const page of facts.pages) for (const id of page.featureIds) {
      const matches = routes.get(id) ?? []
      matches.push(page.route)
      routes.set(id, matches)
    }
    const physicalNames = new Map(facts.models.map(model => [model.name, model.mappedName]))
    return facts.features.map(item => {
      const memberships = areasByFeature.get(item.id) ?? []
      const routeArea = item.route ? areaIdOf(item.route) : undefined
      const area = memberships.find(area => area.id === routeArea) ?? memberships[0]
      const tables = [...item.reads, ...(item.mayRead ?? []), ...item.writes.map(write => write.model)]
      const label = featureName(item)
      const text = [label, item.name, item.file, item.route, item.method, ...(routes.get(item.id) ?? []),
        ...memberships.map(area => area.name), ...tables, ...tables.map(table => physicalNames.get(table))].join(' ').toLowerCase()
      return { item, label, text, group: area?.id ?? 'unassigned', area: area?.name ?? 'Other features' }
    })
  }, [facts, areas])
  const filtered = terms.length ? entries.filter(entry => terms.every(term => entry.text.includes(term))) : entries
  const visible = terms.length || showAll ? filtered : filtered.slice(0, 20)
  const groups = new Map<string, typeof visible>()
  for (const entry of visible) {
    const items = groups.get(entry.group) ?? []
    items.push(entry)
    groups.set(entry.group, items)
  }
  const currentGroup = entries.find(entry => entry.item.id === (current ?? recent))?.group
  const ordered = [...groups].sort(([a], [b]) => Number(b === currentGroup) - Number(a === currentGroup))
  const featureList = (items: typeof visible) => <ul className="feature-list">
    {items.map(({ item, label }) => <li key={item.id}>
      <button title={item.file} aria-current={item.id === current ? 'page' : undefined} onClick={() => onOpen(item.id)}>
        {grouped && (item.kind ? <FileCode aria-hidden /> : item.method ? <Route aria-hidden /> : <GitBranch aria-hidden />)}
        <span className="feature-name">{label}</span>
        <span className="feature-meta"><span>{item.kind === 'page-render' ? 'Render' : item.kind === 'layout-render' ? 'Layout'
          : item.kind === 'metadata' ? 'Metadata' : item.method ? 'Handler' : 'Action'}</span>
          <small dir="rtl"><bdi>{item.file}</bdi></small>
        </span>
      </button>
    </li>)}
  </ul>

  return <>
    <h2 className="tree-heading"><ChevronDown aria-hidden />Features</h2>
    {!visible.length && <p className="muted">{terms.length ? 'No matching features.' : 'No features found.'}</p>}
    {grouped ? ordered.map(([id, items]) => <details className="feature-area" key={id} open={!!terms.length || (expanded.get(id) ?? id === (currentGroup ?? ordered[0]?.[0]))}>
      <summary onClick={event => {
        event.preventDefault()
        if (terms.length) return
        const open = !event.currentTarget.closest('details')!.open
        setExpanded(previous => new Map(previous).set(id, open))
      }}>
        <Folder aria-hidden /><span title={items[0].area}>{items[0].area.startsWith('/') && items[0].area.length > 1 ? humanName(items[0].area.slice(1)) : items[0].area}</span><small>{items.length}</small>
      </summary>
      {featureList(items)}
    </details>) : featureList(visible)}
    {!terms.length && filtered.length > 20 && <button onClick={() => setShowAll(!showAll)}>
      {showAll ? 'Show fewer features' : 'Show all ' + filtered.length + ' features'}
    </button>}
  </>
}
