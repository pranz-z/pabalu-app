import { citationProblem, citationsOf, codeHashOf, linesReader, structureProblem } from './check.js'
import type { AiFact, AiFactView } from '../shared/ai.js'
import type { ProjectFacts } from '../shared/index.js'

export const outdatedReason = 'code changed since your agent read it'
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** What each stored fact is now: retired by the parser, broken, outdated or still as checked. Never stored. */
export async function aiFactStates(facts: ProjectFacts, citable: Set<string>, stored: AiFact[],
  read: (file: string) => Promise<string | undefined>): Promise<AiFactView[]> {
  const lines = linesReader(read)
  const parserSteps = new Set(facts.features.flatMap(feature => feature.nodes
    .filter(node => node.kind !== 'unknown').map(node => node.file + ':' + node.line)))
  const parserModel = (name: string) => facts.models.find(model => same(model.name, name) || (model.mappedName && same(model.mappedName, name)))
  const aiModels = stored.flatMap(fact => fact.kind === 'model' ? [fact.name] : [])
  const aiFeatures = new Set(stored.flatMap(fact => fact.kind === 'feature' ? ['ai:' + fact.id] : []))
  const unknownAt = (target: { file: string; line: number; reason: string }) => facts.features.some(feature =>
    [...feature.unknowns, ...(feature.outside ?? [])].some(item => item.file === target.file && item.line === target.line && item.reason === target.reason))

  function retired(fact: AiFact) {
    const nodes = 'nodes' in fact ? fact.nodes ?? [] : []
    if (nodes.some(node => parserSteps.has(node.citations[0].file + ':' + node.citations[0].line))) return true
    switch (fact.kind) {
      case 'feature': return facts.features.some(feature => feature.file === fact.citations[0].file && feature.line === fact.citations[0].line)
      case 'fill': return !unknownAt(fact.unknown) && parserSteps.has(fact.unknown.file + ':' + fact.unknown.line)
      case 'model': return !!parserModel(fact.name)
      case 'field': return !!parserModel(fact.model)?.fields.some(field => same(field.name, fact.name))
      case 'relation': return facts.declaredRelations.some(item => same(item.from, fact.from) && same(item.field, fact.field) && same(item.to, fact.to))
      case 'page': return facts.pages.some(page => page.route === fact.route)
      default: return false
    }
  }

  function missing(fact: AiFact): string | undefined {
    if (fact.kind === 'fill' && !unknownAt(fact.unknown)) return 'the unknown at ' + fact.unknown.file + ':' + fact.unknown.line + ' is no longer in the scan'
    if (fact.kind === 'node' && !facts.features.some(feature => feature.id === fact.feature) && !aiFeatures.has(fact.feature)) {
      return 'the feature ' + fact.feature + ' is no longer in the scan'
    }
    const known = (name: string) => !!parserModel(name) || aiModels.some(model => same(model, name))
    const tables = [...('nodes' in fact ? fact.nodes ?? [] : []).flatMap(node => node.model ? [node.model] : []),
      ...(fact.kind === 'field' ? [fact.model] : []), ...(fact.kind === 'relation' ? [fact.from, fact.to] : [])]
    const gone = tables.find(name => !known(name))
    if (gone) return 'the table ' + gone + ' is no longer in the scan'
  }

  const views: AiFactView[] = []
  const drawn = () => views.filter(view => view.state === 'checked' || view.state === 'outdated').map(view => view.fact)
  for (const fact of stored) {
    if (retired(fact)) { views.push({ fact, state: 'retired', reason: 'the parser now reads this code' }); continue }
    const citations = citationsOf(fact)
    // The same structural rules as when the fact was added: a hand-edited or cloned file gets no shortcut.
    let problem = missing(fact) ?? structureProblem(fact, facts, drawn())
    for (const citation of citations) problem ??= await citationProblem(citation, { citable, lines })
    if (problem) { views.push({ fact, state: 'broken', reason: problem }); continue }
    views.push(await codeHashOf(citations, lines) === fact.codeHash ? { fact, state: 'checked' } : { fact, state: 'outdated', reason: outdatedReason })
  }
  return views
}
