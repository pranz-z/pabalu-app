# Review mode ("structure check"): design

Status: draft for the owner's review (2026-11-28). The owner asked for this so it can be built by Codex next. Implementer: Codex, from `docs/superpowers/plans/2026-11-28-review-mode.md`.

## Intent

A senior developer has to check a website a junior or intern built for a client. Pabalu already draws what the app does to its data. Review mode adds a short, ranked list of **places worth a human look**, each with the file and line and the evidence behind it, so the senior knows where to read first.

It is a structure check, not a security scanner or a code review. Every finding comes from facts Pabalu already has (no AI, no new parsing of the app), is worded as "check this", and says when it might be fine.

## Goals

1. One deterministic function turns `ProjectFacts` into a list of findings. The same scan always gives the same list.
2. Findings appear in three places: a **Review** document in the workbench, `pabalu review` on the command line (Markdown or JSON), and an MCP tool `get_review` for the user's agent.
3. Each finding links to its evidence (feature, step, file, line) and opens it in the app.
4. A reviewer can mark a finding **Accepted** (a person looked and it's fine) with an optional note. That state is stored like other per-user approvals, outside the project.
5. Measured on real projects before release: how many findings, and how many a person judged useful versus noise.

## Non-goals

- Security scanning (injection, XSS, secrets in code, dependency CVEs). The page and CLI say so.
- Style, naming, UI, accessibility, performance or test-coverage review.
- Any AI wording or AI-written findings. (The optional AI layer may later add its own, labelled, but not in this project.)
- Changing the scanner. If a check needs a fact the scanner doesn't produce, it is left out and listed as a follow-up.
- Automatic fixes. A reviewer can turn a finding into a planned change by hand in Design, as today.

## Anti-goals (failure even if it works)

- Calling something a vulnerability or "insecure". Findings say what Pabalu saw and why it might matter.
- A finding with no evidence location.
- Noise: a check that fires on most features of a normal project. Each check needs a measured noise rate before it ships (see Validation); a check over the bar is dropped or narrowed, not shipped "for now".
- Hiding Pabalu's own blind spots: findings that depend on what Pabalu can't see (middleware, Supabase access rules, unknowns) must say so.

## The checks (v1)

Each check has an id, a title, a plain explanation, its evidence, and a "might be fine if" line.

| Id | Fires when | Evidence | Might be fine if |
|---|---|---|---|
| `write-without-auth` | A feature that a person can trigger (server action, form action, route handler) has a database write that is reachable from the entry on a path with **no recognised sign-in check** before it. Recognised: a step inside a call frame with `boundary: 'auth'` (NextAuth `auth()`, also through helpers like `requireUser`), or a Supabase auth call (`auth.getUser`, `getSession`, `getClaims`) on the path. | The write step and the entry | The route is protected by `middleware.ts` (Pabalu doesn't trace middleware; say so when the project has one), it's meant to be public (sign-up, contact form), or Supabase access rules protect the table (say so for Supabase writes). |
| `writes-outside-transaction` | One path writes to **two or more different tables**, unconditionally on that path, and none of those writes is inside a transaction group. | Each write step | The writes are independent, or a failure halfway is harmless. |
| `unenforced-link` | Each `possibleRelations` entry: a field that looks like a link the database doesn't enforce. | The field in the schema | It is meant to be loose (soft delete, polymorphic link). |
| `write-with-unknowns` | A feature has at least one write and at least one unknown. | The unknowns | Not an error by itself: it says Pabalu's picture of that feature is incomplete, so read the code. |
| `variable-not-listed` | An environment variable is read in code but not listed in `.env.example` (from `Infrastructure.variables`: `read && !listed`). Names only, never values. | Each file that reads it | It's set by the host automatically (`VERCEL_URL`, `NODE_ENV` and similar: keep a small allow list). |
| `public-variable-looks-secret` | A `NEXT_PUBLIC_` (or `public`) variable whose name contains `SECRET`, `PRIVATE`, `PASSWORD` or ends with `_KEY` / `_TOKEN`, except names known to be public by design (`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, Stripe publishable keys, etc.). | The files that read it | The key is meant to be public. |
| `ci-skips-tests` | The project has a `test` script and workflows, but no workflow step runs it; or it has a `test` script and no CI at all (`Pipeline`). | The script and workflow files | Tests run elsewhere (a different CI the pipeline view doesn't read yet). |

Order in the list: `write-without-auth`, `writes-outside-transaction`, `write-with-unknowns`, `public-variable-looks-secret`, `unenforced-link`, `variable-not-listed`, `ci-skips-tests`; within a check, by file and line.

A short header always says what review mode does not check (security scanning, logic, UI, tests) and how many features Pabalu could not fully read.

## Where it shows

- **Workbench:** a **Review** entry under Architecture in the Explorer opens a Review document tab: findings grouped by check, each row with its title, the feature or file, a "might be fine if" line, and Open (jumps to the feature step, schema field, infrastructure or pipeline view that holds the evidence). Accepted findings fold into an "Accepted" group with the note. Works in Learn and Design; read-only on GitHub repos except Accept.
- **CLI:** `pabalu review [path|github-url] [-o review.md] [--json]`. Markdown by default, grouped like the UI, with file:line links. Exit code 0 always (it's a report, not a gate); `--fail-on <check-id>` exits 1 when that check fires, for teams that want it in CI later.
- **MCP:** `get_review` returns the findings and their evidence, labelled as Pabalu's static facts (repository text stays untrusted).
- **HTML export:** includes the Review document read-only.

## Constraints

- Pure function over `ProjectFacts` plus nothing else; no new scanning, no network, no AI.
- No new dependencies.
- Accept state is stored per user outside the project with the other approvals (see `src/store/`), keyed by finding id. A finding id must be stable across rescans when the evidence doesn't move: `checkId + feature id + model/variable/field + first evidence file:line`.
- UI follows the workbench patterns (Explorer entry, document tab, inspector) and the active theme; no new colours. Findings use the existing warning ink, not the conflict ink.
- Keep UI changes in new files plus the smallest hooks in existing ones: the main Pabalu checkout has uncommitted theme work, and another branch (AI-read facts) touches the web UI too. Merge conflicts should be limited to registration lines.

## Approaches considered

| Approach | For | Against | Verdict |
|---|---|---|---|
| **Checks over existing facts, shown in UI, CLI and MCP** | Deterministic, cheap, consistent with "no AI"; reuses every view for evidence | Limited to what the scanner already knows | **Picked** |
| Add new scanner facts first (middleware tracing, input validation detection) | More accurate auth findings | Large scanner work; delays everything | Later, per check, as follow-ups |
| Ask the user's agent to review over MCP | Can reason about intent | Not deterministic; AI claims; already possible today without new code | Not this project |

## Validation (before calling it done)

1. Unit tests for each check, including the "doesn't fire" cases (auth through a helper, auth in a parent call, writes inside a transaction, conditional writes on different paths, allow-listed variables).
2. The bundled sample: the expected finding list is written before running.
3. Temp copies of the owner's projects (bz-fitness-hub, rental-dress, medical-clinic-web, valley-portfolio, lfg-platform, medical-store, resort-booking if it finishes): count findings per check, then a person-style audit of **at least 20 findings in total across at least 3 projects**, each marked useful, fine-but-reasonable, or noise, with the reason. A check whose audited findings are more than half noise is narrowed or dropped. Numbers are measured, never estimated, in `docs/review-validation.md`.
4. `npm run check` green; a browser smoke test opens the Review document, opens one finding's evidence, accepts one, and confirms it survives a rescan.

## Left to the implementer

File layout (a new `src/review/` is suggested), the exact Markdown layout, the allow lists' first contents (kept short and documented), and how the Review document reuses existing list components.
