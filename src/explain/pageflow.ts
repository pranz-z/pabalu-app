import { isMobile, type Feature, type Page, type ProjectFacts } from '../shared/index.js'
import { noLabels, systemView, type SystemLabels } from '../shared/system.js'
import { featureName } from './index.js'

/** A page that uses more tables than this shows them by data group. */
export const flowTableLimit = 10

export type FlowKind = 'shown' | 'read' | 'saves' | 'maySave' | 'mayShow'
export interface FlowEntry { featureId: string; name: string }
/** `id` is the table name, or the data group id when the page is grouped. */
export interface FlowStore { id: string; label: string; tables: string[] }
/** Reads and may-show point toward the page; saves and may-save point away from it. */
export interface FlowArrow { store: string; kind: FlowKind; label: string; featureIds: string[] }
export interface FlowOutside { id: string; label: string; kind: 'fetch' | 'files' | 'package'; name?: string; featureIds: string[] }
export interface PageFlow {
  page: Page; area: string; entries: FlowEntry[]; stores: FlowStore[]; arrows: FlowArrow[]; outside: FlowOutside[]
  unknowns: number; grouped: boolean
  /** React Native: a screen, and the screens it can open. */
  mobile?: true; opens?: { file: string; route: string }[]
}

const order: FlowKind[] = ['shown', 'read', 'mayShow', 'saves', 'maySave']
const opaquePackage = /^Uses (.+?), which Pabalu can't see inside/

/** The package an unknown effect names, or nothing when it names something else (a global, a binding). */
export function packageName(reason: string) {
  const name = opaquePackage.exec(reason)?.[1]
  return name && /^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w./-]+)?$/.test(name) && !name.startsWith('process.') ? name : undefined
}

const cleaned = (reason: string) => reason.replace(/, which Pabalu doesn't follow.*$/, '')

export function pageFlow(facts: ProjectFacts, file: string, labels: SystemLabels = noLabels()): PageFlow | undefined {
  const page = facts.pages.find(item => item.file === file)
  if (!page) return
  const byId = new Map(facts.features.map(feature => [feature.id, feature]))
  const features = page.featureIds.flatMap(id => byId.get(id) ?? [])
  const view = systemView(facts, labels)
  const area = view.areas.find(item => item.pages.includes(page))?.id ?? ''

  const uses: { table: string; kind: FlowKind; feature: Feature }[] = []
  for (const feature of features) {
    for (const table of feature.reads) uses.push({ table, kind: feature.kind && feature.kind !== 'screen-action' ? 'shown' : 'read', feature })
    for (const table of feature.mayRead ?? []) if (!feature.reads.includes(table)) uses.push({ table, kind: 'mayShow', feature })
    for (const write of feature.writes) uses.push({ table: write.model, kind: write.via ? 'maySave' : 'saves', feature })
  }
  const tables = [...new Set(uses.map(use => use.table))].sort()
  const grouped = tables.length > flowTableLimit
  const groupOf = new Map(view.groups.flatMap(group => group.tables.map(table => [table, group] as const)))
  const storeOf = (table: string) => grouped ? groupOf.get(table)!.id : table
  const stores: FlowStore[] = grouped
    ? [...new Map(tables.map(table => [groupOf.get(table)!.id, groupOf.get(table)!])).values()]
      .map(group => ({ id: group.id, label: group.name, tables: tables.filter(table => group.tables.includes(table)) }))
    : tables.map(table => ({ id: table, label: table, tables: [table] }))
  stores.sort((a, b) => a.id.localeCompare(b.id))

  const arrows = new Map<string, FlowArrow>()
  for (const use of uses) {
    const store = storeOf(use.table)
    const alone = use.kind === 'read' || use.kind === 'saves'
    const key = [store, use.kind, alone && !grouped ? use.feature.id : ''].join('\0')
    const name = featureName(use.feature)
    const label = use.kind === 'shown' ? 'shown on page' : use.kind === 'mayShow' ? 'may show' : use.kind === 'maySave' ? 'may save'
      : use.kind === 'read' ? grouped ? 'read by an action' : 'read when ' + name + ' runs'
        : grouped ? 'saved by an action' : name + ' saves'
    const arrow = arrows.get(key) ?? arrows.set(key, { store, kind: use.kind, label, featureIds: [] }).get(key)!
    if (!arrow.featureIds.includes(use.feature.id)) arrow.featureIds.push(use.feature.id)
  }

  const outside = new Map<string, FlowOutside>()
  const remember = (item: FlowOutside, featureId: string) => {
    const known = outside.get(item.id) ?? outside.set(item.id, item).get(item.id)!
    if (!known.featureIds.includes(featureId)) known.featureIds.push(featureId)
  }
  for (const feature of features) {
    for (const site of feature.outside ?? []) {
      const kind = /file system/.test(site.reason) ? 'files' : /fetch/.test(site.reason) ? 'fetch' : 'package'
      remember({ id: site.reason, label: cleaned(site.reason), kind, featureIds: [] }, feature.id)
    }
    for (const site of feature.unknowns) {
      const name = packageName(site.reason)
      if (name) remember({ id: site.reason, label: name, kind: 'package', name, featureIds: [] }, feature.id)
    }
  }

  const targets = new Set([...page.opens ?? [], ...features.flatMap(feature => feature.opens ?? [])].map(item => item.to))
  const opens = facts.pages.filter(item => item !== page && item.route.split(', ').some(route => targets.has(route)))
    .map(item => ({ file: item.file, route: item.route }))

  return {
    page, area, grouped, stores,
    ...(isMobile(facts) && { mobile: true as const, opens }),
    entries: features.filter(feature => !feature.kind || feature.kind === 'screen-action').map(feature => ({ featureId: feature.id, name: featureName(feature) })),
    arrows: [...arrows.values()].sort((a, b) => a.store.localeCompare(b.store) || order.indexOf(a.kind) - order.indexOf(b.kind) || a.label.localeCompare(b.label)),
    outside: [...outside.values()].sort((a, b) => a.label.localeCompare(b.label)),
    unknowns: features.reduce((total, feature) => total + feature.unknowns.length, 0),
  }
}
