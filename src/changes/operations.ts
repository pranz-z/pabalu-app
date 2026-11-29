import { z } from 'zod'
import { digest, id, prose, safeText, symbol } from '../store/records.js'

const name = z.string().min(1).max(128).regex(/^[A-Za-z_][A-Za-z_0-9]*$/)
const table = { table: name }
const field = { ...table, field: name }
const relation = { ...table, field: name }
const flow = { feature: symbol }
const service = z.string().trim().min(1).max(60).regex(/^[\w@./ -]+$/).refine(safeText)
const sourcePath = z.string().min(1).max(200).refine(value => /^[^/\\:][^\\:]*\.(?:ts|tsx|js|jsx|mts|mjs)$/.test(value) && !value.split('/').includes('..') && safeText(value))
const scriptName = z.string().min(1).max(60).regex(/^[A-Za-z0-9:_.-]+$/).refine(safeText)
const route = symbol.refine(value => value.startsWith('/') && !/\s/.test(value) && !value.split('/').includes('..'))
export const noteTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('feature'), id: symbol }),
  z.strictObject({ kind: z.literal('step'), id: symbol, feature: symbol }),
  z.strictObject({ kind: z.literal('model'), id: name }),
  z.strictObject({ kind: z.literal('page'), id: symbol }),
  z.strictObject({ kind: z.literal('group'), id: symbol }),
  z.strictObject({ kind: z.literal('plan'), id }),
  z.strictObject({ kind: z.literal('ai_fact'), id }),
])
export const operation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add_table'), ...table }),
  z.strictObject({ kind: z.literal('remove_table'), ...table }),
  z.strictObject({ kind: z.literal('rename_table'), ...table, to: name }),
  z.strictObject({ kind: z.literal('add_field'), ...field, type: name,
    optional: z.boolean(), list: z.boolean(), default: prose.optional() }),
  z.strictObject({ kind: z.literal('remove_field'), ...field }),
  z.strictObject({ kind: z.literal('rename_field'), ...field, to: name }),
  z.strictObject({ kind: z.literal('add_relation'), ...relation, to: name }),
  z.strictObject({ kind: z.literal('remove_relation'), ...relation }),
  z.strictObject({ kind: z.literal('rename_relation'), ...relation, to: name }),
  z.strictObject({ kind: z.literal('add_step'), ...flow, after: symbol.optional(), text: prose }),
  z.strictObject({ kind: z.literal('remove_step'), ...flow, step: symbol }),
  z.strictObject({ kind: z.literal('reconnect_step'), ...flow, from: symbol, previous: symbol, to: symbol }),
  z.strictObject({ kind: z.literal('add_page'), route }),
  z.strictObject({ kind: z.literal('connect_page'), route, ...table, use: z.enum(['shows', 'saves', 'shows_and_saves']) }),
  z.strictObject({ kind: z.literal('add_outside_call'), route, service }),
  z.strictObject({ kind: z.literal('add_shared_file'), route, file: sourcePath }),
  z.strictObject({ kind: z.literal('add_service'), name: service }),
  z.strictObject({ kind: z.literal('add_script'), name: scriptName }),
  z.strictObject({ kind: z.literal('add_ci_step'), script: scriptName }),
  z.strictObject({ kind: z.literal('note'), target: noteTarget, text: prose }),
]).refine(value => (value.kind !== 'add_field' || !value.list || !value.optional) &&
  (value.kind !== 'rename_table' || value.table !== value.to) &&
  (value.kind !== 'rename_field' && value.kind !== 'rename_relation' || value.field !== value.to) &&
  (value.kind !== 'reconnect_step' || (value.previous !== value.to && value.from !== value.to)))
export const changeRecord = z.strictObject({
  id, author: z.enum(['agent', 'human']), operation, baseHash: digest, createdAt: z.iso.datetime().optional(),
  basis: z.strictObject({
    before: z.string().max(4000).refine(safeText),
    after: z.string().max(4000).refine(safeText),
    location: z.strictObject({ file: symbol.refine(value => !/^[\\/]|:|\\|(?:^|\/)\.\.(?:\/|$)/.test(value)),
      line: z.number().int().positive() }),
  }),
})
export type Operation = z.infer<typeof operation>
export type NoteTarget = z.infer<typeof noteTarget>
export type ChangeRecord = z.infer<typeof changeRecord>
export type ChangeState = 'proposed' | 'draft' | 'ready' | 'pending' | 'matches_code' | 'needs_human_check' | 'conflict' | 'done'
export interface Change extends ChangeRecord {
  version: string
  state: ChangeState
  ready: boolean
  approved: boolean
  before: string
  after: string
  location?: { file: string; line: number }
  detail?: string
  /** A person set this change to done. The code may or may not show it. */
  markedByHand?: boolean
}
