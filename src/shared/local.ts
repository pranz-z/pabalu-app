import type { ProjectFacts } from './index.js'
import type { ScanChanges } from './scan-diff.js'
import type { AiFactView, AiLoadFailure } from './ai.js'
import type { Appearance, ToolsDock } from './appearance.js'
import type { Settings } from './preferences.js'

export interface FolderInfo {
  /** An app or schema sits at the top of the opened folder. */
  supported: boolean
  /** Folders inside it that look like apps, relative to it. */
  apps: string[]
}

export interface SourceFile {
  id: string
  file: string
  lines: number
}

export interface Snippet {
  start: number
  lines: string[]
}

export type ProjectSource =
  | { kind: 'folder'; path: string }
  | { kind: 'sample'; edition?: 'pabalu' }
  | { kind: 'github'; owner: string; repo: string; ref?: string; signIn: boolean }

export type ProjectViewId = 'feature' | 'map' | 'database' | 'unknowns' | 'structure' | 'infrastructure' | 'pipeline' | 'review'

export const singleSelectionKinds = ['step-summary', 'feature', 'model', 'group', 'page', 'plan', 'data-group', 'outside', 'file', 'folder', 'infra', 'pipeline'] as const
export type DiagramSelection = { kind: 'step'; ids: string[] } | { kind: typeof singleSelectionKinds[number]; id: string }

export interface DocumentMemory {
  selection?: DiagramSelection
  supportingId?: string
  presentation?: 'steps' | 'sequence' | 'list'
  sequenceIndex?: number
  expanded?: string[]
  group?: string
  flowFile?: string
  folder?: string
  model?: string
}

export interface ProjectDocument {
  view: Exclude<ProjectViewId, 'unknowns'>
  featureId?: string
  state?: DocumentMemory
}

export interface InspectorDock {
  side: 'left' | 'right' | 'bottom'
  width?: number
  height?: number
  floating?: boolean
  hidden?: boolean
}

export interface SavedViewport {
  key: string
  x: number
  y: number
  zoom: number
}

export interface ProjectResume {
  view: ProjectViewId
  mode: 'learn' | 'design'
  featureId?: string
  group?: string
  model?: string
  flowFile?: string
  folder?: string
  documents?: ProjectDocument[]
  inspector?: InspectorDock
  tools?: ToolsDock
  title?: string
  layoutName?: string
  comparison?: ProjectDocument
  viewports?: SavedViewport[]
  step?: string
  presentation?: 'steps' | 'sequence' | 'list'
}

export interface SavedProject {
  id: string
  name: string
  source: ProjectSource
  openedAt: string
  scannedAt?: string
  hasSavedScan?: boolean
  resume?: ProjectResume
}

export interface ProjectView {
  sampleEdition?: 'pabalu'
  /** The project is the bundled sample, not the user's own. */
  sample?: boolean
  name: string
  facts: ProjectFacts
  sources: SourceFile[]
  readOnly?: boolean
  scannedAt?: string
  fromSavedScan?: boolean
  scanSaved?: boolean
  /** What changed since the scan before this one. Absent for an unsaved scan, a time-limited scan, a sample or a GitHub view. */
  changes?: ScanChanges
  folder?: FolderInfo
  workspaceId?: string
  library?: Pick<SavedProject, 'id' | 'resume'>
  snippets?: Record<string, Snippet>
  /** What the user's agent says exists, with each fact's state. Never part of `facts`. */
  aiFacts?: AiFactView[]
  aiLoadFailures?: AiLoadFailure[]
  /** Set while a scan runs and on a scan that stopped at the time limit. A finished scan has none. */
  scanProgress?: ScanProgress
}

/** How far a scan got. `traced` counts every traced entry, including ones not shown as a feature. */
export interface ScanProgress {
  traced: number
  total: number
  stopped?: 'time-limit'
  untraced: { id: string; name: string; file: string; line: number; route?: string; method?: string }[]
}

export type ScanStatus =
  | { phase: 'idle' }
  | { phase: 'scanning'; message: string; revision?: number; progress?: { traced: number; total: number } }
  | { phase: 'ready'; project: ProjectView }
  | { phase: 'error'; message: string }

export interface LocalState {
  settings: Settings
  scan: ScanStatus
  hasPath: boolean
  folder: string
  githubConfigured: boolean
  projects: SavedProject[]
  libraryUnavailable?: boolean
}

export type Bootstrap = { mode: 'local' } | { mode: 'export'; project: ProjectView; appearance?: Appearance }


/** Who is connected to Pabalu over MCP, as far as the local MCP processes can say. */
export interface McpStatus {
  /** Live `pabalu mcp` processes whose client finished the handshake. Names are self-reported by the client. */
  connected: { client: string; version: string; root: string; since: string }[]
  /** The entry to paste into an agent's `mcpServers` settings. */
  config: { command: string; args: string[]; env?: Record<string, string> }
  /** True when the entry is pinned to the open project folder. */
  pinned: boolean
}
