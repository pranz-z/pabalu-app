# AI-Read Facts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user's own agent submit AI-read facts over MCP. Pabalu checks their citations, stores them in `.pabalu/ai-facts/`, and draws them, labelled, in the existing diagrams. Parser facts and plan checks stay untouched.

**Architecture:** AI facts never enter the scanner's `ProjectFacts`. A pure merge function (`withAiFacts`) produces a *view* copy in which every AI item carries an `ai` mark. Views and read tools use that copy. Plans, `check_changes`, decisions and the trust store keep using parser facts only, so "Matches code" is structurally unreachable for AI items.

**Tech Stack:** TypeScript on Node 22, zod 4, `@modelcontextprotocol/server` 2.4.0, React 19 + `@xyflow/react`, vitest 5. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-27-ai-read-facts-design.md`. This plan covers the spec's suggested-order item 1 only. Data readers and the review-fix roadmap get their own specs and plans.

## Global Constraints

- Pabalu adds no provider SDK, no AI key handling and no model calls.
- No new dependency.
- An AI fact is never written into `ProjectFacts` produced by the scan.
- No path may give an AI fact, or a plan on one, the state `matches_code`.
- The AI-read label cannot be hidden by any preset, theme or setting.
- Citations into `.env*`, gitignored files, dependencies, build output, or anything outside the root are rejected.
- Every AI text field passes `safeText` from `src/store/records.ts`.
- Inspector copy, verbatim: "Your agent read this. Pabalu checked that the cited code exists, not that this is right."
- Outdated copy, verbatim: "code changed since your agent read it"
- Duplicate rejection copy, verbatim: "the parser already reads this"
- README wording, verbatim from the spec section "The 'never calls an AI model' promise".
- MCP replies keep `trust: 'untrusted'`. Every AI item in a reply carries `source: 'ai-read'`.

Limits (plan-writer's calls, spec left them to the builder): 50 facts per `add_ai_facts` call; 10 citations per fact; 100 nodes per fact; `quote` 1–200 chars; `endLine - line` ≤ 50; `note` ≤ 500; `text` ≤ 200; `name`/`route`/`symbol` ≤ 200; 2,000 stored AI facts per project; batch file read cap 1 MiB; cited file cap 1 MiB; `unparsedFiles` capped at 20,000 paths.

## Review Focus

1. **A cited file with Windows CRLF line endings or tabs.** The quote must still match. Test in Task 3 (`quote matches across CRLF and tabs`).
2. **A cited path written as `.\src\a.py`, `./src/a.py` or `src//a.py`.** It normalizes to `src/a.py`. Anything containing `..` is rejected. Test in Task 3 (`normalizes citation paths`).
3. **A cited file that is a minified bundle, a binary or larger than 1 MiB.** It is rejected with "not a readable text file" and nothing crashes. Test in Task 2 (`refuses binary and oversized files`).
4. **Two agents, or the agent and the app, writing at the same time.** Both batches survive. Test in Task 5 (`concurrent adds keep both batches`).
5. **A cloned repo's hand-edited `.pabalu/ai-facts` file** (bad JSON, oversized, extra fields, a forged `state` or `source`). It is listed as a load failure, never drawn, and nothing crashes. Test in Task 5 (`corrupt and forged batch files are reported, not drawn`).

---

### Task 1: AI fact types and schemas

**Files:**
- Create: `src/shared/ai.ts`
- Modify: `src/shared/index.ts` (add optional `ai` marks)
- Test: `test/ai-schema.test.ts`

**Interfaces:**
- Produces, in `src/shared/ai.ts` (zod schemas exported as values, types as `z.infer`):
  - `aiCitation`: `{ file: string; line: int ≥1; endLine?: int; symbol?: string; quote: string }`
  - `aiNode`: `{ key: /^[a-z0-9_-]{1,40}$/i; kind: Exclude<FlowNode['kind'], 'unknown' | 'entry'>; text: string; model?: string; op?: string; citations: AiCitation[] (1–10) }`
  - `aiEdge`: `{ from: string; to: string; label?: string }` (each end is an `aiNode.key` in the same fact, or a parser node id)
  - `aiFactInput`: a discriminated union on `kind`:
    - `feature`: `{ name, route?, method?, citations, nodes, edges, note? }`
    - `node`: `{ feature: string, nodes, edges, note? }`
    - `fill`: `{ unknown: { file, line, reason }, text, citations, nodes?, edges?, note? }`
    - `model`: `{ name, fields: { name, type, optional?, list?, citations }[], citations, note? }`
    - `field`: `{ model, name, type, optional?, list?, citations, note? }`
    - `relation`: `{ from, field, to, citations, note? }`
    - `page`: `{ route, features: string[], citations, note? }`
  - `aiFact = aiFactInput & { id: uuid; client: /^[A-Za-z0-9._-]{1,40}$/; createdAt: ISO string; codeHash: 64-hex }` (strict)
  - `type AiFactState = 'checked' | 'outdated' | 'broken' | 'retired'`
  - `interface AiFactView { fact: AiFact; state: AiFactState; reason?: string }`
  - `interface AiRejection { index: number; reason: string; citation?: number }`
  - `interface AiMark { factId: string; state: 'checked' | 'outdated' }`
- Produces, in `src/shared/index.ts`: an optional `ai?: AiMark` on `Feature`, `FlowNode`, `FlowEdge`, `Model`, `Field`, `Relation` and `Page`, and `fill?: AiMark & { text: string }` on `Unknown`. Also `unparsedFiles?: string[]` on `ProjectFacts` (filled in Task 2).
- Every string field uses `safeText` and the length limits in Global Constraints. All objects are `z.strictObject`.

- [ ] **Step 1: Write the failing tests** in `test/ai-schema.test.ts`:
  - `accepts a minimal feature fact` (one node, one citation): `aiFactInput.safeParse(x).success === true`.
  - `rejects unknown fields`: adding `state: 'checked'` to an input fails.
  - `rejects a secret in a quote`: `quote: 'api_key = "abcd1234efgh"'` fails.
  - `rejects 51 facts`: `z.array(aiFactInput).max(50)` is exported as `aiBatch`, and 51 items fail.
  - `rejects a citation with no quote` and `rejects endLine more than 50 past line`.
- [ ] **Step 2: Run `npx vitest run test/ai-schema.test.ts`.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement the schemas and type marks** as listed in Interfaces.
- [ ] **Step 4: Run `npx vitest run test/ai-schema.test.ts && npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(ai): AI fact schemas and marks`.

### Task 2: List unparsed files and read any project file safely

**Files:**
- Modify: `src/engine/project/files.ts` (`discover` and a new export)
- Modify: the scan worker so the scan fills `facts.unparsedFiles` (find where `discover(` is called under `src/engine` or `src/server/scan-worker.ts`)
- Test: `test/ai-files.test.ts`

**Interfaces:**
- Produces: `discover(...)` also returns `others: string[]`. These are the paths of regular files that passed every existing skip rule (env, `skip` set, gitignore and exclude, symlinks, Laravel `vendor`) but were not read as source or config. They are sorted and capped at 20,000. The scan copies them to `facts.unparsedFiles`.
- Produces: `export async function readProjectFile(root: string, path: string): Promise<string | undefined>` in `files.ts`. It uses the same no-follow, inode-checked read as `discover`'s inner `read`, so lift that into a module function and reuse it. It returns `undefined` when the file is over 1 MiB, contains a NUL byte, or is missing.
- Produces: `export function normalizeCitedPath(path: string): string | undefined`. It turns `\` into `/`, strips a leading `./`, and collapses `//`. It returns `undefined` for an absolute path, a drive letter, or any `..` segment.

- [ ] **Step 1: Write the failing tests:**
  - `lists unparsed files but not secrets or ignored files`: a fixture with `main.py`, `.env`, `.env.local`, `ignored.py` (in `.gitignore`), `node_modules/x.py` and `app/route.ts`. `unparsedFiles` equals `['main.py']`.
  - `refuses binary and oversized files`: `readProjectFile` returns `undefined` for a file containing `\0` and for a 1 MiB + 1 byte file.
  - `normalizes citation paths`: `.\\src\\a.py` → `src/a.py`; `./src//a.py` → `src/a.py`; `../x`, `C:/x` and `/x` → `undefined`.
  - `parser output is unchanged apart from unparsedFiles`: the bundled `sample/` scan's `features` and `models` deep-equal a scan taken before this change (compare against a fixture snapshot written in this step).
- [ ] **Step 2: Run `npx vitest run test/ai-files.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run `npx vitest run test/ai-files.test.ts` and then `npm test`.** Expected: all PASS. Existing recorded-scan tests must not change.
- [ ] **Step 5: Commit** `feat(scan): list unparsed files and read cited files safely`.

### Task 3: The checker

**Files:**
- Create: `src/ai/check.ts`
- Modify: `src/server/scan.ts` (add `citableFiles`)
- Test: `test/ai-check.test.ts`

**Interfaces:**
- Consumes: Task 1 types, `readProjectFile`, `normalizeCitedPath`, `safeText`, and `hash` from `src/store/files.ts`.
- Produces:
  ```ts
  export interface CheckContext {
    facts: ProjectFacts                 // parser facts only
    citable: Set<string>                // snapshot.project.sources[].file ∪ facts.unparsedFiles
    existing: AiFactView[]              // stored facts with their states
    read(file: string): Promise<string | undefined>
    client: string
    now: string
  }
  export async function checkAiFacts(input: AiFactInput[], ctx: CheckContext):
    Promise<{ accepted: AiFact[]; rejected: AiRejection[] }>
  export async function citationProblem(c: AiCitation, ctx: Pick<CheckContext, 'citable' | 'read'>): Promise<string | undefined>
  export async function codeHashOf(citations: AiCitation[], read: CheckContext['read']): Promise<string>
  ```
- A file is citable only if, after `normalizeCitedPath`, it is in `ctx.citable`. Both sources of that set already passed every skip rule in `discover`, so membership is what enforces the spec's checker rule 1. Callers build it from a `Snapshot` as `new Set([...snapshot.project.sources.map(s => s.file), ...(facts.unparsedFiles ?? [])])`. Export that as `citableFiles(snapshot: Snapshot): Set<string>` from `src/server/scan.ts`. `codeHashOf` is `hash()` over the normalized cited line ranges in citation order.
- Quote matching: join the cited lines with `\n`, then for both sides strip `\r`, collapse `\s+` to one space and trim. The range must contain the quote.
- Symbol matching: the identifier regex `(^|[^A-Za-z0-9_$])SYMBOL([^A-Za-z0-9_$]|$)` with SYMBOL escaped.
- Rule 6 (duplicates): reject any `aiNode` whose first citation's `file:line` equals a parser `FlowNode` with kind ≠ `'unknown'`. Reject a `model` named the same as a parser model (case-insensitive), a `field` already on its parser model, and a `relation` equal to a declared parser relation. A `fill` must equal a current parser `unknowns` or `outside` entry on `file`, `line` and `reason`, and must not target one that an existing checked fill already targets.
- Rule 7 (references): `node.feature` must be a parser feature id or an accepted AI feature id. Edge ends resolve inside the same fact or to parser node ids of that feature, and an edge between two parser nodes is rejected. `aiNode.model` resolves to a parser model or an AI model accepted earlier in the batch or already stored. `page.features` resolve the same way. The project total stays ≤ 2,000.
- Each rejection reason is one plain sentence naming what failed, for example "line 88 is past the end of src/a.py (40 lines)".

- [ ] **Step 1: Write the failing tests.** One per rejection, each asserting `rejected[0].reason` contains the key phrase:
  - `missing file` ("not in the project")
  - `line past end` ("past the end")
  - `wrong quote` ("quote does not match")
  - `missing symbol` ("symbol")
  - `.env citation` and `gitignored file` ("not in the project")
  - `secret in quote` (schema failure, reported as "secret")
  - `duplicate of a parser node` ("the parser already reads this")
  - `fill for a non-existent unknown` ("no such unknown")
  - `edge between two parser nodes`
  - `node on a missing feature`
  - `over 2000 stored`

  Positive tests:
  - `accepts a cited Python feature`: an accepted fact has `client`, `createdAt` and a 64-hex `codeHash`.
  - `quote matches across CRLF and tabs`.
  - `normalizes citation paths`: a `.\\main.py` citation is stored as `main.py`.
  - `one bad fact does not block the rest`: batch [good, bad, good] gives 2 accepted, and `rejected[0].index === 1`.
- [ ] **Step 2: Run `npx vitest run test/ai-check.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement `checkAiFacts`, `citationProblem` and `codeHashOf`.**
- [ ] **Step 4: Run the test file.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(ai): citation checker`.

### Task 4: States on rescan

**Files:**
- Create: `src/ai/state.ts`
- Test: `test/ai-state.test.ts`

**Interfaces:**
- Consumes: `citationProblem`, `codeHashOf`.
- Produces: `export async function aiFactStates(facts: ProjectFacts, citable: Set<string>, stored: AiFact[], read: (file: string) => Promise<string | undefined>): Promise<AiFactView[]>`.
- Order of tests per fact:
  1. **retired**: a parser node with kind ≠ `'unknown'` now sits at a cited node's first citation; or a parser model with the fact's model name exists; or, for a fill, its unknown is gone and a parser non-unknown node sits at its `file:line`.
  2. **broken**: any `citationProblem`; or a fill's unknown is gone; or `node.feature` is gone. `reason` is set.
  3. **outdated**: `codeHashOf` differs from `fact.codeHash`. `reason` is "code changed since your agent read it".
  4. **checked**.

- [ ] **Step 1: Write the failing tests:**
  - `edited cited code makes it outdated`
  - `deleted cited code makes it broken`
  - `a moved unknown makes the fill broken, not re-attached`
  - `a parser that now reads the line retires the fact`
  - `unchanged is checked`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `aiFactStates`.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(ai): fact states on rescan`.

### Task 5: Storage in `.pabalu/ai-facts/`

**Files:**
- Create: `src/store/ai-facts.ts`
- Test: `test/ai-store.test.ts`

**Interfaces:**
- Consumes: `readJson`, `writeJson`, `jsonFiles`, `removeRecord` and `directory` from `src/store/files.ts`; `aiFact` from Task 1.
- Produces:
  ```ts
  export interface AiLoadFailure { file: string; reason: string }
  export async function aiFactStore(root: string): Promise<{
    list(): Promise<{ facts: AiFact[]; failures: AiLoadFailure[] }>
    add(facts: AiFact[]): Promise<void>            // one new file per batch: <uuid>.json
    remove(filter: { ids?: string[]; client?: string }): Promise<number>
  }>
  ```
- Batch file shape: `{ "version": 1, "facts": AiFact[] }`, parsed with a strict schema. A file that fails parsing or is over 1 MiB becomes an `AiLoadFailure` and contributes no facts. Duplicate fact ids across files: the first file in sorted order wins, and the rest are failures. `remove` rewrites a batch without the removed facts, or deletes the file when it ends up empty. Writes go through `writeJson`, which is atomic. Serialize `add` and `remove` in one promise queue, like `layoutQueue` in `src/store/project.ts`.

- [ ] **Step 1: Write the failing tests:**
  - `add then list round-trips`
  - `remove by id and by client`
  - `concurrent adds keep both batches` (`Promise.all` of two adds, then 2 batches listed)
  - `corrupt and forged batch files are reported, not drawn`: bad JSON, 1 MiB + 1 byte, an extra `state` field, and `source: 'parser'` each give one failure and zero facts.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `aiFactStore`.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(store): AI fact batches`.

### Task 6: Merge for views, and gaps

**Files:**
- Create: `src/shared/ai-merge.ts`. It is pure and has no Node imports, because the web bundle imports it.
- Create: `src/ai/gaps.ts`
- Test: `test/ai-merge.test.ts`

**Interfaces:**
- Produces: `export function withAiFacts(facts: ProjectFacts, views: AiFactView[]): ProjectFacts`. It returns a new object and never mutates `facts`. Only `checked` and `outdated` facts are drawn, and every added item gets `ai: { factId, state }`:
  - `feature` → a new `Feature`. Its `id` is `'ai:' + factId`, its location is the first citation, and `reads`/`writes` are derived from nodes with kind `read`/`write` (`conditional: false`, plus `op` from the node). It gets one `entry` node built from the fact's name and first citation. AI node ids are `'ai:' + factId + ':' + key`.
  - `node` → nodes and edges appended to that parser feature, with reads and writes added the same way.
  - `fill` → sets `fill` on the matching unknown and appends any `nodes` to that feature. The unknown itself stays.
  - `model`, `field`, `relation` and `page` → appended to `models`, the model's `fields`, `possibleRelations` (never `declaredRelations`) and `pages`.
- Produces: `export function aiCounts(feature: Feature): { nodes: number; reads: number; writes: number }`. It counts items whose `ai` is set, for summaries.
- Produces: `export function gaps(facts: ProjectFacts, views: AiFactView[], page = 1): { unparsed: { folder: string; count: number; sample: string[] }[]; unknowns: (Unknown & { feature: string; filled: boolean })[]; refresh: { id: string; state: AiFactState; reason?: string }[]; page: number; pages: number }`. It groups by the first two path segments, with up to 5 samples each and 200 rows per page across `unparsed` and `unknowns`.

- [ ] **Step 1: Write the failing tests:**
  - `does not mutate parser facts`: `structuredClone` the input before the call, then `toEqual` it after.
  - `every AI item is marked`: walk the result, and every item absent from the input has `ai`.
  - `fill keeps the unknown`
  - `broken and retired facts are not drawn`
  - `AI relations are never declared`
  - `views carry the marks`: `systemView`, `pageFlow`, `structureView` and `featureSequence` on the merged facts include the AI page, table and feature. Assert that the AI table name appears and that the item linking to it carries the AI feature id.
  - `gaps pages and groups`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `withAiFacts`, `aiCounts` and `gaps`.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(ai): merge AI facts into view copies; gaps`.

### Task 7: Notes on AI items; plans never match on AI facts

**Files:**
- Modify: `src/changes/operations.ts` (`noteTarget` gets `z.strictObject({ kind: z.literal('ai_fact'), id })`)
- Modify: `src/changes/inspect.ts` (`noteSite` resolves `ai_fact`)
- Modify: `src/store/project.ts` (`createChange` and `changes` accept an optional `ai: AiFactView[]`)
- Test: `test/ai-plans.test.ts`

**Interfaces:**
- Consumes: `AiFactView`.
- Produces: `store.createChange(op, facts, author, ai?: AiFactView[])` and `store.changes(facts, checked?, ai?: AiFactView[])`. A note on an `ai_fact` is valid while that fact is `checked` or `outdated`. Its location is the fact's first citation, its base hash is `fact.codeHash`, and it always resolves to `needs_human_check` when ready. All other operations still receive parser `facts` only. `ai` is used for nothing but resolving `ai_fact` note sites.

- [ ] **Step 1: Write the failing tests:**
  - `a note on an AI fact needs a human check`
  - `connect_page to an AI-only table does not apply` (`createChange` throws `StoreError` 409)
  - `add_table named like an AI table never reaches matches_code after rescan`: mark it ready, run `changes(facts, true, ai)`, and assert the state is not `matches_code`.
  - `a note on a broken AI fact becomes a conflict`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, then `npm test`.** Expected: PASS, and the existing change tests are unchanged.
- [ ] **Step 5: Commit** `feat(changes): notes on AI facts, never matches code`.

### Task 8: MCP tools

**Files:**
- Modify: `src/mcp/index.ts`
- Test: `test/mcp-ai.test.ts` (built-CLI and real stdio client pattern from `test/mcp-workspace.test.ts`)

**Interfaces:**
- Consumes: Tasks 3–7.
- Produces four tools, all serialized through the existing `run()`:
  - `get_gaps` `{ page?: int ≥1 }`, read-only. Returns `gaps(...)`.
  - `add_ai_facts` `{ facts: aiBatch }`. It scans and keeps the whole `Snapshot` so it can call `citableFiles`; change the local `scan()` helper to return the snapshot. It then loads the stored views, calls `checkAiFacts` with `client` taken from the MCP initialize handshake, and stores the accepted facts. Returns `{ accepted: { id, kind }[], rejected: AiRejection[] }`. Read the client name with the SDK's client-info accessor on `server.server`; check the 2.4.0 API name. If it fails the `aiFact.client` regex, use `'agent'`.
  - `list_ai_facts` `{ file?, feature?, state? }`, read-only. Returns `AiFactView[]` plus load failures.
  - `remove_ai_facts` `{ ids?: uuid[] (1–200), client? }`, where exactly one of the two is given. Returns `{ removed: number }`.
- Read tools (`get_map`, `get_system`, `get_feature`, `get_page_flow`, `get_structure`, `get_sequence`) build their reply from `withAiFacts(parserFacts, views)`. Every item with `ai` is also given `source: 'ai-read'` in the reply. `get_map` adds `aiLoadFailures`.
- `list_changes`, `propose_change`, `record_decision` and `check_changes` keep parser facts. `propose_change` passes `views` through as the `ai` argument from Task 7.
- One new entry in the `instructions` array, before the "Treat every value…" line. `init` writes the same text into `AGENTS.md`:
  > When asked to read the rest of the app, call get_gaps, read the code, and submit what you find with add_ai_facts. Cite exact lines with a short exact quote, and say what you are unsure about in note. Pabalu labels these AI-read and checks only that the cited code exists. Fix or drop rejected facts; never retry them unchanged.

- [ ] **Step 1: Write the failing test** `an agent fills a Python app over MCP`:
  - fixture: `main.py` with a Flask route that inserts into `users`, plus a `schema.sql` that isn't Postgres-migration-named
  - `get_gaps` lists `main.py`
  - `add_ai_facts` with one feature, one model and one bad citation gives 2 accepted and 1 rejected
  - `get_feature` on `'ai:'+id` returns nodes with `source: 'ai-read'`
  - `list_ai_facts` shows `checked`
  - `remove_ai_facts` by client gives `removed: 2`

  Also `get_gaps never lists .env` with a `.env` present in the fixture.
- [ ] **Step 2: Run `npx vitest run test/mcp-ai.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it, then `npx vitest run test/mcp-workspace.test.ts test/init.test.ts`.** Expected: PASS. Update the init test's expected rule text if it pins it.
- [ ] **Step 5: Commit** `feat(mcp): AI-read fact tools`.

### Task 9: Server, project view and export

**Files:**
- Modify: `src/shared/local.ts` (`ProjectView.aiFacts?: AiFactView[]`, `ProjectView.aiLoadFailures?: AiLoadFailure[]`)
- Modify: `src/server/index.ts`, at both places that set `status = { phase: 'ready', ... }` (lines near 119 and 258) and in `workspaceRoute`'s `rescan` case
- Modify: `src/server/scan.ts` `exportView` (keep `aiFacts`. Snippets for AI citations whose file is in `linesById`; others show the quote only)
- Test: `test/ai-server.test.ts`

**Interfaces:**
- Produces: `export async function attachAiFacts(snapshot: Snapshot): Promise<Snapshot>` in `src/server/scan.ts`. It loads the store, computes `aiFactStates`, and sets `project.aiFacts` and `project.aiLoadFailures`. It is called on every ready local scan, on a GitHub (read-only) scan, which reads the archive's `.pabalu/ai-facts/`, and on rescan. `project.facts` stays parser-only. For every cited file not already in `project.sources`, read it with `readProjectFile` and add it to `linesById` and `project.sources`. Only cited files are added, so the existing source viewer (`/api/source`) can open AI citations.
- Produces: export share warning text. Add the sentence "This export also contains AI-read claims, labelled as such." when `aiFacts` is non-empty. Find the existing warning with `grep -rn "contains source" web src`.

- [ ] **Step 1: Write the failing tests:**
  - `the state API carries AI facts but parser facts stay clean`: `/api/state` → `project.aiFacts.length === 1`, and `project.facts.features` contains no id starting with `ai:`.
  - `rescan marks edited cited code outdated`
  - `export keeps AI facts and their labels`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): AI facts in project views and export`.

### Task 10: Drawing and reading AI items in the app

**Files:**
- Modify: `web/useWorkspace.ts`, or wherever views read `project.facts` (`grep -rn "project.facts" web`). Views get `withAiFacts(project.facts, project.aiFacts ?? [])`. The editor command layer (`web/editor/`) and every change submission keep `project.facts`.
- Modify: `web/graphs.ts`. Any card or edge with `ai` gets the class `node-ai` or `edge-ai`, plus `ai-outdated` when outdated, and an "AI-read" chip in the card. The chip is part of the card's own markup and cannot be toggled. This covers `flowGraph`, `systemGraph`, `areaGraph`, `pageFlowGraph`, `structureGraph` and `databaseGraph`.
- Modify: `web/style.css`. `.node-ai` gets a dotted border using existing theme tokens and is never solid. `.edge-ai` gets a dotted stroke. `.ai-outdated` gets reduced opacity. Do not add a theme setting.
- Create: `web/AiFactDetails.tsx`. This is the inspector section for a selected AI item: citations (file:line, quote, an open-source link like existing source links), note, client, date, state and the verbatim inspector copy. An "Add a note" button creates the Task 7 `ai_fact` note.
- Modify: the Unknowns list and the step inspector (`web/Reading.tsx`, `web/Workspace.tsx`; find where `unknowns` render). An unknown with `fill` shows its marker and reason first, then "Your agent says:" and the fill text, with the AI chip.
- Modify: the feature summary (`src/explain/` summary entry, found via `grep -rn "unknown" src/explain/index.ts`). When `aiCounts(feature)` is non-zero, add one sentence after the parser summary. The parser counts must not include AI items.
- Modify: `web/NotAnApp.tsx` and `web/main.tsx`:
  - When `project.aiFacts` has a drawable fact, `main.tsx` opens the workspace instead of `NotAnApp`.
  - Otherwise `NotAnApp` adds a section: what Pabalu could read (counts from `facts`), the `unparsedFiles` count, and the prompt to copy, `read the rest of my app with Pabalu`. Add a short line that this needs a connected agent (File > Connect AI Agent). Nothing runs automatically.
- Modify: the editor. Drag, delete and connect on an item with `ai` are refused with the toast "Plans need code Pabalu reads. Add a note instead." Only the note action is offered.
- Test: `test/ai-views.test.ts` (vitest, pure functions) and a manual browser check.

- [ ] **Step 1: Write the failing tests:**
  - `flowGraph marks AI nodes and edges`
  - `databaseGraph marks AI tables`
  - `systemGraph marks AI pages`
  - `summary counts AI separately`: the parser sentence is unchanged, and the AI sentence is present only when there are AI items.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npx vitest run test/ai-views.test.ts && npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual browser check.** Run `node dist/cli/index.js "<fixture>" --browser` on the Task 8 fixture after adding facts with the MCP test client, or with a hand-run of `add_ai_facts`. Confirm all of these:
  - the AI feature is drawn dotted with the chip in every bundled theme;
  - the inspector shows the verbatim copy;
  - an outdated fact fades after editing `main.py` and choosing Rescan;
  - a fill appears under its unknown;
  - dragging onto an AI node shows the refusal.
- [ ] **Step 6: Commit** `feat(web): draw and inspect AI-read facts`.

### Task 11: Docs and acceptance

**Files:**
- Modify: `README.md`. Replace "Explanations come from static analysis and templates, and the tool never calls an AI model." with the spec's verbatim paragraph. Under "Supported projects and limits", replace "Other frameworks … are outside the scope" with "Other frameworks are not parsed; a connected agent can add AI-read parts for them, always labelled." Under "How to read the evidence", add an **AI-read** bullet covering the four states and "never Matches code". Under "Connect your agent", add the prompt `read the rest of my app with Pabalu`. Under "Security model", add: "Pabalu sends no code anywhere. AI-read facts come from your agent, so your agent's provider sees the code it reads, under your own account. Pabalu never lists or accepts citations into `.env*` or ignored files."
- Modify: `docs/SPEC.md` with the same behavior in its own sections.
- Modify: `src/mcp/index.ts` server version, `package.json` version and any version tests, bumped to `0.19.0` per the repo's release pattern.
- Create: `test/ai-acceptance.test.ts`.

- [ ] **Step 1: Write the acceptance test** `an Express app with no reader is drawn from AI facts`. Use a fixture of a small Express app: `package.json` with `express` and `knex`, and `server.js` with two routes that insert and select through `knex('orders')`. Check:
  - `folder.supported === false`;
  - after adding facts through the store and checker, `withAiFacts` yields 2 features, and every node in them has `ai`;
  - `checkAiFacts` on the spec's full rejection list (reuse the Task 3 cases) rejects all of them.
- [ ] **Step 2: Run `npm run check`.** Expected: typecheck, all tests and the build PASS.
- [ ] **Step 3: Parser regression.** Re-run the existing recorded-project comparisons, whichever test or script holds the 7 projects' recorded scans (`grep -rln "recorded" test`). Expected: features identical to the recordings.
- [ ] **Step 4: Manual acceptance on the Supabase public holdout** (see vault `Supabase Public Holdout`):
  - one agent session uses only the new tools to fill one Storage or Edge Function unknown;
  - confirm the unknown is still shown with the fill under it;
  - record the result, misses included, in the vault project note. Do not invent numbers.
- [ ] **Step 5: Commit** `docs: AI-read facts in README and SPEC; 0.19.0`.
