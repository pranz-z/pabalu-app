import type { FeatureSequence } from '../src/explain/sequence.js'

export interface SequenceRow {
  index: number; y: number; type: 'message' | 'note'; fromX: number; toX: number; text: string; may: boolean; stepId: string
  /** Reads are blue and saves orange, as in the other diagrams. */
  tone: 'shows' | 'saves' | 'plain'
}
export interface SequenceFrame { width: number; height: number; columns: { id: string; label: string; x: number }[]; rows: SequenceRow[] }

const left = 90, gap = 150, top = 90, step = 46

/** Plain coordinates for the sequence: lifelines in columns, items in rows. */
export function sequenceLayout(sequence: FeatureSequence): SequenceFrame {
  const columns = sequence.lifelines.map((lifeline, index) => ({ id: lifeline.id, label: lifeline.label, x: left + index * gap }))
  const x = (id: string) => columns.find(column => column.id === id)?.x ?? left
  const rows = sequence.items.map((item, index): SequenceRow => {
    const text = item.type === 'message' && item.count > 1 ? item.text + ' \u00d7' + item.count : item.text
    const tone = item.type === 'message' && /^reads /.test(item.text) ? 'shows' : item.type === 'message' && /save /.test(item.text) ? 'saves' : 'plain'
    return item.type === 'note'
      ? { index, y: top + index * step, type: 'note', fromX: x(item.on), toX: x(item.on), text, may: false, stepId: item.stepId, tone }
      : { index, y: top + index * step, type: 'message', fromX: x(item.from), toX: x(item.to), text, may: item.may, stepId: item.stepId, tone }
  })
  return {
    columns, rows,
    width: left + Math.max(0, columns.length - 1) * gap + left,
    height: top + Math.max(0, rows.length - 1) * step + top,
  }
}
