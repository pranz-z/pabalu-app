# Feature steps in the diagram editor: design

Date: 2026-11-25. Status: approved by the owner.

## Why

The draw.io-style editor (0.15.0) covers the Database, an open System area,
Infrastructure and Pipeline. The feature step flowchart, where logic changes are
planned, still uses forms. This puts it in the same editor.

## Behaviour

- In Design mode, a feature's **Steps** diagram opens in the editor. The Sequence view
  stays read-only.
- Palette: **Step** and **Note**. Both are dropped onto a step.
  - Step dropped on a step plans `add_step` after it, with the typed text.
  - Note dropped on a step plans a note on that step.
  - A drop that is not on a step gets a notice, not a guess.
- Connector: a line drawn from step A to step B plans `reconnect_step`. A must already
  lead somewhere. With one outgoing line it replaces that; with several, a menu asks
  which line to replace. A line to a step A already leads to is refused.
- Delete on a step in the code plans `remove_step`; on a planned step it removes the
  draft. The entry step cannot be removed.
- Renaming a planned step changes its text. A step in the code cannot be renamed:
  Pabalu cannot tell a reworded step from a remove plus an add.
- Undo, multi-select, snap, zoom, copy and paste, the checklist and "Mark done by hand"
  work as in the other views. Pasting a step plans another step after the same step.
- Checking is unchanged: add, remove and reconnect are checked against the scan, and
  logic changes need a human check.

## Not in this release

Page flow and Structure editors (next), a state diagram.
