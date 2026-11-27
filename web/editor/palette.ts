import { operation as operationSchema, type Operation } from '../../src/changes/operations.js'

export type EditorView = 'database' | 'area' | 'infrastructure' | 'pipeline' | 'feature' | 'flow' | 'structure'
export interface BoxRef { id: string; kind: 'table' | 'field' | 'page' | 'service' | 'script' | 'step' | 'area' | 'file' | 'note'; name: string; route?: string; file?: string; planned: boolean; changeId?: string
  /** For a step: the feature it belongs to, and whether it is the entry step, which cannot be removed. */
  feature?: string; entry?: boolean
  /** Drawn from an AI-read fact. Nothing can be planned on it, only a note from the inspector. */
  ai?: boolean }

export const aiPlanRefusal = 'Plans need code Pabalu reads. Add a note instead.'
/** Why an edit touching these boxes is refused, or undefined when none of them is AI-read. */
export function aiRefusal(boxes: (BoxRef | undefined)[]): string | undefined {
  return boxes.some(box => box?.ai) ? aiPlanRefusal : undefined
}
export type PaletteId = 'table' | 'field' | 'page' | 'outside-call' | 'service' | 'script' | 'ci-step' | 'note' | 'relation' | 'link' | 'step' | 'shared-file'
export interface PaletteItem { id: PaletteId; label: string; kind: 'shape' | 'connector'; onto?: BoxRef['kind'][] }

/** The editor works on these four diagrams; the System one only inside an open area. */
export function editorView(view: string, openArea: string, inPage = false): EditorView | undefined {
  if (view === 'database') return 'database'
  if (view === 'map' && inPage) return 'flow'
  if (view === 'structure') return 'structure'
  if (view === 'map' && openArea) return 'area'
  if (view === 'infrastructure') return 'infrastructure'
  if (view === 'pipeline') return 'pipeline'
  if (view === 'feature') return 'feature'
  return undefined
}

const shape = (id: PaletteId, label: string, onto?: BoxRef['kind'][]): PaletteItem => ({ id, label, kind: 'shape', ...(onto && { onto }) })
const connector = (id: PaletteId, label: string): PaletteItem => ({ id, label, kind: 'connector' })

export function paletteFor(view: EditorView): PaletteItem[] {
  switch (view) {
    case 'database': return [shape('table', 'Table'), shape('field', 'Field', ['table']), shape('note', 'Note', ['table']), connector('relation', 'Relation')]
    case 'area': return [shape('page', 'Page'), shape('table', 'Table'), shape('outside-call', 'Outside call', ['page']), shape('note', 'Note', ['page']), connector('link', 'Shows or saves')]
    case 'infrastructure': return [shape('service', 'Service')]
    case 'pipeline': return [shape('script', 'Script'), shape('ci-step', 'CI step', ['script'])]
    case 'flow': return [shape('outside-call', 'Outside call', ['page']), shape('table', 'Table'), shape('note', 'Note', ['page']), connector('link', 'Shows or saves')]
    case 'structure': return [shape('shared-file', 'Shared file', ['area']), shape('note', 'Note', ['area'])]
    case 'feature': return [shape('step', 'Step', ['step']), shape('note', 'Note', ['step']), connector('link', 'Reconnect step')]
  }
}

const valid = (candidate: unknown): Operation | undefined => {
  const parsed = operationSchema.safeParse(candidate)
  return parsed.success ? parsed.data : undefined
}

/** The planned change a dropped shape stands for, or nothing when the name or the box it was dropped on does not fit. */
export function shapeOperation(item: PaletteId, input: { name: string; onto?: BoxRef; type?: string; text?: string; route?: string }): Operation | undefined {
  const { name, onto } = input
  switch (item) {
    case 'table': return valid({ kind: 'add_table', table: name })
    case 'field': return onto?.kind === 'table' ? valid({ kind: 'add_field', table: onto.name, field: name, type: input.type ?? 'String', optional: false, list: false }) : undefined
    case 'page': return valid({ kind: 'add_page', route: name })
    case 'outside-call': return onto?.kind === 'page' && onto.route ? valid({ kind: 'add_outside_call', route: onto.route, service: name }) : undefined
    case 'service': return valid({ kind: 'add_service', name })
    case 'script': return valid({ kind: 'add_script', name })
    case 'ci-step': return onto?.kind === 'script' ? valid({ kind: 'add_ci_step', script: onto.name }) : undefined
    case 'shared-file': return onto?.kind === 'area' && input.route ? valid({ kind: 'add_shared_file', route: input.route, file: name }) : undefined
    case 'step': return onto?.kind === 'step' && onto.feature && !onto.planned ? valid({ kind: 'add_step', feature: onto.feature, after: onto.id, text: name }) : undefined
    case 'note': {
      const text = input.text ?? name
      // A note on a box that is itself only planned points at that plan.
      if (onto?.planned && onto.changeId) return valid({ kind: 'note', target: { kind: 'plan', id: onto.changeId }, text })
      if (onto?.kind === 'area') return valid({ kind: 'note', target: { kind: 'group', id: onto.id }, text })
      if (onto?.kind === 'step' && onto.feature) return valid({ kind: 'note', target: { kind: 'step', id: onto.id, feature: onto.feature }, text })
      if (onto?.kind === 'table') return valid({ kind: 'note', target: { kind: 'model', id: onto.name }, text })
      if (onto?.kind === 'page' && onto.file) return valid({ kind: 'note', target: { kind: 'page', id: onto.file }, text })
      return undefined
    }
    default: return undefined
  }
}

/** The planned change a line drawn between two boxes stands for. */
export function connectorOperation(view: EditorView, source: BoxRef, target: BoxRef, input: { use?: 'shows' | 'saves' | 'shows_and_saves'; field?: string; previous?: string }): Operation | undefined {
  if (view === 'feature') return source.kind === 'step' && target.kind === 'step' && source.feature && source.feature === target.feature && !source.planned && !target.planned && input.previous
    ? valid({ kind: 'reconnect_step', feature: source.feature, from: source.id, previous: input.previous, to: target.id }) : undefined
  if (view === 'database' && source.kind === 'table' && target.kind === 'table' && input.field) return valid({ kind: 'add_relation', table: source.name, field: input.field, to: target.name })
  if ((view === 'area' || view === 'flow') && source.kind === 'page' && source.route && target.kind === 'table') return valid({ kind: 'connect_page', route: source.route, table: target.name, use: input.use ?? 'shows' })
  return undefined
}

/** A copy of a name that is not taken yet: `Class` becomes `Class2`. */
export function freeName(base: string, taken: ReadonlySet<string>) {
  if (!taken.has(base)) return base
  let number = 2
  while (taken.has(base + number)) number++
  return base + number
}
