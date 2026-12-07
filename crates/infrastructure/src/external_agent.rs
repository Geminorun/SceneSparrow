//! The external engine never receives this document port.
use crate::markdown_projects::{MarkdownProjects, digest};
use scenesparrow_application::external_agent::{
    AgentDocuments, CapturedDocument, MAX_OUTPUT_BYTES, Result,
};
use scenesparrow_domain::{contracts::*, manuscript::MAX_TEXT_BYTES};

fn selection(text: &str, selected: &AgentSelection) -> Result<std::ops::Range<usize>> {
    let start = usize::try_from(selected.range.start).map_err(|_| "AGENT_SELECTION_INVALID")?;
    let end = usize::try_from(selected.range.end).map_err(|_| "AGENT_SELECTION_INVALID")?;
    if start >= end
        || selected.quote.len() > MAX_OUTPUT_BYTES
        || text.get(start..end) != Some(selected.quote.as_str())
    {
        return Err("AGENT_SELECTION_INVALID");
    }
    Ok(start..end)
}
fn shifted_selection(
    proposal: &AgentProposal,
    applied: &[String],
    selected: &AgentSelection,
) -> Result<AgentSelection> {
    let mut selected = selected.clone();
    let batch = proposal
        .context
        .batch
        .as_ref()
        .ok_or("AGENT_OUTPUT_INVALID")?;
    let mut delta = 0i64;
    for change in &proposal
        .batch
        .as_ref()
        .ok_or("AGENT_OUTPUT_INVALID")?
        .changes
    {
        if !applied.contains(&change.scope_id) {
            continue;
        }
        let scope = batch
            .scopes
            .iter()
            .find(|s| s.id == change.scope_id)
            .ok_or("AGENT_OUTPUT_INVALID")?;
        if scope.selection.range.end <= selected.range.start {
            delta += change.text.len() as i64 - scope.selection.quote.len() as i64;
        } else if scope.selection.range.start < selected.range.end {
            return Err("AGENT_OUTPUT_INVALID");
        }
    }
    selected.range.start = selected
        .range
        .start
        .checked_add(delta)
        .ok_or("AGENT_OUTPUT_INVALID")?;
    selected.range.end = selected
        .range
        .end
        .checked_add(delta)
        .ok_or("AGENT_OUTPUT_INVALID")?;
    Ok(selected)
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchReceipt {
    proposal: AgentProposal,
    document: MarkdownDocument,
    settled: bool,
    #[serde(default)]
    applied_scope_ids: Vec<String>,
    #[serde(default)]
    pending_scope_ids: Vec<String>,
    #[serde(default)]
    base_revision: Option<String>,
}
fn batch_context(text: &str, annotations: MarkdownAnnotations) -> AgentBatchContext {
    let comments: Vec<_> = annotations
        .comments
        .into_iter()
        .filter(|c| c.status == MarkdownCommentStatus::Open && c.question != Some(true))
        .collect();
    let mut scopes: Vec<AgentEditScope> = vec![];
    let mut unresolved = vec![];
    let mut located: Vec<_> = comments
        .iter()
        .filter_map(|c| match (c.anchor.resolved_start, c.anchor.resolved_end) {
            (Some(start), Some(end)) => Some((start, end, c.id.clone())),
            _ => {
                unresolved.push(AgentUnresolved {
                    comment_ids: vec![c.id.clone()],
                    reason: AgentUnresolvedReason::Detached,
                });
                None
            }
        })
        .collect();
    located.sort_by_key(|(start, end, _)| (*start, *end));
    for (start, end, id) in located {
        if let Some(scope) = scopes.last_mut().filter(|s| start < s.selection.range.end) {
            scope.selection.range.end = scope.selection.range.end.max(end);
            scope.comment_ids.push(id);
        } else {
            scopes.push(AgentEditScope {
                id: format!("scope-{id}"),
                selection: AgentSelection {
                    range: MarkdownRange { start, end },
                    quote: String::new(),
                },
                comment_ids: vec![id],
            });
        }
    }
    scopes.retain_mut(|scope| {
        let range = &scope.selection.range;
        let locked = annotations.locks.iter().flat_map(|l| &l.anchors).any(|a| {
            match (a.resolved_start, a.resolved_end) {
                (Some(start), Some(end)) => range.start < end && range.end > start,
                _ => true,
            }
        });
        if locked {
            unresolved.push(AgentUnresolved {
                comment_ids: scope.comment_ids.clone(),
                reason: AgentUnresolvedReason::Locked,
            });
            false
        } else {
            scope.selection.quote = text[range.start as usize..range.end as usize].into();
            true
        }
    });
    AgentBatchContext {
        comments,
        locks: annotations.locks,
        scopes,
        unresolved,
    }
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestRecord {
    session: String,
    turn: String,
    payload: AgentRequestPayload,
}
const REQUEST_SIDECAR: &str = "agent-requests.json";
impl MarkdownProjects {
    fn write_conversation_file(
        &self,
        project: &str,
        name: &str,
        value: &impl serde::Serialize,
    ) -> Result<()> {
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        self.write_conversation_file_inner(project, name, value)
    }
    fn write_conversation_file_inner(
        &self,
        project: &str,
        name: &str,
        value: &impl serde::Serialize,
    ) -> Result<()> {
        use crate::markdown_projects::{io, regular};
        use std::io::Write;
        let directory = self.validated_directory(project)?.join("conversations");
        if !directory
            .try_exists()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?
        {
            io(std::fs::create_dir(&directory))?;
        }
        regular(&directory, true)?;
        let path = directory.join(name);
        if path
            .try_exists()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?
        {
            regular(&path, false)?;
        }
        let bytes = serde_json::to_vec(value).map_err(|_| "AGENT_STATE_UNAVAILABLE")?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err("AGENT_SESSION_LIMIT");
        }
        let mut file = io(atomic_write_file::AtomicWriteFile::open(path))?;
        io(file.write_all(&bytes))?;
        io(file.commit())
    }
    fn apply_batch_inner(&self, proposal: &AgentProposal) -> Result<MarkdownDocument> {
        self.apply_batch_scopes_inner(proposal, None)
            .map(|(document, _)| document)
    }
    fn batch_receipt(&self, proposal: &AgentProposal) -> Result<Option<BatchReceipt>> {
        if uuid::Uuid::parse_str(&proposal.id)
            .ok()
            .map(|v| v.to_string())
            .as_deref()
            != Some(&proposal.id)
        {
            return Err("AGENT_PROPOSAL_STALE");
        }
        let receipt: Option<BatchReceipt> = self.sidecar(
            &proposal.context.project_id,
            &format!("agent-apply-{}.json", proposal.id),
        )?;
        if receipt.as_ref().is_some_and(|r| r.proposal != *proposal) {
            return Err("AGENT_PROPOSAL_STALE");
        }
        Ok(receipt)
    }
    fn batch_ids(proposal: &AgentProposal, receipt: &BatchReceipt) -> Vec<String> {
        if receipt.settled && receipt.base_revision.is_none() {
            // Older receipts represent one successful whole-proposal apply.
            proposal
                .batch
                .as_ref()
                .unwrap()
                .changes
                .iter()
                .map(|c| c.scope_id.clone())
                .collect()
        } else {
            receipt.applied_scope_ids.clone()
        }
    }
    fn apply_batch_scopes_inner(
        &self,
        proposal: &AgentProposal,
        chosen: Option<&str>,
    ) -> Result<(MarkdownDocument, Vec<String>)> {
        let context = &proposal.context;
        let batch = proposal.batch.as_ref().ok_or("AGENT_OUTPUT_INVALID")?;
        let captured = context.batch.as_ref().ok_or("AGENT_OUTPUT_INVALID")?;
        if chosen.is_some_and(|id| !batch.changes.iter().any(|c| c.scope_id == id)) {
            return Err("AGENT_PROPOSAL_STALE");
        }
        let name = format!("agent-apply-{}.json", proposal.id);
        let mut previous = self.batch_receipt(proposal)?;
        let doc = self.read_document_inner(&context.project_id, context.kind.clone())?;
        if let Some(receipt) = previous.as_mut().filter(|r| !r.settled) {
            let pending: Vec<_> = if receipt.base_revision.is_none() {
                batch.changes.iter().map(|c| c.scope_id.clone()).collect()
            } else {
                receipt.pending_scope_ids.clone()
            };
            let comments = captured
                .scopes
                .iter()
                .filter(|s| pending.contains(&s.id))
                .flat_map(|s| &s.comment_ids)
                .map(|id| {
                    captured
                        .comments
                        .iter()
                        .find(|c| c.id == *id)
                        .cloned()
                        .ok_or("AGENT_OUTPUT_INVALID")
                })
                .collect::<Result<Vec<_>>>()?;
            if doc != receipt.document {
                let expected_revision =
                    receipt.base_revision.as_ref().or(context.revision.as_ref());
                if doc.revision.as_ref() != expected_revision {
                    return Err("MARKDOWN_CONFLICT");
                }
                // No Markdown write happened: the explicit current request supersedes the uncommitted target.
                receipt.document = doc.clone();
                receipt.pending_scope_ids.clear();
                receipt.base_revision = doc.revision.clone();
                receipt.settled = true;
            } else {
                self.check_agent_comments(&context.project_id, &comments, true)?;
                receipt.applied_scope_ids.extend(pending);
                receipt.pending_scope_ids.clear();
                receipt.settled = true;
                self.write_sidecar(&context.project_id, &name, receipt)?;
            }
        }
        let applied = previous
            .as_ref()
            .map(|r| Self::batch_ids(proposal, r))
            .unwrap_or_default();
        if chosen.is_some_and(|id| applied.iter().any(|done| done == id))
            || applied.len() == batch.changes.len()
        {
            return Ok((previous.unwrap().document, applied));
        }
        let expected_revision = previous
            .as_ref()
            .map(|r| &r.document.revision)
            .unwrap_or(&context.revision);
        let expected_digest = previous
            .as_ref()
            .map(|r| digest(&r.document.text))
            .unwrap_or(context.source_digest.clone());
        if &doc.revision != expected_revision || digest(&doc.text) != expected_digest {
            return Err("MARKDOWN_CONFLICT");
        }
        let mut comments = vec![];
        let mut edits = vec![];
        let mut seen = std::collections::HashSet::new();
        for change in &batch.changes {
            let scope = captured
                .scopes
                .iter()
                .find(|s| s.id == change.scope_id)
                .ok_or("AGENT_OUTPUT_INVALID")?;
            if !seen.insert(&change.scope_id)
                || change.text.contains('\0')
                || change.text.len() > MAX_OUTPUT_BYTES
                || change.text == scope.selection.quote
            {
                return Err("AGENT_OUTPUT_INVALID");
            }
            if applied.contains(&change.scope_id) || chosen.is_some_and(|id| id != change.scope_id)
            {
                continue;
            }
            for id in &scope.comment_ids {
                comments.push(
                    captured
                        .comments
                        .iter()
                        .find(|c| c.id == *id)
                        .ok_or("AGENT_OUTPUT_INVALID")?
                        .clone(),
                );
            }
            let selected = shifted_selection(proposal, &applied, &scope.selection)?;
            let range = selection(&doc.text, &selected)?;
            self.agent_locks(&context.project_id, context.kind.clone(), &range)?;
            edits.push((range, change));
        }
        if edits.is_empty() {
            return Err("AGENT_OUTPUT_INVALID");
        }
        edits.sort_by_key(|(range, _)| range.start);
        if edits.windows(2).any(|w| w[0].0.end > w[1].0.start) {
            return Err("AGENT_OUTPUT_INVALID");
        }
        self.check_agent_comments(&context.project_id, &comments, false)?;
        let mut text = doc.text.clone();
        for (range, change) in edits.iter().rev() {
            text.replace_range(range.clone(), &change.text);
        }
        let limit = if context.kind == MarkdownDocumentKind::Outline {
            crate::markdown_projects::MAX_OUTLINE_BYTES
        } else {
            MAX_TEXT_BYTES
        };
        if text.len() > limit {
            return Err("MARKDOWN_TEXT_INVALID");
        }
        self.protect(&context.project_id, &doc, &text)?;
        let mut receipt = BatchReceipt {
            proposal: proposal.clone(),
            document: MarkdownDocument {
                project_id: context.project_id.clone(),
                kind: context.kind.clone(),
                revision: Some(digest(&text)),
                text,
            },
            settled: false,
            applied_scope_ids: applied,
            pending_scope_ids: edits.iter().map(|(_, c)| c.scope_id.clone()).collect(),
            base_revision: doc.revision.clone(),
        };
        // Persist the server-owned target before the guarded write; recovery completes its comment disposition.
        self.write_sidecar(&context.project_id, &name, &receipt)?;
        self.save_document_inner(
            &context.project_id,
            context.kind.clone(),
            receipt.base_revision.as_deref(),
            receipt.document.text.clone(),
            None,
        )?;
        self.check_agent_comments(&context.project_id, &comments, true)?;
        receipt
            .applied_scope_ids
            .append(&mut receipt.pending_scope_ids);
        receipt.settled = true;
        self.write_sidecar(&context.project_id, &name, &receipt)?;
        Ok((receipt.document, receipt.applied_scope_ids))
    }
    fn agent_locks(
        &self,
        project: &str,
        kind: MarkdownDocumentKind,
        range: &std::ops::Range<usize>,
    ) -> Result<()> {
        // Resolve every live lock under the same writer mutex; a detached lock fails closed.
        for lock in self.annotations_inner(project, kind)?.locks {
            for anchor in lock.anchors {
                let start = anchor.resolved_start.ok_or("MARKDOWN_LOCK_CONFLICT")? as usize;
                let end = anchor.resolved_end.ok_or("MARKDOWN_LOCK_CONFLICT")? as usize;
                if range.start < end && range.end > start {
                    return Err("MARKDOWN_LOCKED");
                }
            }
        }
        Ok(())
    }
}
impl AgentDocuments for MarkdownProjects {
    fn workspace_start(
        &self,
        project: &str,
        turn: &str,
        context: &AgentWorkspace,
        write: bool,
    ) -> Result<()> {
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        self.ensure_no_managed_writer(project)?;
        let manuscript = self.read_document_inner(project, MarkdownDocumentKind::Manuscript)?;
        let outline = self.read_document_inner(project, MarkdownDocumentKind::Outline)?;
        if manuscript.revision.as_deref() != Some(&context.manuscript_revision)
            || outline.revision != context.outline_revision
        {
            return Err("MARKDOWN_CONFLICT");
        }
        if write {
            use crate::markdown_projects::{WORKSPACE_LEASE, WorkspaceLease, workspace_now};
            // The runner has a 125-second absolute lifetime; uncertainty retains this quarantine.
            self.write_conversation_file_inner(
                project,
                WORKSPACE_LEASE,
                &WorkspaceLease {
                    owner: turn.into(),
                    deadline_ms: workspace_now()? + 150_000,
                },
            )?;
        }
        Ok(())
    }
    fn workspace_end(&self, project: &str, turn: &str, confirmed_stop: bool) {
        if !confirmed_stop {
            return;
        }
        if let Ok(_guard) = self.writer.lock()
            && let Ok(Some(lease)) = self.workspace_lease(project)
            && lease.owner == turn
            && let Ok(directory) = self.validated_directory(project)
        {
            let _ = std::fs::remove_file(
                directory
                    .join("conversations")
                    .join(crate::markdown_projects::WORKSPACE_LEASE),
            );
        }
    }

    fn research(
        &self,
        project: &str,
        question: &str,
        quote: &str,
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Result<AgentResearch> {
        self.research_sources(project, question, quote, cancelled)
    }
    fn authorize(&self, project: &str) -> Result<()> {
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        self.validated_directory(project).map(|_| ())
    }
    fn conversations(&self, project: &str) -> Result<AgentConversationHistory> {
        use crate::markdown_projects::{io, read, regular};
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        let directory = self.validated_directory(project)?.join("conversations");
        if !directory
            .try_exists()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?
        {
            return Ok(AgentConversationHistory {
                current_id: None,
                conversations: vec![],
            });
        }
        regular(&directory, true)?;
        let mut conversations = vec![];
        let mut current_id = None;
        for (count, entry) in io(std::fs::read_dir(&directory))?.enumerate() {
            if count > 256 {
                return Err("AGENT_SESSION_LIMIT");
            }
            let path = io(entry)?.path();
            if path.file_name().and_then(|s| s.to_str()) == Some("current.json") {
                current_id = serde_json::from_slice(&read(&path, 1024)?)
                    .map_err(|_| "AGENT_STATE_UNAVAILABLE")?;
            } else if path
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|name| name.starts_with("summary-") && name.ends_with(".json"))
            {
                if conversations.len() >= 128 {
                    return Err("AGENT_SESSION_LIMIT");
                }
                let view: AgentConversationSummary = serde_json::from_slice(&read(&path, 4096)?)
                    .map_err(|_| "AGENT_STATE_UNAVAILABLE")?;
                if view.project_id != project || uuid::Uuid::parse_str(&view.id).is_err() {
                    return Err("AGENT_STATE_UNAVAILABLE");
                }
                conversations.push(view);
            }
        }
        conversations.sort_by_key(|view| std::cmp::Reverse(view.updated_at));
        Ok(AgentConversationHistory {
            current_id,
            conversations,
        })
    }
    fn load_conversation(&self, project: &str, id: &str) -> Result<AgentSession> {
        use crate::markdown_projects::{read, regular};
        if uuid::Uuid::parse_str(id)
            .ok()
            .map(|v| v.to_string())
            .as_deref()
            != Some(id)
        {
            return Err("AGENT_REQUEST_INVALID");
        }
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        let directory = self.validated_directory(project)?.join("conversations");
        regular(&directory, true)?;
        let path = directory.join(format!("{id}.json"));
        if let Err(error) = std::fs::symlink_metadata(&path) {
            return Err(if error.kind() == std::io::ErrorKind::NotFound {
                "AGENT_SESSION_NOT_FOUND"
            } else {
                "MARKDOWN_STORAGE_UNAVAILABLE"
            });
        }
        let view: AgentSession = serde_json::from_slice(&read(&path, 4 * 1024 * 1024)?)
            .map_err(|_| "AGENT_STATE_UNAVAILABLE")?;
        if view.id != id
            || view.project_id != project
            || view.turns.len() > 32
            || view.generations.len() > 32
            || view.turns.iter().any(|t| {
                t.context.project_id != project
                    || t.proposal.as_ref().is_some_and(|p| p.context != t.context)
            })
        {
            return Err("AGENT_STATE_UNAVAILABLE");
        }
        Ok(view)
    }
    fn save_conversation(&self, view: &AgentSession) -> Result<()> {
        if uuid::Uuid::parse_str(&view.id)
            .ok()
            .map(|v| v.to_string())
            .as_deref()
            != Some(&view.id)
        {
            return Err("AGENT_REQUEST_INVALID");
        }
        let exists = {
            let _guard = self
                .writer
                .lock()
                .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
            self.validated_directory(&view.project_id)?
                .join("conversations")
                .join(format!("{}.json", view.id))
                .try_exists()
                .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?
        };
        if !exists && self.conversations(&view.project_id)?.conversations.len() >= 128 {
            return Err("AGENT_SESSION_LIMIT");
        }
        self.write_conversation_file(&view.project_id, &format!("{}.json", view.id), view)?;
        let question_ids: std::collections::BTreeSet<_> = view
            .turns
            .iter()
            .filter_map(|t| t.attachment.question_id.clone())
            .collect();
        let summary = AgentConversationSummary {
            question_ids: Some(question_ids.into_iter().take(32).collect()),
            id: view.id.clone(),
            project_id: view.project_id.clone(),
            title: view.title.clone(),
            updated_at: view.updated_at,
            engine_id: view.engine_id.clone(),
            model_id: view.model_id.clone(),
        };
        self.write_conversation_file(
            &view.project_id,
            &format!("summary-{}.json", view.id),
            &summary,
        )
    }
    fn save_request(
        &self,
        project: &str,
        session: &str,
        turn: &str,
        payload: &AgentRequestPayload,
    ) -> Result<()> {
        if [session, turn].iter().any(|id| {
            uuid::Uuid::parse_str(id)
                .ok()
                .map(|v| v.to_string())
                .as_deref()
                != Some(*id)
        }) {
            return Err("AGENT_REQUEST_INVALID");
        }
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        let mut records: Vec<RequestRecord> = self.sidecar(project, REQUEST_SIDECAR)?;
        if records
            .iter()
            .any(|r| r.session == session && r.turn == turn)
        {
            return Ok(());
        }
        records.push(RequestRecord {
            session: session.into(),
            turn: turn.into(),
            payload: payload.clone(),
        });
        while records.len() > 16
            || serde_json::to_vec(&records)
                .map_err(|_| "AGENT_STATE_UNAVAILABLE")?
                .len()
                > 4 * 1024 * 1024
        {
            records.remove(0);
        }
        self.write_sidecar(project, REQUEST_SIDECAR, &records)
    }
    fn load_request(
        &self,
        project: &str,
        session: &str,
        turn: &str,
    ) -> Result<Option<AgentRequestPayload>> {
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        let records: Vec<RequestRecord> = self.sidecar(project, REQUEST_SIDECAR)?;
        Ok(records
            .into_iter()
            .find(|r| r.session == session && r.turn == turn)
            .map(|r| r.payload))
    }
    fn select_conversation(&self, project: &str, id: Option<&str>) -> Result<()> {
        self.write_conversation_file(project, "current.json", &id)
    }
    fn capture(&self, project: &str, attachment: &AgentAttachment) -> Result<CapturedDocument> {
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        let saved = self.read_document_inner(project, attachment.kind.clone())?;
        if attachment.revision != saved.revision {
            return Err("MARKDOWN_CONFLICT");
        }
        let text = match &attachment.buffer {
            Some(buffer)
                if attachment.selection.is_none()
                    && buffer.len() <= MAX_OUTPUT_BYTES
                    && !buffer.contains('\0') =>
            {
                buffer.clone()
            }
            Some(_) => return Err("AGENT_CONTEXT_INVALID"),
            None => saved.text.clone(),
        };
        if text.len() > MAX_TEXT_BYTES
            || text.contains('\0')
            || digest(&text) != attachment.source_digest
        {
            return Err("AGENT_CONTEXT_INVALID");
        }
        if let Some(selected) = &attachment.selection {
            if saved.revision.is_none() {
                return Err("AGENT_SELECTION_INVALID");
            }
            selection(&text, selected)?;
        }
        if let Some(question_id) = &attachment.question_id {
            let comments = self
                .annotations_inner(project, attachment.kind.clone())?
                .comments;
            let question = comments
                .iter()
                .find(|c| &c.id == question_id && c.question == Some(true))
                .ok_or("MARKDOWN_ANCHOR_INVALID")?;
            let selected = attachment
                .selection
                .as_ref()
                .ok_or("AGENT_SELECTION_INVALID")?;
            if attachment.research != Some(true)
                || question.anchor.resolved_start != Some(selected.range.start)
                || question.anchor.resolved_end != Some(selected.range.end)
                || question.anchor.quote != selected.quote
            {
                return Err("AGENT_SELECTION_INVALID");
            }
        }
        Ok(CapturedDocument {
            context: AgentContext {
                research: None,
                batch: if attachment.selection.is_none() && text == saved.text {
                    Some(Box::new(batch_context(
                        &text,
                        self.annotations_inner(project, attachment.kind.clone())?,
                    )))
                } else {
                    None
                },
                project_id: project.into(),
                kind: attachment.kind.clone(),
                revision: saved.revision,
                source_digest: digest(&text),
                selection: attachment.selection.clone(),
            },
            text,
        })
    }
    fn recover_apply(&self, proposal: &AgentProposal) -> Result<Option<MarkdownDocument>> {
        Ok(self
            .apply_progress(proposal)?
            .filter(|(_, ids)| {
                proposal
                    .batch
                    .as_ref()
                    .is_some_and(|b| ids.len() == b.changes.len())
            })
            .map(|(doc, _)| doc))
    }
    fn apply_progress(
        &self,
        proposal: &AgentProposal,
    ) -> Result<Option<(MarkdownDocument, Vec<String>)>> {
        if proposal.context.research.is_some() {
            return Err("AGENT_CAPABILITY_DENIED");
        }
        if proposal.batch.is_none() {
            return Ok(None);
        }
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        let Some(receipt) = self.batch_receipt(proposal)? else {
            return Ok(None);
        };
        if !receipt.settled {
            let live = self
                .read_document_inner(&proposal.context.project_id, proposal.context.kind.clone())?;
            if live != receipt.document {
                if live.revision.as_ref() == receipt.base_revision.as_ref()
                    && !receipt.applied_scope_ids.is_empty()
                {
                    return Ok(Some((live, receipt.applied_scope_ids)));
                }
                return Ok(None);
            }
            let id = receipt.pending_scope_ids.first().map(String::as_str);
            // Resume only the recorded target, never the next unconfirmed scope.
            let chosen = id.or_else(|| {
                proposal
                    .batch
                    .as_ref()?
                    .changes
                    .first()
                    .map(|c| c.scope_id.as_str())
            });
            return self.apply_batch_scopes_inner(proposal, chosen).map(Some);
        }
        let ids = Self::batch_ids(proposal, &receipt);
        Ok(Some((receipt.document, ids)))
    }
    fn apply_scope(
        &self,
        proposal: &AgentProposal,
        scope: Option<&str>,
    ) -> Result<(MarkdownDocument, Vec<String>)> {
        if proposal.batch.is_none() {
            if scope.is_some() {
                return Err("AGENT_PROPOSAL_STALE");
            }
            return self.apply(proposal).map(|doc| (doc, vec![]));
        }
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        self.apply_batch_scopes_inner(proposal, scope)
    }
    fn apply(&self, proposal: &AgentProposal) -> Result<MarkdownDocument> {
        if proposal.context.research.is_some() {
            return Err("AGENT_CAPABILITY_DENIED");
        }
        let _guard = self
            .writer
            .lock()
            .map_err(|_| "MARKDOWN_STORAGE_UNAVAILABLE")?;
        if proposal.batch.is_some() {
            return self.apply_batch_inner(proposal);
        }
        let context = &proposal.context;
        let doc = self.read_document_inner(&context.project_id, context.kind.clone())?;
        if doc.revision != context.revision || digest(&doc.text) != context.source_digest {
            return Err("MARKDOWN_CONFLICT");
        }
        let range = selection(
            &doc.text,
            context
                .selection
                .as_ref()
                .ok_or("AGENT_SELECTION_INVALID")?,
        )?;
        self.agent_locks(&context.project_id, context.kind.clone(), &range)?;
        if proposal.text.len() > MAX_OUTPUT_BYTES || proposal.text.contains('\0') {
            return Err("AGENT_OUTPUT_INVALID");
        }
        let mut text = doc.text;
        text.replace_range(range, &proposal.text);
        // The established writer rechecks revision, complete-result size and all structural locks.
        self.save_document_inner(
            &context.project_id,
            context.kind.clone(),
            context.revision.as_deref(),
            text,
            None,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ewa_saved_capture_rejects_utf8_splits_and_bounds_unsaved_questions() {
        let root = tempfile::tempdir().unwrap();
        let store = MarkdownProjects::open(root.path()).unwrap();
        let project = store.create("Prefix 中文 suffix".into()).unwrap();
        let start = project.text.find('中').unwrap();
        let mut attachment = AgentAttachment {
            question_id: None,
            research: None,
            kind: MarkdownDocumentKind::Manuscript,
            revision: Some(project.revision.clone()),
            source_digest: project.revision.clone(),
            selection: Some(AgentSelection {
                range: MarkdownRange {
                    start: (start + 1) as i64,
                    end: (start + 3) as i64,
                },
                quote: "中".into(),
            }),
            buffer: None,
        };
        assert_eq!(
            store.capture(&project.project_id, &attachment).err(),
            Some("AGENT_SELECTION_INVALID")
        );
        attachment.selection.as_mut().unwrap().range.start = start as i64;
        assert_eq!(
            store
                .capture(&project.project_id, &attachment)
                .unwrap()
                .context
                .selection
                .unwrap()
                .quote,
            "中"
        );
        // Locked source stays readable; even an identical replacement must still fail Apply.
        store
            .annotate(
                &project.project_id,
                MarkdownDocumentKind::Manuscript,
                MarkdownAnnotationAction::Lock {
                    revision: project.revision.clone(),
                    ranges: vec![MarkdownRange {
                        start: 0,
                        end: project.text.len() as i64,
                    }],
                },
            )
            .unwrap();
        let locked = store.capture(&project.project_id, &attachment).unwrap();
        assert_eq!(
            store
                .apply(&AgentProposal {
                    batch: None,
                    id: "no-op".into(),
                    context: locked.context,
                    text: "中".into()
                })
                .unwrap_err(),
            "MARKDOWN_LOCKED"
        );
        attachment.buffer = Some(project.text.clone());
        assert_eq!(
            store.capture(&project.project_id, &attachment).err(),
            Some("AGENT_CONTEXT_INVALID")
        );
        attachment.selection = None;
        attachment.buffer = Some("Unsaved question context 中文".into());
        attachment.source_digest = digest(attachment.buffer.as_deref().unwrap());
        let captured = store.capture(&project.project_id, &attachment).unwrap();
        assert_eq!(captured.text, "Unsaved question context 中文");
        assert_eq!(store.read(&project.project_id).unwrap(), project);
        attachment.buffer = Some("x".repeat(MAX_OUTPUT_BYTES + 1));
        attachment.source_digest = digest(attachment.buffer.as_deref().unwrap());
        assert_eq!(
            store.capture(&project.project_id, &attachment).err(),
            Some("AGENT_CONTEXT_INVALID")
        );
    }
    #[test]
    fn ewa_outline_proposals_preserve_surrounding_bytes_and_document_identity() {
        let root = tempfile::tempdir().unwrap();
        let store = MarkdownProjects::open(root.path()).unwrap();
        let project = store.create("Manuscript must stay".into()).unwrap();
        let outline = store
            .save_document(
                &project.project_id,
                MarkdownDocumentKind::Outline,
                None,
                "\u{feff}# Start\r\n\r\n* Target 中文\r\n* Tail\r\n".into(),
            )
            .unwrap();
        let start = outline.text.find("Target 中文").unwrap();
        let attachment = AgentAttachment {
            question_id: None,
            research: None,
            kind: MarkdownDocumentKind::Outline,
            revision: outline.revision.clone(),
            source_digest: digest(&outline.text),
            selection: Some(AgentSelection {
                range: MarkdownRange {
                    start: start as i64,
                    end: (start + "Target 中文".len()) as i64,
                },
                quote: "Target 中文".into(),
            }),
            buffer: None,
        };
        let captured = store.capture(&project.project_id, &attachment).unwrap();
        let proposal = AgentProposal {
            batch: None,
            id: "fixture-proposal".into(),
            context: captured.context,
            text: "Replacement".into(),
        };
        let changed = store.apply(&proposal).unwrap();
        assert_eq!(
            changed.text,
            "\u{feff}# Start\r\n\r\n* Replacement\r\n* Tail\r\n"
        );
        assert_eq!(store.read(&project.project_id).unwrap(), project);
    }
}

#[cfg(test)]
mod conversation_tests {
    use super::*;
    use scenesparrow_application::external_agent::*;
    use std::sync::{Arc, atomic::AtomicBool};
    struct Fixture;
    impl WritingAgent for Fixture {
        fn check(&self, _: &str, _: &str) -> Result<()> {
            Ok(())
        }
        fn run(
            &self,
            _: AgentInput,
            _: Arc<AtomicBool>,
            _: &mut dyn FnMut(AgentDelta) -> Result<()>,
        ) -> Result<AgentOutput> {
            unreachable!()
        }
    }
    #[test]
    fn mai_ac08_request_sidecar_has_a_byte_bound_and_bounded_reads() {
        let root = tempfile::tempdir().unwrap();
        let store = MarkdownProjects::open(root.path()).unwrap();
        let project = store.create("Document".into()).unwrap();
        let session = uuid::Uuid::new_v4().to_string();
        let payload = AgentRequestPayload {
            engine_id: "codex".into(),
            model_id: "model".into(),
            instructions: "Instructions".into(),
            text: "x".repeat(512 * 1024),
        };
        let mut ids = vec![];
        for _ in 0..12 {
            let turn = uuid::Uuid::new_v4().to_string();
            store
                .save_request(&project.project_id, &session, &turn, &payload)
                .unwrap();
            ids.push(turn);
        }
        let path = store
            .validated_directory(&project.project_id)
            .unwrap()
            .join(REQUEST_SIDECAR);
        assert!(std::fs::metadata(&path).unwrap().len() <= 4 * 1024 * 1024);
        assert!(
            store
                .load_request(&project.project_id, &session, &ids[0])
                .unwrap()
                .is_none()
        );
        assert_eq!(
            store
                .load_request(&project.project_id, &session, &ids[11])
                .unwrap(),
            Some(payload)
        );
        assert_eq!(
            store
                .save_request(
                    &project.project_id,
                    "../unsafe",
                    &ids[11],
                    &AgentRequestPayload {
                        engine_id: "codex".into(),
                        model_id: "model".into(),
                        instructions: String::new(),
                        text: String::new()
                    }
                )
                .unwrap_err(),
            "AGENT_REQUEST_INVALID"
        );
        std::fs::write(path, vec![b' '; 4 * 1024 * 1024 + 1]).unwrap();
        assert!(
            store
                .load_request(&project.project_id, &session, &ids[11])
                .is_err()
        );
    }
    #[test]
    fn wwp_ac02_actual_models_and_matching_payloads_survive_reopen_with_legacy_fallback() {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(MarkdownProjects::open(root.path()).unwrap());
        let project = store.create("Saved source".into()).unwrap();
        let sessions = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let owner = sessions
            .create(
                &project.project_id,
                AgentCreateSession {
                    request_id: "create".into(),
                    engine_id: "codex".into(),
                    model_id: "legacy-model".into(),
                },
            )
            .unwrap();
        let request = AgentSendTurn {
            request_id: "switched".into(),
            instruction: "Question".into(),
            capture_request: Some(true),
            engine_id: Some("deepseek".into()),
            model_id: Some("deepseek-v4-pro".into()),
            attachment: AgentAttachment {
                question_id: None,
                research: None,
                kind: MarkdownDocumentKind::Manuscript,
                revision: Some(project.revision.clone()),
                source_digest: project.revision.clone(),
                selection: None,
                buffer: None,
            },
        };
        let (turn, _) = sessions
            .start(&project.project_id, &owner.id, request.clone())
            .unwrap();
        let payload = |model: &str| AgentRequestPayload {
            engine_id: "deepseek".into(),
            model_id: model.into(),
            instructions: "Instructions".into(),
            text: "Captured source".into(),
        };
        sessions
            .emit(
                &project.project_id,
                &owner.id,
                &turn.id,
                AgentDelta::Request(payload("legacy-model")),
            )
            .unwrap();
        assert!(
            sessions
                .request_details(&project.project_id, &owner.id, &turn.id)
                .unwrap()
                .request
                .is_none()
        );
        sessions
            .emit(
                &project.project_id,
                &owner.id,
                &turn.id,
                AgentDelta::Request(payload("deepseek-v4-pro")),
            )
            .unwrap();
        sessions
            .release_dispatch(&project.project_id, &owner.id, &turn.id)
            .unwrap();
        sessions
            .finish(
                &project.project_id,
                &owner.id,
                &turn.id,
                Ok(AgentOutput {
                    changes: None,
                    replacement: None,
                    reply: "Answer".into(),
                }),
            )
            .unwrap();
        drop(sessions);
        let reopened = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let details = reopened
            .request_details(&project.project_id, &owner.id, &turn.id)
            .unwrap();
        assert_eq!(details.engine_id.as_deref(), Some("deepseek"));
        assert_eq!(details.model_id.as_deref(), Some("deepseek-v4-pro"));
        assert_eq!(details.request, Some(payload("deepseek-v4-pro")));
        assert!(
            reopened
                .start(&project.project_id, &owner.id, request)
                .unwrap()
                .1
                .is_none()
        );
        drop(reopened);
        let mut legacy = store
            .load_conversation(&project.project_id, &owner.id)
            .unwrap();
        legacy.turns[0].engine_id = None;
        legacy.turns[0].model_id = None;
        store.save_conversation(&legacy).unwrap();
        let reopened = AgentSessions::new(store, Arc::new(Fixture));
        let details = reopened
            .request_details(&project.project_id, &owner.id, &turn.id)
            .unwrap();
        assert_eq!(details.engine_id.as_deref(), Some("codex"));
        assert_eq!(details.model_id.as_deref(), Some("legacy-model"));
    }
    #[test]
    fn mai_ac08_request_capture_is_opt_in_bounded_durable_and_does_not_fail_the_turn() {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(MarkdownProjects::open(root.path()).unwrap());
        let project = store.create("Original 中文".into()).unwrap();
        let sessions = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let owner = sessions
            .create(
                &project.project_id,
                AgentCreateSession {
                    request_id: "create".into(),
                    engine_id: "codex".into(),
                    model_id: "fixture-model".into(),
                },
            )
            .unwrap();
        let payload = AgentRequestPayload {
            engine_id: "codex".into(),
            model_id: "fixture-model".into(),
            instructions: "Exact application instructions".into(),
            text: "Original 中文".into(),
        };
        let mut turns = vec![];
        for n in 0..19 {
            let request = AgentSendTurn {
                engine_id: None,
                model_id: None,
                request_id: format!("turn-{n}"),
                capture_request: if n == 0 { None } else { Some(true) },
                instruction: "Question".into(),
                attachment: AgentAttachment {
                    question_id: None,
                    research: None,
                    kind: MarkdownDocumentKind::Manuscript,
                    revision: Some(project.revision.clone()),
                    source_digest: project.revision.clone(),
                    selection: None,
                    buffer: None,
                },
            };
            let (turn, _) = sessions
                .start(&project.project_id, &owner.id, request)
                .unwrap();
            sessions
                .emit(
                    &project.project_id,
                    &owner.id,
                    &turn.id,
                    AgentDelta::Request(payload.clone()),
                )
                .unwrap();
            sessions
                .release_dispatch(&project.project_id, &owner.id, &turn.id)
                .unwrap();
            sessions
                .finish(
                    &project.project_id,
                    &owner.id,
                    &turn.id,
                    Ok(AgentOutput {
                        changes: None,
                        replacement: None,
                        reply: "Answer".into(),
                    }),
                )
                .unwrap();
            if n == 0 {
                assert!(
                    !store
                        .validated_directory(&project.project_id)
                        .unwrap()
                        .join(REQUEST_SIDECAR)
                        .exists()
                );
                assert!(
                    sessions
                        .request_details(&project.project_id, &owner.id, &turn.id)
                        .unwrap()
                        .request
                        .is_none()
                );
            }
            turns.push(turn.id);
        }
        let records: Vec<RequestRecord> =
            store.sidecar(&project.project_id, REQUEST_SIDECAR).unwrap();
        assert_eq!(records.len(), 16);
        let bytes = store
            .exchange(&project.project_id, &project.revision, None)
            .unwrap();
        let archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        assert!(
            !archive
                .file_names()
                .any(|name| name.contains("agent-requests"))
        );
        let saved: serde_json::Value = serde_json::from_slice(
            &std::fs::read(
                store
                    .validated_directory(&project.project_id)
                    .unwrap()
                    .join("conversations")
                    .join(format!("{}.json", owner.id)),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(!saved.to_string().contains("Exact application instructions"));
        drop(sessions);
        let restarted_store = Arc::new(MarkdownProjects::open(root.path()).unwrap());
        let restarted = AgentSessions::new(restarted_store.clone(), Arc::new(Fixture));
        restarted_store
            .save_document(
                &project.project_id,
                MarkdownDocumentKind::Manuscript,
                Some(project.revision.as_str()),
                "Edited later".into(),
            )
            .unwrap();
        assert!(
            restarted
                .request_details(&project.project_id, &owner.id, &turns[0])
                .unwrap()
                .request
                .is_none()
        );
        assert!(
            restarted
                .request_details(&project.project_id, &owner.id, &turns[2])
                .unwrap()
                .request
                .is_none()
        );
        assert_eq!(
            restarted
                .request_details(&project.project_id, &owner.id, &turns[3])
                .unwrap()
                .request,
            Some(payload)
        );
        assert_eq!(
            restarted
                .request_details(&project.project_id, &owner.id, "not-a-turn")
                .unwrap_err(),
            "AGENT_TURN_NOT_FOUND"
        );
        // An unavailable optional sidecar cannot change a successful downstream operation.
        let directory = restarted_store
            .validated_directory(&project.project_id)
            .unwrap();
        std::fs::remove_file(directory.join(REQUEST_SIDECAR)).unwrap();
        std::fs::create_dir(directory.join(REQUEST_SIDECAR)).unwrap();
        let current = restarted_store.read(&project.project_id).unwrap();
        let (turn, _) = restarted
            .start(
                &project.project_id,
                &owner.id,
                AgentSendTurn {
                    engine_id: None,
                    model_id: None,
                    request_id: "capture-failure".into(),
                    capture_request: Some(true),
                    instruction: "Question again".into(),
                    attachment: AgentAttachment {
                        question_id: None,
                        research: None,
                        kind: MarkdownDocumentKind::Manuscript,
                        revision: Some(current.revision.clone()),
                        source_digest: current.revision,
                        selection: None,
                        buffer: None,
                    },
                },
            )
            .unwrap();
        restarted
            .emit(
                &project.project_id,
                &owner.id,
                &turn.id,
                AgentDelta::Request(AgentRequestPayload {
                    engine_id: "codex".into(),
                    model_id: "fixture-model".into(),
                    instructions: "Instructions".into(),
                    text: "Sent".into(),
                }),
            )
            .unwrap();
        restarted
            .release_dispatch(&project.project_id, &owner.id, &turn.id)
            .unwrap();
        restarted
            .finish(
                &project.project_id,
                &owner.id,
                &turn.id,
                Ok(AgentOutput {
                    changes: None,
                    replacement: None,
                    reply: "Success".into(),
                }),
            )
            .unwrap();
        assert_eq!(
            restarted
                .read(&project.project_id, &owner.id)
                .unwrap()
                .turns
                .last()
                .unwrap()
                .status,
            AgentTurnStatus::Completed
        );
    }
    #[test]
    fn awr_ac03_restart_restores_context_dispositions_results_and_interrupted_retry() {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(MarkdownProjects::open(root.path()).unwrap());
        let project = store.create("Target 中文".into()).unwrap();
        let sessions = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let owner = sessions
            .create(
                &project.project_id,
                AgentCreateSession {
                    request_id: "create".into(),
                    engine_id: "fixture".into(),
                    model_id: "model".into(),
                },
            )
            .unwrap();
        let request = |id: &str| AgentSendTurn {
            engine_id: None,
            model_id: None,
            capture_request: None,
            request_id: id.into(),
            instruction: "First instruction 中文".into(),
            attachment: AgentAttachment {
                question_id: None,
                research: None,
                kind: MarkdownDocumentKind::Manuscript,
                revision: Some(project.revision.clone()),
                source_digest: project.revision.clone(),
                selection: Some(AgentSelection {
                    range: MarkdownRange {
                        start: 0,
                        end: project.text.len() as i64,
                    },
                    quote: project.text.clone(),
                }),
                buffer: None,
            },
        };
        let (first, _) = sessions
            .start(&project.project_id, &owner.id, request("first"))
            .unwrap();
        sessions
            .release_dispatch(&project.project_id, &owner.id, &first.id)
            .unwrap();
        sessions
            .finish(
                &project.project_id,
                &owner.id,
                &first.id,
                Ok(AgentOutput {
                    changes: None,
                    reply: "Saved reply".into(),
                    replacement: Some("Revised 中文".into()),
                }),
            )
            .unwrap();
        let proposal = sessions.read(&project.project_id, &owner.id).unwrap().turns[0]
            .proposal
            .as_ref()
            .unwrap()
            .id
            .clone();
        let result = sessions
            .apply(&project.project_id, &owner.id, &first.id, &proposal)
            .unwrap();
        sessions
            .conversation_action(
                &project.project_id,
                &owner.id,
                AgentConversationAction {
                    action: AgentConversationActionAction::Rename,
                    value: "Renamed conversation".into(),
                },
            )
            .unwrap();
        sessions
            .record_generation(
                &project.project_id,
                &owner.id,
                AgentGeneration {
                    engine_id: None,
                    model_id: None,
                    id: "generation".into(),
                    kind: AgentGenerationKind::Outline,
                    instruction: "Outline brief".into(),
                    text: "# Durable outline".into(),
                    status: AgentTurnStatus::Completed,
                    error_code: None,
                    revision: result.revision.clone(),
                    outline_revision: None,
                    created_at: 1,
                },
            )
            .unwrap();
        drop(sessions);
        let restarted = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let restored = restarted.read(&project.project_id, &owner.id).unwrap();
        assert_eq!(restored.title, "Renamed conversation");
        assert_eq!(restored.turns[0].reply, "Saved reply");
        assert_eq!(restored.turns[0].outcome, Some(AgentTurnOutcome::Applied));
        assert_eq!(restored.generations[0].text, "# Durable outline");
        assert_eq!(
            restarted
                .apply(&project.project_id, &owner.id, &first.id, &proposal)
                .unwrap(),
            result
        );
        let summary = restarted.history(&project.project_id).unwrap();
        assert_eq!(summary.current_id.as_deref(), Some(owner.id.as_str()));
        assert_eq!(summary.conversations.len(), 1);
        let saved = store.read(&project.project_id).unwrap();
        let mut follow = request("interrupted");
        follow.attachment.revision = Some(saved.revision.clone());
        follow.attachment.source_digest = saved.revision;
        follow.attachment.selection = None;
        let (pending, dispatch) = restarted
            .start(&project.project_id, &owner.id, follow.clone())
            .unwrap();
        let history = dispatch.unwrap().input.history;
        assert_eq!(history.len(), 2);
        assert!(history.iter().any(|h| h.reply == "Saved reply"));
        drop(restarted);
        let restarted = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let restored = restarted.read(&project.project_id, &owner.id).unwrap();
        assert_eq!(restored.turns[1].id, pending.id);
        assert_eq!(restored.turns[1].status, AgentTurnStatus::Failed);
        assert_eq!(
            restored.turns[1].error_code.as_deref(),
            Some("AGENT_INTERRUPTED")
        );
        follow.request_id = "explicit-retry".into();
        assert!(
            restarted
                .start(&project.project_id, &owner.id, follow)
                .unwrap()
                .1
                .is_some()
        );
        // A proposal discarded before restart cannot acquire a write path afterward.
        let other = sessions_for_discard(store.clone(), &project.project_id);
        let id = other.0;
        let turn = other.1;
        let proposal = other.2;
        let restarted = AgentSessions::new(store.clone(), Arc::new(Fixture));
        assert_eq!(
            restarted
                .apply(&project.project_id, &id, &turn, &proposal)
                .unwrap_err(),
            "AGENT_PROPOSAL_STALE"
        );
    }
    fn sessions_for_discard(
        store: Arc<MarkdownProjects>,
        project: &str,
    ) -> (String, String, String) {
        let sessions = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let saved = store.read(project).unwrap();
        let owner = sessions
            .create(
                project,
                AgentCreateSession {
                    request_id: "discard".into(),
                    engine_id: "fixture".into(),
                    model_id: "model".into(),
                },
            )
            .unwrap();
        let (turn, _) = sessions
            .start(
                project,
                &owner.id,
                AgentSendTurn {
                    engine_id: None,
                    model_id: None,
                    capture_request: None,
                    request_id: "discard-turn".into(),
                    instruction: "Discard this".into(),
                    attachment: AgentAttachment {
                        question_id: None,
                        research: None,
                        kind: MarkdownDocumentKind::Manuscript,
                        revision: Some(saved.revision.clone()),
                        source_digest: saved.revision,
                        selection: Some(AgentSelection {
                            range: MarkdownRange {
                                start: 0,
                                end: saved.text.len() as i64,
                            },
                            quote: saved.text,
                        }),
                        buffer: None,
                    },
                },
            )
            .unwrap();
        sessions
            .release_dispatch(project, &owner.id, &turn.id)
            .unwrap();
        sessions
            .finish(
                project,
                &owner.id,
                &turn.id,
                Ok(AgentOutput {
                    changes: None,
                    reply: "Preview".into(),
                    replacement: Some("Discarded replacement".into()),
                }),
            )
            .unwrap();
        let proposal = sessions.read(project, &owner.id).unwrap().turns[0]
            .proposal
            .as_ref()
            .unwrap()
            .id
            .clone();
        sessions
            .conversation_action(
                project,
                &owner.id,
                AgentConversationAction {
                    action: AgentConversationActionAction::Discard,
                    value: turn.id.clone(),
                },
            )
            .unwrap();
        (owner.id, turn.id, proposal)
    }
}

#[cfg(test)]
mod batch_tests {
    use super::*;
    use scenesparrow_application::external_agent::*;
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    struct Fixture;
    impl WritingAgent for Fixture {
        fn check(&self, _: &str, _: &str) -> Result<()> {
            Ok(())
        }
        fn run(
            &self,
            _: AgentInput,
            _: Arc<AtomicBool>,
            _: &mut dyn FnMut(AgentDelta) -> Result<()>,
        ) -> Result<AgentOutput> {
            unreachable!()
        }
    }
    fn range(text: &str, quote: &str) -> MarkdownRange {
        let start = text.find(quote).unwrap();
        MarkdownRange {
            start: start as i64,
            end: (start + quote.len()) as i64,
        }
    }
    fn setup(
        kind: MarkdownDocumentKind,
    ) -> (tempfile::TempDir, Arc<MarkdownProjects>, MarkdownDocument) {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(MarkdownProjects::open(root.path()).unwrap());
        let project = store.create("Untouched manuscript".into()).unwrap();
        let doc = store.save_document(&project.project_id, kind.clone(), (kind == MarkdownDocumentKind::Manuscript).then_some(project.revision.as_str()), "\u{feff}# 城市 · City\r\n\r\nFirst 中文\r\n\r\nSecond detail\r\n\r\nLocked ending\r\n".into()).unwrap();
        for quote in ["First 中文", "Second detail", "Locked ending"] {
            store
                .annotate(
                    &doc.project_id,
                    kind.clone(),
                    MarkdownAnnotationAction::Comment {
                        question: None,
                        revision: doc.revision.clone().unwrap(),
                        range: range(&doc.text, quote),
                        text: format!("Improve {quote}"),
                    },
                )
                .unwrap();
        }
        store
            .annotate(
                &doc.project_id,
                kind,
                MarkdownAnnotationAction::Lock {
                    revision: doc.revision.clone().unwrap(),
                    ranges: vec![range(&doc.text, "Locked ending")],
                },
            )
            .unwrap();
        (root, store, doc)
    }
    #[test]
    fn wwp_ac14_questions_are_read_only_and_only_the_unchanged_snapshot_closes() {
        let (_root, store, doc) = setup(MarkdownDocumentKind::Manuscript);
        let project = &doc.project_id;
        let kind = doc.kind.clone();
        let revision = doc.revision.clone().unwrap();
        let data = store
            .annotate(
                project,
                kind.clone(),
                MarkdownAnnotationAction::Comment {
                    question: Some(true),
                    revision: revision.clone(),
                    range: range(&doc.text, "First 中文"),
                    text: "What evidence supports this?".into(),
                },
            )
            .unwrap();
        let question = data
            .comments
            .iter()
            .find(|c| c.question == Some(true))
            .unwrap()
            .clone();
        assert_eq!(batch_context(&doc.text, data).comments.len(), 3);
        assert_eq!(
            store
                .scoped_snapshot(project, kind.clone(), &revision, &question.id)
                .unwrap_err(),
            "MARKDOWN_ANCHOR_INVALID"
        );
        store
            .annotate(
                project,
                kind.clone(),
                MarkdownAnnotationAction::Edit {
                    id: question.id.clone(),
                    revision: revision.clone(),
                    previous_text: question.text.clone(),
                    text: "A changed question".into(),
                },
            )
            .unwrap();
        assert_eq!(
            store
                .annotate(
                    project,
                    kind.clone(),
                    MarkdownAnnotationAction::AnswerQuestion {
                        revision: revision.clone(),
                        question: question.clone(),
                    }
                )
                .unwrap_err(),
            "MARKDOWN_CONFLICT"
        );
        let live = store
            .annotations(project, kind.clone())
            .unwrap()
            .comments
            .into_iter()
            .find(|c| c.id == question.id)
            .unwrap();
        store
            .annotate(
                project,
                kind.clone(),
                MarkdownAnnotationAction::AnswerQuestion {
                    revision: revision.clone(),
                    question: live.clone(),
                },
            )
            .unwrap();
        // Repeating an acknowledged close is idempotent; it never changes text or notes.
        let data = store
            .annotate(
                project,
                kind.clone(),
                MarkdownAnnotationAction::AnswerQuestion {
                    revision,
                    question: live,
                },
            )
            .unwrap();
        assert_eq!(
            data.comments
                .iter()
                .filter(|c| c.status == MarkdownCommentStatus::Open)
                .count(),
            3
        );
        assert_eq!(store.read_document(project, kind).unwrap(), doc);
    }

    #[test]
    fn wwp_ac14_history_summaries_index_retained_question_receipts() {
        let (_root, store, doc) = setup(MarkdownDocumentKind::Manuscript);
        let (sessions, owner, mut turn) = start(store.clone(), &doc, "changes");
        let mut view = sessions.read(&doc.project_id, &owner.id).unwrap();
        turn.attachment.question_id = Some("question-receipt".into());
        view.turns = vec![turn.clone(), turn];
        store.save_conversation(&view).unwrap();
        let summaries = store.conversations(&doc.project_id).unwrap();
        assert_eq!(
            summaries.conversations[0].question_ids,
            Some(vec!["question-receipt".into()])
        );
    }

    fn start(
        store: Arc<MarkdownProjects>,
        doc: &MarkdownDocument,
        mode: &str,
    ) -> (AgentSessions, AgentSession, AgentTurn) {
        let sessions = AgentSessions::new(store, Arc::new(Fixture));
        let owner = sessions
            .create(
                &doc.project_id,
                AgentCreateSession {
                    request_id: "create".into(),
                    engine_id: "fixture".into(),
                    model_id: "model".into(),
                },
            )
            .unwrap();
        let (turn, dispatch) = sessions
            .start(
                &doc.project_id,
                &owner.id,
                AgentSendTurn {
                    engine_id: None,
                    model_id: None,
                    capture_request: None,
                    request_id: "send".into(),
                    instruction: "Revise this draft".into(),
                    attachment: AgentAttachment {
                        question_id: None,
                        research: None,
                        kind: doc.kind.clone(),
                        revision: doc.revision.clone(),
                        source_digest: digest(&doc.text),
                        selection: None,
                        buffer: None,
                    },
                },
            )
            .unwrap();
        let input = dispatch.unwrap().input;
        assert_eq!(input.text, doc.text);
        let batch = input.context.batch.unwrap();
        assert_eq!(batch.comments.len(), 3);
        assert_eq!(batch.scopes.len(), 2);
        assert_eq!(batch.unresolved[0].reason, AgentUnresolvedReason::Locked);
        sessions
            .release_dispatch(&doc.project_id, &owner.id, &turn.id)
            .unwrap();
        let mut changes: Vec<_> = batch
            .scopes
            .iter()
            .enumerate()
            .map(|(n, s)| AgentBatchChange {
                scope_id: s.id.clone(),
                text: format!("Revised {} 中文", n + 1),
            })
            .collect();
        match mode {
            "question" => changes.clear(),
            "unknown" => changes[0].scope_id = "unknown".into(),
            "clarification" => changes.truncate(1),
            _ => {}
        }
        sessions
            .finish(
                &doc.project_id,
                &owner.id,
                &turn.id,
                Ok(AgentOutput {
                    reply: "Two changes; one locked comment remains.".into(),
                    replacement: None,
                    changes: Some(changes),
                }),
            )
            .unwrap();
        let turn = sessions
            .read(&doc.project_id, &owner.id)
            .unwrap()
            .turns
            .remove(0);
        (sessions, owner, turn)
    }
    #[test]
    fn wwp_ac05_legacy_full_apply_receipt_stays_complete_and_retry_safe() {
        let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
        let (_sessions, _owner, turn) = start(store.clone(), &doc, "normal");
        let proposal = turn.proposal.unwrap();
        let applied = store.apply(&proposal).unwrap();
        let name = format!("agent-apply-{}.json", proposal.id);
        let mut receipt: serde_json::Value = store.sidecar(&doc.project_id, &name).unwrap();
        for field in ["base_revision", "applied_scope_ids", "pending_scope_ids"] {
            receipt.as_object_mut().unwrap().remove(field);
        }
        store
            .write_sidecar(&doc.project_id, &name, &receipt)
            .unwrap();
        let recovered = store.apply_progress(&proposal).unwrap().unwrap();
        assert_eq!(recovered.0, applied);
        assert_eq!(
            recovered.1.len(),
            proposal.batch.as_ref().unwrap().changes.len()
        );
        store
            .save_document(
                &doc.project_id,
                doc.kind.clone(),
                applied.revision.as_deref(),
                applied.text.replace("City", "Town"),
            )
            .unwrap();
        assert_eq!(store.apply(&proposal).unwrap(), applied);
    }
    #[test]
    fn wwp_ac05_scoped_apply_shifts_utf8_ranges_and_reopens_with_confirmed_progress() {
        for kind in [
            MarkdownDocumentKind::Manuscript,
            MarkdownDocumentKind::Outline,
        ] {
            let (_root, store, doc) = setup(kind);
            let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
            let proposal = turn.proposal.unwrap();
            let changes = &proposal.batch.as_ref().unwrap().changes;
            let first = sessions
                .apply_scope(
                    &doc.project_id,
                    &owner.id,
                    &turn.id,
                    &proposal.id,
                    Some(&changes[0].scope_id),
                )
                .unwrap();
            assert_eq!(first.complete, Some(false));
            assert_eq!(
                first.applied_scope_ids,
                Some(vec![changes[0].scope_id.clone()])
            );
            let live = store
                .read_document(&doc.project_id, doc.kind.clone())
                .unwrap();
            assert!(live.text.contains("Revised 1 中文"));
            assert!(live.text.contains("Second detail"));
            assert_eq!(
                store
                    .annotations(&doc.project_id, doc.kind.clone())
                    .unwrap()
                    .comments
                    .iter()
                    .filter(|c| c.status == MarkdownCommentStatus::Resolved)
                    .count(),
                1
            );
            assert_eq!(
                sessions
                    .apply_scope(
                        &doc.project_id,
                        &owner.id,
                        &turn.id,
                        &proposal.id,
                        Some(&changes[0].scope_id)
                    )
                    .unwrap(),
                first
            );
            sessions.close(&doc.project_id, &owner.id).unwrap();
            drop(sessions);
            let sessions = AgentSessions::new(store.clone(), Arc::new(Fixture));
            let reopened = sessions.read(&doc.project_id, &owner.id).unwrap();
            assert_eq!(reopened.turns[0].apply_result.as_ref(), Some(&first));
            assert!(reopened.turns[0].outcome.is_none());
            let second = sessions
                .apply_scope(
                    &doc.project_id,
                    &owner.id,
                    &turn.id,
                    &proposal.id,
                    Some(&changes[1].scope_id),
                )
                .unwrap();
            assert_eq!(second.complete, Some(true));
            let live = store
                .read_document(&doc.project_id, doc.kind.clone())
                .unwrap();
            assert_eq!(
                live.text,
                doc.text
                    .replace("First 中文", "Revised 1 中文")
                    .replace("Second detail", "Revised 2 中文")
            );
            let notes = store
                .annotations(&doc.project_id, doc.kind.clone())
                .unwrap();
            assert_eq!(
                notes
                    .comments
                    .iter()
                    .filter(|c| c.status == MarkdownCommentStatus::Open)
                    .count(),
                1
            );
            assert_eq!(
                notes
                    .comments
                    .iter()
                    .find(|c| c.status == MarkdownCommentStatus::Open)
                    .unwrap()
                    .anchor
                    .quote,
                "Locked ending"
            );
        }
    }
    #[test]
    fn wwp_ac05_unwritten_target_can_be_superseded_without_applying_or_checking_its_scope() {
        let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
        let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
        let proposal = turn.proposal.unwrap();
        let changes = &proposal.batch.as_ref().unwrap().changes;
        store.fail_before_commit.store(true, Ordering::Relaxed);
        assert_eq!(
            sessions
                .apply_scope(
                    &doc.project_id,
                    &owner.id,
                    &turn.id,
                    &proposal.id,
                    Some(&changes[0].scope_id)
                )
                .unwrap_err(),
            "MARKDOWN_STORAGE_UNAVAILABLE"
        );
        store.fail_before_commit.store(false, Ordering::Relaxed);
        let locks = store
            .annotate(
                &doc.project_id,
                doc.kind.clone(),
                MarkdownAnnotationAction::Lock {
                    revision: doc.revision.clone().unwrap(),
                    ranges: vec![range(&doc.text, "First 中文")],
                },
            )
            .unwrap();
        let first_lock = locks.locks.last().unwrap().id.clone();
        assert_eq!(
            sessions
                .apply_scope(
                    &doc.project_id,
                    &owner.id,
                    &turn.id,
                    &proposal.id,
                    Some(&changes[0].scope_id)
                )
                .unwrap_err(),
            "MARKDOWN_LOCKED"
        );
        let result = sessions
            .apply_scope(
                &doc.project_id,
                &owner.id,
                &turn.id,
                &proposal.id,
                Some(&changes[1].scope_id),
            )
            .unwrap();
        assert_eq!(
            result.applied_scope_ids,
            Some(vec![changes[1].scope_id.clone()])
        );
        assert_eq!(
            store
                .read_document(&doc.project_id, doc.kind.clone())
                .unwrap()
                .text,
            doc.text.replace("Second detail", "Revised 2 中文")
        );
        assert_eq!(
            sessions
                .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                .unwrap_err(),
            "MARKDOWN_LOCKED"
        );
        store
            .annotate(
                &doc.project_id,
                doc.kind.clone(),
                MarkdownAnnotationAction::Unlock { id: first_lock },
            )
            .unwrap();
        assert_eq!(
            sessions
                .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                .unwrap()
                .complete,
            Some(true)
        );
    }
    #[test]
    fn wwp_ac05_partial_ack_gap_recovers_only_written_scope_and_can_discard_the_rest() {
        let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
        let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
        let proposal = turn.proposal.unwrap();
        let chosen = &proposal.batch.as_ref().unwrap().changes[0].scope_id;
        store.fail_before_commit.store(true, Ordering::Relaxed);
        assert!(
            sessions
                .apply_scope(
                    &doc.project_id,
                    &owner.id,
                    &turn.id,
                    &proposal.id,
                    Some(chosen)
                )
                .is_err()
        );
        store.fail_before_commit.store(false, Ordering::Relaxed);
        let receipt: BatchReceipt = store
            .sidecar::<Option<BatchReceipt>>(
                &doc.project_id,
                &format!("agent-apply-{}.json", proposal.id),
            )
            .unwrap()
            .unwrap();
        store
            .save_document(
                &doc.project_id,
                doc.kind.clone(),
                doc.revision.as_deref(),
                receipt.document.text.clone(),
            )
            .unwrap();
        // Read on the original process also repairs an acknowledgement gap.
        let recovered = sessions.read(&doc.project_id, &owner.id).unwrap();
        assert_eq!(
            recovered.turns[0]
                .apply_result
                .as_ref()
                .unwrap()
                .applied_scope_ids,
            Some(vec![chosen.clone()])
        );
        assert!(recovered.turns[0].outcome.is_none());
        drop(sessions);
        let sessions = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let restored = sessions.read(&doc.project_id, &owner.id).unwrap();
        assert_eq!(
            restored.turns[0].apply_result,
            recovered.turns[0].apply_result
        );
        sessions
            .conversation_action(
                &doc.project_id,
                &owner.id,
                AgentConversationAction {
                    action: AgentConversationActionAction::Discard,
                    value: turn.id.clone(),
                },
            )
            .unwrap();
        assert_eq!(
            sessions
                .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                .unwrap_err(),
            "AGENT_PROPOSAL_STALE"
        );
        assert_eq!(
            store
                .read_document(&doc.project_id, doc.kind.clone())
                .unwrap(),
            receipt.document
        );
        assert_eq!(
            store
                .annotations(&doc.project_id, doc.kind.clone())
                .unwrap()
                .comments
                .iter()
                .filter(|c| c.status == MarkdownCommentStatus::Resolved)
                .count(),
            1
        );
    }
    #[test]
    fn wwp_ac05_external_edit_preserves_remaining_proposal_and_comment_identity() {
        for mutation in ["document", "comment"] {
            let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
            let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
            let proposal = turn.proposal.unwrap();
            let changes = &proposal.batch.as_ref().unwrap().changes;
            sessions
                .apply_scope(
                    &doc.project_id,
                    &owner.id,
                    &turn.id,
                    &proposal.id,
                    Some(&changes[0].scope_id),
                )
                .unwrap();
            let live = store
                .read_document(&doc.project_id, doc.kind.clone())
                .unwrap();
            if mutation == "document" {
                store
                    .save_document(
                        &doc.project_id,
                        doc.kind.clone(),
                        live.revision.as_deref(),
                        live.text.replace("City", "Town"),
                    )
                    .unwrap();
            } else {
                let comment = &proposal
                    .context
                    .batch
                    .as_ref()
                    .unwrap()
                    .comments
                    .iter()
                    .find(|c| c.anchor.quote == "Second detail")
                    .unwrap();
                store
                    .annotate(
                        &doc.project_id,
                        doc.kind.clone(),
                        MarkdownAnnotationAction::Edit {
                            id: comment.id.clone(),
                            revision: live.revision.unwrap(),
                            previous_text: comment.text.clone(),
                            text: "New instruction".into(),
                        },
                    )
                    .unwrap();
            }
            assert_eq!(
                sessions
                    .apply_scope(
                        &doc.project_id,
                        &owner.id,
                        &turn.id,
                        &proposal.id,
                        Some(&changes[1].scope_id)
                    )
                    .unwrap_err(),
                "MARKDOWN_CONFLICT"
            );
            let reopened = sessions.read(&doc.project_id, &owner.id).unwrap();
            assert!(reopened.turns[0].outcome.is_none());
            assert_eq!(reopened.turns[0].proposal.as_ref(), Some(&proposal));
            assert_eq!(
                store
                    .annotations(&doc.project_id, doc.kind.clone())
                    .unwrap()
                    .comments
                    .iter()
                    .filter(|c| c.status == MarkdownCommentStatus::Resolved)
                    .count(),
                1
            );
        }
    }
    #[test]
    fn awr_ac06_questions_unknown_scopes_and_clarification_never_invent_edits() {
        for mode in ["question", "unknown", "clarification"] {
            let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
            let (_sessions, _owner, turn) = start(store.clone(), &doc, mode);
            match mode {
                "unknown" => {
                    assert_eq!(turn.status, AgentTurnStatus::Failed);
                    assert!(turn.proposal.is_none());
                }
                "question" => {
                    assert_eq!(turn.status, AgentTurnStatus::Completed);
                    assert!(turn.proposal.is_none());
                }
                _ => {
                    let batch = turn.proposal.unwrap().batch.unwrap();
                    assert_eq!(batch.changes.len(), 1);
                    assert_eq!(batch.unresolved.len(), 2);
                    assert!(
                        batch
                            .unresolved
                            .iter()
                            .any(|u| u.reason == AgentUnresolvedReason::Clarification)
                    );
                }
            }
            assert_eq!(
                store
                    .read_document(&doc.project_id, doc.kind.clone())
                    .unwrap(),
                doc
            );
            assert!(
                store
                    .annotations(&doc.project_id, doc.kind)
                    .unwrap()
                    .comments
                    .iter()
                    .all(|c| c.status == MarkdownCommentStatus::Open)
            );
        }
    }
    #[test]
    fn awr_ac06_two_changes_one_locked_in_both_documents_and_durable_dispositions() {
        for kind in [
            MarkdownDocumentKind::Manuscript,
            MarkdownDocumentKind::Outline,
        ] {
            let (_root, store, doc) = setup(kind);
            let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
            let proposal = turn.proposal.unwrap();
            let result = sessions
                .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                .unwrap();
            let expected = doc
                .text
                .replace("First 中文", "Revised 1 中文")
                .replace("Second detail", "Revised 2 中文");
            assert_eq!(
                store
                    .read_document(&doc.project_id, doc.kind.clone())
                    .unwrap()
                    .text,
                expected
            );
            let notes = store
                .annotations(&doc.project_id, doc.kind.clone())
                .unwrap()
                .comments;
            assert_eq!(
                notes
                    .iter()
                    .filter(|c| c.status == MarkdownCommentStatus::Resolved)
                    .count(),
                2
            );
            assert_eq!(
                notes
                    .iter()
                    .find(|c| c.status == MarkdownCommentStatus::Open)
                    .unwrap()
                    .anchor
                    .quote,
                "Locked ending"
            );
            let modified =
                std::fs::metadata(store.validated_directory(&doc.project_id).unwrap().join(
                    if doc.kind == MarkdownDocumentKind::Outline {
                        "outline.md"
                    } else {
                        "manuscript.md"
                    },
                ))
                .unwrap()
                .modified()
                .unwrap();
            assert_eq!(
                sessions
                    .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                    .unwrap(),
                result
            );
            drop(sessions);
            let restarted = AgentSessions::new(store.clone(), Arc::new(Fixture));
            assert_eq!(
                restarted
                    .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                    .unwrap(),
                result
            );
            let restored = restarted.read(&doc.project_id, &owner.id).unwrap();
            assert_eq!(restored.turns[0].outcome, Some(AgentTurnOutcome::Applied));
            assert_eq!(
                std::fs::metadata(store.validated_directory(&doc.project_id).unwrap().join(
                    if doc.kind == MarkdownDocumentKind::Outline {
                        "outline.md"
                    } else {
                        "manuscript.md"
                    }
                ))
                .unwrap()
                .modified()
                .unwrap(),
                modified
            );
            if doc.kind == MarkdownDocumentKind::Outline {
                assert_eq!(
                    store.read(&doc.project_id).unwrap().text,
                    "Untouched manuscript"
                );
            }
            let manuscript = store.read(&doc.project_id).unwrap();
            let outline = store
                .read_document(&doc.project_id, MarkdownDocumentKind::Outline)
                .unwrap();
            let zip = store
                .exchange(
                    &doc.project_id,
                    &manuscript.revision,
                    outline.revision.as_deref(),
                )
                .unwrap();
            assert!(!String::from_utf8_lossy(&zip).contains("agent-apply"));
        }
    }
    #[test]
    fn awr_ac07_changed_text_lock_and_comment_snapshot_keep_preview_and_open_notes() {
        for mutation in ["text", "lock", "comment"] {
            let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
            let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
            let proposal = turn.proposal.unwrap();
            match mutation {
                "text" => {
                    store
                        .save_document(
                            &doc.project_id,
                            doc.kind.clone(),
                            doc.revision.as_deref(),
                            doc.text.replace("City", "Town"),
                        )
                        .unwrap();
                }
                "lock" => {
                    store
                        .annotate(
                            &doc.project_id,
                            doc.kind.clone(),
                            MarkdownAnnotationAction::Lock {
                                revision: doc.revision.clone().unwrap(),
                                ranges: vec![range(&doc.text, "First 中文")],
                            },
                        )
                        .unwrap();
                }
                _ => {
                    let c = &proposal.context.batch.as_ref().unwrap().comments[0];
                    store
                        .annotate(
                            &doc.project_id,
                            doc.kind.clone(),
                            MarkdownAnnotationAction::Edit {
                                id: c.id.clone(),
                                revision: doc.revision.clone().unwrap(),
                                previous_text: c.text.clone(),
                                text: "New instruction".into(),
                            },
                        )
                        .unwrap();
                }
            }
            assert_eq!(
                sessions
                    .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                    .err(),
                Some(if mutation == "lock" {
                    "MARKDOWN_LOCKED"
                } else {
                    "MARKDOWN_CONFLICT"
                })
            );
            let saved = sessions.read(&doc.project_id, &owner.id).unwrap();
            assert_eq!(saved.turns[0].proposal.as_ref(), Some(&proposal));
            assert!(saved.turns[0].outcome.is_none());
            assert!(
                store
                    .annotations(&doc.project_id, doc.kind.clone())
                    .unwrap()
                    .comments
                    .iter()
                    .all(|c| c.status == MarkdownCommentStatus::Open)
            );
        }
    }
    #[test]
    fn awr_ac07_transient_write_failure_retries_the_same_proposal_after_restart() {
        let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
        let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
        let proposal = turn.proposal.unwrap();
        store.fail_before_commit.store(true, Ordering::Relaxed);
        assert_eq!(
            sessions
                .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                .err(),
            Some("MARKDOWN_STORAGE_UNAVAILABLE")
        );
        drop(sessions);
        store.fail_before_commit.store(false, Ordering::Relaxed);
        let restarted = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let result = restarted
            .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
            .unwrap();
        assert_eq!(
            store
                .read_document(&doc.project_id, doc.kind.clone())
                .unwrap()
                .revision
                .as_deref(),
            Some(result.revision.as_str())
        );
        assert_eq!(
            store
                .annotations(&doc.project_id, doc.kind)
                .unwrap()
                .comments
                .iter()
                .filter(|c| c.status == MarkdownCommentStatus::Resolved)
                .count(),
            2
        );
    }
    #[test]
    fn awr_ac07_write_retry_and_restart_after_markdown_commit_do_not_rewrite_or_resolve_unrelated_notes()
     {
        let (root, store, doc) = setup(MarkdownDocumentKind::Outline);
        let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
        let proposal = turn.proposal.unwrap();
        store.fail_before_commit.store(true, Ordering::Relaxed);
        assert_eq!(
            sessions
                .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                .err(),
            Some("MARKDOWN_STORAGE_UNAVAILABLE")
        );
        assert_eq!(
            store
                .read_document(&doc.project_id, doc.kind.clone())
                .unwrap(),
            doc
        );
        assert!(
            store
                .annotations(&doc.project_id, doc.kind.clone())
                .unwrap()
                .comments
                .iter()
                .all(|c| c.status == MarkdownCommentStatus::Open)
        );
        drop(sessions);
        store.fail_before_commit.store(false, Ordering::Relaxed);
        // Simulate process exit after the committed Markdown save, before comment/turn acknowledgement.
        let receipt: Option<BatchReceipt> = store
            .sidecar(
                &doc.project_id,
                &format!("agent-apply-{}.json", proposal.id),
            )
            .unwrap();
        let receipt = receipt.unwrap();
        store
            .save_document(
                &doc.project_id,
                doc.kind.clone(),
                doc.revision.as_deref(),
                receipt.document.text.clone(),
            )
            .unwrap();
        drop(store);
        let store = Arc::new(MarkdownProjects::open(root.path()).unwrap());
        // A writer fault now proves the receipt recovery never enters the Markdown writer again.
        store.fail_before_commit.store(true, Ordering::Relaxed);
        let restarted = AgentSessions::new(store.clone(), Arc::new(Fixture));
        let result = restarted
            .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
            .unwrap();
        assert_eq!(result.revision, receipt.document.revision.unwrap());
        assert_eq!(
            store
                .annotations(&doc.project_id, doc.kind.clone())
                .unwrap()
                .comments
                .iter()
                .filter(|c| c.status == MarkdownCommentStatus::Resolved)
                .count(),
            2
        );
        assert_eq!(store.apply(&proposal).unwrap().text, receipt.document.text);
    }
    #[test]
    fn awr_ac06_overlapping_detached_and_unclear_scopes_and_questions_are_bounded() {
        let (_root, store, doc) = setup(MarkdownDocumentKind::Manuscript);
        store
            .annotate(
                &doc.project_id,
                doc.kind.clone(),
                MarkdownAnnotationAction::Comment {
                    question: None,
                    revision: doc.revision.clone().unwrap(),
                    range: range(&doc.text, "中文"),
                    text: "Clarify the same phrase".into(),
                },
            )
            .unwrap();
        let changed = store
            .save_document(
                &doc.project_id,
                doc.kind.clone(),
                doc.revision.as_deref(),
                doc.text.replace("Second detail", "External passage"),
            )
            .unwrap();
        let capture = store
            .capture(
                &doc.project_id,
                &AgentAttachment {
                    question_id: None,
                    research: None,
                    kind: doc.kind.clone(),
                    revision: changed.revision.clone(),
                    source_digest: digest(&changed.text),
                    selection: None,
                    buffer: None,
                },
            )
            .unwrap();
        let batch = capture.context.batch.unwrap();
        assert_eq!(batch.scopes.len(), 1);
        assert_eq!(batch.scopes[0].comment_ids.len(), 2);
        assert!(
            batch
                .unresolved
                .iter()
                .any(|u| u.reason == AgentUnresolvedReason::Detached)
        );
        assert_eq!(
            batch_output(r#"{"reply":"Which detail should change?","changes":[]}"#)
                .unwrap()
                .changes
                .unwrap()
                .len(),
            0
        );
        assert!(batch_output(r#"{"reply":"oops","changes":[],"extra":true}"#).is_err());
        let (_root, store, doc) = setup(MarkdownDocumentKind::Outline);
        let (sessions, owner, turn) = start(store.clone(), &doc, "normal");
        sessions
            .conversation_action(
                &doc.project_id,
                &owner.id,
                AgentConversationAction {
                    action: AgentConversationActionAction::Discard,
                    value: turn.id.clone(),
                },
            )
            .unwrap();
        let proposal = turn.proposal.unwrap();
        drop(sessions);
        let restarted = AgentSessions::new(store.clone(), Arc::new(Fixture));
        assert_eq!(
            restarted
                .apply(&doc.project_id, &owner.id, &turn.id, &proposal.id)
                .err(),
            Some("AGENT_PROPOSAL_STALE")
        );
        assert!(
            store
                .annotations(&doc.project_id, doc.kind)
                .unwrap()
                .comments
                .iter()
                .all(|c| c.status == MarkdownCommentStatus::Open)
        );
    }
}

#[cfg(test)]
mod workspace_lease_tests {
    use super::*;
    #[test]
    fn dfa_lease_is_project_scoped_survives_reopen_and_releases_only_its_owner() {
        let directory = tempfile::tempdir().unwrap();
        let store = MarkdownProjects::open(directory.path()).unwrap();
        let project = store.create("Original".into()).unwrap();
        let other = store.create("Other project".into()).unwrap();
        let baseline = AgentWorkspace {
            manuscript_revision: project.revision.clone(),
            outline_revision: None,
            confirmation_turn_id: Some("plan".into()),
        };
        store
            .workspace_start(&project.project_id, "writer", &baseline, true)
            .unwrap();
        store.workspace_end(&project.project_id, "different-writer", true);
        assert_eq!(
            store
                .save(&project.project_id, &project.revision, "Blocked".into())
                .unwrap_err(),
            "AGENT_WORKSPACE_WRITE_ACTIVE"
        );
        store
            .save(&other.project_id, &other.revision, "Independent".into())
            .unwrap();
        drop(store);
        let reopened = MarkdownProjects::open(directory.path()).unwrap();
        assert_eq!(
            reopened
                .save(
                    &project.project_id,
                    &project.revision,
                    "Blocked after restart".into()
                )
                .unwrap_err(),
            "AGENT_WORKSPACE_WRITE_ACTIVE"
        );
        reopened.workspace_end(&project.project_id, "writer", false);
        assert_eq!(
            reopened
                .save(
                    &project.project_id,
                    &project.revision,
                    "Still blocked".into()
                )
                .unwrap_err(),
            "AGENT_WORKSPACE_WRITE_ACTIVE"
        );
        reopened.workspace_end(&project.project_id, "writer", true);
        reopened
            .save(
                &project.project_id,
                &project.revision,
                "Saved after stop".into(),
            )
            .unwrap();
    }
}
