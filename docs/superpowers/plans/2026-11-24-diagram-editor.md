# Diagram Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A draw.io-style editor in Design mode for the Database, System area, Infrastructure and Pipeline diagrams: palette, drag and drop, connect, rename, undo and redo, multi-select, snap to grid, zoom, shortcuts, "Mark done by hand" and "Export checklist". Every action is a planned change.

**Architecture:** The existing React Flow canvas gains selection, grid snap, drop and key handling. A pure command layer in `web/editor/` turns each action into calls to the existing planned-change API and keeps the undo list. New toolbar, palette, properties panel and checklist dialog wrap the canvas. The change store gains a few transitions. No new dependency.

**Tech Stack:** TypeScript ESM, React + @xyflow/react 13.0.2, zod, vitest, playwright-core for browser checks.

**Spec:** `docs/superpowers/specs/2026-11-24-diagram-editor-design.md`

## Global Constraints

- No new dependency. No change to the scanner or the saved-scan format.
- Every box or connector the editor draws is exactly one saved planned change; nothing is drawn that has no change behind it.
- Undo only removes changes that are still drafts, written by a person, made in this session. Anything else is skipped with a message.
- "Mark ready", "Back to draft", "Mark done by hand" and "Mark not done" are buttons, not undo entries.
- A change marked done by hand shows as "marked by you". It is never shown as confirmed by the code. The "code does not show it yet" detail appears only for kinds whose check can decide (`!inspection.human`).
- The Learn view and the diagrams outside the first four keep today's behaviour and the "Create a change" form. The form also stays in the editor under "Advanced: create a change by form".
- Palette and properties must work from the keyboard: Enter or Space on a palette item adds it at the canvas centre.
- Grid is 20 px. Snap applies to drops, moves and nudges when on.
- Under 900 px wide the palette is a menu button and the properties panel a drawer.
- Pasting only copies planned boxes, with a free numbered name (`Class2`); a connection is copied only when both of its ends are copied.
- Dragging stays smooth with about 60 boxes.
- Commits as `pranz-z <190233309+pranz-z@users.noreply.github.com>`, ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No private project names in commits or docs.

## Review Focus

- Undo of a change that has since become ready, approved or done, or that an agent wrote, is skipped with a message. Test in Task 3.
- A change marked done by hand when the code does not show it says so; undecidable kinds never do. Test in Task 1.
- A connection to a draft box: marking it ready marks the boxes it depends on ready first. Test in Task 1.
- Keyboard-only: a palette item adds a shape at the centre, and the properties actions are reachable. Tests in Tasks 5 and 6.
- Pasted names that collide get free numbers, and a connection is copied only with both ends. Tests in Tasks 2 and 3.

## Decisions made while planning

- `markedByHand` is true whenever a change is `done`, because every `done` transition is now a person's act. The existing "Confirm done" button is the same action.
- A dependency is another change on the same page route (`add_page`) or table (`add_table`) named by a connection or an outside call.
- The editor view for the System diagram is only an open area; the overview stays read-only.

---

## File Structure

- Modify `src/store/trust.ts`, `src/store/project.ts`, `src/server/workspace.ts`, `src/changes/operations.ts` (Change type), `src/mcp/index.ts` (`changeView`): transitions and marks.
- Create `web/editor/palette.ts`, `web/editor/checklist.ts`, `web/editor/commands.ts`, `web/editor/nodes.ts`.
- Create `web/editor/EditorShell.tsx`, `web/editor/Toolbar.tsx`, `web/editor/Palette.tsx`, `web/editor/Properties.tsx`, `web/editor/ChecklistDialog.tsx`, `web/editor/editor.css` (or the existing stylesheet).
- Modify `web/Canvas.tsx`, `web/Workspace.tsx`, `web/DesignPanel.tsx`, `web/useWorkspace.ts`.
- Tests: `test/changes.test.ts`, `test/editor-palette.test.ts`, `test/editor-checklist.test.ts`, `test/editor-commands.test.ts`, `test/mcp-workspace.test.ts`; browser checks in `test/editor-browser.mjs` (run by hand, like `test/release-browser.mjs`).

---

### Task 1: The change store

**Files:**
- Modify: `src/store/trust.ts`, `src/store/project.ts`, `src/server/workspace.ts`, `src/changes/operations.ts`, `src/mcp/index.ts`
- Test: `test/changes.test.ts`, `test/mcp-workspace.test.ts`

**Interfaces:**
- Produces:
  - `Change` gains `markedByHand?: boolean`.
  - `store.transition(id, action, facts, expectedHash)` accepts `'ready' | 'unready' | 'approve' | 'done' | 'undone' | 'delete'`; the route's `transition` schema in `src/server/workspace.ts` accepts the same.
  - `trust` gains `unmark(kind: Mark, id: string): Promise<void>`.
  - `plannedFrom` counts a change when it is ready or written by a person.
- Rules:
  - `done`: allowed when the state is `ready`, `pending`, `needs_human_check` or `matches_code`; sets the `done` mark. `undone`: allowed when `done`; removes it.
  - `unready`: allowed when ready and not approved and not done; removes the `ready` and `checked` marks, so the state is `draft` (or `proposed` for an agent's).
  - In `change()`: when `trust.done`, `state` is `done`, `markedByHand` is true, and when `!current.human && !current.matches` the detail is `Marked done by you. The code does not show it yet.`
  - `ready` readies dependencies first, in order: for `connect_page`, `add_outside_call` and `add_shared_file`, any not-ready change with `add_page` for the same route; for `connect_page`, any not-ready `add_table` for the same table. It then validates and marks the change itself as today. The route validates all of them before marking any.
  - `changeView` in `src/mcp/index.ts` gains `markedByHand`.

- [ ] **Step 1: Write the failing tests** in `test/changes.test.ts` (the `classesProject` helpers):
  - `done by hand from ready, pending and needs-human-check`: for an `add_table` change, `ready` then `done` gives state `done`, `markedByHand: true`; the same from `pending` (after a check); an `add_step` change in `needs_human_check` can be marked `done`; a draft cannot (`rejects.toThrow('Ready')`).
  - `a change marked done whose code is missing says so, and undecidable kinds do not`: `add_table Class` marked done with no table in the code has detail `Marked done by you. The code does not show it yet.`; an `add_step` marked done has no such detail; after the table is added the detail is gone.
  - `undone and unready`: `undone` takes a done change back to `ready`; `unready` takes a ready change back to `draft`; `unready` on an approved change throws.
  - `a connection to a draft box is allowed, and ready readies its boxes`: a human draft `add_page /classes` and a human draft `add_table Class`; `connect_page /classes Class saves` is accepted while both are drafts; `transition(connection, 'ready')` leaves all three `ready`; an agent-written draft page does not count for a connection (rejected as before).
  - `a failed dependency blocks nothing half-done`: if a dependency would be invalid, none of the three is marked ready.
  - In `test/mcp-workspace.test.ts`: a change marked done shows `markedByHand: true` in `check_changes`.
- [ ] **Step 2: Run** `npx vitest run test/changes.test.ts test/mcp-workspace.test.ts` — expected FAIL on the new tests.
- [ ] **Step 3: Implement** the trust `unmark`, the transitions, the `change()` rule, `plannedFrom`, the route schema and `changeView`.
- [ ] **Step 4: Run** both files and `npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `feat(changes): mark done by hand, back to draft, and connections to draft boxes`.

---

### Task 2: Palette, connectors and the checklist

**Files:**
- Create: `web/editor/palette.ts`, `web/editor/checklist.ts`, `web/editor/nodes.ts`
- Test: `test/editor-palette.test.ts`, `test/editor-checklist.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type EditorView = 'database' | 'area' | 'infrastructure' | 'pipeline'
  export interface BoxRef { id: string; kind: 'table' | 'field' | 'page' | 'service' | 'script'; name: string; route?: string; file?: string; planned: boolean; changeId?: string }
  export interface PaletteItem { id: 'table' | 'field' | 'page' | 'outside-call' | 'service' | 'script' | 'ci-step' | 'note' | 'relation' | 'link'; label: string; kind: 'shape' | 'connector'; onto?: BoxRef['kind'][] }
  export function editorView(view: string, openArea: string): EditorView | undefined       // 'database' -> 'database'; 'map' with an open area -> 'area'; 'infrastructure'; 'pipeline'; else undefined
  export function paletteFor(view: EditorView): PaletteItem[]
  export function shapeOperation(item: PaletteItem['id'], input: { name: string; onto?: BoxRef; type?: string; text?: string }): Operation | undefined
  export function connectorOperation(view: EditorView, source: BoxRef, target: BoxRef, input: { use?: 'shows' | 'saves' | 'shows_and_saves'; field?: string }): Operation | undefined
  export function freeName(base: string, taken: ReadonlySet<string>): string      // 'Class' + {Class} -> 'Class2'
  export function planNodeId(view: EditorView, change: Change): string | undefined  // the id of the box the diagram draws for a planned change
  export function checklist(changes: Change[]): string
  ```
  Palette by view: database `table`, `field` (onto `table`), `note` (onto `table`), connector `relation`; area `page`, `table`, `outside-call` (onto `page`), `note` (onto `page`), connector `link`; infrastructure `service`; pipeline `script`, `ci-step` (onto `script`). Operations: `table` to `add_table`; `field` to `add_field` (`type` default `String`, not optional, not a list); `page` to `add_page` (name must start with `/`); `outside-call` to `add_outside_call` with the page's `route`; `service` to `add_service`; `script` to `add_script`; `ci-step` to `add_ci_step` with the script's name; `note` to `note` targeting `{ kind: 'model', id }` or `{ kind: 'page', id: file }`; `relation` to `add_relation { table: source.name, field, to: target.name }`; `link` to `connect_page { route: source.route, table: target.name, use }`. Anything else returns `undefined`.
  Checklist lines: `- [x] <before→after summary>: matches the code` for `matches_code`; `- [x] ...: marked done by you` for `done`; `- [!] ...: marked done by you, the code does not show it yet` when a done change's detail says so; `- [ ] ...: planned` otherwise; each followed by `  <file>:<line>` when the change has a location. The summary is the change's `after` text, prefixed by its kind label.

- [ ] **Step 1: Write the failing tests**:
  - `test/editor-palette.test.ts`: `editorView('map', '/community')` is `area` and `editorView('map', '')` is `undefined`; `paletteFor` returns exactly the shapes and connectors listed above for each view; `shapeOperation('table', { name: 'Class' })` is `{ kind: 'add_table', table: 'Class' }`; `field` onto a table gives `add_field` with type `String`; `page` with `classes` (no slash) is `undefined` and with `/classes` is `add_page`; `outside-call` onto a page gives the page's route; `note` onto a table and onto a page give the two target kinds; `connectorOperation('database', table, table, { field: 'shelf' })` is `add_relation`; `('area', page, table, { use: 'saves' })` is `connect_page`; `('area', table, page, ...)` is `undefined`; `freeName('Class', new Set(['Class']))` is `Class2` and skips taken numbers; `planNodeId` for each planned kind in each view matches the id the diagram graphs use today (`plan-page:<route>`, `plan:<changeId>` for database plans, `plan-service:<id>`, `plan-script:<id>`, `plan-ci:<id>`).
  - `test/editor-checklist.test.ts`: one change of each state gives the exact lines above, in creation order, with locations.
- [ ] **Step 2: Run** both files — expected FAIL.
- [ ] **Step 3: Implement** the three modules.
- [ ] **Step 4: Run** both files and `npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `feat(editor): palette, connector rules and the checklist`.

---

### Task 3: The command layer and undo

**Files:**
- Create: `web/editor/commands.ts`
- Test: `test/editor-commands.test.ts`

**Interfaces:**
- Consumes: `Operation`, `Change`, `Position` types; `freeName`, `connectorOperation` (Task 2).
- Produces:
  ```ts
  export interface EditorApi {
    create(operation: Operation): Promise<Change>
    remove(change: Change): Promise<void>
    transition(change: Change, action: 'ready' | 'unready' | 'approve' | 'done' | 'undone'): Promise<void>
    move(graph: string, moves: { node: string; position: Position }[]): Promise<void>
    changes(): Change[]                                   // the current list, newest state
    positions(graph: string, nodes: string[]): Record<string, Position>
  }
  export interface Editor {
    run(label: string, steps: Step[]): Promise<void>      // one undo entry
    undo(): Promise<string | undefined>                   // a skip message when an entry could not be undone
    redo(): Promise<string | undefined>
    canUndo(): boolean; canRedo(): boolean; clear(): void
  }
  export function createEditor(api: EditorApi): Editor
  export const steps: {
    create(operation: Operation): Step
    remove(changes: Change[]): Step
    replace(change: Change, operation: Operation): Step
    move(graph: string, moves: { node: string; position: Position }[]): Step
  }
  export function pasteOperations(boxes: { id: string; operation: Operation }[], connections: { from: string; to: string; operation: Operation }[], taken: ReadonlySet<string>): Operation[]
  ```
  A `Step` has `apply()` and `revert()` and remembers the changes it created, updating them on redo. `revert()` of a created change deletes it only when `api.changes()` shows it as `draft` and not agent-written; otherwise the whole entry is skipped and `undo()` returns `That change is already ready or written by an agent. Delete it from the properties panel.` and leaves the entry on the undo list. `pasteOperations` renames table, page, service and script operations with `freeName`, keeps connection operations only when both ends are pasted, and returns them boxes first.

- [ ] **Step 1: Write the failing tests** with a fake in-memory `EditorApi`:
  - `creating a shape is one undo entry and redo makes it again`: after `run('Add table', [steps.create(op)])` the fake holds one draft; `undo()` removes it; `redo()` adds it back with a new id.
  - `deleting several is one entry and undo restores them`.
  - `renaming replaces the draft and undo brings the old one back`.
  - `a move undoes to the previous positions`; a multi-box move is one entry.
  - `an entry whose change became ready is skipped with the message, and stays on the list`; same for approved, done, and an agent-written change.
  - `a new action after undo clears the redo list`; `clear()` empties both.
  - `pasteOperations gives free names, copies a connection only with both ends, and boxes come first`: copying `Class` and `Booking` with a connection between them and `Class` already taken gives `Class2` and `Booking2` (when `Booking` is taken) and the connection; copying only `Class` drops the connection.
- [ ] **Step 2: Run** `npx vitest run test/editor-commands.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** `createEditor`, `steps` and `pasteOperations`.
- [ ] **Step 4: Run** the file and `npm run typecheck` — expected PASS.
- [ ] **Step 5: Commit** `feat(editor): command layer with undo and redo`.

---

### Task 4: Canvas editing support

**Files:**
- Modify: `web/Canvas.tsx`, `web/useWorkspace.ts`
- Test: `test/editor-canvas.test.ts` (pure helpers)

**Interfaces:**
- Produces: `Canvas` accepts an optional `editor` prop:
  ```ts
  editor?: {
    snap: boolean
    selected: ReadonlySet<string>
    onSelectionChange(ids: string[]): void
    onDropShape(item: PaletteItem['id'], position: { x: number; y: number }, onto?: string): void
    onConnectBoxes(source: string, target: string, at: { x: number; y: number }): void
    onRename(id: string, name: string): void
    onMoveMany(moves: { node: string; position: { x: number; y: number } }[]): void
    onKey(event: KeyboardEvent): void
    renaming?: string
  }
  ```
  With `editor` set: React Flow selection is on (`elementsSelectable`, `selectionOnDrag`, `multiSelectionKeyCode` Shift and Ctrl, `panOnDrag` for the middle button and Space, `snapToGrid` and `snapGrid=[20, 20]` from `snap`, `zoomOnScroll` only with Ctrl), boxes drag by their body (no `.nodrag` on the card button, the click still calls `onSelect`), a double click starts inline rename on the card title (an input; Enter calls `onRename`, Escape cancels), dropping a palette payload (`application/x-pabalu-shape`) calls `onDropShape` with the flow position and the box under the pointer, if any, and dragging from a handle calls `onConnectBoxes`. Without `editor`, behaviour is exactly as today.
- Produces (pure, in `web/editor/geometry.ts`): `snapPoint(point, grid = 20)`, `nudge(point, key, grid, fine)`.
- `useWorkspace.act` gains the new transitions in its type.

- [ ] **Step 1: Write the failing tests** in `test/editor-canvas.test.ts`: `snapPoint({ x: 33, y: 47 })` is `{ x: 40, y: 40 }`; negatives snap symmetrically; `nudge` moves by 20 on an arrow key and by 1 with `fine`.
- [ ] **Step 2: Run** the file — expected FAIL.
- [ ] **Step 3: Implement** the helpers and the `Canvas` changes. Existing diagrams without `editor` must be unchanged: run `npx vitest run test/diagrams.test.ts` too.
- [ ] **Step 4: Run** `npm run check` — expected typecheck clean, all tests pass, build succeeds.
- [ ] **Step 5: Commit** `feat(editor): canvas selection, snap, drop, connect and inline rename`.

---

### Task 5: The editor shell

**Files:**
- Create: `web/editor/EditorShell.tsx`, `web/editor/Toolbar.tsx`, `web/editor/Palette.tsx`, `web/editor/Properties.tsx`, `web/editor/ChecklistDialog.tsx`
- Modify: `web/Workspace.tsx`, `web/DesignPanel.tsx`, the stylesheet that holds the diagram styles
- Test: `test/editor-shell.test.ts` (pure parts)

**Interfaces:**
- Consumes: Tasks 2 to 4.
- Produces: `EditorShell` renders, for `editorView(view, group)` defined and Design mode with a workspace, the toolbar (Undo, Redo, Select, Connect, zoom menu 50, 75, 100, 150, Fit, Grid with snap, Copy for agent, Export checklist), the palette, the canvas with `editor` set and the properties panel; otherwise `Workspace` renders what it does today. `ChecklistDialog` shows `checklist(changes)` with Copy (clipboard) and Download (`pabalu-checklist.md`, a Blob link). `Properties` shows, for one box, its kind, name (an input for planned and renameable boxes), location, before and after text, the state badge and the actions that apply (`Mark ready`, `Back to draft`, `Approve`, `Mark done by hand`, `Mark not done`, `Delete`) and "Checked against code: not yet, matches, or does not match"; for several, the count with `Mark ready`, `Back to draft` and `Delete`; for a box already in the code today's details plus `Plan a rename`, `Plan a removal` and `Add a note` where a change kind exists. The existing form sits under `Advanced: create a change by form`. Keyboard: palette items are buttons (Enter or Space adds at the canvas centre); Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y, Delete or Backspace, Ctrl+C, Ctrl+V, Ctrl+A, arrow keys, Escape; Ctrl+wheel zoom. A connector drawn between two supported boxes opens a small menu at the drop point: for a page and a table `shows`, `saves`, `shows and saves`; for two tables a field-name input.
- Pure parts tested: `buttonsFor(change)` returns the properties actions for each state; `connectionMenu(source, target)` returns the menu choices; `checkedAgainst(change)` returns `not yet`, `matches` or `does not match` for each state and `markedByHand` detail.

- [ ] **Step 1: Write the failing tests** in `test/editor-shell.test.ts`: `buttonsFor` gives for a draft `['Mark ready', 'Delete']`, for ready `['Back to draft', 'Approve', 'Mark done by hand', 'Delete']`, for approved `['Approve' absent, 'Mark done by hand', 'Delete']` (no Back to draft), for done `['Mark not done', 'Delete']`, for matches_code `['Mark done by hand'... only when not done, 'Delete']`; `connectionMenu` for page to table gives three choices and for table to table asks for a field and for anything else is empty; `checkedAgainst` for a done change with the "code does not show it" detail is `does not match`.
- [ ] **Step 2: Run** the file — expected FAIL.
- [ ] **Step 3: Implement** the shell, toolbar, palette, properties, dialog and the Workspace wiring (the four views; others unchanged), the command layer wired to `useWorkspace` (`create` via `act('change', op)` returning the new change, `remove` and `transition` via `act('change-action', ...)`, `move` via `act('layout', ...)` per box). Under 900 px the palette is a menu and the properties a drawer.
- [ ] **Step 4: Run** `npm run check` — expected typecheck clean, all tests pass, build succeeds.
- [ ] **Step 5: Commit** `feat(editor): draw.io-style shell for planning changes`.

---

### Task 6: Browser verification and fixes

**Files:**
- Create: `test/editor-browser.mjs` (a Playwright script run by hand, like `test/release-browser.mjs`)

- [ ] **Step 1:** Write the script. It starts the built CLI on a copy of a fixture project (never the owner's project) with a throwaway user folder, in Design mode, and for each of the four diagrams drives: drag a shape from the palette onto the canvas and type its name (Enter saves, Escape creates nothing); a Page and a Table in the System area view and a connector between them with each of the three meanings; rename; undo and redo; multi-select by a rectangle and by Shift-click, moving them together; snap to grid on and off; Ctrl+C and Ctrl+V of planned boxes; Delete with its confirmation; the zoom menu and Ctrl+wheel; Mark ready, Back to draft, Mark done by hand and Mark not done, and the rescan detail when the code disagrees; Export checklist, Copy and Download; keyboard-only adding by Enter on a palette item; a viewport under 900 px. It also times dragging with about 60 boxes.
- [ ] **Step 2:** Run it, read every failure, and fix the cause in the code (not the script). Re-run until every check passes; record anything that cannot be automated and check it by hand through the browser pane.
- [ ] **Step 3:** Run `npm run check`.
- [ ] **Step 4: Commit** `test(editor): browser checks for the diagram editor` and any fixes as their own commits.

---

### Task 7: Release

**Files:** none in `src` beyond version strings; docs.

- [ ] **Step 1:** Update `README.md` and `docs/SPEC.md` (editing section: the draw.io-style editor, marking by hand, the checklist), refresh the checker's `protected.sha256` for `docs/SPEC.md`, bump to 0.15.0 in `package.json`, `package-lock.json` and `src/mcp/index.ts`.
- [ ] **Step 2:** Run `npm run check`; merge, push, confirm CI; build the installer with `npm run desktop` and run the desktop click-through test (21 of 21, with a project that has a database). Compare feature results with the recorded scans on the owner's projects byte for byte (the scanner is untouched, so they must be identical).
- [ ] **Step 3:** Update the vault: the Pabalu note, Ship Log, Project Index, an ADR for the editor, TIL and Troubleshooting if anything was fixed.
