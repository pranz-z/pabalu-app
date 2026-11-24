# Sequence diagram: design

Date: 2026-11-24. Status: draft for the owner's approval.

## Why

The owner learns an app more easily from whole-system diagrams than from
Pabalu's step-by-step feature diagrams. The System view (0.9.0), the page data
flow (0.10.0) and the structure view (0.11.0) are the first three. The fourth is
a behavioural diagram. The owner chose a **sequence** (who does what, in order)
over a state diagram, and chose to show **only the crossings**: the points where
something moves between columns. A state diagram can follow later.

The owner also plans changes on these diagrams over MCP, and chose planning with
the **existing "add step" change**, anchored to a message.

This is the fourth of five diagrams. The infrastructure diagram is a separate
project.

## Goals

- For one feature (an action, a handler or a page render), one picture of what
  happens in order: the person starts it, code crosses into other files, reads and
  saves reach the database, calls reach the outside, and the response goes back.
- It stays much smaller than the feature step diagram: a message appears only for
  a crossing, not for every step.
- Nothing is hidden: every table the feature reads or saves is a message, effects
  the database adds are "may" and dashed, unknown effects are messages to an
  "Unknown" column, and the count of checks left out is shown.
- In the Design view a person or an agent can plan "add a step after this" on any
  message, using the existing change.
- The agent sees the same picture through MCP.

## Non-goals

- Return arrows, timing, loops, retries and "alt" blocks. Branches appear only as
  notes and "if" labels.
- The exact order things run. The sequence follows the order the scan lists the
  steps, and says so ("in code order").
- A state diagram.
- Opening a lifeline to see its inner steps. The feature step diagram stays one
  click away for that.
- Any change to the scanner or the saved-scan format.

## Anti-goals (a failure even if it works)

- Code order presented as run order.
- A table read or save that the feature diagram shows but the sequence leaves
  out.
- "Responds" read as "succeeds": a feature that always fails would still end in a
  response message.
- A diagram as dense as the step diagram it replaces.
- Opening it is noticeably slower than switching features (0.28 s measured in
  0.8.1).

## Approaches considered

1. **A shared `featureSequence` function computed from the existing scan
   (chosen).** The window draws it, and a new MCP tool returns it. Planning reuses
   the existing add-step change. The scanner is untouched.
2. Reuse the step diagram's condensing code and redraw it sideways. Less new code,
   but the result stays as detailed as the diagram the owner found too much.
3. Teach the scanner to record the exact call order. More precise than code order,
   but it changes the scanner and saved scans and means re-checking every result.

## What the owner decided

- A **sequence** first; a state diagram later.
- **Only the crossings**; checks and early stops become notes.
- Plan with the **existing add-step change**.
- Build approach 1.
- Defaults the owner accepted by going ahead (confirm on review):
  - A "Steps | Sequence" switch above the diagram in a feature's view.
  - Lifelines left to right: Person, the feature's own file, the shared files it
    crosses into (up to six, the rest in "Other files"), Database, Outside.
  - Unknown effects are messages to an "Unknown" column and counted at the top.
  - The diagram is labelled "in code order".

## How it works

### The sequence function

A pure function in `src/explain/sequence.ts` (it uses `featureName`, `guardFor`,
`stopConsequence` and `branchCondition`), used by both the web bundle and the MCP
server:

`featureSequence(feature: Feature): FeatureSequence`

It returns:

- **lifelines**, each with `id`, `kind` (`person`, `entry`, `file`, `files`,
  `database`, `outside`, `unknown`) and `label`. The `entry` lifeline is the
  feature's own file. A `file` lifeline is a file the steps cross into. At most six
  `file` lifelines appear, in the order they are first crossed into; the rest fold
  into one `files` lifeline ("Other files"). `outside` and `unknown` appear only
  when used.
- **items**, in order, each a `message` (`from`, `to`, `text`, `may`, `count`) or a
  `note` (`on`, `text`). Every item has a `stepId`, the id of the flow step it
  comes from, which is what "add a step after this" uses, and the step's `file` and
  `line`.
- **unknowns**: the number of unknown steps, the same as the feature's
  `unknowns.length`.
- **otherChecks**: the number of check steps that gave no note.
- **order**: always `'code'`.

### What becomes a message or a note

Steps are taken in the order of `feature.nodes`.

- **Start:** the first message is Person to the entry lifeline, "submits &lt;name&gt;"
  for an action or form, "sends &lt;method&gt; &lt;route&gt;" for a handler, or "opens
  &lt;route&gt;" for a render, using the feature's triggers and `featureName`.
- **Crossing into a file:** when the file of a step differs from the file of the
  step before it, a message goes from the lifeline of the earlier file to the
  lifeline of the new file, "calls &lt;call name&gt;" when the new step is an external
  call with a name, otherwise "goes into &lt;file name&gt;".
- **Read or save:** a `read` step is a message from its file's lifeline to
  Database, "reads &lt;table&gt;"; a `write` step is "saves &lt;table&gt;", or "may save
  &lt;table&gt;" (dashed) when the step has `via`.
- **Outside:** each of the feature's `outside` effects is a message to Outside,
  "calls &lt;label&gt;" (the System view's label), placed after the last step in the
  same file at or before its line, or at the end when there is none.
- **Unknown:** each `unknown` step is a message to Unknown, with its reason.
- **Notes:** a check that `guardFor` turns into a guard is a note on its file's
  lifeline: "stops if &lt;condition&gt;: &lt;consequence&gt;". A stop that redirects,
  returns not-found, denies or requires authorisation is also a message from its
  file's lifeline to Person, "redirects to …" / "returns not found" / "denies
  access" / "requires sign-in". Other checks add to `otherChecks`.
- **End:** one message from the entry lifeline to Person, "responds", last.
- **Merging:** consecutive messages with the same `from`, `to` and `text` merge
  into one with a `count`, shown as "×N".

### Planning

No new change kind. A message or note carries `stepId`; in the Design view,
selecting one gives an "Add a step after this" button that opens the existing
add-step form with `after` set to `stepId` and the feature chosen. The change goes
through the existing pipeline and, like other flow changes, lands in
`needs_human_check`.

### MCP

- `get_sequence { id }`: read-only, `id` a feature id as in `get_feature`; returns
  the `FeatureSequence` with the feature's id and name. An unknown id returns an
  error as `get_feature` does.
- The server instructions gain one sentence pointing to `get_sequence`. The
  add-step planning needs no new text.

### In the window

- The feature view gets a "Steps | Sequence" switch above the diagram; the choice
  is kept while moving between features. The saved project view needs no change:
  the switch is not saved.
- The diagram shows the lifelines as column headings with a dashed vertical line
  under each, messages as horizontal arrows in order, notes as small boxes on a
  lifeline, and "in code order" and the unknown and "other checks" counts above
  it. How it is drawn (the React Flow canvas or a drawn component) is the
  builder's call, with two rules: it must scroll or fit at a phone width, and the
  same items must be available as a text list below it for screen readers.
- Arrow colours follow the earlier diagrams (blue shows, orange saves, purple
  both) for the messages to Database, and dashes mean "may".
- Selecting a message or note shows its file and line in the details panel with
  the source, and in the Design view the "Add a step after this" button.
- In the Learn view the diagram is read-only.

## Left to the builder

- The drawing technique and exact layout and wording within the rules above.
- How a message for a step in an expanded helper reads when the call name is
  missing.
- Tests. At least:
  - `featureSequence` on fixtures: an action that submits, checks, calls into a
    shared file, reads and saves, and redirects; a page render; a handler;
    a `via` write; an unknown step; an outside effect; a guard note; merging;
    more than six files folding into "Other files"; a feature with no steps;
  - completeness: every table in the feature's `reads` and `writes` is a message
    to Database, with `may` set exactly for `via` writes;
  - the count of unknown steps equals the feature's;
  - ordering: messages follow `nodes` order, and the response is last;
  - the MCP tool, including the unknown-id error;
  - the window: the switch, the lifelines, a dashed may message, the text
    list, and "Add a step after this" opening the add-step form with `after` set;
  - a timing check on the largest feature of a large project.

## Checked against

A scan of one of the owner's apps (a gym site, 0.11.0). Its "start checkout"
action goes through its action file, then an access file, an auth file, a billing
file and the database client, reading and saving the order tables. Its sequence has
the person submitting, calls into the access, auth and billing files, messages to
Database for each table it reads and saves, notes for its guards, and a final
response. A "finish checkout" action has well over a hundred steps, so the
sequence merges repeats and counts the checks it leaves out.
