# Firestore reader: design

Status: draft for the owner's review (2026-12-03). Roadmap project 2 ("More data readers"), first reader. Each later reader (Mongoose, SQL migrations for MySQL/SQLite, and so on) gets its own design and pull request.

## Intent

Today a Firestore call in a Next.js app shows as an unknown package (ADR-0013). A feature that only uses Firestore gets no reads, no writes and an empty Database view. The roadmap's reason for this project is that "unknown" today mostly means "a data layer we don't read". This reader makes Firestore a supported stack, with the same rules as Prisma, Supabase, node-postgres and Drizzle: read the code as text, never run it, and say "unknown" with a reason when a call can't be proven. Firestore comes first because it is also the base for Flutter and React Native apps on Firebase later.

## Decisions the owner made (2026-12-03)

1. **Server code only (option A).** Firestore calls are traced wherever today's entry points reach them: server actions, route handlers, server-rendered pages, and code they call. Client components are not new entry points. Calls that only client code makes get one project-level note instead of features (see "Client-only access"). This keeps ADR-0018 (backend-first) unchanged.
2. **Collections and fields from code plus the project's Firebase files (option B).** The Database view lists collections from `firestore.rules` and from Firestore calls in the code. Fields come from `firestore.indexes.json` and from field names the code uses. Every field says where it was seen. Nothing is presented as a schema.

## Goals

1. **Detect Firestore** as a stack (`firestore`) only from Firestore itself: an import of `firebase/firestore`, `firebase/firestore/lite`, `firebase-admin/firestore` or `@google-cloud/firestore`, a `@google-cloud/firestore` dependency, or a `firestore.rules` or `firestore.indexes.json` file. A `firebase` or `firebase-admin` dependency, or a `firebase.json`, is not enough on its own: many apps use Firebase only for Auth or Hosting, and those must not change (anti-goal). `firebase.json` is only read to find a non-default rules or indexes path. *(Builder check; settled from the anti-goal. None of the 7 recorded projects has a Firebase dependency or file, checked 2026-12-03.)*
2. **List collections** in the Database view (as `Model`s with `kind: 'model'`) from the rules file and from code, before the feature trace starts. Since the scan-speed project, the skeleton (models included) is sent before any feature.
3. **Trace reads and writes** through the Firestore value that made them (ADR-0017), for both the web SDK's function style (`getDocs(collection(db, 'orders'))`) and the Admin SDK's chain style (`db.collection('orders').doc(id).get()`).
4. **Report unknowns** with a file, line and reason for everything else.
5. **No change** to any other project. The 7 recorded projects give identical full results before and after, checked by full-facts SHA-256 with `scripts/measure-scan.mjs`.

## Non-goals (this project)

- Client components as entry points, and Firestore calls made only from client code (beyond the one note).
- Field types from TypeScript (`withConverter<T>`, `CollectionReference<T>`). Field types stay unknown. This was option C and is later.
- Realtime Database (`firebase/database`), Cloud Storage, Auth, Cloud Functions triggers (`onDocumentWritten`) as entry points, and Firebase Hosting config beyond what the infrastructure view already shows.
- Possible-link arrows between collections from `userId`-style fields.
- Reading security rule conditions (`allow read: if ...`) as meaning. Rules are only a list of collection paths.
- Other data readers.

## Anti-goals (failure even if it works)

- A collection invented from a guess: a variable that might hold a collection name, or a method name that only looks like Firestore on another library. A collection exists only from a string literal (or a constant the walker resolves to one) in a Firestore call, or from a `match` path in the rules file.
- A field shown as if it were a schema. Every field carries where it was seen and the view says Firestore has no schema.
- A write shown as unconditional when it is inside an `if` or on one path only.
- A query built but never run, recorded as a read.
- Reading `.env*` values or the Firebase service account JSON. Neither is opened.
- Any change to results on projects that don't use Firestore.

## Constraints

- TypeScript, ts-morph as today. **No new runtime dependency.** Firebase is not installed or imported by Pabalu.
- Follow the existing structure, as the Drizzle reader did:
  - stack detection in `src/engine/project/stack.ts`;
  - the files list in `src/engine/project/files.ts`, which needs to admit `firestore.rules`, `firestore.indexes.json` and `firebase.json`;
  - collection reading in a new `src/engine/firestore/` folder, feeding `Model`, `Field` and `Relation`;
  - Firestore values in `src/engine/analysis/bindings.ts` and `invocations.ts`;
  - effects through `walk.flow.read` and `walk.flow.write`;
  - the unknown-package list and the safety sweep in `src/engine/sweep/`.
- Collections must be known before the trace starts, so they come from a quick pass over Firestore call sites before the feature walk, not from the walk itself.
- Results must not depend on file order or worker count (the parallel scan gives identical results on 1 or 4 threads).
- Tests use the in-memory `fixture()` helper. Real projects are scanned on temp copies, never in place.

## Approaches considered

| Approach | For | Against | Verdict |
|---|---|---|---|
| A. Collections from code only | Smallest | Bare Database view; collections only used outside traced code don't show | Not picked |
| **B. Code plus `firestore.rules` and `firestore.indexes.json`** | Collections have a file and line to point at; queried fields show; still honest about having no schema | More parsing (a small rules-path reader, a JSON file) | **Picked by the owner** |
| C. B plus TypeScript field types from converters and typed references | Most complete | Few apps use converters; resolving types slows the scan | Later |

## Collections and fields

**Collection paths.** A collection's model `name` is its path, with each document id written `{id}`: `orders`, and `users/{id}/orders` for a subcollection. That string is what reads, writes, explanations and answer keys use ("Reads users/{id}/orders"), so no new label field enters the shared `Model` type. If a Firestore path equals a model name from another reader in the same project (say a Prisma `orders`), the Firestore model is named `orders (Firestore)` and a diagnostic says so. *(Implementer's call, from the builder check.)*

**From `firestore.rules`.** Read `firestore.rules` at the project root, or the path given by `firebase.json` → `firestore.rules`. Collect every `match /<path>` block, nested matches joined, under the standard `/databases/{database}/documents` prefix. A wildcard segment (`{userId}`) becomes `{id}`. A recursive wildcard (`{document=**}`) adds no collection. Each collection's location is its `match` line. A rules file that can't be read adds a diagnostic and is otherwise skipped.

**From code.** Before the feature walk, a pass over every source file finds Firestore calls (only calls whose function or receiver resolves by import to a Firestore module) that name a collection with string literals: `collection(db, 'a', id, 'b')`, `doc(db, 'a/x')` or `doc(db, 'a', id)`, `db.collection('a').doc(x).collection('b')`, `collectionGroup(db, 'b')` and the Admin forms. Each new path becomes a collection located at its first use, in a stable order (file path, then position).

The pass resolves names statically, without the walker:
- string literals;
- `const` variables, in the same file or imported, whose initializer is a string literal;
- properties of a `const` object literal of string literals (`COLLECTIONS.orders`);
- `const` references built from those (`export const ordersRef = collection(db, 'orders')` used as `query(ordersRef, ...)` or `doc(ordersRef, id)` anywhere).

Anything else, including parameters (`getAll(name)` called with `'orders'`) and template strings with values, adds nothing here.

**When the walk proves a path the pass didn't list** (for example a helper that takes the collection name as a parameter), the read or write is reported as unknown with the reason "Pabalu found the collection orders only while tracing". The edge is never drawn to a collection the Database view doesn't show, and no model is added after the skeleton is sent. That keeps the scan-speed project's skeleton-first contract and gives identical results on any worker count. *(Implementer's call, from the builder check.)*

**Parent links.** Each subcollection gets one `Relation` from its parent collection, with the field written "(subcollection)", so the Database view draws `users → users/{id}/orders`.

**Fields.** A field has a name and type `unknown`, with `optional: true`, and a mark of where it was seen ("seen in code" or "seen in an index"). Sources:
- `firestore.indexes.json`: each `fieldPath` in `indexes` and `fieldOverrides`. An index's `collectionGroup` is a collection ID (last path segment). In Firestore it applies to every collection with that ID, so its fields attach to every known collection whose last segment matches. Indexes never create a collection; a field whose collection ID matches nothing is dropped. *(Builder check; settled from Firestore's own meaning of a collection group.)*
- Code: the field name in `where('status', ...)`, `orderBy('createdAt')`, and the top-level keys of an object literal passed to `addDoc`, `setDoc`, `updateDoc`, `add`, `set`, `update`, and `batch`/`transaction` versions of them. These count when the pre-pass can resolve the target collection by the static rules above, including through a `const` reference. Fields are only gathered in the pre-pass; the walk never adds fields after the skeleton is sent. *(Implementer's call, from the builder check.)*
- Dotted names (`'address.city'`) stay as written. `id` is not added.

The Database view and its explanations say "Firestore has no schema. Pabalu lists the fields it saw in your code and index file."

## Firestore values and provenance

- **Database handle.** The result of `getFirestore(...)` or `initializeFirestore(...)` from `firebase/firestore` or `firebase/firestore/lite`, of `getFirestore()` from `firebase-admin/firestore`, of `admin.firestore()` where `admin` is the `firebase-admin` default or namespace import, or of `new Firestore(...)` from `@google-cloud/firestore`. The handle is tracked through variables, exports and imports, like the Prisma client.
- **References and queries** are values that carry the collection path (and whether they point at a document or a collection), built from the handle by `collection`, `doc`, `collectionGroup`, `query`, `where`, `orderBy`, `limit` and the like, or by the Admin chain methods of the same names.
- A parameter typed as `Firestore` or `DocumentReference` is not trusted on its own. Only values that flow from the handle count. The transaction and batch values inside `runTransaction(db, async (tx) => ...)`, `db.runTransaction(async (tx) => ...)`, `writeBatch(db)` and `db.batch()` count as Firestore values.

## Reads and writes

A query or reference does nothing until it is run. The effect happens at the call that runs it.

| Code | Effect |
|---|---|
| `getDoc(ref)`, `getDocs(q)`, `getDocFromServer`, `getDocsFromServer`, `getCountFromServer`, `getAggregateFromServer`; Admin `ref.get()`, `query.get()`, `query.count().get()`, `db.getAll(...refs)` | read the collection |
| `onSnapshot(ref or q, ...)`; Admin `ref.onSnapshot(...)` | read the collection (listen) |
| `addDoc(col, data)`; Admin `col.add(data)` | write, create |
| `setDoc(ref, data)` with no options; Admin `ref.set(data)`, `ref.create(data)` | write, create or replace (shown as upsert) |
| `setDoc(ref, data, { merge: true })`; Admin `ref.set(data, { merge: true })` | write, update |
| `updateDoc(ref, ...)`; Admin `ref.update(...)` | write, update |
| `deleteDoc(ref)`; Admin `ref.delete()`, `db.recursiveDelete(ref)` | write, delete |
| `runTransaction(db, fn)` / `db.runTransaction(fn)` | transaction step, same display as Prisma `$transaction`; `fn` is walked with `tx`; `tx.get` reads, `tx.set`/`update`/`delete`/`create` write |
| `writeBatch(db)` / `db.batch()` then `batch.set`/`update`/`delete`/`create`, then `batch.commit()` | each queued write happens at `commit()`; a batch never committed records nothing |
| `collectionGroup(db, 'orders')` run by any read | read every known collection whose last segment is `orders`; if none is known, unknown |
| A path built at runtime, a reference the walker can't resolve, `bulkWriter()`, `listCollections()`, `listDocuments()`, and any other Firestore method | **unknown** with a reason, e.g. "Cannot resolve the Firestore collection", "Pabalu doesn't follow Firestore bulk writers" |

Values that only build data are data-free and leave the unknown-package list: `serverTimestamp`, `increment`, `arrayUnion`, `arrayRemove`, `deleteField`, `Timestamp`, `FieldValue.*`, `FieldPath`, `GeoPoint`, `documentId`, `where`, `orderBy`, `limit`, `startAt`, `startAfter`, `endAt`, `endBefore`, `and`, `or`, `query`, `collection`, `doc`, `collectionGroup`. Firebase app setup (`initializeApp`, `getApps`, `getApp`, `cert`) is data-free too.

## Client-only access

If the project has Firestore calls in files that no traced entry reaches (typically `'use client'` components), add one project-level diagnostic: "N Firestore calls run in client code. Pabalu follows server code, so their reads and writes aren't shown." It lists up to 5 files with lines. These calls still add their collections and fields to the Database view (from the pre-pass), because the collection list is about the database, not about features.

## Explanations and labels

Use the existing templates ("Reads orders", "Updates orders", "Deletes from orders"), but say "document" instead of "row" for Firestore collections ("Creates a document in orders"). Today `writeObject` and `hedgedObject` in `src/explain/index.ts` hard-code "row", so this needs a small plumbing change: `Model` gains an optional `store?: 'firestore'`, and the explanation picks the noun by looking up the model. Saying "row" for a document database would teach beginners the wrong thing. *(Implementer's call, from the builder check.)* Query details use the existing `queryDetail` helpers where they fit (`where` filters). The infrastructure view already lists Firebase as a cloud service. It also shows a "Cloud Firestore" database box when the stack is detected.

## Validation

1. **Unit tests**:
   - stack detection;
   - the rules reader (nested matches, wildcards, recursive wildcards, a broken file);
   - the indexes reader;
   - the code pre-pass (both SDK styles, subcollections, collection groups, runtime paths);
   - each row of the reads-and-writes table, including conditional writes, a query never run, an uncommitted batch, a transaction, and a runtime path.
2. **A fixture app**:
   - a Next.js App Router app with server actions and a route handler, using both SDK styles;
   - about 4 collections, with one subcollection, a rules file and an index file;
   - one client component that calls Firestore directly, for the client-only note;
   - one deliberately unresolvable call.

   The answer key (reads, writes and unknowns per feature; collections and fields) is written **before** the reader runs.
3. **A real app.** None of the owner's projects use Firestore, so this is a public GitHub Next.js app that uses Firestore from server code. It is scanned on a temp copy at a pinned commit, and at least 10 features are hand-checked against the source, with counts measured, not estimated.
4. **A blind holdout**: a second public repo, not looked at while building. It is scanned at a pinned commit and scored against a hand-made answer key: exact matches, wrong edges, and missing edges flagged as unknown. The bar is zero wrong edges, the same method as the Supabase public holdout.
5. **The 7-project regression**: identical full-facts SHA-256 before and after on resort-booking, medical-clinic-web, medical-store, rental-dress, valley-portfolio, bz-fitness-hub and lfg-platform.
6. `npm run check` passes, including the self-sample guard (all bundled AI-read facts checked). The browser smoke test shows a Firestore project's Database view and one feature.

## Left to the implementer

- File names inside `src/engine/firestore/`, the exact value kinds and their fields.
- How the rules reader tokenizes (a small hand-written scanner is fine; no new dependency).
- How the pre-pass shares import resolution with `bindings.ts`.
- The wording of new unknown reasons: short and plain, as in existing reasons.
