# Drizzle Reader Implementation Plan

> **For agentic workers:** implement task by task, test first (write the failing test, watch it fail, implement, watch it pass, commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Drizzle a supported stack in Pabalu: detect it, read its TypeScript schema into the existing models, and trace its queries into reads, writes and unknowns.

**Architecture:** A new `src/engine/drizzle/` folder holds the schema reader and Drizzle-specific call handling. Stack detection, client provenance and call dispatch get small hooks in their existing files, following how pg/Neon (`postgres.ts`) and Prisma (`queries.ts`) are wired. Effects go through `walk.flow.read`/`walk.flow.write`, so every diagram and the MCP tools pick them up unchanged.

**Tech Stack:** TypeScript, ts-morph 28 on TypeScript 6, Vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-28-drizzle-reader-design.md`. Read it fully before Task 1; it is the authority when this plan is unclear.

## Global Constraints

- Work only in this worktree (`D:\webprac\pabalu-drizzle`, branch `feat/drizzle-reader`). Never touch `D:\webprac\pabalu` (it has other sessions' uncommitted work). Do not push, merge, publish or build an installer.
- No new runtime or dev dependency. Never import, run or install a scanned project or its config.
- Never read `.env*` values; ignore `process.env` in `drizzle.config.*`.
- Real projects (medical-store and the 7 recorded projects) are scanned only from **temp copies**; delete the copies afterwards.
- Never invent results: every count in a report is measured. Leave a blank or "not run" rather than guess.
- Follow existing code style (no semicolons, single quotes, 2-space indent, small focused modules). Keep existing tests passing; do not skip or loosen any.
- Commit after each task with a short conventional message ending with the line the repo uses for co-authors, if any; otherwise none.
- `npm run check` (typecheck, tests, build) must pass at the end of every task.

## Review Focus

1. **A conditional write.** `if (x) await db.insert(t).values(...)` must be drawn on the `if` path only, never as unconditional. Test in Task 4.
2. **A builder never executed.** `const q = db.delete(t)` with no await/execute records nothing; one returned or stored and executed elsewhere is followed or reported. Test in Task 4.
3. **The same names on another library.** A `.from()`, `.insert()` or `findMany` on a non-Drizzle object must never become a Drizzle effect. Test in Task 4.
4. **SQLite execution methods.** `.all()`, `.get()`, `.run()`, `.values()` execute on SQLite drivers (medical-store uses libSQL). Test in Task 4.
5. **Non-Drizzle projects unchanged.** All 7 recorded projects except medical-store give identical features. Checked in Task 7.

---

### Task 1: Detect Drizzle as a stack

**Files:**
- Modify: `src/shared/index.ts` (`StackDetection['id']` gains `'drizzle'`)
- Modify: `src/engine/project/stack.ts` (`packageStack`, config file check, output order)
- Modify: any UI or MCP code that switches over stack ids (search for `'laravel'` and `'neon'` in `src/` and `web/` to find them) so `drizzle` gets a label "Drizzle"
- Test: `test/stack-routing.test.ts` (extend) or a new `test/drizzle-stack.test.ts`

**Interfaces:**
- Produces: `StackDetection.id` includes `'drizzle'`; `export function drizzleModule(specifier: string): boolean` in `src/engine/project/stack.ts`, true for `drizzle-orm` and any `drizzle-orm/...`.

- [ ] Write failing tests: `drizzle-orm` in dependencies → evidence `dependency`; `drizzle-kit` in devDependencies → `dependency`; `import { drizzle } from 'drizzle-orm/libsql'` → `import`; `drizzle.config.ts` present → `config`; a project with none of these → no `drizzle` entry; `drizzleModule('drizzle-orm/pg-core') === true`, `drizzleModule('drizzle') === false`.
- [ ] Run them and watch them fail.
- [ ] Implement.
- [ ] Run `npm run check`. Expected: all pass.
- [ ] Commit `feat(drizzle): detect Drizzle as a stack`.

### Task 2: Read the Drizzle schema

**Files:**
- Create: `src/engine/drizzle/schema.ts`
- Modify: the place where `readSchema` (Prisma) results become the project's models (find the caller of `readSchema` from `src/engine/schema/index.ts`) so Drizzle models are added when the `drizzle` stack is detected
- Test: `test/drizzle-schema.test.ts`

**Interfaces:**
- Produces: `export function readDrizzleSchema(project: Project, files: ReadonlyMap<string, string>, diagnostics: Diagnostic[]): { models: Model[]; relations: Relation[]; possibleLinks: Relation[]; tables: Map<string, string>; relationMap: Map<string, Map<string, string>>; dialect?: 'postgresql' | 'mysql' | 'sqlite' | 'turso' }`
  - `tables`: key is the table **symbol id** (use a stable id such as `file#exportName`) → model name; the analysis resolves a table expression by its declaration to this key.
  - `relationMap`: model name → relation property name (`with` key) → target model name, from `relations(...)`.
  - Use the existing `Model`, `Field`, `Relation` and `Diagnostic` types and the existing possible-link representation (find how Prisma marks unenforced links; reuse it, do not invent a second one).

- [ ] Write failing tests, each a small in-memory fixture:
  - `pgTable('users', { id: uuid('id').primaryKey(), email: text('email').notNull() })` exported as `users` → model `users`, `mappedName` `users`, fields `id` (key) and `email` (required).
  - Column callback form `pgTable('t', (t) => ({ id: t.integer().primaryKey() }))`.
  - `mysqlTable` and `sqliteTable` give the same shapes; `pgSchema('auth').table('sessions', {...})` reads with `mappedName` `auth.sessions`.
  - `.references(() => users.id)` gives a `Relation` and marks the field `foreignKey`; a third-argument `foreignKey({ columns: [t.userId], foreignColumns: [users.id] })` too.
  - `relations(posts, ({ one }) => ({ author: one(users, { fields: [posts.authorId], references: [users.id] }) }))` fills `relationMap.posts.author = users`.
  - `authorId` with no references and a `users` table present → one possible link, not a relation.
  - `drizzle.config.ts` with `schema: './src/db/schema'` limits reading to that folder; with `schema: getSchemaPath()` falls back to the import search and adds one diagnostic; `dialect: 'turso'` → `dialect: 'turso'`.
  - Spread columns `{ ...timestamps, id: ... }` where `timestamps` is a local object of column builders are read; an unresolvable spread adds a diagnostic and keeps the other fields.
  - A table name built at runtime (`pgTable(prefix + 'x', ...)`) → diagnostic, model name from the variable, no `mappedName`.
- [ ] Run and watch them fail.
- [ ] Implement with ts-morph only (resolve imports with the existing `importSite`/`references` helpers in `src/engine/project/syntax.ts`).
- [ ] Run `npm run check`.
- [ ] Commit `feat(drizzle): read the TypeScript schema into models and relations`.

### Task 3: Track the Drizzle client

**Files:**
- Modify: `src/engine/analysis/values.ts` (new value kinds)
- Modify: `src/engine/analysis/bindings.ts` (a `drizzle(...)` call from a `drizzle-orm/<driver>` module produces a client value, like `postgresFactory`)
- Modify: `src/engine/sweep/` (a Drizzle client used outside the precise walk produces the usual "may reach" unknown; `drizzle-orm` expression helpers join the data-free list in `foreign.ts`)
- Create: `src/engine/drizzle/client.ts` if it keeps `bindings.ts` small
- Test: `test/drizzle-client.test.ts`

**Interfaces:**
- Produces in `values.ts`:
  - `{ kind: 'drizzle' }` (a client or transaction)
  - `{ kind: 'drizzle-query'; site: Node; op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' | 'find'; table?: string; joins: string[]; withs: string[]; executed?: boolean }` (a builder; `table` is a model name)
  - `{ kind: 'drizzle-relational'; table?: string }` (`db.query.<table>`)
- Consumes from Task 2: `tables` and `relationMap`, made available on the walker context next to `walk.context.postgres` (name it `walk.context.drizzle`).

- [ ] Write failing tests: `export const db = drizzle(pool)` in `lib/db.ts` imported into a server action resolves to the client; aliased import (`import { drizzle as d } from 'drizzle-orm/node-postgres'`) works; `drizzle` imported from a non-Drizzle module does not; a client passed to an unknown function reports the usual may-reach unknown; `eq(users.id, x)` no longer reports an unknown package.
- [ ] Run and watch them fail.
- [ ] Implement.
- [ ] Run `npm run check`.
- [ ] Commit `feat(drizzle): track the client through the code`.

### Task 4: Trace core builder queries

**Files:**
- Create: `src/engine/drizzle/queries.ts`
- Modify: `src/engine/analysis/invocations.ts` (dispatch method calls on `drizzle` and `drizzle-query` values, the same way `postgres` / `postgres-query` are dispatched; execution on await/then/execute/all/get/run/values)
- Test: `test/drizzle-queries.test.ts`

**Interfaces:**
- Produces: `export function drizzleCall(walk: Walker, client: Extract<Value, { kind: 'drizzle' }>, method: string, args: Value[], site: Node, frame: Frame): Frame[]` and `export function drizzleQueryCall(walk: Walker, query: Extract<Value, { kind: 'drizzle-query' }>, method: string, args: Value[], site: Node, frame: Frame): Frame[]` and `export function executeDrizzle(walk: Walker, query: Extract<Value, { kind: 'drizzle-query' }>, frame: Frame): Frame[]`.
- Effects: `walk.flow.read(site, model, 'select', frame)` / `walk.flow.write(site, model, op, frame)` with ops `create`, `update`, `delete`, `upsert`, at the **execution** site. Query failure adds a throw path when `frame.capture` is set, as `postgres.ts` does.

- [ ] Write failing tests, one per row of the spec's query table for select/joins/insert/upsert/update/delete/returning, plus:
  - Review Focus 1: a write inside `if` appears only on that branch.
  - Review Focus 2: an unexecuted builder records nothing; a builder returned from a helper and awaited by the caller is recorded at the await; a builder stored in an object and passed to an unknown function reports "Drizzle query may run elsewhere".
  - Review Focus 3: a local class with `from`, `insert` and `select` methods produces no Drizzle effects.
  - Review Focus 4: `db.select().from(t).all()`, `.get()`, `.run()`, `.values()` execute.
  - A subquery builder inside `.where(inArray(col, db.select(...).from(u)))` reads `u`.
  - An unresolved table variable reports "Cannot resolve the Drizzle table".
- [ ] Run and watch them fail.
- [ ] Implement.
- [ ] Run `npm run check`.
- [ ] Commit `feat(drizzle): trace select, insert, update and delete builders`.

### Task 5: Relational queries, transactions, batch and raw SQL

**Files:**
- Modify: `src/engine/drizzle/queries.ts`, `src/engine/analysis/invocations.ts`
- Test: `test/drizzle-queries.test.ts` (extend)

**Interfaces:**
- Consumes: `relationMap` (Task 2), the transaction display used by Prisma's `$transaction` in `queries.ts` (`callFrame`, `withDisplayFrame`, `walk.flow.step(site, 'transaction', ...)`), reused, not copied.

- [ ] Write failing tests:
  - `db.query.posts.findMany({ with: { author: true, comments: { with: { author: true } } } })` reads posts, users, comments.
  - `findFirst` with an unknown `with` key reports an unknown and still reads the root table.
  - `db.transaction(async (tx) => { await tx.insert(a)...; await tx.update(b)... })` shows a transaction group with both writes; `tx.rollback()` is a stop.
  - `db.batch([db.insert(a).values(x), db.delete(b)])` writes `a` and `b`.
  - `db.execute(sql\`select * from users\`)` and `db.run(sql\`...\`)` report "Pabalu doesn't follow Drizzle raw SQL".
  - An unknown client method (`db.$count(users)`) reports "Unknown Drizzle client method $count".
- [ ] Run and watch them fail.
- [ ] Implement.
- [ ] Run `npm run check`.
- [ ] Commit `feat(drizzle): relational queries, transactions, batch and raw SQL`.

### Task 6: Fixture app and explanations

**Files:**
- Create: an in-memory fixture in `test/drizzle-app.test.ts` (Next.js App Router, Postgres Drizzle schema with about 4 tables, `lib/db.ts`, 5 to 7 server actions or route handlers covering each query form, and one deliberately unresolvable raw SQL call)
- Modify: the infrastructure reader (`src/engine/infrastructure/`) so the database box shows the Drizzle dialect when `drizzle.config.*` has a static `dialect`
- Test: `test/drizzle-app.test.ts`, `test/infrastructure-scan.test.ts` (extend)

- [ ] Write the answer key first, as a table in the test file: for each feature its expected reads, writes and unknowns. Then the test asserts the scan matches it exactly, plus: the Database diagram's model count and relations, and that the System view shows the tables under the right areas (use the same assertions `test/engine.test.ts` uses for Prisma).
- [ ] Write the failing infrastructure test (`dialect: 'postgresql'` → database box says PostgreSQL via Drizzle).
- [ ] Run and watch them fail, implement what is missing, run `npm run check`.
- [ ] Commit `test(drizzle): fixture app with answer key; dialect in infrastructure`.

### Task 7: Real projects, regression and blind holdout

No production code unless a finding needs a fix (then: failing test first, fix, `npm run check`, separate commit).

- [ ] **Regression baseline before your changes:** check out `origin/main` (84db743) in a second temp worktree, build it, and record features for the 7 recorded projects. They are the projects used in earlier regressions; find their list in `docs/` or the vault note `01-Projects/Pabalu/Pabalu.md` (medical-clinic-web, medical-store, rental-dress, valley-portfolio, lfg-platform and the others named there). Scan **temp copies** only. Save per-project JSON summaries (feature id → reads, writes, unknowns) under `.work/drizzle-regression/before/` (`.work/` is ignored).
- [ ] **After:** build this branch, scan the same temp copies, save to `.work/drizzle-regression/after/`, and diff. Expected: identical for every project except medical-store.
- [ ] **medical-store:** list the features whose results changed. Hand-check at least 10 of them against the source and record for each: correct, wrong edge, or missing edge (and whether a missing edge is flagged unknown). Fix any wrong edge before continuing (test first).
- [ ] **Blind holdout:** pick one public GitHub Next.js App Router + Drizzle repository you have not looked at while building (search GitHub for `drizzle-orm` + `next` with a `src/app` or `app` folder). Pin a commit. Write the answer key for 8 to 10 features by reading the source **before** scanning. Then scan through Pabalu's GitHub URL support or a downloaded archive in a temp folder, and score exact matches, wrong edges and missing edges.
- [ ] Write `docs/drizzle-validation.md`: what was run, the measured numbers, every wrong or missing edge with file and line, and what is still unknown and why. No estimates.
- [ ] Run `npm run check` and the browser smoke test the repo uses (`test/*browser*.mjs`; see how earlier releases ran it) on the fixture app: the Database view shows the Drizzle tables and one feature shows its steps.
- [ ] Commit `docs(drizzle): validation on medical-store, regression and a blind holdout`.

### Task 8: Docs

- [ ] README "Supported projects and limits": add Drizzle (dialects, query forms, what stays unknown: raw `sql`, `$count`, dynamic tables, migrations not read).
- [ ] `docs/SPEC.md`: the Drizzle reader in the same style as the Supabase section.
- [ ] Do not bump the version and do not build an installer; the owner releases.
- [ ] `npm run check`, commit `docs: Drizzle support and limits`.

## Done means

All tasks committed on `feat/drizzle-reader`; `npm run check` green; `docs/drizzle-validation.md` with measured results; zero wrong edges on the fixture, medical-store's checked features and the holdout; the 6 non-Drizzle recorded projects identical. Report: commits, test counts, validation numbers, every judgment call you made, and anything not done.
