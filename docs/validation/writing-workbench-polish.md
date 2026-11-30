# Writing workbench follow-up validation

The three stages use the [follow-up spec](../specs/writing-workbench-polish.md)
and the Web release baseline `20bd1f2`.

## WWP-T01 — Draft flow and model changes

The Outline toolbar, empty Manuscript action, and explicit chat imperative
use the existing drafting service. They read the saved outline even when its
blocks are locked. The result appears in the Manuscript canvas with adoption
and return controls grouped in the header. Returning preserves the candidate;
adoption uses the existing document revision and lock checks.

Selecting a model keeps the active conversation. The next accepted turn binds
the chosen model and includes its recent conversation context. Legacy turns
use the immutable session defaults. New turns and captured request details name
their actual models. Generation provenance comes from the existing cached writing
receipt, preserving dispatch identity when a result is replayed.

The implementation passed 14 focused Chromium cases, seven application Agent
tests, 12 infrastructure Agent tests, one writing-receipt test, nine service
Agent tests, nine client unit tests, and two synthetic writing integration tests.
The final draft header adjustment passed two Chromium cases and editor typecheck.

Ponytail Review traced turn acceptance, history reconstruction, generation
receipts, request details, and the draft adoption caller. The root independently
passed five Chromium cases, two focused Rust tests, contract generation checks,
and inspected the 1280 px draft canvas. The providers were synthetic and native
desktop input remains unverified.

## WWP-T02 — Comments, locks, and per-change review

The document menu now opens comment management. Inline comments and automatic
revision context still use document annotations. The dialog retains the source
selection through IME completion and restores it when it closes. One core
action locks or unlocks all parsed blocks of the active document. A new lock
cannot replace detached protection. Explicit unlock clears the active document's
locks while preserving the other document's locks.

Proposal apply sends a server-owned scope ID or applies all remaining scopes.
The existing receipt preserves confirmed IDs, the new base revision, and the
pending target across an interrupted acknowledgment. Scoped apply adjusts later
UTF-8 offsets, checks live locks and comment identity, and resolves only the
comments it actually addresses. Older whole-apply receipts remain readable.

Implementation checks passed 17 targeted Chromium cases and a final header
and source-IME run, 11 client/diff unit cases, application and infrastructure
Agent tests, service Clippy, format and contract checks, and typecheck.
Independent Ponytail Review traced apply, reopen, discard, revision and lock
guards, and comment ownership. The root passed four focused Chromium cases
and seven core tests. The final detached-anchor test also passed after the
protection correction. Review captures at 1280 and 960 px verified the shared
reading column and single action bar.

## WWP-T03 — Menus, contents, and project

Small menus use shared delayed pointer opening and outside or Escape dismissal.
Hover preserves the editor's caret. Keyboard and touch can open the same
menus explicitly. Native backdrop dismissal delegates to each dialog's existing
close path. The browser tests covered unsent input, unapplied proposals,
source selection, and pointer drags that start inside the dialog.

Contents rows use heading depth and current location. Duplicate titles still
jump to their own positions. The Project menu opens the current project's video
and exports its saved Remotion revision. It retains Markdown and manuscript and
outline exchange ZIP under their existing formats. An absent video opens the
create flow. The mounted workbench retains unsent video instructions by project.

The implementation passed 23 combined Chromium cases, editor typecheck,
Web production build, formatting, and diff whitespace. Independent Ponytail
Review traced menu and dialog callers, navigation offsets, and project export
ownership. The root checked the menu and contents captures and passed the full
78-case Markdown Chromium suite, including Chinese touch, review recovery,
and actual video rendering and export. Workspace typecheck, contract checks,
and formatting passed. Native desktop and live providers remain unverified.

## WWP-T04–T06 — Direct writing and anchored questions

This follow-up starts from the Web integration baseline `9ac469c`.

- **WWP-AC09–11.** A block lock toggles one block in either document. Batch
  controls remain available for multiple blocks. Draft generation saves directly
  through the existing revision- and lock-checked writer. Replacement requires
  confirmation and a conflicting result remains visible in conversation history.
  The Outline tab precedes Manuscript. The manuscript footer counts rendered
  text and selection in the shared editor.
- **WWP-AC12–13.** The Claudian model picker and response layout were adapted
  using the existing catalog and transcript. Model selection keeps the current
  session, accepted turns keep their model, and retry retains the recorded
  document context and current composer draft.
- **WWP-AC14.** Questions use existing file-backed annotation anchors. The
  composer sends a revision-note batch when applicable, then the captured
  questions in document order. Durable read-only replies carry their own source
  status. Matching question IDs in history summaries support readback after an
  interrupted acknowledgement. Edited anchors, failed answers and unsent items
  remain recoverable.

The first stage passed 48 Markdown browser cases and six independent focused
cases. The second passed 37 Agent browser cases, final targeted reruns and seven
independent Chromium cases. A 320 px conversation and model menu were visually
checked. Ponytail Review checked the file writer, inline selection, model
picker, captured retries and question receipt/recovery callers.
The third stage passed 41 Agent browser cases. After the final annotation
acknowledgement guard, all four question cases and six independent question,
source, and block cases passed. The guard was exercised with a delayed response
and a newer inline question. The affected Rust conversation, research and
lifecycle tests, source-projection units, typecheck, contracts check, and
formatting passed. Browser and core validations used fixture providers.
