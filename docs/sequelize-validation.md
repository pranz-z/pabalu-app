# Sequelize reader validation

Measured 2026-12-19 on one Windows 11 machine with Node 26.13.1. `main` is a build of `cfa2a27`. `branch` is this branch at `fc2ea9e`. Builds are `tsc -p tsconfig.build.json` output. Scans ran on source snapshots without `node_modules`, `.git`, build output, `public` or `.env*` files. No application code was run, and no dependencies of the scanned apps were installed.

Exact means the feature's set of read models and its set of write model/operation pairs equal the hand-made answer. Wrong means an edge the app does not have. Missing means an edge the app has that the scan does not show. Flagged means an unknown names the place of the miss (the call, or the line that leads to it).

## Fixture (first scan)

`test/sequelize-fixture.test.ts` is a small library app. It has an `Author` class with `init`, a `Book` `define` with a `tableName`, a `Member` class with `underscored`, a `Loan` with `freezeTableName`, and `Tag` with a `BookTag` through model. Associations live in `models/index.ts`. It also has routes and server actions. The answer key was committed (`c2b9f97`) before any reader code.

The first green run of the reader against the key showed two faults. Both were fixed before the reader commit:

- `include: [Author]` with a class model resolved to nothing, so the joined read was missing (flagged as an unknown). Fixed: includes accept class values.
- `Response.json(await Author.findAll())` added a false "Reference sweep may reach..." unknown. Fixed: Sequelize calls count as consumed query calls for the sweep.

The fixture now matches the key with no unknowns on any feature. It contains one deliberate raw `sequelize.query()` call, and that call shows as an unknown.

## Public apps

Both apps and the holdout were shallow-cloned at a fixed commit. Each answer was made by reading the routes, server actions and the helpers they call.

### MatthieuGriffon/shop-together @ `2c67959` (MIT)

Stack detected: Next.js, pg, Sequelize. The scan read 9 models (tables from the default plural rule, for example `Category` → `Categories`) and 9 relations (all `belongsTo`/`hasMany` with literal `foreignKey`). It found 20 features.

| Result | Count |
|---|---:|
| Exact features | 18 |
| Wrong edges | 0 |
| Missing features | 2, both flagged |

The two misses are the NextAuth `GET` and `POST` handlers. Their callbacks read and create `User` inside `next-auth`. Each handler has a `call.unresolved` unknown at its export (`route.ts:5`, `:6`).

The first scan had 51 unknowns. Fixes made after this scan:

- `dialectModule: pg` in `new Sequelize` options was taken as direct `pg` use, which gave 17 "Uses pg" unknowns. The driver handed to Sequelize is now covered.
- `static associate()` calls gave 4 sweep references. Association, `init` and `removeAttribute` calls on a model are now setup, not data access.

After those fixes the app has 30 unknowns:

- 4 are `sequelize.hooks` on writes to `User`, which has a `beforeUpdate` hook.
- The rest are NextAuth `authOptions` sweep references and callbacks, and the `validator` package.

### SQ2CPA/aprs-tnc-web @ `8003f77` (MIT)

The scan read 6 models and 1 relation (`Packet` → `Station` on `callsign`). It found 24 features.

| Result | Count |
|---|---:|
| Exact features | 23 |
| Wrong edges | 0 |
| Missing edges | 1, flagged |

The miss is the settings `POST`. `Setting.upsert` runs inside a `.map` over `Object.entries(...)`. It is flagged by a `sweep.reference` unknown at `app/api/settings/route.ts:54` and by `sweep.callback` unknowns at lines 51 and 64.

The app has 13 unknowns:

- 5 are `sequelize.sync`, which is correct, since sync changes the schema.
- 1 is `call.unresolved` at `app/api/dx/route.ts:94`, an engine-wide limit and not specific to Sequelize.
- 1 is a `value.hidden`.
- The rest are `sweep.callback` on collection callbacks.

## Blind holdout

Holdout: sumedha-softech/food-delivery-nextjs @ `b05f045` (MIT). It was chosen and frozen from GitHub metadata only (license, App Router file count, file tree), before any source was read. The answer key (models, tables, fields, relations, and per-feature reads and writes) was written before the first scan.

| | First blind scan | After fixes |
|---|---|---|
| Models (table and field count) | 4/4 exact | 4/4 exact |
| Relations | 0/1: `Recipe` → `Restaurant` missing, **not flagged** | 1/1 |
| Features (23) | 23/23 exact, 0 wrong, 0 missing | 23/23 exact, 0 wrong, 0 missing |
| Unknowns | 32 | 10 |

The first scan's faults:

- **Silent relation miss.** The associations sit in `models/index.js`, which only imports the models and never mentions `sequelize`. The association scan skipped such files. Every file whose text calls an association method is now scanned. Regression test: `test/sequelize-models.test.ts`, "holdout regressions".
- **False unknown on 22 features.** `dialectModule: require('mysql2')` gave a false `call.unresolved` unknown on 22 features. A `require` of the driver inside the Sequelize options is now covered. Same regression test.

The 10 unknowns after the fixes are all real:

- 8 are `sequelize.raw-sql` (`sequelize.query` calls in the meal, restaurant and search routes).
- 1 is the `stripe` package.
- 1 is an unresolved server component.

The second column is a regression measurement on the same commit and key. It is not a second blind result.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on the sanitized copies of the 7 recorded projects. "Full facts SHA-256" hashes `JSON.stringify(facts)` for the whole `ProjectFacts`. None of these projects uses Sequelize.

| Project | main s | branch s | Features | Reads | Writes | Unknowns | Full facts SHA-256 (main = branch) |
|---|---:|---:|---:|---:|---:|---:|---|
| resort-booking | 42.2 | 42.9 | 66 | 0 | 0 | 11230 | identical `2f9f6886ae7e6e5a…` |
| medical-clinic-web | 20.2 | 20.1 | 38 | 0 | 0 | 2266 | identical `afd3a5bf559a3b12…` |
| medical-store | 18.5 | 25.8 | 102 | 34 | 22 | 1720 | identical `1a8c7d7a9a6e0994…` |
| rental-dress | 15.9 | 16.0 | 101 | 303 | 220 | 591 | identical `299b915c047783ec…` |
| valley-portfolio | 8.6 | 8.6 | 22 | 24 | 11 | 114 | identical `0d3da0ce31210d5a…` |
| bz-fitness-hub | 3.7 | 3.6 | 41 | 136 | 49 | 27 | identical `6eb8c8fc3e6d8d29…` |
| lfg-platform | 2.8 | 2.8 | 26 | 24 | 19 | 8 | identical `c53320682ae0f89a…` |

All seven full facts hashes (and feature hashes) are identical. The main runs and the branch runs took turns, one after the other. The single slower medical-store branch run (25.8 s) was not repeated, so it is not a measured slowdown. Its facts are identical.

## Worker equality

The three Sequelize apps were scanned by the branch build with 1 and with 3 workers. The compared output is the full listing used for the answers above: models, tables, field counts, relations, and each feature's reads, writes and unknowns with their place. It is byte-identical for each app.

| App | 1 worker | 3 workers |
|---|---|---|
| shop-together | `217cdf1188350fd3…` (20 features, 30 unknowns) | identical |
| aprs-tnc-web | `4d231759a2b8551e…` (24 features, 13 unknowns) | identical |
| food-delivery-nextjs | `192343b3a433ed4c…` (23 features, 10 unknowns) | identical |

## Table names

Sequelize computes default table names with the `inflection` package. Pabalu does not ship it, so it applies this subset, and only when the subset is sure:

- `tableName` in the model options wins, if it is a string literal. A non-literal gives no table and a diagnostic.
- `freezeTableName: true` (on the model, or in `define` of the `new Sequelize` options) gives the model name.
- Otherwise the model name is pluralised, keeping its case:
  - consonant + `y` → `ies`;
  - `ss`, `x`, `ch`, `sh` → `+es`;
  - otherwise `+s`.
- Names that `inflection` treats specially give no table and a diagnostic, never a guess:
  - endings such as `s`, `z`, `o`, `f`, `fe`, `man`, `person`, `child`, `ix`, `ex`, `um`, `ouse`, `ta`, `ia`, `i`;
  - uncountable words such as `news`, `sheep`, `species`;
  - irregular words.
- `underscored: true` underscores the plural, like `inflection.underscore`. When two capitals meet, it gives no table and a diagnostic.
- If the global `define` options cannot be read, or a model sets an options `name`, there is no default table name.

## Limits

- Models reached through `globalThis` caches or dynamic `import()` are not resolved. Calls on them are unknowns.
- Collection callbacks (`.map`, `.forEach`) that the walk does follow are still reported as `sweep.callback`. This is engine-wide; the Prisma reader does the same.
- Iterating `x?.items ?? []` gives an unknown. This is engine-wide.
- Writes to a model with hooks always carry a `sequelize.hooks` unknown. This is correct but noisy.
- Implicit `id`, `createdAt`, `updatedAt` and association foreign key attributes are not listed as fields unless declared.
- Only `onDelete: 'CASCADE'` is followed as a cascade. `SET NULL` defaults are not modelled.
- Scopes other than a default scope with `include`, nested creates with `include`, and `belongsToMany` through a table that has no model are unknowns.
- The README sentence "Sequelize, Knex and Kysely are not read yet" is left as it is in this branch. A parallel branch edits the same line.
