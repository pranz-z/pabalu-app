# Pabalu

*Kapampangan for "let them know".*

**Know what your AI built. Let it know what to change.**

Pabalu scans backend code in Next.js App Router and supported Laravel projects. It draws a system flowchart of the whole app, a structure view of the shared code, an infrastructure view of the config the app is set up with, a pipeline view of its CI and scripts, a data flow for each page, a database diagram, and a flowchart for each feature that you can also read as a sequence. Use Learn to follow what the code does, or use Design to sketch changes that you or your agent can implement. Explanations come from static analysis and templates. Pabalu never calls an AI model itself. If you connect your own agent, it can add AI-read parts for code Pabalu can't parse; those are always labelled, and Pabalu checks only that the code they cite exists.

## Run from source

Install Node.js 22.12 or newer and run these commands from a terminal.

```sh
git clone https://github.com/pranz-z/pabalu.git
cd pabalu
npm ci
npm run build
node dist/cli/index.js
```

On **Projects**, open a local folder or choose **Explore Pabalu itself** to inspect the bundled source for this build. The sample includes a saved scan. 37 AI-read facts, cited and checked for existence, not reviewed. The installer contains Pabalu source code. Distribution requires the owner’s approval. Open a feature to trace its flow, or choose **Pipeline** to inspect Pabalu’s CI workflow and npm scripts. The sample works offline. Choose **Learn** or **Design** after the first scan. For remote projects, expand **Open a GitHub repository**. You can also pass a path or a public GitHub URL directly.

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

Use **Projects** to switch between local folders, the sample, and GitHub repositories you have opened. Pabalu remembers the last view, selected feature, and mode for each project. Reopening loads the most recent saved scan. Use **Rescan** to pick up source changes. GitHub repositories remain read-only and need a connection for a new scan.

The library stores project locations and view settings beside your per-user preferences. Removing a library entry leaves the source and any `.pabalu/` design records in place.

## Make it yours

New profiles start in Blueprint, which follows the system’s light or dark setting. Existing profiles keep their saved theme. Choose **Customize** to switch themes or edit every color, change the font, text size, spacing and corners, and move, resize or hide panels. Detail sections can be reordered. **Export setup** saves it all as a file you can share. Unknowns and warnings stay visible in every setup.

Pabalu opens in its own window when Chrome or Edge is installed, and closing that window quits it. Use `--browser` for a normal tab.

## Learn and Design

- **Learn** shows what happens, the ordered steps and their source locations, then recorded decisions. Use System to see the areas of the app and which data each one shows or saves, then open an area to see its pages and tables, and open a page to see its data flow, Database to inspect relations, and Unknowns to see effects the scanner could not resolve. Expand a folded helper to see its supporting steps.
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

- Next.js App Router with Prisma, Drizzle, Supabase, Firestore, MongoDB (Mongoose or the `mongodb` driver), node-postgres (`pg`), or the Neon serverless driver in TypeScript or JavaScript. Entry points include route handlers, server actions, page renders, shared layouts, and `generateMetadata` exports. Shared entries link to pages beneath their layout in the App Router file tree. The analyzer follows supported local calls, including server-rendered data loading, and skips known presentation wrappers while following server children. It reports unresolved paths that could reach a backend effect.
- Laravel support starts with literal controller routes in `routes/web.php` and `routes/api.php`, direct Query Builder calls with a literal table, and simple Eloquent models with an explicit table. The analyzer uses supported `Schema::create` migrations, and shows route paths as declared in the route files. Dynamic routing, group prefixes, custom model behavior, service calls, and unsupported migrations produce unresolved findings. It reads PHP as text without running PHP, Composer, or Artisan.
- Local folders and public GitHub repositories can be opened as a guest. Private repository access uses an optional GitHub App. GitHub scans open read-only.
- Stack detection uses package dependencies, imports, configuration and schema paths. The analyzer resolves data access through each supported client it can trace.
- **PostgreSQL uses numbered migrations in `db/` or `db/migrations/`.** The analyzer follows single static SQL statements passed to supported clients' `.query()` methods, plus database functions and triggers defined in those migrations. Neon HTTP effects require consumption of the query. Other migration layouts, dynamic SQL, WITH statements, and unsupported client calls can produce unknowns. Resolution uses the project's schema files and assumes the default `public` schema for unqualified names.
- **Drizzle supports PostgreSQL, MySQL and SQLite, including Turso.** Tables come from exported TypeScript schema declarations. Pabalu follows executed selects, joins, inserts, upserts, updates, deletes, relational queries with nested `with`, transactions and batches. Building a query alone adds no read or write.
- Raw Drizzle `sql`, `$count`, dynamic table names and builders passed to unknown code produce unknowns. Drizzle migrations are outside the schema reader's scope. See the [validation results](docs/drizzle-validation.md) for measured coverage and raw libSQL examples.
- **Firestore is followed in server code only**: server actions, route handlers and server renders, with the web SDK (`firebase/firestore`, `firebase/firestore/lite`) or the Admin SDK (`firebase-admin`, `@google-cloud/firestore`). Collections come from `firestore.rules` and from the paths in your code, with subcollections linked to their parent. Firestore has no schema, so fields are the ones seen in your writes, queries and `firestore.indexes.json`, without types. Reads, writes, transactions, batches (at `commit()`) and collection groups add edges. Calls in client components are counted in one note but not traced. Paths built at runtime, bulk writers, collection and document listings, and handles passed to unknown code produce unknowns. See the [validation results](docs/firestore-validation.md).
- **MongoDB is followed in server code only**, through Mongoose or the `mongodb` driver. Mongoose models and their fields come from `model('Name', schema)` calls, with relations from `ref`. Driver collections come from `collection('name')` on a client, a `Db` or `mongoose.connection` that Pabalu can trace: constants, imports, the `clientPromise` file, a global cache, or a local helper that returns one. A handle made in a class (a singleton getter, say) isn't followed, and every feature that uses it is flagged instead. Driver collections have no schema, so their fields are the ones seen in your inserts, filters and updates, without types. A query adds its read, or a Mongoose update or delete its write, only where it runs (awaited, `exec()`, returned, a consumed cursor). Writes, `populate`, `$lookup`, `bulkWrite`, transactions and Mongoose middleware hooks add edges. Database names are not part of a collection's name: two databases with a same-named collection show as one. Change streams, GridFS, collection admin, `$out`/`$merge` and collection names built at runtime produce unknowns. Express and other non-Next.js entry points are not read. See the [validation results](docs/mongodb-validation.md).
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

## License

Pabalu is licensed under the [Apache License 2.0](LICENSE). If you redistribute it, keep the [NOTICE](NOTICE) file and mark the files you changed.

Exported HTML files include the viewer's code, so they carry its license and the notices for the packages bundled in it. The license does not apply to the projects you scan or to their code shown in an export.

## Status

This is an early release and is unpublished on npm. Windows was tested locally. Linux and macOS are untested for this release. The GitHub flow has tests with a simulated service and keychain. Login against a real GitHub App is untested.
