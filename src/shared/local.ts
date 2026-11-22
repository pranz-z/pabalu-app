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

export interface ProjectView {
  name: string
  facts: ProjectFacts
  sources: SourceFile[]
  readOnly?: boolean
  folder?: FolderInfo
  workspaceId?: string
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
  preview?: ProjectView
  previewPending?: boolean
}

export type Bootstrap = { mode: 'local' } | { mode: 'export'; project: ProjectView; appearance?: Appearance }

