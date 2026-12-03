# Scan speed and partial results: validation

Measured 2026-12-03 on one Windows 11 machine with 16 hardware threads and Node 26.13.1. Baseline `before` is a build of main `b747091`; `after` is this branch. Both builds scanned the same sanitized copies of the recorded projects, which exclude `node_modules`, `.git`, `.next`, `dist`, `build`, `.vercel` and every `.env*` file. Application code is never executed.

"Full facts SHA-256" is the hash of `JSON.stringify(facts)` for the complete `ProjectFacts` that `scanProject` returns, including feature order, nodes, edges, unknowns, models, pages, diagnostics, infrastructure, pipeline and symbol hashes. The script is `scripts/measure-scan.mjs`, so every row can be rerun.

## Where the time went

Profile of resort-booking on one thread on main, with `node --cpu-prof`: 199.2 s in total. 84% was in the safety sweep, and 77% in `capability` → `traceCapability` (`src/engine/sweep/origins.ts`). On resort-booking every one of those searches ends with "not found" after walking the same reference graph again, and none reached its 30,000-node limit. After the change, the same profile took 47.1 s. The precise walk (about 22 s) and the sweep (about 19 s) were the largest remaining parts.

The fix: within one feature, a capability search that finds nothing records the nodes it visited, and later searches skip them. If skipping could hide a search that would have reached its limit, the full search runs again. So every answer is the one the old code gives, by construction, not only on these projects (`test/sweep-reuse.test.ts` checks this, including at the limit).

## Recorded projects

`one thread` passes `workers: 1`. `automatic` uses the app's own worker count, which is 1 for projects under 80 source files.

| Project | Mode | Threads | Before s | After s | Features | Reads | Writes | Unknowns | Full facts SHA-256 (before = after) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| resort-booking | one thread | 1 | 104.7 | 28.4 | 66 | 0 | 0 | 11230 | identical `6a39e0820382cb28…` |
| resort-booking | automatic | 4 | 38.9 | 12.6 | 66 | 0 | 0 | 11230 | identical `6a39e0820382cb28…` |
| medical-clinic-web | one thread | 1 | 15.4 | 13 | 38 | 0 | 0 | 2266 | identical `15d7a3e3eb422edc…` |
| medical-clinic-web | automatic | 4 | 8.6 | 7.3 | 38 | 0 | 0 | 2266 | identical `15d7a3e3eb422edc…` |
| medical-store | one thread | 1 | 11.8 | 11 | 102 | 34 | 22 | 1720 | identical `4dda9b30396670b9…` |
| medical-store | automatic | 4 | 7.9 | 7.6 | 102 | 34 | 22 | 1720 | identical `4dda9b30396670b9…` |
| rental-dress | one thread | 1 | 8.8 | 8.2 | 101 | 303 | 220 | 591 | identical `ac39bdec5e5cfe95…` |
| rental-dress | automatic | 4 | 5.9 | 5.8 | 101 | 303 | 220 | 591 | identical `ac39bdec5e5cfe95…` |
| valley-portfolio | one thread | 1 | 6.3 | 5.5 | 22 | 24 | 11 | 114 | identical `22504c5396f77e79…` |
| valley-portfolio | automatic | 1 | 5.9 | 5.3 | 22 | 24 | 11 | 114 | identical `22504c5396f77e79…` |
| bz-fitness-hub | one thread | 1 | 2.4 | 2.2 | 41 | 136 | 49 | 27 | identical `1002a22e81a320f6…` |
| bz-fitness-hub | automatic | 1 | 2.4 | 2.3 | 41 | 136 | 49 | 27 | identical `1002a22e81a320f6…` |
| lfg-platform | one thread | 1 | 1.9 | 1.8 | 26 | 24 | 19 | 8 | identical `6bcaecdd7b4c6ffe…` |
| lfg-platform | automatic | 1 | 1.8 | 1.8 | 26 | 24 | 19 | 8 | identical `6bcaecdd7b4c6ffe…` |

Every row is identical before and after. The same holds for Pabalu's own source at `b747091`: 28 features, 145 unknowns, full facts SHA-256 `4f3b1123353f07cf…` on both builds, in 55.4 s before and 15.0 s after on one thread.

## The app's scan path

`scanFolder` with the 90 s limit is what the app runs: a scan worker with a 512 MB heap, plus its feature workers. resort-booking, two runs each:

| Build | Run 1 | Run 2 | Result |
|---|---:|---:|---|
| before | 39.7 s | 39.6 s | 66 features |
| after | 13.4 s | 12.7 s | 66 features |

Earlier the same day, on the same machine and snapshots but with more going on, the same comparison measured 70.4 s and 71.2 s before, and 23.5 s and 22.3 s after. The roadmap's figure of about 220 s was measured earlier, under conditions nobody recorded. It is not compared here.

## Stopped at the limit

resort-booking through `scanFolder` with a 10 s limit:

| Build | Seconds | Result |
|---|---:|---|
| before | 10.2 | error: "The scan took too long. Try opening a smaller folder." |
| after | 10.2 | kept: 60 of 83 entries traced, 47 shown as features, `stopped: 'time-limit'` |

The browser check `test/partial-browser.mjs` covers what the user sees:
- the "Still scanning" bar, and untraced entries that can't be opened;
- the stopped bar, with the open feature kept;
- no export;
- "Scan again" reaching the full project.

## Tests

`npm run check`: 76 of 76 test files and 648 of 648 tests passed, after the final review fixes. One earlier run had a single Windows `EPERM` while deleting a fixture folder in `test/partial-server.test.ts`; that test passed 4 of 4 times alone and the full rerun was green.

Browser scripts, each run against this branch's build, and against main's build where a result needed comparing:

| Script | This branch | Main |
|---|---|---|
| `partial-browser` (new) | pass | n/a |
| `appearance-browser`, `fit-browser`, `modular-workspace-browser`, `review-browser` | pass | not run |
| `release-browser` order, scan-error, large, connect-agent | pass | not run |
| `release-browser` arrows | fails: 6th flowchart arrow hidden | fails the same way |
| `design-boards-browser` | fails (expects "Try the bundled sample") | known, open on main |
| `editor-browser`, `editor-flow-browser`, `editor-steps-browser` on bz-fitness-hub | pass (39, 14, 13 checks) | `editor-browser` passes |

`editor-browser` first failed here on "editor toolbar shows on Database": the workspace now opens during the scan, and the script clicked Database while the project was still read-only. The three editor scripts now wait for the scan bar to go before editing.
