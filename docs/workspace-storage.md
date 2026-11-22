# Workspace storage

The local workspace keeps one JSON file per decision and change under
`.explainer/decisions/` and `.explainer/changes/`. Dragging boxes or
using the position form updates `.explainer/layout.json`. These files
can be shared in Git. The source scanner skips `.explainer/`.

The application stores scan baselines, provenance, readiness, approvals,
confirmations and human completion outside the project, in the OS user
configuration directory under `codebase-explainer/projects`. Set
`CODEBASE_EXPLAINER_USER_DIR` to use a different directory outside the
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
notes always require human review. Schema operations inspect Prisma
declarations and do not run migrations or validate a live database.
