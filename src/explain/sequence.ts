import type { AiMark, Feature } from '../shared/index.js'
import { branchCondition, featureName, flowFacts, guardFor, stopConsequence, stopDetail } from './index.js'

/** Past this many shared files, the rest share one column. */
export const sequenceFileLimit = 6

export type LifelineKind = 'person' | 'entry' | 'file' | 'files' | 'database' | 'outside' | 'unknown'
export interface Lifeline { id: string; kind: LifelineKind; label: string; path?: string }
interface Anchor { /** The flow step this item comes from, for "add a step after this". '' when the feature has no steps. */ stepId: string; file?: string; line?: number
  /** Set when the item comes from an AI-read fact. */
  ai?: AiMark }
export interface SequenceMessage extends Anchor { type: 'message'; from: string; to: string; text: string; may: boolean; count: number }
export interface SequenceNote extends Anchor { type: 'note'; on: string; text: string }
export interface FeatureSequence {
  id: string; name: string; lifelines: Lifeline[]; items: (SequenceMessage | SequenceNote)[]
  unknowns: number; otherChecks: number; order: 'code'
}

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const outsideText = (reason: string) => reason.replace(/^Uses /, '').replace(/, which Pabalu doesn't follow.*$/, '')

/** Who does what, in code order, only where something crosses between files, the database or the outside. */
export function featureSequence(feature: Feature): FeatureSequence {
  const files: string[] = []
  const used = new Set<string>(['person', 'entry'])
  const lifeline = (file: string) => {
    if (file === feature.file) return 'entry'
    if (!files.includes(file)) files.push(file)
    const id = files.indexOf(file) < sequenceFileLimit ? 'file:' + file : 'files'
    used.add(id)
    return id
  }
  const items: FeatureSequence['items'] = []
  const message = (from: string, to: string, text: string, anchor: Anchor, may = false) => {
    used.add(from); used.add(to)
    const last = items.at(-1)
    if (last?.type === 'message' && last.from === from && last.to === to && last.text === text) { last.count++; return }
    items.push({ type: 'message', from, to, text, may, count: 1, ...anchor })
  }
  const first = feature.nodes[0]?.id ?? ''
  const start = feature.kind ? 'opens ' + feature.route : feature.method && feature.route ? 'sends ' + feature.method + ' ' + feature.route : 'submits ' + featureName(feature)
  message('person', 'entry', start, { stepId: first, file: feature.file, line: feature.line })

  const facts = flowFacts(feature)
  const stack = [feature.file]
  const marks: number[] = []
  let otherChecks = 0
  for (const node of feature.nodes) {
    if (node.kind === 'external' && node.call?.plumbing) { marks.push(items.length); continue }
    const anchor = { stepId: node.id, file: node.file, line: node.line }
    const depth = stack.indexOf(node.file)
    if (depth >= 0) stack.length = depth + 1 // back in a file that is already on the way: a return, not a call
    else {
      const from = lifeline(stack.at(-1)!)
      stack.push(node.file)
      message(from, lifeline(node.file), node.kind === 'external' && node.call?.name ? 'calls ' + node.call.name : 'goes into ' + base(node.file), anchor)
    }
    const here = lifeline(node.file)
    if ((node.kind === 'read' || node.kind === 'write') && node.model) {
      const text = node.kind === 'read' ? 'reads ' + node.model : node.via ? 'may save ' + node.model : node.attempt ? 'tries to save ' + node.model : 'saves ' + node.model
      message(here, 'database', text, anchor, node.kind === 'write' && !!node.via)
    } else if (node.kind === 'unknown') {
      message(here, 'unknown', node.text, anchor)
    } else if (node.kind === 'stop') {
      const text = /^(?:permanentRedirect|redirect)\(/.test(node.text) ? stopDetail(node) === node.text ? 'redirects' : 'redirects to ' + stopDetail(node)
        : node.text.startsWith('notFound(') ? 'returns not found' : node.text.startsWith('forbidden(') ? 'denies access'
          : node.text.startsWith('unauthorized(') ? 'requires sign-in' : undefined
      if (text) message(here, 'person', text, anchor)
    } else if (node.kind === 'check') {
      const guard = guardFor(feature, node, facts)
      if (guard) {
        const when = branchCondition(node, guard.when) ?? node.text + ' is ' + guard.when
        items.push({ type: 'note', on: here, text: 'stops if ' + when + ': ' + stopConsequence(feature, guard.stop), ...anchor })
      } else otherChecks++
    }
    marks.push(items.length)
  }

  // An outside effect goes after the last step in its file at or before its line, or at the end.
  const inserts = new Map<number, SequenceMessage[]>()
  for (const site of feature.outside ?? []) {
    let at = -1
    feature.nodes.forEach((node, index) => { if (node.file === site.file && node.line <= site.line) at = index })
    const position = at < 0 ? items.length : marks[at]
    const from = site.file === feature.file ? 'entry' : files.includes(site.file) && used.has(lifeline(site.file)) ? lifeline(site.file) : 'entry'
    used.add(from); used.add('outside')
    const anchor = at < 0 ? { stepId: feature.nodes.at(-1)?.id ?? '', file: site.file, line: site.line } : { stepId: feature.nodes[at].id, file: site.file, line: site.line }
    inserts.set(position, [...(inserts.get(position) ?? []), { type: 'message', from, to: 'outside', text: 'calls ' + outsideText(site.reason), may: false, count: 1, ...anchor }])
  }
  for (const position of [...inserts.keys()].sort((a, b) => b - a)) items.splice(position, 0, ...inserts.get(position)!)
  message('entry', 'person', 'responds', { stepId: feature.nodes.at(-1)?.id ?? '', file: feature.file, line: feature.line })

  const all: Lifeline[] = [
    { id: 'person', kind: 'person', label: 'Person' }, { id: 'entry', kind: 'entry', label: base(feature.file), path: feature.file },
    ...files.slice(0, sequenceFileLimit).filter(file => used.has('file:' + file)).map(file => ({ id: 'file:' + file, kind: 'file' as const, label: base(file), path: file })),
    ...(used.has('files') ? [{ id: 'files', kind: 'files' as const, label: 'Other files' }] : []),
    ...(used.has('database') ? [{ id: 'database', kind: 'database' as const, label: 'Database' }] : []),
    ...(used.has('outside') ? [{ id: 'outside', kind: 'outside' as const, label: 'Outside' }] : []),
    ...(used.has('unknown') ? [{ id: 'unknown', kind: 'unknown' as const, label: 'Unknown' }] : []),
  ]
  // Every item of an AI-read feature, and every item that comes from an AI-read step, carries its mark.
  const aiMarks = new Map(feature.nodes.flatMap(node => node.ai ? [[node.id, node.ai] as const] : []))
  const marked = items.map(item => { const ai = feature.ai ?? aiMarks.get(item.stepId); return ai ? { ...item, ai } : item })
  return { id: feature.id, name: featureName(feature), lifelines: all, items: marked, unknowns: feature.unknowns.length, otherChecks, order: 'code' }
}
