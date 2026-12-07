# Markdown block controls and Agent review

The [direct-file Agent spec](direct-file-agent.md) supersedes the live Web
conversation's injected context, scoped proposals and Apply controls. Historical
sessions remain readable; independent non-chat authoring keeps its own routes.

This follow-up to [Unified Agent writing](agent-writing-review.md) delivers
three stages in one PR against `release/1.0.0`. The file-backed Web workbench
is the acceptance surface. The shared visual editor serves both `manuscript.md`
and `outline.md`. Use the existing Markdown writer, lock anchors, comments,
conversation history, and guarded proposal application.

See the [validation report](../validation/markdown-agent-interaction.md) for
stage review and test results.

| Task    | Scope                                                        | Acceptance  |
| ------- | ------------------------------------------------------------ | ----------- |
| MAI-T01 | Shared block actions, selection toolbar, Agent keyboard send | MAI-AC01–04 |
| MAI-T02 | Compact Agent composer and document-width review             | MAI-AC05–06 |
| MAI-T03 | Web session and send details                                 | MAI-AC07–08 |

## Block and text selection

- **MAI-AC01** — In either document, open a block menu with the right gutter
  handle or right click. Delete paragraphs, headings, and nested list items as
  whole blocks. Empty list items are deletable and can reopen visually when
  saved. Deleting a heading removes its line. Deleting a parent list item
  includes its descendants and announces the affected count. Unselected sibling
  items remain intact. Delete and Backspace operate on whole blocks when in
  block selection. One local undo restores the deletion. Any affected locked
  block blocks the whole deletion with a localized explanation.
- **MAI-AC02** — Click the gutter handle to select a block, Shift-click for a
  range, Ctrl/Command-click to toggle individual blocks. Whole-block styling
  and counts distinguish this from text selection. Right-clicking an already
  selected block keeps the set. A dragged text selection also offers locking
  the intersecting blocks from its menu. Lock and unlock explicitly, showing
  applicable counts. A stale or invalid batch leaves the current locks intact.
  Unlocking selected blocks preserves other anchors, including those stored
  in a pre-existing grouped lock. Escape exits block selection.
- **MAI-AC03** — Keep the text toolbar's Ask and Comment actions attached to
  the same captured range across pointer and keyboard focus transitions, body
  scroll, and resize. The toolbar follows a visible selection. Recheck its
  document and source when opening or saving the annotation. Test a heading
  and multiple list items with Chinese text, plus a single paragraph.
- **MAI-AC04** — Enter sends, Shift+Enter adds a newline, and Ctrl/Command+Enter
  still sends. IME confirmation, repeat, busy state, empty input, and an
  unavailable model must not dispatch unwanted turns. Both keyboard and mouse
  use the existing send flow and retain newer typing across pending responses.

[Notion block shortcuts](https://www.notion.com/help/keyboard-shortcuts)
inform the selection gestures. Keep a visible, keyboard-operable gutter and
menu with the current workbench's tokens and spacing.

## Agent conversation and review

- **MAI-AC05** — Keep the current conversation title, searchable history, and
  new-conversation action in a compact header. Keep messages in a scrolling
  timeline and the composer at the bottom. Show the active document, detachable
  quote, and pending-comment count when applicable. Group provider and model in
  one chooser and keep a legible Send or Stop control in narrow panes. Preserve
  generation actions, existing session selection and history, and the entered
  draft when switching a model. Changing a provider must leave existing history
  accessible. Continue to collect pending comments automatically on revision
  requests. The stream follows the reader only while they are at the end.
- **MAI-AC06** — A pending proposal has a compact summary in the conversation.
  Open a central review surface to compare one change at a time, navigate
  between changes, and locate original passages. Keep original/proposed content
  readable at 1280×720 and 960×720. Apply the full proposal or discard it using
  the current durable commands. Closing review keeps the pending result.
  Revision or lock conflicts preserve the proposal and the user's current text.
  Only successful application resolves its relevant comments. The first release
  uses whole-proposal application with individual change navigation.

[Claudian's composer](https://github.com/YishenTu/claudian/blob/2fe7556/src/features/chat/tabs/runtime/TabRuntimeCore.ts#L51-L63)
and [Cursor's separate diff view](https://cursor.com/docs/agent/agents-window)
inform the interaction. Keep SceneSparrow's visual language, central document
tabs, and editor behavior outside the review surface.

## Web send details

- **MAI-AC07** — In Web, open a read-only session details view from the
  conversation menu. Show the stored session JSON and offer copy and download.
  An explicit operator setting enables capture for subsequent messages. Each
  such Codex or DeepSeek conversation turn can show the exact message text and
  application-owned instructions that the selected adapter handed to the Agent,
  along with model, turn, and status. Store only the allowlisted application
  payload. Exclude credentials, auth headers, runner environment, and hidden
  provider instructions. Scope access to the authorized project/session/turn.
- **MAI-AC08** — A recorded payload survives refresh and restart even if the
  document is edited later. Older messages remain readable with a localized
  capture-unavailable state. Disabled capture creates no request snapshot.
  Use bounded project-local storage separate from the normal session projection
  and keep it out of collaboration exports. Capture does not redispatch a turn or
  turn a successful provider operation into an ambiguous failure.

Validation uses synthetic providers, the real application request mappings and
both shared editor tabs, followed by Foundation and a build-only run of the
release workflow for the final PR head.
