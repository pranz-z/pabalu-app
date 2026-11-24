import { z } from 'zod'

const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|(?:sk|rk)_(?:test|live)_[A-Za-z0-9]{12,}|npm_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{12,})\b|\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|https?):\/\/[^\s/:]+:[^\s/@]+@|\bBearer\s+[A-Za-z0-9_.-]{12,}|\b(?:password|passwd|secret|token|api[_ -]?key|database[_ -]?url)["']?\s*[:=]\s*["']?[^\s"'<>]{4,}/i

export function safeText(value: string) {
  return !secret.test(value) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
}

export const prose = z.string().trim().min(1).max(2000).refine(safeText)
export const symbol = z.string().min(1).max(1024).refine(safeText)
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const id = z.uuid()
export const decisionInput = z.strictObject({
  choice: prose, summary: prose, reason: prose,
  alternatives: prose.optional(), tradeoff: prose.optional(),
  symbols: z.array(symbol).min(1).max(30),
})
export const decisionRecord = decisionInput.extend({
  id, author: z.enum(['agent', 'human']),
  hashes: z.record(symbol, digest),
}).strict().refine(value => value.symbols.length === new Set(value.symbols).size &&
  value.symbols.length === Object.keys(value.hashes).length && value.symbols.every(key => Object.hasOwn(value.hashes, key)))
export type DecisionInput = z.infer<typeof decisionInput>
export type DecisionRecord = z.infer<typeof decisionRecord>
export type DecisionLabel = 'AI, at the time' | 'AI, reconstructed' | 'Confirmed' | 'Human' | 'Outdated'
export type Decision = DecisionInput & { id: string; version: string; label: DecisionLabel }

export const position = z.strictObject({ x: z.number().min(-100000).max(100000), y: z.number().min(-100000).max(100000) })
export const layoutMove = z.strictObject({ graph: symbol, node: symbol, position })
export type Position = z.infer<typeof position>
export type Layout = Record<string, Record<string, Position>>

const label = z.string().trim().min(1).max(80).refine(safeText)
export const labelInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('group'), tables: z.array(symbol).min(1).max(200), name: label }),
  z.strictObject({ kind: z.literal('area'), area: symbol, name: label }),
  z.strictObject({ kind: z.literal('move'), route: symbol, area: symbol }),
])
export type LabelInput = z.infer<typeof labelInput>
const labelAuthor = z.enum(['agent', 'human'])
export const savedLabels = z.strictObject({
  groups: z.array(z.strictObject({ tables: z.array(symbol).min(1).max(200), name: label, author: labelAuthor })).max(500).catch([]),
  areas: z.record(symbol, z.strictObject({ name: label, author: labelAuthor })).catch({}),
  moves: z.record(symbol, z.strictObject({ area: symbol, author: labelAuthor })).catch({}),
})
