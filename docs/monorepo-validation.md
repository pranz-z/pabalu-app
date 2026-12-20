# Monorepo workspace packages: validation

Measured 2026-12-20 on one Windows 11 machine. Builds are `tsc -p tsconfig.build.json` output of this branch (reader frozen at commit `7b0ae07`, on `main` at `4339680`) and of `main` at `4339680`. Scans ran on source copies with no `node_modules`, build output or `.env*` files; the public repositories were shallow clones that nothing was installed in or run from. Scans used `scanProject` with one worker. Counts are measured; nothing here is estimated. "Features" counts every traced entry; "with edges" is features with at least one read or write; reads, writes and unknowns are totals over all features.

## Recorded projects

`node scripts/measure-scan.mjs <dist> <copy> 1` on sanitized copies of the 7 recorded projects, `main` and this branch on the same copies. None is a monorepo.

| Project | Full facts SHA-256 | vs `main` |
|---|---|---|
| resort-booking | `2f9f6886ae7e6e5a…` | identical |
| medical-clinic-web | `afd3a5bf559a3b12…` | identical |
| medical-store | `1a8c7d7a9a6e0994…` | identical |
| rental-dress | `299b915c047783ec…` | identical |
| valley-portfolio | `0d3da0ce31210d5a…` | identical |
| bz-fitness-hub | `6eb8c8fc3e6d8d29…` | identical |
| lfg-platform | `c53320682ae0f89a…` | identical |

## Fixture monorepos

Answer keys were written before the first scan ([test/monorepo-packages.test.ts](../test/monorepo-packages.test.ts), fixtures in [test/monorepo-fixtures.ts](../test/monorepo-fixtures.ts)). 8 tests.

- **pnpm + Turborepo, Drizzle in `packages/db`.** `pnpm-workspace.yaml` with a `!` exclusion, `exports` with a `types`/`default` condition object and a `./schema` deep import, a package (`@acme/env`) that only `db` depends on, a package no app depends on (`@acme/ui`, `@acme/legacy`), and an import of a package that is in no workspace (`@acme/ghost`). Opened at the root and at `apps/web`: the same 4 features, reads and writes as the key (`posts` read; `audit.create` and `posts.create`; `users` read; the `ghost` route has 1 unknown), 3 models, the `posts → users` relation, and Drizzle detected from `packages/db/package.json` only. Opened at `apps/web`, exactly `packages/db` and `packages/env` are read; `ui`, `legacy` and the other app are not. Opened at `apps/docs`, which depends only on `@acme/ui`, nothing of `db` is read and Drizzle is not detected.
- **npm workspaces (`{ packages }` form), Prisma in `packages/data`.** `main` without `exports`, and a deep import by file path (`@shop/data/src/audit`). Root and `apps/site`: `Post` read; `Post.create` and `User.update`; 2 models; Prisma detected from `packages/data/package.json`, its schema read from `packages/data/prisma/`.
- **Aliases.** Two apps with the same `@/*` alias pointing at different folders (`./*` and `./src/*`) each resolve to their own file, at the root and opened alone.
- **Not a member.** A folder under `tools/` that is in no workspace list reads nothing from `_workspace/`.

## Real repositories

| Repository (pin) | Opened at | `main` | This branch |
|---|---|---|---|
| rafaelalmeidatk/nextjs-forum `78fa2fa` (pnpm, Turborepo, Kysely) | root | 5 models, 0 features (the `app/` folder is not at the root) | 5 models, 9 features, 8 with edges, 22 reads, 55 unknowns |
| | `apps/web` | 0 models, 9 features, 0 with edges, 24 unknowns | 5 models, 9 features, 8 with edges, 22 reads, 55 unknowns |
| t3-oss/create-t3-turbo `8f945b7` (pnpm, Turborepo, Drizzle, MIT) | root | 5 models, 2 features, 0 with edges, 2 unknowns | 5 models, 8 features, 0 with edges, 79 unknowns |
| | `apps/nextjs` | 0 models, 9 features, 0 with edges, 41 unknowns | 5 models, 8 features, 0 with edges, 79 unknowns |
| vercel/turborepo `13884ff`, `examples/with-prisma` (pnpm, Prisma 8, MIT) | root | 0 models, 0 features | 1 model, 1 feature, 0 with edges, 2 unknowns |
| | `apps/web` | 0 models, 1 feature, 1 unknown | 1 model, 1 feature, 0 with edges, 2 unknowns |

- **nextjs-forum.** Opened at `apps/web`, or at the root, the scan now gives the same counts as the flattened copy that `docs/knex-kysely-validation.md` used (on `main`: 5 models, 8 of 9 features with edges, 22 reads, 55 unknowns). The root scan needs both parts of this change: its entries live in `apps/web/app/` and its `@/*` alias is the app's own. Before the per-package aliases were added, the root scan found only 5 features with edges.
- **create-t3-turbo.** The data layer is Drizzle in `packages/db`; the app reaches it through tRPC procedures in `packages/api` (`ctx.db.query.Post.findMany(...)`). The 5 tables and their relations are now read from the app, and `packages/api`, `packages/auth` and `packages/db` are followed. 0 features with edges, as before: tRPC procedures are not followed by any reader here (the route's callbacks and the code they reach are flagged). The unknown count rises from 41 to 79 because the code that was an opaque package import is now read and its own calls are flagged at their place (`call.passed-client` in `packages/auth`, `sweep.package:drizzle-zod`, `@vercel/postgres`, `@trpc/server`).
- **with-prisma.** The example uses the Prisma 8 client `@prisma/orm-postgres`, not `@prisma/client`, so `User` is read as a model but no call on the client is a read or write. The two package imports in `packages/database/src/client.ts` are flagged with their place.

## Blind holdout

The reader was frozen in commit `7b0ae07` before the repository was cloned. The answer key was then written from the source and kept with the scan notes, not in the repo.

### ixahmedxi/orbitkit at `0207fdfddf22d0f31fc88c51d275e5b4a56e0c98` (MIT, bun workspaces, Drizzle on Neon, Lucia)

Key: 3 tables (`user`, `session`, `oauth_account`) in `packages/db`, whose `exports` point at `dist/` (the source is under `src/`); `session → user` and `oauth_account → user`. The two OAuth callback routes (`login/github/callback`, `login/google/callback`, each `export { validateXCallback as GET }` from `@orbitkit/auth/providers/…`) read `oauth_account` and write `user` and `oauth_account` (create), with Lucia's `createSession` calls flagged. The two login redirects, the home page and the tRPC route have no known edges; the home page's `auth()` and `logout` use Lucia and are flagged. Drizzle is detected from `packages/db/package.json`.

**First run, no changes since the freeze: 0 wrong, 0 missing.**

| Opened at | `main` | This branch |
|---|---|---|
| root | 3 models, 1 feature, 0 with edges | 3 models, 12 features, 2 with edges (2 reads, 4 writes), 133 unknowns |
| `apps/web` | 0 models, 11 features, 0 with edges, 30 unknowns | 3 models, 12 features, 2 with edges (2 reads, 4 writes), 124 unknowns |

Both callback features read `oauth_account` and write `user.create` and `oauth_account.create`, as the key says, and each carries `call.passed-client` unknowns on Lucia. The 2 relations are read. The other 10 features have no known edges and carry unknowns where Lucia, `auth()`, uploadthing, tRPC or the env package are used. One feature the key did not list appears: the `logout` server action in `packages/auth` (`'use server'`), no edges, Lucia flagged. The models are named `userTable`, `sessionTable` and `oauthAccountTable` (the export names, as `main` names them at the root), not `user`, `session` and `oauth_account`; the 3 tables are the key's 3.

## Limits

- A tsconfig's `extends` is followed for `baseUrl` and `paths` only: a relative file (with or without `.json`, or a folder holding a tsconfig), a workspace package name with an optional subpath (`@acme/tsconfig/base.json`), or an array (later entries win; a child's `paths` replace the parent's; each `baseUrl` and `paths` is resolved from the config that declares it). Cycles, missing files, absolute paths and packages outside the workspace are ignored. Configs in `node_modules` are not read. Covered by 2 fixture tests in `test/monorepo-packages.test.ts` (an alias that exists only in the base config, at the root and opened alone).
- `catalog:` and `workspace:` specifiers are read as plain dependency names; a dependency on a folder that is not in the workspace list (`file:`, `link:`) is not followed.
- Opened at one app, only packages it declares (in any dependency section), and those packages' own declarations, are read. An app that imports a workspace package it never declares is not followed.
- Files under `_workspace/` cannot be cited by AI-read facts, which read the opened folder only. Opened at the root they have their real paths.
- The package folders are read with their own `.gitignore` files only; ignore files above the package are not applied. 2000 files at most are read from outside the opened folder.
- tRPC procedures and the Prisma 8 client are not followed (see create-t3-turbo and with-prisma above).
- The React Native and Expo checks use the project's own manifest only.
