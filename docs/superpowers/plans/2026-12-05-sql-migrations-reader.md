# SQL migrations reader (MySQL, SQLite) implementation plan

**Goal:** read `.sql` migrations into models, and follow raw SQL sent through six clients into read and write edges.
**Spec:** docs/superpowers/specs/2026-12-05-sql-migrations-reader-design.md (approved: hand-written reader, no new dependency; clients mysql2, better-sqlite3, @libsql/client, sqlite3, sqlite, @planetscale/database).
**Executor:** the owner chose low usage: one session, Sonnet 5.5, no subagents; one self-review of the whole branch at the end; test first on every task.

## Global constraints
- Never draw a wrong edge: anything unread is an unknown with a reason and a place.
- Never run SQL or read `.env*`. Results on projects that use none of these clients must not change (7 recorded projects: identical full facts).
- Drizzle owns MySQL/SQLite in a Drizzle project: the reader is off when Drizzle is detected.

## Review Focus
1. `ON DELETE CASCADE`/`SET NULL` children become cascade writes; a trigger on a written table is an unknown.
2. Multi-table UPDATE/DELETE, `WITH`, `CALL`, runtime DDL and a table not in the migrations give unknowns, no edge.
3. `FROM` inside `EXTRACT(... FROM ...)`/`TRIM` is not a table; subqueries and joins are reads.
4. Callback-style clients (`sqlite3`, `mysql2` callbacks) give "doesn't follow callbacks", not edges; unresolved SQL text is an unknown.
5. A prepared statement read or written only where it runs (`run/get/all`), not where `prepare` is called.

## Tasks
1. `src/engine/sqlmigrations/{sql,schema,index}.ts`: tokenizer, statement splitter (triggers/DELIMITER), migration replay to models/relations. Test: `test/sql-schema.test.ts`.
2. `src/engine/sqlmigrations/effects.ts`: `query(sql, site) → QueryEffects`. Test: `test/sql-effects.test.ts`.
3. Wiring: stack ids `mysql`/`sqlite`, infrastructure boxes, engine reads the catalog, `Context.sql`. Test: stack + infrastructure.
4. Walker: `sql` client value, six packages, prepared statements, transactions, callbacks, sweep data-free names. Test: `test/sql-app.test.ts`.
5. Fixture app with an answer key written before the first scan; workers 1 = workers 3.
6. Regression (7 projects), two real apps, blind holdout, `docs/sql-validation.md`, README/SPEC, whole-branch self-review, PR, CI, vault.
