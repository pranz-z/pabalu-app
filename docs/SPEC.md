# Pabalu: specification

*Pabalu* is Kapampangan for "let them know". The command is `pabalu`.

## Intent

Developers who build with AI end up with software that works and that they can't explain. This tool scans a project, draws it, and explains each part from the code itself. Experienced developers use the same diagrams to plan changes, and their own AI agent reads those changes through MCP. The tool never calls a model itself. A connected agent can add AI-read facts for code Pabalu can't parse; they are always labelled.

## Four layers that never mix

| Layer | Holds | Written by | Looks like |
|---|---|---|---|
| Code | What exists | Parser only | Solid |
| AI-read | What the agent says exists, with checked citations | The user's agent, over MCP | Dotted, AI-read chip, never solid |
| Decisions | Why: choice, reason, alternatives, trade-off | Agent or human, always labelled | Note badge |
| Plan | What should change | Human, or agent as a proposal | Dashed |

Editing a diagram never edits Code. It adds to Plan. Only a rescan can say a change matches the code.

AI-read facts never enter the scanned facts. Views draw a merged copy in which every AI item carries an `ai` mark; plans, checks and decisions use parser facts alone, so an AI item, or a plan on one, can never match code. See [AI-read facts](superpowers/specs/2026-11-27-ai-read-facts-design.md).

## The one rule above all others

**Never show a wrong fact, and never omit a possible database effect silently.** When the analyzer can't prove it followed something, it emits an `unknown` with file, line and reason, and the UI shows it. An honest unknown is acceptable. Marking everything unknown is useless and is also a failure.

## Supported

- Backend architecture in Next.js App Router with Prisma, Drizzle, Supabase, Firestore, MongoDB (Mongoose or the driver), node-postgres or Neon, TypeORM, raw SQL on MySQL and SQLite, plus a limited Laravel reader for HTTP controller routes, direct database calls and migrations. Client code matters when it identifies the trigger for a backend call.
- Local folders, public GitHub repos, and private GitHub repos after login.
- Not supported: other frameworks and ORMs (detect by usage, not package names, and say so plainly), ML projects, hosting, our own accounts or backend, writing to GitHub, plugins, chat, editing source code, screen design, real-time collaboration.

## Engine

### Entries
A feature is any of:
- every export of a file with a `'use server'` directive, including wrapped (`export const a = withAuth(async () => ...)`), default, aliased, re-exported and non-async promise-returning exports;
- every inline `'use server'` function;
- every HTTP method export of `app/**/route.*` and `src/app/**/route.*`;
- server page renders with data effects or unknowns, identified as `path#default@render` and linked to their page. The default page and known local server components run through the same static walker. Client-marked modules and deferred UI handlers are outside the render trace. Shared layouts and dynamic metadata run as separate entries. Layout entries and their metadata link to descendant pages by file ancestry. A static `metadata` object does not create a feature.

An entry that can't be resolved is still listed, as unknown. A feature ID is `path#symbol`. Two features with the same name in different files stay separate. Each feature lists every place that triggers it (form `action`, `formAction`, event handler, direct call, literal `fetch('/api/...')`), with file and line.

### Schema
- Accept all valid Prisma syntax: `//`, `///` and `/* */` comments (preserving line numbers, never altering strings), enums, views, composite types, `@map`, multi-file `prisma/schema/*.prisma`, and a schema path from a literal `prisma.schema` in package.json.
- Relations are solid only when declared. A scalar such as `authorId` that looks like a link but has no relation is a dashed "possible link, not enforced by the database".
- A schema that can't be parsed gives a readable diagnostic with file and line, never a stack trace.

### Prisma handles
Follow a client through: direct construction, custom generator output paths, `??`, `||`, ternaries, `globalThis` caches, zero or more local factory functions, imports, re-exports, aliases, class fields, object properties, `$extends` (extension query hooks are unknown effects), `$transaction` parameters and `Prisma.TransactionClient` annotations. No installed Prisma types may be required.

### Effects
- Reads include relation targets in `include`, `select`, `where` and `orderBy`.
- Writes keep model and operation. Nested writes are either followed exactly or unknown.
- A write is **sometimes** unless it runs on every successful path through the feature. Branches, short circuits, switch, catch, earlier returns from branches, catch or switch, loops that can run zero times, and callbacks over collections that can be empty make it sometimes. `for (;;)` and `while (true)` run at least once. Guards that can only throw or call a known Next.js terminator (`redirect`, `permanentRedirect`, `notFound`, `forbidden`, `unauthorized`, including through wrappers and `return`) don't make it sometimes. Code after an unconditional stop is unreachable.

### Fail-closed design
Two passes:
1. **Precise walk:** follows calls, bindings, branches, throws and catches, and produces ordered steps.
2. **Safety sweep:** independently computes an over-approximation of all code that could run from the entry: every transitively *referenced* function, method, getter, setter, class member, constructor, callback inside any object or array, and initializer of a referenced binding, regardless of how or whether it is called. If that set holds a Prisma effect, or a use of a client, that the precise walk neither recorded nor proved unreachable, emit an unknown "may reach" at that location.

The sweep must not reuse the walker's decisions about what is callable or harmless. That independence is the point.

### Supabase
- The [reader design](superpowers/specs/2026-11-23-supabase-reader-design.md) governs. Tables and database effects come from the project's SQL, parsed with Postgres's own parser and never run.
- A direct write is an attempt ("tries to"), because the client returns errors and access rules can match no rows. "Always" and "sometimes" describe the path.
- A cascade, trigger, access rule, view or function adds a "may", never an "always".
- A query counts when it is sent, not when it is built. One the scan loses track of is an unknown.
- SQL that can't be accounted for makes every query unknown. So does a project with Supabase queries and no SQL files.

### Drizzle

- Read exported PostgreSQL, MySQL and SQLite table declarations and literal config options as source text. A static dialect can identify Turso. Schema evidence comes from the application declarations. Drizzle migrations are outside scope.
- Declared foreign keys yield database relations. Drizzle `relations(...)` resolves nested `with` reads. A matching field name alone can only suggest a possible link.
- Trace clients from a driver import's `drizzle(...)` call through local code. Only executed builders add effects. Selects include joined tables and resolved subqueries or CTEs. Writes retain the table, operation and branch condition.
- Relational queries read the root and resolved nested relations. Transaction callbacks share the tracked client and group their steps. Batches execute their constituent queries.
- Raw SQL, `$count`, unresolved tables and unsupported client methods report an unknown with a location. A builder passed to unknown code can execute elsewhere. See the [reader design](superpowers/specs/2026-11-28-drizzle-reader-design.md).

### Firestore

- Detect Firestore only from its own modules (`firebase/firestore`, `firebase/firestore/lite`, `firebase-admin/firestore`, `@google-cloud/firestore`) or the rules and index files the reader reads (`firestore.rules` and `firestore.indexes.json` at the root, or the paths a `firebase.json` names under its `firestore` key). A rules file in some other folder is not read and does not turn Firestore on. Firebase used only for Auth or Hosting changes nothing.
- Collections are listed before the trace: rules `match` paths under `/databases/{database}/documents` first, then static paths in code, through `const` strings, `const` objects and exported references. Document ids become `{id}`, so `users/{id}/orders` is its own collection with a "(subcollection)" link from `users`. A clash with another reader's model is shown as `<path> (Firestore)`.
- Fields have no type and are marked where they were seen: in code (written object keys, `where`, `orderBy`) or in an index. Index fields attach to every collection with that collection ID. The walk never adds fields.
- Trace the handle from `getFirestore`, `initializeFirestore`, `admin.firestore()` or `new Firestore` (`@google-cloud/firestore` or `firebase-admin/firestore`), imported or required, through local code. Before the trace, the collection list also follows a local getter whose every return is a handle (`getDb()`), and a `let` whose every value is one (an empty `null` start is left out). A typed parameter alone is not trusted. References carry their path. Only a call that runs one adds an effect: `get`/`getDoc(s)`/`onSnapshot`/counts read (`findUnique` for a document); `add`/`addDoc` create; `set`/`setDoc`/`create` upsert, or update with `merge`; `update`/`updateDoc` update; `delete`/`deleteDoc`/`recursiveDelete` delete.
- Transactions group their steps like Prisma's. A batch writes at `commit()`, and one never committed records nothing. A collection group reads every known collection with that ID. A path known only during the walk, an unresolved reference, bulk writers, listings and unknown methods report an unknown with a location.
- Calls in client-only files (`'use client'`, or imported only by client files) are counted in one diagnostic and not traced. Explanations say "document", not "row". See the [reader design](superpowers/specs/2026-12-03-firestore-reader-design.md).

### MongoDB

- Detect MongoDB from the `mongoose` or `mongodb` modules in use. Prisma on MongoDB stays a Prisma project.
- Mongoose models exist only from a `model('Name', schema)` call on the `mongoose` import (or `models.Name || model(...)`). Fields come from the schema (types, arrays, nested objects and schemas, `required`, `default`, `timestamps`), with relations from `ref`. A `ref` to no model is a diagnostic.
- Driver collections exist only from a static name passed to `collection()` on a traced handle: `MongoClient`, `client.db()`, `mongoose.connection`. The pre-pass follows constants, imports, `let`s and global properties whose every value is a handle, local helpers whose every return is one, and `{ client, db }` objects, at most 8 steps. A collection a Mongoose model also stores joins that model. Database names are not part of the name. Driver fields are the keys seen in code, without types, and get one "no schema" note.
- A query or cursor adds a read only where it runs: `await`, `exec`, `then`, a returned query, `Promise.all`, `for await`, or a cursor consumer (`toArray`, `next`, `forEach`, …). Mongoose update and delete queries (on a model or a document) are lazy too and write where they run, with their middleware there. Driver writes, `create`, `insertMany`, `save` and `bulkWrite` write at the call. Writes are create, update, upsert (`upsert: true`, or `save()` on a document of unknown origin) and delete. `populate` and `$lookup` also read the referenced model; `bulkWrite` writes per literal operation key.
- Transactions (`session.withTransaction`, `connection.transaction`) group their steps like Prisma's. Mongoose middleware hooks (`pre`/`post`) run around the operations Mongoose fires them for, from Mongoose's own list of query, document, model and aggregate middleware.
- Change streams, GridFS, collection admin, `$out`/`$merge`, unknown methods, collections known only during the walk and unresolved handles report an unknown with a location. Explanations say "document", not "row". See the [reader design](superpowers/specs/2026-12-04-mongodb-reader-design.md) and the [validation results](mongodb-validation.md).

### MySQL and SQLite (raw SQL)

- Detect `mysql` or `sqlite` from `mysql2`, `@planetscale/database`, `better-sqlite3`, `sqlite3`, `sqlite` or `@libsql/client` in `package.json` or an import. A Drizzle project keeps the Drizzle reader and gets neither id.
- The schema comes from `.sql` files in folders named `db`, `database`, `sql`, `migrations`, `schema`, `sqlite`, `mysql` (and similar), or from a `schema.sql`, `init.sql`, `database.sql`, `db.sql` or `tables.sql` anywhere. Files under `supabase/`, `prisma/` and `drizzle/` and files over 2 MB are skipped. With both dialects in one project, a file's path must name its database. Files are replayed in name order. Without a package in `package.json` that names a client, these files stay unparsed, as before.
- A small hand-written reader tokenizes the SQL (backtick, quote and `[ ]` names, `#`, `--` and `/* */` comments, `DELIMITER`). It reads `CREATE TABLE` (columns, keys, foreign keys), `ALTER TABLE`, `DROP`, `RENAME`, views and triggers. A statement it can't read marks the table uncertain and adds a diagnostic. It never runs SQL.
- Queries are read where they are sent: `query`, `execute`, `run`, `get`, `all`, `each`, `exec`, `executeMultiple`, `batch` and prepared statements. A prepared statement records its effect where it runs, not where `prepare` is called. `INSERT`/`REPLACE`/`UPDATE`/`DELETE` add writes (an upsert for `ON DUPLICATE KEY UPDATE` and `ON CONFLICT DO UPDATE`), `ON DELETE CASCADE` adds writes on child tables, and `FROM`/`JOIN`/subquery tables add reads.
- Unknowns: query text Pabalu can't resolve, a table that isn't in the files it read, a table with a trigger, `WITH`, multi-table `UPDATE` or `DELETE`, functions in `FROM`, callbacks it doesn't follow, unknown client methods, and a client in a project where no SQL files were found. See [the reader design](superpowers/specs/2026-12-05-sql-migrations-reader-design.md).

### TypeORM

- Detect `typeorm` in `package.json` or an import. A TypeORM project keeps its own stack id and the "Unsupported ORM" diagnostic does not fire for it.
- Models, columns and relations come from classes decorated with `@Entity` imported from `typeorm` (`@OneToMany`, `@ManyToOne`, `@OneToOne`, `@ManyToMany`, `onDelete: 'CASCADE'`, `cascade`, `eager`). A model that clashes with another reader's name gets the prefix `typeorm.`. An ambiguous or unresolved relation target is a diagnostic.
- Calls are followed on `DataSource`, `getRepository`, `EntityManager`, `transaction` callbacks and query builders. Reads: `find*`, `count*`, `exist*`, `sum` and similar, plus the tables named in `relations`, in relation keys inside `where`, and in eager relations (closure over related models). Writes: `save` (upsert), `insert` (create), `update`, `upsert`, `delete`, `remove`, `clear`, `softDelete`, `softRemove`, `restore`, `recover`, `increment`, `decrement`. A delete adds cascade writes along `onDelete: 'CASCADE'` links.
- `isInitialized`, `options`, `name`, `target`, `metadata` and `manager` are covered member reads, not capabilities.
- Unknowns: `query`, the `join` option, `cascade: true` on a `save`, an entity argument that is not a class or a known model name, an unresolved method, no entities found, and anything Pabalu does not follow.

### External calls
A package is **unknown unless known safe**. Using one that isn't on the data-free list in `src/engine/sweep/foreign.ts` is an unknown: it may be an ORM, an SDK or a workspace package that writes data. So are raw SQL, runtime loaders and values only the platform provides (declared globals, environment bindings).

A listed package or a platform call that receives no client and no function that could reach one is an **external step**, not an unknown. This rests on one documented assumption: a listed package can't reach data unless the app hands it a client or a function. `fetch` and the file system stay external steps too, but a feature that can reach either must name it in its summary and must never say it has no database writes or no unknown effects. Objects made by package factories that were configured with such functions (auth, action wrappers, routers) are covered by the sweep.

next-auth rule: `auth` and `signOut` run only `callbacks` and `events`. `signIn` and `handlers` may run `authorize`, so they are unknown if it has effects.

### Flows
Ordered steps with file and line: entry, check (condition text from code), stop (throw message or redirect target), read, write, transaction, external, unknown. Branches have labelled edges. A caught throw shows where it lands. Main-steps detail may fold steps but never hides a write, stop or unknown.

## Review mode

Review derives a deterministic report from existing project facts. It ranks checks in the order below, then orders findings by first evidence file and line. Each finding includes its evidence, a reason to check, and when the behavior might be fine. The header names the excluded review areas and counts features with unresolved effects.

| Check | Evidence |
|---|---|
| `write-without-auth` | The first write reachable from a person-triggerable entry without a recognized sign-in call, plus the entry. Follows awaited local helpers that enforce a missing-session exit. A session read alone is insufficient. Recognized sources include NextAuth, Supabase identities and certain verified identity cookies. Skips renders and virtual Auth operations. Middleware is untraced and Supabase access rules can protect writes. |
| `writes-outside-transaction` | A pair of direct writes to distinct tables on the same path outside a recorded transaction. Excludes database-side writes, failed writes on catch edges, PostgreSQL operations with uncertain transaction membership, and optional non-attempt operations. Ambiguous batches or excessive traversal get coverage notes. |
| `write-with-unknowns` | A known write and an unresolved data operation, client reference or opaque data boundary. Generic render and analysis-limit gaps stay in the feature diagram. A traced path between the data gap and a write places the row in the default list. Remaining rows appear under Low-confidence checks and carry `confidence: "low"` in MCP. |
| `public-variable-looks-secret` | Source files reading a public variable whose name contains SECRET, PRIVATE or PASSWORD, or ends in _KEY or _TOKEN. Exempts the NEXT_PUBLIC_ names for SUPABASE_ANON_KEY, SUPABASE_PUBLISHABLE_KEY, STRIPE_PUBLISHABLE_KEY, POSTHOG_KEY, RECAPTCHA_SITE_KEY and GOOGLE_MAPS_API_KEY. |
| `unenforced-link` | Schema location of each inferred possible relation. |
| `variable-not-listed` | Recorded read sites by filename, where the name is absent from example-file facts. Exempts NODE_ENV, VERCEL, VERCEL_ENV, VERCEL_URL, VERCEL_GIT_COMMIT_SHA, CI, PORT and NEXT_RUNTIME. |
| `ci-skips-tests` | The test script in package.json and recorded workflow files when none directly invokes it. Unreadable workflows make this check inconclusive. Other CI services and wrappers may run tests. |

Review uses parser facts only. An AI fill leaves the parser's unknown visible, and an AI-only write cannot create a finding. Repeated sign-in and unresolved-effect prompts share one row per route area when their primary source location and cause match. Each feature keeps its own evidence links.

File-only evidence opens line 1 with an explicit file-start label. Variable values are never part of the report. Stable finding IDs combine the check, subject and first source location. Accept stores an optional note outside the project. CLI, MCP and offline HTML present static findings independently of personal acceptance. [Validation](review-validation.md)

## Explanations without AI

| Layer | Source |
|---|---|
| What | Template + parsed fact, e.g. "Creates or updates a row in Booking" |
| Rules | Throw messages and redirects with their conditions |
| Why | The author's comments, quoted, or a decision. Otherwise "no reason recorded" |
| Concept | A hand-written glossary of about 20 terms |

Each diagram has a templated summary: who triggers it, what it reads and writes, how it can stop, how many unknowns. Never just repeat a function name.

## Commands

- `pabalu [path|github-url]` opens the local app.
- `pabalu export [path|url] [-o pabalu.html]` writes one self-contained, read-only HTML file that works offline and warns that it contains code.
- `pabalu mcp [path]` runs the stdio MCP server.
- `pabalu init [path]` offers MCP config and a short agent rule, shows both, and writes only after confirmation. Existing files are merged, never overwritten.

`mcp` and `export` never show onboarding or ask for login.

## Diagrams

1. System: the whole app in about a dozen boxes. Pages grouped into areas by URL segment, tables grouped by their declared links, and the outside effects Pabalu does not follow. Opening an area shows its pages and the tables each one shows or saves. Effects the database adds are "may" and drawn dashed; unknown effects are counted on every area. Names and page moves are saved labels. No features or helper functions here.
2. Data flow of one page: opened from a page in the System view. The page is one box, with who triggers it, the tables it shows and saves (reads point toward the page, saves away), and the outside calls it makes. Effects the database adds are "may" and dashed. An outside call says only "calls"; Pabalu does not know what is sent or received.
3. Structure: the whole app in three layers. Areas, the shared files their traced code goes through, and the data those files read and save. An arrow from an area to a file means traced code goes through it, never that it imports it. Above about a dozen files they group by folder. Components and helpers that no traced feature reaches are not shown.
4. Infrastructure: where the app is set up to run and what it connects to, as config files and code say it. Hosting, the app and its middleware, the database and outside services from a fixed table of known dependencies, and the names of environment variables (listed, read, or both). Every box names its file, and a missing piece reads "not found in config". Pabalu never reads a `.env` file and never keeps a value, and it says nothing about what is deployed.
5. Pipeline: how the app is built and checked, as workflow files, package scripts and schedule settings say it. Triggers, the jobs they start with their runner, time limit and steps in order, and the project's scripts with an arrow wherever a step runs one; scripts no step runs say "not run by CI". A workflow that cannot be read is shown as such, never as empty. GitHub Actions only. Secrets appear by name only, and Pabalu cannot tell whether a run passed.
6. Database: ERD.
7. One flowchart per feature, with a sequence view: who does what in code order, only where something crosses between files, the database or the outside. Checks and early stops are notes. It follows the order the scan lists the steps, and says so.

Boxes use the standard flowchart symbols: Terminator for start and end, Decision (a diamond with yes and no exits) for checks, Database for reads, writes and tables, Preparation for starting a transaction, Data for outside calls, Display for pages, Subroutine for areas, services and scripts, Document and Multiple documents for shared files and folders, Delay for schedules and Process for everything else. A long condition in a diamond is shortened, with the full text in the tooltip and the inspector. The Database view stays an ERD and the sequence view a sequence diagram. Planned boxes stay dashed, AI-read boxes dotted and unknowns keep their warning in any shape.

Never a hairball: focus, search and progressive disclosure for large projects.

## First launch

1. **Projects:** Open a folder, try the sample or reopen a saved project. GitHub access is offered in the repository picker. A path given to the launcher opens its saved scan when available.
2. **First scan:** Show a feature explanation if available. Offer Learn or Design once, with a dismiss option.
3. **Return visits:** Projects lists recent entries. Reopening loads the last saved scan and restores that project's view, selected feature and mode. Rescan replaces the snapshot.

| Setting | Options | Beginner | Senior |
|---|---|---|---|
| Opens on | Learn, Design | Learn | Design |
| Explanations | Full, short, off | Full | Short |
| Diagram detail | Main steps, every step | Main steps | Every step |
| Glossary hints | On, off | On | Off |
| Guess first | On, off | Off, offered after the first feature | Off |

Presets never lock features. Reset returns to the preset. Preferences are a per-user file outside the repo. Warnings, unknowns and AI labels can't be turned off.

Guess first hides the flowchart until the user picks the tables the feature writes to, then shows what they got and missed. Where there are unknowns, say the answer may be incomplete.

## Appearance

- Built-in themes: Monochrome (light and dark, followed from the system by default) and Blueprint. A saved choice of a retired theme (Glass, Graphite, Midnight, Paper, Forest, Parul and others) opens as Monochrome in the same scheme. Custom themes set every color token. Font, text size, spacing, corner roundness and diagram dots are also set here.
- Blueprint is drafting paper by day and blueprint blue by night under a square grid, with a named ink for read, write, plan, unknown, annotation and conflict.
- Layout is set in the workbench (see Workbench). Detail sections reorder and hide.
- A setup exports and imports as JSON. It is data only: hex colors, enums and bounded numbers.
- No theme or layout can hide an unknown or a warning. Appearance is per user, and an export from the app carries it.

## Workbench

The project workspace is arranged like an editor:

- **Explorer:** the left panel. Features are searchable and grouped by area, and each shows its file.
- **Open documents:** each opened view or feature is a tab. Under about 900 px the tabs move into an "Open documents" drawer and the panels stack, with no page-level horizontal scroll at 375 px.
- **Tools dock:** Source, Changes and Unknowns are tabs in one dock, with a count on Changes and Unknowns. The dock, and each of its tools, can move to another place or resize.
- **Inspector:** shows the selected box, its explanation and its actions. It can be closed, moved or grouped with the dock tabs.
- **Layouts:** the Layout menu offers Standard, Reading, Diagram focus and Editor, and saves the current arrangement under a name to apply or remove later.

On Windows the window has no menu ribbon. The title bar belongs to the app and the native window buttons stay at the right. The **Pabalu menu** at the top left opens the same File, Edit, View and Help commands, including Choose folder, recent projects and Connect AI agent. Pressing Alt does not add a separate menu row. Other platforms keep the native menu bar.

## Window

Pabalu opens in its own window through installed Chrome or Edge, with a separate profile, and quits when that window closes. `--browser` uses a normal tab.

## Folders

A folder with no app or schema at its top is not analyzed as an app: it shows the apps found inside it.

**Monorepos.** A folder that is a monorepo root (`package.json` `workspaces`, or `pnpm-workspace.yaml`) resolves imports of its workspace packages by name, including their `exports`, `main` and deep imports, and each package's own tsconfig aliases apply to its own files. A folder opened inside a monorepo reads the workspace packages its app depends on, and theirs, from the monorepo root; their files are shown under `_workspace/`, and their dependencies count for stack detection. A package outside the workspace list stays unknown at its import. See `docs/superpowers/specs/2026-12-20-monorepo-packages-design.md` and `docs/monorepo-validation.md`.

While a local folder is scanned, the workspace opens read-only as soon as its tables, pages, infrastructure and pipeline are known. Features appear as they are traced, under a "Still scanning · N of M features traced" bar with Cancel. Entries not traced yet are listed apart as "Not traced yet" and can't be opened, so an untraced entry never reads as one with no effects. A scan that reaches the 90-second limit after that point keeps what finished: the bar says "Scan stopped at the 90-second limit", untraced entries say "Not traced (scan stopped)", and "Scan again" starts a new scan. A stopped scan stays read-only: it is not saved as the project's scan, its AI-read facts are not checked, and export and review wait for a full scan. The view and feature the user had open carry over when a scan finishes. GitHub repositories, the samples, saved scans, the CLI and MCP keep the all-or-error behavior.

## GitHub

- GitHub App device flow, client ID from configuration, no client secret, refresh without a secret. With no client ID, the button explains that login isn't configured and guest still works.
- Repository contents read-only. Tokens live only in the OS keychain: never in the browser, project, logs, argv, URLs, export or MCP output.
- Logout deletes the local token and links to GitHub's revoke page.
- Repos are fetched as API archives, extracted safely (no absolute paths, `..`, links or devices; compressed, expanded and file-count limits) and deleted afterwards. Never send the token to a redirect host.
- Repos opened from GitHub are read-only.

## Learn: decisions

A decision stores choice, plain summary, reason, rejected alternatives, trade-off, linked symbols and a hash of each symbol's code.

| Label | Meaning | Set by |
|---|---|---|
| AI, at the time | The code was absent at the last scan before the decision | Tool |
| AI, reconstructed | Written about existing code, the reason may be invented. The default when unsure, including when there was no earlier scan | Tool |
| Confirmed | A person read it and agrees | Human, in the page |
| Human | A person wrote it | Human, in the page |
| Outdated | Linked code changed or disappeared | Tool |

Code with no decision is listed as unexplained. A decision linked to a missing symbol is rejected, as is anything resembling a secret. Labels and confirmations claimed inside repo files are never trusted.

## Design: changes

- Schema: add, remove, rename a table, field or relation.
- Flow: add, remove, reconnect a step.
- A note on anything, including algorithm changes.
- Moving a box saves layout only.

### Editing diagrams

In Design, the Database, an open area of the System view, Infrastructure, Pipeline and a feature's Steps diagrams open in an editor laid out like draw.io: toolbar on top, shapes on the left, the canvas in the middle, the selected box's properties on the right. Shapes are dragged from the palette (a table, field, page, outside call, service, script, CI step or note), boxes are renamed by typing on them, a line drawn between two boxes plans a relation or a page's connection to a table, and there is undo and redo, multi-select, snap to grid, a zoom bar and the usual keys (Delete, Ctrl+Z, Ctrl+C, Ctrl+V, the arrow keys). Every action is a saved planned change; the editor never writes to the project. Undo only takes back a draft a person wrote, never a change already readied or written by an agent. Fields and relations are planned on tables already in the code, not on tables that are themselves only planned. On a feature's steps, a step or note is dropped onto the step it follows, Delete on a step in the code plans its removal (never the first step), and a line drawn from one step to another plans redrawing one of the lines that leave the first step. A step in the code cannot be renamed; a planned step can. The Sequence view stays read-only. On one page's data flow, an outside call, a note or a table (an existing one, or a new name that plans the table too) is dropped on the diagram and joined to the page as shows, saves or both. On the Structure diagram a shared file is dropped on an area, with the page of that area it goes through, and a note can go on an area. Neither view plans removing or renaming what is already in the code.

A plan can be carried out by a connected agent, or by hand: **Mark done by hand** records that a person built it. Pabalu still checks the code, and when the code does not show it, the box stays on the diagram and says "Marked done by you. The code does not show it yet." **Export checklist** gives the planned changes as a to-do list to copy or download; it is ticked only where the code matches.

States: Proposed (agent) or Draft (human) -> Ready (human only) -> Pending -> Matches code, Needs human check, or Conflict -> Done (human only, for human-check items).

Each change stores a hash of what it was based on. "Matches code" is only for structure the parser can verify. A rename that can't be told apart from remove + add, all logic changes and all notes need a human check. Never auto-verify logic.

## MCP

| Tool | Does |
|---|---|
| `get_review` | Static structure findings, evidence and limits |
| `get_map` | Features, tables, unknowns, unexplained code |
| `get_feature` | One flow with sources and decisions |
| `list_changes` | Ready changes as before/after with file and line |
| `propose_change` | Adds a proposal, can't approve |
| `record_decision` | Adds a decision, can't confirm or choose its label |
| `check_changes` | Rescans and returns states |
| `get_changes` | What a fresh read changed since the app's last saved scan; saves nothing |
| `get_gaps` | Unparsed files by folder, current unknowns, AI facts needing a refresh; names and locations only |
| `add_ai_facts` | Up to 50 facts per call; each citation needs file, line and an exact quote; rejected items come back with reasons |
| `list_ai_facts` | Stored AI facts with state: checked, outdated, broken or retired |
| `remove_ai_facts` | By id or by client; never touches parser facts, decisions or plans |

### Connection status

**Connect AI agent** (the desktop File menu or Pabalu menu, project library and workspace header) shows who is connected and never asks for a folder. The MCP process records the client name and version from the initialize handshake in a per-user `mcp-sessions/` folder and refreshes it every 5 s. The app lists a record only while its process is running and the record is under 15 s old; nothing is guessed from config files. Names are self-reported, are limited to a safe character set, and are shown as text. Pabalu sees a live connection, never what the agent does with it. With no live record the panel says so and offers an `mcpServers` entry to copy (`command` and `args` of this install, pinned to the open project when there is one). `pabalu init` writes the same entry to `.mcp.json`.

No shell, no path arguments outside the root. Repo text is labelled as untrusted data, and every AI item in a reply carries `source: "ai-read"`. Pull-based: the agent sees edits when it calls.

## Storage

`.pabalu/` in the project: one JSON file per decision and change, plus layout, meant for git. AI-read facts are in `.pabalu/ai-facts/`, one `<uuid>.json` batch per accepted call; every file is re-checked on load, and files that fail are listed, never drawn. Scan cache is gitignored. Approvals, confirmations and the trusted scan baseline are per-user, outside the repo, keyed by project root and bound to a hash of the record's content, so a cloned or edited record starts unapproved. A process with shell access could forge them: document this as a guard, not a security boundary.

## Safety

- Never install, import, build or execute scanned code or its config. Read tsconfig as data.
- Never read `.env*`. Skip gitignored files, `node_modules` and build output. Never follow links outside the root.
- Local server: 127.0.0.1 only, per-run token, Host and Origin checks, strict CSP, body limits, no CORS.
- Render repo text as text only. In the export, embedded JSON must not be able to close its script tag.
- No telemetry. Offline except GitHub actions the user starts.
