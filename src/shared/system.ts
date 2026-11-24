import type { Feature, Page, ProjectFacts } from './index.js'

export interface LinkUse { shows: boolean; saves: boolean; mayShow: boolean; maySave: boolean }
export interface SystemArea {
  id: string; name: string; automaticName: string; pages: Page[]; featureIds: string[]
  /** Unknown effects of the features in this area, and how many of those features also appear in another area. */
  unknowns: number; sharedUnknowns: number; outside: number
}
export interface SystemGroup { id: string; tables: string[]; name: string; automaticName: string; outdated: boolean }
export interface SystemOutside { id: string; label: string; featureIds: string[] }
export interface SystemView {
  areas: SystemArea[]; groups: SystemGroup[]; outside: SystemOutside[]
  areaLinks: { area: string; group: string; use: LinkUse }[]
  /** `page` is Page.file, or '' for features that belong to an area without a page. */
  pageLinks: { area: string; page: string; table: string; use: LinkUse }[]
  outsideLinks: { area: string; outside: string }[]
  missingMoves: string[]
}

export const otherAreaId = 'other'
export const backgroundAreaId = 'background'
const maxAreas = 8

/** The area a route belongs to: its first segment, ignoring route groups in parentheses. */
export function areaIdOf(route: string) {
  const first = route.split('/').find(part => part && !/^\(.*\)$/.test(part))
  return first ? '/' + first : '/'
}

const none = (): LinkUse => ({ shows: false, saves: false, mayShow: false, maySave: false })
function merge(into: LinkUse, from: LinkUse) {
  into.shows ||= from.shows; into.saves ||= from.saves; into.mayShow ||= from.mayShow; into.maySave ||= from.maySave
}

function featureUse(feature: Feature) {
  const uses = new Map<string, LinkUse>()
  const use = (table: string) => uses.get(table) ?? uses.set(table, none()).get(table)!
  for (const table of feature.reads) use(table).shows = true
  for (const table of feature.mayRead ?? []) use(table).mayShow = true
  for (const write of feature.writes) {
    if (write.via) use(write.model).maySave = true
    else use(write.model).saves = true
  }
  for (const link of uses.values()) if (link.shows) link.mayShow = false
  return uses
}

export function systemView(facts: ProjectFacts): SystemView {
  const features = new Map(facts.features.map(feature => [feature.id, feature]))
  const onPage = new Set<string>()
  const areas = new Map<string, { pages: Page[]; featureIds: Set<string> }>()
  const area = (id: string) => areas.get(id) ?? areas.set(id, { pages: [], featureIds: new Set() }).get(id)!
  for (const page of facts.pages) {
    const entry = area(areaIdOf(page.route))
    entry.pages.push(page)
    for (const id of page.featureIds) if (features.has(id)) { entry.featureIds.add(id); onPage.add(id) }
  }
  for (const feature of facts.features) {
    if (!onPage.has(feature.id)) area(feature.route ? areaIdOf(feature.route) : backgroundAreaId).featureIds.add(feature.id)
  }

  // Too many areas: single-page areas fold together, then the smallest areas, never the background area.
  const folded = new Map<string, string>()
  const fold = (id: string) => {
    const from = areas.get(id)!, into = area(otherAreaId)
    into.pages.push(...from.pages)
    from.featureIds.forEach(feature => into.featureIds.add(feature))
    areas.delete(id)
    folded.set(id, otherAreaId)
  }
  if (areas.size > maxAreas) {
    const single = [...areas].filter(([id, entry]) => entry.pages.length === 1 && id !== backgroundAreaId).map(([id]) => id)
    if (single.length > 1) single.forEach(fold)
    while (areas.size > maxAreas) {
      const smallest = [...areas].filter(([id]) => id !== backgroundAreaId && id !== otherAreaId)
        .sort((a, b) => a[1].pages.length + a[1].featureIds.size - b[1].pages.length - b[1].featureIds.size || a[0].localeCompare(b[0]))[0]
      if (!smallest) break
      fold(smallest[0])
    }
  }

  const tableNames = new Set(facts.models.filter(model => model.kind !== 'type').map(model => model.name))
  for (const feature of facts.features) {
    for (const table of [...feature.reads, ...(feature.mayRead ?? []), ...feature.writes.map(write => write.model)]) tableNames.add(table)
  }
  const groups: SystemGroup[] = [...tableNames].sort().map(name => ({ id: name, tables: [name], name, automaticName: name, outdated: false }))
  const groupOf = new Map(groups.flatMap(group => group.tables.map(table => [table, group.id] as const)))

  const areaFeatures = new Map<string, number>()
  for (const entry of areas.values()) for (const id of entry.featureIds) areaFeatures.set(id, (areaFeatures.get(id) ?? 0) + 1)

  const pageLinks: SystemView['pageLinks'] = []
  const areaLinks = new Map<string, { area: string; group: string; use: LinkUse }>()
  const linkFeatures = (areaId: string, page: string, ids: Iterable<string>) => {
    const perTable = new Map<string, LinkUse>()
    for (const id of ids) for (const [table, use] of featureUse(features.get(id)!)) merge(perTable.get(table) ?? perTable.set(table, none()).get(table)!, use)
    for (const [table, use] of [...perTable].sort((a, b) => a[0].localeCompare(b[0]))) {
      pageLinks.push({ area: areaId, page, table, use })
      const key = areaId + '\0' + groupOf.get(table)!
      const link = areaLinks.get(key) ?? areaLinks.set(key, { area: areaId, group: groupOf.get(table)!, use: none() }).get(key)!
      merge(link.use, use)
    }
  }
  const outsideBy = new Map<string, SystemOutside>()
  const outsideLinks: SystemView['outsideLinks'] = []
  const areaList: SystemArea[] = []
  for (const [id, entry] of areas) {
    const onPages = new Set<string>()
    for (const page of entry.pages) {
      const ids = page.featureIds.filter(feature => features.has(feature))
      ids.forEach(feature => onPages.add(feature))
      linkFeatures(id, page.file, ids)
    }
    linkFeatures(id, '', [...entry.featureIds].filter(feature => !onPages.has(feature)))
    const reached = new Set<string>()
    let unknowns = 0, sharedUnknowns = 0, outside = 0
    for (const featureId of entry.featureIds) {
      const feature = features.get(featureId)!
      unknowns += feature.unknowns.length
      if ((areaFeatures.get(featureId) ?? 0) > 1) sharedUnknowns += feature.unknowns.length
      outside += feature.outside?.length ?? 0
      for (const site of feature.outside ?? []) {
        const label = site.reason.replace(/, which Pabalu doesn't follow$/, '')
        const item = outsideBy.get(site.reason) ?? outsideBy.set(site.reason, { id: site.reason, label, featureIds: [] }).get(site.reason)!
        if (!item.featureIds.includes(featureId)) item.featureIds.push(featureId)
        reached.add(site.reason)
      }
    }
    for (const outsideId of [...reached].sort()) outsideLinks.push({ area: id, outside: outsideId })
    const automaticName = id === otherAreaId ? 'Other pages' : id === backgroundAreaId ? 'API and background' : id
    areaList.push({ id, name: automaticName, automaticName, pages: entry.pages, featureIds: [...entry.featureIds], unknowns, sharedUnknowns, outside })
  }
  const rank = (id: string) => id === backgroundAreaId ? 2 : id === otherAreaId ? 1 : 0
  areaList.sort((a, b) => rank(a.id) - rank(b.id) || b.pages.length - a.pages.length || a.id.localeCompare(b.id))
  return {
    areas: areaList, groups, outside: [...outsideBy.values()].sort((a, b) => a.label.localeCompare(b.label)),
    areaLinks: [...areaLinks.values()], pageLinks, outsideLinks, missingMoves: [],
  }
}
