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
