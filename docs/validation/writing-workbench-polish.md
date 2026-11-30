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
