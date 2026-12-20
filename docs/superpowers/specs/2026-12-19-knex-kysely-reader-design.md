# Knex and Kysely reader (roadmap 2.4)

## Goal

Read Next.js apps that talk to their database through the Knex or Kysely query builders: which tables a feature reads and writes, and the tables and relations themselves. Hand-written on ts-morph like the TypeORM reader, no new runtime dependency, and fail closed: anything not understood is an unknown with a place.

## Where it lives

Everything new is in `src/engine/querybuilder/`:

- `modules.ts`: the factories (`knex(...)`, `new Kysely(...)`, `createKysely(...)`) and the data-free names of both packages.
- `schema.ts`: the table catalog, read before the features.
- `client.ts`: the walker's handling of clients, builders, transactions and raw SQL.

Shared files get registration lines only: two stack ids (`knex`, `kysely`), one value kind (`qb`), one context field, the hooks in `invocations.ts` and `walker.ts` next to Drizzle's (Knex builders run when awaited), the sweep origin and data-free rule, and cause codes.

## Schema

One catalog per project, shared by both libraries, in the shape of the SQL migrations reader (`Database` of tables and foreign keys, reusing its types).

1. **Knex migrations and setup code.** Every `<x>.schema.createTable(name, t => ...)`, `createTableIfNotExists`, `alterTable`/`table`, `dropTable(IfExists)` and `renameTable` in the project, in path order and then source order. Calls inside a function named `down` are skipped (that is the undo of a migration). The table callback reads `t.increments/bigIncrements/string/text/integer/.../uuid/json/timestamps/enu/specificType`, the modifiers `primary/unique/notNullable/nullable/defaultTo/unsigned`, `t.foreign(col).references(col).inTable(table).onDelete(rule)`, `t.integer(col).references('table.col')`, `t.primary([...])`, `t.dropColumn`, `t.renameColumn`. A name that isn't a string, or a builder method not in the list, marks the table uncertain and adds a diagnostic; reads of an uncertain table carry an unknown.
2. **Kysely migrations.** `<x>.schema.createTable(name).addColumn(name, type, col => col.primaryKey().notNull().references('t.c').onDelete('cascade'))...`, `addPrimaryKeyConstraint`, `addForeignKeyConstraint(name, cols, table, cols, cb)`, `addUniqueConstraint`, `alterTable(name).addColumn/dropColumn/renameColumn/renameTo`, `dropTable(name)`. Told apart from Knex by shape: Kysely's `createTable` has one argument and a chain.
3. **The Kysely `DB` type.** The type argument of `new Kysely<DB>()`, `createKysely<DB>()` and of `Kysely<DB>` annotations: each property is a table, its type's properties are the columns. It has no foreign keys. A table in both the type and the migrations keeps the migration columns.

Model names are the table names; a name another reader already took is prefixed (`knex.users`), as the SQL reader does.

## Effects

Values: a client (callable for Knex), a builder carrying `{ op, table, reads, problems, ctes }`, a transaction starter (Kysely), a raw fragment, a schema builder, and a *group*: the value handed to a callback (`where(qb => ...)`, `join(..., function () { this.on(...) })`, Kysely's expression builder `eb`). A group accepts any method; a table it names (`from`, `selectFrom`, a builder passed to it) is added to the outer builder's reads.

- **Knex.** `knex(t)`, `knex.from/table/into(t)`, `knex.select(...)`, `trx(t)`. Table strings accept `'users as u'` and `{ u: 'users' }`. `insert` creates, `update/increment/decrement` update, `del/delete/truncate` delete, `upsert` and `onConflict().merge()` upsert, `onConflict().ignore()` is an attempt. Joins and subqueries (`whereIn(col, builder)`, `whereExists`, `union`) read their tables. A builder runs when awaited, returned to an `await`, or `.then`. Knex builders change in place, so a table- or action-changing call whose result is dropped (`q.del()` as a statement) is an unknown. `knex.transaction(async trx => ...)` follows the body with `trx` as a client; `await knex.transaction()` gives one.
- **Kysely.** `selectFrom` reads, `insertInto` creates, `replaceInto` upserts, `updateTable` updates, `deleteFrom` deletes; `onConflict(oc => oc.doNothing())` is an attempt, any other `onConflict`/`onDuplicateKeyUpdate` upserts. Joins, `using`, `from` on an update, and subqueries read. A builder runs on `execute`, `executeTakeFirst`, `executeTakeFirstOrThrow` or `stream`. `$if` and `$call` callbacks are followed. `transaction().execute(fn)` and `connection().execute(fn)` follow `fn` with a client.
- **Deletes** add the `ON DELETE CASCADE` / `SET NULL` writes of the catalog's foreign keys, marked "via cascade", like the SQL reader.
- **CTEs.** `with(name, query)` records the query's tables under the name, and `from(name)` reads them.

Unknowns (each with its code): `knex.raw(...)` and Kysely's `sql` template run as a query; `*Raw` builder methods and raw fragments whose text contains `select`, `from`, `insert`, `update`, `delete` or `join`, or whose text isn't known; a table name that isn't a string or isn't in the catalog; an uncertain table; any method not listed; schema changes and migrations run from a feature; no catalog at all.

Expressions with no table words (`whereRaw('lower(email) = ?', [x])`, ``sql`count(*)` ``) are accepted as expressions: they can't reach another table.

## Tests

- `test/knex-fixture.test.ts`, `test/kysely-fixture.test.ts`: a small app per library with an answer key written before the first scan.
- `test/querybuilder-app.test.ts`: cases found on the validation apps (schema and query).

## Validation

The 7 recorded projects must give full facts identical to `main`. For each library, 1–2 public MIT/Apache Next.js apps plus a blind holdout chosen and frozen before reading its source. Results in `docs/knex-kysely-validation.md`.
