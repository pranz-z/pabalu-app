# MongoDB Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make MongoDB a supported stack: detect it, list Mongoose models (with schema fields and `ref` relations) and driver collections (with fields seen in code) before the walk, and trace server-side Mongoose and `mongodb` driver calls into reads, writes and unknowns.

**Architecture:** A new `src/engine/mongodb/` folder holds the Mongoose schema reader, the driver pre-pass, the one-table merge, and the call handling. Stack detection, value kinds, call dispatch, the sweep, explanations and the infrastructure view get small hooks in the files the Firestore reader already touched. Mongoose queries and driver cursors are pending values executed where the walker already executes Drizzle builders (`Walker.unwrapPromises`), so a query built but never run records nothing.

**Tech Stack:** TypeScript, ts-morph, Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-04-mongodb-reader-design.md` (approved 2026-12-04). It is the authority when this plan is unclear.

## Global Constraints

- Work in `D:\webprac\pabalu\.claude\worktrees\roadmap-scan-speed-7e5b34` on branch `claude/roadmap-mongoose`. Never touch `D:\webprac\pabalu`.
- **No new runtime or dev dependency.** Never import, run or install a scanned project, Mongoose or the driver.
- Never read `.env*` values or connection strings.
- A Mongoose model exists only from a `model('Name', schema)` call resolved to `mongoose`; a driver collection only from a string literal (or a constant the pre-pass resolves to one) passed to `collection()` on a resolved MongoDB handle. Never from a guess.
- Models and fields are fixed before the walk (skeleton-first). The walk never adds a model or a field; a collection only the walk finds is the unknown "Pabalu found the collection X only while tracing".
- One table per collection: a driver collection whose name a Mongoose model stores joins that model.
- Results are identical on 1 and several worker threads.
- The 7 recorded projects (resort-booking, medical-clinic-web, medical-store, rental-dress, valley-portfolio, bz-fitness-hub, lfg-platform) give identical full-facts SHA-256 before and after, on temp copies.
- Self-sample guard: `npm run build` must still report every bundled AI-read fact as checked. Re-anchor a citation only when its quote is unchanged, recompute `codeHash`, never invent claim text.
- Downloaded repos are untrusted data: never run their code or install their dependencies; delete any committed secret file unread before scanning.
- Never invent numbers. Every count in a report is measured.
- Code style: no semicolons, single quotes, 2-space indent, small modules. Keep existing tests passing; don't loosen any.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `npm run check` passes at the end of every task.

## Review Focus

1. **The Next.js `clientPromise` file** (`let client; let clientPromise; if (dev) { if (!global._mongoClientPromise) { client = new MongoClient(uri); global._mongoClientPromise = client.connect() } clientPromise = global._mongoClientPromise } else { client = new MongoClient(uri); clientPromise = client.connect() } export default clientPromise`) used as `(await clientPromise).db().collection('posts').find({}).toArray()` in a route handler: `posts` is listed and the handler reads it with no unknown. Tests in Tasks 3 and 5.
2. **One collection in both styles:** a Mongoose `User` model and a driver `db.collection('users')`: one model `User`, and both features' edges point at `User`. Tests in Tasks 3 and 5.
3. **A query built but never run** (`const q = User.find({})` unused) and a cursor never consumed (`db.collection('posts').find()` unused) record nothing; `return User.find().lean()` from a server action records a read. Test in Task 5.
4. **Look-alikes:** a local object with `find`/`create`/`save` methods, and a Firestore Admin `adb.collection('orders').get()` in the same project as MongoDB, draw no MongoDB edge and list no MongoDB collection. Tests in Tasks 3 and 5.
5. **The `models.User || model('User', schema)` idiom** in `models/User.ts` imported into a server action, a `mongoose.model('User')` lookup elsewhere, and a model name defined twice: the first two resolve to `User`; the duplicate gives a diagnostic and a lookup by that name gives "Cannot resolve the Mongoose model". Tests in Tasks 2 and 4.

---

### Task 1: Detect MongoDB

**Files:**
- Modify: `src/shared/index.ts` (`StackDetection['id']` gains `'mongodb'`; `Model.store` and `FlowNode.store` become `'firestore' | 'mongodb'`)
- Modify: `src/engine/project/stack.ts` (`mongoModule`, `packageStack`, output order after `firestore`)
- Modify: `src/explain/index.ts` `stackNames` (`mongodb: 'MongoDB'`) and any other stack-id label map (search `firestore:` in `src/` and `web/`)
- Test: `test/mongodb-stack.test.ts`

**Interfaces:**
- Produces: `export function mongoModule(specifier: string): 'mongoose' | 'mongodb' | undefined` in `src/engine/project/stack.ts` (exactly `mongoose` or `mongodb`).

- [ ] **Step 1: Write the failing tests:**
  - imports of `mongoose` and of `mongodb` give `mongodb` evidence kind `import`; dependencies on either give kind `dependency`;
  - a project with `prisma/schema.prisma` holding `provider = "mongodb"` and an `@prisma/client` import has no `mongodb` entry;
  - `mongoModule('mongoose') === 'mongoose'`, `mongoModule('mongodb') === 'mongodb'`, `mongoModule('mongodb-memory-server') === undefined`, `mongoModule('@auth/mongodb-adapter') === undefined`;
  - stack order: a project with Firestore and MongoDB lists `firestore` before `mongodb`.
- [ ] **Step 2:** Run `npx vitest run test/mongodb-stack.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test, then `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(mongodb): detect the MongoDB stack`.

### Task 2: Read Mongoose models

**Files:**
- Create: `src/engine/mongodb/pluralize.ts` — Mongoose's default collection-name rules, copied from `lib/helpers/pluralize.js` of the `mongoose` npm package at a pinned version (download the tarball to the scratchpad, read only that file, never install). Cite the version in a comment.
- Create: `src/engine/mongodb/schema.ts`
- Test: `test/mongodb-schema.test.ts`

**Interfaces:**
- Produces: `export function collectionName(model: string): string` (pluralize.ts).
- Produces, in schema.ts:
  ```ts
  export interface Hook { name: string; when: 'pre' | 'post'; fn: Node; document?: boolean; query?: boolean }
  export interface MongooseModel { name: string; collection: string; site: Node; fields: Field[]; refs: [field: string, to: string][]; hooks: Hook[]; openHooks: boolean }
  export function readMongoose(project: Project, diagnostics: Diagnostic[]): MongooseModel[]
  export function modelCall(node: Node): { name: string; schema?: Node; collection?: string } | undefined
  ```
  `modelCall` recognises `model(...)` resolved to `mongoose` (named import, `mongoose.model`, default or namespace import, `connection.model`, `mongoose.connection.model`), including inside `mongoose.models.X || …` / `?? …`. `openHooks` is true when a `pre`/`post` call on the schema has a regex or non-literal name.

- [ ] **Step 1: Write the failing tests** (each a fixture with `models/*.ts` files):
  - `new Schema({ name: { type: String, required: true }, age: Number, tags: [String], owner: { type: Schema.Types.ObjectId, ref: 'User' }, address: { city: String }, items: [itemSchema] }, { timestamps: true })` gives fields `_id` (key, `ObjectId`), `name` (`String`, optional false), `age` (`Number`, optional true), `tags` (`String`, list), `owner` (`ObjectId`, foreignKey), `address.city` (`String`), the `itemSchema` fields as `items.<name>` with list true, `createdAt` and `updatedAt` (`Date`), in that order, and refs `[['owner', 'User']]`;
  - `_id: false` drops `_id`; `timestamps: { createdAt: 'made' }` gives `made` and `updatedAt`; `required: [true, 'msg']` is required; `'String'` and `mongoose.Schema.Types.Mixed` resolve; an unknown type gives `unknown`;
  - collection names: `model('User', s)` → `users`; `model('Person', s)` → `people`; `model('Box', s)` → `boxes`; `model('User', s, 'members')` → `members`; schema option `{ collection: 'accounts' }` → `accounts`;
  - **Review Focus 5:** `export default mongoose.models.User || mongoose.model('User', UserSchema)` and `import { model, models } from 'mongoose'; export default models.Post ?? model('Post', PostSchema)` both give a model; a schema imported from another file is read; a second `model('User', ...)` in another file gives one model at the first file in path order and a diagnostic containing "defined twice";
  - a schema built by a function call gives the model with no fields and the diagnostic "Pabalu couldn't read every field of the User schema";
  - `schema.pre('save', fn)`, `schema.post(['deleteOne', 'findOneAndDelete'], fn)` and `schema.pre('deleteOne', { document: true, query: false }, fn)` are recorded as hooks; `schema.pre(/^find/, fn)` sets `openHooks`;
  - a `model` function from another package, and a plain object with a `model` method, give no model.
- [ ] **Step 2:** Run `npx vitest run test/mongodb-schema.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Field type names are the Mongoose type names as written (`String`, `Number`, `Boolean`, `Date`, `Buffer`, `ObjectId`, `Mixed`, `Map`, `Decimal128`, `BigInt`, `UUID`). Resolve schema and name constants with the same static rules as `src/engine/firestore/collections.ts` (`staticString`, `constInitializer`); move any helper you share into `src/engine/project/syntax.ts` rather than importing Firestore internals.
- [ ] **Step 4:** Run the test, then `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(mongodb): read Mongoose models from their schemas`.

### Task 3: Driver collections, the one-table merge, and the skeleton

**Files:**
- Create: `src/engine/mongodb/handles.ts` (static handle resolution)
- Create: `src/engine/mongodb/collections.ts` (`readMongo`)
- Modify: `src/engine/index.ts` (call `readMongo` after `readFirestore` when `enabled.has('mongodb')`, push models, relations; set `analysis.mongodb`; skip `noSchemaReason` when MongoDB is present)
- Modify: `src/engine/analysis/walker.ts` (`Context.mongodb`)
- Test: `test/mongodb-collections.test.ts`

**Interfaces:**
- Consumes: `readMongoose`, `MongooseModel`, `collectionName` (Task 2).
- Produces, in handles.ts: `export function staticHandle(node: Node, depth?: number): 'client' | 'db' | 'collection' | undefined` — follows the spec's rules: `new MongoClient()`/`MongoClient.connect()` from `mongodb`, `.connect()`, `.db()`, `mongoose.connection`, `.db` on it, `await`, `const` initializers and imports, `let`/`var` and `global`/`globalThis` properties whose every assignment in the project is a handle, local function returns (every `return` a handle), named properties of returned object literals through destructuring; depth limit 8.
- Produces, in collections.ts:
  ```ts
  export interface MongoContext { collections: Map<string, string>; mongoose: Map<string, MongooseModel>; duplicates: Set<string> }
  export function readMongo(project: Project, diagnostics: Diagnostic[], taken: ReadonlySet<string>): { models: Model[]; relations: Relation[]; context: MongoContext }
  ```
  `collections` maps a collection name to its model name (a Mongoose model's name when one stores it). Models carry `store: 'mongodb'` and `kind: 'model'`. A name clashing with `taken` becomes `Name (MongoDB)` with a diagnostic, as Firestore does. Relations are `{ from: model, field, to }` for each ref.
- Produces: `Context.mongodb?: MongoContext` in walker.ts.

- [ ] **Step 1: Write the failing tests:**
  - **Review Focus 1:** the canonical `lib/mongodb.ts` `clientPromise` file (global cache, `let` assigned in both branches) plus a route handler using `(await clientPromise).db('blog').collection('posts')` lists model `posts` with `_id` and the fields the handler inserts and filters (`title`, `published`), `seen: 'code'`, optional true, type `unknown`;
  - a `connectToDatabase()` helper returning `{ client, db }` used as `const { db } = await connectToDatabase()` lists its collections;
  - a `let db` assigned once from `client.db()` and once from an unknown call is not trusted: its collections are not listed;
  - **Review Focus 2:** a Mongoose `User` model and `db.collection('users')` give exactly one model `User`, whose fields are the schema's only; `context.collections.get('users') === 'User'`;
  - `mongoose.connection.collection('logs')` and `mongoose.connection.db.collection('logs')` list `logs`;
  - **Review Focus 4:** in a project with both stacks, Firestore Admin `adb.collection('orders')` lists no MongoDB model `orders`;
  - a Prisma model `User` beside a Mongoose `User` gives `User (MongoDB)` and a diagnostic;
  - model order is stable: Mongoose models in file-path order, then driver-only collections by first use (file path, position).
- [ ] **Step 2:** Run `npx vitest run test/mongodb-collections.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement and wire into `src/engine/index.ts`.
- [ ] **Step 4:** Run the test, then `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(mongodb): driver collections and one table per collection`.

### Task 4: Track MongoDB values through the code

**Files:**
- Modify: `src/engine/analysis/values.ts` (new kinds below; `capabilities` true for them)
- Create: `src/engine/mongodb/calls.ts` (`isMongo`, `mongoFunction`, `mongoMember`, `mongoMethod`)
- Modify: `src/engine/analysis/invocations.ts` (dispatch, as for Firestore: members first, then functions when `walk.context.mongodb`, then methods on Mongo receivers)
- Test: `test/mongodb-values.test.ts`

**Interfaces:**
- Produces value kinds:
  ```ts
  | { kind: 'mongo-client' }
  | { kind: 'mongo-db' }
  | { kind: 'mongo-model'; model?: string; site: Node }          // model undefined: could not resolve
  | { kind: 'mongo-collection'; name?: string; site: Node }      // name: collection name
  | { kind: 'mongo-query'; model: string; op: 'read'; populate: string[]; lookups: string[]; site: Node }
  | { kind: 'mongo-cursor'; model: string; site: Node }
  | { kind: 'mongo-doc'; model: string; origin: 'new' | 'read' | 'unknown' }
  | { kind: 'mongo-session' }
  ```
- Produces: `export const isMongo = (value: Value) => boolean` and the three dispatch functions with the Firestore signatures (`(walk, receiver, name, args, site, frame, observe) => Frame[]`).
- Model values come from the default/named export of the `model(...)` call site (the walker evaluates the call; `mongoFunction` returns `mongo-model` for a `modelCall`), and from name lookups (`mongoose.model('User')`, `mongoose.models.User`, `models['User']`, `connection.model('User')`), resolved against `context.mongoose`; a name with no model or in `duplicates` gives `mongo-model` without `model` and the unknown "Cannot resolve the Mongoose model User" at use.

- [ ] **Step 1: Write the failing tests** (each checks an unknown reason for a probe method, as `test/firestore-client.test.ts` does):
  - **Review Focus 5:** a model from `models/User.ts` (`models.User || model(...)`) imported into a server action, and `mongoose.model('User')` in another action, both give "Unknown MongoDB method custom" for `.custom()` (proving a `mongo-model` value);
  - a duplicate model name looked up gives "Cannot resolve the Mongoose model User";
  - `clientPromise` awaited, `.db()`, `.collection('posts')` gives a collection value ("Unknown MongoDB method custom");
  - a parameter typed `Collection` and a local object with a `find` method give no MongoDB reason;
  - a model passed to an unknown function gives "may reach database effects".
- [ ] **Step 2:** Run `npx vitest run test/mongodb-values.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Unknown methods report "Unknown MongoDB method X".
- [ ] **Step 4:** Run the test, then `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(mongodb): track models, clients and collections`.

### Task 5: Reads and writes

**Files:**
- Modify: `src/engine/mongodb/calls.ts`
- Modify: `src/engine/analysis/walker.ts` (`unwrapPromises` executes a `mongo-query`, as it does `drizzle-query`)
- Test: `test/mongodb-calls.test.ts`

**Interfaces:**
- Produces: `export function executeMongo(walk: Walker, query: Extract<Value, { kind: 'mongo-query' }>, frame: Frame, site?: Node): Frame[]` — records the read of `query.model` (`findMany`, or `findUnique` for `findOne`/`findById`/`exists`), then a read of each populated and looked-up model, sets `node.store = 'mongodb'`, returns a promise of data (with a rejected path when failures are caught, as Firestore's `run`).
- Writes are recorded at the call (Mongoose write methods return queries too, but are awaited in practice; record at the call, as the Prisma reader does) with ops `create`, `update`, `upsert`, `delete` per the spec's table.

- [ ] **Step 1: Write the failing tests** (both styles, one function per row of the spec's reads-and-writes table):
  - Mongoose reads `find`, `findOne`, `findById`, `countDocuments`, `estimatedDocumentCount`, `exists`, `distinct`, `aggregate` each give one read of `User`;
  - `.populate('owner')` on a `Post` query reads `Post` and `User`; `populate` of a field with no ref gives "Cannot resolve the populated model";
  - `aggregate([{ $lookup: { from: 'users' } }])` reads both; `$out` gives "Pabalu doesn't follow MongoDB $out and $merge";
  - writes: `create`, `insertMany`, `new User(d).save()` → `User.create`; `(await User.findById(id)).save()` → `User.update`; `doc.save()` on a parameter typed document → no edge (untrusted) — and on a document of unknown origin from a model value → `User.upsert`; `updateOne`/`updateMany`/`findOneAndUpdate`/`findByIdAndUpdate`/`replaceOne`/`findOneAndReplace` → `update`, with `{ upsert: true }` → `upsert`; `deleteOne`/`deleteMany`/`findOneAndDelete`/`findByIdAndDelete` → `delete`; `bulkWrite([{ insertOne }, { updateOne }, { deleteMany }])` → `create`, `update`, `delete`;
  - driver: `find().toArray()`, `find().next()`, `for await (const d of col.find())`, `findOne`, `countDocuments`, `distinct` read; `insertOne`/`insertMany` create; `updateOne` with and without `upsert`; `deleteMany` delete;
  - **Review Focus 1:** the `clientPromise` handler reads `posts` with no unknown;
  - **Review Focus 2:** a driver write to `users` records `User.create`;
  - **Review Focus 3:** `const q = User.find({})` unused records nothing; `col.find()` never consumed records nothing; `return User.find().lean()` from a server action records a read; `await User.find().exec()` records a read;
  - a write inside `if (x)` is conditional;
  - **Review Focus 4:** a local look-alike object records nothing; Firestore Admin calls in the same project record only Firestore edges;
  - `col.watch()` → "Pabalu doesn't follow MongoDB change streams"; `col.createIndex()` → "Pabalu doesn't follow MongoDB collection admin calls"; a collection proved only during the walk → "Pabalu found the collection X only while tracing".
- [ ] **Step 2:** Run `npx vitest run test/mongodb-calls.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test, then `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(mongodb): trace reads and writes`.

### Task 6: Transactions and middleware

**Files:**
- Create: `src/engine/mongodb/hooks.ts` (the operation-to-middleware table)
- Modify: `src/engine/mongodb/calls.ts`
- Test: `test/mongodb-hooks.test.ts`

**Interfaces:**
- Produces: `export function firedHooks(model: MongooseModel, call: string, receiver: 'model' | 'doc' | 'query'): { pre: Hook[]; post: Hook[] }` from a table checked against Mongoose's middleware docs at the version pinned in Task 2 (cite it): `create` and `doc.save` → `save` (document); `insertMany` → `insertMany` (model); `findByIdAndUpdate` → `findOneAndUpdate`; `findByIdAndDelete` → `findOneAndDelete`; query `updateOne`/`deleteOne`/`updateMany`/`deleteMany`/`find`/`findOne` → the same name (query); `doc.updateOne()`/`doc.deleteOne()` → those names only for hooks with `document: true`; and the rest of the spec's table.

- [ ] **Step 1: Write the failing tests:**
  - `session.withTransaction(async () => { … })`, `mongoose.connection.transaction(async session => { … })` and `client.withSession(s => s.withTransaction(fn))` give one transaction node with the reads and writes inside;
  - a `pre('save')` hook that does `await AuditLog.create(...)` makes `User.create(...)` record `AuditLog.create` before `User.create` (node order);
  - `User.insertMany` does not run the `save` hook; `User.findByIdAndUpdate` runs a `findOneAndUpdate` hook; `doc.deleteOne()` runs a `deleteOne` hook only when registered with `{ document: true }`;
  - a hook body `if (this.isModified('email')) await Log.create(...)` gives a conditional `Log.create`;
  - `this.constructor.countDocuments()` in a `save` hook reads the same model; `this.model('Post').deleteMany(...)` in a hook deletes `Post`;
  - a model with `openHooks` gives "Mongoose middleware on User may run more effects" on each write to it, and no reason on reads.
- [ ] **Step 2:** Run `npx vitest run test/mongodb-hooks.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Walk hooks with `walk.invoke(hook fn, args, site, frame, observe)` and `this` bound to a `mongo-doc` (`origin: 'unknown'`) or a `mongo-query` value of the model; `pre` before the operation's step, `post` after, in registration order.
- [ ] **Step 4:** Run the test, then `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(mongodb): transactions and Mongoose middleware`.

### Task 7: Sweep, wording, notes and the infrastructure box

**Files:**
- Modify: `src/engine/sweep/foreign.ts` (data-free names when `mongodb` is detected: `Types.ObjectId`, `ObjectId`, `isValidObjectId`, `Schema`, `Decimal128`, `mongoose.connect`, `mongoose.set`, `client.connect`, `client.close`, `model`/`models` setup)
- Modify: `src/engine/sweep/origins.ts` (MongoDB handles and models count as capability origins, only when `mongodb` is detected)
- Modify: `src/engine/index.ts` (no "Unsupported ORM used through mongoose" diagnostic when `mongodb` is detected)
- Modify: `src/explain/index.ts` (`rows`/`row` say documents for `store === 'mongodb'`; `export const mongoNote = 'These MongoDB collections have no schema in your code. Pabalu lists the fields it saw.'` in the `database` summary only when a driver-only collection exists)
- Modify: `web/Workspace.tsx` (the `mongoNote` banner in the Database view, beside the Firestore one)
- Modify: `src/engine/infrastructure/index.ts` (a `{ id: 'mongodb', label: 'MongoDB' }` database box, first stack evidence)
- Test: `test/mongodb-app.test.ts`

- [ ] **Step 1: Write the failing tests:**
  - a Mongoose app has no "Uses mongoose" or "Unsupported ORM used through mongoose" reason or diagnostic; `mongoose.connect(uri)` in a `dbConnect()` helper adds no unknown;
  - a model passed to `setTimeout(() => User.create(...))` still raises the sweep's "may reach a database effect";
  - Mongo steps say "User document"/"User documents"; Prisma steps still say "row";
  - `diagramSummary(facts, 'database')` contains `mongoNote` for an app with a driver-only collection and not for a Mongoose-only app;
  - infrastructure has `{ id: 'mongodb', label: 'MongoDB', evidence: [...] }` for a MongoDB app and nothing for a Prisma-on-MongoDB app.
- [ ] **Step 2:** Run `npx vitest run test/mongodb-app.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test, then `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(mongodb): sweep, document wording, notes and infrastructure box`.

### Task 8: Fixture app with an answer key

**Files:**
- Modify: `test/mongodb-app.test.ts`

- [ ] **Step 1: Write the fixture and its key before running it.** A Next.js App Router app (`package.json` with `next`, `mongoose`, `mongodb`): models `User` (ref-free, `pre('save')` hook that creates an `AuditLog`), `Post` (`author` ref `User`, nested `meta.views`, `comments: [commentSchema]`), `AuditLog`, `Tag` via the `models.X ||` idiom; `lib/mongodb.ts` canonical `clientPromise`; server actions `createPost`, `listPosts` (`find().populate('author').lean()`), `publish` (`findByIdAndUpdate`), `removeUser` (transaction deleting `User` and `Post`); route handler `GET`/`POST` on `app/api/stats/route.ts` using the driver on `stats` (driver-only) and `users` (shared with `User`); one action `byName(name)` doing `db.collection(name).find().toArray()` (unresolvable). Key: models with fields and kinds, relations, and per-feature reads, writes (with `?` for conditional) and unknown reasons.
- [ ] **Step 2:** Run `npx vitest run test/mongodb-app.test.ts`. Expected: PASS against the key; where it fails, fix the reader (never the key) unless the key contradicts the spec, and ledger a ruling.
- [ ] **Step 3:** Add the `workers: 1` vs `workers: 3` identical-JSON test. Run. Expected: PASS.
- [ ] **Step 4:** `npm run check`, then commit `test(mongodb): fixture app with answer key`.

### Task 9: Validation and docs

**Files:**
- Create: `docs/mongodb-validation.md`
- Modify: `README.md` ("Supported projects and limits": MongoDB bullet, first line), `docs/SPEC.md` (MongoDB section)

- [ ] **Step 1: Regression.** Build `main` and the branch with `npx tsc -p tsconfig.build.json --outDir .work/<name>`; run `node scripts/measure-scan.mjs <dist> <copy> 1` on the 7 sanitized copies. Expected: identical full-facts SHA-256 for all 7 (the hashes in `docs/firestore-validation.md`).
- [ ] **Step 2: Real apps.** Pick two public Next.js App Router repos (one Mongoose, one driver) that use MongoDB in server actions or route handlers; pin commits; download source tarballs into their own scratchpad folders; delete committed secret files unread; scan with one worker. Hand-check at least 10 features against the source. Fix wrong edges test-first; record each fix.
- [ ] **Step 3: Blind holdout.** A third public repo not read while building. Write the answer key from its source into the scratchpad before the first scan, then score: exact, wrong edges, missing edges. Bar: zero wrong edges.
- [ ] **Step 4:** Write `docs/mongodb-validation.md` (method, pinned commits, tables, totals, the command), and the README and SPEC sections.
- [ ] **Step 5:** `npm run check` and `node test/partial-browser.mjs`. Expected: PASS. Commit `docs(mongodb): validation and support notes`.

## Done means

- All 9 tasks committed, `npm run check` green, the self-sample at 34 checked facts.
- The 7 recorded projects identical to `main`.
- Real apps: at least 10 features checked, wrong edges counted. Holdout: zero wrong edges.
- A fresh whole-branch review run and its Critical/Important findings fixed test-first.
