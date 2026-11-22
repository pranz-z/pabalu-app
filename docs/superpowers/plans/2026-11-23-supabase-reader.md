# Supabase Reader Implementation Plan

> Executed inline in one session. The owner approved design, plan, build and push as one sequence.

**Goal:** Explain what Next.js + Supabase features read and write, without a wrong fact.

**Architecture:** A SQL reader replays the project's SQL into a catalog and answers "what else can this operation do". The existing walker gains one value kind for clients and query builders and records through that catalog. The independent sweep learns to recognize Supabase clients.

**Tech Stack:** libpg-query 18.2.4, ts-morph 28, vitest.

**Spec:** [Supabase reader design](../specs/2026-11-23-supabase-reader-design.md)

## Global Constraints

- Unknown unless known safe, for packages, client methods, SQL statements and SQL functions.
- Reviewer-owned acceptance tests are not edited. Prisma results don't change.
- Scanned code and SQL are parsed, never executed. No network.
- No private app code or names in this repository.

## Review Focus

1. A query built and never awaited: not a write, said plainly.
2. A query or client that escapes into code the walker can't follow: unknown.
3. A delete with cascades and triggers: every possible write listed as "may".
4. A migration that can't be parsed: queries are unknown, not partly right.
5. Prisma and Supabase in one app: both read, names don't collide.

## Task 1: SQL catalog

**Files:** create `src/engine/supabase/{sql,ast,catalog}.ts`; change `src/engine/project/files.ts`; test `test/supabase-sql.test.ts`.

**Produces:** `readSupabase(files, diagnostics): Promise<Catalog>` with `models`, `relations`, `schemaFiles`, `symbolHashes`, `resolve(table)`, `embedded(table, select)`.

- [ ] Failing tests: create, alter, rename, drop, composite keys, declarative override, unreadable SQL.
- [ ] Replay statements. An unrecognized one sets `catalog.incomplete`.
- [ ] `npx vitest run test/supabase-sql.test.ts` passes.

## Task 2: Effects

**Files:** create `src/engine/supabase/{effects,builtins}.ts`; same test.

**Produces:** `catalog.effects(table, ops): Effects`, `catalog.rpc(schema, name): Effects`, where `Effects = { reads, writes: {table, op, via}[], problems: {file, line, reason}[] }`.

- [ ] Failing tests: cascade chain, trigger calling a function, policy read, view read, dynamic SQL, unknown function.
- [ ] Walk statement trees and PL/pgSQL expressions. Pass.

## Task 3: Queries

**Files:** create `src/engine/analysis/supabase.ts`, `src/engine/project/supabase.ts`; change the walker, values, join, bindings, invocations, `sweep/{foreign,origins}.ts`, `engine/index.ts`; test `test/supabase.test.ts`.

**Consumes:** `Catalog`, `Effects`. **Produces:** `Write.attempt`, `Write.via`, `Feature.mayRead`.

- [ ] Failing tests: each verb, helper-made and parameter clients, sometimes writes, the Review Focus cases, unlisted methods.
- [ ] Record at execution, not construction. Pass, with every Prisma test unchanged.

## Task 4: Wording and surfaces

**Files:** change `src/explain/*`, `src/changes/inspect.ts`, `src/server/{apps,scan-worker}.ts`, `src/mcp/index.ts`, `web/*`, docs, NOTICE.

- [ ] Failing tests: "tries to", "may", schema edits that match after a new migration, folder detection.
- [ ] Pass, then typecheck and browser check.

## Task 5: Release 0.7.0

- [ ] Frozen key, Prisma gate, attack suites, stacks, new attack suite.
- [ ] Installer, payload equality, push to the private repository, CI.
