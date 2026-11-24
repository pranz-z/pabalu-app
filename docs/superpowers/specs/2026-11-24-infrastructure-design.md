# Infrastructure diagram: design

Date: 2026-11-24. Status: draft for the owner's approval.

## Why

The owner learns an app more easily from whole-system diagrams than from
Pabalu's step-by-step feature diagrams. The System view (0.9.0), the page data
flow (0.10.0), the structure view (0.11.0) and the sequence (0.12.0) are the first
four. The fifth is an operational and infrastructure diagram. The owner chose the
**first half** first: where the app runs and what it connects to. The second half,
how it is built and checked (CI workflows and scripts), is a separate project.

The owner also plans changes on these diagrams over MCP, and chose planning a
**service connection** ("add Stripe" as a box), knowing most of those plans will end
at "needs human check".

Unlike the earlier diagrams, this one needs the scanner to read files it ignores
today: config files and the names in `.env.example`.

## Goals

- One picture of where the app is set up to run and what it connects to: hosting,
  the app and its middleware, the database, and outside services, each with the
  file it was read from.
- The environment variables the app expects, by name only, and whether each is
  listed, read by code, or both.
- Honesty about what files can say: every box says "seen in config", never
  "running", and a missing piece is shown as "not found in config".
- In the Design view a person or an agent can plan a service connection, and the
  rescan says whether the files show it.
- The agent sees the same picture through MCP.
- Feature results are untouched, so every existing check keeps its output.

## Non-goals

- The CI and scripts half of the owner's request.
- What is actually deployed, any cloud account, any deploy history.
- Any value of an environment variable. Pabalu reads names only.
- Reading a `.env` file. Only `.env.example`, `.env.sample`, `.env.template` and
  `.env.dist` are read.
- Docker Compose service graphs and cloud templates.
- Guessing services from package names outside a fixed table.

## Anti-goals (a failure even if it works)

- A secret value stored, shown, logged or sent: from `.env.example`, from code or
  from a config file.
- A box that says an app "is hosted on" or "uses" something that no file says.
- A package that is not in the table shown as a known service.
- A missing hosting or database config hidden instead of shown as not found.
- The new reading changes any feature result, or makes a scan noticeably slower.

## Approaches considered

1. **A config reader that runs once per scan and saves its result with the scan, as
   an optional addition (chosen).** It works for GitHub projects as well as folders.
   Older saved scans lack the field.
2. Read the config files from disk when the view opens. Simpler, but it does not
   work for GitHub projects or saved scans, which do not keep the files.
3. Guess services from a long package list with no evidence shown. It risks false
   facts, and the owner's rule is never to show a wrong fact.

The owner chose 1.

## What the owner decided

- The first half first.
- Plan a **service connection** (option 2 of three).
- Build approach 1.
- Defaults the owner accepted by going ahead (confirm on review):
  - A new "Infrastructure" item in the left navigation, after Structure.
  - Boxes: Browser; Hosting, only when a config file says so; the App with its
    middleware; Database; Outside services from the app's dependencies.
  - Environment variable names only, from `.env.example` and from `process.env.NAME`
    in the code.
  - A project with no hosting config shows "Hosting: not found in config".

## How it works

### Reading the files

`discover` in `src/engine/project/files.ts` today reads source files, schemas,
migrations and `package.json`, and skips every file whose name starts with `.env`.
It gains a second, separate map of **config files**:

- `wrangler.jsonc`, `wrangler.json`, `wrangler.toml`, `vercel.json`, `netlify.toml`,
  `fly.toml`, `render.yaml`, `railway.json`, `railway.toml`, `Dockerfile`,
  `docker-compose.yml`, `docker-compose.yaml`, `compose.yml`, `compose.yaml`
  and `supabase/config.toml`, at the project root or one level down where a monorepo
  keeps them;
- `.env.example`, `.env.sample`, `.env.template` and `.env.dist`, the only `.env*`
  files that are read.

The config map is kept apart from `files`. It is never given to the TypeScript
compiler, to the feature analysis, to the source viewer or to the saved scan. The
rules that already apply (ignore files, symlinks, size) apply to it. Any other
`.env*` file is skipped exactly as now.

A new pure function `readInfrastructure(sources, config): Infrastructure` in
`src/engine/infrastructure/index.ts` turns the two maps into the facts below, and
the contents of the config map are dropped afterwards. `scanProject` calls it once,
in the main thread, after the features are done, and sets an optional
`infrastructure` field on `ProjectFacts`. Workers are unchanged.

### The facts

`ProjectFacts.infrastructure?: Infrastructure`, additive and optional:

- **hosting**: `{ id, label, evidence }[]` from the config files above (`wrangler.*`
  Cloudflare, `vercel.json` Vercel, `netlify.toml` Netlify, `fly.toml` Fly.io,
  `render.yaml` Render, `railway.*` Railway, `Dockerfile` or compose "Container"),
  and from the dependencies `@cloudflare/next-on-pages`, `@opennextjs/cloudflare`
  and `@vercel/*`. Empty when nothing is found.
- **app**: the detected stack (the existing `stack`), plus **middleware**: the file
  (`middleware.ts` or `src/middleware.ts`, any supported extension) and its matcher
  when `export const config = { matcher: ... }` is a literal string or array of
  string literals; otherwise `matcher: undefined` and the picture says "matcher not
  read".
- **database**: `{ id, label, evidence }[]` from the Prisma datasource `provider`,
  a `supabase/` folder, and the existing PostgreSQL stack detections.
- **services**: `{ id, label, kind, evidence }[]` from the dependency names in
  `package.json` that appear in a fixed table kept in the repository
  (`src/engine/infrastructure/services.ts`): at least Stripe, Resend, Nodemailer,
  SendGrid, Twilio, OpenAI, Anthropic, AWS SDK packages, Firebase, Upstash, Cloudinary,
  Vercel Blob, Supabase and Cloudflare packages. `kind` is `payments`, `email`,
  `sms`, `ai`, `storage`, `cloud`, `database` or `other`. Only the name is kept, never
  a version. The count of other dependencies is not shown as services.
- **variables**: `{ name, listed, read, files, service?, public }[]`: names from the
  example files (`listed`) and from `process.env.NAME`, `process.env['NAME']` and
  `import.meta.env.NAME` in source (`read`), with the files they were seen in.
  `service` links a variable to a service or the database when its name starts with
  the service's upper-case key (`STRIPE_` to Stripe; `DATABASE_URL`, `DIRECT_URL`
  and `POSTGRES_` to the database); `public` is true for `NEXT_PUBLIC_` and `VITE_`
  names, which reach the browser.
- Every item has `evidence: { file, line }[]`.

### The view

`infrastructureView(facts, changes)` is not needed; the window draws
`facts.infrastructure` directly, as the structure view does with its function. A
small pure function `infrastructureGraph(infra, dense, changes)` in `web/graphs.ts`
draws:

- rows: Browser; Hosting (or a dashed "Hosting: not found in config"); the App with
  a note for its middleware; then Database and each service, five to a row;
- arrows: Browser to Hosting "requests", Hosting to App "runs", App to Database
  "reads and saves", App to each service "uses". Direction means nothing more than
  "the app's code refers to it";
- a warning mark on a box whose variables are listed but never read, or read but not
  listed; the details panel says which.

The details panel for a box lists its evidence files and its variables with
"listed", "read" or both, and "reaches the browser" for public ones.

A saved project with no `infrastructure` field shows "Rescan to read configuration"
instead of a picture. The saved-view values gain `infrastructure`.

### Planning a service

One new operation in `src/changes/operations.ts`, checked in
`src/changes/inspect.ts`:

`add_service { name }`, with `name` of up to 60 characters from letters, digits and
`@ . / _ -` and spaces, passed through the same safe-text checks as notes.

- Valid always; it needs no page.
- The place is `package.json` line 1, the base hash is `['add_service', name
  lowercased]`, before "&lt;name&gt; is not in the infrastructure", after "&lt;name&gt; is
  in the infrastructure". None of them depend on what the scan finds, so a plan
  never reads as moved or conflicting once the service shows.
- **Matches** when a `services` or `hosting` or `database` entry has a label or id
  equal to the name, ignoring case, or a service's dependency is an exact match or a
  scoped package's last segment.
- **Needs a person** when no entry matches but a variable's name contains the name
  in upper case (`STRIPE` in `STRIPE_KEY`): the detail says "Only a variable name
  mentions it. Pabalu can't tell whether it is used."
- **Pending** otherwise.

A plan that matches shows as a solid box; one that is not built yet shows as a dashed
box labelled "Planned service".

### MCP

- `get_infrastructure`: read-only, returns `facts.infrastructure` or an error
  `This scan has no infrastructure facts. Rescan the project.` when the field is
  missing.
- `propose_change` accepts `add_service`. Its description gains "Use add_service to
  plan a service connection."
- The server instructions gain one sentence pointing to `get_infrastructure`.

## Left to the builder

- How the GitHub path hands the config files to the reader, and the exact one-level
  monorepo rule.
- The services table's contents beyond the list above, and the matcher parsing, as
  long as no value is read or kept and nothing outside the table is called a service.
- Layout, wording and the details panel.
- Tests. At least:
  - the reader on fixtures: each hosting file, a Prisma datasource, a `supabase/`
    folder, a dependency in the table and one outside it, a middleware with a literal
    matcher and one without, variables listed only, read only and both, a public
    variable;
  - no value is ever kept: an example file with a value, and a source line with a
    default (`process.env.X ?? 'secret'`), leave only the names; the whole facts
    object serialised contains no value;
  - a `.env`, `.env.local` and `.env.production` are never read;
  - feature results are identical with and without the reader (compare a scan of a
    fixture with the reader switched off);
  - the parallel scan still equals the single-thread scan;
  - a saved scan without the field loads and the view says to rescan;
  - `add_service` through propose, ready, check: matched by a dependency, matched by
    a config, needs a person from a variable, pending, bad names;
  - the MCP tool, including the missing-field error;
  - the window graph: rows, not-found hosting, dashed planned service, warning marks;
  - a timing check that the reader adds little to a large scan.

## Checked against

The owner's apps (0.12.0, names only; no `.env` file was opened). One has
`wrangler.jsonc`, a `supabase/` folder and `.env.example`: its diagram has Cloudflare
as hosting, Supabase as the database and the names from its example file. One has a
`.github/workflows` file, which this half does not read. One has `middleware.ts`. One
has only `.env.example` and a Prisma schema: its hosting box reads "not found in
config" and its database comes from the Prisma provider.
