# Scan speed and partial results: design

Date: 2026-12-03. Roadmap project 1 ([[Roadmap - Pabalu]] in the vault). Owner picked approach A (live workspace) on 2026-12-03.

## Why

Every reader added later (Firestore, Mongoose, SQL migrations...) adds work to the scan. Large AI-built apps already sat near or over the app's 90 s limit, and a scan that hits the limit today shows nothing at all. The owner wants two things:

1. Make the scan faster where the profile says it is slow, with results that do not change.
2. Make a long scan usable before it finishes, with a clear "still scanning" state, and keep what finished if the limit is hit.

## What the profile showed

Measured 2026-12-03 on sanitized copies of the seven recorded projects, on one 16-thread machine with Node 26.13.1. Full numbers are in `docs/scan-speed-validation.md`, which the PR adds.

- resort-booking on one thread took 199.2 s. 84% of that was the safety sweep (`src/engine/sweep`). 77% was `capability` → `traceCapability` in `sweep/origins.ts`.
- On resort-booking every capability search ends with "not found" after walking the same reference graph again. No search hit its 30,000-node limit.
- Parsing and compiling stayed small. The precise walk took about 22 s and is not the bottleneck.
- Through the app's real scan path (`scanFolder`: 512 MB worker, 4 shard workers, 90 s limit), resort-booking took 70.4 s and 71.2 s on main `b747091`. The roadmap's 220 s figure was measured earlier, under conditions nobody recorded.

## Goals

1. **Faster sweep, identical results.** For each recorded project, the SHA-256 of the full serialized `ProjectFacts` must be the same before and after, on one thread and with automatic workers.
2. **Live workspace.** As soon as the project's structure is known (stack, tables, pages, infrastructure, pipeline), the workspace opens read-only. Features appear as they are traced. A bar says "Still scanning: 41 of 66 features traced", with Cancel. Entries not traced yet are listed as "Not traced yet".
3. **Stopped-early result.** When the 90 s limit is hit, the app keeps what finished instead of showing an error. It says "Scan stopped at the 90-second limit: 50 of 66 features traced", lists the untraced entries, and offers "Scan again".
4. **Measured, not estimated.** Timings before and after for all seven projects, plus the app path for resort-booking, recorded in `docs/scan-speed-validation.md`.

## Non-goals

- Raising or removing the 90 s limit, or adding a "keep scanning" option.
- Making the precise walk faster, or changing its 30,000-step budget. Its "Precise analysis limit" unknowns (10,750 of resort-booking's 11,230) are a result-quality question for later.
- Changing the CLI or the MCP server. Both keep today's behavior: a full result or an error. Partial results are opt-in on `scanFolder` and only the desktop/local app server opts in.
- Caching across features (one feature's search reused by another). The searches depend on which call sites belong to each feature, so reuse across features is not safe without more work.
- Rescans after workspace edits (`src/server/workspace.ts`) stay full scans with no partial view.

## Anti-goals (failure even if it "works")

- Any change in a finished scan's results, including ordering.
- A partial or stopped scan that looks complete: saved to the library as a normal scan, recorded with `rememberScan`, used for AI-fact checks, or editable.
- An untraced feature that reads as "no database effects". Not traced must look different from traced-and-empty.

## Approaches considered (partial results)

- **A. Live workspace (picked).** Open the workspace early and fill features in as they finish. Usable during the scan, and it is what the roadmap asked for. The cost is streaming messages from the shard workers and a read-only partial state in the server and UI.
- **B. Live list.** Keep the scanning screen, show a running count and the names of finished features, and open the workspace at the end or at the limit. Smaller, but nothing can be explored during the scan.
- **C. Limit-only partial.** Show results only when the limit is hit. Dropped because it shows nothing while the scan runs.

## Design

### 1. Sweep: remember what was ruled out (`src/engine/sweep/origins.ts`)

The throwaway spike of this change produced the measured numbers.

- Within `forEntry` (one feature), keep two maps, one per `contents` flag, from node to `{ search, size }`. When a capability search finishes with "not found" and was not cut short, every node it visited gets an entry. `size` is an upper bound on how many nodes a search from that node can visit: the nodes this search visited, plus the bounds of earlier searches it skipped.
- A later search skips nodes in the map. Their reachable set has already been shown to contain no capability, and within one feature every input to the search is fixed: `inScope`, `queryResults`, `contents`, assignments and arguments.
- **Exactness guard:** if the nodes visited plus the summed bounds of the skipped searches (each counted once) reach 30,000, the skipping search might hide a limit hit that the original search would have reported. In that case, rerun the original search without skipping. Today's answer is reproduced by construction, not only on the recorded projects.
- `capability`'s per-start cache stays as it is.
- Tests (vitest, engine level): (a) a search that reuses a cleared node gives the same answer as a fresh walker; (b) the guard path, with the limit lowered through an internal parameter that defaults to 30,000 so a fixture can reach it, gives the original "may reach" result; (c) the existing sweep tests keep passing.

### 2. Streaming the scan (`src/engine/index.ts`, `shard.ts`, `src/server/scan-worker.ts`, `src/server/scan.ts`)

- `ScanOptions` gains `onSkeleton?(skeleton)` and `onFeature?(event)`.
  - **Skeleton:** everything in `ProjectFacts` except `features` and `symbolHashes`: stack, models, relations, pages (with unfiltered `featureIds`), diagnostics, schema files, infrastructure, pipeline and unparsed files. It also carries the list of entries to trace (`{ id, name, file, line, route?, method?, kind? }`, in entry order). Infrastructure needs `drizzleDatabase`, which is known before the feature loop, so the skeleton can call the same `readInfrastructure` and `readPipeline` with the same inputs.
  - **Feature event:** `{ at, id, feature? }`. `feature` is missing when the feature is dropped by the existing "shown" filter. That decision depends only on the feature itself, so it can be made per feature.
- Shard workers post one message per traced entry. The single-thread path calls the same callbacks. Laravel features, computed outside the entry loop, arrive at the end with the final result.
- The final `ProjectFacts` is built exactly as today. Streaming only adds messages, and the final object must not be assembled from the streamed pieces, so the identical-hash goal holds trivially.
- `scan-worker.ts` forwards `phase: 'skeleton'` and `phase: 'feature'` messages. It also sends the source lines (`sourceFiles`) right after file discovery instead of at the end, so code snippets work during the scan.
- `scanFolder`'s trailing `timeoutMs` parameter becomes an options object `{ timeoutMs?, partial?: { onUpdate(view) } }`, and the few callers (CLI, MCP, `scanRepository`, `workspace.ts`, tests) are updated. Without it, behavior is unchanged (CLI, MCP, workspace rescans). With it:
  - it keeps a partial `ProjectView` (skeleton facts + features traced so far, in entry order, + sources) and calls `onUpdate`, throttled to at most once every 500 ms;
  - when the time limit is hit, it terminates the worker and **resolves** with a Snapshot whose project carries `scanProgress: { traced, total, stopped: 'time-limit', untraced: Entry[] }`, instead of rejecting. Before resolving, page `featureIds` are filtered to the visible features, the same step `finish()` does.
  - If the limit hits before the skeleton arrived, it rejects as today: there is nothing to show.
  - If the limit hits after every entry was traced but before the final result (Laravel features, final assembly), it still resolves as stopped. `stopped` is set and the bar says the scan stopped while finishing up. "Partial" is decided by `stopped`, never by `traced < total`.
  - Cancel still rejects, as today.
  - Partial results cover local folder scans only. GitHub repository scans, the samples and saved-scan reuse keep today's flow: the setup screen, then full results or an error.
- New type in `src/shared/local.ts`: `ScanProgress = { traced: number; total: number; stopped?: 'time-limit'; untraced: { id; name; file; line; route?; method? }[] }`. It goes on `ProjectView.scanProgress?`. `traced` counts traced entries, including dropped ones, so it reaches `total` exactly.

### 3. Server state (`src/server/index.ts`)

- `ScanStatus` `scanning` gains `revision?: number` and `progress?: { traced, total }`. The partial project is not sent with every 650 ms state poll. The UI fetches it from a new `GET /api/scan/partial` when `revision` changes. The response is the partial `ProjectView`, marked `readOnly: true` with `scanProgress` set.
- During the scan the server keeps a partial Snapshot (root, `linesById`, partial project), so the existing snippet endpoint works. `/api/workspace/*` stays refused, because the project is read-only.
- **Finished normally:** exactly today's path. `ready` arrives with the full project.
- **Stopped early:** `ready` with the stopped project, which is read-only, has no `workspaceId` and no store, is not persisted with `persistScan`, is not passed to `rememberScan`, and does not get AI facts attached. The library entry is still remembered, so the project shows in the list and "Scan again" works.

### 4. UI (`web/main.tsx`, `web/Workspace.tsx`, `web/FeatureExplorer.tsx`)

While scanning, if a partial project exists, render `Workspace` read-only with a scanning bar instead of the setup screen. Without a partial project yet, the current scanning screen stays.

```
┌ Still scanning · 41 of 66 features traced ················· [Cancel scan] ┐
│ Features                                                                  │
│  ● createBooking          reads Booking · writes Booking                  │
│  ● cancelBooking          …                                               │
│  ○ refundPayment          Not traced yet                                  │
└───────────────────────────────────────────────────────────────────────────┘
```

- The list keeps entry order. Each entry holds its place, and traced features replace their "Not traced yet" row, so rows don't jump as shards finish out of order.
- Untraced entries appear in the feature list in a muted style with "Not traced yet". They cannot be selected for a diagram, and they are counted apart from features with no effects.
- Stopped-early bar: "Scan stopped at the 90-second limit · 50 of 66 features traced · [Scan again]". Untraced entries read "Not traced (scan stopped)".
- When the scan finishes, the user's place (the open view and the selected feature, if it still exists) is kept across the switch to the full project. Today `Workspace` is keyed by `workspaceId`, which only exists after the scan, so a plain re-key would reset it. Carrying the place over is the builder's call (lift it, or keep the key stable).
- Export is disabled while scanning and for a stopped project, so no partial export can pass as complete.
- The bar uses `role="status"`, and its text updates are throttled, so screen readers aren't flooded.

### 5. Validation (`docs/scan-speed-validation.md`)

- **Pass bar:** resort-booking finishes inside 90 s through `scanFolder` (measured after the spike: 23.5 s and 22.3 s), and all seven hashes match. Further speed work is not in this PR.
- **Projects and snapshots:** `D:\webpracesort-booking`, `medical-clinic-web`, `pos-web\medical-store`, `rental-websental-dress`, `valley-portfolio`, `bz-fitness-hub`, `lfg-platform`. Each is copied without `node_modules`, `.git`, `.next`, `dist`, `build`, `.vercel` and `.env*`. Both builds scan the same copies.
- **Hash:** SHA-256 of `JSON.stringify(facts)` for the object `scanProject` returns. Key order comes from the code and is deterministic. The features-only hash is recorded too. The baseline is a build of main `b747091`. The measuring script goes in `scripts/measure-scan.mjs` so it can be rerun.
- **Short limit for tests:** `createServer` gains a `scanTimeoutMs` option, defaulting to 90,000. Tests pass a small value. Users get no setting.

- Before/after table for all seven projects: one thread and automatic workers, seconds, features, reads, writes, unknowns, and the full-facts SHA-256. Measured on sanitized copies, as earlier validations did.
- resort-booking through `scanFolder` with the 90 s limit, before and after.
- A forced stopped-early run: `scanFolder` with a short limit, for example 10 s, on resort-booking. It shows that partial results come back with the right `traced`/`total` and no error.
- Playwright (in the existing desktop/browser tests): the scanning bar appears with partial features. A forced short limit shows the stopped bar and "Scan again".
- `npm run check` passes. The known open item (`design-boards-browser` expecting "Try the bundled sample") is reported as before, not fixed here.

## Constraints

- No new dependencies.
- Identical final results on all seven recorded projects, by full-facts SHA-256.
- The self-sample guard (`scripts/bundle-sample.mjs`) must keep every AI-read fact "checked". This change does not move cited code, so no re-anchoring is expected. If it does, follow the re-anchor rule.
- One PR for this project, off `main`.

## Calls I made (for the owner to check)

- The CLI and MCP keep today's all-or-error behavior. Partial results are for the app only.
- A stopped-early scan is read-only and not saved. "Scan again" is the only action, with no "keep scanning without a limit".
- The partial project is fetched on change, not sent on every state poll.
- Throttling: 500 ms server-side.
- Partial results cover local folders only. GitHub scans, samples and saved scans are unchanged.
- A limit hit before any structure is known is still an error.
- Export is off while scanning and for a stopped project.
- A test-only `scanTimeoutMs` server option, with no user setting.

## Left to the builder

- Exact component structure for the scanning bar and the muted untraced rows, within the current themes.
- How the user's place carries over when the scan finishes.
- Message shapes between the shard workers and the scan worker, as long as the final result is built as today.
