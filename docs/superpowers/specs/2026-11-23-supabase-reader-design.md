# Supabase reader design

Approved by the owner on 2026-11-23, including the `libpg-query` 18.2.4 dependency.

## Intent

Pabalu explains Next.js + Prisma apps. Many AI-built Next.js apps use Supabase instead, and every one of their features is an unknown today. Read them with the same rule: never show a wrong fact, and never omit a possible database effect silently.

## Approaches

| Approach | Trade-off | Decision |
|---|---|---|
| Postgres's parser (`libpg-query`, WASM) | One more runtime dependency. Reads SQL and PL/pgSQL exactly | Chosen |
| Table names from code only | No diagram, cascades, triggers or function effects | Rejected |
| Hand-written SQL patterns | Breaks on real SQL and creates false facts | Rejected |

## Schema

- Read `supabase/migrations/*.sql` in order, then `supabase/schemas/**/*.sql`, which replace definitions of the same name. Never connect to a database or read keys.
- Tables in `public` keep their name. Others are `schema.table`. Say "according to your SQL files": dashboard-only changes are invisible.
- A statement that can't be accounted for marks the SQL incomplete, and every query then carries an unknown.

## Queries

- Clients come from `createClient` and `SupabaseClient` in `@supabase/supabase-js`, and `createServerClient` and `createBrowserClient` in `@supabase/ssr`. Other exports and packages stay unknown.
- `select` is a read, with embedded tables resolved through the schema. `insert`, `update`, `upsert` and `delete` are writes.
- A query is lazy. It counts when awaited, chained with `then`, returned from an async function or passed to `Promise.all`. A discarded one is shown as never sent. One the scan loses track of is an unknown.
- Writes say "tries to": errors are returned instead of thrown, and row-level security can match zero rows. "Always" and "sometimes" keep their path meaning.
- Auth reads are steps. Auth changes are writes to "Supabase Auth".
- Storage, Realtime, Edge Functions, unlisted methods and dynamic names are unknowns.

## Effects behind a query

- `rpc` follows the bodies of SQL and PL/pgSQL functions, including calls to other functions.
- Writes follow foreign-key actions and triggers, transitively. Auth changes do so from `auth.users`.
- Row-level security, views, defaults and functions can add reads or writes. These are "may", never "always", and reads are listed apart from the direct ones.
- Dynamic SQL, other languages, undefined functions outside a reviewed built-in list and writes to views are unknowns.

## Design view

Table edits verify against the replayed SQL. The agent is told to add a new migration and never edit an applied one. The baseline survives an added migration.

## Not in scope

Queries made while rendering pages (next slice, for every stack), SQL run from app code, other ORMs, checking grants or policy correctness, connecting to a project.

## Success

- An answer key written from source before the build matches with no wrong and no silently omitted effect.
- The Prisma gates and attack suites do not move.
- Non-Prisma, non-Supabase data access is still unknown.
