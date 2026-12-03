# Scan Speed and Partial Results Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut the safety sweep's repeated searches without changing any result, and show a read-only live workspace while a local folder scan runs, keeping what finished if the 90 s limit is hit.

**Architecture:** The sweep remembers, per feature, which nodes a finished capability search proved cannot reach a client, and falls back to a full search whenever skipping could hide a limit hit. The engine reports a skeleton (everything but features) and one event per traced entry. The scan worker forwards both, and `scanFolder` assembles a partial `ProjectView` through a pure `PartialScan` class. The server exposes the partial view by revision, and the web app renders `Workspace` read-only with a scanning or stopped bar.

**Tech Stack:** TypeScript ESM, ts-morph, Node worker_threads, React 19, vitest, playwright-core.

**Spec:** `docs/superpowers/specs/2026-12-03-scan-speed-design.md`

## Global Constraints

- No new dependencies.
- Identical final results on all seven recorded projects: SHA-256 of `JSON.stringify(facts)` from `scanProject`, before (main `b747091`) and after, on one thread and with automatic workers.
- The final `ProjectFacts` is built exactly as today. It is never assembled from streamed pieces.
- The CLI, the MCP server, `scanRepository`, the samples, saved scans and `workspace.ts` rescans keep today's all-or-error behavior. Only the app server's local folder scans opt into partial results.
- Copy, verbatim: "Still scanning · {traced} of {total} features traced", "Not traced yet", "Scan stopped at the 90-second limit · {traced} of {total} features traced", "Not traced (scan stopped)", "Scan again".
- A stopped project is read-only. It has no `workspaceId` and no store, gets no `persistScan`, no `rememberScan` and no AI facts, and export is off.
- `npm run check` passes. The known `design-boards-browser` failure ("Try the bundled sample") is reported, not fixed.
- The self-sample guard keeps every AI-read fact "checked".

## Review Focus

1. The limit hits while every entry is traced but the final message hasn't arrived. The project must still show as stopped, not complete (Task 3 test `stopped after all entries are traced stays stopped`).
2. A feature dropped by the "shown" filter. It counts toward `traced`, never appears as a row and never stays "Not traced yet" (Task 3 test `dropped features count as traced and leave no row`).
3. A user cancels or opens another project mid-scan. The late partial updates from the old scan must not replace the new state (Task 4 test `updates from a superseded scan are ignored`).
4. The scan finishes while a feature is selected in the partial view. The same feature stays selected when it exists in the final project (Task 5 browser check).
5. A Laravel-only project, whose features arrive only at the end. The skeleton shows with 0 of 0 entries and then completes normally (Task 2 test `laravel features arrive with the final result`).

---

### Task 1: Sweep reuses settled capability searches

**Files:**
- Modify: `src/engine/sweep/origins.ts` (`buildOrigins`, `forEntry`, `traceCapability`)
- Modify: `src/engine/sweep/index.ts` (`createSweep` passes options through)
- Test: `test/sweep-reuse.test.ts`

**Interfaces:**
- Produces: `buildOrigins(project: Project, generated: ReadonlySet<string>, options?: { searchLimit?: number; reuse?: boolean }): ...` with defaults `searchLimit = 30_000` and `reuse = true`. `createSweep(project, generated, options?)` uses the same options. The limit replaces the literal `30_000` in `traceCapability` only.

- [ ] **Step 1: Write the failing test.** `test/sweep-reuse.test.ts` builds a project with `compiler(new Map(Object.entries(files)), [])` from `src/engine/project/compiler.ts` for two file sets: `largeProjectFiles()`, and a no-database set of five modules whose helpers call each other in a chain and pass callbacks. For each set and for `searchLimit` in `[30_000, 25, 5]`, it creates `buildOrigins(project, new Set(), { searchLimit, reuse })` for `reuse` true and false. It calls `forEntry(() => true, new Set())` on each, then asserts that for every `CallExpression` and `PropertyAccessExpression` node in source order, `capability(node)` and `capability(node, true)` are equal between the two. Name it `reuse gives the same capability answers as a fresh search, including at the limit`. It fails because `buildOrigins` takes no options.
- [ ] **Step 2: Run it.** `npx vitest run test/sweep-reuse.test.ts`. Expected: FAIL, because `buildOrigins` takes no options and `forEntry(...).stats` doesn't exist. The test also asserts `stats().skipped > 0` with `reuse: true` on the chain set, and `stats().reruns > 0` at `searchLimit: 5`. `stats(): { skipped: number; reruns: number }` is added to `forEntry`'s return.
- [ ] **Step 3: Implement.** Port the spike in `.work/speed` (patch at the session scratchpad `spike.patch`). Per `forEntry`, keep one `Map<Node, { search: number; size: number }>` per `contents` flag. `search(start, contents, skip)` returns `{ result, seen }`. `traceCapability` skips nodes in the map, sums each skipped search's `size` once, and reruns without skipping when `seen.size + bound >= searchLimit`. Only a "not found" result records its `seen` nodes with `size = seen.size + bound`. With `reuse: false` it never skips.
- [ ] **Step 4: Run.** `npx vitest run test/sweep-reuse.test.ts test/engine.test.ts test/regressions.test.ts test/precision-regressions.test.ts`. Expected: PASS, with `skipped > 0` for the chain set and `reruns > 0` for `searchLimit: 5`.
- [ ] **Step 5: Commit.** `perf(sweep): reuse capability searches a feature already settled`

### Task 2: Engine reports a skeleton and each traced entry

**Files:**
- Modify: `src/engine/index.ts` (`ScanOptions`, `scanProject`, `inWorkers`, `analyzeShard`, `analyze`, `withInfrastructure`)
- Modify: `src/engine/shard.ts`
- Test: `test/parallel-scan.test.ts` (built engine, as today)

**Interfaces:**
- Produces, in `src/engine/index.ts`:
  - `export interface ScanEntry { id: string; name: string; file: string; line: number; route?: string; method?: string; kind?: NextEntryKind }`
  - `export interface ScanSkeleton { facts: Omit<ProjectFacts, 'features' | 'symbolHashes'>; entries: ScanEntry[] }`. `facts.pages[].featureIds` is unfiltered. `infrastructure`, `pipeline`, `unparsedFiles` and `reviewEvidenceVersion` are set as `withInfrastructure` sets them.
  - `export interface FeatureEvent { at: number; id: string; feature?: Feature }`. `feature` is absent when the "shown" filter drops it.
  - `ScanOptions.onSkeleton?(skeleton: ScanSkeleton): void` and `ScanOptions.onFeature?(event: FeatureEvent): void`.
- Shards: shard 0 posts `{ skeleton }` once. Every shard posts `{ feature: FeatureEvent }` per kept entry, then `{ result }` as today. `inWorkers` forwards these to the callbacks. A shard's `drizzleDatabase` for the skeleton comes from the same values `analyze` returns.

- [ ] **Step 1: Write the failing tests** in `test/parallel-scan.test.ts`, on the same fixture and build:
  - `streamed features match the final result on one thread and in workers`. For `workers` in `[1, 3]`, collect the skeleton and events. Assert: `onSkeleton` is called exactly once, before any event; the event `at` values are exactly `0..entries.length-1`, each once; `events.filter(e => e.feature).sort(by at).map(e => e.feature)` deep-equals the final `facts.features`; the skeleton facts deep-equal the final facts without `features` and `symbolHashes`, after filtering page `featureIds` to final feature ids; `JSON.stringify(final)` equals the no-callback result.
  - `laravel features arrive with the final result`. On a Laravel fixture from `test/laravel.test.ts`, the skeleton has `entries: []`, no events fire, and the final features are unchanged.
- [ ] **Step 2: Run.** `npx vitest run test/parallel-scan.test.ts` should FAIL (callbacks never called).
- [ ] **Step 3: Implement.** In `analyze`, after `discoverEntries` and the schema reads, and before the feature loop, call an internal `onSkeleton` with the shard-independent facts, the entries mapped to `ScanEntry`, and `drizzleDatabase`. In `scanProject`, wrap that to add infrastructure, pipeline and the rest exactly as `withInfrastructure` computes them, so a shared helper is used by both. Decide the "shown" test per feature inside the loop with the existing predicate, and emit a `FeatureEvent` per kept entry. The final result is untouched.
- [ ] **Step 4: Run.** `npx vitest run test/parallel-scan.test.ts test/engine.test.ts test/laravel.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(engine): report the project skeleton and each traced entry during a scan`

### Task 3: Partial scan assembly and the time limit in `scanFolder`

**Files:**
- Create: `src/server/partial.ts` (`PartialScan`)
- Modify: `src/server/scan-worker.ts`, `src/server/scan.ts`, `src/shared/local.ts`
- Modify callers: `src/cli/run.ts`, `src/mcp/index.ts`, `src/server/workspace.ts`, `src/server/index.ts` (signature only in this task)
- Test: `test/partial-scan.test.ts` (unit, `PartialScan`) and `test/partial-folder.test.ts` (built output, `scanFolder`)

**Interfaces:**
- Consumes: `ScanSkeleton`, `FeatureEvent`, `ScanEntry` from Task 2.
- Produces:
  - `src/shared/local.ts`: `export interface ScanProgress { traced: number; total: number; stopped?: 'time-limit'; untraced: { id: string; name: string; file: string; line: number; route?: string; method?: string }[] }` and `ProjectView.scanProgress?: ScanProgress`.
  - `src/server/partial.ts`: `class PartialScan { constructor(name: string, folder: FolderInfo | undefined); sources(files: Map<string, string[]>): void; skeleton(s: ScanSkeleton): void; feature(e: FeatureEvent): void; readonly ready: boolean; view(stopped?: 'time-limit'): Snapshot }`. `view()` returns a read-only `ProjectView` with features in entry order, page `featureIds` filtered to visible features, and `scanProgress` set.
  - `scanFolder(path, onProgress?, signal?, fixedRoot = false, options: { timeoutMs?: number; partial?: { onUpdate(snapshot: Snapshot): void; stopWhen?(progress: { traced: number; total: number }): boolean } } = {})`. `stopWhen` is a test hook that behaves exactly like the limit being hit.
  - Worker messages add `{ phase: 'sources', sourceFiles }`, `{ phase: 'skeleton', skeleton, folder }` and `{ phase: 'feature', event }`. `folder` comes from `inspectFolder` on the skeleton.

- [ ] **Step 1: Write the failing unit tests** in `test/partial-scan.test.ts`:
  - `features appear in entry order whatever order they arrive`. Feed events `at` 2, 0, 1. `view().project.facts.features` ids are in entry order, and `scanProgress` is `{ traced: 3, total: 3, untraced: [] }`.
  - `dropped features count as traced and leave no row`. An event with no `feature` gives `traced` +1, no feature and no untraced entry.
  - `untraced entries are listed until traced`. With 3 entries and 1 event, `untraced` has the other 2 in entry order.
  - `stopped after all entries are traced stays stopped`. All events arrive, then `view('time-limit')` has `scanProgress.stopped === 'time-limit'` and `traced === total`.
  - `page links point only to visible features`. A page linked to a dropped and an untraced feature keeps neither, and keeps the traced one.
- [ ] **Step 2: Run.** `npx vitest run test/partial-scan.test.ts` should FAIL (module missing).
- [ ] **Step 3: Implement `PartialScan`**, then wire `scan-worker.ts`. Post `sources` from the `onFiles` callback (the same filtering as today). Post `skeleton` and `feature` from the new callbacks. Keep `ready` as today, still carrying `sourceFiles` so non-partial callers are unchanged. In `scanFolder`, with `partial` set, feed every message to a `PartialScan`, call `onUpdate` at most every 500 ms (plus once on the skeleton), and on the limit or `stopWhen`: if `ready`, terminate the worker and resolve `partial.view('time-limit')`; otherwise reject with today's "took too long" error. Without `partial`, keep today's behavior byte for byte. Update the callers to the options object.
- [ ] **Step 4: Write and run the integration tests** in `test/partial-folder.test.ts` (built output, the pattern of `test/ai-server.test.ts`):
  - `partial updates end in the same result as a plain scan`. Using `largeProjectFiles()`, `scanFolder(root, undefined, undefined, false, { partial: { onUpdate } })` gives `JSON.stringify(facts)` equal to a plain `scanFolder(root)`, and every update has `readOnly: true` and `traced <= total`.
  - `stopWhen keeps what finished`. `stopWhen: p => p.traced >= 5` resolves with `scanProgress.stopped === 'time-limit'`, `traced >= 5`, `traced < total`, features `<= traced`, and `linesById` filled.
  - `a limit before the skeleton is still an error`. `timeoutMs: 1` rejects with "The scan took too long. Try opening a smaller folder."

  Run `npx vitest run test/partial-scan.test.ts test/partial-folder.test.ts test/ai-server.test.ts test/release.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(scan): partial results and a kept stopped scan for local folders`

### Task 4: Server state, partial endpoint and the stopped project

**Files:**
- Modify: `src/server/index.ts`, `src/shared/local.ts` (`ScanStatus`)
- Test: `test/partial-server.test.ts`

**Interfaces:**
- Consumes: `scanFolder` options and `ScanProgress` from Task 3.
- Produces:
  - `ScanStatus` `scanning` becomes `{ phase: 'scanning'; message: string; revision?: number; progress?: { traced: number; total: number } }`.
  - `GET /api/scan/partial` returns `200` with the partial `ProjectView` while it exists, and `404` otherwise.
  - Server option `scan?: { timeoutMs?: number; stopWhen?(p: { traced: number; total: number }): boolean }` (tests only). The default limit is 90,000.
  - While scanning, `snapshot` holds the partial Snapshot so `GET /api/source` (snippets) works. `/api/workspace/*` answers 403 because the project is read-only, and `/api/export` answers 409 "Wait for the scan to finish before exporting." for partial or stopped projects.

- [ ] **Step 1: Write the failing tests** in `test/partial-server.test.ts`, with `openServer` on `largeProjectFiles()` (the setup of `test/release.test.ts`):
  - `the partial project is served by revision while scanning`. Poll `state` until `revision` is defined. `GET scan/partial` has `scanProgress.total === 60` and `readOnly: true`. The final `ready` project has no `scanProgress`.
  - `a stopped scan is kept, read-only and not saved`. With `scan: { stopWhen: p => p.traced >= 5 }`, the state reaches `ready` with `scanProgress.stopped === 'time-limit'`. It has no `workspaceId`, `export` returns 409, and the library has no saved scan for it (`library.loadScan` rejects or returns undefined). Reopening it from the library starts a fresh scan.
  - `updates from a superseded scan are ignored`. Start a scan, then start another on a second fixture before the first one's skeleton. `scan/partial` and `ready` only ever show the second project's name.
- [ ] **Step 2: Run.** `npx vitest run test/partial-server.test.ts` should FAIL.
- [ ] **Step 3: Implement** in `start()`. Pass `{ timeoutMs, partial: { onUpdate, stopWhen } }` for `typeof source === 'string'` sources only, and only when the scan isn't a sample. `onUpdate` checks `active === current`, stores the partial snapshot and bumps `revision`. A resolved result with `scanProgress?.stopped` skips the store, `rememberScan`, `persistScan` and `attachAiFacts`, but still calls `library.remember`.
- [ ] **Step 4: Run.** `npx vitest run test/partial-server.test.ts test/local-product.test.ts test/release.test.ts test/project-library.test.ts test/saved-scan.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(server): serve the partial project and keep a stopped scan read-only`

### Task 5: Live workspace and stopped bar in the web app

**Files:**
- Modify: `web/main.tsx`, `web/Workspace.tsx`, `web/FeatureExplorer.tsx`, `web/api.ts` (if a helper is needed), `web/workbench.css`
- Create: `test/partial-browser.mjs` (Playwright script in the style of `test/review-browser.mjs`)

**Interfaces:**
- Consumes: `GET /api/scan/partial`, `ScanStatus.revision/progress`, `ProjectView.scanProgress`, and the `scan` server option.
- Produces: `Workspace` prop `scanning?: { onCancel(): void }`. With `scanning` set or `project.scanProgress` present, Workspace hides editing, Design actions and Export, and shows the bar. `FeatureExplorer` prop `untraced?: ScanProgress['untraced']; stopped?: boolean` renders muted rows that can't be opened.

- [ ] **Step 1: Write the browser script** `test/partial-browser.mjs`. Start `openServer` on a copy of `largeProjectFiles()` with `scan: { stopWhen: p => p.traced >= 20 }`, wrapped so that it resolves only after a 3 s pause (`stopWhen` is synchronous, so it holds a timestamp of the first call). Assert, in order:
  1. A `role="status"` element with text matching `/Still scanning · \d+ of 60 features traced/` appears.
  2. At least one "Not traced yet" row is visible and is not a button.
  3. The user opens a traced feature, which is kept.
  4. The status text then matches `/Scan stopped at the 90-second limit · \d+ of 60 features traced/`, the same feature is still selected, a "Not traced (scan stopped)" row is visible, a "Scan again" button is visible, and no "Download HTML" button exists.
  5. Clicking "Scan again" with the hook removed reaches the full workspace without the bar.
- [ ] **Step 2: Run.** `npm run build; node test/partial-browser.mjs` should FAIL at assertion 1.
- [ ] **Step 3: Implement.** In `LocalApp`, when `scan.phase === 'scanning'` and `revision` changes, fetch `scan/partial` and render `Workspace` with `scanning` instead of the setup screen. Keep polling at 650 ms. Keep the user's view and selected feature across the switch to `ready`, either by lifting that state out of `Workspace` for the scanning-to-ready transition or by keying `Workspace` on the library id rather than `workspaceId` during it. "Scan again" calls the existing `library/open` with `refresh: true`.
- [ ] **Step 4: Run.** `npm run build; node test/partial-browser.mjs; node test/review-browser.mjs; node test/modular-workspace-browser.mjs`. Expected: the new script exits 0 and the two existing ones still pass.
- [ ] **Step 5: Commit.** `feat(web): live read-only workspace while scanning and a stopped-scan bar`

### Task 6: Measurement script, validation doc and full check

**Files:**
- Create: `scripts/measure-scan.mjs`, `docs/scan-speed-validation.md`
- Modify: `docs/SPEC.md` (one paragraph on partial scans), `README.md` only if it states scan limits

**Interfaces:**
- Produces: `node scripts/measure-scan.mjs <engineDist> <projectDir> <workers|auto>` prints one JSON line `{ seconds, workers, features, reads, writes, unknowns, featuresSha, factsSha }`. With `--app <serverDist> --limit <ms>`, it times `scanFolder` instead and adds `{ ok, stopped?, traced?, total? }`.

- [ ] **Step 1: Build both sides.** Build main `b747091` (`git worktree add` a temporary checkout or `git archive`) into `.work/speed/base`, and this branch into `.work/speed/after`.
- [ ] **Step 2: Measure.** For each of the seven sanitized copies (paths and exclusions as in the spec), on one thread and `auto`, run both builds. Then run the app path for resort-booking with the 90 s limit (twice each), and a forced stop with `--limit 10000` on the after build.
- [ ] **Step 3: Write `docs/scan-speed-validation.md`** with only the measured numbers: the two tables, the forced-stop result, the machine (thread count, Node version) and the dates. Any hash mismatch blocks the PR: stop and report it.
- [ ] **Step 4: Run the full check.** `npm run check`. Expected: typecheck, tests and build pass, and bundle-sample reports all AI facts checked. Then run the other browser scripts the repo has, and record `design-boards-browser` as the known pre-existing failure.
- [ ] **Step 5: Commit.** `docs: measured scan speed and partial results validation`
