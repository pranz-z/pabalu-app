import type { ProjectFacts } from './index.js'
import type { Appearance } from './appearance.js'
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
  | { kind: 'sample' }
  | { kind: 'github'; owner: string; repo: string; ref?: string; signIn: boolean }

export interface ProjectResume {
  view: 'feature' | 'map' | 'database' | 'unknowns' | 'structure' | 'infrastructure' | 'pipeline'
  mode: 'learn' | 'design'
  featureId?: string
  group?: string
  model?: string
}

export interface SavedProject {
  id: string
  name: string
  source: ProjectSource
  openedAt: string
  resume?: ProjectResume
}

export interface ProjectView {
  name: string
  facts: ProjectFacts
  sources: SourceFile[]
  readOnly?: boolean
  scannedAt?: string
  fromSavedScan?: boolean
  folder?: FolderInfo
  workspaceId?: string
  library?: Pick<SavedProject, 'id' | 'resume'>
  snippets?: Record<string, Snippet>
}

export type ScanStatus =
  | { phase: 'idle' }
  | { phase: 'scanning'; message: string }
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

