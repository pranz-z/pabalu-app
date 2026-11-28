# Review Mode Implementation Plan

> **For agentic workers:** implement task by task, test first (write the failing test, watch it fail, implement, watch it pass, run `npm run check`, commit). Steps use checkbox (`- [ ]`) syntax.

**Goal:** A deterministic "structure check" that turns `ProjectFacts` into ranked findings with evidence, shown in the workbench, the CLI and MCP.

**Architecture:** A pure module `src/review/` computes findings from `ProjectFacts`. The CLI, MCP server, local server API and web UI only call it and display the result. Accept state reuses the per-user approval store.

**Tech Stack:** TypeScript, React (web), Vitest, the existing MCP server (`@modelcontextprotocol/server`), zod. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-28-review-mode-design.md`. Read it fully first; it wins over this plan.

## Global Constraints

- Work only in `D:\webprac\pabalu-review` (branch `feat/review-mode`). Never touch `D:\webprac\pabalu` or `D:\webprac\pabalu-drizzle`. Do not push, merge, bump the version or build an installer.
- No new dependencies. No changes to the scanner (`src/engine/`) except exporting an existing value if needed.
- Wording: findings say "check", never "vulnerability" or "insecure". Every finding has at least one evidence location.
- Real projects only from temp copies (excluding `node_modules`, `.next`, `.git`, `.env*`), deleted afterwards. Never read `.env*` values.
- Every number in `docs/review-validation.md` is measured; write "not run" otherwise.
- Keep UI edits to new files plus minimal registration lines in existing files.
- `npm run check` passes at the end of every task.

## Review Focus

1. **Auth through a helper.** `await requireUser()` that calls NextAuth `auth()` must count as a sign-in check (frame boundary `auth`); a write after it must not fire `write-without-auth`. Task 2.
2. **Auth on one branch only.** A write reachable both after and without the auth check fires once, pointing at the path without it. Task 2.
3. **Read-only features never fire auth findings**, including page renders. Task 2.
4. **Stable ids.** Rescanning an unchanged project gives identical finding ids, so an Accepted finding stays accepted. Task 6.
5. **Noise.** Counted per check on real projects in Task 7; a check above half noise is narrowed or dropped.

---

### Task 1: Finding model and the review entry point

**Files:**
- Create: `src/review/index.ts`, `src/review/types.ts`
- Modify: `src/shared/index.ts` only if the shared types must live there for the web app (prefer re-exporting from `src/review/types.ts` if the web build can import it; follow how `Pipeline`/`Infrastructure` types are shared)
- Test: `test/review.test.ts`

**Interfaces:**
- `type CheckId = 'write-without-auth' | 'writes-outside-transaction' | 'write-with-unknowns' | 'public-variable-looks-secret' | 'unenforced-link' | 'variable-not-listed' | 'ci-skips-tests'`
- `interface Evidence { file: string; line: number; feature?: string; node?: string; model?: string; field?: string; variable?: string; script?: string }`
- `interface Finding { id: string; check: CheckId; title: string; explanation: string; mightBeFine: string; evidence: Evidence[] }`
- `interface Review { findings: Finding[]; notChecked: string[]; partiallyRead: number; hasMiddleware: boolean }`
- `export function reviewProject(facts: ProjectFacts): Review`. Order: by check order in the spec, then by first evidence file and line.
- `export function findingId(check: CheckId, key: string, first: Evidence): string` returns `check + ':' + key + ':' + file + ':' + line`.

- [ ] Failing tests: an empty `ProjectFacts` gives no findings, `partiallyRead` 0 and the fixed `notChecked` list (security scanning, logic, UI, tests); `findingId` is stable and differs when the line changes; findings come back ordered.
- [ ] Implement, `npm run check`, commit `feat(review): finding model and entry point`.

### Task 2: `write-without-auth`

**Files:** Create `src/review/auth.ts`. Test `test/review-auth.test.ts`.

- A feature qualifies if it has a trigger a person can cause (`Trigger.kind` `action`, `formAction`, or the feature is a route handler with a `method`) and at least one `write` node.
- Walk `nodes`/`edges` from the entry. A node "is behind auth" if any node on every path before it is in a frame (`framesFor`) with `boundary === 'auth'`, or is an external/read node for Supabase auth (`Supabase Auth` model, or a call on `auth.getUser` / `getSession` / `getClaims`; find how the scanner represents these in `src/engine/analysis/supabase.ts` and match that, do not guess by text). Fire once per feature, with evidence: the first unprotected write and the entry.
- `hasMiddleware` comes from `facts.infrastructure` (the app/middleware item) or a `middleware.{ts,js}` / `src/middleware.{ts,js}` file in `schemaFiles`/infrastructure evidence; when true, `mightBeFine` names it.
- For Supabase writes, `mightBeFine` also mentions access rules.

- [ ] Failing tests with hand-built `Feature` objects: (a) write after `auth()` frame: no finding; (b) write after a helper whose frame chain includes `auth`: no finding; (c) write with no auth: one finding; (d) auth only on the `yes` branch, write also reachable on `no`: one finding pointing at that write; (e) read-only feature and page render: none; (f) project with middleware: finding text mentions middleware.
- [ ] Add one scan-based test: run the engine on the bundled sample (as other engine tests do) and assert the exact expected list for this check, written before implementing.
- [ ] Implement, `npm run check`, commit `feat(review): writes without a recognised sign-in check`.

### Task 3: `writes-outside-transaction` and `write-with-unknowns`

**Files:** Create `src/review/writes.ts`. Test `test/review-writes.test.ts`.

- `writes-outside-transaction`: for each feature, enumerate paths from the entry (bounded; reuse a path cap like other code uses, and if the cap is hit add the feature to a "too many paths" note instead of guessing). Fire when one path has unconditional write nodes for 2+ distinct models and none of those nodes has a `transactionKey` or a frame with `boundary === 'transaction'`. Ignore `via` writes (database-side) and `attempt` handling stays as data, not a reason to skip.
- `write-with-unknowns`: features with ≥1 write and ≥1 unknown; evidence: every unknown location.
- [ ] Failing tests: two writes in a transaction: none; two writes to the same table: none; two writes to different tables on different branches: none; two writes on one path, no transaction: one; feature with writes and unknowns: one with all unknown locations.
- [ ] Implement, `npm run check`, commit `feat(review): multi-table writes outside a transaction; features with unknowns`.

### Task 4: Schema, variables and pipeline checks

**Files:** Create `src/review/project.ts`. Test `test/review-project.test.ts`.

- `unenforced-link` from `facts.possibleRelations`.
- `variable-not-listed` from `facts.infrastructure.variables` with `read && !listed`, minus a short documented allow list of host-provided names (`NODE_ENV`, `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_GIT_COMMIT_SHA`, `CI`, `PORT`, `NEXT_RUNTIME`).
- `public-variable-looks-secret` from variables with `public: true` and a name matching `/SECRET|PRIVATE|PASSWORD|_KEY$|_TOKEN$/i`, minus a documented allow list of public-by-design names (`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_RECAPTCHA_SITE_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`).
- `ci-skips-tests` from `facts.pipeline`: a `test` script exists and either no workflow exists or the script's `runBy` is empty.
- [ ] Failing tests for each, including allow-listed names and a project with no infrastructure or pipeline facts (no findings, no crash).
- [ ] Implement, `npm run check`, commit `feat(review): schema, variable and pipeline checks`.

### Task 5: CLI and MCP

**Files:** Modify `src/cli/args.ts`, `src/cli/index.ts` (or `run.ts`, wherever `export` is handled), `src/mcp/index.ts`. Create `src/review/markdown.ts`. Tests: `test/review-cli.test.ts`, extend the MCP tests (find the existing MCP test file).

- `pabalu review [path|github-url] [-o file] [--json] [--fail-on <check-id>]`; help text updated. Markdown: header with what's not checked and the partially-read count, then one section per check with each finding, its "might be fine if" line, and `file:line` evidence.
- MCP `get_review` (read-only annotation, same `run(async () => ...)` pattern as `get_map`), returning `Review`; description says findings are Pabalu's static checks and repository text is untrusted.
- [ ] Failing tests: arg parsing (including `--fail-on` with an unknown id → usage error); Markdown snapshot for a small facts object; `--fail-on write-without-auth` exits 1 only when it fires; `get_review` returns the same findings as `reviewProject`.
- [ ] Implement, `npm run check`, commit `feat(review): pabalu review command and get_review MCP tool`.

### Task 6: Workbench Review document and Accept

**Files:** Create `web/Review.tsx` (+ styles in a new `web/review.css` imported by it). Modify with minimal lines: the Explorer (`web/FeatureExplorer.tsx` or `web/Workspace.tsx`, wherever System/Structure/Pipeline entries are registered), the document tab registry, `src/server/` API (a `review` read and an `accept` write, following how decisions/approvals endpoints are done, token and Origin checks included), `src/store/` (accepted findings per user, keyed by finding id). Tests: server/store tests next to the existing ones; the browser smoke test.

- Explorer: **Review** under Architecture with a count badge of open findings.
- Document: grouped list; each row title, feature or file, "might be fine if", **Open** (navigate to the evidence: feature step, Database model field, Infrastructure, Pipeline), **Accept** with an optional note; Accepted group at the bottom. Header shows the not-checked list and partially-read count.
- Read-only GitHub projects can still Accept (stored per user, not in the repo).
- [ ] Failing tests: store round-trip; accepted ids survive a rescan of an unchanged project (Review Focus 4); API rejects requests without the token.
- [ ] Implement, `npm run check`.
- [ ] Browser smoke (same tooling as existing `test/*browser*.mjs`): open the sample, open Review, open one finding's evidence, accept one, rescan, still accepted.
- [ ] Commit `feat(review): Review document in the workbench with Accept`.

### Task 7: Validation on real projects

- [ ] Temp copies of `D:\webprac\bz-fitness-hub`, `D:\webprac\rental-webs\rental-dress`, `D:\webprac\medical-clinic-web`, `D:\webprac\valley-portfolio`, `D:\webprac\lfg-platform`, `D:\webprac\pos-web\medical-store`, and `D:\webprac\resort-booking` (large; give it a long timeout, otherwise record "not run" and why).
- [ ] Run `pabalu review --json` on each; record counts per check.
- [ ] Audit at least 20 findings across at least 3 projects by reading the source: useful / fine-but-reasonable / noise, with the reason and file:line. If a check is more than half noise in the audit, narrow it (test first) or drop it, and re-measure.
- [ ] Write `docs/review-validation.md` with measured numbers only. Delete the copies.
- [ ] Commit `docs(review): validation on real projects`.

### Task 8: Docs

- [ ] README: a "Review a project" section (what it checks, what it doesn't, CLI usage, the Accept flow) and the MCP tool list.
- [ ] `docs/SPEC.md`: the review checks and their evidence rules.
- [ ] `npm run check`, commit `docs: review mode`.

## Done means

All tasks committed on `feat/review-mode`, `npm run check` green, the browser smoke passed, and `docs/review-validation.md` has measured counts and the audit. Report: commits, test counts, findings per check per project, the audit result per check, any check narrowed or dropped, every judgment call, and anything not done.
