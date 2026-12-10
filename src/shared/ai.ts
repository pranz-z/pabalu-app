import { z } from 'zod'
import { safeText } from '../store/records.js'

/** Facts the user's own agent says exist. Pabalu checks only that the code they cite exists. */
const text = (max: number) => z.string().trim().min(1).max(max).refine(safeText)
const name = text(200)
const line = z.int().min(1).max(10_000_000)

export const aiCitation = z.strictObject({
  file: text(200), line, endLine: line.optional(), symbol: text(200).optional(),
  // A quote this short would match almost any line, so the check would prove nothing.
  quote: text(200).refine(value => value.replace(/\s/g, '').length >= 8, { message: 'a quote needs at least 8 characters that are not spaces' }),
}).refine(value => value.endLine === undefined || (value.endLine >= value.line && value.endLine - value.line <= 50),
  { message: 'endLine must be at or after line and at most 50 lines past it' })
const citations = z.array(aiCitation).min(1).max(10)

const nodeKind = z.enum(['check', 'stop', 'read', 'write', 'transaction', 'external'])
export const aiNode = z.strictObject({
  key: z.string().regex(/^[a-z0-9_-]{1,40}$/i), kind: nodeKind, text: text(200),
  model: name.optional(), op: text(40).optional(), citations,
})
export const aiEdge = z.strictObject({ from: name, to: name, label: text(80).optional() })
const nodes = z.array(aiNode).max(100)
const edges = z.array(aiEdge).max(200)
const note = text(500).optional()
const field = z.strictObject({ name, type: text(80), optional: z.boolean().optional(), list: z.boolean().optional(), citations })

export const aiFactKinds = ['feature', 'node', 'fill', 'model', 'field', 'relation', 'page'] as const
const shapes = {
  feature: { name, route: name.optional(), method: text(10).optional(), citations, nodes, edges, note },
  node: { feature: text(1024), nodes: nodes.min(1), edges, note },
  fill: { unknown: z.strictObject({ file: text(200), line, reason: text(500), dataReach: z.literal(true).optional(), cause: text(1100).optional() }).transform(({file,line,reason})=>({file,line,reason})), text: text(200), citations,
    nodes: nodes.optional(), edges: edges.optional(), note },
  model: { name, fields: z.array(field).max(200), citations, note },
  field: { model: name, name, type: text(80), optional: z.boolean().optional(), list: z.boolean().optional(), citations, note },
  relation: { from: name, field: name, to: name, citations, note },
  page: { route: name, features: z.array(text(1024)).max(100), citations, note },
}
export const aiFactInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('feature'), ...shapes.feature }),
  z.strictObject({ kind: z.literal('node'), ...shapes.node }),
  z.strictObject({ kind: z.literal('fill'), ...shapes.fill }),
  z.strictObject({ kind: z.literal('model'), ...shapes.model }),
  z.strictObject({ kind: z.literal('field'), ...shapes.field }),
  z.strictObject({ kind: z.literal('relation'), ...shapes.relation }),
  z.strictObject({ kind: z.literal('page'), ...shapes.page }),
])
export const aiBatch = z.array(aiFactInput).min(1).max(50)

const provenance = {
  id: z.uuid(), client: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/),
  createdAt: z.iso.datetime(), codeHash: z.string().regex(/^[a-f0-9]{64}$/),
}
export const aiFact = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('feature'), ...shapes.feature, ...provenance }),
  z.strictObject({ kind: z.literal('node'), ...shapes.node, ...provenance }),
  z.strictObject({ kind: z.literal('fill'), ...shapes.fill, ...provenance }),
  z.strictObject({ kind: z.literal('model'), ...shapes.model, ...provenance }),
  z.strictObject({ kind: z.literal('field'), ...shapes.field, ...provenance }),
  z.strictObject({ kind: z.literal('relation'), ...shapes.relation, ...provenance }),
  z.strictObject({ kind: z.literal('page'), ...shapes.page, ...provenance }),
])

export type AiCitation = z.infer<typeof aiCitation>
export type AiNode = z.infer<typeof aiNode>
export type AiEdge = z.infer<typeof aiEdge>
export type AiFactInput = z.infer<typeof aiFactInput>
export type AiFact = z.infer<typeof aiFact>
export type AiFactState = 'checked' | 'outdated' | 'broken' | 'retired'
export interface AiFactView { fact: AiFact; state: AiFactState; reason?: string }
export interface AiRejection { index: number; reason: string; citation?: number }
export interface AiLoadFailure { file: string; reason: string }
/** Set on every item an AI fact added to a view. Parser facts never carry it. */
export interface AiMark { factId: string; state: 'checked' | 'outdated' }
