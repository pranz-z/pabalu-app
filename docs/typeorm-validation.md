# TypeORM reader validation

Measured 2026-12-05 on one Windows 11 machine with Node 26.13.1. Builds are `tsc -p tsconfig.build.json` output of this branch. Scans ran on source snapshots without `node_modules`, `.git`, build output or `.env*` files. No application code was run, and no dependencies of the scanned apps were installed. Counts are measured; nothing here is estimated.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on sanitized copies of the 7 recorded projects, one after another. The comparison is the full-facts SHA-256 against the hash recorded for `main` in [the MongoDB validation](mongodb-validation.md). None of them uses TypeORM.

| Project | Full facts SHA-256 | vs `main` |
|---|---|---|
| resort-booking | `6a39e0820382cb28…` | identical |
| medical-clinic-web | `15d7a3e3eb422edc…` | identical |
| medical-store | `4dda9b30396670b9…` | identical |
| rental-dress | `ac39bdec5e5cfe95…` | identical |
| valley-portfolio | `22504c5396f77e79…` | identical |
| bz-fitness-hub | `1002a22e81a320f6…` | identical |
| lfg-platform | `6bcaecdd7b4c6ffe…` | identical |

## Fixture app

[test/typeorm-fixture.test.ts](../test/typeorm-fixture.test.ts) is a small shop on TypeORM (customers, orders, order items, products; a transaction, a query builder report, cascading deletes). Its answer key was written before the first scan. The first scan found one real gap: eager relations of entities loaded through `relations` were not read. The fix reads the closure over all related models. After it every feature matches. [test/typeorm-app.test.ts](../test/typeorm-app.test.ts) and [test/typeorm-entities.test.ts](../test/typeorm-entities.test.ts) hold the per-method and per-decorator cases.

## Real apps

### Pluies (Next.js, PostgreSQL, TypeORM)

Eight entities, nine relations. 38 features; 4 have edges (12 reads, 4 writes) and 35 carry unknowns (105 in all). The 31 routes that load the data source with `await import("@/src/data-source")` are unknown ("Dynamic import may reach module initialization or exported effects"); that is the engine's existing dynamic-import rule. The three routes in `app/api/admin/registrations` and `app/api/auth/register` import it normally and were compared with the source by hand:

- `GET /api/admin/registrations`: `find` with `relations: ["user", "user.userInfo", "event"]` reads Registration, User, UserInfo and Event. Matches.
- `POST /api/admin/registrations`: `findOne` on User, Event and Registration, a `save`, then a `findOne` with relations. Reads and `Registration.upsert`. Matches.
- `DELETE /api/admin/registrations`: `findOne`, then `remove`. `Registration.delete`. Matches.
- `POST /api/auth/register`: `findOne` on User, `save` of User and UserInfo; `repository.create` is not a write. The User entity has `cascade: true`, so the unknown "A TypeORM relation has cascade set" is correct.

This app showed one false unknown: `if (!AppDataSource.isInitialized)` was reported as "Reference sweep may reach an untracked database client access". The member access is now covered, with a test.

## Blind public holdout

The answer keys were written from the source before the first scan. They are kept with the scan notes, not in the repo.

### linxiaowu66/doumi-nextjs at `24ca0fc4bc88ee21b6fa7667b19002caddf67795` (MySQL, TypeORM)

Eight entities, two declared owner relations. 27 features, 9 of them route handlers. The key listed expected edges for each route (for example `GET /api/tag/list` reads Tag and Article). Result: **0 edges, 26 features with unknowns (503 in all), and no wrong edge.** This is a fail-closed miss, not a pass. The app's `getDataSource()` helper returns `new Promise((resolve, reject) => setTimeout(() => { if (ds.isInitialized) resolve(ds) ... }))`, and Pabalu hands the promise's resolver nothing, so the awaited value is not the data source. Every route that calls the helper becomes unknown. It is listed as a limit. Making the resolver carry the value is future work.

### FrankFang/nextjs-typeorm-3 at `b23cbfbd9502a45e82082c07118e326195d6bcb0` (negative case)

Three entities in `src/entity` and an `ormconfig.json`. No route, page or helper touches the database (they read markdown files). Key: models Comment, Post and User, no edges, no database unknowns. Result: models Comment, Post, User and their relations; 0 features; 0 reads; 0 writes; 0 unknowns. Matches.

## Worker equality

`workers: 1` and `workers: 3` give identical feature output on Pluies, doumi-nextjs and nextjs-typeorm-3.

## Limits

- A data source returned through `new Promise` that resolves it later (the `getDataSource()` helper above) makes every caller unknown.
- Routes that load the data source with `await import(...)` are unknown.
- `entities` given as globs in `ormconfig.json` are not read; entity classes are found from the source.
- Raw `query()`, the `join` option, `createQueryRunner`, `cascade: true` on a save and many-to-many junction writes are unknown or not modelled.
- Sequelize, Knex and Kysely are not read.
