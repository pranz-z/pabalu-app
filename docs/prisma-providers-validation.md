# Prisma on MySQL, SQLite and SQL Server

Measured 2026-12-19 on one Windows 11 machine with Node 26.13.1. `main` is a build of `cfa2a27`; `branch` is this branch. Builds are `tsc -p tsconfig.build.json` output. No application code was run, and no dependencies of the scanned apps were installed. Counts are measured; nothing here is estimated.

Until now, Prisma was validated mainly on PostgreSQL. The Prisma reader reads `schema.prisma` and the client calls, not the database, so the provider should not matter. These fixtures check that.

## Fixture apps

[test/prisma-provider-fixtures.ts](../test/prisma-provider-fixtures.ts) holds three small Next.js App Router apps, one per `datasource provider`. [test/prisma-providers.test.ts](../test/prisma-providers.test.ts) holds their answer keys, written by hand from the source before the first scan, and the test that compares a scan with them.

| Provider | App | Schema features that could trip the reader |
|---|---|---|
| `mysql` | bookshop, 8 models, 2 enums | `@db.VarChar(255)`, `@db.Text`, `@db.MediumText`, `@db.Char`, `@db.Decimal(10, 2)`, `@db.UnsignedSmallInt`, `@db.Timestamp(6)`; `@@index([title(length: 50)])`; `@@fulltext`; `@@map` and `@map`; composite `@@id` (×2); `@@unique(..., map:)`; implicit many-to-many (Book/Author); explicit many-to-many (BookGenre); self-relation (Genre tree, `SetNull`); `Cascade` and `Restrict` |
| `sqlite` | task tracker, 6 models | no enums (role and status are strings); no native types; `cuid()` and `autoincrement()` ids; composite `@@id`; named compound unique used in a `where`; two relations to User; self-relation (subtasks, `Cascade`); implicit many-to-many (Task/Label); `///` doc comment |
| `sqlserver` | CRM, 5 models | `multiSchema` with `@@schema("hr")` and `@@schema("sales")`; `@db.UniqueIdentifier`, `@db.NVarChar(Max)`, `@db.Money`, `@db.Bit`, `@db.DateTime2`; `uuid()` and `cuid()` ids; a string primary key; self-relation with `NoAction` (SQL Server requires it); named compound unique; implicit many-to-many (Contact/Deal); no enums |

Every app has a server page with nested `include`, a `create` with a nested write, an `upsert`, a `$transaction` (array or callback), a delete of a model with dependants, and one `$queryRaw`.

Each key lists, per app: the models and their `@@map` names, key fields, `@map` columns and declared relations; and per feature: the models read, the writes (including what the database deletes or clears through `onDelete`) and the unknowns Pabalu must report. A nested write and raw SQL must be unknowns, not edges.

## Results

A feature is **exact** when its reads and writes equal the key and its unknowns are the ones the key lists. **Wrong** counts edges Pabalu showed that the key doesn't have. **Missing** counts edges in the key that Pabalu didn't show and didn't cover with an unknown.

| Provider | Models, keys, `@map`s | Relations exact / key | Features exact / total | Wrong edges | Missing edges | Diagnostics |
|---|---|---|---|---:|---:|---|
| `mysql`, `main` | all exact | 8 / 9 | 7 / 8 | 0 | 1 | none |
| `mysql`, branch | all exact | 9 / 9 | 8 / 8 | 0 | 0 | none |
| `sqlite`, `main` | all exact | 7 / 8 | 5 / 7 | 0 | 4 | none |
| `sqlite`, branch | all exact | 8 / 8 | 7 / 7 | 0 | 0 | none |
| `sqlserver`, `main` | all exact | 5 / 6 | 5 / 6 | 0 | 2 | none |
| `sqlserver`, branch | all exact | 6 / 6 | 6 / 6 | 0 | 0 | none |

Nothing failed because of the provider. Every schema parsed without a diagnostic, including `@db.NVarChar(Max)`, the MySQL prefix index, `@@fulltext` and `@@schema`. Enums were not read as models. Reads through `include` and `select`, `upsert`, both kinds of `$transaction`, the nested-write unknown and the `$queryRaw` unknown were right on every provider the first time.

The scan found two gaps, both in the provider-independent part of the reader, so they hold on PostgreSQL too:

- **Implicit many-to-many relations were not declared.** A list field on both sides and no `fields:` on either (Prisma's hidden `_AToB` join table) gave no relation, so the two tables were not linked on the database diagram. One relation is now declared, from model A in Prisma's naming: the model whose name sorts first, or for a self-relation the field whose name sorts first. A list field with no list field on the other side is left alone.
- **Prisma deletes did not follow `onDelete`.** The SQL, Supabase and TypeORM readers add the rows the database deletes after a delete, but the Prisma reader did not. `delete` and `deleteMany` now add `Model.delete` (via cascade) for each `Cascade` relation, following on through the deleted models, and `Model.update` (via cascade) for `SetNull` and `SetDefault`. Like the other readers' cascades, these are always "may". The default follows Prisma: `SetNull` for an optional relation, `Restrict` for a required one. `Restrict` and `NoAction` add nothing.

One mistake was in a first draft of a key, not in Pabalu: it listed three nested-write unknowns for one `create`. Pabalu keeps one unknown per call (the first reason), so the key now lists one. The `main` row above uses the corrected key.

A field typed with an enum the schema never declares (as when an enum is copied into a SQLite schema without the `enum` block) stays a plain field with that type name. It gives no diagnostic and no relation. Prisma itself rejects such a schema; Pabalu reads the code, not whether it is valid.

`workers: 1` and `workers: 3` give identical features on all three apps.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on sanitized copies (no `node_modules`, `.git`, `.next`, `dist`, `build`, `.vercel`, `.env*`) of the 7 recorded projects, `main` then branch, one after another.

| Project | Full facts SHA-256 | vs `main` |
|---|---|---|
| resort-booking | `2f9f6886ae7e6e5a…` | identical |
| medical-clinic-web | `afd3a5bf559a3b12…` | identical |
| medical-store | `1a8c7d7a9a6e0994…` | identical |
| rental-dress | `299b915c047783ec…` | identical |
| valley-portfolio | `0d3da0ce31210d5a…` | identical |
| bz-fitness-hub | `6eb8c8fc3e6d8d29…` | identical |
| lfg-platform | `c53320682ae0f89a…` | identical |

Two of them use Prisma: rental-dress (PostgreSQL) and bz-fitness-hub (SQLite). Neither has an implicit many-to-many, and neither deletes a model that other models point at in a feature (rental-dress's only one is `notificationTemplate.deleteMany`, which nothing references; its `prisma/seed.ts` deletes more, but a seed script is not an entry point), so identical facts are what the change should give there. The hashes differ from those in older validation notes because `main` has changed since.

## Limits

- Cascades are followed for `delete` and `deleteMany` only. `onUpdate` actions and the rows an `upsert` or `update` of a key would change are not followed.
- The rows Prisma deletes from an implicit many-to-many join table are not shown: the join table is not a model.
- `relationMode = "prisma"` is read like foreign keys. Prisma emulates the same referential actions in that mode, so the result is the same.
- `@@schema` names are not part of a model's name. Prisma requires model names to be unique across schemas, so this loses nothing in a valid schema.
- No public MySQL, SQLite or SQL Server Prisma app was scanned for this note; the fixtures and bz-fitness-hub (SQLite) are the evidence.
