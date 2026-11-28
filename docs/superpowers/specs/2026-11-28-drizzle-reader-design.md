# Drizzle reader: design

Status: draft for the owner's review (2026-11-28). The owner chose this as the first group-4 coverage project. Implementer: Codex, from the plan `docs/superpowers/plans/2026-11-28-drizzle-reader.md`.

## Intent

Drizzle is the most common data layer in AI-built Next.js apps that Pabalu cannot read today. Its calls show as unknown packages (ADR-0013), so features that only use Drizzle get no reads, no writes and no database diagram. This reader makes Drizzle a supported stack, with the same evidence rules as Prisma, Supabase and node-postgres: parse the code as text, never run it, and say "unknown" with a reason when a call cannot be proven.

## Goals

1. **Detect Drizzle** as a stack (`drizzle`) from package dependencies (`drizzle-orm`, `drizzle-kit`), imports (`drizzle-orm`, `drizzle-orm/*`) and `drizzle.config.{ts,js,mjs,cjs}`.
2. **Read the schema** from TypeScript table definitions (`pgTable`, `mysqlTable`, `sqliteTable`, and `pgSchema(...).table`) into the existing `Model`, `Field` and `Relation` types, so the Database diagram, System view and every other view work unchanged.
3. **Trace queries** through the client that made them (ADR-0017): the core builders, the relational `db.query` API, transactions and batches.
4. **Report unknowns** with a location and a reason for everything else.
5. Pass the existing regression check: features of the 7 recorded projects stay identical, **except medical-store**, which uses Drizzle and should gain resolved reads and writes. Its before/after difference is reported, not hidden.

## Non-goals (this project)

- Drizzle's SQL migration files as a schema source. The TypeScript schema is the source of truth; migrations are a later option.
- Following `sql` template text into tables (`db.execute(sql\`...\`)`, `sql\`...\`` inside `.where`): reported as unknown, like dynamic SQL elsewhere.
- Drizzle's `$count`, views (`pgView`), `pgEnum` as models, row-level security policies, Drizzle Studio, and the `drizzle-zod` family.
- UI changes beyond what the stack label and existing views show by themselves.
- Other data readers (Firestore, Mongoose, TypeORM and so on).

## Anti-goals (failure even if it works)

- A write drawn as unconditional when it sits inside an `if` or only runs on one path.
- A table drawn from a guess (a variable that might be a table) instead of a resolved schema table.
- A builder that is never awaited or executed being recorded as a read or write.
- Running or importing the project's `drizzle.config.*` or schema files. They are read as text with ts-morph, like everything else.
- Any change to Prisma, Supabase, pg or Neon results on projects that do not use Drizzle.

## Constraints

- TypeScript, ts-morph 28 on TypeScript 6 as today. **No new runtime dependency.** Drizzle itself is not installed or imported by Pabalu.
- Follow the existing structure: stack detection in `src/engine/project/stack.ts`, schema readers feeding `Model`/`Relation` (`src/engine/schema/index.ts` for Prisma), client provenance in `src/engine/analysis/bindings.ts`, call dispatch in `src/engine/analysis/invocations.ts`, query effects through `walk.flow.read` / `walk.flow.write` (see `queries.ts` for Prisma and `postgres.ts` for pg), unknown packages and the safety sweep in `src/engine/sweep/`.
- Never read `.env*` values. `drizzle.config.*` often calls `loadEnv` or reads `process.env`; only static literals are used, the rest is ignored.
- Tests use the in-memory `fixture()` helper in `test/fixture.ts`. The 7-project regression and the medical-store check run on temp copies, never the owner's folders.

## Approaches considered

| Approach | For | Against | Verdict |
|---|---|---|---|
| **Read the TS schema with ts-morph and trace builder chains as new walker values** | Same evidence model as every other reader; tables resolved by symbol, so renamed imports work | Builder chains need several new value kinds | **Picked** |
| Read only Drizzle's generated SQL migrations and reuse the Postgres parser | Reuses existing code | Many projects push without migrations; SQLite/MySQL migrations aren't parsed yet; queries still need tracing | Rejected for now (possible later schema fallback) |
| Treat any `.from(x)` / `.insert(x)` call as a Drizzle query by name | Fast to build | Confident wrong arrows on any other library with the same method names | Rejected (anti-goal) |

## Schema reading

- **Where to look:** if `drizzle.config.*` has a static `schema` string or array of strings (paths or simple globs), read those files. Otherwise read every project source file that imports from `drizzle-orm/pg-core`, `drizzle-orm/mysql-core` or `drizzle-orm/sqlite-core`. A config whose `schema` is not static falls back to the import search and adds a diagnostic.
- **Tables:** a call to `pgTable` / `mysqlTable` / `sqliteTable` (resolved by import, aliases allowed) or `<schema>.table(...)` where `<schema>` comes from `pgSchema(...)`. The **model name is the exported variable name** (what the code uses); `mappedName` is the SQL name from the first argument.
- **Fields:** each property of the columns object (the second argument, or the object returned by a column callback `(t) => ({...})`). The type is the builder's name (`text`, `integer`, `uuid`, `timestamp`...). `.notNull()` makes it required, `.primaryKey()` marks `key`, `.default*()` sets `default`, `.array()` sets `list`, and the column name argument sets `mappedName` when it differs.
- **Relations:**
  - `.references(() => other.col)` on a column gives a solid `Relation` and marks the field `foreignKey`.
  - Table-level `foreignKey({ columns, foreignColumns })` in the third argument also counts.
  - `relations(table, ({ one, many }) => ...)` from `drizzle-orm` records relations for the relational query API (`with`). A `one(...)` with explicit `fields`/`references` is a solid relation. Others are only used to resolve `with` and do not draw new arrows.
  - A field ending in `Id`/`_id` that matches another table name but has no `references` is shown as a **possible link** (dashed, "not enforced by the database"), using the same mechanism Prisma uses for unenforced links.
- Anything the reader cannot resolve (computed table names, spread column objects, columns from helper functions it cannot follow) adds a diagnostic with file and line and is left out, never guessed.

## Client provenance

- A Drizzle client is the result of `drizzle(...)` imported from any `drizzle-orm/<driver>` module (node-postgres, postgres-js, neon-http, neon-serverless, vercel-postgres, mysql2, planetscale-serverless, better-sqlite3, libsql, d1, bun-sqlite, expo-sqlite, op-sqlite, pglite and future drivers matched by the `drizzle-orm/` prefix). The client is tracked through variables, exports and imports like the Prisma client.
- The transaction parameter in `db.transaction(async (tx) => ...)` is a Drizzle client inside that callback. A parameter annotated with a Drizzle database or transaction type is not trusted on its own; only values that flow from `drizzle(...)` count (same rule as Prisma's annotated transaction, extended only if tests show it's needed).

## Queries

A **builder** records which table it targets and which operation it is. **The effect happens when the builder is executed:** awaited, returned from an async function that is awaited, `.then`/`.catch`/`.finally`, `.execute()`, or for SQLite `.all()`, `.get()`, `.run()`, `.values()`. It is the same "requires consumption" rule as the Neon HTTP client. A builder that is created but never executed records nothing; if it escapes (stored in an object, passed to an unknown function), report "Drizzle query may run elsewhere".

| Code | Effect |
|---|---|
| `db.select(...).from(t)` (also `selectDistinct`, `selectDistinctOn`) | read `t` |
| `.leftJoin(u, ...)`, `.innerJoin`, `.rightJoin`, `.fullJoin` | read `u` as well |
| `db.insert(t).values(...)` | write `t` (create) |
| `...onConflictDoUpdate(...)` / `.onDuplicateKeyUpdate(...)` | write `t` (upsert) |
| `...onConflictDoNothing()` | write `t` (create), "tries to" wording if the existing evidence types support it |
| `db.update(t).set(...)` | write `t` (update) |
| `db.delete(t)` | write `t` (delete) |
| `.returning()`, `.where()`, `.orderBy()`, `.limit()`, `.offset()`, `.groupBy()`, `.having()`, `.$dynamic()` | no extra effect; a builder value passed into these as a subquery reads its table |
| `db.query.<table>.findMany(opts)` / `findFirst(opts)` | read `<table>`, plus each relation in `opts.with` (nested), resolved through `relations(...)` |
| `db.transaction(async (tx) => ...)` | transaction step (same display as Prisma `$transaction`), body walked with `tx` as a client; `tx.rollback()` is a stop |
| `db.batch([q1, q2, ...])` | each builder in the array is executed |
| `db.$with(...)` / `db.with(...)` CTEs | reads of the tables inside, if resolved; otherwise unknown |
| `db.execute(...)`, `db.run(...)`, `db.all(...)`, `db.get(...)` with `sql` text, `sql\`...\`` used as a value, `.$count`, unresolved table variables, any other client method | **unknown** with a reason ("Pabalu doesn't follow Drizzle raw SQL", "Cannot resolve the Drizzle table", "Unknown Drizzle client method X") |

Helpers imported from `drizzle-orm` that only build expressions (`eq`, `ne`, `and`, `or`, `not`, `gt`, `gte`, `lt`, `lte`, `inArray`, `notInArray`, `isNull`, `isNotNull`, `like`, `ilike`, `between`, `exists`, `asc`, `desc`, `count`, `sum`, `avg`, `min`, `max`, `getTableColumns`) are **data-free**, so they no longer show as unknown packages (ADR-0013 list). `sql` itself is data-free as a value, but executing it through the client is the raw-SQL unknown above.

## Explanations and labels

Use the existing templates: "Reads Booking", "Creates a row in Booking", "Updates Booking", "Deletes from Booking". Query details (where, with, set) are summarised the same way as Prisma's `queryDetail`, where the existing helpers allow it without new template work. The infrastructure view's database box says the dialect seen in `drizzle.config.*` (`postgresql`, `mysql`, `sqlite`, `turso`) when it is a static literal.

## Validation

1. **Unit tests** for detection, schema reading (each dialect, references, foreignKey, relations, possible links, pgSchema, column callbacks, diagnostics) and each query row in the table above, including conditional writes, never-awaited builders, escaping builders, transactions with rollback, batch and raw SQL.
2. **A fixture app** (`test/fixtures/drizzle-workshop/` or an in-memory fixture): Next.js App Router with a Postgres Drizzle schema of about 4 tables, server actions using each query form, plus one deliberately unresolvable call. The answer key (expected reads, writes and unknowns per feature) is written **before** running the reader.
3. **medical-store, on a temp copy** of `D:\webprac\pos-web\medical-store` (Next.js 16, Drizzle on libSQL/SQLite): before and after the change, record per feature the reads, writes and unknowns. Hand-check at least 10 features against the source. Report counts measured, not estimated.
4. **The 7-project regression:** every other recorded project gives identical features before and after.
5. **A blind holdout:** one public GitHub Next.js + Drizzle repo the implementer has not looked at while building, scanned at a pinned commit, scored against a hand-made answer key: exact matches, wrong edges, missing edges flagged as unknown. Zero wrong edges is the bar. Same method as the Supabase public holdout.
6. `npm run check` (typecheck, tests, build) passes, and the browser smoke test shows a Drizzle project's Database view and one feature.

## Left to the implementer

File names inside a new `src/engine/drizzle/` folder, the exact value kinds and their fields, how the schema reader shares code with the Prisma reader, and the wording of new unknown reasons (short, plain, as in existing reasons).
