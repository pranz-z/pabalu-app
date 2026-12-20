# Knex and Kysely reader validation

Measured 2026-12-20 on one Windows 11 machine. Builds are `tsc -p tsconfig.build.json` output of this branch (rebased on `main` at `31316f0`, after the Sequelize reader) and of `main` at `31316f0`. Scans ran on source snapshots without `node_modules`, `.git`, build output or `.env*` files. No application code was run, and no dependencies of the scanned apps were installed. Counts are measured; nothing here is estimated.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on sanitized copies of the 7 recorded projects, `main` and this branch on the same copies. None of them uses Knex or Kysely.

| Project | Full facts SHA-256 | vs `main` |
|---|---|---|
| resort-booking | `2f9f6886ae7e6e5a…` | identical |
| medical-clinic-web | `afd3a5bf559a3b12…` | identical |
| medical-store | `1a8c7d7a9a6e0994…` | identical |
| rental-dress | `299b915c047783ec…` | identical |
| valley-portfolio | `0d3da0ce31210d5a…` | identical |
| bz-fitness-hub | `6eb8c8fc3e6d8d29…` | identical |
| lfg-platform | `c53320682ae0f89a…` | identical |

## Fixture apps

Each answer key was written before the first scan.

- [test/knex-fixture.test.ts](../test/knex-fixture.test.ts): a blog (authors, posts, comments, tags) with JavaScript and TypeScript Knex migrations. Joins, inserts, `first`, a delete that cascades, `increment`, a transaction with `onConflict().ignore()`, a `whereIn` subquery, `whereRaw`, a CTE with a count, `knex.raw` (unknown) and `truncate`.
- [test/kysely-fixture.test.ts](../test/kysely-fixture.test.ts): projects, users, tasks and an audit log, with a `DB` type and Kysely migrations using `references` and `addForeignKeyConstraint`. `innerJoin`, `insertInto … returningAll`, `$if` with an `eb.exists` subquery, a cascading `deleteFrom`, `updateTable`, a CTE, `transaction().execute`, `onConflict` with `doNothing` and `doUpdateSet`, `select(({ fn }) => …)` and a `sql` template run with `execute` (unknown).
- [test/querybuilder-app.test.ts](../test/querybuilder-app.test.ts): cases found on the real apps below.

## Real apps

Edges were compared with the source by hand. "Unknowns" is the total over all features.

| App (pin) | Library | `main` | This branch |
|---|---|---|---|
| martin2844/knext `d1c58a0` | Knex | 0 models, 0 features with edges, 5 unknowns, "Unsupported ORM used through knex" | 1 model, 3 of 3 features with edges, 2 unknowns |
| helium/network-explorer `656ca54` | Knex | 0 models, 0 of 14 features with edges, 65 unknowns | 1 model, 2 features with edges, 64 unknowns |
| rafaelalmeidatk/nextjs-forum `78fa2fa` | Kysely | 0 models, 0 of 9 features with edges, 130 unknowns | 5 models, 8 of 9 features with edges (36 reads), 55 unknowns |
| patatan168/next-hakoniwa `ddc3197` | Kysely | 0 models, 0 of 79 features with edges, 995 unknowns | 6 models, 12 features with edges, 706 unknowns, 6 schema diagnostics |

- **knext.** Key: table `users` (6 columns); the NextAuth route and the page write `users` (update, upsert). Matches exactly: 0 wrong, 0 missing. The 2 unknowns left are the existing server-component rule.
- **network-explorer.** Key: model `supply_limit_records` (its renames followed); the stats page reads it and creates a record; `GET` supply route reads it. Matches: 0 wrong, 0 missing. Versus `main`, the Knex "unsupported" diagnostic and 2 `sweep.package:knex` unknowns are gone; one `sweep.reference` unknown is new at `supplyLimit.ts:43`, an `addRecord` method on the same instance that no feature calls. That is fail-closed noise, not a wrong edge.
- **nextjs-forum.** A pnpm monorepo. Pabalu does not follow workspace packages, so it was scanned as a flattened copy (`apps/web` as the root, `packages/db` beside it, the `@nextjs-forum/db` path mapped). The schema has no foreign keys. Every table each of the 8 features reads was checked against the queries in the source: 0 wrong, 0 missing. The unknowns left are callbacks `main` also flags, `import pg from 'pg'` (`sweep.package:pg`) and a markdown helper that is handed a client (`call.passed-client`); they are correct flags.
- **next-hakoniwa.** Most tables are created at run time from loops, and the generated `DB` type is not in the repository. Pabalu reads 6 tables and reports the rest: 5 "Pabalu can't read this schema change" diagnostics where tables are built dynamically, and "Pabalu can't read all of this Kysely DB type" on the `DB` type, whose `island` table is marked uncertain. 5 features were checked by hand (missile stats, plan stats, the development settings `PUT`, the island `PATCH`, and the delete routes whose deletes are in `turnProgress.ts`); their edges match the source. The other 7 features with edges were not compared one by one. Queries on tables outside the schema (`user`, `auth`, `access_token` and others) are flagged per call, and the 24 `sql` template runs are flagged as raw. The 160 `sql.no-migrations` unknowns from the app's raw MySQL and SQLite drivers are the same on `main`.

Fixes made from these apps, each with a test: a column builder passed by name to `addColumn`, callbacks inside `select([...])` arrays, Kysely's `sql` re-exported through the app's own module, `getExecutor()`, and a `DB` type with an index signature (now uncertain instead of silently partial).

## Blind public holdouts

The answer keys were written from the source before the first scan, and are kept with the scan notes, not in the repo.

### haseebJaved21/Knext-next-js-boilerplate at `55da671b109973a8ecb0bebed2bbcf91e38e3130` (Knex)

A Nest.js server (`server/`) and a Next.js client (`client/`). Key: tables `users`, `roles` and `users_roles`, with `users_roles` → `users` and → `roles` (`ON DELETE CASCADE`); no feature reaches Knex, because Nest is not an entry type and the client pages use GraphQL through Apollo.

**First run: 0 of 3 tables, silent.** `server/package.json` lists `pg` and the wrapper `@nestjsplus/knex` but not `knex`, so the Knex reader never turned on. The only diagnostic was the existing "Unsupported framework used through @nestjs/core". The client correctly had no edges.

**Re-check after a fix (not blind).** A file under a `migrations` folder that exports `up` and calls `.schema.createTable('name', function (t) …)` (or `alterTable`/`table`) now turns the Knex reader on. Knex's `default` alias of `defaultTo` is read too. On `server/`: `users` (7 columns), `roles` (3) and `users_roles` (3) with both relations, matching the key. One extra table, `test`, comes from `test/testDBConn.js`, a script that really calls `createTable('test', …)`; its broken callback is flagged with 3 "Pabalu can't read this schema change" diagnostics. 0 features, 0 unknowns, as the key expects.

### stephancill/open-browser-wallet at `b05a3cf66d4eb1b26d75951d6a8fb122896ae7f2` (Kysely)

Key: tables `users` (7 columns) and `user_session` (3) with `user_session.user_id` → `users.id` (`ON DELETE CASCADE`). `POST /api/login` reads `users`; `POST /api/sign-up` reads and writes `users`. Lucia's session calls (`createSession`, `validateSession`) go through its own pg adapter, so they must be flagged in the login, sign-up and `GET /api/user` routes. The logout, challenge (Redis) and bundler (proxy) routes have no data.

**First run: 3 of 3 expected edges exact, 0 missing; Lucia flagged in all 3 routes (`call.passed-client`).** 1 wrong item: an extra model `userSession`. The app uses Kysely's `CamelCasePlugin`, so its `DB` type names `user_session` in camelCase, and Pabalu read it as a second table.

**Re-check after a fix (not blind).** With `CamelCasePlugin` in the project, `DB` type names and the table names in queries are turned into snake_case. The extra model is gone; everything else is unchanged.

## Limits

- A Knex or Kysely client used only from Nest.js, Express or other servers that aren't entry types gives tables but no features.
- Workspace packages in a monorepo are not followed; the forum was scanned flattened.
- Tables created at run time (loops, names built from variables) are not read; each such call is a diagnostic, and queries on those tables are unknown.
- A Kysely `DB` type that isn't in the repository (generated by `kysely-codegen` at build time) gives no tables unless migrations name them.
- `knex.raw`, `whereRaw` and other raw fragments, and Kysely's `sql` template, are unknowns. Table names inside raw fragments are guessed only to add reads, never writes.
- A Knex query changed in place after it was built (`query.where(...)` as a statement) is unknown.
- A method on a shared client that no feature calls can still leave a reference unknown (network-explorer).
- The `CamelCasePlugin` mapping assumes the plugin applies to every Kysely instance in the project.
- The migration check that turns Knex on without the package looks only at files in a `migrations` folder.
