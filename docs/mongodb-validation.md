# MongoDB reader validation

Measured 2026-12-04 on one Windows 11 machine with Node 26.13.1. `main` is a build of `869e63f`; `branch` is this branch at `8606656` (after the final review fixes). Builds are `tsc -p tsconfig.build.json` output. Scans ran with one worker on source snapshots, without `node_modules`, `.git`, build output or `.env*` files. No application code was run, and no dependencies of the scanned apps were installed.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on the sanitized copies of the 7 recorded projects, run one after another with nothing else running. "Full facts SHA-256" hashes `JSON.stringify(facts)` for the whole `ProjectFacts`. None of these projects uses MongoDB.

| Project | main s | branch s | Features | Reads | Writes | Unknowns | Full facts SHA-256 (main = branch) |
|---|---:|---:|---:|---:|---:|---:|---|
| resort-booking | 40.5 | 38.8 | 66 | 0 | 0 | 11230 | identical `6a39e0820382cb28…` |
| medical-clinic-web | 18.7 | 18.8 | 38 | 0 | 0 | 2266 | identical `15d7a3e3eb422edc…` |
| medical-store | 16.0 | 16.4 | 102 | 34 | 22 | 1720 | identical `4dda9b30396670b9…` |
| rental-dress | 11.9 | 12.0 | 101 | 303 | 220 | 591 | identical `ac39bdec5e5cfe95…` |
| valley-portfolio | 7.6 | 7.6 | 22 | 24 | 11 | 114 | identical `22504c5396f77e79…` |
| bz-fitness-hub | 3.3 | 3.3 | 41 | 136 | 49 | 27 | identical `1002a22e81a320f6…` |
| lfg-platform | 2.5 | 2.4 | 26 | 24 | 19 | 8 | identical `6bcaecdd7b4c6ffe…` |

Every row is identical, and each hash matches the one recorded in [the Firestore validation](firestore-validation.md). Times are higher than in that run for both builds alike; they vary with the machine's load between days.

## Real apps

Two public Next.js App Router apps, one using Mongoose and one using the driver, pinned and downloaded as source tarballs. Every server feature that touches MongoDB was checked by hand against the source.

### dejwid/marketplace at `7fb446286ea8cd70e20eb6070c723920a76164c7`

Mongoose, one model `Ad` with 11 fields read from its schema.

| Feature | Pabalu | Source | Result |
|---|---|---|---|
| createAd `src/app/actions/adActions.ts:21` | creates Ad | `AdModel.create` at :31 | correct |
| updateAd `src/app/actions/adActions.ts:35` | reads Ad; may update Ad | `findById` :39, early `return` :41, `findByIdAndUpdate` :48 | correct |
| GET `src/app/api/ads/route.ts:7` | reads Ad | `AdModel.aggregate(aggregationSteps)` :54, a pipeline built with `push` | correct |
| DELETE `src/app/api/ads/route.ts:58` | reads Ad; may delete Ad | `findById` :62, early `return` :65, `findByIdAndDelete` :67 | correct |
| my-ads page render and default | reads Ad | the page loads the user's ads | correct |
| ad/[id] page render and default | reads Ad | the page loads one ad | correct |
| edit/[id] page render and default | reads Ad | the page loads one ad | correct |

The pages are `'use server'` modules, so their default export is also a feature. The edit page's default feature keeps "Reference sweep may reach a database effect or pass a database client": its client form receives the server actions. The ad page render keeps "Unresolved server component may reach additional database effects" for an icon component from a package. The NextAuth and ImageKit routes touch no MongoDB and carry their own package unknowns.

### DanielCaz/mongo-notes at `d33f737c56fa3c9eb28bf230f85e75e3cbe2cadf`

The driver, through MongoDB's own Next.js `clientPromise` file, which writes `let globalWithMongo = global as …`. On the first scan the collection wasn't listed and every feature showed no edge, each flagged: the handle reader only accepted a `const` alias of `global`. A `let` alias now counts when every value it gets is `global` (commit `47b4779`, with tests, including one where a reassigned alias is not trusted).

Collection: `notes`, with only `_id`: the app's inserts and updates spread their input, so there are no literal keys to list.

| Feature | Pabalu | Source | Result |
|---|---|---|---|
| getNotesAction `lib/actions.ts:9` | reads notes | `find().toArray()` :11 | correct |
| getNoteAction `lib/actions.ts:15` | reads notes | `findOne` :20 | correct |
| createNoteAction `lib/actions.ts:24` | creates notes | `insertOne` :29 | correct |
| updateNoteAction `lib/actions.ts:35` | updates notes | `updateOne` :40 | correct |
| deleteNoteAction `lib/actions.ts:46` | deletes notes | `deleteOne` :51 | correct |
| edit/[noteId] page render | reads notes | calls getNoteAction | correct |
| app/page render | reads notes | calls getNotesAction | correct |

The home page render also keeps "Escaped callback may reach a database effect": it hands a client delete button to each note through `notes.map`.

Total: 17 MongoDB features checked, 0 wrong edges, 0 missing edges.

## Blind holdout

JumboCode/emerald-necklace-conservancy at `fce40ae23921fc2b8c999e40c26fdb0e03dd55fa`. Its code was not read while building the reader. The repository commits a `.env`; it was deleted from the download unread before scanning. The answer key for 43 features (5 server actions, 37 server renders, 1 route handler) was written from the source and saved before the first scan.

The app reaches one collection, `parks`, through `src/utils/db.ts`: a class whose static getter returns a client promise made in its constructor, exported as `clientPromise = Singleton.instance`. Pabalu's handle reader doesn't follow class getters, so the collection isn't listed.

| | Features | Result |
|---|---:|---|
| Route handler GET `src/app/api/getPark/parkName/route.ts:5` (returns a constant) | 1 | exact |
| Server actions: getParkPopups reads parks; updateAttractions, updateDirections, updateHistory update parks; updatePopups may update parks | 5 | missing, flagged |
| Server renders that read parks through `getPark` or `getAllParks` | 37 | missing, flagged |

Score: 1 of 43 exact, 0 wrong edges, 42 features with missing edges, every one flagged by "Unresolved invocation may reach a database effect" and "Unresolved property assignment may reach a database client or setter". 17 of the renders also carry "A server render calls a function across a client component boundary". Nothing was changed after the holdout scan. The class-getter handle is a known limit, stated in the README.

## Final review fixes

A fresh review of the whole branch found three problems, fixed in `8606656` with tests that failed first:

- Mongoose update and delete queries, on a model or a document, were recorded where they were built. A write built before an `if` and awaited inside it showed as unconditional, and one never awaited showed at all. They now write, with their middleware, where they run, like reads.
- The walk asked the static model and handle lookups about every identifier it read, without keeping the answers. On a test app of 160 server actions that make no MongoDB calls, the scan was 3.7 times slower with the reader on; with the answers kept it is 1.8 times. `test/mongodb-speed.test.ts` holds it under 2.5.
- A model looked up by a runtime name (`mongoose.model(name)`, `mongoose.models[name]`) in a callback the walk doesn't follow was no longer flagged. It is again.

After these fixes the two real apps and the holdout give identical results, and the 7 recorded projects are identical to `main` (the table above).

## Fixture

`test/mongodb-app.test.ts` holds a small blog app with an answer key written before its first run (commit `34bcbee`): four Mongoose models with a `ref`, a nested schema and timestamps, a driver-only collection (`stats`), a collection used by both styles (`users`), a `pre('save')` hook that writes another model, a transaction, `populate`, an upsert, and a collection name only known at runtime. The scan matches the key exactly, and `workers: 1` and `workers: 3` give the same JSON.

## Tests

`npm run check` steps, with `test/sweep-reuse.test.ts` run on its own after the rest (it times out at 20 s under full-suite load on this machine, on `main` too): 90 of 90 test files and 754 of 754 tests passed; the bundled sample still reports 34 checked facts. `node test/partial-browser.mjs`: ok.

## Commands

```
node scripts/measure-scan.mjs <dist> <copy> 1
```

The summary script used for the real apps and the holdout was a throwaway file under `.work/`; it prints, per feature, the models read and written (with `?` for "may") and its unknowns.
