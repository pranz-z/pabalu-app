export interface Location {
  file: string
  line: number
}

export interface Diagnostic extends Location {
  message: string
}

export interface Unknown extends Location {
  reason: string
}

export interface Trigger extends Location {
  kind: 'action' | 'formAction' | 'event' | 'call' | 'fetch'
}

export interface Write {
  model: string
  op: string
  conditional: boolean
}

export interface FlowNode extends Location {
  id: string
  kind: 'entry' | 'check' | 'stop' | 'read' | 'write' | 'transaction' | 'external' | 'unknown'
  text: string
  comments?: string[]
  model?: string
  op?: string
}

export interface FlowEdge {
  from: string
  to: string
  label?: string
}

export interface Feature extends Location {
  id: string
  name: string
  triggers: Trigger[]
  reads: string[]
  writes: Write[]
  nodes: FlowNode[]
  edges: FlowEdge[]
  unknowns: Unknown[]
}

export interface Field extends Location {
  name: string
  type: string
  optional: boolean
  list: boolean
  default?: string
  mappedName?: string
}

export interface Model extends Location {
  name: string
  kind: 'model' | 'view' | 'type'
  fields: Field[]
  mappedName?: string
}

export interface Relation extends Location {
  from: string
  field: string
  to: string
}

export interface Page extends Location {
  route: string
  featureIds: string[]
}

export interface ProjectFacts {
  features: Feature[]
  models: Model[]
  declaredRelations: Relation[]
  possibleRelations: Relation[]
  diagnostics: Diagnostic[]
  pages: Page[]
  symbolHashes: Record<string, string>
}
