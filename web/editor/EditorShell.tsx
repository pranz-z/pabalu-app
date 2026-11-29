import { useCallback, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getNodesBounds, type ReactFlowInstance } from '@xyflow/react'
import { stepHeadline } from '../../src/explain/index.js'
import type { Feature } from '../../src/shared/index.js'
import type { Change, Operation } from '../../src/changes/operations.js'
import type { WorkspaceData } from '../../src/shared/workspace.js'
import type { Position } from '../../src/store/records.js'
import { api } from '../api.js'
import { Canvas, type EditorCanvas } from '../Canvas.js'
import type { DiagramEdge, DiagramNode, Graph, Selection } from '../graphs.js'
import type { WorkspaceActions } from '../useWorkspace.js'
import { ChecklistDialog } from './ChecklistDialog.js'
import { createEditor, pasteOperations, steps, type EditorApi } from './commands.js'
import { grid, nudge, snapPoint } from './geometry.js'
import { aiRefusal, freeName, paletteFor, shapeOperation, connectorOperation, type BoxRef, type EditorView, type PaletteId, type PaletteItem } from './palette.js'
import { ShapePalette } from './ShapePalette.js'
import { Properties, type Action } from './Properties.js'
import { Toolbar } from './Toolbar.js'
import { boxOfNode, connectionMenu, renameOperation, type MenuChoice } from './ui.js'
import { planNodeId } from './nodes.js'

const agentPrompt = 'apply my design changes'
const plannedTableLimit = 'Fields and relations can be planned on tables already in the code. Build the new table first, then add to it.'
const message = (error: unknown) => error instanceof Error ? error.message : 'That did not work.'

interface Ghost { item: PaletteItem; position: Position; onto?: BoxRef; client: { x: number; y: number }; value: string; routes?: string[]; route?: string }
interface TablePick { position: Position; client: { x: number; y: number }; value: string; use: 'shows' | 'saves' | 'shows_and_saves' }
interface Menu { source: BoxRef; target: BoxRef; client: { x: number; y: number }; choices: MenuChoice[]; asking?: boolean; value: string }

/** The draw.io-style editor around one diagram: toolbar, shapes, canvas and properties. */
export function EditorShell({ view, graph, graphKey, label, workspaceId, actions, areaPrefix, feature, tables = [], pagesOf, onInspect, target, initialSelection }: {
  target: HTMLElement | null; initialSelection?: string
  view: EditorView; feature?: Feature; tables?: string[]; pagesOf?: (area: string) => string[]; graph: Graph; graphKey: string; label: string; workspaceId: string
  actions: WorkspaceActions; areaPrefix: string; onInspect(selection: Selection): void
}) {
  const changes = actions.data?.changes ?? []
  const live = useRef({ changes, graph, actions, graphKey, feature })
  live.current = { changes, graph, actions, graphKey, feature }
  const overlay = useRef({ made: new Map<string, Change>(), gone: new Set<string>() })
  const [, setTick] = useState(0)
  const redraw = () => setTick(value => value + 1)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initialSelection ? [initialSelection] : []))
  const [tool, setTool] = useState<'select' | 'connect'>('select')
  const [snap, setSnap] = useState(true)
  const [notice, setNotice] = useState('')
  const [renaming, setRenaming] = useState<string>()
  const [ghost, setGhost] = useState<Ghost>()
  const [menu, setMenu] = useState<Menu>()
  const [tablePick, setTablePick] = useState<TablePick>()
  const [confirm, setConfirm] = useState<Change[]>()
  const [checklist, setChecklist] = useState(false)
  const instance = useRef<ReactFlowInstance<DiagramNode, DiagramEdge> | undefined>(undefined)
  const clipboard = useRef<{ boxes: { id: string; operation: Operation }[]; connections: { from: string; to: string; operation: Operation }[] } | undefined>(undefined)

  const known = useCallback(() => {
    const { made, gone } = overlay.current
    const ids = new Set(live.current.changes.map(change => change.id))
    for (const id of made.keys()) if (ids.has(id)) made.delete(id)
    for (const id of gone) if (!ids.has(id)) gone.delete(id)
    return [...live.current.changes.filter(change => !gone.has(change.id)), ...made.values()]
  }, [])
  /** The change as the server has it now, so a version is never stale. */
  const fresh = useCallback(async (change: Change) => {
    const data = await api<WorkspaceData>('workspace', undefined, undefined, workspaceId)
    const current = data.changes.find(item => item.id === change.id)
    if (!current) throw new Error('That change is already gone.')
    return current
  }, [workspaceId])

  const editor = useMemo(() => {
    const api: EditorApi = {
      async create(operation) {
        const change = await live.current.actions.create(operation)
        overlay.current.made.set(change.id, change)
        return change
      },
      async remove(change) {
        const current = await fresh(change)
        if (!await live.current.actions.act('change-action', { id: current.id, version: current.version, action: 'delete' })) throw new Error('That change could not be deleted.')
        overlay.current.gone.add(change.id)
        overlay.current.made.delete(change.id)
      },
      async transition(change, action) {
        const current = await fresh(change)
        if (!await live.current.actions.act('change-action', { id: current.id, version: current.version, action })) throw new Error('That change could not be updated.')
      },
      move: (graphId, moves) => live.current.actions.layoutMany(graphId, moves),
      changes: known,
      positions: (_graph, nodes) => Object.fromEntries(live.current.graph.nodes.filter(node => nodes.includes(node.id)).map(node => [node.id, node.position])),
    }
    return createEditor(api)
  }, [graphKey, known, fresh])

  async function perform(run: () => Promise<unknown>) {
    setNotice('')
    try { await run() } catch (error) { setNotice(message(error)) }
    redraw()
  }

  const boxes = useMemo(() => {
    const all = known()
    const map = new Map(live.current.graph.nodes.flatMap(node => { const box = boxOfNode(view, node, all, live.current.feature); return box ? [[node.id, node.data.ai ? { ...box, ai: true } : box] as const] : [] }))
    for (const node of graph.nodes) for (const field of node.data.drafts ?? []) {
      const id = 'plan:' + field.id
      map.set(id, { id, kind: 'field', name: field.name, changeId: field.id, planned: true })
    }
    return map
  }, [graph, changes, view, known, feature])
  const chosen = [...selected].flatMap(id => boxes.get(id) ?? [])
  const nodeFor = (change: Change) => planNodeId(view, change)
  const place = (position: Position) => ({ graph: graphKey, node: nodeFor, position })

  function drop(item: PaletteId, position: Position, onto: string | undefined, client: { x: number; y: number }) {
    const entry = paletteFor(view).find(candidate => candidate.id === item)
    if (!entry || entry.kind !== 'shape') return
    start(entry, snap ? snapPoint(position) : position, onto && boxes.get(onto) || undefined, client)
  }
  function start(item: PaletteItem, position: Position, onto: BoxRef | undefined, client: { x: number; y: number }) {
    const refused = aiRefusal([onto])
    if (refused) { setNotice(refused); return }
    // On one page's diagram the page is the only box a shape can belong to.
    if (view === 'flow' && !onto && item.onto?.includes('page')) onto = [...boxes.values()].find(box => box.kind === 'page')
    if (view === 'flow' && item.id === 'table') { setTablePick({ position, client, value: '', use: 'shows' }); return }
    if (item.onto && !(onto && item.onto.includes(onto.kind))) { setNotice('Drop a ' + item.label.toLowerCase() + ' onto a ' + item.onto.join(' or ') + '.'); return }
    if (view === 'database' && item.id === 'field' && onto?.planned) { setNotice(plannedTableLimit); return }
    if (item.id === 'ci-step') { void add(item, position, onto, ''); return }
    const base = item.id === 'page' && areaPrefix ? areaPrefix.replace(/\/$/, '') + '/' : ''
    const routes = item.id === 'shared-file' && onto ? pagesOf?.(onto.id) ?? [] : undefined
    if (routes && !routes.length) { setNotice('This area has no page to plan a shared file for.'); return }
    setGhost({ item, position, ...(onto && { onto }), client, value: base, ...(routes && { routes, route: routes[0] }) })
  }
  async function add(item: PaletteItem, position: Position, onto: BoxRef | undefined, name: string, route?: string) {
    const operation = shapeOperation(item.id, { name: name.trim(), ...(onto && { onto }), text: name.trim(), ...(route && { route }) })
    if (!operation) { setNotice('That name does not fit. Try letters and numbers, and no spaces.'); return }
    setGhost(undefined)
    await perform(async () => { await editor.run('Add ' + item.label.toLowerCase(), [steps.create(operation, place(position))]); setSelected(new Set()) })
  }

  /** A table dropped on a page's diagram: an existing or a new table, joined to the page. */
  async function addTable(pick: TablePick) {
    const name = pick.value.trim()
    const page = [...boxes.values()].find(box => box.kind === 'page')
    if (!page) return
    const planned = known().some(change => change.operation.kind === 'add_table' && change.operation.table === name)
    const exists = tables.includes(name) || planned
    const make = exists ? undefined : shapeOperation('table', { name })
    const join = connectorOperation('flow', page, { id: '', kind: 'table', name, planned: false }, { use: pick.use })
    if ((!exists && !make) || !join) { setNotice('That table name does not fit. Try letters and numbers, and no spaces.'); return }
    setTablePick(undefined)
    await perform(() => editor.run('Add a table', [...(make ? [steps.create(make, place(pick.position))] : []), steps.create(join)]))
  }

  function connectBoxes(source: string, target: string, at: { x: number; y: number }) {
    const from = boxes.get(source), to = boxes.get(target)
    if (!from || !to || from.id === to.id) { setNotice('A line needs a box at each end.'); return }
    const refused = aiRefusal([from, to])
    if (refused) { setNotice(refused); return }
    if (view === 'database' && (from.planned || to.planned)) { setNotice(plannedTableLimit); return }
    if (view === 'feature') { reconnect(from, to, at); return }
    let a = from, b = to
    let choices = connectionMenu(view, a, b)
    if (!choices.length) { choices = connectionMenu(view, to, from); if (choices.length) { a = to; b = from } }
    if (!choices.length) { setNotice('These two boxes cannot be joined in this diagram.'); return }
    if ((view === 'area' || view === 'flow') && a.kind === 'table') { [a, b] = [b, a] }
    setMenu({ source: a, target: b, client: at, choices, value: '' })
  }
  /** A line from one step to another replaces one of the lines that leave the first step. */
  function reconnect(from: BoxRef, to: BoxRef, at: { x: number; y: number }) {
    const flow = live.current.feature
    if (!flow || from.kind !== 'step' || to.kind !== 'step' || from.planned || to.planned) { setNotice('Lines can be redrawn between steps that are already in the code.'); return }
    const outgoing = flow.edges.filter(edge => edge.from === from.id)
    if (!outgoing.length) { setNotice('This step does not lead anywhere yet, so there is no line to replace.'); return }
    if (outgoing.some(edge => edge.to === to.id)) { setNotice('This step already leads there.'); return }
    const title = (id: string) => { const step = flow.nodes.find(node => node.id === id); return step ? stepHeadline(flow, step) : id }
    setMenu({ source: from, target: to, client: at, value: '',
      choices: outgoing.map(edge => ({ label: 'Replace the line to ' + title(edge.to), previous: edge.to })) })
  }
  async function chooseConnection(menuNow: Menu, choice: MenuChoice, field?: string) {
    const operation = connectorOperation(view, menuNow.source, menuNow.target, { ...(choice.use && { use: choice.use }), ...(field && { field }), ...(choice.previous && { previous: choice.previous }) })
    if (!operation) { setNotice('That connection does not fit.'); return }
    setMenu(undefined)
    await perform(() => editor.run('Connect', [steps.create(operation)]))
  }

  async function act(list: Change[], action: Action | 'delete') {
    if (!list.length) return
    if (action === 'delete') {
      if (list.some(change => change.ready)) { setConfirm(list); return }
      await perform(async () => { await editor.run('Delete', [steps.remove(list)]); setSelected(new Set()) })
      return
    }
    await perform(async () => { for (const change of list) await editor.run('Change state', [stateStep(change, action)]) })
  }
  const stateStep = (change: Change, action: Action) => ({
    apply: (api: EditorApi) => api.transition(change, action),
    revert: (api: EditorApi) => api.transition(change, ({ ready: 'unready', unready: 'ready', done: 'undone', undone: 'done', approve: 'unready' } as const)[action]),
    canRevert: () => action !== 'approve',
  })

  async function editField(change: Change, next: Extract<Operation, { kind: 'add_field' }>) {
    const before = change.operation
    if (before.kind !== 'add_field') return
    let current = change
    const save = async (op: typeof next) => { current = await live.current.actions.editField(current, op) }
    await perform(() => editor.run('Edit field', [{
      apply: () => save(next), revert: () => save(before),
      canRevert: api => api.changes().some(item => item.id === current.id && item.version === current.version && item.state === 'draft'),
    }]))
  }

  async function rename(id: string, name: string) {
    setRenaming(undefined)
    const box = boxes.get(id)
    const value = name.trim()
    if (!box || !value || value === box.name) return
    if (box.ai) { setNotice(aiRefusal([box])!); return }
    const change = box.changeId ? known().find(item => item.id === box.changeId) : undefined
    if (change) {
      const operation = renameOperation(change.operation, value)
      if (!operation) { setNotice('That box has no name to change.'); return }
      if (operation.kind === 'add_field') return editField(change, operation)
      await perform(() => editor.run('Rename', [steps.replace(change, operation)]))
    } else if (box.kind === 'table' && view === 'database') {
      await perform(() => editor.run('Plan a rename', [steps.create({ kind: 'rename_table', table: box.name, to: value })]))
    } else setNotice('Only planned boxes and tables can be renamed here.')
  }
  const planRemoval = (box: BoxRef) => {
    if (box.ai) { setNotice(aiRefusal([box])!); return Promise.resolve() }
    if (box.kind === 'step') {
      if (box.entry || !box.feature) { setNotice('The first step cannot be removed.'); return Promise.resolve() }
      return perform(() => editor.run('Plan a removal', [steps.create({ kind: 'remove_step', feature: box.feature!, step: box.id })]))
    }
    return perform(() => editor.run('Plan a removal', [steps.create({ kind: 'remove_table', table: box.name })]))
  }
  const planRename = (box: BoxRef) => { setRenaming(box.id) }
  const addNote = (box: BoxRef) => {
    const item = paletteFor(view).find(candidate => candidate.id === 'note')
    const node = live.current.graph.nodes.find(candidate => candidate.id === box.id)
    if (item && node) start(item, node.position, box, { x: innerWidth / 2, y: innerHeight / 2 })
  }

  async function removeSelected() {
    const refused = aiRefusal(chosen)
    if (refused) { setNotice(refused); return }
    const planned = chosen.flatMap(box => known().find(change => change.id === box.changeId) ?? [])
    if (planned.length) { await act(planned, 'delete'); return }
    const [only] = chosen
    if (view === 'feature' && chosen.length && chosen.every(box => box.kind === 'step' && box.feature)) {
      const removable = chosen.filter(box => !box.entry)
      if (removable.length < chosen.length) setNotice('The first step cannot be removed.')
      if (removable.length) await perform(() => editor.run('Plan removals', removable.map(box => steps.create({ kind: 'remove_step', feature: box.feature!, step: box.id }))))
    } else if (chosen.length === 1 && only.kind === 'table' && view === 'database') await planRemoval(only)
    else if (chosen.length) setNotice('Only planned boxes can be deleted. A table in the code can have its removal planned.')
  }
  function copy() {
    const items = chosen.flatMap(box => { const change = known().find(item => item.id === box.changeId); return change ? [{ box, change }] : [] })
    if (!items.length) { setNotice('Select planned boxes to copy.'); return }
    const byName = (kind: BoxRef['kind'], name: string) => items.find(item => item.box.kind === kind && (item.box.route ?? item.box.name) === name)?.box.id
    const connections = known().flatMap((change): { from: string; to: string; operation: Operation }[] => {
      const op = change.operation
      if (op.kind === 'connect_page') { const from = byName('page', op.route), to = byName('table', op.table); return from && to ? [{ from, to, operation: op }] : [] }
      if (op.kind === 'add_relation') { const from = byName('table', op.table), to = byName('table', op.to); return from && to ? [{ from, to, operation: op }] : [] }
      return []
    })
    clipboard.current = { boxes: items.map(item => ({ id: item.box.id, operation: item.change.operation })), connections }
    setNotice('Copied ' + items.length + (items.length === 1 ? ' box.' : ' boxes.'))
  }
  async function paste() {
    const held = clipboard.current
    if (!held) return
    const taken = new Set(known().flatMap(change => {
      const op = change.operation
      return op.kind === 'add_table' ? [op.table] : op.kind === 'add_page' ? [op.route] : op.kind === 'add_service' || op.kind === 'add_script' ? [op.name] : []
    }))
    for (const model of live.current.graph.nodes) if (model.data.selection.kind === 'model') taken.add(model.data.selection.id)
    const operations = pasteOperations(held.boxes, held.connections, taken)
    await perform(() => editor.run('Paste', operations.map(operation => steps.create(operation))))
  }
  async function move(key: string, fine: boolean) {
    const nodes = live.current.graph.nodes.filter(node => selected.has(node.id))
    if (!nodes.length) return
    const moves = nodes.map(node => ({ node: node.id, position: nudge(node.position, key, grid, fine) }))
    await perform(() => editor.run('Move', [steps.move(graphKey, moves)]))
  }
  const undo = () => perform(async () => { const refused = await editor.undo(); if (refused) setNotice(refused) })
  const redo = () => perform(() => editor.redo())

  function onKey(event: KeyboardEvent) {
    const inField = event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)
    if (inField) return
    const mod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    if (mod && key === 'z') { event.preventDefault(); void (event.shiftKey ? redo() : undo()) }
    else if (mod && key === 'y') { event.preventDefault(); void redo() }
    else if (mod && key === 'c') { event.preventDefault(); copy() }
    else if (mod && key === 'v') { event.preventDefault(); void paste() }
    else if (mod && key === 'a') { event.preventDefault(); setSelected(new Set([...boxes.keys()])) }
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void removeSelected() }
    else if (event.key === 'Escape') { setSelected(new Set()); setGhost(undefined); setMenu(undefined); setConfirm(undefined) }
    else if (event.key === 'Enter' && selected.size === 1) { event.preventDefault(); setRenaming([...selected][0]) }
    else if (event.key.startsWith('Arrow') && selected.size) { event.preventDefault(); void move(event.key, event.shiftKey) }
  }

  function addFromPalette(item: PaletteItem) {
    const viewport = document.querySelector('.editor-canvas .diagram-canvas')?.getBoundingClientRect()
    const client = viewport ? { x: viewport.left + viewport.width / 2, y: viewport.top + viewport.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 }
    const position = instance.current?.screenToFlowPosition(client) ?? { x: 0, y: 0 }
    const onto = chosen.length === 1 ? chosen[0] : undefined
    start(item, snap ? snapPoint(position) : position, onto, client)
  }
  async function copyAgent() {
    try { await navigator.clipboard.writeText(agentPrompt); setNotice('Prompt copied: ' + agentPrompt) } catch { setNotice('Tell your agent: ' + agentPrompt) }
  }
  function fit() {
    const flow = instance.current
    if (!flow) return
    const all = flow.getNodes()
    if (all.length) void flow.fitBounds(getNodesBounds(all), { padding: { top: '24px', left: '24px', right: '24px', bottom: '96px' }, duration: 150 })
  }
  function zoom(percent: number) { void instance.current?.zoomTo(percent / 100, { duration: 150 }) }

  const canvas: EditorCanvas = {
    snap, selected, renaming,
    onSelectionChange: ids => {
      setSelected(new Set(ids))
      const only = ids.length === 1 ? live.current.graph.nodes.find(node => node.id === ids[0]) : undefined
      if (only) onInspect(only.data.selection)
      else if (ids.length === 1 && boxes.get(ids[0])?.changeId) onInspect({ kind: 'plan', id: boxes.get(ids[0])!.changeId! })
    },
    onDropShape: drop, onConnectBoxes: connectBoxes, onRename: (id, name) => void rename(id, name),
    onMoveMany: moves => void perform(() => editor.run('Move', [steps.move(graphKey, moves)])),
    onKey, onInstance: ready => { instance.current = ready },
    onCancelRename: () => setRenaming(undefined), onBeginRename: id => setRenaming(id), connectMode: tool === 'connect',
  }
  const properties = ghost?.item.id === 'field' && ghost.onto ? <form className="reading-block workspace-form" aria-label="Add field" onSubmit={event => {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const operation = { kind: 'add_field' as const, table: ghost.onto!.name, field: String(values.get('field')).trim(),
      type: String(values.get('type')).trim(), optional: values.has('optional'), list: false }
    void perform(async () => {
      await editor.run('Add field', [steps.create(operation, undefined, change => {
        setSelected(new Set(['plan:' + change.id])); onInspect({ kind: 'plan', id: change.id })
      })])
      setGhost(undefined)
    })
  }}>
    <span className="provenance draft-label">Draft change</span><h2>Add field</h2><p>Model <strong>{ghost.onto.name}</strong></p>
    <label>Field name <input autoFocus name="field" required maxLength={128} pattern="[A-Za-z_][A-Za-z_0-9]*" /></label>
    <label>Type <input name="type" required maxLength={128} defaultValue="String" pattern="[A-Za-z_][A-Za-z_0-9]*" /></label>
    <label className="choice"><input name="optional" type="checkbox" /> Optional field</label>
    <div className="button-row"><button className="primary" disabled={actions.busy}>Save draft</button><button type="button" onClick={() => setGhost(undefined)}>Cancel</button></div>
  </form> : <Properties boxes={chosen} changes={known()} busy={actions.busy} onAct={(list, action) => void act(list, action)}
    onRename={(box, name) => void rename(box.id, name)} onEditField={(change, op) => void editField(change, op)}
    onPlanRename={planRename} onPlanRemoval={box => void planRemoval(box)} onNote={addNote} />

  return <div className="editor-shell" data-tool={tool}>
    <Toolbar busy={actions.busy} canUndo={editor.canUndo()} canRedo={editor.canRedo()} tool={tool} snap={snap} notice={notice}
      onUndo={() => void undo()} onRedo={() => void redo()} onTool={setTool} onSnap={setSnap} onZoom={zoom}
      onFit={fit} onCopyAgent={() => void copyAgent()} onChecklist={() => setChecklist(true)}>
      <ShapePalette items={paletteFor(view)} tool={tool} onAdd={addFromPalette} onConnect={() => setTool('connect')} />
    </Toolbar>
    <div className="editor-body">
      <div className="editor-canvas">
        <Canvas graph={graph} label={label} editor={canvas} onSelect={() => undefined} />
        {tablePick && <form className="editor-ghost" style={{ left: tablePick.client.x, top: tablePick.client.y }}
          onSubmit={event => { event.preventDefault(); void addTable(tablePick) }}>
          <label>Table<input autoFocus list="editor-tables" value={tablePick.value} onChange={event => setTablePick({ ...tablePick, value: event.target.value })} onKeyDown={event => { if (event.key === 'Escape') setTablePick(undefined) }} /></label>
          <datalist id="editor-tables">{[...new Set([...tables, ...known().flatMap(change => change.operation.kind === 'add_table' ? [change.operation.table] : [])])].map(name => <option key={name} value={name} />)}</datalist>
          <label>The page <select value={tablePick.use} onChange={event => setTablePick({ ...tablePick, use: event.target.value as TablePick['use'] })}>
            <option value="shows">shows it</option><option value="saves">saves to it</option><option value="shows_and_saves">shows and saves it</option></select></label>
          <p className="muted">Pick a table, or type a new name to plan one.</p>
          <button className="primary">Add</button><button type="button" onClick={() => setTablePick(undefined)}>Cancel</button>
        </form>}
        {ghost && ghost.item.id !== 'field' && <form className="editor-ghost" style={{ left: ghost.client.x, top: ghost.client.y }}
          onSubmit={event => { event.preventDefault(); void add(ghost.item, ghost.position, ghost.onto, ghost.value, ghost.route) }}>
          {ghost.routes && <label>For the page <select value={ghost.route} onChange={event => setGhost({ ...ghost, route: event.target.value })}>{ghost.routes.map(route => <option key={route}>{route}</option>)}</select></label>}
          <label>{ghost.item.id === 'note' ? 'Note' : ghost.item.id === 'step' ? 'What the step does' : ghost.item.id === 'shared-file' ? 'File path' : ghost.item.label + ' name'}
            <input autoFocus value={ghost.value} onChange={event => setGhost({ ...ghost, value: event.target.value })} onKeyDown={event => { if (event.key === 'Escape') setGhost(undefined) }} /></label>
          <button className="primary">Add</button><button type="button" onClick={() => setGhost(undefined)}>Cancel</button>
        </form>}
        {menu && <div className="editor-menu" role="menu" style={{ left: menu.client.x, top: menu.client.y }}>
          <p>{menu.source.name} to {menu.target.name}</p>
          {menu.asking
            ? <form onSubmit={event => { event.preventDefault(); if (menu.value.trim()) void chooseConnection(menu, menu.choices[0], menu.value.trim()) }}>
              <label>Field name <input autoFocus value={menu.value} onChange={event => setMenu({ ...menu, value: event.target.value })} placeholder={freeName(menu.target.name.toLowerCase() + 'Id', new Set())} /></label>
              <button className="primary">Add relation</button></form>
            : menu.choices.map(choice => <button key={choice.label} role="menuitem" onClick={() => choice.ask ? setMenu({ ...menu, asking: true }) : void chooseConnection(menu, choice)}>{choice.label}</button>)}
          <button type="button" onClick={() => setMenu(undefined)}>Cancel</button>
        </div>}
        {confirm && <div className="project-remove editor-confirm" role="alertdialog" aria-label="Delete planned changes">
          <p>Delete {confirm.length === 1 ? 'this ready change' : confirm.length + ' changes'} from the plan? An agent may already be building {confirm.length === 1 ? 'it' : 'them'}.</p>
          <div className="button-row"><button onClick={() => { const list = confirm; setConfirm(undefined); void perform(async () => { await editor.run('Delete', [steps.remove(list)]); setSelected(new Set()) }) }}>Delete</button>
            <button onClick={() => setConfirm(undefined)}>Cancel</button></div>
        </div>}
      </div>
    </div>
    {target ? createPortal(properties, target) : properties}
    {checklist && <ChecklistDialog changes={known()} onClose={() => setChecklist(false)} />}
  </div>
}
