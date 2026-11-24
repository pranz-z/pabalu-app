# System flowchart: design

Date: 2026-11-24. Status: draft for the owner's approval.
Mockups: scratch screens from the brainstorming session (not kept in the repo).

## Why

The owner learns an app more easily from the familiar whole-system diagrams
(system flowchart, data flow, structural, behavioural, infrastructure) than
from Pabalu's step-by-step feature diagrams, which hold too much at once. The
current App map, the only overview, is "too crowded and confusing".

The same diagrams should also be where changes are planned over MCP: the owner
adds a page, connects it to the database, an agent builds it, and Pabalu checks
the code against the plan.

This document covers the **first** of those diagrams, the system flowchart. The
other four are separate projects, in this order: data flow, structural,
behavioural, infrastructure. Each gets its own design.

## Goals

- One overview of the whole app that a beginner can read at a glance: on the
  owner's gym site (16 pages, 19 tables, 41 features) it shows about a dozen
  boxes, not dozens.
- Clicking an area opens that area: its pages and the real tables each one
  shows or saves.
- The overview hides detail but never an effect: anything Pabalu could not
  confirm is still counted and visible.
- In the Design view, a person or an agent can plan a new page and connect it
  to tables, and the rescan says whether the built code matches the plan.
- The agent sees the same picture the person sees, through MCP.

## Non-goals

- The data flow, structural, behavioural and infrastructure diagrams.
- Naming outside services such as Stripe. The scan records outside effects by
  reason ("Uses fetch, which Pabalu doesn't follow"), not by service; naming
  services needs scanner work and belongs to the data flow diagram.
- Any change to the scanner or the saved-scan format.
- Generated names. Pabalu has no AI; good names come from a person or an
  agent.

## Anti-goals (a failure even if it works)

- The overview gets as crowded as the App map it replaces.
- Grouping or summarising hides an effect: a write, a "may write" from the
  database (cascade, trigger, function), an outside effect or an unknown.
- A plan shows as matching when the built code does more than the plan said
  (for example, it also deletes rows) without saying so.
- Opening the view, or clicking between areas, is noticeably slower than
  switching features (measured on 0.8.1: 0.06 to 0.28 s on one of the owner's apps).

## Approaches considered

1. **One shared "system view" function computed from the existing scan
   (chosen).** A pure function turns `ProjectFacts` into areas, data groups,
   links and counts. The window draws it; a new MCP tool returns it. New
   change kinds reuse the proposal and check machinery. Nothing in the
   scanner or the saved scans changes.
2. Compute the view in the scanner and store it in the scan. Ready sooner, but
   it changes the saved-scan format, adds work to every scan (scan speed was
   the owner's last complaint) and mixes what the code does with how it is
   drawn.
3. A separate free-drawing plan canvas. Flexible, but the agent would have to
   interpret drawings and Pabalu could not check the code against them,
   which is what makes MCP editing trustworthy.

The owner chose 1.

## What the owner decided

- **Shape:** mockup A, opening to mockup B on click.
  - Overview: "People using the site" at the top, one box per area of the
    app, the data groups at the bottom, arrows between areas and groups.
  - Area view: the area's pages on the left, the real tables they use on the
    right, one arrow per page and table.
- **Data groups:** tables are grouped by how the schema links them. A new
  group is named after its main table ("Order + 4 more"). A person or an
  agent over MCP can rename a group; the name is saved with the project.
  When a named group's tables change, the name is marked as possibly out of
  date.
- **Building approach:** 1 above.
- **Areas:** pages are grouped by address automatically (with single-page
  areas folded into "Other pages"), and a person or an agent over MCP can
  move a page into another area or a new one, and rename areas. This is the
  same idea as naming data groups: the automatic answer is honest, and a
  person or an agent makes it read the way they think about the app.

## Proposed defaults (the owner did not object; confirm on review)

- The system flowchart **replaces the App map** in the navigation. Notes
  already attached to App map groups keep working: area ids stay
  `'/' + first route segment`, the id the App map and `noteTarget` `group`
  use today.
- Feature boxes appear nowhere in this view. Clicking a page in the area view
  selects the page, as today, and its features stay one click away.
- Entry points with no page (API route handlers, actions not linked to a
  page) form an area named "API and background".
- An "Outside services" row sits beside the data groups: one box per kind of
  outside effect found, linked to the areas that reach it.
- A plan arrow always ends at a table, not a group. Dropping one on a group
  in the overview asks which table.

## How it works

### The system view function

A pure function, in shared code so both the web bundle and the MCP server use
it:

`systemView(facts: ProjectFacts, names: GroupNames): SystemView`

It returns:

- **Areas.** Pages are grouped by the first segment of their route (route
  groups in parentheses are ignored, as `mapGroups` does). `/` is its own
  segment. If that gives more than 8 areas, areas with a single page fold
  into one area, "Other pages". Features not on any page form "API and
  background", except features that have a route of their own (API
  handlers, Laravel routes), which join the area of their route's first
  segment, so a Laravel app is not one big area. If folding still leaves
  more than 8 areas, the smallest areas fold too until 8 remain (builder's
  call). A page with no features still appears in its area, with no arrows.
  Each area has an id, a name, its pages, and its counts:
  unknown effects, outside effects.
- **Data groups.** Every table in exactly one group (see Grouping below).
  Each group has an id, its tables, its automatic name, and the saved name
  if there is one, flagged when it may be out of date.
- **Links.** Area to group, page to table and area to outside service, each
  with how it is used:
  - `shows`: one of the area's or page's features reads the table, including
    `mayRead` (reads that access rules, views or database functions can
    add), drawn the same way but labelled "may show".
  - `saves`: a feature writes the table directly.
  - `may save`: a write the database adds (a write with `via`: cascade,
    trigger, function). It is drawn dashed and never merged into `saves`.
  - Both directions on one pair become one arrow, "shows and saves".
- **Counts** are taken from the features linked to each page. A feature on
  pages in two areas counts in both, and the view says so where totals are
  shown.

The overview arrow from an area to a group is the union of its pages' links
to that group's tables. The area view is the same data, not summarised.

### Grouping tables

The automatic grouping must be deterministic (same scan, same groups) and
must keep the overview small. Linking every table connected by a relation
does not work: on the gym site `User` is linked to almost everything, which
would make one group of 19 tables.

Requirements for the builder's algorithm:

- Every table is in exactly one group.
- Use `declaredRelations` only. `possibleRelations` are guesses and must not
  decide groups.
- A hub table (linked to many others, such as `User`) does not pull its
  neighbours into one group; it can be its own group or join its closest
  cluster.
- Aim for about 3 to 8 groups on a project of the gym site's size, none much
  larger than 6 tables.
- A table with no relations can join a group of tables used by the same
  pages, or stay alone.
- The automatic name is the group's main table plus the count of the rest
  ("Order + 4 more"). The main table is the one with the most relations
  inside the group; ties by name.

### Saved names

Group names and area names are labels, not code, so they are stored with the
workspace's other non-code data (like the diagram layout), not as changes.

- Stored per project: group key, name, author (person or agent).
- The key is the sorted list of the group's tables at naming time. When a
  later scan groups tables differently, the name follows the new group that
  shares the most tables with the old one, and is marked "may be out of
  date" until someone renames or confirms it.
- Areas can be renamed the same way. Their key is the area id.

### Moving pages between areas

- Stored with the names: page route, target area id, author.
- Moving a page to an area id that does not exist yet creates that area. Its
  automatic name is its first page's route until someone names it.
- An area left with no pages disappears. A saved name for it is kept, so
  moving a page back restores it.
- A moved page whose route no longer exists in the scan is dropped from the
  view and listed once as "moved page no longer found", so the move is never
  applied silently to something else. A page renamed in code is a new page
  and starts in its automatic area.
- Moves apply before the "more than 8 areas" folding, and folding never
  undoes a move: a page placed by hand stays where it was put.
- Moves never change what a page shows or saves, only where it is drawn.
  The area id used for existing `group` notes is the automatic one, so notes
  stay attached when a page moves.

### New changes for planning

Two new operations in `src/changes/operations.ts`, checked in
`src/changes/inspect.ts` like the others:

- `add_page { route }`.
  - Valid when no page has that route.
  - Matches when a scanned page has that route.
- `connect_page { route, table, use: 'shows' | 'saves' | 'shows_and_saves' }`.
  - Valid when the table exists, or a ready `add_table` plan names it, and
    the page exists or a ready `add_page` plan names its route.
  - Matches when the page exists and its features show and/or save the table
    as planned.
  - When the page does more than its plans say, the change goes to
    `needs_human_check` and the detail lists the difference. Examples: it
    saves a table no plan mentions, it has a `may save` effect, or it has
    unknown effects.

The new MCP tools:

- `get_system`: read-only, returns the system view (areas, groups with
  names, links, counts) in the same shape the window uses.
- `name_group { group, name }` and `name_area { area, name }`: save a name.
- `move_page { route, area }`: place a page in an area (new or existing).
  Repository text stays untrusted as with every other tool; names go through
  the same safe-text checks as notes.

`propose_change` accepts the two new operations. `list_changes` and
`check_changes` need no new tools.

### In the window

- The overview and the area view are drawn with the existing React Flow
  canvas and the dagre layout in `web/graphs.ts`.
- Selection: the area's arrows bold, the rest faded, as in the mockup.
- A breadcrumb (App ▸ Community) returns to the overview.
- Each area box shows its ⚠ count of unknown effects.
- In the Design view, plans show as dashed boxes and arrows. The area view
  has a way to plan a page (route and table uses). Connecting a planned page
  to a table uses the canvas's existing connect gesture.
- Group and area names are editable in the Design view, and pages can be
  moved to another area there (for example from the page's details panel).
- In the Learn view, the same diagram is read-only.

## Left to the builder

- The grouping algorithm, within the requirements above.
- The short labels for outside-effect boxes, derived from their reasons.
- Exact layout, spacing, colours and the plan-a-page form, using the existing
  design system.
- How `mapGroups` and `appGraph` are retired or reused.
- Tests. At least:
  - the system view on fixture projects;
  - deterministic grouping;
  - no effect lost between the area view and the overview;
  - both new change kinds through propose, check and needs-human-check;
  - name drift after a regrouping;
  - moving pages, including to a new area, emptying an area, and a moved
    page that disappears from the scan;
  - a timing check on a large project.

## Checked against

A scan of one of the owner's apps, a gym site (0.8.1), used for the mockups: 16 pages, 19
tables, 41 features, two `/api/auth` handlers with no page. With the area
rule above it gives 5 areas: `/events`, `/checkout`, `/community`, `/staff`,
and "Other pages" (6 single-page areas folded in), plus "API and background".
The mockup's "Public site" and "Sign in / up" were hand-made; with this
design they are what a person or an agent gets by moving `/`, `/gym`,
`/plans` into one area and `/sign-in`, `/sign-up` into another, then naming
them.
