<p align="center">
  <img src="desktop/icon.png" width="96" height="96" alt="Pabalu icon" />
</p>

<h1 align="center">Pabalu</h1>

<p align="center">
  <em>Kapampangan for "let them know".</em><br/>
  <strong>Know what your AI built. Let it know what to change.</strong>
</p>

<p align="center">
  <a href="https://github.com/pranz-z/pabalu-app/actions/workflows/ci.yml"><img src="https://github.com/pranz-z/pabalu-app/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <img src="https://img.shields.io/badge/version-0.22.0-2563EB?style=flat-square" alt="Version 0.22.0" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0F172A?style=flat-square&logo=apache&logoColor=white" alt="Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522.12-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 22.12 or newer" />
  <img src="https://img.shields.io/badge/desktop-Windows%20(unsigned)-0F172A?style=flat-square" alt="Windows desktop app, unsigned" />
  <img src="https://img.shields.io/badge/MCP-server-0F172A?style=flat-square&logo=modelcontextprotocol&logoColor=white" alt="MCP server" />
  <img src="https://img.shields.io/badge/status-early%20release-B45309?style=flat-square" alt="Early release" />
</p>

<p align="center">
  <a href="https://pabalu.vercel.app"><strong>Website</strong></a> ·
  <a href="#run-from-source">Run from source</a> ·
  <a href="#connect-your-agent">Connect your agent</a> ·
  <a href="#supported-projects-and-limits">Supported projects</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img src="https://pabalu.vercel.app/shots/system.png" alt="Pabalu's System view of the bundled Workshop sample: areas of the app, the tables they show or save, and a summary in the inspector" width="100%" />
</p>

Pabalu scans backend code in Next.js App Router and supported Laravel projects, and the screens of React Native, Flutter and SwiftUI apps. It draws a system flowchart of the whole app, a structure view of the shared code, an infrastructure view of the config the app is set up with, a pipeline view of its CI and scripts, a data flow for each page, a database diagram, and a flowchart for each feature that you can also read as a sequence. Use Learn to follow what the code does, or use Design to sketch changes that you or your agent can implement. Explanations come from static analysis and templates. Pabalu never calls an AI model itself. If you connect your own agent, it can add AI-read parts for code Pabalu can't parse; those are always labelled, and Pabalu checks only that the code they cite exists.

**Reads:** <img src="https://img.shields.io/badge/Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js App Router" /> <img src="https://img.shields.io/badge/Prisma-2D3748?style=flat-square&logo=prisma&logoColor=white" alt="Prisma" /> <img src="https://img.shields.io/badge/Drizzle-C5F74F?style=flat-square&logo=drizzle&logoColor=black" alt="Drizzle" /> <img src="https://img.shields.io/badge/Supabase-3FCF8E?style=flat-square&logo=supabase&logoColor=white" alt="Supabase" /> <img src="https://img.shields.io/badge/Firestore-DD2C00?style=flat-square&logo=firebase&logoColor=white" alt="Firestore" /> <img src="https://img.shields.io/badge/MongoDB-47A248?style=flat-square&logo=mongodb&logoColor=white" alt="MongoDB" /> <img src="https://img.shields.io/badge/PostgreSQL%20(pg%2C%20Neon)-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="node-postgres and Neon" /> <img src="https://img.shields.io/badge/MySQL%20%2F%20SQLite%20(raw%20SQL)-4479A1?style=flat-square&logo=mysql&logoColor=white" alt="MySQL and SQLite with raw SQL" /> <img src="https://img.shields.io/badge/Laravel%20(initial)-FF2D20?style=flat-square&logo=laravel&logoColor=white" alt="Laravel, initial support" />\
See [Supported projects and limits](#supported-projects-and-limits) for exactly what each reader follows.

## How it works

```mermaid
flowchart LR
  A["Your project<br/>(local folder or GitHub repo)"] -->|"read as data, never run"| B["Pabalu scanner<br/>static analysis, no AI"]
  B --> C["Learn<br/>System · Structure · Database<br/>Infrastructure · Pipeline · Page flow"]
  B --> D["Review<br/>ranked structure findings"]
  C --> E["Design<br/>draft changes in the diagram editor"]
  E -->|"MCP: list_changes"| F["Your coding agent"]
  F -->|"edits source"| A
  F -.->|"add_ai_facts (labelled AI-read)"| B
  A -->|"Rescan + check_changes"| B
```

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/learn.png" alt="Learn view of a feature: ordered steps with source locations" /><br/><sub><b>Learn</b>: a feature's steps, with file and line for each.</sub></td>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/pageFlow.png" alt="Page data flow diagram" /><br/><sub><b>Page data flow</b>: what one page reads and writes.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/database.png" alt="Database diagram" /><br/><sub><b>Database</b>: tables and relations from the schema.</sub></td>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/editor.png" alt="Design editor" /><br/><sub><b>Design</b>: sketch changes your agent can build.</sub></td>
  </tr>
</table>

<details>
<summary>More views: sequence, structure, infrastructure, pipeline, unknowns</summary>
<br/>
<table>
  <tr>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/sequence.png" alt="Sequence view" /><br/><sub><b>Sequence</b></sub></td>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/structure.png" alt="Structure view" /><br/><sub><b>Structure</b></sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/infrastructure.png" alt="Infrastructure view" /><br/><sub><b>Infrastructure</b></sub></td>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/pipeline.png" alt="Pipeline view" /><br/><sub><b>Pipeline</b></sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/unknowns.png" alt="Unknowns panel" /><br/><sub><b>Unknowns</b>: effects the scanner could not resolve, with reasons.</sub></td>
    <td width="50%"><img src="https://pabalu.vercel.app/shots/changes.png" alt="Changes panel" /><br/><sub><b>Changes</b>: draft changes; mark them ready for your agent.</sub></td>
  </tr>
</table>
</details>

<sub>Screenshots show the bundled sample project, served from <a href="https://pabalu.vercel.app">pabalu.vercel.app</a>.</sub>

## Contents

[Run from source](#run-from-source) · [Desktop app](#desktop-app-windows) · [Saved projects](#saved-projects) · [Make it yours](#make-it-yours) · [Learn and Design](#learn-and-design) · [Review a project](#review-a-project) · [Connect your agent](#connect-your-agent) · [Supported projects and limits](#supported-projects-and-limits) · [How to read the evidence](#how-to-read-the-evidence) · [Security model](#security-model) · [Private repositories](#set-up-a-github-app-for-private-repositories) · [License](#license) · [Status](#status)

## Run from source

Install Node.js 22.12 or newer and run these commands from a terminal.

```sh
git clone https://github.com/pranz-z/pabalu-app.git
cd pabalu
npm ci
npm run build
node dist/cli/index.js
```

On **Projects**, open a local folder or choose **Explore Pabalu itself** to inspect the bundled source for this build. The sample includes a saved scan. 35 AI-read facts, cited and checked for existence, not reviewed. The installer contains Pabalu source code. Distribution requires the owner’s approval. Open a feature to trace its flow, or choose **Pipeline** to inspect Pabalu’s CI workflow and npm scripts. The sample works offline. Choose **Learn** or **Design** after the first scan. For remote projects, expand **Open a GitHub repository**. You can also pass a path or a public GitHub URL directly.

```sh
node dist/cli/index.js sample
node dist/cli/index.js "/path/to/project" --no-open
node dist/cli/index.js export "/path/to/project" -o pabalu.html
```

With `--no-open`, open the session URL printed by the CLI yourself. The HTML export is read-only and works offline. It contains source excerpts, so review it before sharing.

## Desktop app (Windows)

```sh
npm run desktop:setup
npm run desktop
```

This writes an installer to `desktop/release/`. It installs for the current user without admin rights and needs neither Node nor a browser. On Windows the menu ribbon is replaced by the **Pabalu menu** (choose folder, recent projects, **Connect AI Agent**), which shows which agent is connected over MCP and, when none is, a config snippet to copy into your agent's MCP settings. The snippet uses the app's own runtime, so Node is not needed. It is not code-signed, so Windows SmartScreen will warn the first time. macOS and Linux packages are not built yet.

## Saved projects

Use **Projects** to switch between local folders, the sample, and GitHub repositories you have opened. Pabalu remembers the last view, selected feature, and mode for each project. Reopening loads the most recent saved scan. Use **Rescan** to pick up source changes. After a rescan, Pabalu says what changed since the scan before it (features, pages, reads, writes, calls and unknowns) and marks new and changed features. It compares what it read, not line numbers, and keeps only a small record of the last scan. Agents can ask the same with the MCP tool `get_changes`. GitHub repositories remain read-only and need a connection for a new scan.

The library stores project locations and view settings beside your per-user preferences. Removing a library entry leaves the source and any `.pabalu/` design records in place.

## Make it yours

New profiles start in Blueprint, which follows the system’s light or dark setting. Existing profiles keep their saved theme. Choose **Customize** to switch themes or edit every color, change the font, text size, spacing and corners, and move, resize or hide panels. Detail sections can be reordered. **Export setup** saves it all as a file you can share. Unknowns and warnings stay visible in every setup.

Pabalu opens in its own window when Chrome or Edge is installed, and closing that window quits it. Use `--browser` for a normal tab.

## Learn and Design

- **Learn** shows what happens, the ordered steps and their source locations, then recorded decisions. Use System to see the areas of the app and which data each one shows or saves, then open an area to see its pages and tables, and open a page to see its data flow, Database to inspect relations, and Unknowns to see effects the scanner could not resolve, grouped by their cause. Expand a folded helper to see its supporting steps.
- **Design** lets you draft changes and attach notes. The database, infrastructure and pipeline diagrams, each open area of the system view, a page's data flow, the structure diagram and a feature's steps, open in an editor like draw.io: drag shapes from a palette, draw lines between boxes, rename by typing, undo and redo. Nothing is written to your project. A connected agent can build the plan, or you can build it yourself and mark it done by hand, and export the plan as a checklist. Moving a box saves its position. Review drafts and agent proposals in the local app, then mark the changes you want an agent to see as ready. Rescan after editing the project to check the result.

## Review a project

Open **Architecture → Review** in Learn or Design for a ranked structure check. Start with **Open** to inspect the feature step, schema field, infrastructure setting or pipeline behind a finding. Each row explains when the behavior might be fine. Choose **Accept** and optionally add a note after checking it. Accepted findings stay folded on later scans while their IDs and evidence locations match. Acceptance is stored per user and project, including for GitHub projects. HTML exports show the findings read-only.

Review uses parser facts only. An AI fill leaves the parser's unknown visible, and an AI-only write cannot create a finding. Repeated sign-in and unresolved-effect prompts share one row per route area when their primary source location and cause match. Each feature keeps its own evidence links.

Review checks sign-in before writes, writes across tables, writes with unknown effects, possible database links, environment variable names and CI test scripts. The header reports partially read features. Security scanning, application logic, UI and test quality are outside its scope.

```sh
pabalu review ./app
pabalu review https://github.com/owner/repo --json
pabalu review ./app -o review.md --fail-on writes-outside-transaction
```

A completed report exits 0 by default. A matching `--fail-on` check exits 1. The Markdown and JSON reports include accepted findings because acceptance belongs to the local reviewer. [Measured results and source audit](docs/review-validation.md)

## Connect your agent

1. Run `node dist/cli/index.js init "/path/to/project"` from this checkout and review the proposed setup before confirming. The command merges a project-level `.mcp.json` and a rule in `AGENTS.md`. It preserves unrelated entries and custom MCP settings.
2. Open the project in a client that reads `.mcp.json`, or add the same command and arguments to your client's stdio MCP settings. The generated entry uses absolute paths to Node, the built CLI, and the project. It is machine-specific. If you move the checkout or change Node installations, update the entry and reload the client.
3. When your Design changes are ready, say exactly this.

   > apply my design changes

   The agent rule directs it to call `list_changes`, review the source, edit source without running migrations, and finish with `check_changes`. Review its edits and any items that need a human check.

For an existing AI-built project, open it locally, connect your agent, and try this prompt.

> Use Pabalu's `get_map` to find the main features and `get_feature` to explain the ones that write to the database. Walk me through each feature in plain language, cite the file and line for important steps, and point out unknown effects. Use `record_decision` for any inferred design reasons and state what you're unsure about. Leave the source unchanged.

`get_review` returns the ranked static findings, evidence locations and coverage limits for the connected agent. Repository text is labeled untrusted.

`get_feature` returns one feature at a time. Its nodes reference call frames through `frameIds`, which index the feature's `frameTable`.

For code Pabalu doesn't parse, such as another framework or an unknown effect, ask your agent this.

> read the rest of my app with Pabalu

The agent rule has it call `get_gaps` for what the parser missed, read that code, and submit what it finds with `add_ai_facts`. Each fact cites a file, a line and a short exact quote. Pabalu rejects any fact whose cited code doesn't exist, draws the rest labelled **AI-read**, and keeps the parser's unknowns visible underneath. Use `list_ai_facts` and `remove_ai_facts` to review or clear them. Rescan to see new facts in the app.

## Supported projects and limits

- Next.js App Router with Prisma, Drizzle, Supabase, Firestore, MongoDB (Mongoose or the `mongodb` driver), node-postgres (`pg`), the Neon serverless driver, TypeORM, or raw SQL on MySQL and SQLite (`mysql2`, `@planetscale/database`, `better-sqlite3`, `sqlite3`, `sqlite`, `@libsql/client`) in TypeScript or JavaScript. Entry points include route handlers, server actions, page renders, shared layouts, and `generateMetadata` exports. Shared entries link to pages beneath their layout in the App Router file tree. The analyzer follows supported local calls, including server-rendered data loading, and skips known presentation wrappers while following server children. It reports unresolved paths that could reach a backend effect.
- React Native support reads Expo Router and React Navigation apps in TypeScript or JavaScript: each screen, which screens it opens, and what loading it and each tap reads, saves or calls. Names and targets must be written in the code; what can't be read is reported as unknown. See the [validation numbers and limits](docs/react-native-validation.md).
- Flutter support reads Dart with a bundled tree-sitter grammar: each screen reached by `Navigator`, `MaterialApp` routes, go_router or auto_route, which screens it opens, and what loading it and each tap reads, saves or calls through Firestore or Supabase. State layers such as Bloc, Provider and Riverpod are reported as unknown, not followed. Dart 3 pattern matching is not read, and files that use it are flagged. See the [validation numbers and limits](docs/flutter-validation.md).
- Swift support reads SwiftUI with a bundled tree-sitter grammar: each screen shown by `WindowGroup`, a `TabView`, a `NavigationLink`, `.sheet`, `.fullScreenCover`, `.navigationDestination` or a `NavigationPath`, or chosen by an enum, which screens it opens, and what loading it and each tap reads, saves or calls through Firestore or Supabase. UIKit screens, TCA stores, injected and environment objects are reported as unknown, not followed. SwiftData, Core Data, UserDefaults, URLSession and Alamofire are reported as outside the app. Files the grammar can't read are flagged. See the [validation numbers and limits](docs/swift-validation.md).
- Express, Fastify, Koa and Nest.js routes are features in projects whose data layer Pabalu reads: Express `get`/`post`/`put`/`patch`/`delete`/`all` routes with literal paths, routers mounted under literal prefixes, middleware and `router.param` handlers before the handler; Fastify `get`/`post`/…/`route` routes with their `onRequest`/`preValidation`/`preHandler` hooks, and plugins registered with a literal `prefix` or loaded from folders by `@fastify/autoload`; Koa `@koa/router` and `koa-router` routes with `new Router({ prefix })` or `prefix()`, `router.use`, `router.param` and `app.use(router.routes())`; and Nest `@Controller` methods followed into constructor-injected project services. Dynamic paths and prefixes, middleware or hooks from other files, hooks added after a route, routers and plugins registered where Pabalu can't see (an autoloader, say), project guards, pipes and interceptors, CQRS buses and providers Pabalu can't build produce unknowns. A write behind any hook or middleware that may answer the request is shown as "sometimes". See the validation numbers and limits for [Express and Nest.js](docs/express-nest-validation.md) and [Fastify and Koa](docs/fastify-koa-validation.md).
- tRPC procedures are features too: `t.procedure.query/mutation/subscription` inside `t.router({ … })`, nested routers (including plain nested objects) and `mergeRouters`. A query is GET, a mutation POST, a subscription SUBSCRIBE, and the route is the dotted path (`user.byId`). `.use` middleware runs before the resolver, and the context function named in `initTRPC.context<typeof createContext>()` is followed, so `ctx.db` reads are attributed. Checked on fixtures only: see [tRPC](docs/trpc-validation.md).
- Laravel support starts with literal controller routes in `routes/web.php` and `routes/api.php`, direct Query Builder calls with a literal table, and simple Eloquent models with an explicit table. The analyzer uses supported `Schema::create` migrations, and shows route paths as declared in the route files. Dynamic routing, group prefixes, custom model behavior, service calls, and unsupported migrations produce unresolved findings. It reads PHP as text without running PHP, Composer, or Artisan.
- Local folders and public GitHub repositories can be opened as a guest. Private repository access uses an optional GitHub App. GitHub scans open read-only.
- Stack detection uses package dependencies, imports, configuration and schema paths. The analyzer resolves data access through each supported client it can trace.
- **PostgreSQL uses numbered migrations in `db/` or `db/migrations/`.** The analyzer follows single static SQL statements passed to supported clients' `.query()` methods, plus database functions and triggers defined in those migrations. Neon HTTP effects require consumption of the query. Other migration layouts, dynamic SQL, WITH statements, and unsupported client calls can produce unknowns. Resolution uses the project's schema files and assumes the default `public` schema for unqualified names.
- **Drizzle supports PostgreSQL, MySQL and SQLite, including Turso.** Tables come from exported TypeScript schema declarations. Pabalu follows executed selects, joins, inserts, upserts, updates, deletes, relational queries with nested `with`, transactions and batches. Building a query alone adds no read or write.
- Raw Drizzle `sql`, `$count`, dynamic table names and builders passed to unknown code produce unknowns. Drizzle migrations are outside the schema reader's scope. See the [validation results](docs/drizzle-validation.md) for measured coverage and raw libSQL examples.
- **Firestore is followed in server code only**: server actions, route handlers and server renders, with the web SDK (`firebase/firestore`, `firebase/firestore/lite`) or the Admin SDK (`firebase-admin`, `@google-cloud/firestore`). Collections come from `firestore.rules` and from the paths in your code, with subcollections linked to their parent. Firestore has no schema, so fields are the ones seen in your writes, queries and `firestore.indexes.json`, without types. Reads, writes, transactions, batches (at `commit()`) and collection groups add edges. Calls in client components are counted in one note but not traced. Paths built at runtime, bulk writers, collection and document listings, and handles passed to unknown code produce unknowns. See the [validation results](docs/firestore-validation.md).
- **MongoDB is followed in server code only**, through Mongoose or the `mongodb` driver. Mongoose models and their fields come from `model('Name', schema)` calls, with relations from `ref`. Driver collections come from `collection('name')` on a client, a `Db` or `mongoose.connection` that Pabalu can trace: constants, imports, the `clientPromise` file, a global cache, or a local helper that returns one. A handle made in a class (a singleton getter, say) isn't followed, and every feature that uses it is flagged instead. Driver collections have no schema, so their fields are the ones seen in your inserts, filters and updates, without types. A query adds its read, or a Mongoose update or delete its write, only where it runs (awaited, `exec()`, returned, a consumed cursor). A query awaited twice counts once. When two Mongoose models store one collection, driver calls on it draw no edge and are flagged. Writes, `populate`, `$lookup`, `bulkWrite`, transactions and Mongoose middleware hooks add edges. Database names are not part of a collection's name: two databases with a same-named collection show as one. Change streams, GridFS, collection admin, `$out`/`$merge` and collection names built at runtime produce unknowns. Hono and other non-Next.js entry points apart from Express, Fastify, Koa and Nest.js are not read. See the [validation results](docs/mongodb-validation.md).
- **TypeORM is read from `@Entity` classes, not from a database.** Entities, columns, relations, `onDelete: 'CASCADE'`, `cascade` and `eager` come from the decorators in your source, and they count only when imported from `typeorm`. Pabalu follows `DataSource`, `getRepository`, `EntityManager`, `transaction` and query builders: reads, `save` (an upsert), `insert`, `update`, `delete`, `remove`, soft deletes, counters, loaded `relations`, relation keys in `where`, eager relations and cascading deletes. These stay unknown: raw `query()`, a `join` find option, `cascade: true` on a save, an entity argument it can't resolve, `createQueryRunner`, and a data source handed out through a `new Promise` that resolves it later (the common `getDataSource()` helper with `setTimeout`). `entities` globs in `ormconfig.json` and routes that load the data source with a dynamic `import()` are also unknown. Sequelize,
- **Sequelize is read from your model code, not from a database.** Models come from `sequelize.define(...)`, `class X extends Model` with `X.init(...)`, and `sequelize-typescript` `@Table` classes; relations from `hasMany`, `hasOne`, `belongsTo` and `belongsToMany` (with a `through` model). Table names are `tableName`, or Sequelize's default plural where the English rule is regular (names such as `Status` or `Person` get none rather than a guess). Pabalu follows reads (`findAll`, `findOne`, `findByPk`, `findAndCountAll`, `count`, and every model an `include` reaches), writes (`create`, `bulkCreate`, `update`, `destroy`, `upsert`, `findOrCreate`, instance `save`, `update` and `destroy`, association accessors), `onDelete: 'CASCADE'` deletes and transactions. These stay unknown: `sequelize.query()` and `literal()`, scopes, `sync()`, hooks on a written model, an include of a model with no association, and a model it can't resolve (such as `models[name]` or models set up at run time on `globalThis`). See [the validation](docs/sequelize-validation.md).
- **Knex and Kysely are read from migrations and Kysely's `DB` type, not from a database.** Tables, columns, keys and foreign keys (with `ON DELETE`) come from Knex migrations (`createTable`, `alterTable`, `foreign().references()`) and Kysely migrations (`schema.createTable(...).addColumn(... references ...)`), and Kysely tables also from the `DB` type given to `new Kysely<DB>()`. Pabalu follows `knex('table')`, `selectFrom`, `insertInto`, `updateTable`, `deleteFrom`, joins, subqueries, CTEs, `onConflict` and transactions, and adds a read or write only where the query runs (awaited for Knex, `execute()` for Kysely), plus the writes a cascade adds. `knex.raw`, Kysely's `sql` template, table names that aren't in the schema, tables created at run time and a Knex query changed in place after it was built are unknowns with a place. See the [validation results](docs/knex-kysely-validation.md).
- **Monorepos: workspace packages are followed.** Open the monorepo root, or one app inside it: imports of packages from `workspaces` or `pnpm-workspace.yaml` (their `exports`, `main` and deep imports, and each package's own tsconfig aliases) are read, so a Drizzle, Prisma or Knex data layer in `packages/db` is traced from the app. An app opened alone reads only the packages it depends on, shown under `_workspace/`. Packages outside the workspace, A tsconfig's `extends` (a relative file, a workspace package such as `@acme/tsconfig/base.json`, or an array) is followed for `baseUrl` and `paths`; tRPC procedures stay unknowns. See the [validation results](docs/monorepo-validation.md).
- **MySQL and SQLite are read from `.sql` files, not from a database.** Tables, columns, keys and foreign keys come from `CREATE`/`ALTER`/`DROP`/`RENAME` statements in files under folders such as `db`, `database`, `sql`, `migrations` or `sqlite`, or in a `schema.sql`, `init.sql` or `database.sql`, replayed in file name order. Queries sent through the six clients above add reads and writes on literal table names, plus the writes `ON DELETE CASCADE` adds. Anything else is an unknown with a place: query text built at run time, `WITH` statements, stored procedures, triggers (the table is flagged), callbacks, ORMs and query builders (TypeORM, Sequelize, Knex and Kysely have their own readers), the classic `mysql` package, `.sql` files outside the folders above, and schema text read from a file at run time. Drizzle projects keep the Drizzle reader. See [the validation](docs/sql-validation.md).
- **Supabase is read from `supabase/migrations` and `supabase/schemas`.** Pabalu never connects to your project, so changes made only in the dashboard are invisible. It doesn't check whether grants or policies are correct.
- **Some Supabase features are always unknown:** Storage, Realtime, Edge Functions, dynamic table names, and SQL it can't follow, such as `EXECUTE` inside a function.
- Page renders trace the default server page and local server components it renders. Layouts, metadata, client components, middleware, and scripts are outside this render trace.
- Other frameworks and ORMs are not parsed. A connected agent can add AI-read parts for them, always labelled.
- ML projects, hosted workspaces, chat, plugins, screen design, and real-time collaboration are outside the scope. The tool cannot edit source or write to GitHub. It does not run migrations.
- Very large scans can still hit resource limits. In the app, a local folder scan that reaches the 90-second limit keeps the features it traced and lists the rest as not traced. If the app reports a size limit, or the CLI or MCP server reports a time limit, open a smaller folder that includes the source and schema you want to inspect.

## How to read the evidence

- **Tries to** means the app sends a Supabase write that can fail or match no rows without throwing. **May** means the database can add it through a cascade, trigger, access rule, view or function.
- **Code facts** are what the scanner can derive from source. Declared relations and possible links are shown differently. An unknown includes a source location and a reason. Review unknowns before relying on a summary of reads and writes.
- **Decisions** are claims about why something was done. An AI reason written about existing code is labelled **AI, reconstructed** and can be wrong. A person can confirm a decision, and changes to its linked code can make it **Outdated**.
- **AI-read** parts come from your agent, not the parser. Pabalu checked that each cited file, line and quote exists, not that the claim is right. They are drawn dotted with an AI-read label in every theme. **Outdated** means the cited code changed since the agent read it; **broken** means the cited code is gone; **retired** means the parser now reads that code. An AI-read part, or a plan on one, never reaches **Matches code**. Notes on them always need a person.
- **Plans** describe proposed edits. **Matches code** means the parser verified the expected schema structure. It says nothing about runtime behavior, migration success, or intent. Logic changes, notes, and renames whose continuity cannot be proved require human review.

A package is unknown unless Pabalu lists it as data-free, so an unfamiliar library, SDK or workspace package shows as an unknown. `fetch` and the file system are not followed: features that use them say so, because data can change there. For listed packages and platform calls, the external-call assumption is that they cannot reach data unless the app passes them a client or a function that can reach one. A call with neither is shown as an external step. The safety sweep also checks callbacks passed through configured factories and wrappers. Dynamic code and effects outside this assumption can escape static analysis.

## Security model

The scanner reads source and config as data. It skips `.env*`, ignored files, dependencies and build output, and does not follow links outside the project. It never installs, imports, builds, or runs the scanned project. There is no telemetry. GitHub requests are made when you initiate GitHub actions.

Pabalu sends no code anywhere. AI-read facts come from your agent, so your agent's provider sees the code it reads, under your own account. Pabalu never lists or accepts citations into `.env*` or ignored files, and rejects any AI-read text that looks like a secret.

The local server binds to `127.0.0.1` and requires a per-run token for its API. It checks Host and Origin, limits request bodies, and uses a strict content security policy without CORS. Treat the printed session URL like a credential. GitHub tokens are stored in the OS keychain. Repository archives are extracted into temporary directories with path and size checks, and credentials are stripped from requests to redirect hosts.

Project records live in `.pabalu/`. Approvals, confirmations and scan baselines are stored per user outside the project. Approvals are a workflow guard, not a security boundary. A process with shell access can modify the source or forge local state. MCP exposes project tools over stdio with no shell tool; MCP replies label repository data as untrusted. See [SECURITY.md](SECURITY.md) for reporting.

## Set up a GitHub App for private repositories

<details>
<summary>Steps (only needed to scan private repositories)</summary>

1. In GitHub, open **Settings → Developer settings → GitHub Apps → New GitHub App**. Give the app a name and homepage URL. Disable the webhook if you do not need one.
2. Enable **Device Flow** in the app settings. Under repository permissions set **Contents** to **Read-only**. GitHub also grants read-only **Metadata**. Leave write permissions unset.
3. Create the app and install it on the account or organization that owns the repositories. Select the repositories to grant access to. The account signing in must also have access to those repositories.
4. Copy the app's **Client ID** from its settings. Set `PABALU_GITHUB_CLIENT_ID` in the terminal before launching the CLI. This flow uses no client secret or private key.

   PowerShell

   ```powershell
   $env:PABALU_GITHUB_CLIENT_ID = "your-client-id"
   node dist/cli/index.js
   ```

   Bash or Zsh

   ```sh
   export PABALU_GITHUB_CLIENT_ID="your-client-id"
   node dist/cli/index.js
   ```

5. Choose **Log in with GitHub**, then open the verification page and enter the displayed device code. Use the repository picker after sign-in. The CLI also offers `github login`, `github repos`, and `github logout`. Use GitHub's revoke page to revoke remote authorization.

</details>

## License

Pabalu is licensed under the [Apache License 2.0](LICENSE). If you redistribute it, keep the [NOTICE](NOTICE) file and mark the files you changed.

Exported HTML files include the viewer's code, so they carry its license and the notices for the packages bundled in it. The license does not apply to the projects you scan or to their code shown in an export.

## Status

> [!NOTE]
> This is an early release and is unpublished on npm. Windows was tested locally. Linux and macOS are untested for this release. The GitHub flow has tests with a simulated service and keychain. Login against a real GitHub App is untested.
