# Direct-file Web conversation evidence

Scope: DFA-T03, DFA-AC06–07, with conversation/fence coverage for DFA-AC02 and
DFA-AC04–05. Base: `e462ca0`.

## Implemented boundary

The normal file-backed Web Agent pane uses the existing conversation session,
history, details and SSE routes. Its send body carries the actual instruction,
model identity, request identity and revision/confirmation metadata. It carries no
attachment, document text, selection snapshot, comment batch or structured edit.
The runtime receives only the instruction and recent completed current-Agent
user/assistant messages. History is bounded to eight completed turns and the
native serialized input limit; a confirmed plan must fit in that history.

Ordinary free-form Send is read-only. Outline/Draft shortcuts send ordinary plan
requests through this same path. A typed confirmation (`I confirm the plan`,
`按这个改`, `就按这个改`, `确认修改` or `我确认此计划`) must name the latest completed
same-Agent read-only turn and retain both of its starting document revisions.
The native profile asks for clarification without editing if the preceding reply
did not describe an edit. A grant applies only to the newly accepted turn.
Duplicate request IDs return the stored turn without redispatch. A fresh request
cannot reuse a completed write's old confirmation target. Write turns expose no
retry; only the latest eligible read-only reply exposes one.

The shared composition intent settles input, then both editor buffers finish
pending saves and flush dirty text. Buffer ownership, input epochs, saved
revisions, conflicts and composition are revalidated after prerequisites and
session creation. Newer composer typing remains intact. Agent/session/model
switches cannot replace outstanding work. A different Agent starts fresh; model
changes within the same Agent retain chat. Older sessions remain read-only,
including source quotes, proposed text, generation results and request details.
Legacy request capture is not offered for workspace turns.

At actual backend dispatch, the existing Markdown writer guard rechecks both
revisions and writes a single private bounded lease in conversation metadata.
Every app Markdown mutation checks that same lease. Definitive native exit
releases only its owning turn's lease. `AGENT_WORKSPACE_STOP_UNCONFIRMED` retains
it for 150 seconds from dispatch, beyond the runner's absolute 125-second
lifetime. The lease survives backend restart, is outside native file-tool access
and collaboration exports, and never records a plan or approval. Cancellation
before dispatch does not start native work or leave a running turn stranded.
Cancellation after dispatch settles only after the adapter exits; uncertain
outcomes retain the backend fence.

The public Agent send route rejects legacy snapshot requests and the Agent Apply
route is removed. The browser never writes reply/proposal text into a document;
DFA-T01 synchronization reads saved files through the regular application reader.
Core legacy history/receipt handling and independent non-chat writing, scoped
comment revisions, model tests and video consumers remain separate.

## Verification

- `pnpm contracts:check` and `pnpm typecheck`: passed. The schema diff adds only
  workspace request/turn metadata; existing historical DTOs remain readable.
- `node --import tsx --test tests/unit/external-agent.test.mjs
tests/unit/deepseek-runner.test.mjs tests/unit/deepseek-workspace.test.mjs`:
  22 passed. Includes workspace-only HTTP send/no resend, SSE fencing, legacy
  pure patch behavior and native tool admission/file restrictions.
- `cargo test -p scenesparrow-application -p scenesparrow-infrastructure
external_agent --lib --locked`: 27 passed (7 application, 20 infrastructure).
  Retains proposal-era compatibility evidence and adds project-scoped lease
  ownership, backend reopen and definitive/uncertain stop checks.
- `cargo test -p scenesparrow-service --test external_agent --locked`: 8 passed.
  Covers normal plain-chat transport, confirmed native file writes, no proposal,
  duplicate requests, latest-plan/both-revision validation, authentication/origin,
  removed public snapshot/Apply paths, same-project save fencing, cancellation,
  unsupported runtime, bounded current-Agent history and restart quarantine/expiry.
- `cargo clippy -p scenesparrow-application -p scenesparrow-infrastructure
-p scenesparrow-service --all-targets --locked -- -D warnings`: passed.
- The focused conversation/external-Agent/file-sync Playwright run passed 20
  cases. The broader four-file Markdown run passed 55 of 57; two surviving test
  fixtures were corrected: retain the non-chat scoped-rewrite configuration stub,
  and reopen the narrow assistant drawer after saved-outline seeding reloads.
- The final focused recheck passed 14 cases, covering both corrected cases,
  current conversation behavior, legacy proposed text/details, both-buffer save
  failure, late buffer changes during session creation, stopped creation with a
  late acknowledgment, localized runtime errors and keyboard/narrow controls.
  Source/editor/lock/comment/ZIP tests retain their assertions; superseded live
  proposal, injected research and automatic-generation UI cases were replaced
  by workspace/file-sync cases. Independent non-chat writing retains integration
  and release worker-smoke coverage.

Ponytail Full and `ponytail-review` were applied to the intended diff and affected
callers. Self-review repaired early cancellation, launch revalidation, bounded
history, async Agent switching and legacy read-only result visibility. Independent
review checked the workspace-only transport, exact confirmation and revision
checks, lease ownership and cancellation paths. The reviewer reran all eight
service cases and three browser cases for typed confirmation, changed baselines,
and atomic file replacements.

## Evidence limits

The browser workspace fixture runs the real default pane and atomically writes
the disposable project file from the test host. Service tests use an injected
workspace runtime and real file storage. They do not constitute a live hosted
provider call. The real pinned native/container Stage 2 probe passed in
[run 47747825652](https://github.com/Geminorun/SceneSparrow/actions/runs/47747825652),
as recorded in [runtime evidence](direct-file-runtime.md). The final candidate
uses the required `release-verify` check in [PR #42](https://github.com/Geminorun/SceneSparrow/pull/42).
