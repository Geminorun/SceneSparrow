import { useDialogBackdrop } from "../ui/use-dialog-backdrop";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  AgentRequestDetails,
  AgentSession,
} from "@scenesparrow/contracts";
import type { ExternalWritingClient } from "@scenesparrow/platform-client";
import { ApiError } from "@scenesparrow/platform-client";
import type en from "../locales/en.json";
import { useNoticeOwner } from "../feedback/NotificationPresenter";

export function AgentSessionDetails({
  client,
  projectId,
  sessionId,
  t,
  active,
  close,
  returnFocus,
}: {
  client: ExternalWritingClient;
  projectId: string;
  sessionId: string;
  t: typeof en;
  active: boolean;
  close: () => void;
  returnFocus: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useDialogBackdrop(() => {
    dismiss();
  });
  const [session, setSession] = useState<AgentSession | null>(null);
  const [copiedFor, setCopiedFor] = useState<string | null>(null);
  const [turnId, setTurnId] = useState("");
  const [details, setDetails] = useState<AgentRequestDetails | null>(null);
  const notice = useNoticeOwner();
  useEffect(() => {
    const node = dialog.current;
    if (active) node?.showModal();
    return () => {
      node?.close();
    };
  }, [active]);
  useEffect(() => {
    let cancelled = false;
    void client
      .read(projectId, sessionId)
      .then((value) => {
        if (value.id !== sessionId || value.projectId !== projectId)
          throw new ApiError("AGENT_CONTEXT_INVALID");
        if (!cancelled) setSession(value);
      })
      .catch((error) => {
        if (!cancelled) notice.report(error);
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId, sessionId]);
  useEffect(() => {
    let cancelled = false;
    setDetails(null);
    setCopiedFor(null);
    if (turnId)
      void client
        .requestDetails?.(projectId, sessionId, turnId)
        .then((value) => {
          if (
            value.projectId !== projectId ||
            value.sessionId !== sessionId ||
            value.turnId !== turnId
          )
            throw new ApiError("AGENT_CONTEXT_INVALID");
          if (!cancelled) setDetails(value);
        })
        .catch((error) => {
          if (!cancelled) notice.report(error);
        });
    return () => {
      cancelled = true;
    };
  }, [client, projectId, sessionId, turnId]);
  function dismiss() {
    dialog.current?.close();
    close();
    returnFocus();
  }
  const selectedDetails = details?.turnId === turnId ? details : null;
  const value = turnId ? selectedDetails : session;
  const json = value ? JSON.stringify(value, null, 2) : "";
  return createPortal(
    <dialog
      {...backdrop}
      ref={dialog}
      className="agent-details-dialog"
      aria-label={t.agentSessionDetails}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <header className="agent-toolbar">
        <strong>{t.agentSessionDetails}</strong>
        <button className="quiet-button" onClick={dismiss}>
          {t.close}
        </button>
      </header>
      <select
        aria-label={t.agentDetailsContent}
        value={turnId}
        onChange={(event) => {
          setCopiedFor(null);
          setTurnId(event.target.value);
        }}
      >
        <option value="">{t.agentSessionJson}</option>
        {session?.turns.map((turn, index) => (
          <option key={turn.id} value={turn.id}>
            {index + 1} · {turn.engineId ?? session.engineId} ·{" "}
            {turn.modelId ?? session.modelId} ·{" "}
            {t[`agentStatus_${turn.status}`]} · {turn.instruction.slice(0, 60)}
          </option>
        ))}
      </select>
      {selectedDetails && !selectedDetails.request && (
        <p role="status" className="muted">
          {t.agentRequestUnavailable}
        </p>
      )}
      <pre tabIndex={0} aria-label={t.agentSessionJson}>
        {json}
      </pre>
      {copiedFor === turnId && <p role="status">{t.agentJsonCopied}</p>}
      <footer className="agent-toolbar">
        <button
          disabled={!json}
          onClick={() => {
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(json))
              .then(() => setCopiedFor(turnId))
              .catch(notice.report);
          }}
        >
          {t.agentCopyJson}
        </button>
        <button
          disabled={!json}
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([json], { type: "application/json" }),
            );
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `agent-${sessionId}${turnId ? `-${turnId}` : ""}.json`;
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          {t.agentDownloadJson}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
