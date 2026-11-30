# Markdown block controls and Agent validation

The work starts from `03bb57b` and follows the [acceptance spec](../specs/markdown-agent-interaction.md).

## MAI-T01 — Block operations, text toolbar, keyboard send

- Both tabs support menu and keyboard deletion of whole blocks, one-step local
  undo, and visual reopen of an empty nested list item. Selection gestures and
  right click were exercised with nested and nonadjacent targets.
- Atomic range locking and partial release preserve unrelated legacy anchors.
  The Rust tests cover stale or invalid batches, release of a child anchor under
  a retained parent lock, and reopened sidecars.
- Chromium exercised a pointer-dragged selection spanning a heading and list,
  then clicked Comment with the far endpoint below the viewport. Existing
  single-paragraph comments and Ask quote ownership also passed. Review corrected
  right clicks outside the selection and eliminated redundant editor updates.
- Keyboard tests use a synthetic Agent. They exercise Enter, Shift+Enter,
  Ctrl+Enter, IME events, repeat suppression, and retention of newer typing while
  a send is pending. Native Windows/macOS IME remains unverified.

Ponytail Review traced the shared editor and atomic lock guard. The root replayed
eight relevant Chromium cases, eight projection unit cases, and six Rust
annotation cases. The implementation pass also ran the 315 JS unit tests and
workspace typecheck.

## MAI-T02 — Agent composer and document-width review

- The composer keeps one grouped provider/model chooser, separate quote and
  document context, and a pending-comment count. Changing the provider preserved
  typed text and left old conversations available. The AI writing path, history,
  and stream-follow behavior exercised their normal entry points.
- Chromium inspected the review surface at 1280×720 and 960×720 with bilingual
  content. It exercised both changes, Close focus restoration, and Jump to
  original. Narrow Jump closes the assistant drawer before focusing the text.
- The result card and review dialog share the existing proposal identity.
  Applying remains guarded against newer input and live locks and only settles
  the comments covered by successful application. Closing preserves the proposal.

Ponytail Review checked the conversation switch, applied-result ownership, and
the real narrow-pane focus transition. The root replayed all 28 conversation and
external Agent browser cases after checking the unavailable-model fallback.
Workspace typecheck and the Web production build passed. Native platforms and
hosted providers remain unverified.

## MAI-T03 — Web session and outbound send details

Implemented from `1f061b3` for MAI-AC07–08. The Web conversation History menu
opens a read-only session JSON dialog using the existing session read. Its
selector also reads each turn's recorded application request; both views support
copy and JSON download. A default-off browser application preference explicitly
enables capture for subsequent Codex/DeepSeek conversation sends. Desktop exposes
no details capability or capture setting. Normal generation and video remain
outside capture.

The two adapters capture only selected adapter/model, application instructions,
and exact outbound prompt text after a successful native socket write, before
waiting for the receipt. Codex uses `thread/start.baseInstructions` and the actual
`turn/start` text input; DeepSeek uses the combined instructions and actual
`session/prompt` text. The internal capture delta never enters SSE. No native
account/auth response, credential handshake, environment or provider-added
instructions enter the allowlisted record. Optional capture errors cannot fail
or redispatch the provider operation. Disabling capture prevents snapshot
construction in the native adapters and writes no sidecar record.

The project writer stores captures separately in `agent-requests.json`, retaining
at most 16 newest records within 4 MiB. Existing regular-file checks, bounded
reads and atomic sidecar writes apply. Project/session/turn authorization precedes
details access; missing, disabled or evicted captures return a localized
unavailable state. Restart, later document edits, oldest-record eviction and
collaboration export isolation have synthetic evidence.

Implementation verification (managed Linux, `CARGO_INCREMENTAL=0`):

- `pnpm contracts:check`, `pnpm format:check`, `pnpm typecheck`: passed.
- `node --import tsx --test tests/unit/*.test.mjs`: 316 passed.
- `cargo test --locked -p scenesparrow-application external_agent`: 6 passed.
- `cargo test --locked -p scenesparrow-infrastructure agent`: 28 passed, including
  native fake socket comparisons, capture before missing receipts, observer
  failure isolation, opt-in, restart, count/byte retention and read-size bounds.
- `cargo test --locked -p scenesparrow-service --test external_agent`: 9 passed,
  including auth, origin, project/session/turn ownership and SSE exclusion.
- `pnpm test:e2e:markdown tests/e2e/agent-conversations.spec.ts tests/e2e/external-agent.spec.ts --reporter=list`:
  29 passed using the pinned Chromium headless shell 1255. The new case checks
  session JSON, old/captured turns, refresh, clipboard and downloaded bytes.
- `cargo clippy --workspace --all-targets --locked -- -D warnings`: passed.
- `pnpm --filter @scenesparrow/web build`: passed with existing bootstrap script
  and bundle-size warnings.

Ponytail Full and Ponytail Review traced both adapters, session dispatch,
sidecar ownership, HTTP/desktop capability differences and the viewer callers.
Independent review verified adapter capture boundaries, storage and authorization,
then corrected stale JSON during turn switches, clipboard feedback and native
dialog focus restoration. The workbench now lets native dialogs handle Escape.
Independent checks passed four capture/storage tests, nine external Agent service
tests, contract verification and three targeted Chromium cases covering session
details and proposal review, including Escape with the narrow sidebar open.
Real providers and native platforms remain unverified.
