# Firestore reader validation

Measured 2026-12-03 on one Windows 11 machine with Node 26.13.1. `main` is a build of `23f7acb`; `branch` is this branch at `06e655b` (after the final review fixes). Builds are `tsc -p tsconfig.build.json` output. Scans ran with one worker on source snapshots, without `node_modules`, `.git`, build output or `.env*` files. No application code was run, and no dependencies of the scanned apps were installed.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on the sanitized copies of the 7 recorded projects. "Full facts SHA-256" hashes `JSON.stringify(facts)` for the whole `ProjectFacts`. None of these projects uses Firestore.

| Project | main s | branch s | Features | Reads | Writes | Unknowns | Full facts SHA-256 (main = branch) |
|---|---:|---:|---:|---:|---:|---:|---|
| resort-booking | 28.4 | 28.7 | 66 | 0 | 0 | 11230 | identical `6a39e0820382cb28…` |
| medical-clinic-web | 13.6 | 13.6 | 38 | 0 | 0 | 2266 | identical `15d7a3e3eb422edc…` |
| medical-store | 11.7 | 11.8 | 102 | 34 | 22 | 1720 | identical `4dda9b30396670b9…` |
| rental-dress | 8.5 | 8.7 | 101 | 303 | 220 | 591 | identical `ac39bdec5e5cfe95…` |
| valley-portfolio | 5.6 | 5.5 | 22 | 24 | 11 | 114 | identical `22504c5396f77e79…` |
| bz-fitness-hub | 2.4 | 2.3 | 41 | 136 | 49 | 27 | identical `1002a22e81a320f6…` |
| lfg-platform | 1.8 | 1.8 | 26 | 24 | 19 | 8 | identical `6bcaecdd7b4c6ffe…` |

Every row is identical, and each hash matches the one recorded in [the scan speed validation](scan-speed-validation.md).

## Real apps

Two public Next.js apps that use Firestore from server code, pinned and downloaded as source tarballs. Every server feature that touches Firestore was checked by hand against the source.

### GoogleCloudPlatform/party-game at `b23f5c154c2341cdb15d6a687af43771ae94e279`

Admin SDK, with the handle from `const { getFirestore } = require('firebase-admin/firestore')` in `app/lib/firebase-server-initialization.ts:19`. On the first scan every action showed no Firestore edge, each flagged by an unknown: nothing wrong, everything missing. The reader now follows a destructured `require` of a Firebase package (commit `bde4dfb`, with tests).

Collections: `games`, `questions`. Client note: 6 Firestore calls in client code (`app/hooks/use-game.ts`, `app/hooks/use-active-game-list.ts`, the game page).

| Feature | Pabalu | Source | Result |
|---|---|---|---|
| createGameAction | reads questions; creates games | `questionsRef.get()` at `app/actions/create-game.ts:32`, `gamesRef.add` at :66 | correct |
| deleteGameAction | reads games; deletes games | `gameRef.get()` :30, `gameRef.delete()` :39 after a throw-only guard | correct |
| exitGameAction | updates games | `gameRef.update` :33 | correct |
| joinGameAction | reads games; may update games | early `return` at `app/actions/join-game.ts:34` before the update at :41 | correct |
| nudgeGameAction | reads games; may update games | updates only in some `switch` branches, `app/actions/nudge-game.ts:58-90` | correct |
| updateAnswerAction | reads games; may update games | early `return` at `app/actions/update-answer.ts:35` | correct |

Every feature also keeps 2 unknowns for `firebase-admin/auth` and `firebase-admin/app-check` in the token validator. Those are not Firestore.

### Bayotics/notion-app-clone-with-AI at `b3c7fd2091440f897a8561542dca3a67a08d711b`

Admin SDK with subcollections and collection groups. The repository commits a `service_key.json`; it was deleted from the download unread before scanning.

Collections: `documents`, `users`, `users/{id}/rooms`, with `users → users/{id}/rooms`. Client note: 8 Firestore calls in client code.

| Feature | Pabalu | Source | Result |
|---|---|---|---|
| createNewDocument | creates documents; upserts users/{id}/rooms | `actions/actions.ts:12`, `:15-22` | correct |
| deleteDocument | may delete documents; reads users/{id}/rooms (collection group) | `:30`, `collectionGroup("rooms")` at `:31` | correct, one missing edge flagged |
| inviteUserToDocument | may upsert users/{id}/rooms | `:53` inside `try` | correct |
| removeUserFromDocument | may delete users/{id}/rooms | `:72` inside `try` | correct |
| POST `src/app/auth-endpoint/route.ts` | reads users/{id}/rooms (collection group) | `:17` | correct |

Missing edge: `deleteDocument` deletes each room with `batch.delete(doc.ref)` inside `query.docs.forEach` (`actions/actions.ts:36-39`). The reference comes from query results, so Pabalu can't name it. The feature carries "External call may reach database effects through a passed or retained client" at that call.

Total: 11 Firestore features checked, 0 wrong edges, 1 missing edge, flagged.

## Blind holdout

rocketseat-education/micro-saas-course-projectinbio at `fbff613130cc7c829cf856d6f26d468a85b6df82`. Its code was not read while building the reader. The answer key for 11 server actions was written from the source and saved before the first scan.

First scan: 6 of 11 exact, 5 wrong edges, 0 missing. All 5 wrong edges were the same `users.update` from NextAuth's `events.createUser` (`app/lib/auth.ts:29-35`), drawn on every action that calls `auth()`. Pabalu's NextAuth model walked every event on any NextAuth call, but `createUser` only fires when a user is first created at sign-in. This predates the Firestore reader and applied to Prisma apps too. Fixed in `e823063`: `auth()` now walks the callbacks and `events.session` only; `signIn`, `signOut` and the handlers still walk every event. None of the 7 recorded projects has NextAuth events.

| Feature | Key | Pabalu after the fix |
|---|---|---|
| addCustomLinks `app/actions/add-custom-links.ts:11` | may update profiles | exact |
| createLink `app/actions/create-link.ts:7` | may upsert profiles | exact |
| createProject `app/actions/create-project.ts:8` | may upsert profiles/{id}/projects | exact |
| createSocialLinks `app/actions/create-social-links.ts:7` | may update profiles | exact |
| increaseProfileVisits `app/actions/increase-profile-visits.ts:6` | reads profiles; may update profiles (transaction) | exact |
| increaseProjectVisits `app/actions/increase-project-visits.ts:6` | reads profiles/{id}/projects; may update it (transaction) | exact |
| saveProfile `app/actions/save-profile.ts:8` | reads profiles; may update profiles | exact |
| verifyLink `app/actions/verify-link.ts:5` | reads profiles | exact |
| getProfileData `app/server/get-profile-data.ts:36` | reads profiles | exact |
| getProfileProjects `app/server/get-profile-data.ts:42` | reads profiles/{id}/projects | exact |
| getProfileId `app/server/get-profile-data.ts:52` | reads profiles | exact |

After the fix: 11 of 11 exact, 0 wrong edges, 0 missing edges. The actions that call `auth()` now carry "Reference sweep may reach a database effect or pass a database client" for the event they may not run. The scan also lists a `users` collection the key left out; it is real, written by `events.createUser`. Firebase Storage calls stay unknown ("Uses firebase-admin/storage").

## Final review fixes

A fresh review of the whole branch found three problems, fixed in `06e655b` with tests that failed first:

- A batch write queued inside an `if` showed as unconditional and added "Cannot resolve the Firestore collection". It is now a "may" write with no unknown, including `if`/`else` branches that queue different writes.
- A batch filled in a loop added "Loop state did not stabilize" and "Cannot resolve the Firestore collection". It now settles.
- An app that only uses `admin.firestore()` on the `firebase-admin` import wasn't detected as Firestore. That call is now Firestore evidence.

After these fixes the two real apps give the same results as above, the holdout is still 11 of 11 exact, and the 7 recorded projects are still identical to `main`.

## Deferred minors fixed

Measured 2026-12-19 on the same machine with Node 26.13.1. `main` is a build of `cfa2a27`; `branch` is this branch. The seven minors deferred from the Firestore reader's review (PR #7), each with a test that failed first, except item 4:

1. **A getter function that returns the handle** (`getDb()`) wasn't followed before the trace, so its collections showed as "found only while tracing". The collection list now follows a local function whose every return is a handle, and a `let` whose every value is one, such as `let db = null; function getDb() { if (!db) db = getFirestore(); return db }` (the empty `null` start is left out). A getter that may return something else is still not a handle. Tests: `test/firestore-collections.test.ts`.
2. **`new Firestore()` from `firebase-admin/firestore`** was a handle while tracing but not before. The collection list now accepts it from either `@google-cloud/firestore` or `firebase-admin/firestore`. Test: `test/firestore-collections.test.ts`.
3. **Firestore was missing from the schema hashes.** Each Firestore collection now has a `file#name` hash of its path and the fields seen for it, like the other readers' models. A feature that runs a Firestore read or write now also changes its hash when `firestore.rules` or `firestore.indexes.json` changes, so "what changed since the last scan" counts it as edited; a feature that doesn't touch Firestore keeps its hash. Test: `test/firestore-collections.test.ts`.
4. **"No Laravel name check"** (Firestore collection names weren't checked against Laravel model names): not a bug, no code change. The Laravel reader runs after the Firestore reader and is given every model name found before it, Firestore collections included; a Laravel model whose name is taken is shown as `laravel.<name>` (`src/engine/laravel/index.ts`). A test now pins this: a Firestore `records` collection and a Laravel `records` migration give `records` (Firestore) and `laravel.records`. It passed before any change.
5. **A nested `firestore.rules` turned Firestore on without being read.** Stack detection now uses the same file lookup as the reader: `firestore.rules` and `firestore.indexes.json` at the root, or the paths `firebase.json` names. A rules or index file in another folder (say `functions/firestore.rules`) neither turns Firestore on nor is read, which is what the [reader design](superpowers/specs/2026-12-03-firestore-reader-design.md) says. Test: `test/firestore-stack.test.ts`.
6. **Index field lines drifted** when an index field or field override had no `fieldPath`: it took the next field's line, and every later field shifted by one. Only an entry with a `fieldPath` now takes one from the text. Test: `test/firestore-rules.test.ts`.
7. **The "No database schema found" banner** listed only Prisma, SQL and Laravel, even for a Firestore project where no collection resolved. When Firestore is detected and no model is found, the banner now reads "No Firestore collections found. Pabalu lists collections from firestore.rules and from fixed collection() and doc() paths in your code." Every other project keeps the old text. The text moved to `schemaBanner` in `src/explain/index.ts`. Test: `test/explain.test.ts`.

### Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on fresh sanitized copies of the 7 recorded projects (no `node_modules`, `.git`, `.next`, `dist`, `build`, `.vercel` or `.env*`). None of them uses Firestore, so no difference was expected and none was found. The hashes differ from the table above because the engine and these projects have changed since 2026-12-03; what matters is that `main` and `branch` agree.

| Project | Features | Reads | Writes | Unknowns | Full facts SHA-256 (main = branch) |
|---|---:|---:|---:|---:|---|
| resort-booking | 66 | 0 | 0 | 11230 | identical `2f9f6886ae7e6e5a…` |
| medical-clinic-web | 38 | 0 | 0 | 2266 | identical `afd3a5bf559a3b12…` |
| medical-store | 102 | 34 | 22 | 1720 | identical `1a8c7d7a9a6e0994…` |
| rental-dress | 101 | 303 | 220 | 591 | identical `299b915c047783ec…` |
| valley-portfolio | 22 | 24 | 11 | 114 | identical `0d3da0ce31210d5a…` |
| bz-fitness-hub | 41 | 136 | 49 | 27 | identical `6eb8c8fc3e6d8d29…` |
| lfg-platform | 26 | 24 | 19 | 8 | identical `c53320682ae0f89a…` |

Intended differences, none of which these projects reach: Firestore projects gain `symbolHashes` entries for their collections and new hashes for features that touch Firestore; a nested rules file alone no longer adds Firestore to the stack; Firestore apps that use a getter or `new Firestore()` from `firebase-admin/firestore` list their collections without the "found only while tracing" note; index field lines can move to the right line; the empty-schema banner text changes for Firestore projects.

`npm run check`: 107 of 107 test files and 850 of 850 tests passed, 8 of them new; the bundled sample reports 35 checked facts. An earlier full run, made while the 14 measurement scans ran alongside, had `test/mcp-workspace.test.ts` time out at 120 s; alone it passed in 64 s, and the final run was green.

## Fixture

`test/firestore-app.test.ts` holds a small app with an answer key written before its first run: rules, an index file, both SDK styles, a transaction, a batch, a collection group, a client component and one runtime path. The scan matches the key exactly, and `workers: 1` and `workers: 3` give the same JSON.

## Tests

`npm run check`: 82 of 82 test files and 697 of 697 tests passed; the bundled sample still reports 34 checked facts. `node test/partial-browser.mjs`: ok. One earlier full run had `test/sweep-reuse.test.ts` time out at 20 s while repo scans ran alongside; alone it passes in 11 s, and the final run was green.

## Commands

```
node scripts/measure-scan.mjs <dist> <copy> 1
```

The scoring and summary scripts used for the real apps and the holdout were throwaway files under `.work/`; each prints, per feature, the models read and written (with `?` for "may") and its unknowns.
