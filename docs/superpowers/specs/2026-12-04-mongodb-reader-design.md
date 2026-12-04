# MongoDB reader (Mongoose and the `mongodb` driver): design

Status: draft for the owner's approval (2026-12-04). Roadmap project 2 ("More data readers"), second reader, after Firestore (PR #7, merged as 869e63f).

## Intent

Today a Next.js app that keeps its data in MongoDB gets no reads, no writes and an empty Database view. A `mongoose` import adds one "Unsupported ORM used through mongoose" diagnostic, and the calls themselves end up as unknowns. The roadmap's reason for this project is that "unknown" today mostly means "a data layer we don't read". This reader makes MongoDB a supported stack with the same rules as the other readers: read the code as text, never run it or connect to a database, and say "unknown" with a reason when a call can't be proven.

## Decisions the owner made (2026-12-04)

1. **Both styles (option B):** Mongoose models and the official `mongodb` driver. Next.js MongoDB apps split between the two (Next.js's own MongoDB example uses the driver).

## Calls made in the conversation (owner may correct)

- **One table per collection, even when both styles touch it.** A Mongoose model `User` and a driver `db.collection('users')` are the same data, so they are one model, named after the Mongoose model (`User`). Mongoose stores a model in its third `model()` argument, else the schema's `collection` option, else the pluralized lowercase model name. Two tables for one collection would mislead.
- **Same build shape as Drizzle and Firestore:** a static pre-pass for models before the feature walk, then values the walker follows. Approaches below.

## Goals

1. **Detect MongoDB** as a stack (`mongodb`) from an import of `mongoose` or `mongodb`, or a dependency on either. Both packages exist only to talk to MongoDB, so a dependency is enough (unlike `firebase`). A Prisma schema with `provider = "mongodb"` stays a Prisma project and doesn't change.
2. **List models** in the Database view before the feature trace starts:
   - Mongoose models with fields, types, required flags and `ref` relations, from their schemas;
   - driver collections with the fields seen in code, as Firestore does.
3. **Trace reads and writes** through the Mongoose model or driver collection value that made them (ADR-0017), in server actions, route handlers, server-rendered pages and code they call.
4. **Report unknowns** with a file, line and reason for everything else.
5. **No change** to any other project. The 7 recorded projects give identical full results (full-facts SHA-256 with `scripts/measure-scan.mjs`). None of them depends on `mongoose` or `mongodb` (checked 2026-12-04).

## Non-goals (this project)

- Express, Fastify, Koa or NestJS entry points. Most MERN apps are Express APIs; Pabalu reads Next.js App Router (and Laravel) entries only. Express support would be its own project. Mongoose models in such a repo still appear in the Database view if the stack is detected, but no features trace them.
- Pages Router API routes (`pages/api`), as today.
- Mongoose discriminators, plugins' added fields or methods, virtuals and custom static or instance methods' bodies beyond what the walker already follows as ordinary functions.
- Schema validation rules (`min`, `match`, custom validators) as meaning. Only `required`, `unique`, `default` and `ref` are read.
- Change streams (`watch`), GridFS, Atlas Search, collection admin (`createIndex`, `drop`, `listCollections`): each is an unknown with a reason.
- Field types for driver collections from TypeScript generics (`collection<User>('users')`).
- Other data readers.

## Anti-goals (failure even if it works)

- A model or collection invented from a guess. A Mongoose model exists only from a `model('Name', schema)` call on the `mongoose` import (or `mongoose.models.Name || model(...)`), and a driver collection only from a string literal (or a constant resolving to one) passed to `collection()` on a value that flows from `MongoClient`, `mongoose.connection` or a `Db`.
- An edge drawn for an object that only looks like a model: `something.find()` on a value that isn't a Mongoose model or driver collection never draws an edge.
- A query built but never run, recorded as a read. A Mongoose query runs when awaited, `.exec()`d, `.then()`d or returned; a driver cursor runs when consumed.
- A write shown as unconditional when it is inside an `if` or on one path only.
- Reading `.env*` values or connection strings. The connection URI is never read.
- Any change to results on projects that don't use MongoDB.

## Constraints

- TypeScript, ts-morph as today. No new runtime dependency; Mongoose and the driver are never installed or imported by Pabalu.
- Follow the existing structure:
  - stack detection in `src/engine/project/stack.ts`;
  - a new `src/engine/mongodb/` folder for the pre-pass (models, fields, relations) and call handling;
  - values in `src/engine/analysis/values.ts`, dispatched from `invocations.ts` as the Firestore reader does;
  - effects through `walk.flow.read` and `walk.flow.write`;
  - the unknown-package list and the safety sweep in `src/engine/sweep/`.
- Models must be known before the trace (skeleton-first). Results must not depend on file order or worker count.
- Tests use the in-memory `fixture()` helper. Real projects are scanned on temp copies, never in place, and their code is never run nor their dependencies installed.

## Approaches considered

| Approach | For | Against | Verdict |
|---|---|---|---|
| **A. Static pre-pass for models, then tracked values in the walker** | Same shape as Drizzle and Firestore; skeleton-first; edges only from real model values | Most work | **Picked** |
| B. Find models from TypeScript types (`Model<T>`, `HydratedDocument<T>`) | Little parsing | Fails in JavaScript apps and untyped code; slow type resolution | Rejected |
| C. Match call text (`User.find(`) without values | Fast | Draws edges for any object with a `find` method; breaks the zero-wrong-edges bar | Rejected |

## Mongoose models

**Finding a model.** A pre-pass over every source file finds `model('Name', schema[, 'collection'])` calls where `model` resolves by import to `mongoose` (`mongoose.model`, `import { model } from 'mongoose'`, `connection.model`), including the Next.js idiom `mongoose.models.Name || mongoose.model('Name', schema)` (or `??`). The name must be a string literal or a `const` resolving to one. The model is located at that call. A model defined twice with the same name (for example in two apps of a monorepo) is one model at its first location, in file-path order, with a diagnostic.

**Looking a model up by name** *(implementer's call, from the builder check)*. `mongoose.model('User')` with one argument, `mongoose.models.User`, `mongoose.models['User']` and `connection.model('User')` give the model named `User` from the pre-pass list, when the name is a literal (or a `const` string) and exactly one model has that name. A name with no model or with two definitions gives an unknown, "Cannot resolve the Mongoose model User", never an edge.

**Its collection.** The third argument, else the schema's `collection` option, else Mongoose's own default: the model name lowercased and pluralized with Mongoose's pluralization rules. The collection name is kept for matching driver collections (one table per collection) and shown in the model's details.

**Its schema.** The second argument resolved statically to a `new Schema({...}, options)` / `new mongoose.Schema(...)` object literal: inline, a `const` in the same file or an imported `const`. Anything else (a function that builds the schema, a spread of an unknown object) gives the model with the fields it could read plus a diagnostic "Pabalu couldn't read every field of the User schema".

**Fields.** One `Field` per path:
- Type from the value: `String`, `Number`, `Boolean`, `Date`, `Buffer`, `Schema.Types.ObjectId` / `mongoose.Types.ObjectId` / `'ObjectId'`, `Mixed`, `Map`, `Decimal128`, `BigInt`, `UUID`; the string forms (`'String'`); or the object form `{ type: X, required, unique, default, ref }`.
- Arrays (`[String]`, `[{ type: ObjectId, ref: 'Post' }]`, `{ type: [String] }`) set `list: true`.
- A nested plain object (`address: { city: String }`) gives dotted fields (`address.city`). A nested schema (`items: [itemSchema]`) gives dotted fields from that schema, marked `list` when in an array.
- `required: true` (or `[true, 'message']`) sets `optional: false`; otherwise `optional: true`. `unique` and `default` are shown as today's field details are.
- `_id` is added as the key (type ObjectId) unless the schema sets `_id: false`. `timestamps: true` adds `createdAt` and `updatedAt` (Date); `timestamps: { createdAt: 'made' }` uses the given names. `versionKey` (`__v`) is not shown.
- An unrecognised type gives `unknown`.

**Relations.** A field with `ref: 'Name'` (string literal, or a model resolved statically) gets a `Relation` from this model to `Name`, and the field is marked `foreignKey`. A `ref` to a name no model has gives a diagnostic and no relation. `refPath` gives no relation (it's decided at runtime).

**Middleware.** `schema.pre(name, fn)` and `schema.post(name, fn)` with a literal name or array of names (`'save'`, `'deleteOne'`, `'findOneAndUpdate'`, …) found statically on a model's schema are recorded. A hook registered with a regular expression or a non-literal name adds an unknown to each write on that model: "Mongoose middleware on User may run more effects". *(Implementer's calls, from the builder check:)*
- **Which call fires which hook follows Mongoose's own rules**, as a table in the code with a test per row, checked against Mongoose's middleware documentation at a pinned version: `create()` and `doc.save()` fire `save`; `insertMany` fires `insertMany`, not `save`; `findByIdAndUpdate` fires `findOneAndUpdate`; `findByIdAndDelete` fires `findOneAndDelete`; query `updateOne`/`deleteOne` fire query middleware, and document `doc.updateOne()`/`doc.deleteOne()` fire document middleware only for hooks registered with `{ document: true }`; and so on for the rest of the table above.
- **`pre` hooks are walked before the operation's step and `post` hooks after it**, in registration order.
- **Hook writes get no special status.** Their conditions come from ordinary path logic (`if (this.isModified('x'))` makes a write conditional). A `pre` hook path that throws or calls `next(err)` ends that path before the operation, so the operation is conditional only if a path through the hook can skip it, as the walker already decides.
- **`this` inside a hook** is a document (document middleware) or query (query middleware) of the same model, so `this.constructor`, `this.model('Other')` and `this.populate(...)` resolve.

## Driver collections

**Handles.** A `MongoClient` from `mongodb` (`new MongoClient(uri)`, `MongoClient.connect(uri)`), the Next.js `clientPromise` pattern (a promise of a client, awaited), `client.db(name?)` giving a `Db`, and `mongoose.connection.db` / `mongoose.connection.collection(name)` giving the same. Handles are tracked through variables, exports and imports, like the Prisma client. A parameter typed `Db` or `Collection` is not trusted on its own.

**How far the pre-pass follows a handle** *(implementer's call, from the builder check)*. The pre-pass stays syntactic (no walker), but follows the shapes real driver apps use, so the `clientPromise` file and `connectToDatabase()` helpers don't turn every collection into "found only while tracing":
- `const` initializers and imports, as in the Firestore pre-pass;
- a `let`/`var` variable, or a `global`/`globalThis` property (`global._mongoClientPromise`), when **every** assignment to it in the project is itself a handle (this covers the cached `if (dev) … else …` pattern);
- `await` of a handle, and `.then(client => client.db())`-style results are not followed (unknown is fine);
- a call to a local function whose every `return` is a handle, or an object literal whose named property (`{ client, db }`) is a handle, followed through destructuring (`const { db } = await connectToDatabase()`);
- at most 8 steps deep, cycles stop. Anything else adds nothing. An assignment that is not a handle anywhere makes the variable untrusted, so a collection is never invented.

**Collections.** `db.collection(name)` where `name` resolves statically as in the Firestore reader (string literal, `const`, a property of a `const` object literal of strings, or a `const` collection reference built from those). The pre-pass lists each new name as a model located at its first use, in a stable order. If a Mongoose model stores the same collection, the driver collection joins that model instead (one table). Database names (`client.db('shop')`) are not part of the name: two databases with a same-named collection show as one, a known limit stated in the README.

**Fields.** For collections no Mongoose model owns: top-level keys of documents passed to `insertOne` / `insertMany`, filter keys (`{ status: 'new' }`, ignoring operators such as `$or`), sort keys, and keys inside `$set`, `$inc`, `$push` and the like in updates, when the pre-pass can resolve the collection. Type `unknown`, `optional: true`, marked as seen in code (the existing `seen` mark gains nothing new: `'code'`). `_id` is added as the key. A Mongoose model's fields are its schema; driver calls don't add fields to it.

**Paths the walk proves but the pre-pass didn't list** are an unknown, "Pabalu found the collection orders only while tracing", with no edge and no late model, as in the Firestore reader.

## Reads and writes

A Mongoose query or a driver cursor does nothing until it runs. The effect happens where it runs.

| Code | Effect |
|---|---|
| Mongoose `find`, `findOne`, `findById`, `countDocuments`, `estimatedDocumentCount`, `exists`, `distinct`, `aggregate` | read the model |
| `.populate('field')` on a query or document, `Model.populate(docs, ...)` | also read the model the field's `ref` names; an unknown `ref` or `refPath` is an unknown |
| `aggregate([...])` with `$lookup: { from: 'literal' }` | also read that collection; `$out` / `$merge` are unknowns |
| Mongoose `create`, `insertMany`, `new Model(data).save()` | write, create |
| `doc.save()` on a document from a read | write, update |
| `doc.save()` where the walker can't tell which | write, upsert |
| `updateOne`, `updateMany`, `findOneAndUpdate`, `findByIdAndUpdate`, `replaceOne`, `findOneAndReplace`; `doc.updateOne` | write, update (upsert when the options hold `upsert: true`) |
| `deleteOne`, `deleteMany`, `findOneAndDelete`, `findByIdAndDelete`, `findOneAndRemove`, `findByIdAndRemove`; `doc.deleteOne()` | write, delete |
| `bulkWrite([...])` with literal operation keys | one write per key: `insertOne` create, `updateOne`/`updateMany`/`replaceOne` update, `deleteOne`/`deleteMany` delete; anything else unknown |
| Driver `find(...)` / `aggregate(...)` consumed by `toArray`, `next`, `forEach`, `for await`, `hasNext`, `tryNext` | read the collection |
| Driver `findOne`, `countDocuments`, `estimatedDocumentCount`, `distinct` | read |
| Driver `insertOne`, `insertMany` | write, create |
| Driver `updateOne`, `updateMany`, `replaceOne`, `findOneAndUpdate`, `findOneAndReplace` | write, update (upsert with `upsert: true`) |
| Driver `deleteOne`, `deleteMany`, `findOneAndDelete` | write, delete |
| Driver `bulkWrite` | as Mongoose's |
| `session.withTransaction(fn)`, `connection.transaction(fn)`, `mongoose.connection.transaction(fn)`, `client.withSession(fn)` with a transaction inside | transaction step, same display as Prisma `$transaction`; `fn` is walked |
| `watch`, GridFS, `createIndex`, `drop`, `listCollections`, `Model.where(...)` built from a runtime model name, and any other method on a model or collection | **unknown** with a reason, e.g. "Pabalu doesn't follow MongoDB change streams", "Unknown MongoDB method X" |

Mongoose query chain methods (`select`, `sort`, `limit`, `skip`, `lean`, `where`, `equals`, `session`, `populate`, …) keep the query; they add no effect on their own. Values that only build data are data-free and leave the unknown-package list: `Types.ObjectId`, `ObjectId`, `isValidObjectId`, `Schema`, `Decimal128`, and connection setup (`mongoose.connect`, `mongoose.set`, `client.connect`, `client.close`, a local `dbConnect()` that only connects). The "Unsupported ORM used through mongoose" diagnostic goes away when this reader runs.

## Explanations and labels

MongoDB steps say "document" instead of "row" ("Creates a document in User"), extending the Firestore plumbing: `Model.store` and `FlowNode.store` become `'firestore' | 'mongodb'`. Mongoose models have a schema, so the Database view gets no "no schema" note for them. Driver-only collections get one note: "These MongoDB collections have no schema in your code. Pabalu lists the fields it saw." The infrastructure view shows a "MongoDB" database box when the stack is detected.

Model names that clash with another reader's model in the same project get " (MongoDB)", as Firestore does.

## Validation

1. **Unit tests:**
   - stack detection, including a Prisma-on-MongoDB project that must not change;
   - the schema reader (types, arrays, nested objects and schemas, required, timestamps, `_id: false`, refs, the `models.X ||` idiom, the collection name rules);
   - the driver pre-pass (handles, `clientPromise`, constants, the one-table merge);
   - each row of the reads-and-writes table, including a conditional write, a query never awaited, an unconsumed cursor, a transaction, middleware, and a runtime model name.
2. **A fixture app:** a Next.js App Router app with server actions and a route handler, about 4 Mongoose models with a `ref` and a nested schema, one driver-only collection, one collection used by both styles, one `pre('save')` hook that writes another model, and one deliberately unresolvable call. The answer key (models, fields, relations; reads, writes and unknowns per feature) is written **before** the reader runs. `workers: 1` and `workers: 3` must give the same JSON.
3. **Real apps:** two public Next.js App Router repos, one using Mongoose and one using the driver, pinned and scanned on temp copies. At least 10 features hand-checked against the source, counts measured.
4. **A blind holdout:** a third public repo, not read while building, with its answer key written before the first scan. The bar is zero wrong edges.
5. **The 7-project regression:** identical full-facts SHA-256 before and after on resort-booking, medical-clinic-web, medical-store, rental-dress, valley-portfolio, bz-fitness-hub and lfg-platform.
6. `npm run check` passes, including the self-sample guard. `node test/partial-browser.mjs` passes.

## Left to the implementer

- File names inside `src/engine/mongodb/`, the value kinds and their fields.
- The pluralization table: copy Mongoose's own rules (`mongoose/lib/helpers/pluralize`), checked against its source at a pinned version, not guessed.
- How the pre-pass shares import resolution with the Firestore pre-pass (`modules.ts`).
- The wording of new unknown reasons and diagnostics: short and plain, as in existing reasons.
