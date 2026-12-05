# SQL migrations reader for MySQL and SQLite: design

Roadmap project 2, item 3. Status: **proposed, not approved.** No code written.

## Intent
Apps that talk to MySQL or SQLite with plain SQL (`mysql2`, `better-sqlite3`, `@libsql/client`) are "unknown" today: Pabalu can't see their tables or what a query touches. The PostgreSQL path already reads numbered migrations with `libpg-query` and follows `pg` `.query()` calls. This adds the same for MySQL and SQLite.

## Goals
- Tables, columns, keys and foreign keys from migration files, shown in the Database view like the PostgreSQL ones.
- Follow raw SQL passed to `mysql2` (`query`, `execute`), `better-sqlite3` (`prepare(...).all/get/run`, `exec`) and `@libsql/client` (`execute`, `batch`): `select`/`insert`/`update`/`delete` on literal table names become read/write edges. `ON DELETE CASCADE` adds a write on the child table, as the PostgreSQL reader does.
- Everything Pabalu cannot read becomes an unknown with a reason and a place. Never a guessed edge.

## Non-goals
- Prisma/Drizzle/Knex/TypeORM on MySQL or SQLite (Drizzle is already read; Knex and the others are roadmap item 4; Prisma fixtures are item 5).
- Stored procedures, triggers' bodies, views' bodies, `WITH` statements, `ATTACH`, `PRAGMA` effects, dynamic SQL: each is an unknown.
- Running SQL or connecting to a database. Text only.

## Approaches
1. **Hand-written reader, no new dependency (recommended).** A tokenizer plus a reader for the subset that matters: `CREATE TABLE` (columns, primary/unique/foreign keys, `AUTO_INCREMENT`/`AUTOINCREMENT`), `ALTER TABLE` add/drop/rename column and add/drop foreign key, `DROP TABLE`, `RENAME TABLE`, `CREATE INDEX`, and `SELECT`/`INSERT`/`UPDATE`/`DELETE`/`REPLACE` table names. Anything outside the subset is an unknown. Small, auditable, fails closed. Cost: I own the grammar, so exotic SQL is an unknown rather than parsed.
2. **A parser package (`node-sql-parser`).** Parses both dialects to an AST. Cost: a new dependency of several MB with its own supply-chain risk, AST quirks per dialect, and bundle size in the desktop app. Needs your approval.
3. **Both dialects through the PostgreSQL parser.** Rejected: MySQL and SQLite syntax (backticks, `AUTOINCREMENT`, `REPLACE INTO`, `INSERT OR REPLACE`) fails to parse.

## Design (approach 1)
- New folder `src/engine/sqlmigrations/`: `tokens.ts`, `statements.ts` (the subset), `replay.ts` (apply migrations in file order to a table map), `effects.ts` (`query(sql, site): QueryEffects`, the same shape `postgresCall` already consumes), `index.ts` (catalog with the `Catalog` interface from `supabase/catalog.ts`).
- Migration files: `migrations/*.sql`, `db/migrations/*.sql`, `db/*.sql`, `sql/*.sql` and a single `schema.sql`, in numeric or name order. The dialect comes from the client package found in the project (`mysql2` or `@planetscale/database` → MySQL; `better-sqlite3`, `sqlite3`, `sqlite`, `@libsql/client` → SQLite). A project with both uses each file's neighbours' client; if unclear, the file is reported, not guessed.
- Walker: new client value kinds for the three packages, mapped onto the existing deferred-query path. Callback-style APIs and dynamic SQL text give "Pabalu doesn't follow ..." / "couldn't resolve the SQL text".
- Stack: `mysql` and `sqlite` ids in stack detection and the infrastructure view ("MySQL", "SQLite" boxes), never when Drizzle or Prisma already names the dialect.
- Sweep: the three packages' data-free names (connection setup, `close`, `escape`) leave the unknown-package list inside an app that uses the reader, as the MongoDB reader did.

## Validation (same flow as the earlier readers)
1. Unit tests per statement form and per client call.
2. A fixture app with an answer key written before the first scan; `workers: 1` equals `workers: 3`.
3. Two public Next.js repos (one MySQL, one SQLite), pinned, hand-checked, counts measured.
4. A blind public holdout, key written before the scan. Bar: zero wrong edges.
5. The 7 recorded projects: full facts identical to `main`.
6. PR, CI on Ubuntu and Windows, vault updated.

## Questions for the owner
1. Approach 1 (no new dependency) or approach 2 (`node-sql-parser`)?
2. Clients in this PR: `mysql2`, `better-sqlite3`, `@libsql/client` (recommended). Add `sqlite3`/`sqlite` and `@planetscale/database` now, or later by demand?
