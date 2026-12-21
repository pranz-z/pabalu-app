import type { AiMark } from './ai.js'
export type { AiMark }

export interface Location {
  file: string
  line: number
}

export interface Diagnostic extends Location {
  message: string
}

// Built-in enumeration can expose a capability or run a getter, without itself calling a data method.
export const enumerationRisk = 'Enumerating properties may expose a data client or invoke an accessor'

export interface Unknown extends Location {
  /** The reader found a data-client path or an opaque external data boundary here. */
  dataReach?: true
  reason: string
  /** Which blind spot this is, as `reader.code` or `reader.code:subject`. Unknowns with the same one share a cause. */
  cause?: string
  /** What the user's agent says happens here. The unknown itself stays. */
  fill?: AiMark & { text: string }
}

export interface Trigger extends Location {
  label?: string
  kind: 'action' | 'formAction' | 'event' | 'call' | 'fetch'
}

export interface Write {
  model: string
  op: string
  conditional: boolean
  /** A PostgreSQL statement can run on a path that later rolls back. */
  postgres?: true
  /** The call can fail or match nothing without throwing, as with Supabase. */
  attempt?: boolean
  /** Done by the database rather than asked for. Always "may". */
  via?: 'cascade' | 'trigger' | 'function'
}

export interface CallFrame extends Location {
  key: string
  name: string
  boundary?: 'auth' | 'transaction' | 'retry'
}

export interface QueryDetail {
  matchFields: string[]
  complexMatch?: boolean
  matchValues?: Record<string, string | boolean | number | null>
  fields?: QueryField[]
  createFields?: QueryField[]
  updateFields?: QueryField[]
}

export interface QueryField {
  name: string
  value?: string | boolean | number | null
  increment?: number
  optional?: boolean
}

export interface FlowNode extends Location {
  id: string
  kind: 'entry' | 'check' | 'stop' | 'read' | 'write' | 'transaction' | 'external' | 'unknown'
  text: string
  comments?: string[]
  condition?: { yes?: string; no?: string }
  checkMode?: 'value' | 'optional' | 'nullish' | 'loop' | 'switch'
  sessionGuarded?: boolean
  transactionKey?: string
  stopValue?: string
  stopTarget?: string
  frameIds?: number[]
  query?: QueryDetail
  relatedTo?: string
  call?: { name: string; module?: string; literal?: string; plumbing?: boolean; boundaryKey?: string }
  transactionSize?: number
  model?: string
  op?: string
  attempt?: boolean
  postgres?: true
  via?: Write['via']
  /** Set on a read or write of a Firestore or MongoDB collection, so explanations say document instead of row. */
  store?: 'firestore' | 'mongodb'
  ai?: AiMark
}

export interface FlowEdge {
  from: string
  to: string
  label?: string
  ai?: AiMark
}

export type NextEntryKind = 'page-render' | 'layout-render' | 'metadata' | 'screen-load' | 'screen-action'

/** A move to another screen of a React Native app, at the line that asks for it. */
export interface Link extends Location { to: string }

export interface Feature extends Location {
  id: string
  kind?: NextEntryKind
  name: string
  route?: string
  method?: string
  triggers: Trigger[]
  reads: string[]
  writes: Write[]
  exits?: string[]
  frameTable?: CallFrame[]
  nodes: FlowNode[]
  edges: FlowEdge[]
  unknowns: Unknown[]
  /** Reached effects outside the database layer, such as fetch. They are never followed. */
  outside?: Unknown[]
  /** Screens this feature can open. React Native only. */
  opens?: Link[]
  /** Reads that access rules, views or database functions can add. */
  mayRead?: string[]
  ai?: AiMark
}

/** A React Native, Flutter or Swift app: its pages are screens and its features start from taps. */
export function isMobile(facts: Pick<ProjectFacts, 'stack'>) {
  return !!facts.stack?.some(item => item.id === 'react-native' || item.id === 'expo' || item.id === 'flutter' || item.id === 'swift')
}

export function framesFor(feature: Feature, node: FlowNode): CallFrame[] {
  const table = feature.frameTable
  return table && node.frameIds ? node.frameIds.map(id => table[id]) : []
}

export interface Field extends Location {
  name: string
  type: string
  optional: boolean
  list: boolean
  key?: boolean
  foreignKey?: boolean
  structureHash?: string
  default?: string
  mappedName?: string
  ai?: AiMark
  /** Where a Firestore field was seen, since Firestore has no schema. */
  seen?: 'code' | 'index'
}

export interface Model extends Location {
  name: string
  kind: 'model' | 'view' | 'type'
  fields: Field[]
  mappedName?: string
  ai?: AiMark
  /** A document store's collection. Firestore: no schema, fields are only those seen. MongoDB: a Mongoose schema, or fields seen. */
  store?: 'firestore' | 'mongodb'
  /** A MongoDB collection only the driver uses: no schema in the code, so its fields are the ones seen. */
  noSchema?: true
}

export interface Relation extends Location {
  from: string
  field: string
  to: string
  ai?: AiMark
}

export interface Page extends Location {
  route: string
  featureIds: string[]
  /** Screens a link or redirect on this screen leads to. React Native only. */
  opens?: Link[]
  /** Link addresses the code fixes for this screen. React Native only. */
  deepLinks?: string[]
  ai?: AiMark
}

export interface StackDetection {
  id: 'nextjs' | 'prisma' | 'supabase' | 'pg' | 'neon' | 'drizzle' | 'firestore' | 'mongodb' | 'typeorm' | 'sequelize' | 'knex' | 'kysely' | 'mysql' | 'sqlite' | 'laravel' | 'express' | 'fastify' | 'koa' | 'trpc' | 'nestjs' | 'react-native' | 'expo' | 'flutter' | 'swift'
  evidence: (Location & { kind: 'dependency' | 'import' | 'schema' | 'config'; detail: string })[]
}

export interface InfraEvidence { file: string; line: number }
export interface InfraItem { id: string; label: string; evidence: InfraEvidence[] }
export type ServiceKind = 'payments' | 'email' | 'sms' | 'ai' | 'storage' | 'cloud' | 'database' | 'other'
export interface InfraService extends InfraItem { kind: ServiceKind; packages: string[] }
/** A variable name seen in an example file or in code. Values are never read. */
export interface InfraVariable { name: string; listed: boolean; read: boolean; files: string[]; public: boolean; service?: string }
/** What config files and code say about where the app is set up to run. It says nothing about what is deployed. */
export interface Infrastructure {
  hosting: InfraItem[]
  middleware?: { file: string; line: number; matcher?: string[] }
  database: InfraItem[]
  services: InfraService[]
  variables: InfraVariable[]
}

export interface PipelineTrigger { kind: 'push' | 'pull_request' | 'schedule' | 'manual' | 'release' | 'other'; label: string; detail?: string; line: number }
export interface PipelineStep { name?: string; uses?: string; run?: string; line: number; scripts: string[]; secrets: string[] }
export interface PipelineJob { id: string; name: string; runsOn: string[]; timeoutMinutes?: number; needs: string[]; matrix: boolean; steps: PipelineStep[]; line: number }
export interface PipelineWorkflow { file: string; name: string; triggers: PipelineTrigger[]; jobs: PipelineJob[]; readable: boolean }
export interface PipelineScript { name: string; command: string; runBy: { file: string; job: string; step: number }[] }
export interface PipelineSchedule { source: 'workflow' | 'vercel' | 'wrangler'; file: string; cron: string; label: string; target?: string; line: number }
/** What workflow files, package scripts and schedule settings say about how the app is built and checked. It says nothing about whether a run passed. */
export interface Pipeline { workflows: PipelineWorkflow[]; scripts: PipelineScript[]; schedules: PipelineSchedule[]; unreadFiles: string[] }

export interface ProjectFacts {
  reviewEvidenceVersion?: 1
  stack?: StackDetection[]
  infrastructure?: Infrastructure
  pipeline?: Pipeline
  features: Feature[]
  models: Model[]
  declaredRelations: Relation[]
  possibleRelations: Relation[]
  diagnostics: Diagnostic[]
  pages: Page[]
  symbolHashes: Record<string, string>
  schemaFiles?: string[]
  /** Files that passed every skip rule but no reader parsed. Names only. */
  unparsedFiles?: string[]
}
