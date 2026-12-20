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

## Deferred minors fixed

Four minor problems left over from the reader's review, fixed 2026-12-19. Each has a test in `test/mongodb-minors.test.ts`, and each test failed before its fix:

- **Two Mongoose models on one collection.** A driver call on that collection used whichever model was defined last, with no diagnostic. Pabalu can't tell which model a driver call means, so it now draws no edge. The call gets the unknown "The MongoDB collection people is stored by two Mongoose models, Admin and Member". A diagnostic at the second model's definition names both models. Calls through the models themselves still resolve.
- **A query awaited twice recorded two reads.** Each path now remembers the queries and cursors it has run. Awaiting or `exec()`-ing the same query object again records nothing more; Mongoose itself refuses to run a query twice. When paths join, a query counts as run only if it ran on both paths. Two separate queries are still two reads.
- **`??=`, `||=` and `&&=` didn't count as handle assignments**, so `client ??= new MongoClient(uri)` and `global._mongo ||= client.connect()` gave no handle. They now count like `=`. A logical assignment of something that isn't a handle still makes the variable untrusted.
- **The redirect check skipped a final `return` that returns a query.** The check decides whether an action only ever redirects, and so whether its writes are unconditional. It skipped such a query so that the query's reads wouldn't be recorded twice. A Mongoose `pre` hook on that query could redirect, and that redirect was missed. The returned query now runs once at the `return`, the check sees its outcomes, and the result is passed on, so the query is not run a second time. Before the fix, the test passed only by accident: the hook's body ran after the action returned and was mistaken for the action's own last statement. The test now uses a hook whose last statement isn't the redirect.

The class-getter singleton client stays a known limit.

Recorded projects, measured the same way as the table above, on the same machine with Node 26.13.1. `main` is a build of `cfa2a27`; `branch` is this fix. The source copies were made again for this run, so the hashes differ from the table above. The counts match it.

| Project | main s | branch s | Features | Reads | Writes | Unknowns | Full facts SHA-256 (main = branch) |
|---|---:|---:|---:|---:|---:|---:|---|
| resort-booking | 96.9 | 61.6 | 66 | 0 | 0 | 11230 | identical `2f9f6886ae7e6e5a…` |
| medical-clinic-web | 26.0 | 27.0 | 38 | 0 | 0 | 2266 | identical `afd3a5bf559a3b12…` |
| medical-store | 22.9 | 24.6 | 102 | 34 | 22 | 1720 | identical `1a8c7d7a9a6e0994…` |
| rental-dress | 17.1 | 16.7 | 101 | 303 | 220 | 591 | identical `299b915c047783ec…` |
| valley-portfolio | 10.3 | 11.0 | 22 | 24 | 11 | 114 | identical `0d3da0ce31210d5a…` |
| bz-fitness-hub | 4.9 | 4.6 | 41 | 136 | 49 | 27 | identical `6eb8c8fc3e6d8d29…` |
| lfg-platform | 3.3 | 3.3 | 26 | 24 | 19 | 8 | identical `c53320682ae0f89a…` |

None of these projects uses MongoDB, so no fact was expected to change, and none did. The resort-booking times differ because of machine load: the `main` scan ran first, straight after `npm run check`. They don't measure the change. The two real apps and the holdout were not scanned again.

`npm run check` on this fix: 108 of 108 test files and 846 of 846 tests passed, and the build passed.

## Schema hashes and the hook tail (after 0.30.0)

- **MongoDB collections were missing from the schema hashes**, so "what changed since the last scan" missed Mongoose schema changes. Each Mongoose model and driver collection now has a hash, keyed `file#name` like the other readers. It is made from the name, the collection it is stored in and its fields (name, type, optional, list, key, `seen`), not their line numbers, so an added, dropped or retyped field changes it and a moved line does not. A feature that reads or writes MongoDB (`walker.usedMongo`) also folds in the fingerprints of the files that define a Mongoose model or its schema, so it gets a new hash when a schema file changes, even a schema file it never imports. A feature that doesn't touch MongoDB keeps its hash. Mongoose files are not added to `facts.schemaFiles`, which other parts of the app read. Tests: `test/mongodb-hashes.test.ts`.
- **A hook's body could be taken for the action's last statement.** The redirect check looks at the entry's last statement. A Mongoose hook that runs after the action returned (a `return User.find()` runs its `pre('find')` hook at the check) was walked with an empty call stack, so its own last statement counted as the action's tail, and an always-redirecting hook made the action's writes look unconditional. Middleware bodies are now walked as called functions (`walker.middleware`). It is the only code Pabalu runs after an action has returned: the other readers run no user functions there. The test runs one hook written three ways (`pre` with the redirect last, `pre` with a trailing `return`, `post`); all three must agree.

Recorded projects, same method as above (`node scripts/measure-scan.mjs <dist> <copy> 1`, fresh sanitized copies, Node 26.13.1). `main` is a build of `4339680`; branch is this change. Times are one run each and vary with load.

| Project | main s | branch s | Features | Reads | Writes | Unknowns | Full facts SHA-256 (main = branch) |
|---|---:|---:|---:|---:|---:|---:|---|
| resort-booking | 62.2 | 48.8 | 66 | 0 | 0 | 11230 | identical `2f9f6886ae7e6e5a…` |
| medical-clinic-web | 30.3 | 23.2 | 38 | 0 | 0 | 2266 | identical `afd3a5bf559a3b12…` |
| medical-store | 25.0 | 18.1 | 102 | 34 | 22 | 1720 | identical `1a8c7d7a9a6e0994…` |
| rental-dress | 17.3 | 13.8 | 101 | 303 | 220 | 591 | identical `299b915c047783ec…` |
| valley-portfolio | 11.5 | 9.7 | 22 | 24 | 11 | 114 | identical `0d3da0ce31210d5a…` |
| bz-fitness-hub | 4.3 | 4.4 | 41 | 136 | 49 | 27 | identical `6eb8c8fc3e6d8d29…` |
| lfg-platform | 3.0 | 3.2 | 26 | 24 | 19 | 8 | identical `c53320682ae0f89a…` |

None of these projects uses MongoDB, so no fact was expected to change, and none did. `npm run check`: 116 of 116 test files and 892 of 892 tests passed, and the build passed.

## Fixture

`test/mongodb-app.test.ts` holds a small blog app with an answer key written before its first run (commit `34bcbee`): four Mongoose models with a `ref`, a nested schema and timestamps, a driver-only collection (`stats`), a collection used by both styles (`users`), a `pre('save')` hook that writes another model, a transaction, `populate`, an upsert, and a collection name only known at runtime. The scan matches the key exactly, and `workers: 1` and `workers: 3` give the same JSON.

## Leftovers from the Express validation (after 0.31.0)

Two fixes, each with a test in `test/mongodb-minors.test.ts` that failed before it:

- **`findOneAndDelete`, `findByIdAndDelete`, `findOneAndRemove` and `findByIdAndRemove` now record a read as well as the delete**, on a Mongoose model and (`findOneAndDelete`) on a driver collection, because they return the document they remove. `deleteOne` and `deleteMany` still draw only the delete. In the blog app's answer key, `removeUser` (a `findByIdAndDelete` in a transaction) now reads `User`.
- **`const mongoose = require('mongoose')` adds no unknown.** The safety sweep judged the `require` call itself and found nothing data-free about it, so a CommonJS model file carried a `sweep.package:mongoose` unknown that `import mongoose from 'mongoose'` did not. A `require` bound to a name is now judged like the import: each use of the name is judged where it is used. `const { Schema } = require('mongoose')` and `module.exports = mongoose.model(...)` already behaved like the ES forms.

The 7 recorded projects were scanned with `node scripts/measure-scan.mjs <dist> <copy> 1` on `main` and on this branch: full facts SHA-256 identical for all seven (the hashes in the first table). None uses MongoDB. `npm run check`: the full suite passed except `test/mcp-workspace.test.ts` and `test/saved-scan.test.ts`, which timed out under full-suite load and passed when run alone; the blog app's answer key was updated for `removeUser`'s new read.

## Tests

`npm run check` steps, with `test/sweep-reuse.test.ts` run on its own after the rest (it times out at 20 s under full-suite load on this machine, on `main` too): 90 of 90 test files and 754 of 754 tests passed; the bundled sample still reports 34 checked facts. `node test/partial-browser.mjs`: ok.

## Commands

```
node scripts/measure-scan.mjs <dist> <copy> 1
```

The summary script used for the real apps and the holdout was a throwaway file under `.work/`; it prints, per feature, the models read and written (with `?` for "may") and its unknowns.
