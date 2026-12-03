import { randomUUID } from 'node:crypto'
import type { FeatureEvent, ScanSkeleton } from '../engine/index.js'
import type { Feature } from '../shared/index.js'
import type { FolderInfo, ProjectView, SourceFile } from '../shared/local.js'
import type { Snapshot } from './scan.js'

/** Builds the read-only project a running scan has so far. The finished scan never comes from here. */
export class PartialScan {
  private readonly linesById = new Map<string, string[]>()
  private sourceList: SourceFile[] = []
  private base?: ScanSkeleton
  private folder?: FolderInfo
  private readonly traced = new Map<number, Feature | undefined>()

  constructor(private readonly root: string, private readonly name: string) {}

  get ready() { return !!this.base }

  get progress() { return { traced: this.traced.size, total: this.base?.entries.length ?? 0 } }

  sources(files: ReadonlyMap<string, string[]>) {
    this.linesById.clear()
    this.sourceList = Array.from(files, ([file, lines]) => {
      const id = randomUUID()
      this.linesById.set(id, lines)
      return { id, file, lines: lines.length }
    })
  }

  skeleton(skeleton: ScanSkeleton, folder?: FolderInfo) {
    this.base = skeleton
    this.folder = folder
  }

  feature(event: FeatureEvent) {
    this.traced.set(event.at, event.feature)
  }

  view(stopped?: 'time-limit'): Snapshot {
    const base = this.base
    if (!base) throw new Error('The scan has not reported the project yet.')
    const features = base.entries.flatMap((_, at) => this.traced.get(at) ?? [])
    const visible = new Set(features.map(feature => feature.id))
    const pages = base.facts.pages.map(page => ({ ...page, featureIds: page.featureIds.filter(id => visible.has(id)) }))
    const untraced = base.entries.flatMap((entry, at) => {
      if (this.traced.has(at)) return []
      const { kind: _kind, ...rest } = entry
      return [rest]
    })
    const project: ProjectView = {
      name: this.name, ...(this.folder && { folder: this.folder }), readOnly: true, sources: this.sourceList,
      facts: { ...base.facts, pages, features, symbolHashes: {} },
      scanProgress: { traced: this.traced.size, total: base.entries.length, ...(stopped && { stopped }), untraced },
    }
    return { project, root: this.root, linesById: this.linesById }
  }
}
