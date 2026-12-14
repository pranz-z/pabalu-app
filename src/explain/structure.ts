import type { Feature, ProjectFacts } from '../shared/index.js'
import { featureUse, noLabels, systemView, type LinkUse, type SystemArea, type SystemGroup, type SystemLabels } from '../shared/system.js'

/** Above this many shared files they are shown by folder. */
export const structureFileLimit = 12

export interface StructureFile {
  path: string; folder: string; name: string
  featureIds: string[]; areas: string[]
  /** Unknown steps that sit in this file. */
  unknowns: number
}
export interface StructureFolder { folder: string; files: string[] }
/** `from` is an area id or a file path; `to` is a data group id. */
export interface StructureLink { from: string; to: string; use: LinkUse }
export interface StructureView {
  areas: SystemArea[]; groups: SystemGroup[]; files: StructureFile[]; folders: StructureFolder[]; grouped: boolean
  areaFiles: { area: string; file: string }[]
  fileData: StructureLink[]
  areaData: StructureLink[]
  mobile?: true
}

/** The files a feature's traced code passes through, other than its own entry file. */
export function featureFiles(feature: Feature) {
  return [...new Set([...feature.nodes.map(node => node.file), ...(feature.frameTable ?? []).map(frame => frame.file)])]
    .filter(file => file !== feature.file).sort()
}

const flags = ['shows', 'saves', 'mayShow', 'maySave'] as const
const none = (): LinkUse => ({ shows: false, saves: false, mayShow: false, maySave: false })

export function structureView(facts: ProjectFacts, labels: SystemLabels = noLabels()): StructureView {
  const view = systemView(facts, labels)
  const mobile = view.mobile && { mobile: true as const }
  const groupOf = new Map(view.groups.flatMap(group => group.tables.map(table => [table, group.id] as const)))
  const areasOf = new Map<string, string[]>()
  for (const area of view.areas) for (const id of area.featureIds) areasOf.set(id, [...(areasOf.get(id) ?? []), area.id])

  const files = new Map<string, { featureIds: Set<string>; areas: Set<string>; unknowns: Set<string> }>()
  const areaFiles = new Set<string>()
  const fileData = new Map<string, StructureLink>(), areaData = new Map<string, StructureLink>()
  const link = (map: Map<string, StructureLink>, from: string, to: string, flag: typeof flags[number]) => {
    const key = from + '\0' + to
    const known = map.get(key) ?? map.set(key, { from, to, use: none() }).get(key)!
    known.use[flag] = true
  }

  for (const feature of facts.features) {
    const areas = areasOf.get(feature.id) ?? []
    const shared = featureFiles(feature)
    const sharedSet = new Set(shared)
    for (const file of shared) {
      const entry = files.get(file) ?? files.set(file, { featureIds: new Set(), areas: new Set(), unknowns: new Set() }).get(file)!
      entry.featureIds.add(feature.id)
      for (const area of areas) { entry.areas.add(area); areaFiles.add(area + '\0' + file) }
    }
    for (const node of feature.nodes) {
      if (node.kind === 'unknown' && sharedSet.has(node.file)) files.get(node.file)!.unknowns.add(node.line + ':' + node.text)
    }
    // A step in a shared file is that file's. Any other effect belongs to the area.
    const placed = new Map<string, Set<typeof flags[number]>>()
    for (const node of feature.nodes) {
      if ((node.kind !== 'read' && node.kind !== 'write') || !node.model || !sharedSet.has(node.file) || !groupOf.has(node.model)) continue
      const flag = node.kind === 'read' ? 'shows' : node.via ? 'maySave' : 'saves'
      link(fileData, node.file, groupOf.get(node.model)!, flag)
      placed.set(node.model, (placed.get(node.model) ?? new Set()).add(flag))
    }
    for (const [table, use] of featureUse(feature)) {
      for (const flag of flags) {
        if (!use[flag] || placed.get(table)?.has(flag)) continue
        for (const area of areas) link(areaData, area, groupOf.get(table)!, flag)
      }
    }
  }

  const list = [...files].map(([path, entry]): StructureFile => {
    const cut = path.lastIndexOf('/')
    return {
    ...mobile, path, folder: cut < 0 ? '' : path.slice(0, cut), name: path.slice(cut + 1), featureIds: [...entry.featureIds].sort(),
      areas: [...entry.areas].sort(), unknowns: entry.unknowns.size }
  }).sort((a, b) => a.path.localeCompare(b.path))
  const grouped = list.length > structureFileLimit
  const folders = grouped ? [...new Set(list.map(file => file.folder))].sort().map(folder => ({ folder, files: list.filter(file => file.folder === folder).map(file => file.path) })) : []
  const byEnds = (a: StructureLink, b: StructureLink) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
  return {
    areas: view.areas, groups: view.groups, files: list, folders, grouped,
    areaFiles: [...areaFiles].map(key => { const [area, file] = key.split('\0'); return { area, file } })
      .sort((a, b) => a.area.localeCompare(b.area) || a.file.localeCompare(b.file)),
    fileData: [...fileData.values()].sort(byEnds), areaData: [...areaData.values()].sort(byEnds),
  }
}
