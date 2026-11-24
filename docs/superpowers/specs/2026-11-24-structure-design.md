# Structure diagram: design

Date: 2026-11-24. Status: draft for the owner's approval.

## Why

The owner learns an app more easily from whole-system diagrams than from
Pabalu's step-by-step feature diagrams. The System view (0.9.0) and the page data
flow (0.10.0) are the first two. The third is a structural diagram. The owner is
not sure what question it should answer beyond "how the system works, how it is
structured", and chose a **layered picture**: areas at the top, the shared code
they go through in the middle, and the data at the bottom.

The owner also plans changes on these diagrams over MCP, and chose planning a
shared file for a page.

This is the third of five diagrams. The behavioural and infrastructure diagrams
are separate projects.

## Goals

- One picture of how the backend code is layered: which shared files each area
  of the app goes through, and which data those files read and save.
- Opening a shared file answers "what would changing this touch?": the areas and
  features that rely on it.
- Nothing is hidden: unknown effects are counted on the files that hold them,
  effects the database adds are "may" and dashed, and every table effect that
  the System view shows for an area is still reachable in this picture.
- In the Design view a person or an agent can plan "this page's code goes
  through this file", and the rescan says whether the built code matches.
- The agent sees the same picture through MCP.

## Non-goals

- A full import graph: UI components, helpers that no traced feature reaches, and
  type-only imports. That would need the scanner to record every import, which
  changes saved scans and every baseline. It can be a separate project.
- What a shared file does. An arrow says code goes through it, nothing more.
- Any change to the scanner or the saved-scan format.
- Renaming or regrouping files and folders. They are named by the code.

## Anti-goals (a failure even if it works)

- An arrow read as "imports" or "depends on". It only says traced code goes
  through the file.
- A table effect that the System view shows but this picture drops.
- An effect drawn from the wrong place: a step in an entry file shown as if a
  shared file did it.
- Folders of a large app drawing as a hairball: shared files are grouped when
  there are many.
- Opening the view is noticeably slower than switching features (0.28 s measured
  in 0.8.1).

## Approaches considered

1. **A shared `structureView` function computed from the existing scan
   (chosen).** The window draws it, and a new MCP tool returns it. Planning adds
   one change kind to the existing pipeline. The scanner is untouched.
2. Teach the scanner to record every import. A fuller picture, but it changes
   the scanner and saved-scan format, adds work to every scan, and re-baselines
   every check.
3. Add layers to the page data flow function: one function fewer, but only
   page-sized, never the whole app.

## What the owner decided

- A **layered picture**: areas, shared code, data.
- Plan **a shared file for a page**.
- Build approach 1.
- Defaults the owner accepted by going ahead (confirm on review):
  - A new "Structure" item in the left navigation, next to System.
  - Layer 1 reuses the System areas, layer 3 reuses the System data groups.
  - Arrows from a file to a data group use the colours and dashes of the System
    view; unknown effects are counted on each file.
  - Above about a dozen shared files they group by folder, with a count, and
    clicking a folder opens its files.
  - Opening a file lists the areas and features that rely on it.

## How it works

### The structure view function

A pure function in `src/explain/structure.ts` (it uses `featureName`), used by
both the web bundle and the MCP server:

`structureView(facts: ProjectFacts, labels?: SystemLabels): StructureView`

It builds on `systemView(facts, labels)` so areas and data groups are exactly the
System view's.

- **Files a feature goes through** are the union of the files of its nodes and of
  its `frameTable`, minus the feature's own entry file (`feature.file`). A file
  that is one feature's entry file can still be shared code for another feature.
- **Shared files** are all such files across all features, one entry each:
  `path`, `folder`, the ids of the features that go through it, the areas of those
  features, and its `unknowns` (the count of unknown steps whose file is this
  file).
- **Area to file links**: an area links to a file when a feature of that area goes
  through it. A feature in two areas counts in both, as in the System view.
- **File to data links**: a step of kind `read` or `write` located in a shared
  file gives that file a link to the data group of the step's table: `shows` for a
  read, `saves` for a write without `via`, `maySave` for a write with `via`.
  Flags merge per (file, group) as in the System view.
- **Area to data links** cover the steps that sit in a feature's own entry file:
  they are the same kind of link, drawn from the area.
- **May reads** (`mayRead`) cannot be placed in a file, so they stay on the
  area, as `mayShow` links from the area to the group.
- **Grouping by folder**: when there are more than `structureFileLimit` (12) shared
  files, the entries are folders with the number of files; each folder has the
  files it holds. The limit is a constant the builder may tune from real
  projects.
- **Completeness rule**: for every `areaLinks` entry of the System view, either a
  direct area-to-group link or a path area, file, group exists in the structure
  view with the same flags set. A feature whose steps are not in any traced file
  (its effect has no `file`) is linked directly from its area.

### Planning a shared file

One new operation in `src/changes/operations.ts`, checked in
`src/changes/inspect.ts` like `connect_page`:

`add_shared_file { route, file }`

- `file` is a path relative to the project: no leading `/` or drive letter, no
  backslash, no `..` segment, at most 200 characters, ending in `.ts`, `.tsx`,
  `.js`, `.jsx`, `.mts` or `.mjs`, and passing the same safe-text checks as notes.
- Valid when the page exists, or a ready `add_page` plan names its route.
- The place, base hash and before/after text follow the rules the other page plans
  use: they never depend on whether the file or page is built. Before: "&lt;route&gt;
  does not go through &lt;file&gt;". After: "&lt;route&gt; goes through &lt;file&gt;".
- **Matches** when a feature of the page goes through the file (the same union as
  above) and the file is not that feature's own entry file. No extras are listed:
  the plan says nothing about data, so it does not judge it.
- **Pending** otherwise.

### MCP

- `get_structure`: read-only, returns the `StructureView`.
- `propose_change` accepts `add_shared_file`. Its description gains "Use
  add_shared_file to plan a shared file for a page."
- The server instructions gain one sentence pointing to `get_structure`.

### In the window

- "Structure" in the navigation opens the view. The saved view values gain
  `structure`, so reopening a project returns to it.
- The diagram uses the existing canvas and the "system" row layout in
  `web/graphs.ts`: a row of area boxes, rows of shared files, rows of data
  groups. Areas and data groups look as they do in System. A file box shows its
  name, its folder and a ⚠ count when it holds unknown effects.
- Selecting an area focuses it: the arrows of other areas fade, as in System.
- Selecting a file or folder shows, in the details panel, the areas and features
  that go through it with buttons to open them, and the data groups it reads and
  saves. A feature that is also an entry point for its file's own steps is listed
  once.
- In the Design view the diagram has a "Plan a shared file" form (page address and
  file), and draws the plan as a dashed file box under the page's area. The
  existing connect gesture is not used here.
- In the Learn view the diagram is read-only.

## Left to the builder

- The exact layout, wording of details, and the folder limit.
- How a file under two folders' names reads in the folder grouping.
- Whether the details panel shows file paths relative to the project or with
  their folder collapsed.
- Tests. At least:
  - `structureView` on fixtures: a feature through two files, a feature whose
    own file is another feature's shared file, a read and a write inside a shared
    file, a write with `via`, a `mayRead`, an effect in the entry file, an unknown
    step in a file;
  - the completeness rule against `systemView(...).areaLinks` on the gym-shaped
    fixture;
  - the over-limit folder grouping and that no file is lost;
  - a feature shared by two areas;
  - a project with no features;
  - `add_shared_file` through propose, ready, check: matched, pending, an entry
    file does not count, a planned page, a bad path, an unknown page;
  - the MCP tool;
  - the window graph: layers, faded arrows, dashed may arrows, a planned file;
  - a timing check on a large project.

## Checked against

A scan of one of the owner's apps (a gym site, 0.10.0): 41 features reach 36
files, nine of them in one shared folder. The "start checkout" action goes
through its action file, then an access file, an auth file, a billing file and the
database client. In this view the shared files are the access, auth, billing and
database client files; the action file is the entry file of that feature and is
not drawn as shared code for it. The billing file's own read and write steps give
it links to the data groups holding the order tables.
