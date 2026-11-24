import type { Change } from '../changes/operations.js'
import type { Decision, Layout } from '../store/records.js'
import type { Location, ProjectFacts } from './index.js'
import type { SystemLabels } from './system.js'

export function projectSymbols(facts: ProjectFacts) {
  return [
    ...facts.features.map(({ id, name, file, line }) => ({ id, name, file, line, kind: 'feature' as const })),
    ...facts.models.map(({ name, file, line }) => ({ id: file + '#' + name, name, file, line, kind: 'model' as const })),
  ]
}

export interface WorkspaceData {
  decisions: Decision[]
  unexplained: (Location & { id: string; name: string; kind: 'feature' | 'model' })[]
  changes: Change[]
  layout: Layout
  labels: SystemLabels
}
