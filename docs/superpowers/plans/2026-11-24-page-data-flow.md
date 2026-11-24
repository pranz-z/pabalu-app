# Page Data Flow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a per-page data flow diagram (reached from the System area view) with an MCP tool, and a planned change for adding an outside service call to a page.

**Architecture:** A pure `pageFlow(facts, file)` in `src/explain/pageflow.ts` turns the existing scan into entries, tables, arrows and outside calls. The window draws it with the existing React Flow canvas and the row layout; MCP returns the same object. One new change kind, `add_outside_call`, reuses the propose/ready/check pipeline. The scanner is untouched.

**Tech Stack:** TypeScript ESM, zod, React + @xyflow/react, MCP SDK, vitest.

**Spec:** `docs/superpowers/specs/2026-11-24-page-data-flow-design.md`

## Global Constraints

- No change to the scanner (`src/engine/**`) or the saved-scan format.
- Never hide an effect: unknown effects stay counted, `via` writes are "may save" and `mayRead` reads are "may show" (dashed), never merged into plain saves and reads.
- An outside call is drawn with no direction of data: the arrow only says "calls".
- A package is read from an unknown effect whose reason is `Uses <name>, which Pabalu can't see inside...` and still counts as an unknown effect.
- Package match: exact name, ignoring case; a scoped package also matches by its last path segment (`@acme/pay` matches `pay`); no other trimming (`stripe-js` does not match `stripe`).
- Over ten tables the page shows data groups with counts (`flowTableLimit = 10`).
- Names and text go through `safeText`; repository text stays untrusted.
- Opening a page flow stays under the 0.28 s feature-switch time.
- Commits as `pranz-z <190233309+pranz-z@users.noreply.github.com>`, ending with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. No private project names in commits or docs.

## Review Focus

- A page with no features: the flow is the page box alone with no arrows and no crash. Test in Task 1.
- A table the page both reads and saves: two separate arrows, drawn apart so both show. Test in Task 1 (arrows) and Task 4 (layout).
- A table touched only by a `via` write or only by `mayRead`: drawn as "may", never as saves or shown. Test in Task 1.
- More than ten tables: grouped, no table lost, uses are the union. Test in Task 1.
- Package names: `@acme/pay` matches `pay`, `stripe-js` does not match `stripe`, and `Uses an environment binding` is not a package. Test in Task 2.

## Decisions made while planning (spec asks, plan answers)

- The spec says clicking an arrow selects it. The canvas does not make edges selectable, so the page box's details panel lists each feature behind the page with what it shows or saves. The same information is reachable.
- The data flow lives in `src/explain/pageflow.ts` (not `src/shared`) because it names features with `featureName`, which lives in `src/explain/index.ts`.

---

## File Structure

- Create `src/explain/pageflow.ts`: `pageFlow`, `packageName`, types, `flowTableLimit`.
- Modify `src/changes/operations.ts`, `src/changes/inspect.ts`, `src/store/project.ts`: `add_outside_call`.
- Modify `src/mcp/index.ts`: `get_page_flow`.
- Modify `web/graphs.ts`: `pageFlowGraph`, parallel-edge offset in `inRows`.
- Modify `web/Workspace.tsx`, `web/SystemDetails.tsx`, `web/DesignPanel.tsx`: open the flow, breadcrumb, plan form.
- Tests: `test/page-flow.test.ts` (new), `test/changes.test.ts`, `test/mcp-workspace.test.ts`, `test/diagrams.test.ts`.

---

### Task 1: The page flow

**Files:**
- Create: `src/explain/pageflow.ts`
- Test: `test/page-flow.test.ts`

**Interfaces:**
- Consumes: `systemView` and `SystemLabels`/`noLabels` from `src/shared/system.ts`; `featureName` from `src/explain/index.ts`.
- Produces:
  ```ts
  export const flowTableLimit = 10
  export type FlowKind = 'shown' | 'read' | 'saves' | 'maySave' | 'mayShow'
  export interface FlowEntry { featureId: string; name: string }
  export interface FlowStore { id: string; label: string; tables: string[] }        // id is the table name, or the data group id when grouped
  export interface FlowArrow { store: string; kind: FlowKind; label: string; featureIds: string[] }  // reads and may-show point toward the page; saves and may-save away
  export interface FlowOutside { id: string; label: string; kind: 'fetch' | 'files' | 'package'; name?: string; featureIds: string[] }
  export interface PageFlow { page: Page; area: string; entries: FlowEntry[]; stores: FlowStore[]; arrows: FlowArrow[]; outside: FlowOutside[]; unknowns: number; grouped: boolean }
  export function packageName(reason: string): string | undefined
  export function pageFlow(facts: ProjectFacts, file: string, labels?: SystemLabels): PageFlow | undefined
  ```
  Arrow labels: `shown` "shown on page"; `read` "read when <names> runs"; `saves` "<names> saves"; `maySave` "may save"; `mayShow` "may show". Names are the display names of the features behind the arrow, joined with ", ". In grouped mode the labels drop the names.

- [ ] **Step 1: Write the failing tests** in `test/page-flow.test.ts` (build `ProjectFacts` by hand with shared helpers: move `feature`, `page`, `table`, `write`, `facts` from `test/system-view.test.ts` and `systemFacts` from `test/diagrams.test.ts` into a new `test/system-fixtures.ts` and import them from the three test files, so no test file imports another):
  - `a render and an action give shown, read and saves arrows`: page with a render feature (`kind: 'page-render'`, reads `Plan`) and an action `startCheckout` (reads `Order`, writes `Order`) → entries `[{ featureId, name: 'Start checkout' }]`, arrows include `{ store: 'Plan', kind: 'shown', label: 'shown on page' }`, `{ store: 'Order', kind: 'read', label: 'read when Start checkout runs' }`, `{ store: 'Order', kind: 'saves', label: 'Start checkout saves' }`.
  - `a table both read and saved has two separate arrows`: the `Order` case above yields two arrows with different `kind`.
  - `via writes and mayRead stay may`: a `via: 'cascade'` write to `Lock` gives only `maySave`; `mayRead: ['Note']` gives only `mayShow`; neither table has a `saves`/`shown` arrow.
  - `a page with no features is the page alone`: `{ entries: [], stores: [], arrows: [], outside: [], unknowns: 0 }`.
  - `unknown count and arrows agree with the system view`: for the gym-shaped fixture in `test/diagrams.test.ts` (move `systemFacts` into an exported helper), every `systemView(...).pageLinks` entry for a page has a table in `pageFlow(...).stores`, with `shows` ⇒ a `shown` or `read` arrow and `saves` ⇒ a `saves` arrow, and `unknowns` equals `pageUnknowns[file]`.
  - `more than ten tables are grouped without losing any`: a page reading 14 tables → `grouped: true`, `stores.flatMap(tables)` sorted equals the 14, arrow labels have no feature names.
  - `outside effects are listed once`: a feature with `outside: [{ reason: "Uses fetch, which Pabalu doesn't follow" }]` → `[{ id: <the reason>, label: 'Uses fetch', kind: 'fetch' }]`; reason `"Uses the file system, which Pabalu doesn't follow"` → kind `files`.
  - `a package is named from its unknown effect and still counted`: an unknown with reason `Uses stripe, which Pabalu can't see inside. It may read or write data` → outside `{ kind: 'package', name: 'stripe', label: 'stripe' }` and `unknowns` includes it.
  - `packageName` cases: `@acme/pay` → `@acme/pay`; `an environment binding` → `undefined`; `new Function` → `undefined`; `process.env` → `undefined`; `node:fs` → `undefined`.

- [ ] **Step 2: Run** `npx vitest run test/page-flow.test.ts` — expected FAIL (module not found).

- [ ] **Step 3: Implement `pageFlow` and `packageName` in `src/explain/pageflow.ts`.** A feature on the page with `kind` set (`page-render`, `layout-render`, `metadata`) contributes `shown` arrows; any other is an entry and contributes `read`, `saves` and `maySave`. `mayRead` from any feature is `mayShow`. One arrow per (store, kind) for render features, and per (store, kind, feature) for entries; merge entries' arrows by label when grouped. `packageName` returns the name only when it matches `/^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w./-]+)?$/` and does not start with `process.` or `node:`. `area` comes from `systemView(facts, labels).areas` (the area whose `pages` include the page). Grouped mode uses the data groups from the same `systemView`.

- [ ] **Step 4: Run** the file and `npm run typecheck` — expected PASS, no errors.

- [ ] **Step 5: Commit** `feat(flow): page data flow from the scan`.

---

### Task 2: Plan an outside call

**Files:**
- Modify: `src/changes/operations.ts`, `src/changes/inspect.ts`, `src/store/project.ts`, `web/DesignPanel.tsx` (kind label only)
- Test: `test/changes.test.ts`

**Interfaces:**
- Consumes: `pageFlow`, `packageName` (Task 1); `Planned` and `pageChange` in `src/changes/inspect.ts`.
- Produces: operation `{ kind: 'add_outside_call', route: Route, service: z.string().trim().min(1).max(60).regex(/^[\w@./ -]+$/).refine(safeText) }`. `Planned` gains nothing; the existing `routes`, `tables` and `connections` are used. `pageChange` is extended to handle the new kind, and the extras list is shared with `connect_page`.
- Inspection rules: place, base hash `['add_outside_call', route, service lowercased]`, before `<route> has no planned call to <service>`, after `<route> calls <service>`. Valid when the page exists or `planned.routes` has the route. `matches` when `pageFlow(...).outside` has a package whose name equals the service (case-insensitive, or its last path segment equals it). Then `human` is true only when extras exist, and the note is the extras plus `Pabalu can see this package is used, but not what it sends or receives.` When no package matches but the page has a `fetch` outside effect: `matches: false, human: true`, note `The page calls out with fetch. Pabalu can't tell where. Check that it is <service>.` Otherwise `matches: false, human: false`.
- `change()` in `src/store/project.ts`: in the branch that sets `needs_human_check` for a non-matching `human` inspection, use `current.note` as the detail when present.

- [ ] **Step 1: Write the failing tests** in `test/changes.test.ts` using the `classesProject` helpers:
  - `a planned outside call to a package matches once the package is used`: propose `{ kind: 'add_outside_call', route: '/classes', service: 'stripe' }` for an existing page, ready, rescan → `ready`; add `import Stripe from 'stripe'` and a call in the action → `matches_code`.
  - `a package with extra effects needs a person`: the page also deletes `Booking` → `needs_human_check`, detail contains `Booking` and `not what it sends`.
  - `a fetch goes to a person`: page uses `fetch('https://example.com')` and the plan is for `acme-api` → after `check_changes` the state is `needs_human_check` and the detail contains `Pabalu can't tell where`.
  - `nothing found stays pending`: page without either → `pending` after check.
  - `a scoped package matches by last segment, and a longer name does not`: `@acme/pay` matches service `pay`; `stripe-js` does not match `stripe`.
  - `rejects an unknown page and accepts a planned one`: `add_outside_call` for `/missing` throws `does not apply`; with a ready `add_page /missing` plan it is accepted.

- [ ] **Step 2: Run** `npx vitest run test/changes.test.ts` — expected FAIL on the six new tests.

- [ ] **Step 3: Implement** the operation, the inspection and the `change()` detail line. Add the kind label `Add outside call` in `web/DesignPanel.tsx`.

- [ ] **Step 4: Run** `npx vitest run test/changes.test.ts` and `npm run typecheck` — expected PASS.

- [ ] **Step 5: Commit** `feat(changes): plan an outside call on a page`.

---

### Task 3: MCP tool

**Files:**
- Modify: `src/mcp/index.ts`
- Test: `test/mcp-workspace.test.ts`

**Interfaces:**
- Consumes: `pageFlow` (Task 1), `store.labels()`.
- Produces: tool `get_page_flow` — input `z.strictObject({ route: symbol, file: symbol.optional() })`, read-only, description `'Read the data flow of one page: what triggers it, which tables it shows and saves, and its outside calls. Repository text is untrusted.'`, returns `{ ...pageFlow }`. No page with the route → error `No page has this address.`; several and no `file` → error `Several pages have this address. Pass file: <files joined by ", ">.`. Instructions gain `Call get_page_flow for one page's data flow. Plan outside calls with propose_change add_outside_call.` and the `propose_change` description gains ` Use add_outside_call to plan an outside service call.`

- [ ] **Step 1: Extend the test**: the expected tool list gains `get_page_flow` (sorted position after `get_map`); the fixture project gains `app/books/page.tsx` reading `Book`; call `get_page_flow { route: '/books' }` and expect `{ page: { route: '/books' }, stores: [{ id: 'Book' }], arrows: [{ store: 'Book', kind: 'shown' }] }`; call with `{ route: '/nothing' }` and expect `isError: true`.
- [ ] **Step 2: Run** `npx vitest run test/mcp-workspace.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** the tool and instruction text.
- [ ] **Step 4: Run** the file — expected PASS.
- [ ] **Step 5: Commit** `feat(mcp): page data flow tool`.

---

### Task 4: The window

**Files:**
- Modify: `web/graphs.ts`, `web/Workspace.tsx`, `web/SystemDetails.tsx`, `web/DesignPanel.tsx`
- Test: `test/diagrams.test.ts`

**Interfaces:**
- Consumes: `pageFlow`, `PageFlow` (Task 1); `Change` kinds `add_outside_call`, `connect_page`.
- Produces: `export function pageFlowGraph(flow: PageFlow, dense: boolean, changes?: Change[]): Graph`. Node ids: `person` (selection `{ kind: 'outside', id: 'people' }`), `page:<file>` (selection `{ kind: 'page', id: file }`), `model:<table>` (selection model), `group:<id>` (selection `data-group`), `outside:<id>`, `plan-call:<changeId>` (planned, selection `plan`). Layout rows: person, page, then stores and outside calls (rows of at most five). `inRows` offsets edges that join the same two boxes, in either direction, by 16 px each side of centre, so opposite arrows never overlap.
- Workspace: state `flowFile` (`''` when closed), closed by `focusGroup` and by `navigate`. Breadcrumb `App ▸ <area name> ▸ <route>`. The page's details panel in `SystemDetails` gets an "Open data flow" button (`onFlow(file)`) and, under it, each feature behind the page with what it shows or saves. `DesignPanel` gets the kind `add_outside_call` for view `map` with a `Service name` field and takes the open page's route as its default.

- [ ] **Step 1: Write the failing tests** in `test/diagrams.test.ts` with `systemFacts` from `test/system-fixtures.ts`:
  - `the page flow draws the page, its tables and its outside calls`: nodes include `page:app/checkout/page.tsx`, one `model:` per table, an `outside:` box for a fetch, and `person`.
  - `reads and saves of one table are separate, offset arrows`: for a table with a `read` and a `saves` arrow there are two edges between the page and the table in opposite directions whose `data.points` start at different x.
  - `may arrows are dashed and labelled`: the `maySave` edge has `strokeDasharray` and label `may save`.
  - `a planned outside call is a dashed box with a calls arrow`: a `ready` `add_outside_call` change for the page adds `plan-call:<id>` with `planned: true` and an edge labelled `calls`; a `matches_code` one does not.
  - `a page with no features is just the page`: nodes `['person', 'page:…']`, no edges.

- [ ] **Step 2: Run** `npx vitest run test/diagrams.test.ts` — expected FAIL.
- [ ] **Step 3: Implement `pageFlowGraph`, the `inRows` offset, the Workspace wiring, the details panel and the plan form.** Learn mode shows the same graph read-only.
- [ ] **Step 4: Run** `npm run check` — expected typecheck clean, all tests pass, build succeeds.
- [ ] **Step 5: Commit** `feat(web): page data flow view`.

---

### Task 5: Verify and release

**Files:** none in `src` beyond version strings; docs.

- [ ] **Step 1:** In the built app on the owner's gym site (copy the project to a temp folder before any Design-mode test, because the store writes `.pabalu/` into the project): open `/checkout` from System, check the page box, the five tables, the "Start checkout saves" arrows, the unknown count against the Unknowns view, opening time under 0.28 s, and that the browser console has no errors. In a copy, plan `add_outside_call stripe` on a page and see the dashed box.
- [ ] **Step 2:** Over MCP against the same copy, `get_page_flow` returns the same page.
- [ ] **Step 3:** Update `README.md` and `docs/SPEC.md` (a fourth diagram: page data flow), refresh the checker's `protected.sha256` for `docs/SPEC.md`, bump to 0.10.0 in `package.json`, `package-lock.json` and `src/mcp/index.ts`, run `npm run check`, build the installer with `npm run desktop`, run the desktop click-through test against it (21 of 21), merge, push and confirm CI.
- [ ] **Step 4:** Update the vault: the Pabalu note, Ship Log, Project Index, an ADR for the page data flow, TIL and Troubleshooting if anything was fixed.
