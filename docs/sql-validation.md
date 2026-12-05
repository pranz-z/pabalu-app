# MySQL and SQLite reader validation

Measured 2026-12-05 on one Windows 11 machine with Node 26.13.1. Builds are `tsc -p tsconfig.build.json` output of this branch. Scans ran on source snapshots without `node_modules`, `.git`, build output or `.env*` files. No application code was run, and no dependencies of the scanned apps were installed. Counts are measured; nothing here is estimated.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on sanitized copies of the 7 recorded projects, one after another. The comparison is the full-facts SHA-256 (`JSON.stringify` of the whole `ProjectFacts`) against the hash recorded for `main` in [the MongoDB validation](mongodb-validation.md). None of these projects uses MySQL or SQLite through raw SQL; two depend on `@libsql/client` through Drizzle.

| Project | Features | Reads | Writes | Unknowns | Full facts SHA-256 | vs `main` |
|---|---:|---:|---:|---:|---|---|
| resort-booking | 66 | 0 | 0 | 11230 | `6a39e0820382cb28…` | identical |
| medical-clinic-web | 38 | 0 | 0 | 2266 | `15d7a3e3eb422edc…` | identical |
| medical-store | 102 | 34 | 22 | 1720 | `4dda9b30396670b9…` | identical |
| rental-dress | 101 | 303 | 220 | 591 | `ac39bdec5e5cfe95…` | identical |
| valley-portfolio | 22 | 24 | 11 | 114 | `22504c5396f77e79…` | identical |
| bz-fitness-hub | 41 | 136 | 49 | 27 | `1002a22e81a320f6…` | identical |
| lfg-platform | 26 | 24 | 19 | 8 | `6bcaecdd7b4c6ffe…` | identical |

This check caught a real regression on the way. The first branch build changed medical-store (Drizzle on `@libsql/client`) from 1720 to 2454 unknowns, because the new SQL client factories counted as a database capability in a project that doesn't use the reader. The predicate was removed, the project went back to its recorded hash, and the final row above is from the fixed build. A first draft that loaded every `schema.sql` also moved a Python project's `schema.sql` out of the unparsed-files list; SQL files are now loaded only when a `package.json` names one of the six clients, and stay unparsed otherwise.

## Fixture app

[test/sql-fixture.test.ts](../test/sql-fixture.test.ts) is a small MySQL shop (five tables, two cascades, a trigger). Its answer key was written before the first scan. The first scan found two things in the key and the code: `beginTransaction` was missing from the list of harmless connection methods (fixed), and an upsert into a table with a trigger carries the trigger unknown as well as the update (the key was wrong). After those, every feature matches. [test/sql-app.test.ts](../test/sql-app.test.ts) holds the per-client cases for all six packages.

## Real apps

Pinned source tarballs. For every feature, the edges were compared with the SQL in the source.

### shahmeer-codes/book-store-website-nextjs at `027ab244618f8422db22ba6a43b2ec242d57b9b9` (MySQL, `mysql2/promise`)

Six tables from `src/lib/schema.sql`, seven foreign keys. All 45 features come from route handlers that call one `query(sql, params)` helper around a pool. 34 features have edges (63 reads, 48 writes). The other 11: 7 build SQL text at run time (`GET /api/books`, `GET /api/stores`, `GET /api/admin/books`, `GET /api/admin/stores`, `GET /api/admin/users`, `PATCH /api/auth/me`, `PATCH /api/admin/users/[id]`) and say "Pabalu couldn't resolve the SQL text"; the upload route uses Cloudinary and the layout may reach more database effects; two routes make no database call. Every route's `SELECT`/`INSERT`/`UPDATE`/`DELETE` tables were listed from the source and compared with the edges; no edge was wrong. The deletes (`DELETE /api/admin/users`, `/api/admin/stores`, `/api/books/[id]`, and the store routes) show the `ON DELETE CASCADE` writes on the child tables, which match the foreign keys in `schema.sql`.

This app was found only because the schema file is `src/lib/schema.sql`: the first version of the reader looked in a fixed list of folders and reported "No SQL migrations were found" for every feature. The file-name rule for `schema.sql`, `init.sql`, `database.sql`, `db.sql` and `tables.sql` came from this check.

### KerroKapple/AIKit at `3d9c0aa5f8bbb8d94f1a193b93798dab86141359` (SQLite, `better-sqlite3`)

One table (`tasks`) from `src/lib/db/schema.sql`. Five features, four with edges (2 reads, 10 writes). The edges match the prepared statements in `src/lib/db/tasks.ts` (insert, three updates, selects, a delete). Four of the five features also report "Pabalu couldn't resolve the SQL text": `client.ts` runs `db.exec(schema)` with text read from the schema file at run time, so every feature that opens the database carries that unknown. This is honest but noisy, and is a limit (below).

## Blind public holdout

Chosen after the reader was working, and not used to tune it.

### k-mitali/To_Do_website at `a8bc9220c1dffc06b42bcedabab52f550e553b43` (MySQL, `mysql2/promise`)

The key was written before the first scan, from the source: login reads `users`; logout touches nothing; `me` reads `users`; register creates `users`; `GET /api/tasks` reads `tasks`; `POST /api/tasks` creates `tasks` and reads it back; `PUT /api/tasks/[id]` updates and reads `tasks`; `DELETE` deletes `tasks`; two models, one relation, no unknowns. The scan matched the key exactly: 8 features, 7 with edges (5 reads, 4 writes), 0 unknowns, 0 wrong and 0 missed. The schema begins with `CREATE DATABASE` and `USE`, which the reader skips.

### Edga380/shopping-website at `3eb61a744b74044276293bee745301532e06d65e` (SQLite, `better-sqlite3`)

Fifteen tables, 63 features, 120 reads and 44 writes. No complete key was written before the scan, so this one is a hand check, not a blind one: six models were read line by line (`deleteNewsLetter`, `addSize`, `deleteSize`, `deleteCategory`, `loginUser`, `deleteProduct`) and their edges, including the cascades through `ProductVariation` and `ProductCategorySize`, match the SQL and the foreign keys. Every feature also carries the "couldn't resolve the SQL text" unknown from the same `database.exec(schema)` pattern as AIKit. The other 57 features' edges were not compared one by one.

### Not used

`krishnavarshney/NextJs-Auth-Mysql-CRUD` lists `mysql2` but its code requires the classic `mysql` package in a Pages Router app, so nothing is followed. It was dropped and replaced, not counted.

## Speed and workers

Scans of the four real apps took 0.8 s (To_Do_website), 1.4 s (AIKit), 2.0 s (book store). For all four, `workers: 1` and `workers: 3` give the same full-facts hash.

## Limits found

- Schema text read from a file at run time (`db.exec(fs.readFileSync(...))`) is an unknown on every feature that opens the database, and the schema isn't read from the code path. A project-level note would be quieter. Not built.
- `UPDATE users SET ${fields}` with the table fixed and the column list built at run time is an unknown, not a write on `users`.
- The classic `mysql` package, `serverless-mysql` and `.sql` files in other folder names (for example `bd/`) are not read.
- Dynamic table names, `WITH`, triggers' bodies, stored procedures and `ATTACH` are unknowns.
