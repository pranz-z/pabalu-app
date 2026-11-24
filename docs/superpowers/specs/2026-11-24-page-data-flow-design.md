# Page data flow: design

Date: 2026-11-24. Status: draft for the owner's approval.

## Why

The owner learns an app more easily from whole-system diagrams than from
Pabalu's step-by-step feature diagrams. The System view (0.9.0) is the first of
those. The second is a data flow diagram, and the owner wants to read it
**starting from a page**: what happens to what someone types or clicks on this
page, and what the page shows.

The owner also plans changes on these diagrams over MCP. The change they named
for this one is adding an outside service call to a page.

This is the second of five diagrams. The structural, behavioural and
infrastructure diagrams are separate projects.

## Goals

- For one page, one picture: who triggers it, which tables it shows and saves,
  and which outside services it calls.
- The page is one box. Detail rides on the arrows, so the picture stays simpler
  than the feature diagrams. The features behind an arrow are one click away.
- Direction is shown: reads point toward the page, saves point away from it.
- Nothing is hidden: unknown effects are counted on the page box, effects the
  database adds are "may" and dashed, and outside calls are listed.
- In the Design view a person or an agent can plan an outside service call on a
  page, and the rescan says whether the built code matches.
- The agent sees the same picture through MCP.

## Non-goals

- A whole-app data flow diagram.
- Form field names. The scan knows a form fires an action, not which fields it
  has.
- Conditions such as "needs a signed-in user". Stating them in plain words risks
  a wrong fact.
- Naming the address of a `fetch`. Option 2 of the owner's choice, recording the
  address in the scanner, is not part of this project and can come later.
- Any change to the scanner or the saved-scan format.
- Remembering which page was open when the app was last closed.

## Anti-goals (a failure even if it works)

- An outside call drawn with a direction of data. Pabalu cannot tell what is sent
  or received, so the arrow only says "calls".
- A package Pabalu cannot see inside shown as harmless. It stays counted as an
  unknown effect everywhere it already is.
- A plan shown as matching when the service named in the plan was never found in
  the code.
- An effect on the page that appears in the System view but not in this diagram.
- Opening a page's data flow is noticeably slower than switching features
  (0.28 s measured in 0.8.1).

## Approaches considered

1. **A shared `pageFlow` function computed from the existing scan (chosen).**
   The window draws it, and a new MCP tool returns it. Planning adds one change
   kind to the existing pipeline. Scans are untouched.
2. Fold every page's flow into the System view. One function fewer, but
   `get_system` would grow with every page and the two diagrams would share one
   object.
3. Trim the existing feature diagrams down to a page. It reuses the explanation
   code, but the result stays feature-shaped, which is the "too much" the owner
   wants to get away from.

## What the owner decided

- Read the diagram **from a page**.
- The change to plan on it is **adding an outside service call to a page**.
- Build approach 1.
- **No scanner change.** A package is matched by its name. A plain `fetch` always
  goes to a person to confirm.
- Defaults the owner accepted by going ahead (confirm on review):
  - It opens from a page's details panel in the System area view ("Open data
    flow"), with a breadcrumb back (App ▸ area ▸ page).
  - The page is one box. Tables are shown one by one for pages that use up to
    about ten, and by data group with a count for pages that use more.
  - Labels: reads by the page itself are "shown on page"; reads and saves by an
    action or handler carry its name ("Start checkout saves"); effects the
    database adds are dashed "may".
  - Outside services: a package shows by name, `fetch` shows as "Uses fetch", and
    planned services show dashed.

## How it works

### The page flow function

A pure function in shared code, used by both the web bundle and the MCP server:

`pageFlow(facts: ProjectFacts, file: string): PageFlow | undefined`

`file` is `Page.file`; two pages can share an address through route groups, so
the address alone is not a key.

It returns:

- **page**: route, file, and the area id the System view puts it in.
- **entries**: what starts something on this page, one per action or handler
  among the page's features whose triggers include a form action, an event, a
  call or a fetch. Each has the feature id and its display name. These are the
  "Person submits X" arrows.
- **tables**: every table a feature of the page reads, `mayRead`s or writes, once
  each, with the data group the System view puts it in.
- **flows**: arrows between the page and a table, each with:
  - `direction`: `toPage` for reads, `fromPage` for saves;
  - `kind`: `shown` (read by a render feature), `read` (read by an action or
    handler), `saves`, `maySave` (a write with `via`), `mayShow` (from
    `mayRead`);
  - `label`: "shown on page", "read when &lt;name&gt; runs", "&lt;name&gt; saves",
    "may save", "may show";
  - the feature ids behind it, so a click can open them.
- **outside**: one entry per distinct outside effect or named package across the
  page's features: `id` (the scan's reason text, the same id the System view
  uses), `label`, `kind` (`fetch`, `files` or `package`) and the feature ids.
  A package entry comes from an unknown effect whose reason reads "Uses
  &lt;name&gt;, which Pabalu can't see inside"; that unknown is still counted.
- **unknowns**: the total unknown effects of the page's features, the same number
  the System view shows for the page.

A feature on the page counts once even when several of its steps touch the same
table. The union of `flows` for a page matches the System view's `pageLinks` for
that page (see Tests).

### Tables above the limit

For a page using more than ten tables, `tables` and `flows` are given per data
group: one entry per group the page touches, with its tables listed and the
union of the uses. The limit is a constant the builder may tune from real
projects.

### Planning an outside call

One new operation in `src/changes/operations.ts`, checked in
`src/changes/inspect.ts` like `connect_page`:

`add_outside_call { route, service }`

- `service` is a name of up to 60 characters from letters, digits and
  `@ . / _ -` and spaces, passed through the same safe-text checks as notes.
- Valid when the page exists, or a ready `add_page` plan names its route.
- The place, base hash and before/after text follow the rules `connect_page`
  uses: they never depend on whether the page is built, so a plan does not read
  as moved or conflicting once the page exists. Before: "&lt;route&gt; has no
  planned call to &lt;service&gt;". After: "&lt;route&gt; calls &lt;service&gt;".
- **Matches** when a package entry in the page's `outside` has a name equal to
  the service, ignoring case. A scoped package also matches by its last path
  segment (`@acme/pay` matches `pay`). No other trimming is done: `stripe-js` does
  not match `stripe`. The result goes to `needs_human_check`, not `matches_code`,
  when the page also does more than its plans say, with the same extras
  `connect_page` lists (a write no plan mentions, a `may save`, unknown effects).
  The detail also says "Pabalu can see this package is used, but not what it sends
  or receives."
- **Needs a person** when no package matches but the page has a `fetch` outside
  effect: the detail says "The page calls out with fetch. Pabalu can't tell
  where. Check that it is &lt;service&gt;." A fetch that was already on the page
  before the plan also lands here; that is a request to confirm, not a wrong
  fact.
- **Pending** otherwise.

### MCP

- `get_page_flow { route, file? }`: read-only, returns the `PageFlow`. If several
  pages share the address and `file` is missing, it returns an error listing the
  files.
- `propose_change` accepts `add_outside_call`. Its description gains "Use
  add_outside_call to plan an outside service call."
- The server instructions gain one sentence pointing to `get_page_flow`.

### In the window

- The page's details panel in the System area view gets an "Open data flow"
  button. The data flow opens in the same view area, with the breadcrumb App ▸
  area ▸ page. Which page is open is not saved with the project view; reopening
  falls back to the area.
- The diagram uses the existing React Flow canvas and the "system" row layout in
  `web/graphs.ts`. Both directions must be distinguishable: a table that a page
  both reads and saves needs two clearly separate arrows, not one overlapping
  line.
- Arrow colours follow the System view (blue shows, orange saves, purple both)
  and dashes mean "may". Words in the labels and the details panel carry the same
  meaning.
- Clicking an arrow or table selects it. The details panel lists the features
  behind it with buttons to open them, and the tables' details as today.
- In the Design view the diagram has a "Plan an outside call" form (service
  name) and draws the plan as a dashed box. A planned page or call that is not
  built yet shows dashed, like in the System area view. The existing
  connect-to-table form and gesture work from the page box here too.
- In the Learn view the diagram is read-only.

## Left to the builder

- The picture's exact layout and label wording within the rules above.
- The ten-table limit.
- The regular expression that reads a package name from an unknown effect.
- Whether the page box opens its features list in the details panel.
- Tests. At least:
  - `pageFlow` on fixtures: a page with a render and an action, a handler called
    from a page, `mayRead`, a `via` write, a package unknown and a `fetch`;
  - direction and kind of every arrow;
  - the flow's arrows equal the System view's `pageLinks` for the same page;
  - the unknown count equals the System view's;
  - the over-limit grouping;
  - `add_outside_call` through propose, ready, check: matched package, fetch to a
    person, nothing found, planned page, extras, and rejection of an unknown page;
  - the MCP tool, including the ambiguous-address error;
  - a timing check on a large project.

## Checked against

A scan of one of the owner's apps (a gym site, 0.9.0). Its `/checkout` page has
two features: an action "start checkout" that reads User, MembershipTerm, Plan,
Order and Promo and saves User and Order, and a render that reads User,
MembershipTerm, Order and Plan and has one unknown effect. The flow for it has
one entry ("Start checkout"), five tables, "shown on page" arrows for the
render's four reads, "Start checkout saves" for User and Order, and one unknown
effect on the page box. No outside effects, so none are drawn.
