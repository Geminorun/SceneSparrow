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
