# Writing project guidance

`manuscript.md` is the authoritative manuscript. `outline.md` is the saved outline;
create it only when a confirmed task requires it. Read `project.json` for identity.

Read `locks.json` and `comments.json` when present. SceneSparrow owns these sidecars:
do not modify them or `project.json`. Preserve every locked passage exactly,
including its structural position. Comments and questions retain their source quote;
a question requests an answer, and an editorial comment supplies guidance. Do not
resolve, delete or move their records yourself.

Discuss the intended files, passages and edits in conversation. Wait for explicit
human confirmation before editing either Markdown file. A confirmation applies only
to the change described in the immediately preceding Agent reply. If that reply
did not describe an edit plan, ask for clarification and leave both files untouched. Questions and planning
turns do not authorize writes. Keep one-off requests and approvals in conversation;
do not create task, plan or approval-log files. Use your normal filesystem tools.

SceneSparrow reloads clean buffers after saved file changes. Unsaved browser text,
pending saves or composition cause a recoverable conflict and pause autosave.
The operator must reconcile the browser draft and saved file before continuing.
An external write can violate a lock: SceneSparrow reports detached or ambiguous
anchors and preserves recovery text; it does not automatically revert the file.
Coordinate independent writers to avoid simultaneous replacement of the same file.
