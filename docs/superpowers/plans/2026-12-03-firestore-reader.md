# Firestore Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Firestore a supported stack: detect it, list its collections and seen fields in the Database view, and trace server-side Firestore calls into reads, writes and unknowns.

**Architecture:** A new `src/engine/firestore/` folder holds the rules and indexes readers, the pre-pass that names collections and fields before the walk, and the call handling. Stack detection, file admission, value provenance and call dispatch get small hooks in their existing files, following the Drizzle reader. Effects go through `walk.flow.read` and `walk.flow.write`, so every view and MCP tool picks them up unchanged.

**Tech Stack:** TypeScript, ts-morph, Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-firestore-reader-design.md` (approved 2026-12-03). It is the authority when this plan is unclear.

## Global Constraints

- Work in `D:\webprac\pabalu\.claude\worktrees\roadmap-scan-speed-7e5b34` on branch `claude/roadmap-firestore`. Never touch `D:\webprac\pabalu`.
- **No new runtime or dev dependency.** Never import, run or install a scanned project or its config.
- Never read `.env*` values or a service account JSON. Only `firestore.rules`, `firestore.indexes.json` and `firebase.json` join the scanned files, by exact name or by the path `firebase.json` gives.
- A collection exists only from a string literal (or a constant the pre-pass resolves to one) in a Firestore call, or a `match` path in the rules file. Never from a guess.
- Collections and fields are fixed before the walk. The walk never adds a model or a field (skeleton-first contract).
- Results are identical on 1 and several worker threads.
- The 7 recorded projects (resort-booking, medical-clinic-web, medical-store, rental-dress, valley-portfolio, bz-fitness-hub, lfg-platform) give identical full-facts SHA-256 before and after, on temp copies.
- Self-sample guard: `npm run build` must still report every bundled AI-read fact as checked. Re-anchor a citation only when its quote is unchanged, recompute `codeHash`, never invent claim text.
- Never invent numbers. Every count in a report is measured.
- Code style: no semicolons, single quotes, 2-space indent, small modules. Keep existing tests passing; don't loosen any.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `npm run check` passes at the end of every task.

## Review Focus

1. **An app that uses Firebase only for Auth or Hosting** (a `firebase` dependency, `firebase.json`, `getAuth()`): no `firestore` stack, no new files, no Database box, identical results. Test in Task 1.
2. **The same collection ID under two parents** (`orders` and `users/{id}/orders`): `doc(db, 'users', uid, 'orders', id)` writes only the subcollection, and `collectionGroup(db, 'orders')` reads both. Test in Task 6.
3. **A reference exported from `lib/firebase.ts`** (`export const ordersRef = collection(db, 'orders')`) and used in a server action in another file: the collection and the fields written through it appear, and the action reads or writes `orders`. Tests in Tasks 3 and 5.
4. **A write inside an `if`**, and a query built but never run: the write appears on that branch only, and the query records nothing. Test in Task 5.
5. **A batch never committed**, and a helper that takes the collection name as a parameter: the batch records nothing, and the helper's call reports "Pabalu found the collection orders only while tracing". Test in Task 6.

---

### Task 1: Detect Firestore and admit its files

**Files:**
- Modify: `src/shared/index.ts` (`StackDetection['id']` gains `'firestore'`)
- Modify: `src/engine/project/stack.ts` (`packageStack`, file checks, output order)
- Modify: `src/engine/project/files.ts` (admit `firestore.rules`, `firestore.indexes.json`, `firebase.json` at any depth the folder walk already visits)
- Modify: every place that labels stack ids (search `'drizzle'` and `'laravel'` in `src/` and `web/`) so `firestore` reads "Firestore"
- Test: `test/firestore-stack.test.ts`

**Interfaces:**
- Produces: `export function firestoreModule(specifier: string): boolean` in `src/engine/project/stack.ts`, true for `firebase/firestore`, `firebase/firestore/lite`, `firebase-admin/firestore`, `@google-cloud/firestore`.
- Produces: `StackDetection.id` includes `'firestore'`.

- [ ] **Step 1: Write the failing tests:**
  - an import of `firebase/firestore` gives evidence kind `import`;
  - `firebase-admin/firestore` and `@google-cloud/firestore` imports do too;
  - an `@google-cloud/firestore` dependency gives `dependency`;
  - `firestore.rules` gives `schema`, and `firestore.indexes.json` gives `config`;
  - **Review Focus 1:** a project with a `firebase` dependency, a `firebase-admin` dependency, a `firebase.json` and `import { getAuth } from 'firebase/auth'` has no `firestore` entry;
  - `firestoreModule('firebase/firestore') === true`, `firestoreModule('firebase') === false`, `firestoreModule('firebase/auth') === false`;
  - the file walk admits the three Firebase files and still skips `serviceAccount.json` and `.env.local`.
- [ ] **Step 2:** Run `npx vitest run test/firestore-stack.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run check`. Expected: all pass.
- [ ] **Step 5:** Commit `feat(firestore): detect Firestore and read its config files`.

### Task 2: Read `firestore.rules` and `firestore.indexes.json`

**Files:**
- Create: `src/engine/firestore/rules.ts`, `src/engine/firestore/indexes.ts`
- Test: `test/firestore-rules.test.ts`

**Interfaces:**
- Produces: `export interface RulesCollection { path: string; file: string; line: number }` and `export function readRules(text: string, file: string): { collections: RulesCollection[]; problem?: string }`. Paths use `{id}` for every wildcard segment and drop the `/databases/{database}/documents` prefix.
- Produces: `export function readIndexes(text: string, file: string): { fields: { collectionId: string; field: string; line: number }[]; problem?: string }`.
- Produces: `export function firebasePaths(files: ReadonlyMap<string, string>): { rules?: string; indexes?: string }`. It reads `firebase.json` → `firestore.rules` / `firestore.indexes` when they are static strings, else the root defaults when present.

- [ ] **Step 1: Write the failing tests** for `readRules`:
  - the standard `service cloud.firestore { match /databases/{database}/documents { match /users/{userId} { match /orders/{orderId} {} } } }` gives `['users', 'users/{id}/orders']`, each with its `match` line;
  - `match /{document=**}` adds nothing;
  - `match /posts/{postId}/comments/{c}` written in one line gives `posts/{id}/comments` and also `posts` (the parent is implied);
  - comments (`//` and `/* */`) and `allow` lines are ignored;
  - unbalanced braces give `problem` and no collections.

  For `readIndexes`:
  - `indexes[].collectionGroup` plus `fields[].fieldPath` give fields, and so does `fieldOverrides[]`;
  - invalid JSON gives `problem`.

  For `firebasePaths`:
  - `{"firestore":{"rules":"config/app.rules"}}` → `rules: 'config/app.rules'`;
  - with no `firebase.json`, `firestore.rules` at the root is used.
- [ ] **Step 2:** Run `npx vitest run test/firestore-rules.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement. A small hand-written scanner over the rules text is enough: track `match` blocks by brace depth, and skip strings and comments.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit `feat(firestore): read collection paths from rules and fields from indexes`.

### Task 3: Name collections and fields before the walk

**Files:**
- Create: `src/engine/firestore/collections.ts`
- Modify: `src/shared/index.ts` (`Model` gains `store?: 'firestore'`, `Field` gains `seen?: 'code' | 'index'`)
- Modify: `src/engine/index.ts` `analyze` (when the stack has `firestore`, add the models and relations after Drizzle and before `discoverEntries`)
- Test: `test/firestore-collections.test.ts`

**Interfaces:**
- Produces: `export function readFirestore(project: Project, files: ReadonlyMap<string, string>, diagnostics: ProjectFacts['diagnostics'], taken: Set<string>): { models: Model[]; relations: Relation[]; paths: Map<string, string>; calls: { file: string; line: number }[] }`.
  - `paths` maps each collection path to its model name. The name is the path, or `<path> (Firestore)` when it is in `taken`.
  - `calls` holds every Firestore call site the pre-pass saw, for Task 7.
- Produces: `export function resolveCollection(node: Node): string[] | undefined` in the same file. It gives the path segments a `collection`/`doc`/`collectionGroup` call or Admin chain names, using only static resolution: literals; `const` string variables, local or imported; `const` object-literal string properties; and `const` references built from those. Tasks 5 and 6 reuse it for document-vs-collection checks.
- Models: `kind: 'model'`, `store: 'firestore'`, `fields: Field[]` with `type: 'unknown'`, `optional: true`, `list: false`, `seen`. Rules collections come first in rules order, then code collections in (file path, position) order.
- Relations: one per subcollection, `{ from: parentName, field: '(subcollection)', to: childName }`.
- Adds one diagnostic when a Firestore name clashes with another reader's model.

- [ ] **Step 1: Write the failing tests:**
  - both SDK styles name `orders` (`collection(db, 'orders')`, `db.collection('orders')`);
  - `doc(db, 'users', uid, 'orders', id)` and `doc(db, 'users/' + 'x')` (not static) give `users/{id}/orders` and nothing, respectively;
  - `doc(db, 'users/abc/orders/1')` (one literal path) gives `users/{id}/orders`;
  - `COLLECTIONS.orders`, a `const` from an imported module, names `orders`;
  - **Review Focus 3:** `export const ordersRef = collection(db, 'orders')` in `lib/firebase.ts`, then `addDoc(ordersRef, { total: 1, status: 'new' })` in another file, gives `orders` with fields `total` and `status`, both `seen: 'code'`;
  - `where('status', '==', x)` and `orderBy('createdAt')` inside `query(ordersRef, ...)` add fields; `id` is never added; `'address.city'` stays dotted;
  - an index field whose `collectionGroup` is `orders` attaches to both `orders` and `users/{id}/orders` with `seen: 'index'`, and one for `missing` is dropped;
  - a parameter passed as the name (`collection(db, name)`) adds nothing;
  - the same `collection` name imported from a non-Firestore module adds nothing;
  - a Prisma model `orders` plus a Firestore `orders` gives the model `orders (Firestore)` and one diagnostic;
  - model order is stable when the file map's insertion order is reversed.
- [ ] **Step 2:** Run `npx vitest run test/firestore-collections.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `readFirestore` and `resolveCollection`, and wire them into `analyze`, so the skeleton carries the models.
- [ ] **Step 4:** Run `npm run check`. Expected: all pass (no recorded fixture uses Firestore).
- [ ] **Step 5:** Commit `feat(firestore): list collections and seen fields before the trace`.

### Task 4: Track the Firestore handle and references through the code

**Files:**
- Modify: `src/engine/analysis/values.ts` (new kinds; `capabilities()` returns true for them)
- Modify: `src/engine/analysis/invocations.ts` (factory calls produce the handle; `collection`/`doc`/`collectionGroup`/`query` and Admin chain methods produce references)
- Modify: `src/engine/analysis/walker.ts` `Context` (gains `firestore?: { paths: Map<string, string> }`, set in `analyze` from Task 3)
- Modify: `src/engine/sweep/foreign.ts` (the data-free names in the spec leave the unknown-package list) and `src/engine/sweep/origins.ts` (a Firestore factory call is a capability, like `drizzleFactory`)
- Create: `src/engine/firestore/client.ts` (module and name predicates)
- Test: `test/firestore-client.test.ts`

**Interfaces:**
- Produces in `values.ts`:
  - `{ kind: 'firestore'; transaction?: boolean }`, the database handle or a transaction;
  - `{ kind: 'firestore-ref'; path?: string[]; doc: boolean; group?: string; site: Node }`. `path` is the segments with `{id}` for document ids, `doc` says whether it points at a document, and `group` is set for `collectionGroup`. A missing `path` means unresolved.
  - `{ kind: 'firestore-batch'; queued: { model: string; op: string; site: Node }[] }`.
- Produces in `client.ts`:
  - `firestoreFactory(module?: string, name?: string, construct?: boolean): boolean`, true for `getFirestore` and `initializeFirestore` from the web and Admin modules, `firestore` on a `firebase-admin` import, and `new Firestore` from `@google-cloud/firestore`;
  - `firestoreDataFree(module: string, name?: string): boolean`, covering the spec's data-free list.

- [ ] **Step 1: Write the failing tests:**
  - `export const db = getFirestore(app)` in `lib/firebase.ts`, imported into a server action, resolves to the handle;
  - the aliased import `import { getFirestore as gf } from 'firebase/firestore'` works;
  - `admin.firestore()` with `import * as admin from 'firebase-admin'` works;
  - `getFirestore` from a local module is not a handle;
  - a parameter typed `Firestore` but not fed from the handle is not trusted;
  - `serverTimestamp()`, `increment(1)` and `where(...)` no longer report an unknown package;
  - the handle passed to an unknown function reports the usual may-reach unknown.
- [ ] **Step 2:** Run `npx vitest run test/firestore-client.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run check`. Expected: all pass, and `npm run build` still reports every bundled AI fact as checked.
- [ ] **Step 5:** Commit `feat(firestore): track the Firestore handle and references`.

### Task 5: Reads and writes

**Files:**
- Create: `src/engine/firestore/calls.ts`
- Modify: `src/engine/analysis/invocations.ts` (dispatch external Firestore functions and methods on `firestore`/`firestore-ref` values)
- Test: `test/firestore-calls.test.ts`

**Interfaces:**
- Produces: `export function firestoreFunction(walk: Walker, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[]` for the web SDK's functions, and `export function firestoreMethod(walk: Walker, receiver: Value, name: string, args: Value[], site: Node, frame: Frame, observe: boolean): Frame[]` for the Admin chain.
- Effects: `walk.flow.read(site, model, 'findMany' | 'findUnique', frame)` (`findUnique` when `doc`) and `walk.flow.write(site, model, op, frame)`, with `op` one of `create`, `upsert`, `update` and `delete`, per the spec's table. `setDoc` with `{ merge: true }` is `update`. A failure adds a throw path when `frame.capture` is set, as `drizzle/queries.ts` does. Running calls return a promise of `data`.
- Model lookup: path → `walk.context.firestore.paths.get(path.join('/'))`. A path not in the map reports `Pabalu found the collection ${path} only while tracing` and records no edge. An unresolved path reports `Cannot resolve the Firestore collection`.

- [ ] **Step 1: Write the failing tests**, one per read and write row of the spec's table, in both SDK styles, plus:
  - **Review Focus 4:** `if (x) await addDoc(...)` writes on the `if` branch only, and `const q = query(ordersRef, where(...))` with no `getDocs` records nothing;
  - **Review Focus 3:** the exported `ordersRef` used in another file writes `orders`;
  - `onSnapshot` reads;
  - `getCountFromServer` reads;
  - `db.getAll(a, b)` reads both collections;
  - `setDoc(ref, data, { merge: true })` is `update`;
  - a local object with `get`, `add` and `set` methods gives no Firestore effects;
  - `collection(db, name)` with `name` a parameter reports "Cannot resolve the Firestore collection";
  - `bulkWriter()` reports "Pabalu doesn't follow Firestore bulk writers".
- [ ] **Step 2:** Run `npx vitest run test/firestore-calls.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run check`. Expected: all pass.
- [ ] **Step 5:** Commit `feat(firestore): trace reads and writes`.

### Task 6: Transactions, batches and collection groups

**Files:**
- Modify: `src/engine/firestore/calls.ts`, `src/engine/analysis/invocations.ts`
- Test: `test/firestore-calls.test.ts` (extend)

**Interfaces:**
- Consumes: the transaction display Drizzle uses (`transactionDisplay`, `withDisplayFrame` from `src/engine/analysis/`), reused, not copied.

- [ ] **Step 1: Write the failing tests:**
  - `runTransaction(db, async tx => { await tx.get(a); tx.update(b, {...}) })` and `db.runTransaction(...)` show a transaction step with the read of `a` and the write of `b`;
  - `writeBatch(db)` with `set`, `update` and `delete`, then `commit()`, writes all three at `commit()`; **Review Focus 5:** a batch never committed records nothing;
  - **Review Focus 2:** with collections `orders` and `users/{id}/orders`, `doc(db, 'users', uid, 'orders', id)` writes only `users/{id}/orders`, `collectionGroup(db, 'orders')` read by `getDocs` reads both, and `collectionGroup(db, 'missing')` reports "Cannot resolve the Firestore collection";
  - **Review Focus 5:** `function getAll(name: string) { return getDocs(collection(db, name)) }` called with `'orders'` from a server action, where no static use of `orders` exists, reports "Pabalu found the collection orders only while tracing" and draws no edge.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run check`. Expected: all pass.
- [ ] **Step 5:** Commit `feat(firestore): transactions, batches and collection groups`.

### Task 7: Client-only note, "document" wording and the infrastructure box

**Files:**
- Modify: `src/engine/index.ts` (after the features: Firestore call sites from Task 3's `calls` that no feature covered become one diagnostic)
- Modify: `src/shared/index.ts` (`FlowNode` gains `store?: 'firestore'`, set by `flow.read`/`flow.write` from the model's `store`)
- Modify: `src/explain/index.ts`: `writeObject`, `hedgedObject` and the read headline's `model + ' rows'` (the "Look up" line) say `document`/`documents` when `node.store === 'firestore'`. Ruling against the spec's wording: the spec puts `store` on `Model`, but explanations only see a `FlowNode`, so the flow copies the model's `store` onto the node. The source is still `Model.store`.
- Modify: the Database view's empty-schema text (find where Database notes render in `web/`) and `src/engine/infrastructure/` (a "Cloud Firestore" database box with the rules file or first import as evidence)
- Test: `test/firestore-app.test.ts` (Task 8 extends it), `test/explain.test.ts` (extend), `test/infrastructure-scan.test.ts` (extend)

**Interfaces:**
- Diagnostic text, exact: `${n} Firestore calls run in client code. Pabalu follows server code, so their reads and writes aren't shown.` Up to 5 `file:line` locations follow.
- Database view note, exact: `Firestore has no schema. Pabalu lists the fields it saw in your code and index file.`

- [ ] **Step 1: Write the failing tests:**
  - a `'use client'` component calling `getDocs` gives the diagnostic with `n = 1` and its location, while a server action's call does not count;
  - `explainStep` for a Firestore `addDoc` on `orders` contains `orders document` and no `row`;
  - `stepHeadline` for a Firestore `getDocs` on `orders` contains `orders documents`;
  - the same calls through Prisma still give `row` and `rows`;
  - the infrastructure view lists "Cloud Firestore" when the stack is detected and not otherwise.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run check`. Expected: all pass, with the self-sample guard green.
- [ ] **Step 5:** Commit `feat(firestore): client-only note, document wording and infrastructure box`.

### Task 8: Fixture app with an answer key

**Files:**
- Create: `test/firestore-app.test.ts` (in-memory fixture)

The fixture is a Next.js App Router app with:
- `lib/firebase.ts`, which exports `db` and `ordersRef`;
- a `firestore.rules` with `users`, `users/{id}/orders`, `products` and `settings`;
- a `firestore.indexes.json`;
- 5 to 7 server actions or route handlers, between them using both SDK styles, a transaction, a batch and a collection group;
- one `'use client'` component calling Firestore directly;
- one unresolvable call.

- [ ] **Step 1:** Write the answer key **first**, as a table in the test file: for each feature its expected reads, writes and unknowns, plus the expected collections, relations and fields with their `seen` marks.
- [ ] **Step 2:** Write the assertions:
  - the scan matches the key exactly;
  - the client-only diagnostic is present;
  - `scanProject(root, ..., { workers: 1 })` and `{ workers: 3 }` give identical `JSON.stringify` results.
- [ ] **Step 3:** Run `npx vitest run test/firestore-app.test.ts`. Fix what fails, test first for any engine change.
- [ ] **Step 4:** Run `npm run check`. Expected: all pass.
- [ ] **Step 5:** Commit `test(firestore): fixture app with answer key`.

### Task 9: Validation and docs

No production code unless a finding needs a fix. Any fix gets a failing test first, then `npm run check`, then a separate commit.

- [ ] **Regression:**
  - build `origin/main` (23f7acb) in a temp worktree under `.work/`, and build this branch;
  - run `node scripts/measure-scan.mjs <dist> <copy> 1` on sanitized temp copies of the 7 recorded projects with both builds;
  - Expected: identical `factsSha` in every row.
- [ ] **Real app:**
  - pick a public GitHub Next.js app that uses Firestore from server code (server actions or route handlers, `firebase-admin` or `firebase/firestore`), pin a commit, and download it to a temp folder;
  - scan it, and hand-check at least 10 features against the source: correct, wrong edge, or missing edge (and whether a missing edge is flagged unknown);
  - fix any wrong edge before going on.
- [ ] **Blind holdout:** a second public repo, not looked at while building, pinned. Write the answer key for 8 to 10 features from the source **before** scanning. Score exact matches, wrong edges, and missing edges flagged unknown. The bar is zero wrong edges.
- [ ] **Validation doc:** write `docs/firestore-validation.md` with the commands, both repos and commits, the measured numbers, and every wrong or missing edge with its file and line.
- [ ] **Docs:**
  - README "Supported projects and limits": Firestore, server code only, collections from rules and code, fields seen not typed, and what stays unknown;
  - `docs/SPEC.md`: a Firestore section in the style of the Drizzle one.
- [ ] **Release:** don't bump the version or build an installer.
- [ ] Run `npm run check` and `node test/partial-browser.mjs`.
- [ ] Commit `docs(firestore): validation and support notes`.

## Done means

- All tasks are committed on `claude/roadmap-firestore`, and `npm run check` is green.
- `docs/firestore-validation.md` holds measured results.
- There are zero wrong edges on the fixture, the real app's checked features and the holdout.
- The 7 recorded projects give identical full-facts SHA-256.
- The report lists commits, test counts, validation numbers, every ruling, and anything not done.
