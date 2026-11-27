import { randomUUID } from 'node:crypto'
import { normalizeCitedPath } from '../engine/project/files.js'
import { aiFactInput, type AiCitation, type AiEdge, type AiFact, type AiFactInput, type AiFactView, type AiNode, type AiRejection } from '../shared/ai.js'
import type { Feature, ProjectFacts } from '../shared/index.js'
import { hash } from '../store/files.js'
import { safeText } from '../store/records.js'

export const storedLimit = 2000
export const duplicate = 'the parser already reads this'

export interface CheckContext {
  /** Parser facts only. */
  facts: ProjectFacts
  /** Files every skip rule allowed: the scan's sources and its unparsed files. */
  citable: Set<string>
  /** Stored facts with their states. */
  existing: AiFactView[]
  read(file: string): Promise<string | undefined>
  client: string
  now: string
}

class Rejected extends Error {
  constructor(message: string, readonly citation?: number) { super(message) }
}

const drawn = (view: AiFactView) => view.state === 'checked' || view.state === 'outdated'
/** Reads each file once per check, so a rescan never sees stale lines. */
export function linesReader(read: CheckContext['read']) {
  const cache = new Map<string, Promise<string[] | undefined>>()
  return (file: string) => {
    let lines = cache.get(file)
    if (!lines) cache.set(file, lines = read(file).then(text => text?.replace(/\r\n?/g, '\n').split('\n')))
    return lines
  }
}
type Lines = ReturnType<typeof linesReader>

const squash = (text: string) => text.replace(/\r/g, '').replace(/\s+/g, ' ').trim()
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Why a citation fails, or undefined when the cited code exists and says what was quoted. */
export async function citationProblem(citation: AiCitation, ctx: { citable: Set<string>; lines: Lines }): Promise<string | undefined> {
  const file = normalizeCitedPath(citation.file)
  if (!file || !ctx.citable.has(file)) return citation.file + ' is not in the project, or Pabalu does not read it'
  const lines = await ctx.lines(file)
  if (!lines) return file + ' is not a readable text file'
  const end = citation.endLine ?? citation.line
  if (end > lines.length) return 'line ' + end + ' is past the end of ' + file + ' (' + lines.length + ' lines)'
  const range = lines.slice(citation.line - 1, end).join('\n')
  if (!squash(range).includes(squash(citation.quote))) return 'the quote does not match ' + file + ':' + citation.line
  if (citation.symbol && !new RegExp('(^|[^A-Za-z0-9_$])' + escape(citation.symbol) + '([^A-Za-z0-9_$]|$)').test(range)) {
    return 'the symbol ' + citation.symbol + ' is not at ' + file + ':' + citation.line
  }
}

/** A hash of the cited code, in citation order. It changes when that code changes. */
export async function codeHashOf(citations: AiCitation[], lines: Lines): Promise<string> {
  const ranges = await Promise.all(citations.map(async citation => {
    const file = normalizeCitedPath(citation.file) ?? citation.file
    const text = await lines(file)
    return [file, citation.line, text?.slice(citation.line - 1, citation.endLine ?? citation.line) ?? null]
  }))
  return hash(ranges)
}

/** Every citation in a fact, including those of its steps and fields. */
export function citationsOf(fact: AiFactInput): AiCitation[] {
  const nodes = 'nodes' in fact ? fact.nodes ?? [] : []
  const fields = fact.kind === 'model' ? fact.fields : []
  const own = 'citations' in fact ? fact.citations : []
  return [...own, ...nodes.flatMap(node => node.citations), ...fields.flatMap(field => field.citations)]
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(strings)
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => [key, ...strings(item)])
  return []
}

function schemaProblem(item: unknown, issues: { path: PropertyKey[]; message: string }[]) {
  if (strings(item).some(text => !safeText(text))) return 'a text field looks like a secret or contains control characters'
  const issue = issues[0]
  return 'invalid fact' + (issue?.path.length ? ' at ' + issue.path.join('.') : '') + ': ' + (issue?.message ?? 'unreadable')
}

/** Checks each fact on its own: one bad fact never blocks the rest. Nothing here is trusted to be true, only cited. */
export async function checkAiFacts(input: unknown[], ctx: CheckContext): Promise<{ accepted: AiFact[]; rejected: AiRejection[] }> {
  const lines = linesReader(ctx.read)
  const accepted: AiFact[] = []
  const rejected: AiRejection[] = []
  const live = ctx.existing.filter(drawn).map(view => view.fact)
  const parserSteps = new Set(ctx.facts.features.flatMap(feature => feature.nodes
    .filter(node => node.kind !== 'unknown').map(node => node.file + ':' + node.line)))

  const aiFeatures = () => [...live, ...accepted].filter(fact => fact.kind === 'feature').map(fact => 'ai:' + fact.id)
  const aiModels = () => [...live, ...accepted].flatMap(fact => fact.kind === 'model' ? [fact.name] : [])
  const parserModel = (name: string) => ctx.facts.models.find(model => same(model.name, name) || (model.mappedName && same(model.mappedName, name)))
  const knownModel = (name: string) => !!parserModel(name) || aiModels().some(model => same(model, name))
  const filled = () => [...live, ...accepted].flatMap(fact => fact.kind === 'fill' ? [fact.unknown] : [])

  function steps(nodes: AiNode[], edges: AiEdge[], parent?: Feature) {
    const keys = new Set(nodes.map(node => node.key))
    if (keys.size !== nodes.length) throw new Rejected('two steps share a key')
    for (const node of nodes) {
      const first = node.citations[0]
      if (parserSteps.has((normalizeCitedPath(first.file) ?? first.file) + ':' + first.line)) throw new Rejected(duplicate + ': ' + first.file + ':' + first.line)
      if (node.model && !knownModel(node.model)) throw new Rejected('the table ' + node.model + ' is not in the project or this batch')
    }
    const parserIds = new Set(parent?.nodes.map(node => node.id))
    for (const edge of edges) {
      const ends = [edge.from, edge.to]
      if (ends.some(end => !keys.has(end) && !parserIds.has(end))) throw new Rejected('a line ends at a step that does not exist: ' + ends.join(' -> '))
      if (ends.every(end => parserIds.has(end) && !keys.has(end))) throw new Rejected('a line cannot join two parser steps')
    }
  }

  function references(fact: AiFactInput) {
    switch (fact.kind) {
      case 'feature': return steps(fact.nodes, fact.edges)
      case 'node': {
        const parent = ctx.facts.features.find(feature => feature.id === fact.feature)
        if (!parent && !aiFeatures().includes(fact.feature)) throw new Rejected('there is no feature ' + fact.feature)
        return steps(fact.nodes, fact.edges, parent)
      }
      case 'fill': {
        const target = fact.unknown
        const owner = ctx.facts.features.find(feature => [...feature.unknowns, ...(feature.outside ?? [])].some(item =>
          item.file === target.file && item.line === target.line && item.reason === target.reason))
        if (!owner) throw new Rejected('there is no such unknown at ' + target.file + ':' + target.line + ' in the current scan')
        if (filled().some(item => item.file === target.file && item.line === target.line && item.reason === target.reason)) {
          throw new Rejected('this unknown already has a fill; remove it first')
        }
        return steps(fact.nodes ?? [], fact.edges ?? [], owner)
      }
      case 'model':
        if (parserModel(fact.name)) throw new Rejected(duplicate + ': the table ' + fact.name)
        if (aiModels().some(model => same(model, fact.name))) throw new Rejected('the table ' + fact.name + ' already has an AI fact')
        return
      case 'field': {
        if (!knownModel(fact.model)) throw new Rejected('the table ' + fact.model + ' is not in the project or this batch')
        if (parserModel(fact.model)?.fields.some(field => same(field.name, fact.name))) throw new Rejected(duplicate + ': ' + fact.model + '.' + fact.name)
        return
      }
      case 'relation':
        for (const name of [fact.from, fact.to]) if (!knownModel(name)) throw new Rejected('the table ' + name + ' is not in the project or this batch')
        if (ctx.facts.declaredRelations.some(item => same(item.from, fact.from) && same(item.field, fact.field) && same(item.to, fact.to))) {
          throw new Rejected(duplicate + ': ' + fact.from + '.' + fact.field)
        }
        return
      case 'page': {
        if (ctx.facts.pages.some(page => page.route === fact.route)) throw new Rejected(duplicate + ': the page ' + fact.route)
        const ids = new Set([...ctx.facts.features.map(feature => feature.id), ...aiFeatures()])
        const missing = fact.features.find(id => !ids.has(id))
        if (missing) throw new Rejected('there is no feature ' + missing)
      }
    }
  }

  for (const [index, item] of input.entries()) {
    try {
      if (live.length + accepted.length >= storedLimit) throw new Rejected('the project already has ' + storedLimit + ' AI facts; remove some first')
      const parsed = aiFactInput.safeParse(item)
      if (!parsed.success) throw new Rejected(schemaProblem(item, parsed.error.issues))
      const fact = parsed.data
      const all = citationsOf(fact)
      for (const [at, citation] of all.entries()) {
        const problem = await citationProblem(citation, { citable: ctx.citable, lines })
        if (problem) throw new Rejected(problem, at)
        citation.file = normalizeCitedPath(citation.file)!
      }
      references(fact)
      accepted.push({ ...fact, id: randomUUID(), client: ctx.client, createdAt: ctx.now, codeHash: await codeHashOf(all, lines) })
    } catch (error) {
      if (!(error instanceof Rejected)) throw error
      rejected.push({ index, reason: error.message, ...(error.citation !== undefined && { citation: error.citation }) })
    }
  }
  return { accepted, rejected }
}
