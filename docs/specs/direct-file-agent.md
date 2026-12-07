# Direct file editing by writing Agents

Status — implemented in source for the file-backed Web workbench. Native/container
acceptance remains subject to the [runtime evidence](../validation/direct-file-runtime.md)
and [conversation evidence](../validation/direct-file-conversation.md). This spec supersedes the live writing conversation's scoped proposal
and Apply flow when the direct-file runtime ships. The
[Markdown project format](markdown-outline-review.md#project-files-and-save-boundaries)
is the starting point.

## User workflow

1. Open a writing project in SceneSparrow and give an Agent access to that same
   project directory. A standalone Agent can open it directly. Web uses the
   server's project directory or a shared mount of that directory. The Agent pane
   serves as another way to start and talk to an Agent in the project.
2. Ask a question or describe a change in the Agent's conversation. The Agent
   reads the full manuscript and the saved outline, if present. A selected
   passage is a reference. An anchored question asks for an answer and an
   anchored comment supplies editorial guidance. With no selected passage, the
   Agent locates the relevant passages from the request and the project.
3. For a change, the Agent describes the intended files, passages and edits in
   the conversation. After the user explicitly confirms that plan in the
   conversation, the Agent writes directly to `manuscript.md` or `outline.md`.
   A question can be answered in the conversation without editing a document.
4. SceneSparrow detects and displays the saved file changes. The confirmation
   in the conversation authorizes the edit. The resulting Markdown is the saved
   text as soon as the Agent writes it.

The user request, proposed plan and confirmation stay in the current Agent
conversation. A different Agent starts with the current files and receives no
prior conversation messages. Changing the model within the same Agent keeps the
conversation. The shared project contains no `task.md`,
`plan.md` or approval log. Existing conversation history can still be opened
for reference. Show the regenerate or retry icon only on the last Agent reply
when the corresponding action is available. Regenerating a reply must never
replay a completed file write.

## Project files and Agent access

| File                             | Agent access and purpose                                                                                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manuscript.md`                  | Read and write the authoritative manuscript.                                                                                                                           |
| `outline.md`                     | Read and write the authoritative outline. Create it when the confirmed task calls for an outline and the file is absent.                                               |
| `project.json`                   | Read the project identity and format.                                                                                                                                  |
| `locks.json` and `comments.json` | Read persistent lock anchors, questions and editorial comments when present. SceneSparrow owns updates to these files.                                                 |
| `AGENTS.md`                      | Read durable project guidance for file locations, lock rules and interpretation of questions and comments. Provide a default without replacing a user's existing file. |

A saved question or comment carries its source passage in the existing sidecar.
One-off instructions and references belong in the human conversation. Existing
projects keep their Markdown paths and format version. Document and sidecar
files are sufficient for the Agent to understand the project.

The Agent uses its own file tools. The managed runtime starts in the authorized
project directory and can edit only the two Markdown files. A standalone Agent
uses the filesystem permissions of its operator. Runner credentials and access
to other projects stay outside the exposed workspace. Runtime transport may
carry user messages, replies and lifecycle controls. All project context and
edits pass through the directory. Remove the current flow's prompt-injected
document snapshot, returned `scopeId` changes and Agent Apply command when the
direct-file flow replaces it. The browser continues to use the existing
application document reader to display saved files.

## File changes, conflicts and locks

- The service observes changes to the open project's document files, including
  atomic replacement via rename. Reuse content-based revisions and coalesce
  duplicate notifications. On reconnect or focus, check for files whose latest
  revision the browser missed. Only reload the affected document and its
  annotations. Keep the active tab and reading position when possible.
- Reload a clean editor buffer from disk. If the browser has unsaved text,
  in-flight save work or active composition, preserve the local buffer until the
  update can be reconciled. Conflicting changes pause autosave and expose both
  the browser draft and the saved file for recovery. Reject saves whose expected
  revision differs from disk. Ignore stale acknowledgements and retain newer
  local input. Invalid or unexpectedly missing source files surface a read
  error and preserve the last readable text and any local input.
- For a managed edit, keep write access disabled until the user confirms the
  change in the conversation. Settle composition and save pending work before
  granting access, then fence conflicting browser saves until the writer has
  stopped. Release the fence and reconcile from disk after completion or
  cancellation. Standalone writers use the same browser conflict handling.
  Independent writes that race between the final revision check and file
  replacement require coordination by the operator.
- Reuse existing anchor resolution on the new text. Keep a detached comment's
  quote and instruction available for repositioning. Keep its status until the
  user explicitly resolves it.
- A lock remains an instruction to preserve the exact protected text and its
  position. Existing Core-mediated saves continue to enforce locks before
  writing. For direct edits, compare protected ranges when the prior version is
  available and surface detached or ambiguous locks. Keep the last available
  pre-edit text for recovery alongside the observed disk version in a conflict.
  The first delivery detects violations and reports them without rolling back
  the file automatically. Enforcing a paragraph lock before an arbitrary
  filesystem write would require separate filesystem-level enforcement.

## Delivery stages

| Task    | Work                                                                                                                                                                       | Acceptance  |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| DFA-T01 | Synchronize externally edited Markdown with the Web editor. Document the project layout, conflict recovery and lock semantics.                                             | DFA-AC01–03 |
| DFA-T02 | Open the same directory in a managed writing runtime. Verify the bundled DeepSeek runtime first, and expose editing for other runtimes once their file access is verified. | DFA-AC04–05 |
| DFA-T03 | Switch the Agent pane to direct-file editing, remove the superseded proposal application path, and update the repository's Web writing ownership and deployment guidance.  | DFA-AC06–07 |

### Acceptance cases

- **DFA-AC01** — With the workbench open, atomically replace `manuscript.md`
  using a standalone Agent or plain editor. See the changed text
  without reloading the page. Repeat with a saved outline and with the creation
  of the first outline. Verify the other document's buffer and the active tab
  remain intact. Reconnect after missing a change and see the latest revision.
- **DFA-AC02** — Write externally while the browser contains a dirty buffer or
  before a pending browser save checks its revision. Both versions remain
  recoverable and autosave pauses on conflict. Exercise a delayed acknowledgement,
  Chinese IME composition and cancellation of a managed run.
- **DFA-AC03** — Edit adjacent to a lock, detach a comment, and change a locked
  paragraph in separate runs. Verify the unchanged lock resolves, the detached
  comment retains its quote, and the lock violation is reported without an
  automatic overwrite. An ordinary editor save still enforces locks.
- **DFA-AC04** — Use the bundled runtime to read both files through normal
  filesystem tools. Ask a quoted question, request a whole-manuscript edit and
  confirm the plan in conversation. Verify the question and planning turns
  leave Markdown untouched, and the confirmed turn directly changes the
  appropriate file. The request transport carries no injected project text.
- **DFA-AC05** — Verify a managed runtime can complete its usual file-write method,
  including atomic replacement if used, while sidecars, credentials and sibling
  projects stay outside its write authority. Verify cancellation ends write
  access and that an unsupported runtime reports unavailable editing.
- **DFA-AC06** — Apply the same instruction separately through a standalone Agent
  and the managed Agent. Both paths converge on the editor reading the changed
  Markdown. Verify the flow creates neither a replacement proposal nor a task
  or plan file, and no Apply click is required.
- **DFA-AC07** — Switch Agents after a discussion or edit. The new Agent starts
  from disk with a fresh conversation. Switching models within the same Agent
  keeps the conversation. Verify previously saved history is readable and only
  the last reply exposes a supported regenerate or retry action. Verify that
  replay cannot reapply a finished write.
