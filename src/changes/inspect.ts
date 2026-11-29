import type { AiFactView } from '../shared/ai.js'
import type { Field, Location, ProjectFacts } from '../shared/index.js'
import { hash } from '../store/files.js'
import { normalType } from '../engine/supabase/ast.js'
import { packageName, pageFlow } from '../explain/pageflow.js'
import { featureFiles } from '../explain/structure.js'
import type { NoteTarget, Operation } from './operations.js'

const found = (name: string) => 'Present: ' + name
const absent = (name: string) => 'Absent: ' + name
const location = (site: Location | undefined) => site && { file: site.file, line: site.line }

function defaultTokens(value: string | undefined) {
  return value?.match(/"(?:\\.|[^"\\])*"|[\w.+-]+|[^\s]/g)?.join('\0')
}

function fieldFacts(field: Field | undefined) {
  return field && [field.name, field.type, field.optional, field.list, field.key, field.foreignKey,
    defaultTokens(field.default), field.mappedName, field.file, field.structureHash]
}

function fieldText(field: Pick<Field, 'name' | 'type' | 'optional' | 'list' | 'default'>, sql: boolean) {
  return field.name + ' ' + field.type + (field.list ? '[]' : field.optional ? '?' : '') +
    (field.default === undefined ? '' : sql ? ' default ' + field.default : ' @default(' + field.default + ')')
}

function noteSite(facts: ProjectFacts, target: NoteTarget) {
  switch (target.kind) {
    case 'ai_fact': case 'plan': return undefined
    case 'feature': return facts.features.find(feature => feature.id === target.id)
    case 'model': return facts.models.find(model => model.name === target.id)
    case 'page': return facts.pages.find(page => page.file === target.id)
    case 'step': return facts.features.find(feature => feature.id === target.feature)?.nodes.find(node => node.id === target.id)
    case 'group': {
      const page = facts.pages.find(page => '/' + (page.route.split('/').filter(Boolean)[0] ?? '') === target.id)
      return page ?? facts.features.find(feature => {
        const route = feature.file.match(/^(?:src\/)?app\/((?:(?:\([^/]+\)\/)*)?)([^/]+)\//)?.[2]
        return (route ? '/' + route : 'Other features') === target.id
      })
    }
  }
}

export interface Inspection {
  baseHash: string
  before: string
  after: string
  location?: Location
  valid: boolean
  matches: boolean
  human: boolean
  uncertain?: boolean
  /** What a person should look at, when the check needs one. */
  note?: string
}

/** What ready plans say will exist, so one plan can build on another. */
export interface Planned {
  routes: Set<string>
  tables: Set<string>
  connections: Map<string, Map<string, 'shows' | 'saves' | 'shows_and_saves'>>
  /** Lowercase service names planned as outside calls, by page address. */
  calls: Map<string, Set<string>>
}
export const noPlans = (): Planned => ({ routes: new Set(), tables: new Set(), connections: new Map(), calls: new Map() })

/** A plan names a package exactly, or a scoped package by its last segment. */
const packageMatches = (service: string, name: string) => {
  const wanted = service.trim().toLowerCase(), full = name.toLowerCase()
  return full === wanted || (full.startsWith('@') && full.split('/').at(-1) === wanted)
}

/** A service plan matches what the config and dependencies say. A variable name alone only asks a person. */
function serviceChange(facts: ProjectFacts, op: Extract<Operation, { kind: 'add_service' }>): Inspection {
  const wanted = op.name.trim().toLowerCase()
  const infra = facts.infrastructure
  const items = [...(infra?.hosting ?? []), ...(infra?.database ?? []), ...(infra?.services ?? [])]
  const matches = items.some(item => item.id.toLowerCase() === wanted || item.label.toLowerCase() === wanted || item.label.toLowerCase().startsWith(wanted + ' '))
    || (infra?.services ?? []).some(service => service.packages.some(name => packageMatches(wanted, name)))
  const key = op.name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  const mentioned = !matches && !!key && (infra?.variables ?? []).some(variable => variable.name.includes(key))
  return { ...describe(['add_service', wanted], { file: 'package.json', line: 1 }, op.name + ' is not in the infrastructure', op.name + ' is in the infrastructure', true, matches, mentioned),
    ...(mentioned && { note: "Only a variable name mentions it. Pabalu can't tell whether it is used." }) }
}

function pageChange(facts: ProjectFacts, op: Extract<Operation, { kind: 'add_page' | 'connect_page' | 'add_outside_call' | 'add_shared_file' }>, planned: Planned): Inspection {
  // The place never depends on whether the page exists, so a plan does not read as moved once it is built.
  const site = { file: facts.pages.some(item => item.file.startsWith('src/app/')) ? 'src/app' : 'app', line: 1 }
  const page = facts.pages.find(item => item.route === op.route)
  if (op.kind === 'add_page') {
    return describe(['add_page', op.route], site, 'No page at ' + op.route, 'A page at ' + op.route, !page, !!page)
  }
  const features = (page?.featureIds ?? []).flatMap(id => facts.features.find(feature => feature.id === id) ?? [])
  const flow = page && pageFlow(facts, page.file)
  const pageKnown = !!page || planned.routes.has(op.route)
  const services = new Set(planned.calls.get(op.route) ?? [])
  const plannedSaves = new Set([...(planned.connections.get(op.route) ?? [])].filter(([, use]) => use !== 'shows').map(([table]) => table))
  if (op.kind === 'add_outside_call') services.add(op.service.trim().toLowerCase())
  else if (op.kind === 'connect_page' && op.use !== 'shows') plannedSaves.add(op.table)
  const direct = new Set(features.flatMap(feature => feature.writes.filter(write => !write.via).map(write => write.model)))
  const added = new Set(features.flatMap(feature => feature.writes.filter(write => write.via).map(write => write.model)))
  // A package a plan names is expected, so its own unknown effect is not an extra.
  const unknowns = features.reduce((total, feature) => total + feature.unknowns.filter(site => {
    const name = packageName(site.reason)
    return !name || ![...services].some(service => packageMatches(service, name))
  }).length, 0)
  const extrasOf = (matches: boolean) => matches ? [
    ...[...direct].filter(table => !plannedSaves.has(table)).sort().map(table => 'The page also saves ' + table + ', which no plan mentions.'),
    ...[...added].sort().map(table => 'The database may also change ' + table + ' (a cascade, trigger or function).'),
    ...(unknowns ? ['The page has ' + unknowns + ' effect' + (unknowns === 1 ? '' : 's') + ' Pabalu could not confirm.'] : []),
  ] : []

  if (op.kind === 'add_shared_file') {
    const through = features.some(feature => featureFiles(feature).includes(op.file))
    return describe(['add_shared_file', op.route, op.file], site, op.route + ' does not go through ' + op.file, op.route + ' goes through ' + op.file, pageKnown, through)
  }

  if (op.kind === 'add_outside_call') {
    const named = !!flow?.outside.some(item => item.kind === 'package' && item.name && packageMatches(op.service, item.name))
    const fetched = !!flow?.outside.some(item => item.kind === 'fetch')
    const extras = extrasOf(named)
    const note = named ? extras.length ? extras.join(' ') + ' Pabalu can see this package is used, but not what it sends or receives.' : undefined
      : fetched ? "The page calls out with fetch. Pabalu can't tell where. Check that it is " + op.service + '.' : undefined
    return { ...describe(['add_outside_call', op.route, op.service.trim().toLowerCase()], site, op.route + ' has no planned call to ' + op.service,
      op.route + ' calls ' + op.service, pageKnown, named, named ? extras.length > 0 : fetched), ...(note && { note }) }
  }

  const tableKnown = facts.models.some(model => model.name === op.table && model.kind !== 'type') || planned.tables.has(op.table)
  const shows = features.some(feature => feature.reads.includes(op.table))
  const saves = features.some(feature => feature.writes.some(write => write.model === op.table && !write.via))
  const matches = !!page && (op.use === 'saves' || shows) && (op.use === 'shows' || saves)
  const extras = extrasOf(matches)
  const verb = op.use === 'shows_and_saves' ? 'shows and saves' : op.use
  return { ...describe(['connect_page', op.route, op.table, op.use], site, op.route + ' is not connected to ' + op.table + ' as planned',
    op.route + ' ' + verb + ' ' + op.table, tableKnown && pageKnown, matches, extras.length > 0),
  ...(extras.length && { note: extras.join(' ') }) }
}

function describe(base: unknown, site: Location | undefined, before: string, after: string, valid: boolean,
  matches = false, human = false): Inspection {
  return { baseHash: hash(base ?? null), before, after, location: location(site), valid, matches, human }
}

/** A note on an AI-read fact. It always needs a person, and turns into a conflict once the fact is no longer drawn. */
function aiNote(op: Extract<Operation, { kind: 'note' }>, id: string, ai: AiFactView[]): Inspection {
  const view = ai.find(item => item.fact.id === id)
  const live = view && (view.state === 'checked' || view.state === 'outdated')
  const fact = view?.fact
  const site = fact && ('citations' in fact ? fact.citations[0] : fact.nodes[0].citations[0])
  const result = describe(live ? [op.target, fact!.codeHash] : undefined, live ? site : undefined, 'Note on an AI-read fact', op.text, !!live, false, true)
  return view && !live ? { ...result, uncertain: true, note: 'The AI-read fact this note is on is ' + view.state + '. Review it and write a new note.' } : result
}

export function inspect(facts: ProjectFacts, op: Operation, plan?: { location: Location; hash: string }, planned = noPlans(), ai: AiFactView[] = []): Inspection {
  if (op.kind === 'note' && op.target.kind === 'ai_fact') return aiNote(op, op.target.id, ai)
  if (op.kind === 'add_service') return serviceChange(facts, op)
  if (op.kind === 'add_script') {
    return describe(['add_script', op.name], { file: 'package.json', line: 1 }, 'There is no script ' + op.name, 'There is a script ' + op.name, true,
      !!facts.pipeline?.scripts.some(script => script.name === op.name))
  }
  if (op.kind === 'add_ci_step') {
    return describe(['add_ci_step', op.script], { file: '.github/workflows', line: 1 }, 'No CI step runs ' + op.script, 'A CI step runs ' + op.script, true,
      !!facts.pipeline?.workflows.some(workflow => workflow.readable && workflow.jobs.some(job => job.steps.some(step => step.scripts.includes(op.script)))))
  }
  if (op.kind === 'add_page' || op.kind === 'connect_page' || op.kind === 'add_outside_call' || op.kind === 'add_shared_file') return pageChange(facts, op, planned)
  if (op.kind === 'note') {
    if (op.target.kind === 'plan') return describe(plan?.hash, plan?.location, 'Note on a planned change', op.text, !!plan, false, true)
    const site = noteSite(facts, op.target)
    return describe(site && [op.target, 'feature' in op.target ? facts.symbolHashes[op.target.feature] : undefined],
      site, 'Note on ' + op.target.id, op.text, !!site, false, true)
  }
  if ('feature' in op) {
    const feature = facts.features.find(feature => feature.id === op.feature)
    const node = (id: string) => feature?.nodes.find(node => node.id === id)
    const base = feature && facts.symbolHashes[op.feature]
    if (op.kind === 'add_step') {
      const anchor = op.after === undefined ? feature : node(op.after)
      return describe(base, anchor, anchor && 'text' in anchor ? 'After ' + anchor.text : 'Start of flow', op.text, !!base && !!anchor, false, true)
    }
    if (op.kind === 'remove_step') {
      const step = node(op.step)
      return describe(base, step, step?.text ?? absent(op.step), 'Remove step', !!base && !!step && step.kind !== 'entry', false, true)
    }
    const link = feature?.edges.some(edge => edge.from === op.from && edge.to === op.previous)
    const exists = feature?.edges.some(edge => edge.from === op.from && edge.to === op.to)
    const from = node(op.from)
    return describe(base, from, (from?.text ?? op.from) + ' → ' + (node(op.previous)?.text ?? op.previous),
      (from?.text ?? op.from) + ' → ' + (node(op.to)?.text ?? op.to), !!base && !!link && !!node(op.to) && !exists, false, true)
  }

  const schema = facts.schemaFiles ?? []
  const uncertain = facts.diagnostics.some(item => /\.(?:prisma|sql)$/.test(item.file) ||
    item.file === 'package.json' || /Unable to (?:list project directory|read project file)/.test(item.message))
  const table = facts.models.find(model => model.name === op.table)
  const tableHash = table && facts.symbolHashes[table.file + '#' + table.name]
  const usable = !!table && table.kind === 'model' && !!tableHash
  const sql = table ? table.file.endsWith('.sql') : !schema.some(file => file.endsWith('.prisma')) && schema.some(file => file.endsWith('.sql'))
  const schemaSite = { file: schema.find(file => file === 'prisma/schema.prisma') ?? schema[0] ?? 'prisma/schema.prisma', line: 1 }
  const noun = sql ? 'table ' : 'model '
  const result = schemaChange(op)
  return { ...result, uncertain, valid: result.valid && !uncertain }

  function schemaChange(op: Exclude<Extract<Operation, { table: string }>, { kind: 'connect_page' }>): Inspection {
    switch (op.kind) {
      case 'add_table':
        // A table can arrive in any new migration, so its baseline can't name the file.
        return describe([sql ? 'supabase' : schemaSite.file, tableHash], schemaSite, absent(op.table), noun + op.table,
          !table, usable && (sql || table?.file === schemaSite.file))
      case 'remove_table':
        return describe(tableHash, table, noun + op.table, absent(op.table), usable, !table)
      case 'rename_table': {
        const next = facts.models.find(model => model.name === op.to)
        return describe([tableHash, next?.name], table, noun + op.table, noun + op.to,
          usable && !next, !table && next?.kind === 'model', true)
      }
    }
    const field = table?.fields.find(field => field.name === op.field)
    const link = (name: string) => facts.declaredRelations.find(link => link.from === op.table && link.field === name)
    const declared = link(op.field)
    const base = [table?.file, table?.kind, fieldFacts(field), declared?.to]
    const site = field ?? table
    const before = field ? fieldText(field, sql) : absent(op.field)
    switch (op.kind) {
      case 'add_field': {
        const targetIsModel = facts.models.some(model => model.name === op.type && model.kind !== 'type')
        const matches = !!field && (sql ? normalType(field.type) === normalType(op.type) : field.type === op.type) && field.optional === op.optional && field.list === op.list &&
          defaultTokens(field.default) === defaultTokens(op.default)
        return describe(base, site, before, fieldText({ ...op, name: op.field }, sql), usable && !field && !targetIsModel,
          usable && matches && !targetIsModel)
      }
      case 'remove_field':
        return describe(base, site, before, absent(op.field), usable && !!field && !declared, usable && !field)
      case 'rename_field': {
        const next = table?.fields.find(field => field.name === op.to)
        return describe([...base, fieldFacts(next)], site, before, 'Field ' + op.to,
          usable && !!field && !next && !declared, usable && !field && !!next && !link(op.to), true)
      }
      case 'add_relation': {
        const target = facts.models.find(model => model.name === op.to)
        return describe([...base, target?.file, target?.kind], site, before, op.field + ' → ' + op.to,
          // In SQL a link is a constraint on a column that may already exist.
          usable && target?.kind === 'model' && (sql ? !declared : !field), usable && target?.kind === 'model' && declared?.to === op.to)
      }
      case 'remove_relation':
        return describe(base, site, declared ? op.field + ' → ' + declared.to : before, absent(op.field),
          usable && !!declared, usable && (sql || !field) && !declared)
      case 'rename_relation': {
        const next = table?.fields.find(field => field.name === op.to)
        return describe([...base, fieldFacts(next)], site, declared ? op.field + ' → ' + declared.to : before, 'Relation ' + op.to,
          usable && !!declared && !next, usable && !field && !!link(op.to), true)
      }
    }
  }
}
