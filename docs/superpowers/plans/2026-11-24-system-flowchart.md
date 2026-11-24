# System Flowchart Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the App map with a simple system flowchart (areas of the app, data groups, outside effects) that opens an area on click, can be renamed and regrouped by a person or an agent, and supports planning a page and its table connections with a code check.

**Architecture:** A pure `systemView(facts, labels)` in `src/shared/system.ts` turns the existing scan into areas, groups and links. The web window draws it with the existing React Flow canvas and dagre layout; MCP returns the same object. Names and page moves are saved per project next to `layout.json`. Two new change operations reuse the existing propose/ready/check pipeline.

**Tech Stack:** TypeScript ESM, zod, React + @xyflow/react + @dagrejs/dagre, MCP SDK, vitest.

**Spec:** `docs/superpowers/specs/2026-11-24-system-flowchart-design.md`

## Global Constraints

- No change to the scanner (`src/engine/**`) or the saved-scan format.
- Never hide an effect: unknowns, `may save` (writes with `via`), `mayRead`, and outside effects stay visible or counted at every level.
- `may save` is drawn dashed and never merged into `saves`. `mayRead` is drawn as "may show".
- Area id = `'/' + first route segment` (route groups in parentheses ignored; `/` is its own), the id `group` notes use today. Moves never change an area's id for notes.
- More than 8 areas: single-page areas fold into "Other pages"; if still more than 8, the smallest fold too. Hand-placed pages never fold.
- Features with no page and no route: area "API and background". Features with a route but no page: the area of their route's first segment.
- Every table (`kind` `model` or `view`; not `type`) is in exactly one group; groups use `declaredRelations` only, never `possibleRelations`.
- Automatic group name: main table + `" + N more"` when N > 0. Main table = most relations inside the group, ties by name.
- Names, moves and their text go through `safeText`; repository text stays untrusted.
- Feature switching must not get slower; opening the system view on a large project stays under the 0.8.1 feature-switch time (0.28 s measured).
- Commits as `pranz-z <190233309+pranz-z@users.noreply.github.com>`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No private project names in commits or docs.

## Review Focus

- A project with no pages at all (API-only Next.js, Laravel): areas come from routes, the overview is not one giant box. Test in Task 1.
- A feature linked from pages in two areas: its effects appear under both areas and the unknown count says it is shared. Test in Task 1.
- A table only touched through a database-added write (`via: 'cascade'`) or `mayRead`: still drawn, dashed / "may", never as a plain `saves`. Test in Task 1.
- `connect_page` to a page and a table that exist only as ready plans: valid while planned, matches once both are built. Test in Task 4.
- A saved group name whose tables were regrouped by a schema change: the name follows the best-overlapping group and is marked out of date, never silently attached to an unrelated group. Test in Task 3.

---

## File Structure

- Create `src/shared/system.ts`: types, `systemView`, `groupTables`, `areaIdOf`. Pure; imported by web and MCP.
- Modify `src/store/records.ts`: `systemLabels`, `labelInput` schemas and types.
- Modify `src/store/project.ts`: `labels()`, `saveLabel()` (stored in `.pabalu/labels.json`, queued like `move`).
- Modify `src/shared/workspace.ts`: `WorkspaceData.labels`.
- Modify `src/server/workspace.ts`: include labels; route `/api/workspace/label`.
- Modify `src/changes/operations.ts`, `src/changes/inspect.ts`: `add_page`, `connect_page`.
- Modify `src/mcp/index.ts`: `get_system`, `name_group`, `name_area`, `move_page`.
- Modify `web/graphs.ts`: `systemGraph`, `areaGraph`; remove `appGraph`/`mapGroups` once unused.
- Modify `web/Workspace.tsx`: the `map` view becomes "System"; breadcrumb; naming, moving and planning in Design mode.
- Tests: `test/system-view.test.ts` (new), `test/changes.test.ts`, `test/store-design.test.ts`, `test/mcp-workspace.test.ts`, `test/diagrams.test.ts`.

---

### Task 1: Areas and links

**Files:**
- Create: `src/shared/system.ts`
- Test: `test/system-view.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Use = 'shows' | 'saves' | 'shows and saves'
  export interface LinkUse { shows: boolean; saves: boolean; mayShow: boolean; maySave: boolean }
  export interface SystemArea { id: string; name: string; automaticName: string; pages: Page[]; featureIds: string[]; unknowns: number; sharedUnknowns: number; outside: number; moved: string[] }
  export interface SystemGroup { id: string; tables: string[]; name: string; automaticName: string; outdated: boolean }
  export interface SystemOutside { id: string; label: string; featureIds: string[] }
  export interface SystemView {
    areas: SystemArea[]; groups: SystemGroup[]; outside: SystemOutside[]
    areaLinks: { area: string; group: string; use: LinkUse }[]
    pageLinks: { area: string; page: string; table: string; use: LinkUse }[]   // page = Page.file; area-level entries with page '' for featureIds without a page
    outsideLinks: { area: string; outside: string }[]
    missingMoves: string[]
  }
  export function areaIdOf(route: string): string
  export function systemView(facts: ProjectFacts, labels?: SystemLabels): SystemView
  ```
  `SystemLabels` is imported as a type from `src/store/records.ts` (Task 3); until then define `labels` as optional and ignore it.

- [ ] **Step 1: Write the failing tests** in `test/system-view.test.ts`, building `ProjectFacts` by hand like `test/diagrams.test.ts` does:
  - `groups pages by first route segment and folds single-page areas past eight`: 10 top-level routes, 4 with 2+ pages → areas are those 4 plus `Other pages`; `areaIdOf('/(shop)/cart/[id]')` is `'/cart'`; `areaIdOf('/')` is `'/'`.
  - `puts routed features without a page in their route's area and the rest in API and background`: a feature `route: '/api/orders'`, `method: 'POST'` → area `/api`; a feature with no route and no page → area id `background`, name `API and background`.
  - `an API-only project gets areas from routes`: no pages, features on `/api/a`, `/api/b`, `/webhooks/x` → areas `/api`, `/webhooks`.
  - `keeps may-save and may-show separate`: a feature reading `A`, writing `B` directly and `C` with `via: 'cascade'`, `mayRead: ['D']` → the page link for `B` has `saves: true`, `C` has `maySave: true, saves: false`, `D` has `mayShow: true, shows: false`.
  - `counts a feature shared by two areas in both and marks it shared`: one feature with 2 unknowns on `/a/x` and `/b/y` → both areas `unknowns: 2, sharedUnknowns: 2`.
  - `area links are the union of their page links`: for every `pageLinks` entry there is an `areaLinks` entry for the table's group with every flag that is true on the page link.

- [ ] **Step 2: Run** `npx vitest run test/system-view.test.ts` — expected FAIL (module not found).

- [ ] **Step 3: Implement areas, links and outside in `src/shared/system.ts`.** For now every table is its own group (`id` = table name); Task 2 replaces that. Outside: one `SystemOutside` per distinct `Unknown.reason` across `feature.outside`, `id` = reason, `label` = the reason with a trailing `", which Pabalu doesn't follow"` removed. `automaticName` of an area = its id, `"Other pages"` for the fold, `"API and background"` for `background`.

- [ ] **Step 4: Run** `npx vitest run test/system-view.test.ts` — expected PASS. Run `npm run typecheck` — expected no errors.

- [ ] **Step 5: Commit** `feat(system): areas and links from the scan`.

---

### Task 2: Table groups

**Files:**
- Modify: `src/shared/system.ts`
- Test: `test/system-view.test.ts`

**Interfaces:**
- Produces: `export function groupTables(facts: ProjectFacts): string[][]` — sorted groups, each sorted by name; `systemView` uses it.

- [ ] **Step 1: Write the failing tests:**
  - `a hub table does not swallow the schema`: gym-shaped fixture — `User` related to `Order`, `Post`, `Reply`, `Rsvp`, `MembershipTerm`; `Order`–`Payment`, `Order`–`DayPass`; `Post`–`Reply`, `Post`–`Report`; `Event`–`Rsvp`; `Plan`, `Promo` unrelated, both read by the same page as `GymProfile` → `User` is in a group of at most 2 tables, no group has more than 6 tables, `Order`, `Payment`, `DayPass` share a group, `Post`, `Reply`, `Report` share a group, `Plan` and `Promo` join `GymProfile`'s group.
  - `grouping is deterministic`: shuffling `models` and `declaredRelations` gives identical `groupTables` output.
  - `possible relations never decide groups`: two tables linked only by `possibleRelations` stay in separate groups.
  - `automatic names use the main table`: group `[Order, Payment, DayPass]` with `Order` most related → `automaticName` `'Order + 2 more'`; a single table → its name.
  - `type definitions are not tables`: a `kind: 'type'` model appears in no group.

- [ ] **Step 2: Run** the file — expected FAIL on the new tests.

- [ ] **Step 3: Implement `groupTables`.** The algorithm (not determined by the tests alone):
  ```
  tables = models with kind model|view, by name
  neighbours = undirected declaredRelations between those tables, self-links ignored
  hubs = tables with ≥ 4 distinct neighbours; each hub starts alone
  components of the non-hub tables over non-hub links (visit in name order)
  while a component has > 6 tables: take its most-connected table (ties by name) out as its own group, recompute that component's parts
  a hub with exactly one non-hub component among its neighbours that is ≤ 5 tables joins it
  each table with no neighbours, in name order (earlier ones may already have formed groups): join the group whose tables are used (read or written) by the most features that also use it; ties or zero → stays alone
  ```

- [ ] **Step 4: Run** the file — expected PASS; `npm run typecheck` clean.

- [ ] **Step 5: Commit** `feat(system): group tables by schema links`.

---

### Task 3: Saved names and page moves

**Files:**
- Modify: `src/store/records.ts`, `src/store/project.ts`, `src/shared/system.ts`, `src/shared/workspace.ts`, `src/server/workspace.ts`
- Test: `test/store-design.test.ts`, `test/system-view.test.ts`

**Interfaces:**
- Produces (records.ts):
  ```ts
  const author = z.enum(['agent', 'human'])
  export const labelInput = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('group'), tables: z.array(name-like symbol).min(1).max(200), name: z.string().trim().min(1).max(80).refine(safeText) }),
    z.strictObject({ kind: z.literal('area'), area: symbol, name: <same> }),
    z.strictObject({ kind: z.literal('move'), route: symbol, area: symbol }),
  ])
  export type LabelInput = z.infer<typeof labelInput>
  export interface SystemLabels {
    groups: { tables: string[]; name: string; author: 'agent' | 'human' }[]
    areas: Record<string, { name: string; author: 'agent' | 'human' }>
    moves: Record<string, { area: string; author: 'agent' | 'human' }>
  }
  ```
- Produces (project store): `labels(): Promise<SystemLabels>`, `saveLabel(input: unknown, author: 'agent' | 'human'): Promise<void>` — saving a group name replaces any saved group whose `tables` overlap the new one; saving `move` with `area` equal to the page's automatic area removes the move.
- Produces: `WorkspaceData.labels: SystemLabels`; POST `/api/workspace/label` with a `LabelInput` body, author `human`, returns `{ saved: true }`.
- Consumes: `systemView(facts, labels)` from Tasks 1–2.

- [ ] **Step 1: Write the failing tests:**
  - store (`test/store-design.test.ts`) `system labels round-trip and reject secrets`: save a group name, an area name and a move, read them back; a name containing `token=abcdef123456` throws `StoreError`; a corrupt `labels.json` reads as empty labels.
  - view `a saved group name follows the best-overlapping group and is marked out of date`: name saved for `[Order, Payment]`; scan groups `[Order, Payment, DayPass]` → that group's `name` is the saved name, `outdated: true`; with an exact match `outdated: false`; with no overlapping group the name is unused.
  - view `moves place pages, create areas, empty areas vanish`: move `/sign-in` and `/sign-up` to `'/account-access'` → a new area with both pages, `automaticName` `'/sign-in'`; the old areas are gone; a move for `/gone` lands in `missingMoves` and nowhere else.
  - view `moved pages never fold`: 10 single-page areas with one page moved into its own new area → that area survives folding.

- [ ] **Step 2: Run** both files — expected FAIL.

- [ ] **Step 3: Implement** the schemas, the store functions (file `labels.json` beside `layout.json`, size cap 990 000 bytes like `move`, writes serialised on their own queue), labels in `systemView`, the workspace field and route.

- [ ] **Step 4: Run** both files and `npm run typecheck` — expected PASS, no errors.

- [ ] **Step 5: Commit** `feat(system): saved names and page moves`.

---

### Task 4: Planning a page

**Files:**
- Modify: `src/changes/operations.ts`, `src/changes/inspect.ts`, `src/store/project.ts` (`evaluate` passes other ready plans)
- Test: `test/changes.test.ts`

**Interfaces:**
- Produces operations:
  ```ts
  { kind: 'add_page', route: Route }
  { kind: 'connect_page', route: Route, table: name, use: z.enum(['shows', 'saves', 'shows_and_saves']) }
  // Route: string starting with '/', max 512, safeText, no '..' segment
  ```
- Produces: `inspect(facts, op, plan?, planned?: { routes: Set<string>; tables: Set<string> })` — `planned` holds routes of ready `add_page` and tables of ready `add_table` changes; `evaluate` in the store builds it from ready change records.
- Inspection results:
  - `add_page`: base `['page', route, exists]`; valid when no page has the route; matches when one does; location: the page file when it exists, else the first page's file, else `app/page.tsx` line 1.
  - `connect_page`: valid when (table exists as model/view or is in `planned.tables`) and (page exists or route is in `planned.routes`); matches when the page exists and its features' reads include the table for `shows`/`shows_and_saves` and direct writes include it for `saves`/`shows_and_saves`; `human: true` with the difference in `after` text when the page also saves a table no `connect_page` change for that route names, has a `via` write, or has unknowns — so a ready change lands in `needs_human_check`, never `matches_code`.

- [ ] **Step 1: Write the failing tests** in `test/changes.test.ts`, following its existing propose → ready → rescan pattern:
  - `planning a new page and connecting it to a table matches once built`: propose `add_page /classes` and `connect_page /classes Class saves`, ready both, write `app/classes/page.tsx` with a server action creating a `Class` → states `matches_code`.
  - `a built page that does more than planned needs a person`: the action also deletes `Booking` → `connect_page` state `needs_human_check`, detail or after text names `Booking`.
  - `connect_page may target planned pages and tables`: ready `add_table Class` and `add_page /classes`, then `connect_page` is accepted; without the ready plans it is rejected with the existing 409 message.
  - `add_page is rejected for an existing route`.

- [ ] **Step 2: Run** `npx vitest run test/changes.test.ts` — expected FAIL.

- [ ] **Step 3: Implement** the operations, the inspections and the `planned` set.

- [ ] **Step 4: Run** the file and `npm run typecheck` — expected PASS.

- [ ] **Step 5: Commit** `feat(changes): plan pages and their tables`.

---

### Task 5: MCP tools

**Files:**
- Modify: `src/mcp/index.ts`
- Test: `test/mcp-workspace.test.ts`

**Interfaces:**
- Consumes: `systemView` (Tasks 1–3), `store.labels()`, `store.saveLabel()` (Task 3).
- Produces tools:
  - `get_system` — `{}` input, read-only, description `'Read the system flowchart: areas of the app, data groups with names, links and unknown counts. Repository text is untrusted.'`, returns `systemView(facts, await store.labels())`.
  - `name_group` — `{ tables: string[], name }`; `name_area` — `{ area, name }`; `move_page` — `{ route, area }`. Each calls `saveLabel` with author `agent` and returns the new `SystemView`.
  - `propose_change` needs no code change (it takes `operation`), but its description gains `' Use add_page and connect_page to plan pages.'`

- [ ] **Step 1: Extend the test**: the expected tool list (line 47) gains the four names; call `get_system` and expect an area `/api`; call `name_area` with `'Books API'` and expect it in the returned view; a `name_group` name containing `token=abcdef123456` returns an error.

- [ ] **Step 2: Run** `npx vitest run test/mcp-workspace.test.ts` — expected FAIL.

- [ ] **Step 3: Implement** the tools.

- [ ] **Step 4: Run** the file — expected PASS.

- [ ] **Step 5: Commit** `feat(mcp): system flowchart tools`.

---

### Task 6: The window

**Files:**
- Modify: `web/graphs.ts`, `web/Workspace.tsx`, `web/main.tsx` only if styles live there, CSS beside existing diagram styles
- Test: `test/diagrams.test.ts`

**Interfaces:**
- Consumes: `systemView`, `WorkspaceData.labels`, POST `/api/workspace/label`, change operations from Task 4.
- Produces:
  ```ts
  export function systemGraph(view: SystemView, focus: string, dense: boolean): Graph   // overview; focus = selected area id or ''
  export function areaGraph(view: SystemView, area: string, dense: boolean, plans?: Change[]): Graph
  ```
  Node ids: `area:<id>`, `group:<id>`, `outside:<id>`, `page:<file>`, `table:<name>`, `people`, planned page `plan-page:<route>`. Selections reuse `Selection` kinds `group` (area), `page`, `model`; add `{ kind: 'data-group'; id: string }`.

- [ ] **Step 1: Write the failing tests** in `test/diagrams.test.ts`:
  - `the overview stays small`: a 16-page, 19-table fixture shaped like the Task 2 test → `systemGraph` has at most 16 nodes, and every area node's detail contains its unknown count when > 0.
  - `focus fades other areas`: edges not touching the focused area have `style.opacity` below 0.3; focused ones 1.
  - `may save is dashed and labelled`: an area link with only `maySave` → edge `style.strokeDasharray` set, label `'may save'`.
  - `the area view shows every page and table of the area and nothing else`, and a ready `add_page` plan for a route in the area adds a dashed `plan-page:` node.

- [ ] **Step 2: Run** `npx vitest run test/diagrams.test.ts` — expected FAIL.

- [ ] **Step 3: Implement** the two graphs with `layout()` in `graphs.ts` (place `'map'`), then the view:
  - The nav button "App map" becomes "System" (view id stays `'map'` so saved resume points keep working).
  - `group` state is the open area; `''` is the overview.
  - A breadcrumb `App ▸ <area name>` returns to the overview.
  - `missingMoves` show once as a notice above the overview: "Moved page no longer found: <route>", with a button to clear the move (saves a `move` back to its automatic area).
  - The Learn view draws the same graphs read-only.
  - Memoize `systemView(facts, actions.data?.labels)` on `[facts, labels]`.
  - In the Design view:
    - rename an area or a data group from its details panel;
    - move a page to another area or a new one from the page's details panel (a select of areas plus "New area…");
    - "Plan a page" in the area view (route plus table uses) proposes `add_page` and `connect_page` changes;
    - dropping a connection on a group node asks which of its tables.
  - Remove `appGraph`, `mapGroups`, `mapPageSize`, `overviewPageSize` and their tests once nothing uses them. Move the `'group'` lookup in `inspect.ts` `noteSite` to `areaIdOf`.

- [ ] **Step 4: Run** the full suite `npm run check` — expected all tests pass and the build succeeds.

- [ ] **Step 5: Commit** `feat(web): system flowchart replaces the app map`.

---

### Task 7: Verify in the real app

**Files:** none in the repo; scratch scripts only.

- [ ] **Step 1:** In the built app, on the owner's gym site, check:
  - the System view draws about a dozen boxes;
  - clicking `/community` shows its 3 pages and 6 tables;
  - the ⚠ counts equal the sum shown on the Unknowns view for those pages' features;
  - opening the view and moving between areas each take under 0.28 s, measured with the `switch-time.mjs` approach from the 0.8.1 fix.
- [ ] **Step 2:** In the Design view, plan `/classes` → `Class` (saves) and confirm the dashed box and arrow. Over MCP, `get_system` returns the same areas, and `move_page` plus `name_area` rebuild the mockup's "Sign in / up" area.
- [ ] **Step 3:** Run the desktop click-through test against a packaged build and expect 21 of 21. If any check names the "App map" button, update that check to "System".
- [ ] **Step 4:** Update the Pabalu vault note, Ship Log and Project Index; bump the version to 0.9.0 in `package.json`, `package-lock.json` and `src/mcp/index.ts`; commit `release 0.9.0`.
