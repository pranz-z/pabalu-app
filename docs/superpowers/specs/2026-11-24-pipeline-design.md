# Pipeline diagram: design

Date: 2026-11-24. Status: draft for the owner's approval.

## Why

The owner learns an app more easily from whole-system diagrams than from
Pabalu's step-by-step feature diagrams. The System view, the page data flow, the
structure view, the sequence and the infrastructure view (0.9.0 to 0.13.0) are the
first five. This is the second half of the infrastructure request: how the app is
built and checked. The owner wants **both** the pipeline (what runs when code is
pushed) and the project's scripts (what can be run by hand), in one picture.

The owner also plans changes on these diagrams over MCP, and chose two small plans:
a script, and a CI step for a script.

## Goals

- One picture of the pipeline: triggers, the jobs they start with their runners and
  time limits, the steps in order, and the project's scripts beside them, with an
  arrow wherever a step runs a script.
- Scripts that no CI step runs are visible as such.
- Schedules (cron) are visible wherever the files declare them.
- Honesty: every box says "seen in config"; Pabalu cannot tell whether a run passed.
- In the Design view a person or an agent can plan a script and a CI step, and the
  rescan says whether the files show them.
- The agent sees the same picture through MCP.
- Feature results and infrastructure facts are untouched.

## Non-goals

- Other CI systems (GitLab CI, CircleCI, Azure Pipelines, Jenkins). GitHub Actions
  only; the rest can follow.
- Whether runs passed, how long they took, deploy status or logs.
- Any secret value. Secrets appear by name only (`secrets.NAME`).
- The inside of reusable workflows or composite actions; a `uses:` step is shown as
  that step.
- Evaluating expressions or expanding a matrix.
- Deciding what a custom command means (`make test`).

## Anti-goals (a failure even if it works)

- A secret value stored, shown, logged or sent, from a workflow, a command or a
  schedule.
- A step shown as running a script when its text does not (a comment is not a step).
- A cron schedule described in words that are wrong.
- A workflow that could not be read drawn as if it were empty.
- The new reading changes any feature result, or makes a scan noticeably slower.

## Approaches considered

1. **A pipeline reader that runs once per scan and saves its result with the scan, as
   an optional addition, beside the infrastructure reader (chosen).**
2. Read the workflow files when the view opens: does not work for GitHub projects or
   saved scans.
3. Plan from scripts only and skip workflows: loses the pipeline half.

And for reading YAML: (a) a small reader of the common workflow shape; (b) the `yaml`
package (chosen); (c) skip workflow files.

## What the owner decided

- **Both** halves in one picture.
- Plan **both a script and a CI step**.
- Read YAML with the **`yaml` package**. Approving this design is not approval to
  install it: the builder checks its version, licence and maintainers first and asks
  the owner before installing.
- Defaults the owner accepted by going ahead (confirm on review):
  - A new "Pipeline" item in the left navigation, after Infrastructure.
  - Triggers on the left, jobs in the middle with their steps in order, scripts beside
    them with an arrow wherever a step runs one, scripts no step runs marked.
  - Secrets by name only; script commands through the same secret redaction as other
    repository text.

## How it works

### Reading the files

`discover` in `src/engine/project/files.ts` already keeps a separate map of config
files. It also keeps `.github/workflows/*.yml` and `.github/workflows/*.yaml`, at that
exact path, in the same map. That map is never given to the compiler, the feature
analysis, the source viewer or the saved scan's `sources`. `package.json` is already
in the source map, and `vercel.json` and the `wrangler.*` files are already in the
config map.

A new pure function `readPipeline(sources, config): Pipeline` in
`src/engine/pipeline/index.ts` turns them into the facts below, and the contents of
the config map are dropped afterwards. `scanProject` calls it once, in the main
thread, next to `readInfrastructure`, and sets an optional `pipeline` field on
`ProjectFacts`. Workers are unchanged.

### The facts

`ProjectFacts.pipeline?: Pipeline`, additive and optional:

- **workflows**: one per file, `{ file, name, triggers, jobs, readable }`. A file the
  `yaml` package cannot parse has `readable: false`, no jobs, and is also listed in
  `unreadFiles`. `name` is the workflow's `name` or its file name.
- **triggers**: from `on`, which may be a string, a list or a map. Each is
  `{ kind, label, detail?, line }` with `kind` one of `push`, `pull_request`,
  `schedule`, `manual`, `release`, `other`. A push trigger's detail lists its
  branches and tags, a schedule's detail is its raw cron text. The label for a cron
  uses plain words only for the exact shapes `M H * * *` ("every day at HH:MM UTC")
  and `M H * * D` with one weekday; every other cron shows as `cron <text>`. GitHub
  cron times are UTC, and the label says so.
- **jobs**: `{ id, name, runsOn, timeoutMinutes?, needs, matrix, steps, line }`. `name`
  is the job's `name` or its id. `runsOn` is a list of strings; an expression shows as
  `(expression)`. `matrix` is true when `strategy.matrix` exists.
- **steps**: `{ name?, uses?, run?, line, scripts, secrets }`. `run` is the first line of
  the command, at most 200 characters, passed through the redaction below. `scripts`
  is the names of package scripts the step invokes, read from every command line of
  `run` (split on newlines, `&&`, `||` and `;`): `npm run NAME`, `npm run-script NAME`,
  `pnpm NAME` and `pnpm run NAME`, `yarn NAME` and `yarn run NAME`, `bun run NAME`, and
  `npm test`, `npm start`, `npm stop` and `npm restart` as `test`, `start`, `stop`,
  `restart`. `secrets` is the names in `${{ secrets.NAME }}` anywhere in the step.
- **scripts**: `{ name, command, runBy }`, one for each entry of `scripts` in
  `package.json`. `command` is redacted. `runBy` lists `{ file, job, step }` for every
  step that invokes it.
- **schedules**: `{ source, cron, target?, line }` from each workflow schedule, from
  `crons` in `vercel.json` (`target` is the path) and from `triggers.crons` in
  `wrangler.jsonc`, `wrangler.json` or `wrangler.toml`. A wrangler JSON file is read
  with comments removed outside strings. A file that cannot be read is listed in
  `unreadFiles`.
- **unreadFiles**: workflow and config files that could not be read.

Redaction: a command, a step's `run` line, or a cron text that does not pass the
repository's `safeText` check is replaced by `[redacted]`, as every other repository
text is.

### The view

A small pure function `pipelineGraph(pipeline, dense, changes)` in `web/graphs.ts`
draws, in rows:

- triggers (from workflows and from `schedules`), each trigger of a workflow joined to
  that workflow's jobs by an arrow "starts";
- jobs, each with its runner, time limit, step count and `needs` ("after &lt;job&gt;" as
  an arrow between jobs), and its steps in order in the box detail, shortened after
  eight;
- scripts, each joined by "runs" from the jobs whose steps invoke it. A script no step
  invokes reads "not run by CI". A script that a step invokes but that does not exist
  in `package.json` shows in the job detail as "runs &lt;name&gt;, which is not in
  package.json".

When there are no workflows the middle row is a dashed box, "No CI workflow found in
config". A project with `readable: false` workflows shows them as dashed boxes
"&lt;file&gt; could not be read". A saved project with no `pipeline` field shows "Rescan to
read configuration" instead.

The details panel for a job lists its steps (name, `uses` or the run line) with their
secret names; for a script its command and which steps run it; for a trigger its
detail and file.

### Planning

Two operations in `src/changes/operations.ts`, checked in `src/changes/inspect.ts`:

- `add_script { name }`: `name` of up to 60 characters from letters, digits and
  `: _ . -`, passed through safe text.
  - Valid always. The place is `package.json` line 1, the base hash is
    `['add_script', name]`, before "There is no script &lt;name&gt;", after "There is a
    script &lt;name&gt;".
  - **Matches** when `pipeline.scripts` has the name. The command is not judged.
  - **Pending** otherwise.
- `add_ci_step { script }`: the same name rules.
  - Valid always (it may come with an `add_script`). The place is `.github/workflows`
    line 1, the base hash is `['add_ci_step', script]`, before "No CI step runs
    &lt;script&gt;", after "A CI step runs &lt;script&gt;".
  - **Matches** when any step of any readable workflow has the name in `scripts`.
  - **Pending** otherwise. Triggers, jobs and order are not judged.

Both ignore whether the other exists; a plan for a CI step does not require the
script yet.

### MCP

- `get_pipeline`: read-only, returns `facts.pipeline` or the error `This scan has no
  pipeline facts. Rescan the project.` when the field is missing.
- `propose_change` accepts `add_script` and `add_ci_step`. Its description gains "Use
  add_script and add_ci_step to plan scripts and CI steps."
- The server instructions gain one sentence pointing to `get_pipeline`.
- The saved-view values gain `pipeline`.

### The dependency

`yaml` is added to `dependencies` in `package.json`, pinned to an exact version. Its
licence text is added to `licenses/` and listed in `NOTICE`, and `desktop/build.js`
ships it with the installer, as was done for the Postgres parser. It is used by the
engine only, not by the web bundle.

## Left to the builder

- The exact YAML handling of odd shapes, as long as nothing unreadable is drawn as
  empty and no value is kept.
- The cron wording within the rule above.
- Layout, wording and the details panel.
- Tests. At least:
  - the reader on a workflow with push and pull request triggers, two jobs, `needs`, a
    matrix and a `uses` step; a cron schedule in each of the three shapes; `on` as a
    string and as a list; an unparseable file;
  - script detection for each invocation form, in a multi-line `run` and after `&&`,
    and not in a comment or in the text of a `name`;
  - secrets by name only: a `${{ secrets.X }}` in `env`, `with` and `run`; a command
    holding a token-shaped value is `[redacted]`; the serialised facts contain no
    secret value;
  - scripts: `runBy`, a script no step runs, a step running a script that is not in
    `package.json`;
  - vercel and wrangler schedules, with comments in the wrangler JSON;
  - feature results and infrastructure facts identical with and without workflow files;
  - the parallel scan still equals the single-thread scan;
  - `add_script` and `add_ci_step` through propose, ready, check, and bad names;
  - the MCP tool, including the missing-field error;
  - the window graph: rows, the no-workflow box, an unreadable workflow, a script no
    step runs, a planned script and a planned CI step as dashed boxes;
  - a timing check that the reader adds little to a large scan.

## Checked against

One of the owner's apps (0.13.0): a single workflow `CI` that runs on pushes to `main`
and on pull requests, with a job "Verify" (checkout, a guard step, Node 24, install,
lint, typecheck, test, build) and a job "E2E (Playwright)". Its scripts are `dev`,
`build`, `start`, `lint`, `typecheck`, `test`, `test:watch`, `test:e2e` and `format`.
The picture shows `lint`, `typecheck`, `test` and `build` run by the Verify job, and
`dev`, `start`, `test:watch` and `format` marked "not run by CI". The other four apps
have scripts and no workflow, so their picture has the scripts and "No CI workflow
found in config".
