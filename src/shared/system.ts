import { isMobile, type Feature, type Page, type ProjectFacts } from './index.js'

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
  /** Unknown effects of the features on each page, by Page.file. */
  pageUnknowns: Record<string, number>
  missingMoves: string[]
  /** React Native: the areas' pages are screens, and these moves lead from one screen to another, by Page.file. */
  mobile?: true
  opens?: { from: string; to: string }[]
}

export type LabelAuthor = 'agent' | 'human'
/** Names and page moves a person or an agent saved for this project. They are labels, not code. */
export interface SystemLabels {
  groups: { tables: string[]; name: string; author: LabelAuthor }[]
  areas: Record<string, { name: string; author: LabelAuthor }>
  /** By page route: the area the page is placed in by hand. */
  moves: Record<string, { area: string; author: LabelAuthor }>
}
export const noLabels = (): SystemLabels => ({ groups: [], areas: {}, moves: {} })

export const otherAreaId = 'other'
export const backgroundAreaId = 'background'
const maxAreas = 8

/** The area a route belongs to: its first segment, ignoring route groups in parentheses. */
export function areaIdOf(route: string) {
  // React Navigation screens have names, not paths, so they sit in one area.
  if (route && !route.startsWith('/')) return '/screens'
  const first = route.split('/').find(part => part && !/^\(.*\)$/.test(part))
  return first ? '/' + first : '/'
}

const none = (): LinkUse => ({ shows: false, saves: false, mayShow: false, maySave: false })
function merge(into: LinkUse, from: LinkUse) {
  into.shows ||= from.shows; into.saves ||= from.saves; into.mayShow ||= from.mayShow; into.maySave ||= from.maySave
}

export function featureUse(feature: Feature) {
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

const hubLinks = 4
const largestGroup = 6

/**
 * Groups tables by their declared links. Guessed relations never count. A table linked to many others
 * stays on its own so it cannot pull the whole schema into one group.
 */
export function groupTables(facts: ProjectFacts): string[][] {
  const names = facts.models.filter(model => model.kind !== 'type').map(model => model.name).sort()
  const known = new Set(names)
  const near = new Map(names.map(name => [name, new Set<string>()]))
  for (const link of facts.declaredRelations) {
    if (link.from === link.to || !known.has(link.from) || !known.has(link.to)) continue
    near.get(link.from)!.add(link.to)
    near.get(link.to)!.add(link.from)
  }
  const hubs = names.filter(name => near.get(name)!.size >= hubLinks)
  const groups: string[][] = hubs.map(name => [name])
  const placed = new Set(hubs)

  const components = (members: string[]) => {
    const inside = new Set(members), seen = new Set<string>(), parts: string[][] = []
    for (const start of members) {
      if (seen.has(start)) continue
      const part: string[] = [], queue = [start]
      seen.add(start)
      while (queue.length) {
        const name = queue.shift()!
        part.push(name)
        for (const next of [...near.get(name)!].sort()) if (inside.has(next) && !seen.has(next)) { seen.add(next); queue.push(next) }
      }
      parts.push(part.sort())
    }
    return parts
  }
  const split = (members: string[]): string[][] => components(members).flatMap(part => {
    if (part.length <= largestGroup) return [part]
    const inside = new Set(part)
    const degree = (name: string) => [...near.get(name)!].filter(other => inside.has(other)).length
    const top = [...part].sort((a, b) => degree(b) - degree(a) || a.localeCompare(b))[0]
    return [[top], ...split(part.filter(name => name !== top))]
  })
  const clusters = split(names.filter(name => !placed.has(name) && near.get(name)!.size > 0))
  for (const cluster of clusters) { groups.push(cluster); cluster.forEach(name => placed.add(name)) }

  // A hub with a single small cluster around it joins that cluster.
  for (const hub of hubs) {
    const around = new Set(clusters.filter(cluster => cluster.some(name => near.get(hub)!.has(name))))
    if (around.size !== 1) continue
    const [cluster] = [...around]
    if (cluster.length > largestGroup - 1) continue
    groups.splice(groups.findIndex(group => group[0] === hub && group.length === 1), 1)
    cluster.push(hub)
  }

  for (const name of names.filter(name => !placed.has(name))) groups.push([name])

  // Small groups that the same features use together merge, even without a declared link.
  const byTable = new Map<string, Set<string>>()
  for (const feature of facts.features) {
    for (const table of [...feature.reads, ...(feature.mayRead ?? []), ...feature.writes.map(write => write.model)]) {
      (byTable.get(table) ?? byTable.set(table, new Set()).get(table)!).add(feature.id)
    }
  }
  const usage = new Map<string[], Set<string>>()
  const usedBy = (group: string[]) => {
    if (!usage.has(group)) usage.set(group, new Set(group.flatMap(table => [...byTable.get(table) ?? []])))
    return usage.get(group)!
  }
  const overlap = (a: string[], b: string[]) => {
    const left = usedBy(a), right = usedBy(b)
    const shared = [...left].filter(id => right.has(id)).length
    return shared / Math.max(1, left.size + right.size - shared)
  }
  while (true) {
    const key = (group: string[]) => [...group].sort()[0]
    let best: { a: string[]; b: string[]; score: number } | undefined
    for (const a of groups) for (const b of groups) {
      if (key(a) >= key(b) || (a.length > 2 && b.length > 2) || a.length + b.length > largestGroup) continue
      const score = overlap(a, b)
      if (score >= 0.5 && (!best || score > best.score || (score === best.score && (key(a) + key(b)) < (key(best.a) + key(best.b))))) best = { a, b, score }
    }
    if (!best) break
    best.a.push(...best.b)
    usage.delete(best.a)
    groups.splice(groups.indexOf(best.b), 1)
  }
  return groups.map(group => [...new Set(group)].sort()).sort((a, b) => a[0].localeCompare(b[0]))
}

export function systemView(facts: ProjectFacts, labels: SystemLabels = noLabels()): SystemView {
  const features = new Map(facts.features.map(feature => [feature.id, feature]))
  const onPage = new Set<string>()
  const areas = new Map<string, { pages: Page[]; featureIds: Set<string> }>()
  const area = (id: string) => areas.get(id) ?? areas.set(id, { pages: [], featureIds: new Set() }).get(id)!
  const placed = new Set<string>()
  const moveFor = (route: string) => Object.hasOwn(labels.moves, route) ? labels.moves[route] : undefined
  for (const page of facts.pages) {
    const move = moveFor(page.route)
    if (move) placed.add(move.area)
    const entry = area(move?.area ?? areaIdOf(page.route))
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
    const single = [...areas].filter(([id, entry]) => entry.pages.length === 1 && id !== backgroundAreaId && !placed.has(id)).map(([id]) => id)
    if (single.length > 1) single.forEach(fold)
    while (areas.size > maxAreas) {
      const smallest = [...areas].filter(([id]) => id !== backgroundAreaId && id !== otherAreaId && !placed.has(id))
        .sort((a, b) => a[1].pages.length + a[1].featureIds.size - b[1].pages.length - b[1].featureIds.size || a[0].localeCompare(b[0]))[0]
      if (!smallest) break
      fold(smallest[0])
    }
  }

  const tableNames = new Set(facts.models.filter(model => model.kind !== 'type').map(model => model.name))
  for (const feature of facts.features) {
    for (const table of [...feature.reads, ...(feature.mayRead ?? []), ...feature.writes.map(write => write.model)]) tableNames.add(table)
  }
  const declared = groupTables(facts)
  const grouped = new Set(declared.flat())
  const near = (a: string, b: string) => facts.declaredRelations.some(link => (link.from === a && link.to === b) || (link.from === b && link.to === a))
  const groups: SystemGroup[] = [...declared, ...[...tableNames].filter(name => !grouped.has(name)).sort().map(name => [name])].map(tables => {
    const inside = (name: string) => tables.filter(other => other !== name && near(name, other)).length
    const main = [...tables].sort((a, b) => inside(b) - inside(a) || a.localeCompare(b))[0]
    const name = main + (tables.length > 1 ? ' + ' + (tables.length - 1) + ' more' : '')
    return { id: main, tables, name, automaticName: name, outdated: false }
  }).sort((a, b) => a.id.localeCompare(b.id))
  // A saved name goes to the group that now holds most of its tables, and says so when the tables differ.
  const claims = new Map<string, { name: string; overlap: number; same: boolean }>()
  for (const label of labels.groups) {
    const scored = groups.map(group => ({ group, overlap: group.tables.filter(table => label.tables.includes(table)).length }))
      .filter(item => item.overlap > 0).sort((a, b) => b.overlap - a.overlap || a.group.id.localeCompare(b.group.id))[0]
    if (!scored) continue
    const same = scored.overlap === label.tables.length && scored.overlap === scored.group.tables.length
    const held = claims.get(scored.group.id)
    if (!held || scored.overlap > held.overlap) claims.set(scored.group.id, { name: label.name, overlap: scored.overlap, same })
  }
  for (const group of groups) {
    const claim = claims.get(group.id)
    if (claim) { group.name = claim.name; group.outdated = !claim.same }
  }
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
  const pageUnknowns: Record<string, number> = {}
  const areaList: SystemArea[] = []
  for (const [id, entry] of areas) {
    const onPages = new Set<string>()
    for (const page of entry.pages) {
      const ids = page.featureIds.filter(feature => features.has(feature))
      ids.forEach(feature => onPages.add(feature))
      linkFeatures(id, page.file, ids)
      pageUnknowns[page.file] = ids.reduce((total, feature) => total + features.get(feature)!.unknowns.length, 0)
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
    const made = entry.pages.length > 0 && !entry.pages.some(page => areaIdOf(page.route) === id)
    const automaticName = id === '/screens' ? 'Screens' : id === otherAreaId ? 'Other pages' : id === backgroundAreaId ? 'API and background' : made ? entry.pages[0].route : id
    const saved = Object.hasOwn(labels.areas, id) ? labels.areas[id].name : undefined
    areaList.push({ id, name: saved ?? automaticName, automaticName, pages: entry.pages, featureIds: [...entry.featureIds], unknowns, sharedUnknowns, outside })
  }
  const rank = (id: string) => id === backgroundAreaId ? 2 : id === otherAreaId ? 1 : 0
  areaList.sort((a, b) => rank(a.id) - rank(b.id) || b.pages.length - a.pages.length || a.id.localeCompare(b.id))
  const screen = new Map(facts.pages.flatMap(page => page.route.split(', ').map(route => [route, page.file] as const)))
  const opens = new Map<string, { from: string; to: string }>()
  for (const page of facts.pages) {
    for (const link of [...page.opens ?? [], ...page.featureIds.flatMap(id => features.get(id)?.opens ?? [])]) {
      const to = screen.get(link.to)
      if (to && to !== page.file) opens.set(page.file + '\0' + to, { from: page.file, to })
    }
  }
  return {
    ...(isMobile(facts) && { mobile: true as const, opens: [...opens.values()] }),
    areas: areaList, groups, outside: [...outsideBy.values()].sort((a, b) => a.label.localeCompare(b.label)),
    areaLinks: [...areaLinks.values()], pageLinks, outsideLinks, pageUnknowns,
    missingMoves: Object.keys(labels.moves).filter(route => !facts.pages.some(page => page.route === route)).sort(),
  }
}
