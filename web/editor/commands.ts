import type { Change, Operation } from '../../src/changes/operations.js'
import type { Position } from '../../src/store/records.js'
import { freeName } from './palette.js'

/** What the editor needs from the planned-change system. The window implements it with the workspace routes. */
export interface EditorApi {
  create(operation: Operation): Promise<Change>
  remove(change: Change): Promise<void>
  transition(change: Change, action: 'ready' | 'unready' | 'approve' | 'done' | 'undone'): Promise<void>
  move(graph: string, moves: { node: string; position: Position }[]): Promise<void>
  /** The changes as they are now. */
  changes(): Change[]
  /** Where the boxes are drawn now. */
  positions(graph: string, nodes: string[]): Record<string, Position>
}

/** One part of an undo entry. */
export interface Step {
  apply(api: EditorApi): Promise<void>
  revert(api: EditorApi): Promise<void>
  /** False when undoing would remove a change a person has since readied or an agent wrote. */
  canRevert(api: EditorApi): boolean
}

export interface Editor {
  run(label: string, list: Step[]): Promise<void>
  undo(): Promise<string | undefined>
  redo(): Promise<string | undefined>
  canUndo(): boolean
  canRedo(): boolean
  clear(): void
}

const skipped = 'That change is already ready or written by an agent. Delete it from the properties panel.'

export function createEditor(api: EditorApi): Editor {
  const undoList: { label: string; list: Step[] }[] = []
  let redoList: { label: string; list: Step[] }[] = []
  async function applyAll(list: Step[]) {
    const done: Step[] = []
    try {
      for (const step of list) { await step.apply(api); done.push(step) }
    } catch (error) {
      for (const step of done.reverse()) await step.revert(api).catch(() => undefined)
      throw error
    }
  }
  return {
    async run(label, list) {
      await applyAll(list)
      undoList.push({ label, list })
      redoList = []
    },
    async undo() {
      const entry = undoList.at(-1)
      if (!entry) return undefined
      if (!entry.list.every(step => step.canRevert(api))) return skipped
      for (const step of [...entry.list].reverse()) await step.revert(api)
      undoList.pop()
      redoList.push(entry)
      return undefined
    },
    async redo() {
      const entry = redoList.pop()
      if (!entry) return undefined
      await applyAll(entry.list)
      undoList.push(entry)
      return undefined
    },
    canUndo: () => undoList.length > 0,
    canRedo: () => redoList.length > 0,
    clear() { undoList.length = 0; redoList = [] },
  }
}

const latest = (api: EditorApi, change: Change) => api.changes().find(item => item.id === change.id)
/** A change can be taken back only while it is still a draft a person wrote. A change already gone is nothing to take back. */
const removable = (api: EditorApi, change: Change) => {
  const current = latest(api, change)
  return !current || (current.state === 'draft' && current.author === 'human')
}

export const steps = {
  create(operation: Operation, place?: { graph: string; node(change: Change): string | undefined; position: Position }, onCreated?: (change: Change) => void): Step {
    let made: Change | undefined
    return {
      async apply(api) {
        made = await api.create(operation)
        const node = place?.node(made)
        if (place && node) await api.move(place.graph, [{ node, position: place.position }])
        onCreated?.(made)
      },
      async revert(api) { const current = made && latest(api, made); if (current) await api.remove(current) },
      canRevert: api => !made || removable(api, made),
    }
  },
  remove(changes: Change[]): Step {
    let current = changes
    return {
      async apply(api) { for (const change of current) { const now = latest(api, change); if (now) await api.remove(now) } },
      async revert(api) { current = await Promise.all(current.map(change => api.create(change.operation))) },
      canRevert: () => true,
    }
  },
  replace(change: Change, operation: Operation): Step {
    let old = change
    let made: Change | undefined
    return {
      async apply(api) {
        const now = latest(api, old)
        if (now) await api.remove(now)
        made = await api.create(operation)
      },
      async revert(api) {
        const now = made && latest(api, made)
        if (now) await api.remove(now)
        old = await api.create(old.operation)
      },
      canRevert: api => !made || removable(api, made),
    }
  },
  move(graph: string, moves: { node: string; position: Position }[]): Step {
    let before: Record<string, Position> = {}
    return {
      async apply(api) { before = api.positions(graph, moves.map(move => move.node)); await api.move(graph, moves) },
      async revert(api) { await api.move(graph, Object.entries(before).map(([node, position]) => ({ node, position }))) },
      canRevert: () => true,
    }
  },
}

/** What pasting boxes makes: boxes first, with free names, then the connections whose two ends were both copied. */
export function pasteOperations(boxes: { id: string; operation: Operation }[], connections: { from: string; to: string; operation: Operation }[], taken: ReadonlySet<string>): Operation[] {
  const used = new Set(taken)
  const renamed = new Map<string, string>()
  const ops: Operation[] = []
  for (const box of boxes) {
    const op = box.operation
    const make = <T extends Operation>(base: string, build: (name: string) => T) => {
      const name = freeName(base, used)
      used.add(name)
      renamed.set(box.id, name)
      ops.push(build(name))
    }
    if (op.kind === 'add_table') make(op.table, table => ({ ...op, table }))
    else if (op.kind === 'add_page') make(op.route, route => ({ ...op, route }))
    else if (op.kind === 'add_service' || op.kind === 'add_script') make(op.name, name => ({ ...op, name }))
    else ops.push(op)
  }
  const ids = new Set(boxes.map(box => box.id))
  for (const link of connections) {
    if (!ids.has(link.from) || !ids.has(link.to)) continue
    const from = renamed.get(link.from), to = renamed.get(link.to)
    const op = link.operation
    if (op.kind === 'connect_page' && from && to) ops.push({ ...op, route: from, table: to })
    else if (op.kind === 'add_relation' && from && to) ops.push({ ...op, table: from, to })
  }
  return ops
}
