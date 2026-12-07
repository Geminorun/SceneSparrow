# Managed direct-file runtime evidence

Scope: DFA-T02, DFA-AC04–05. Base: `5cb3ad6`. The normal Agent pane and
application session/fence handoff remain DFA-T03 work.

The application port now accepts only a canonical project ID, a write grant,
the selected engine/model, actual user instruction, and role-tagged conversation
messages. Its default is unavailable; only DeepSeek implements workspace turns.
Existing text generation, video, model tests and proposal-era callers retain the
text-only path. No workspace document snapshot enters the new prompt.

The private bridge verifies the project manifest and starts the native Harness
in `/data/project/markdown-projects/<canonical-uuid>`. Compose mounts the existing
named project volume alongside the private socket volume; it mounts no app-data
or credential volume into the runner. Read-only turns register only `read_file`;
confirmed turns also register `write_file` and `edit_file`. The effective native
registry must match that exact inventory. Legacy turns retain zero tools.

File tools admit only the documented six project basenames, and only manuscript
and outline writes. They reject absolute paths, traversal, symlinks, hardlinks,
nonregular files, changed project identity, invalid UTF-8 and excessive bytes.
Reads preserve a UTF-8 BOM and expose bounded windows with continuation. Writes
use exclusive temporary files, fsync and atomic rename through a verified Linux
directory handle. Scoped edits check their actual read snapshot before writing.
Independent local writers can still race the final comparison and rename; the
operator must coordinate those writes as specified by the direct-file design.

Every managed turn requests bridge-owned `workspace/stop`, including cancellation
and callback failure. The bridge terminates the native process group, escalates
after 250 ms, waits for child close/reap, then acknowledges `writerStopped`.
The adapter waits up to five seconds even after cancellation. Without this
receipt it returns `AGENT_WORKSPACE_STOP_UNCONFIRMED`; a future caller must retain
its write fence until independently establishing writer shutdown. An older
runner is rejected as `AGENT_WORKSPACE_UNAVAILABLE` before any native prompt.
Tool updates become generic progress in Rust; file contents are never emitted
as progress.

## Local checks

- `cargo check -p scenesparrow-infrastructure --locked`: passed.
- `cargo test -p scenesparrow-infrastructure deepseek_agent --locked`: 11 passed,
  including legacy text behavior, chat-only workspace transport, tool updates,
  older-runner detection, cancellation, callback failure and uncertain stop.
- `node --test tests/unit/deepseek-workspace.test.mjs tests/unit/deepseek-runner.test.mjs`:
  11 passed. Checks cover file tools, atomic replacement, BOM preservation,
  continuation through a 2 MiB manuscript, access denials and aborted operations.
- The separate DFA-T01 file-layout fixture now expects the default `AGENTS.md`;
  its targeted Rust test passed.
- The final Node run also included `tests/unit/web-deploy.test.mjs`, with 12
  passing tests across all three files. Targeted infrastructure Clippy with all targets and
  warnings denied, Rust formatting, touched-file Prettier, Compose configuration
  validation, probe syntax and `git diff --check` passed.

## Native/container evidence

`check-deepseek-isolation.mjs` now exercises the actual pinned Harness against a
synthetic Messages provider: read-only planning, native read/edit/write calls,
sidecar/sibling/symlink denial, and cancellation followed by the trusted stopped
receipt. Existing zero-tool text, provider-error, isolation and cleanup probes
remain in the same required image check.

The local Docker attempt completed frozen installation of 674 packages, then
failed copying the installed layer for the subsequent VFS build step:
`no space left on device`. Only that task's failed 1.023 GB BuildKit cache record
was removed; unrelated images, caches, volumes and artifacts were preserved.
The Dockerfile now creates the socket directory in the existing install step
to avoid that extra VFS copy. Native execution was not run locally. Root subsequently verified
[build-only run 47747825652](https://github.com/Geminorun/SceneSparrow/actions/runs/47747825652)
on commit `e462ca0`: the real pinned DeepSeek native probe passed with 26 synthetic
Messages requests, including `DFA_PLAN`, `DFA_EDIT`, `DFA_DENY` and `DFA_CANCEL`.
Both release images, Compose smoke, full browser and integration checks passed;
publish and deployment were skipped. This establishes the Stage 2 controlled
native/container cases, without hosted-provider inference or real credentials.
The final conversation candidate still requires its own `release-verify`. The existing 2 MiB relay request,
8 MiB connection output and 125-second runner budgets remain in force; bounded
reads do not establish maximum-document native context capacity.
