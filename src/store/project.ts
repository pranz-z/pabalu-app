import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import type { z } from 'zod'
import type { ProjectFacts } from '../shared/index.js'
import { projectSymbols } from '../shared/workspace.js'
import { inspect, noPlans, type Inspection, type Planned } from '../changes/inspect.js'
import { changeRecord, operation, type Change, type ChangeRecord, type Operation } from '../changes/operations.js'
import { areaIdOf, noLabels, type LabelAuthor, type SystemLabels } from '../shared/system.js'
import { canonical, jsonFiles, readJson, removeRecord, writeJson } from './files.js'
import { decisionInput, decisionRecord, id as recordId, labelInput, layoutMove, position, safeText, savedLabels,
  type Decision, type DecisionRecord, type Layout } from './records.js'
import { projectTrust, type Trust } from './trust.js'
import type { AiFactView } from '../shared/ai.js'

export class StoreError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new StoreError('Invalid record values. Check required fields and remove any secret material.')
  return result.data
}

const safeBefore = (before: string) => safeText(before) ? before.slice(0, 4000) : 'Source detail withheld'

type Kind = 'decisions' | 'changes'
type Stored<T> = { value: T; hash: string; trust?: Trust }

export async function projectStore(path: string, userDir?: string) {
  const root = await canonical(resolve(path))
  const storage = join(root, '.pabalu')
  const trust = await projectTrust(root, userDir)
  const file = (kind: Kind, id: string) => join(storage, kind, parse(recordId, id) + '.json')
  const layoutPath = join(storage, 'layout.json')
  const labelsPath = join(storage, 'labels.json')
  let layoutQueue: Promise<unknown> = Promise.resolve()
  let labelsQueue: Promise<unknown> = Promise.resolve()
  // AI-read facts only resolve notes on them. Every other plan is checked against parser facts alone.
  let aiViews: AiFactView[] = []

  async function read<T extends { id: string }>(kind: Kind, id: string, schema: z.ZodType<T>): Promise<Stored<T> | undefined> {
    const raw = await readJson(file(kind, id))
    if (!raw) return
    const result = schema.safeParse(raw.value)
    if (!result.success || result.data.id !== id) return
    return { value: result.data, hash: raw.hash, trust: await trust.read(kind, id, raw.hash) }
  }

  async function all<T extends { id: string }>(kind: Kind, schema: z.ZodType<T>) {
    const ids = (await jsonFiles(join(storage, kind))).map(name => name.slice(0, -5)).filter(id => recordId.safeParse(id).success)
    const records: Stored<T>[] = []
    for (const id of ids) {
      const record = await read(kind, id, schema)
      if (record) records.push(record)
    }
    return records
  }

  async function requireRecord<T extends { id: string }>(kind: Kind, id: string, schema: z.ZodType<T>) {
    const record = await read(kind, id, schema)
    if (!record) throw new StoreError('This record is missing or invalid.', 404)
    return record
  }

  function decision(record: Stored<DecisionRecord>, facts: ProjectFacts): Decision {
    const { author: _author, hashes, ...input } = record.value
    const outdated = input.symbols.some(key => !Object.hasOwn(facts.symbolHashes, key) || facts.symbolHashes[key] !== hashes[key])
    const label = outdated ? 'Outdated' : record.trust?.confirmed ? 'Confirmed'
      : record.trust?.origin === 'human' ? 'Human' : record.trust?.origin === 'at_time' ? 'AI, at the time' : 'AI, reconstructed'
    return { ...input, label, version: record.hash }
  }

  function plannedFrom(records: Stored<ChangeRecord>[]) {
    const planned = noPlans()
    for (const { value, trust } of records) {
      // A plan counts once it is ready, or when a person wrote it: a person drawing both boxes means both.
      if (!trust?.ready && value.author !== 'human') continue
      const op = value.operation
      if (op.kind === 'add_page') planned.routes.add(op.route)
      else if (op.kind === 'add_table') planned.tables.add(op.table)
      else if (op.kind === 'add_outside_call') (planned.calls.get(op.route) ?? planned.calls.set(op.route, new Set()).get(op.route)!).add(op.service.trim().toLowerCase())
      else if (op.kind === 'connect_page') {
        const uses = planned.connections.get(op.route) ?? planned.connections.set(op.route, new Map()).get(op.route)!
        uses.set(op.table, uses.get(op.table) && uses.get(op.table) !== op.use ? 'shows_and_saves' : op.use)
      }
    }
    return planned
  }

  async function evaluate(facts: ProjectFacts, op: Operation, planned?: Planned) {
    if (op.kind === 'add_page' || op.kind === 'connect_page' || op.kind === 'add_outside_call' || op.kind === 'add_shared_file') {
      return inspect(facts, op, undefined, planned ?? plannedFrom(await all('changes', changeRecord)))
    }
    if (op.kind !== 'note' || op.target.kind !== 'plan') return inspect(facts, op, undefined, undefined, aiViews)
    const target = await read('changes', op.target.id, changeRecord)
    return inspect(facts, op, target && { location: target.value.basis.location, hash: target.hash })
  }

  async function writeChange(identity: Pick<ChangeRecord, 'id' | 'author' | 'createdAt'>, op: Operation, facts: ProjectFacts) {
    const base = await evaluate(facts, op)
    if (!base.valid || !base.location) throw new StoreError('This operation does not apply to the current scan. Check the target and scan diagnostics.', 409)
    const value = parse(changeRecord, { ...identity, operation: op, baseHash: base.baseHash,
      basis: { before: safeBefore(base.before), after: safeBefore(base.after), location: base.location } })
    const hash = await writeJson(file('changes', value.id), value)
    return change({ value, hash }, facts, base)
  }

  function change(record: Stored<ChangeRecord>, facts: ProjectFacts, current: Inspection, checked = false): Change {
    const { value, trust } = record
    const ready = trust?.ready === true
    const approved = ready && trust?.approved === true
    const moved = value.basis.location && current.location && value.basis.location.file !== current.location.file
    const lostSchema = value.operation.kind === 'remove_table' && value.basis.location &&
      !facts.schemaFiles?.includes(value.basis.location.file)
    const changed = current.baseHash !== value.baseHash
    let state: Change['state'] = value.author === 'agent' ? 'proposed' : 'draft'
    let detail: string | undefined
    if (!ready && (changed || current.uncertain || moved || lostSchema)) {
      state = 'conflict'
      detail = 'The base changed. Review the scan and create a new change.'
    } else if (ready) {
      if (trust?.done) {
        state = 'done'
        // The check still runs. Kinds it cannot decide are never reported as disagreeing.
        if (!current.human && !current.matches) detail = 'Marked done by you. The code does not show it yet.'
      } else if (!current.uncertain && !moved && !lostSchema && current.matches) {
        state = current.human ? 'needs_human_check' : 'matches_code'
        if (current.human) detail = current.note ?? 'The rename shape is present. A person must verify continuity before confirming it.'
      }
      else if (current.uncertain || moved || lostSchema || (changed && !current.human) ||
          (changed && 'table' in value.operation)) {
        state = 'conflict'
        detail = current.uncertain ? current.note ?? 'The schema could not be verified. Review the scan diagnostics.' : 'The structure changed since this plan was made. Review it and create a new change.'
      } else if (current.human && !('table' in value.operation) && (checked || trust?.checked || approved)) {
        state = 'needs_human_check'
        detail = current.note ?? (changed ? 'The target changed. Compare the plan with the current source.' : undefined)
      }
      else state = checked || trust?.checked || approved ? 'pending' : 'ready'
    }
    return { ...value, version: record.hash, ready, approved, state, before: value.basis.before, after: value.basis.after,
      location: !changed && current.location ? current.location : value.basis.location, detail, ...(trust?.done && { markedByHand: true }) }
  }

  async function layout(): Promise<Layout> {
    const input = (await readJson(layoutPath, 1_000_000))?.value
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
    const graphs: Layout = Object.create(null)
    for (const [key, nodes] of Object.entries(input)) {
      if (!safeText(key) || !nodes || typeof nodes !== 'object' || Array.isArray(nodes)) continue
      graphs[key] = Object.create(null)
      for (const [node, value] of Object.entries(nodes)) {
        const result = position.safeParse(value)
        if (result.success && safeText(node)) graphs[key][node] = result.data
      }
    }
    return graphs
  }

  async function labels(): Promise<SystemLabels> {
    const result = savedLabels.safeParse((await readJson(labelsPath, 1_000_000))?.value)
    if (!result.success) return noLabels()
    // Plain objects keep a key like __proto__ from changing what they inherit.
    const own = <T>(value: Record<string, T>) => Object.assign(Object.create(null) as Record<string, T>, value)
    return { groups: result.data.groups, areas: own(result.data.areas), moves: own(result.data.moves) }
  }

  return {
    root,
    /** The AI-read facts of the latest scan, used only to place notes on them. */
    useAiFacts(views: AiFactView[]) { aiViews = views },
    rememberScan: (hashes: ProjectFacts['symbolHashes']) => trust.remember(hashes),
    async decisions(facts: ProjectFacts) {
      return (await all('decisions', decisionRecord)).map(record => decision(record, facts))
    },
    async recordDecision(input: unknown, facts: ProjectFacts, author: DecisionRecord['author']) {
      const value = parse(decisionInput, input)
      if (new Set(value.symbols).size !== value.symbols.length ||
          value.symbols.some(key => !Object.hasOwn(facts.symbolHashes, key))) throw new StoreError('Link distinct symbols from the current scan.')
      const prior = author === 'agent' ? await trust.baseline() : undefined
      const origin = author === 'human' ? 'human'
        : prior && value.symbols.every(key => !Object.hasOwn(prior, key)) ? 'at_time' : 'reconstructed'
      const record = { ...value, id: randomUUID(), author, hashes: Object.fromEntries(value.symbols.map(key => [key, facts.symbolHashes[key]])) }
      const hash = await writeJson(file('decisions', record.id), record)
      const marker = { hash, origin } as const
      await trust.writeDecision(record.id, marker)
      return decision({ value: record, hash, trust: marker }, facts)
    },
    async confirmDecision(id: string, facts: ProjectFacts, expectedHash?: string) {
      const record = await requireRecord('decisions', id, decisionRecord)
      if (expectedHash !== undefined && expectedHash !== record.hash) throw new StoreError('This decision was edited. Review the new content before confirming.', 409)
      if (decision(record, facts).label === 'Outdated') throw new StoreError('This decision is outdated. Write a decision about the current code.', 409)
      await trust.writeDecision(id, { ...record.trust, hash: record.hash, confirmed: true })
    },
    async changes(facts: ProjectFacts, check = false) {
      const records = await all('changes', changeRecord)
      if (check) {
        for (const record of records) if (record.trust?.ready) await trust.mark('checked', record.value.id, record.hash)
      }
      const views: Change[] = []
      const planned = plannedFrom(records)
      for (const record of records) views.push(change(record, facts, await evaluate(facts, record.value.operation, planned), check))
      return views
    },
    async createChange(input: unknown, facts: ProjectFacts, author: ChangeRecord['author']) {
      return writeChange({ id: randomUUID(), author, createdAt: new Date().toISOString() }, parse(operation, input), facts)
    },
    async editField(id: string, version: string, input: unknown, facts: ProjectFacts) {
      const record = await requireRecord('changes', id, changeRecord)
      if (record.hash !== version) throw new StoreError('This field was edited. Review it before saving.', 409)
      const { operation: prior, author, createdAt } = record.value
      const op = parse(operation, input)
      if (prior.kind !== 'add_field' || op.kind !== 'add_field' || prior.table !== op.table) throw new StoreError('Choose a field on the same model.')
      if (change(record, facts, await evaluate(facts, prior)).state !== 'draft') throw new StoreError('Only a local draft field can be edited.', 409)
      return writeChange({ id, author, createdAt }, op, facts)
    },
    async transition(id: string, action: 'ready' | 'unready' | 'approve' | 'done' | 'undone' | 'delete', facts: ProjectFacts, expectedHash?: string) {
      const record = await requireRecord('changes', id, changeRecord)
      if (expectedHash !== undefined && expectedHash !== record.hash) throw new StoreError('This change was edited. Review it before acting.', 409)
      if (action === 'delete') {
        await removeRecord(file('changes', id))
        await trust.clearChange(id)
        return
      }
      const base = await evaluate(facts, record.value.operation)
      const current = change(record, facts, base)
      if (action === 'ready') {
        // The boxes a connection or call depends on are readied first, so an agent never sees one without the other.
        const records = await all('changes', changeRecord)
        const op = record.value.operation
        const route = op.kind === 'connect_page' || op.kind === 'add_outside_call' || op.kind === 'add_shared_file' ? op.route : undefined
        const dependencies = records.filter(item => !item.trust?.ready && item.value.id !== id && (
          (route !== undefined && item.value.operation.kind === 'add_page' && item.value.operation.route === route) ||
          (op.kind === 'connect_page' && item.value.operation.kind === 'add_table' && item.value.operation.table === op.table)))
          .sort((a, b) => Number(a.value.operation.kind === 'add_table') - Number(b.value.operation.kind === 'add_table'))
        const planned = plannedFrom(records)
        const unchanged = async (item: Stored<ChangeRecord>) => {
          const check = await evaluate(facts, item.value.operation, planned)
          return check.valid && check.baseHash === item.value.baseHash && item.value.basis.location.file === check.location?.file &&
            item.value.basis.before === safeBefore(check.before) && item.value.basis.after === safeBefore(check.after)
        }
        for (const item of [...dependencies, record]) {
          if (!await unchanged(item)) throw new StoreError('The base changed. Review the scan and create a new change.', 409)
        }
        for (const item of [...dependencies, record]) await trust.mark('ready', item.value.id, item.hash)
      } else if (action === 'unready') {
        if (!current.ready) throw new StoreError('Only a ready change can go back to draft.', 409)
        if (current.approved || current.state === 'done') throw new StoreError('An approved or done change cannot go back to draft.', 409)
        await trust.unmark('ready', id)
        await trust.unmark('checked', id)
      } else if (action === 'undone') {
        if (current.state !== 'done') throw new StoreError('Only a done change can be marked not done.', 409)
        await trust.unmark('done', id)
      } else if (action === 'approve') {
        if (current.state !== 'ready' && current.state !== 'pending' && current.state !== 'needs_human_check') {
          throw new StoreError('Ready the change before approving it.', 409)
        }
        await trust.mark('approved', id, record.hash)
      } else {
        if (!['ready', 'pending', 'needs_human_check', 'matches_code'].includes(current.state)) throw new StoreError('Ready the change before marking it done.', 409)
        await trust.mark('done', id, record.hash)
      }
    },
    layout,
    labels,
    async saveLabel(input: unknown, author: LabelAuthor) {
      const label = parse(labelInput, input)
      const next = labelsQueue.then(async () => {
        const current = await labels()
        if (label.kind === 'group') {
          const tables = [...new Set(label.tables)].sort()
          current.groups = [...current.groups.filter(saved => !saved.tables.some(table => tables.includes(table))), { tables, name: label.name, author }]
        } else if (label.kind === 'area') current.areas[label.area] = { name: label.name, author }
        else if (label.area === areaIdOf(label.route)) delete current.moves[label.route]
        else current.moves[label.route] = { area: label.area, author }
        if (Buffer.byteLength(JSON.stringify(current, null, 2)) > 990_000) throw new StoreError('The saved names are too large.')
        await writeJson(labelsPath, current)
      })
      labelsQueue = next.catch(() => {})
      return next
    },
    move(input: unknown) {
      const move = parse(layoutMove, input)
      const next = layoutQueue.then(async () => {
        const current = await layout()
        current[move.graph] ??= Object.create(null)
        current[move.graph][move.node] = move.position
        if (Buffer.byteLength(JSON.stringify(current, null, 2)) > 990_000) throw new StoreError('The saved layout is too large.')
        await writeJson(layoutPath, current)
      })
      layoutQueue = next.catch(() => {})
      return next
    },
  }
}

export type ProjectStore = Awaited<ReturnType<typeof projectStore>>

export function unexplained(facts: ProjectFacts, decisions: Decision[]) {
  const explained = new Set(decisions.flatMap(decision => decision.symbols))
  return projectSymbols(facts).filter(symbol => !explained.has(symbol.id))
}
