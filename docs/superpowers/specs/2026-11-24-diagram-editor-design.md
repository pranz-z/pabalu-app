# Diagram editor: design

Date: 2026-11-24. Status: draft for the owner's approval.

## Why

Design mode edits diagrams through forms in the side panel, plus dragging a box by its
grip and connecting boxes on a few views. The owner wants editing to **look and work
like draw.io**: a shape palette, dragging shapes onto the canvas, connecting by
dragging from a box's edge, typing on a box, a properties panel, undo and redo,
multi-select, snap to grid, a zoom bar and the usual keyboard shortcuts.

It is for **planning changes**. With an AI agent connected over MCP, the agent builds
the plan and Pabalu checks the code against it. Without one, a person makes the
changes in the code and marks the planned changes by hand. Both ways use the same
planned changes Pabalu already has.

## Goals

- A draw.io-style editor in Design mode: toolbar on top, shape palette on the left,
  canvas in the middle, properties panel on the right (the owner's layout A).
- Every shape or connector drawn is saved as a planned change, so agents can build it
  and Pabalu can check it. Planned boxes stay dashed until the code shows them.
- All of the owner's chosen tools: dragging shapes from the palette, connecting by
  dragging from a box's edge, typing on a box to rename it, a properties panel, undo
  and redo, multi-select, snap to grid, a zoom bar and keyboard shortcuts (Delete,
  Ctrl+Z, Ctrl+C, Ctrl+V).
- Without an agent: "Mark done by hand" on a planned change, and "Export checklist".
  A rescan still says whether the code agrees with a change marked by hand.
- First diagrams: Database, the System area view, Infrastructure and Pipeline.

## Non-goals

- Free-form shapes, notes or arrows with no meaning to the code, styling (colours,
  fonts, rotation), swimlanes, layers, freehand, page tabs, a minimap.
- Importing or exporting `.drawio` files, and embedding draw.io (it would send
  diagrams to an outside website).
- Real-time collaboration.
- Pasting a box that is already in the code (that would plan something that exists).
- The Structure view, the page data flow and the feature step diagrams: they come
  after, because their changes depend on order or position.
- Any change to the scanner or the saved-scan format. No new dependency.

## Anti-goals (a failure even if it works)

- An editor action that changes code, or a box on the canvas with no saved planned
  change behind it.
- Undo that deletes a change a person has since marked ready or approved, or that an
  agent may already be building.
- A change marked done by hand shown as if the code confirmed it.
- Editing becoming impossible without a mouse: the forms remain, and the palette and
  properties work from the keyboard.
- A slower diagram: the canvas must stay smooth with about 60 boxes.

## Approaches considered

1. **Build on the canvas Pabalu already uses (chosen).** React Flow already supports
   dropping a shape from outside, connection handles, a selection box, snap to grid,
   key handling and zoom. Add the toolbar, palette and properties panel, and a thin
   command layer that turns each action into a call to the planned-change system and
   keeps the undo list.
2. Switch to a drawing library such as tldraw or Excalidraw: a whiteboard feel, but a
   large new dependency, a separate shape model needing a bridge to planned changes,
   and every diagram redone on top of it.
3. Embed draw.io: ruled out, it sends diagrams to an outside website.

## What the owner decided

- The editor is for planning changes, done by an agent or by hand.
- "Mark done by hand" and "Export checklist" both.
- Layout A, with all the listed tools.
- Database, System area view, Infrastructure and Pipeline first.
- Approach 1.

## How it works

### The shell

In Design mode, on a supported diagram, the canvas area becomes:

- **Toolbar**: undo, redo; select and connect tools; zoom (a percentage menu with 50,
  75, 100, 150 and Fit); grid on or off with snap; "Copy for agent" (the existing
  prompt); "Export checklist".
- **Palette** (left): the shapes and connectors the current diagram can plan, each
  shown as a small thumbnail with its name. A shape that the diagram cannot plan is
  hidden, not greyed. The palette is the same in the keyboard-only path: Enter or Space
  on a palette item adds it at the centre of the canvas.
- **Canvas**: the existing diagram, with a dotted grid (20 px, matching the current
  background), a selection rectangle by dragging on empty canvas, and panning with the
  middle mouse button, Space plus drag, or the scroll bars. Ctrl and the mouse wheel
  zoom.
- **Properties panel** (right): see below.

The Learn view and the diagrams not in the first list keep today's behaviour and the
existing "Create a change" form. Under 900 px wide the palette becomes a menu button
and the properties panel a drawer.

### Shapes and connectors, by diagram

Every drawn thing is one planned change, using existing change kinds. A shape asks for
its name by typing directly on the new box; Enter saves it as a draft, Escape throws it
away and creates nothing.

| Diagram | Shapes | Connectors |
|---|---|---|
| Database | Table (`add_table`); Field, dropped onto a table (`add_field`, type chosen in the properties panel); Note, dropped onto a table | Relation between two tables (`add_relation`, field name typed on the line) |
| System, an open area | Page (`add_page`); Table (`add_table`); Outside call, dropped onto a page (`add_outside_call`, service name typed); Note, dropped onto a page | Page to table: shows, saves, shows and saves (`connect_page`), chosen from a small menu where the line ends |
| Infrastructure | Service (`add_service`) | none |
| Pipeline | Script (`add_script`); CI step, dropped onto a script (`add_ci_step`) | none |

- Deleting a box in the code asks first, then plans its removal only where a change
  exists: a table (`remove_table`), a field (`remove_field`), a relation
  (`remove_relation`). Other code boxes cannot be deleted from the editor.
- Renaming an existing box plans a rename only where a change exists: a table
  (`rename_table`), a field and a relation. Renaming a planned box replaces its draft
  change.
- A new connection to a planned box that is still a draft is allowed (a person drew
  both). Marking the connection ready marks the boxes it depends on ready first, so an
  agent never sees a connection without its boxes. Today only ready plans count; the
  rule widens to drafts written by a person.
- Dropped and moved boxes keep their positions in the existing saved layout, with the
  grid snap applied when it is on.

### Selecting, copying and moving

- Click selects; Shift or Ctrl click adds; dragging on empty canvas draws a selection
  rectangle; Ctrl+A selects all planned boxes.
- Dragging a selected box moves every selected box together. Arrow keys nudge by one
  grid step, or one pixel with Alt.
- Ctrl+C and Ctrl+V copy and paste **planned** boxes only. A pasted planned table or
  page gets a free name by adding a number (`Class2`), and it is a new draft change; a
  connection between two copied boxes is copied too.
- Delete or Backspace deletes the selected planned boxes, with the same confirmation
  the Changes list asks before deleting a ready change, and asks before planning the
  removal of code boxes as above.

### Undo and redo

The window keeps an undo list for the open diagram. One entry is one user action, which
may hold several changes (a multi-select move, a paste, a delete of several boxes).
Entries cover: creating, deleting, renaming and connecting planned boxes, and moving
boxes.

- Undoing a creation deletes that draft change; redoing it creates it again with a new
  id.
- Undoing a delete creates the changes again.
- Undoing a move restores the previous positions.
- An entry is skipped, with a message in the toolbar, when one of its changes has since
  become ready, approved or done, or when it was written by an agent. Those are deleted
  explicitly from the properties panel.
- "Mark ready", "Back to draft", "Mark done by hand" and "Mark not done" are buttons,
  not undo entries.
- The list is cleared when the person leaves the diagram or rescans.

### The properties panel

For one selected box:

- its kind and name (editable for planned and renameable boxes), its saved location,
  and for a planned box its before and after text;
- for a planned box its state as a badge (Draft, Ready, Pending, Needs human check,
  Matches code, Done, Conflict) and the actions that apply: **Mark ready**, **Back to
  draft** (a ready change nobody approved), **Approve**, **Mark done by hand**, **Mark
  not done**, **Delete**;
- "Checked against code: not yet, or matches, or does not match";
- for a box already in the code, today's details, plus the plans the editor can start
  from it ("Plan a rename", "Plan a removal", "Add a note").

For several selected boxes: the count, and Mark ready, Back to draft and Delete for all
of them. The existing "Create a change" form stays under "Advanced: create a change by
form", for keyboard-only use and for kinds the palette does not cover.

### Marking by hand and the checklist

Server side, in the planned-change system:

- `done` may be set by a person on a ready, pending or "needs human check" change, not
  only on "needs human check" as now. The change gets `markedByHand: true`.
- A change marked done by hand is still checked on every rescan. When its check says
  the code matches, nothing more is said. When the check can decide and the code does
  not match, its detail reads "Marked done by you. The code does not show it yet." and
  it keeps the state Done. A change whose kind a check cannot decide (flow steps,
  notes) is never reported as disagreeing.
- New transitions: `unready` (a ready change nobody approved goes back to draft) and
  `undone` (a done change goes back to ready).
- `changeView` over MCP gains `markedByHand`, so an agent can tell.

"Export checklist" opens a dialog with plain text (Markdown) and two buttons, Copy and
Download. One line per planned change, in the order they were made:

```
- [x] Add table Class: matches the code
- [x] Add page /classes: marked done by you
- [!] Add service Stripe: marked done by you, the code does not show it yet
- [ ] Add script db:seed: planned
```

Each line is followed by the change's location. Nothing in it is anything the change
records did not already hold.

### The command layer

A module in `web/` turns each action into change-system calls and holds the undo list:
`createChange`, `deleteChange`, `replaceChange` (rename), `connect`, `move`, `paste`,
`transition`, each returning the new change ids, and `undo` and `redo` working from the
entries above. It owns the mapping from a planned change to the id of its node in the
current diagram, because each diagram names its planned boxes differently. Every call goes through the existing
`workspace/change`, `workspace/change-action` and `workspace/layout` routes, plus the new
transitions.

## Left to the builder

- Palette thumbnails, icons, colours and spacing, within the draw.io look.
- The small menu for a connector's meaning and the inline text box on a shape.
- How React Flow's handles, selection and key handling are configured.
- Whether the command layer is one module or a small set, and the confirmation wording.
- Tests. At least:
  - the command layer with a fake change API: create, delete, rename, connect, paste
    and move, each undone and redone; a multi-box action as one entry; a skipped undo
    for a change that became ready, approved, done or agent-written;
  - the palette and connector mapping for each of the four diagrams;
  - a connection to a draft box, and marking it ready readies its boxes first;
  - `done` by hand from ready, pending and needs-human-check, `unready` and `undone`,
    and the rescan detail when the code does not match, not said for undecidable kinds;
  - the checklist text for every state;
  - the pasted name getting a free number;
  - the window in a real browser: drag a shape from the palette and name it, connect two
    boxes, rename, undo and redo, multi-select and move, snap to grid, Ctrl+C and Ctrl+V,
    Delete, the zoom menu, the properties panel actions, and keyboard-only adding;
  - a timing check that dragging stays smooth with about 60 boxes.

## Checked against

The owner's mockup A: toolbar, palette, canvas and properties panel, with a planned page
`/classes` connected to a table `Class` ("shows") and a planned table `Booking`
("saves"), and a planned `Stripe` service. In the System area view this is three planned
changes (`add_page`, `add_table`, `add_service` through an outside call) and two
`connect_page` changes. A person without an agent builds them, marks each "done by hand",
and the checklist ticks them, flagging any the code does not show.
