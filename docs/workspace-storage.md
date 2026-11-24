# Workspace storage

## Project library

The Projects screen stores one local metadata record per saved project in
`library/` beside `preferences.json`. The record holds the canonical folder
path or GitHub repository and ref, the last-opened date, and the last view,
selected feature and mode.

Each successful scan stores a versioned snapshot in `scan-cache/` beside the
library. The local snapshot contains the scan facts and bounded source excerpts
used by the diagrams and explanations. Opening a project uses its last saved
result and **Rescan** refreshes it from source. An older library entry without
a usable snapshot scans once. Removing the library entry also deletes its
snapshot and leaves the project and its workspace records in place.

A saved GitHub snapshot remains available offline to the local app after
sign-out. A new scan needs a connection and access to the repository. The
library does not store GitHub credentials.

## Project records

The local workspace keeps one JSON file per decision and change under
`.pabalu/decisions/` and `.pabalu/changes/`. Dragging boxes or
using the position form updates `.pabalu/layout.json`. Names for areas and
data groups, and pages placed in another area, are saved in
`.pabalu/labels.json`. These files
can be shared in Git. The source scanner skips `.pabalu/`.

The application stores scan baselines, provenance, readiness, approvals,
confirmations and human completion outside the project, in the OS user
configuration directory under `pabalu/projects`. Set
`PABALU_USER_DIR` to use a different directory outside the
project. The application keys this state by the canonical project root.
Record markers bind to the exact file content, including formatting.
When a record is copied to another root or edited, its trust markers do
not apply. A deliberate restoration of identical bytes at the same root
can recover the original markers.

These checks guard against trust claims in repository files. The guard assumes that repository tools leave the user configuration
directory alone. A process with shell access under the same account
can forge user state.

In the local page, Ready makes a change visible to the agent and Approve
records a separate human action. Structural verification reads a fresh
scan. A rename needs a person to verify continuity, and flow changes and
notes always require human review. Schema operations inspect Prisma declarations and Supabase SQL and do not run migrations or validate a live database.
