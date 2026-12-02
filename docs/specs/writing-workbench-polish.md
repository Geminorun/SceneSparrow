# Writing workbench follow-up

The file-backed Web workbench follows [Markdown block controls and Agent review](markdown-agent-interaction.md).
The same project ID owns `manuscript.md`, `outline.md` and the optional `video/`
directory. Keep the current three panes, document typography and project writer.
See [validation](../validation/writing-workbench-polish.md) for the delivered
flows and check results.

| Task    | Scope                        | Acceptance  |
| ------- | ---------------------------- | ----------- |
| WWP-T01 | Draft flow and model changes | WWP-AC01–02 |
| WWP-T02 | Comments, locks and review   | WWP-AC03–05 |
| WWP-T03 | Menus, contents and project  | WWP-AC06–08 |

## Draft flow and model changes

- **WWP-AC01** — With a nonempty outline, offer **Write from outline** in the
  Outline toolbar and in the empty Manuscript view. An explicit chat request
  such as “根据大纲生成文稿” starts the same action. Capture the intended project,
  settle pending outline input, and reuse revision-checked draft generation.
  Outline locks allow reading. Save the generated text to `manuscript.md` on
  success. Confirm replacement before generating if the manuscript has content.
  Check both document versions and manuscript locks at save time. Preserve newer
  edits and keep a conflicting result recoverable from the conversation. Open the
  saved manuscript if the user is still on the originating view. Keep the user's
  navigation if they switched views while waiting. Record the generated result,
  the actual model and the save outcome in the conversation.
- **WWP-AC02** — Switching Flash/Pro keeps the session ID, title, transcript,
  input and pending proposals. The next send uses the selected model and
  reuses the session's recent context. In-flight turns keep the accepted
  model. Store the actual engine and model on each turn and show them in
  Web details, including after a reopen. Legacy turns use the saved session
  engine and model. Explicit **New conversation** opens a blank session.

## Comments, locks and review

- **WWP-AC03** — Remove the comments disclosure from the Agent transcript.
  Open and edit attached comments at their source. A document menu action
  gives access to comments with no resolved anchor. The Agent still collects
  open comments automatically for revision and shows one pending count in
  the composer when applicable.
- **WWP-AC04** — Both document headers offer **Lock all blocks** and **Unlock all
  blocks** for the displayed document, independent of any selection. Apply a
  single atomic, revision-checked change using existing block anchors. Display
  the aggregate state in the header. Individual unlock still works afterward.
- **WWP-AC05** — The central review displays one change with a compact title,
  original location, relevant comment, and single-column diff. Keep context
  neutral, and use `−` and `+` labels with light removal/addition colors.
  **Apply this change** settles the selected stable scope only. **Apply
  remaining** saves the pending scopes together. Persist per-scope decisions
  and the updated base, resolve only addressed comments, and use the existing
  guarded writer and recovery policy. Remaining ranges account for earlier
  applies from the same proposal. Live locks or a conflicting document edit
  preserve outstanding proposals and surface the conflict. Reopen resumes
  review, and Locate original remains usable at 1280 and 960 px widths.

## Menus, contents and project

- **WWP-AC06** — Small command menus support a brief mouse hover delay with
  no focus change. Moving into the menu keeps it open. Click, touch and
  keyboard also open it. Outside pointer presses and Escape dismiss it.
  Click still opens substantial dialogs. Close, Escape and a click on the
  backdrop use the same close path, preserve inputs/proposals and restore
  focus without activating a control behind the dialog.
- **WWP-AC07** — The contents pane uses clean left-aligned rows with depth
  indentation, current heading highlight, and a full-row navigation target.
  Retain title text, editor scrolling and Markdown list markers in the body.
- **WWP-AC08** — One **Project** menu replaces the independent File and Video
  buttons. Keep new project, import, save, open video and export available
  through the existing capabilities. Name the existing formats **Manuscript
  and outline exchange ZIP** and **Remotion project**. The video dialog and
  existing file and export formats continue to serve their present workflows.

Use the current paper `#F6F5F2`, ink `#37352F`, rules `#E2E0DA` and focus
blue `#4070A0` with the present system/CJK text stack. Use diff colors only
where prose changes.

## Writing and Agent interaction follow-up

| Task    | Scope                                                            | Acceptance  |
| ------- | ---------------------------------------------------------------- | ----------- |
| WWP-T04 | Direct block locks, file save, tab order and document statistics | WWP-AC09–11 |
| WWP-T05 | Model picker, conversation layout and retry                      | WWP-AC12–13 |
| WWP-T06 | Collect and answer anchored questions                            | WWP-AC14    |

- **WWP-AC09** — A plain activation of a block's lock control toggles that block
  immediately. Modifier selection and the context menu continue to support batch
  actions. Show the selection bar only for a group of blocks. Exercise both the
  manuscript and outline as well as unlocking one block after Lock all.
- **WWP-AC10** — Generate into an empty manuscript and reopen the project to
  verify the file. Switch tabs before the generation settles. Confirm replacement
  for an existing manuscript. Edit either file while a generation is pending
  and verify the newer input stays available along with the generated result.
- **WWP-AC11** — Place Outline before Manuscript in the tab and focus order.
  Show live manuscript body words and paragraphs in its footer. Use visible text
  and the same counting rule for an active text selection. Exclude Markdown
  syntax and annotations from the count.
- **WWP-AC12** — Use the compact Claudian model trigger and provider/model menu.
  Support keyboard selection, Escape, outside dismissal and a narrow composer.
  Keep the conversation and unsent input on a model change. The next send records
  the chosen model. In-flight generation displays its actual model.
- **WWP-AC13** — User bubbles align right and readable Markdown responses align
  left. Status, sources and review actions belong to the response they describe.
  Use labeled icon buttons for retry and regeneration. A retry uses the original
  request context and preserves the current composer draft.
- **WWP-AC14** — Save a question at its selected text using the inline annotation
  editor. Multiple unanswered questions survive document switching and reopening.
  One send submits the current document's questions and shows one reply and source
  status per question in document order. Keep failed or interrupted questions
  available for another attempt. Revision notes still generate reviewable
  proposals. A research reply has no document write path.
