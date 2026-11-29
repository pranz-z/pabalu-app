# AI-read facts over MCP, more data readers, and fixes from the review: design

Date: 2026-11-27. Status: approved by the owner on 2026-11-27.

## Why

Pabalu's parsers read Next.js App Router and part of Laravel. Most other stacks
get nothing, or a screen of unknowns. The owner wants Pabalu to **draw any
stack**. Their reason for doing it over MCP: the agent session that built the
app (Claude Code, Codex) already knows the codebase. A second AI reader inside
Pabalu would read it all again, cold, and the user would pay for it twice.

Separately, the owner wants Pabalu to support **many more databases** with
parsers, not AI, because database access (a schema plus a small set of calls) is
easier to read with an algorithm than whole stacks are.

A candid review with the owner also listed weaknesses. The fixes for those are
recorded at the end as a roadmap. Each one gets its own spec before it is built.

## What the owner decided

- **Approach (b), MCP only.** The user's own agent writes **AI-read facts**
  through new MCP tools. Pabalu checks them, stores them and draws them with the
  existing diagrams. Pabalu adds no provider SDKs, holds no AI keys and makes no
  model calls.
- **No chat in Pabalu.** The agent is the chat, and it answers from Pabalu's
  tools.
- **AI facts may do two things.** They may draw code Pabalu cannot parse at all,
  **and** fill unknowns inside supported projects (for example a Supabase
  Storage call). The parser's unknown stays visible underneath.
- **Data readers in this order:** Drizzle, Firestore, Mongoose/MongoDB, plain SQL
  migrations for MySQL and SQLite, then TypeORM, Sequelize, Knex and Kysely as
  demand appears. Prisma on MySQL, SQLite and SQL Server gets test fixtures.

Everything else below is Claude's call and can be changed.

## Goals

1. A project in any stack can be drawn in Pabalu's diagrams, once the user's
   agent has read it, with every AI-drawn part labelled.
2. Unknowns in supported projects can carry an AI-read explanation, without the
   unknown disappearing.
3. Pabalu itself still sends no code anywhere and calls no model.
4. Every AI fact cites real code, and Pabalu rejects any fact whose citation does
   not check out.
5. Parser facts always win. As readers grow, AI facts for that code retire on
   their own.

## Non-goals

- Chat, provider SDKs, AI keys or a BYOK mode (see Approaches).
- Pabalu judging whether an AI fact is *true*. It checks only that the cited
  code exists and says what was quoted.
- AI facts in the Infrastructure and Pipeline views. Those read config files and
  are already independent of the stack.
- A person "confirming" an AI fact (v1). Facts can only be refreshed or removed.
- Editing the scanned project, as before.

## Anti-goals (failure even if it works)

- An AI fact that looks like a parser fact anywhere: diagram, inspector, export
  or MCP reply.
- An AI fact, or a plan built on one, ever reaching **Matches code**.
- A citation to a file, line or symbol that does not exist being stored.
- Pabalu reading or quoting `.env*`, ignored files or anything outside the root
  because an agent asked it to.
- An AI fact silently replacing or hiding a parser fact or an unknown.

## Approaches

| Approach | For | Against | Verdict |
|---|---|---|---|
| (a) BYOK in-app AI: provider SDKs, keys in the OS keychain (`@napi-rs/keyring`, already used for GitHub), an AI fallback reader, an in-app chat | Works without an agent | Breaks "never calls a model" and the "not a wrapper around a big AI" decision. Pabalu itself would send code to a third party. It reads the codebase cold, so the user pays twice. Several SDKs to maintain | Rejected for now. It would need its own decision |
| (b) MCP only: the user's agent submits AI-read facts through checking tools | No keys, no provider code, works on subscriptions, reuses the session that already knows the code, Pabalu sends nothing | Needs an agent. Facts are only as fresh as the agent's last run | **Picked** |
| (c) Hybrid: (b) now, (a) later | Widest reach | Carries all of (a)'s costs, later | Not planned. (b)'s format would let a BYOK reader plug in if the owner ever decides to |

Within (b), the agent submits facts **through tools that check them**, not by
writing JSON into `.pabalu/` directly, so nothing unchecked is stored. A
hand-written or edited file in `.pabalu/ai-facts/` is re-checked on load the same
way, and failures are listed rather than drawn.

## Four layers

The approved design has three layers (Code, Decisions, Plan) that never mix.
This adds a fourth.

| Layer | Holds | Written by | Looks like |
|---|---|---|---|
| Code | What exists | Parser only | Solid |
| **AI-read** | What the agent says exists, with checked citations | The user's agent, over MCP | Dotted outline, **AI-read** chip, never solid |
| Decisions | Why | Agent or human, always labelled | Note badge |
| Plan | What should change | Human, or agent as a proposal | Dashed |

The Code layer stays parser-only. An AI fact is never written into
`ProjectFacts`. It lives beside it and is merged only at render time, keeping
its label.

## What an AI fact is

The same shapes the parsers emit (see `src/shared/index.ts`), wrapped with
provenance:

- **kinds:** `feature` (with `nodes` and `edges`), `node` (added to an existing
  feature), `fill` (attached to one parser unknown), `model`, `field`,
  `relation`, `page`.
- **every fact has:** `id` (assigned by Pabalu), `citations`, `note` (optional:
  what the agent is unsure about), `client` (the MCP client name from the
  handshake, e.g. "claude-code"), `createdAt`, `codeHash` (hash of the cited
  ranges at the time of the check).
- **a citation is** `{ file, line, endLine?, symbol?, quote }`. `quote` is
  required: a short excerpt (at most 200 characters) of the cited code.
- **a fill names** the parser unknown it explains by its `file:line` and reason,
  and carries the steps or effect the agent says happen there, such as
  "uploads to bucket `avatars`".
- **AI edges** may connect AI nodes to each other, and an AI node to a parser
  node. They may not connect two parser nodes.

## The checker

Runs in `add_ai_facts`, on load, and on every rescan. A fact is rejected, with a
reason per citation, if any of these fail:

1. The file is inside the project root, not `.env*`, not gitignored, not in
   dependencies or build output, and not reached through a link outside the root.
   These are the scanner's own skip rules, reused.
2. The line (and `endLine`) is within the file.
3. `quote` matches the source in the cited range after normalizing whitespace.
4. `symbol`, if given, appears as an identifier in the cited range.
5. No text field (quote, note, labels) matches the secret pattern in
   `src/store/records.ts`. No control characters. Length limits on every field.
6. The fact does not duplicate the parser. A node citing a line where the parser
   already has a resolved node is rejected ("the parser already reads this").
   A `fill` must name a real current unknown.
7. Model, table and edge references point at things that exist: parser facts or
   AI facts accepted in the same call or earlier.

Accepted facts are stored. Rejected ones are returned to the agent with reasons
so it can retry, and are never stored or drawn.

**What this proves and doesn't:** the cited code exists and says what was
quoted. It does not prove the arrow is right. That is why the AI-read label can
never be turned off, and why no state above "checked citations" exists.

## States of an AI fact

| State | When | Looks like |
|---|---|---|
| Checked citations | Accepted, and the cited code is unchanged | Dotted, AI-read chip |
| Outdated | A rescan finds the cited ranges' hash changed | Faded, "code changed since your agent read it" |
| Broken | A rescan finds a citation fails the checker (file gone, quote gone) | Not drawn. Listed under Unknowns with the reason |
| Retired | A parser now reads that code (for example, a new reader shipped) | Not drawn. Kept in the file, counted in a "replaced by the parser" note |

There is no Confirmed and no Matches code. A plan anchored to an AI node can be
drafted. Its best possible state is **Needs human check**.

## MCP tools

| Tool | Does |
|---|---|
| `get_gaps` | What the parser did not read: unsupported files and folders (grouped, paged), current unknowns with their `file:line` and reason, and existing AI facts that are Outdated or Broken. This is the agent's to-do list |
| `add_ai_facts` | Submit up to N facts in one call. Returns accepted ids and rejected items with reasons |
| `list_ai_facts` | AI facts with state, filtered by file, feature or state |
| `remove_ai_facts` | Remove AI facts by id, or all from one client. Cannot touch parser facts, decisions or plans |

Existing read tools (`get_map`, `get_feature`, `get_system` and the rest) include
AI facts in their replies with `source: "ai-read"` on each item, so the agent
never mistakes its own earlier claim for a parser fact. All of this is labelled
`trust: untrusted`, as today.

`init` adds to the `AGENTS.md` rule: when the user asks to "read the rest of my
app", call `get_gaps`, read the code, submit with `add_ai_facts`, cite exact lines
and quotes, and state uncertainty in `note`.

## In the app

- **No reader for this project:** instead of an empty canvas, a screen that says
  what Pabalu could and could not read, and gives the exact prompt to paste into
  the agent ("read the rest of my app with Pabalu"). It never auto-runs anything.
- **Diagrams that draw AI facts:** System, page data flow, Structure, feature
  steps, Sequence and Database. Every AI item has the dotted look and the chip in
  every theme, and the setting that hides it does not exist, the same as unknown
  markers today.
- **Inspector for an AI item:** the citations with the quote and a link to the
  source line, the agent's note, client, date, state, and one line: "Your agent
  read this. Pabalu checked that the cited code exists, not that this is right."
- **Unknown with a fill:** the unknown keeps its marker and reason. The AI
  explanation hangs under it.
- **Summaries and counts:** template summaries count parser facts and AI facts
  separately ("reads 3 tables; your agent says it also uploads a file").
- **Export:** AI facts are included with their labels. The share warning adds
  that the export contains AI-read claims.

## Storage

`.pabalu/ai-facts/`, one JSON file per accepted batch, committed with the other
records so teammates see the same picture. Facts from a cloned repo are still
just AI facts: they are re-checked on load, and they carry their `client` and
date. Nothing about trust or approvals is stored there.

AI facts need a local folder, like MCP and editing today. A repository opened
from GitHub shows AI facts already committed in its `.pabalu/ai-facts/`, checked
against the downloaded archive, but cannot add new ones.

A fill identifies its unknown by `file`, `line` and `reason`, because parser
unknowns have no id. If a rescan moves the unknown, the fill becomes Broken, not
silently re-attached.

## Privacy

- **Pabalu sends no code anywhere and calls no model.** The agent already has the
  code. Pabalu's replies go only to the local MCP client over stdio.
- **Who sees the code:** whichever provider the user's agent already uses, under
  the user's own account and terms. The docs say this plainly.
- **Never `.env`:** `get_gaps` never lists or quotes `.env*` or ignored files, and
  the checker rejects citations into them. Quotes and notes pass the secret
  pattern, so a fact quoting a key is rejected.
- Infrastructure already reads `.env.example` names, never values. Unchanged.

## Prompt injection

- Repo text (comments, strings, a cloned repo's `.pabalu/` files) can carry
  instructions aimed at the agent. Every MCP reply that contains repo text or AI
  facts stays labelled untrusted, and the rule tells the agent to treat it as
  data.
- A poisoned comment can still trick an agent into writing a false fact. The
  checker limits the damage to claims that cite real, quoted code, and the
  AI-read label tells the user the rest.
- AI facts cannot approve, change plan states, record confirmations or touch
  the trust store. Those tools and paths are separate, and the new tools have no
  write path to them.
- All AI text is escaped and rendered as plain text. No HTML, no Markdown links,
  no images.

## Token cost to the user

The user pays through their own agent: subscription limits or API bill. Pabalu
keeps that down without claiming a number:

- `get_gaps` is paged and grouped, so the agent reads only what is missing.
- AI facts are only written for gaps, never for code the parser already covers.
- Outdated facts are listed so the agent refreshes only those.

The measured token comparison (roadmap item 6) runs before the site or README
says anything about savings.

## The "never calls an AI model" promise

The README says "the tool never calls an AI model", and the approved design says
"the tool never calls a model". Both stay true under (b). The wording changes to
say what is new:

> Explanations come from static analysis and templates. Pabalu never calls an AI
> model itself. If you connect your own agent, it can add AI-read parts for code
> Pabalu can't parse; those are always labelled, and Pabalu checks only that the
> code they cite exists.

The approved design's non-goal "chat" stays. "Other frameworks" moves from
out of scope to "parser: no; AI-read: yes, labelled". `Design - Pabalu`, the
project note, `docs/SPEC.md` and the README are updated when this ships, not
before.

## Competitors

The design note already lists [Floorplan](https://github.com/haydenschmitty/floorplan)
and [Understand-Anything](https://github.com/Egonex-AI/Understand-Anything) as
tools that make diagrams and explanations with AI, and Floorplan also has
editable blueprints and the reasons behind recent changes. With this layer
Pabalu also draws AI-read diagrams, so "has AI diagrams" is no longer a
difference. What's left:

- Parser facts first. They are deterministic and repeatable, and AI fills only
  the gaps.
- Every AI part cites quoted code that Pabalu checks, and it can never be shown
  as verified.
- AI facts retire as readers grow, so a project's AI share shrinks over time.
- Pabalu needs no key and makes no model calls.

The open to-do "Try Floorplan and Understand-Anything on the gym app" must be
done before the website compares Pabalu with either. Until then, no claims
about what they do or don't do beyond the design note.

## Data readers (parsers, not AI)

Each reader provides **schema** (tables or collections, fields, relations, from
files only) and **effects** (which calls read or write which table, with
file:line), behind the existing stack detection by client evidence
(vault ADR-0017). Anything a reader can't follow stays unknown, and an
agent can fill it. Each ships only after a blind test on a public repo it was not
built against, as Supabase did.

| # | Reader | Schema from | Calls |
|---|---|---|---|
| 1 | Drizzle | `pgTable`, `mysqlTable`, `sqliteTable` in TypeScript | `db.select/insert/update/delete`, relational queries |
| 2 | Firestore | No schema file. Collections come from literal `collection()` and `doc()` paths. Fields are **inferred from writes** and labelled that way, never "schema". `firestore.rules` shown as access rules | Web and Admin SDK reads and writes |
| 3 | Mongoose / MongoDB | `new Schema({...})` and `model()` | `Model.find/create/updateOne` and similar. Raw driver: collection names only |
| 4 | SQL migrations for MySQL and SQLite | `.sql` files | Through Drizzle, Knex, `mysql2`, `better-sqlite3`. Needs a non-Postgres SQL parser: a new dependency, so the owner approves it first |
| 5 | TypeORM, Sequelize, Knex, Kysely | Entities, models, migrations | Their query builders. By demand |
| — | Prisma on MySQL, SQLite, SQL Server, MongoDB | Already read (the reader does not check the provider) | Already read. Add fixtures to confirm. Untested today |

## Fixes from the review (roadmap, each gets its own spec)

These were proposed to the owner during this brainstorm. Except for the reader
order above, they are Claude's proposals and not yet decided.

1. **Beginner first run.** Open on one explained feature, picked automatically
   (most writes, fewest unknowns), in a single-panel Learn layout. Explorer, dock
   and tabs stay hidden behind "Show workbench". This is on for the Beginner
   preset and for Skip. It is the original design's "first success", not met by
   the 0.18.0 workbench.
2. **Unknowns that don't read as broken.** Lead with what was traced, then group
   unknowns by cause ("Supabase Storage isn't read yet"). Each group says what to
   do: ask your agent (with the prompt), or check by hand.
3. **macOS build.** Unsigned first, then signed and notarized. Now: document the
   CLI and browser mode (`node dist/cli/index.js`) for Mac users.
4. **Pages Router support** for Next.js (`pages/`, `pages/api/`,
   `getServerSideProps`).
5. **Large-app scan time.** resort-booking took about 220 s against the 90 s
   limit. Replace the hard stop with progress and partial results, then profile
   that repo for the slow part.
6. **Measured token comparison.** The same questions on the same repos, with and
   without the MCP server, using token counts from the client's own usage
   report. Publish the result whichever way it comes out. Until then, no
   token-savings claim anywhere.
7. **"What changed since the last scan"** from saved scans. It helps with
   reviewing a large AI-made change, and needs no AI.
8. **Site copy:** name the real moments (getting into a codebase, before a risky
   change, reviewing an AI change) instead of "everyday tool". Show a chat answer
   next to a cited map on a real feature, captured, not invented. Publish
   blind-test results, misses included.

## Suggested order (Claude's call)

1. AI-read facts layer (this spec): format, checker, storage, four MCP tools,
   labels in the six diagrams, the "no reader" screen.
2. Beginner first run and unknowns rewrite (1, 2). These make the AI layer's
   fills visible to beginners.
3. Token comparison (6). It can run in parallel and needs no code.
4. Drizzle reader.
5. Then Firestore, Mongoose, Pages Router, macOS, scan time, and "what changed",
   in the order the owner picks.

## Done when (AI layer)

- On a project with no supported reader (Claude's pick: a small Express or Vite
  app, chosen before building), an agent session using only the new tools gets
  features and tables drawn, all labelled AI-read.
- On a supported project with unknowns (the Supabase public holdout), at least
  one unknown carries a fill, and the unknown is still shown.
- Test fixtures prove the checker rejects: a missing file, a line past the end,
  a wrong quote, a missing symbol, a `.env` citation, a gitignored file, a
  secret in a quote, a duplicate of a parser node, and a fill for a non-existent
  unknown.
- Editing cited code and rescanning makes the fact Outdated. Deleting it makes it
  Broken.
- No path turns an AI fact, or a plan on one, into Matches code (test).
- Parser output (`ProjectFacts`) is identical with and without AI facts on the 7
  recorded projects.

## Left to the builder

File layout, the batch size limit N, exact length limits, the hash function,
dotted-outline styling per theme, wording of the "no reader" screen and the
rule text, and how `get_gaps` groups unsupported files.
