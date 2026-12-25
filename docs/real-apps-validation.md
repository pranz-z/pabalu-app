# Real apps: Fastify, Koa and tRPC

Checked 2026-12-22. The Fastify, Koa and tRPC readers had only been run on fixtures. These are the first real apps they were run on. Each was cloned at one commit and scanned; nothing in them was installed or run.

| App | Commit | What it uses |
|---|---|---|
| [fastify/demo](https://github.com/fastify/demo) | `d4ee38f` | Fastify, `@fastify/autoload`, Knex |
| [lukevella/rallly](https://github.com/lukevella/rallly) (`apps/web`) | `01b76b5` | tRPC, Prisma, a monorepo |
| [outline/outline](https://github.com/outline/outline) | `6172afe` | Koa, `koa-mount`, `sequelize-typescript` |

## Routes

Compared with the route calls in the source, read by hand for the first two and counted with grep for Outline.

| App | In the source | 0.33.0 | After the fixes |
|---|---|---|---|
| fastify/demo | 14 | 14 found, 13 with the wrong path, and 1 from a test file | 14 of 14 |
| Rallly, tRPC | 13 | 13 found, all with the wrong path, and 1 from a test file | 13 of 13 |
| Outline | 270 by grep | 269 found, the API routes without `/api` and no flag | 269, with the 197 routes in `server/routes/api` under `/api` |

Outline's grep count was not reconciled line by line with the 269.

## What was wrong, and fixed

- **Fastify autoload:** plugins took no prefix. `@fastify/autoload` with `dir: path.join(import.meta.dirname, …)` (or `__dirname`) now gives each file the prefix of its folder, with `options.prefix`, `routeParams`, `dirNameRoutePrefix`, `index` files, `autoHooks` and `cascadeHooks` applied. Other options are flagged.
- **tRPC shorthand:** `router({ users })` lost the `users.` in the path; only `router({ users: users })` worked.
- **Koa apps mounted whole:** `app.use(mount('/api', api))`, where `api` is a Koa app, and apps that arrive as a parameter (`init(app: Koa)`) were not followed. This one was silent.
- **Test files:** servers built in `*.test.*`, `*.spec.*`, `__tests__/` and `test/` or `tests/` folders beside the source are no longer routes.
- **sequelize-typescript base classes:** a model that extends a project class which extends `Model` was not read, without a diagnostic: Outline had 0 models. Now 42 models and 132 relations. Inherited columns and associations are included.
- **sequelize-typescript hooks:** `@AfterCreate` and the other hook decorators are now flagged on the model's writes, as `hooks` options already were.

## Speed

One machine, one run each.

| App | 0.33.0 | After |
|---|---|---|
| Rallly | 80 s | 37 s, the same result byte for byte as before the speed changes |
| Outline | still running when stopped after about 6 minutes | 200 s |

The callback search asked the same import and symbol questions once per feature, and repeated a finished search in full whenever its size estimate passed the limit. Those answers are now kept. A search that proved nothing can be reached keeps that answer, so a very large project can show fewer "may reach" unknowns than before, never fewer real ones.

## App-wide middleware (0.33.2)

Outline runs about 15 middleware before a route. In 0.33.1 they used up the limit of the precise analysis, so the handler was not read. Two causes, both fixed:

- `export default new Environment()` was built again at every mention, about 5,000 steps each time. A default export is now one value, like a `const`.
- Nothing was kept for the route. Each middleware can now count on 3,000 steps and the handler on 15,000, whatever ran before it. This applies to Express, Fastify, Koa and tRPC.

| Outline, 269 features | 0.33.1 | 0.33.2 |
|---|---|---|
| Show reads | 172 | 250 |
| Show writes | 0 | 49 |
| Scan time, one run | 200 s | 204 s |

No feature lost a read or a write. The first 50 distinct write locations were compared with Outline's source, and each is a create, save, update or destroy on the model shown. Rallly and fastify/demo show the same reads and writes as before.

## Fastify decorators

fastify/demo keeps its Knex client and repositories on the server (`fastify.decorate('usersRepository', repo)`). These are now followed from the routes, through the repository, to the Knex query. 12 of the 14 routes now show the queries they run, each flagged because the tables are unknown (see below). No flag was lost.

Two silent gaps turned up on the way and are fixed:

- A call on a decorator Pabalu can't read (`fastify.pg.query(…)`) had no flag. It is now an unknown.
- A plugin exported as `export default fp(…)` and registered by its imported name was not recognised, so its hooks were missed without a flag.

## Knex with `.sql` migrations

fastify/demo keeps its tables in `.sql` files run by Postgrator. The MySQL reader replayed the `.undo.sql` files too, so every table was created and then dropped, and Knex did not use these tables at all. Down migrations (`*.undo.sql`, `*.down.sql`, `down.sql`) are now skipped, and Knex and Kysely use the tables read from `.sql` files.

fastify/demo now shows its 5 tables, and 12 of its 14 routes show reads or writes. The other 2 are pages with no database work. Every route still carries its autoload flag. Down sections inside one file (`-- migrate:down`, `-- +goose Down`, `-- +migrate Down`, `-- Down Migration`) are skipped too.

## Still missing

- **Rallly shows no writes.** Its mutations run through the `effect` library, which is not followed. They are flagged.
- **Outline is still partial.** After the fix below, 250 of 269 features show reads and 49 show writes. Every feature still reaches the analysis limit somewhere (`scan.limit`), and writes through the project's own methods such as `createWithCtx` are flagged, not named.
- Outline's plugin routes are registered at run time, so their prefix is unknown and flagged.
