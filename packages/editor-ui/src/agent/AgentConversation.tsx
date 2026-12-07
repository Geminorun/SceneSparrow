import { useCommandMenu } from "../ui/use-command-menu";
import { useDialogBackdrop } from "../ui/use-dialog-backdrop";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  AgentApplyResult,
  AgentAttachment,
  AgentContext,
  AgentConversationSummary,
  AgentGeneration,
  AgentProposal,
  AgentSession,
  AgentSelection,
  AgentTurnStatus,
  AgentTurn,
  AgentWorkspace,
} from "@scenesparrow/contracts";
import type { ExternalWritingClient } from "@scenesparrow/platform-client";
import { ApiError, validateExternalLink } from "@scenesparrow/platform-client";
import type en from "../locales/en.json";
import { applicationPreferences } from "../app-preferences";
import {
  useNoticeOwner,
  useOpenSettings,
} from "../feedback/NotificationPresenter";
import { errorMessage } from "../feedback/notifications";
import type { CompositionActions } from "../project-session/composition-actions";
import { MarkdownPreview } from "../markdown/MarkdownPreview";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { AgentModelPicker } from "./AgentModelPicker";
import { AgentSessionDetails } from "./AgentSessionDetails";
import { conversationDefaults, type AgentCatalog } from "./catalog";

type Turn = {
  workspace?: AgentWorkspace | undefined;
  instruction: string;
  createdAt: number;
  id?: string;
  sessionId?: string;
  attachment?: AgentAttachment;
  context?: AgentContext;
  reply: string;
  progress: string;
  status: AgentTurnStatus;
  error?: unknown;
  proposal?: AgentProposal | undefined;
  outcome?: "applied" | "discarded" | undefined;
  applying?: boolean;
  applyResult?: AgentApplyResult | undefined;
};
export function AgentConversation({
  client,
  catalog,
  projectId,
  t,
  active,
  documentLabel,
  pendingComments,
  pendingQuestions = 0,
  composition,
  prepareWorkspace,
  writerActive,
  jump,
  generationSaved,
  draftAction,
  generationBusy,
}: {
  client: ExternalWritingClient | undefined;
  catalog: AgentCatalog;
  projectId: string;
  t: typeof en;
  active: boolean;
  documentLabel: string;
  pendingComments: number;
  pendingQuestions?: number;
  composition: CompositionActions;
  prepareWorkspace: () => Promise<{
    context: AgentWorkspace;
    validate: () => void;
  }>;
  writerActive: (active: boolean) => void;
  jump?: (context: AgentContext, selection: AgentSelection) => void;
  generationSaved: (generation: AgentGeneration) => boolean;
  draftAction?: { current: (() => void) | null };
  generationBusy?: (busy: boolean) => void;
}) {
  const preferences = useSyncExternalStore(
    applicationPreferences.subscribe,
    applicationPreferences.getSnapshot,
  );
  const defaults = conversationDefaults(
    preferences.agentDefault,
    catalog.defaultChoice,
  );
  const [explicitChoice, setChoice] = useState<{
    engineId: string;
    modelId: string;
  } | null>(null);
  const choiceEpoch = useRef(0);
  const choice = explicitChoice ?? defaults;
  const engine = catalog.engines.find((e) => e.id === choice.engineId);
  const model =
    engine?.models.find((m) => m.id === choice.modelId) ??
    (choice.engineId !== "deepseek" && !choice.modelId
      ? engine?.models[0]
      : undefined);
  const [turns, setTurns] = useState<Turn[]>([]),
    [generations, setGenerations] = useState<AgentGeneration[]>([]);
  const [legacy, setLegacy] = useState(false);
  const [text, setText] = useState(""),
    [busy, setBusy] = useState(false);
  const [detailsSession, setDetailsSession] = useState<string | null>(null);
  const [history, setHistory] = useState<AgentConversationSummary[]>([]),
    [historyOpen, setHistoryOpen] = useState(false);
  const [search, setSearch] = useState(""),
    [renaming, setRenaming] = useState<string | null>(null),
    [rename, setRename] = useState("");
  const [pendingGeneration, setPendingGeneration] =
    useState<AgentGeneration | null>(null);
  const [title, setTitle] = useState(""),
    [more, setMore] = useState(false),
    [following, setFollowing] = useState(true);
  const textRef = useRef(text);
  textRef.current = text;
  const draftEpoch = useRef(0),
    running = useRef(false),
    mounted = useRef(true),
    generation = useRef(0);
  const session = useRef<AgentSession | null>(null),
    stream = useRef<AbortController | null>(null),
    currentTurn = useRef<Turn | null>(null);
  const composerComposing = useRef(false);
  const sendIntent = useRef<{ key: string; dispatched: boolean } | null>(null);
  const transcript = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    historyMenu = useRef<HTMLDivElement>(null),
    historyTrigger = useRef<HTMLButtonElement>(null);
  const moreMenu = useRef<HTMLDivElement>(null);
  const historySearch = useRef<HTMLInputElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const focusHistory = useRef(false);
  const historyHover = useCommandMenu(historyMenu, historyOpen, (open) => {
    setHistoryOpen(open);
  });
  const moreHover = useCommandMenu(moreMenu, more, setMore);
  useEffect(() => {
    if (renaming) renameInput.current?.focus();
  }, [renaming]);
  useEffect(() => {
    if (!historyOpen) return;
    if (focusHistory.current) historySearch.current?.focus();
    focusHistory.current = false;
    void refreshHistory().catch(notice.report);
  }, [historyOpen]);
  useEffect(() => {
    generationBusy?.(busy);
  }, [busy]);
  const notice = useNoticeOwner(),
    openSettings = useOpenSettings();
  const redraw = () => {
    if (mounted.current) setTurns((current) => [...current]);
  };
  const refreshHistory = async () => {
    const data = await client?.history?.(projectId);
    if (mounted.current && data) setHistory(data.conversations);
    return data;
  };
  function detach() {
    setDetailsSession(null);
    generation.current++;
    if (sendIntent.current) composition.cancel(sendIntent.current.key);
    sendIntent.current = null;
    stream.current?.abort();
    stream.current = null;
    currentTurn.current = null;
    running.current = false;
  }
  async function watch(
    owner: AgentSession,
    turn: Turn,
    identity: number,
    owned = false,
  ) {
    if (!client || !turn.id) return;
    const controller = new AbortController();
    let settled: AgentTurn | undefined;
    let terminal = false;
    stream.current = controller;
    currentTurn.current = turn;
    running.current = true;
    setBusy(true);
    try {
      await client.stream(
        projectId,
        owner.id,
        turn.id,
        0,
        (event) => {
          if (
            !mounted.current ||
            generation.current !== identity ||
            controller.signal.aborted ||
            event.sessionId !== owner.id ||
            event.turnId !== turn.id ||
            event.projectId !== projectId
          )
            return;
          if (event.type === "text") turn.reply += event.text;
          else if (event.type === "progress") turn.progress = event.text;
          else if (event.type === "proposal") turn.proposal = event.proposal;
          else {
            terminal = true;
            turn.reply = event.reply;
            turn.status = event.status;
            turn.progress = "";
            if (event.status !== "completed") delete turn.proposal;
            if (event.errorCode) {
              turn.error = event.errorCode;
              notice.report(event.errorCode);
            }
          }
          redraw();
        },
        controller.signal,
      );
      if (
        turn.context?.research &&
        mounted.current &&
        generation.current === identity &&
        !controller.signal.aborted
      ) {
        const saved = await client
          .read(projectId, owner.id)
          .catch((failure) => {
            if (
              mounted.current &&
              generation.current === identity &&
              !controller.signal.aborted
            )
              notice.report(failure);
            return null;
          });
        if (
          mounted.current &&
          generation.current === identity &&
          !controller.signal.aborted
        ) {
          settled = saved?.turns.find((item) => item.id === turn.id);
          if (settled) turn.context = settled.context;
          redraw();
        }
      }
      if (generation.current === identity && turn.status === "running")
        throw new ApiError("AGENT_STREAM_INTERRUPTED");
    } catch (failure) {
      if (
        mounted.current &&
        generation.current === identity &&
        !controller.signal.aborted
      ) {
        turn.status = "failed";
        turn.error = failure;
        notice.report(failure);
        redraw();
      }
    } finally {
      if (mounted.current && generation.current === identity) {
        if (!owned) {
          running.current = false;
          setBusy(false);
        }
        stream.current = null;
        void refreshHistory().catch(notice.report);
      }
    }
    return settled ?? (terminal && !turn.context?.research ? null : undefined);
  }
  async function load(id: string, preserveChoice = false, automatic = false) {
    if (!client || running.current) return;
    detach();
    setPendingGeneration(null);
    const identity = generation.current;
    const selectedEpoch = choiceEpoch.current;
    setBusy(true);
    try {
      await client.conversationAction?.(projectId, id, {
        action: "open",
        value: "",
      });
      const owner = await client.read(projectId, id);
      if (owner.projectId !== projectId)
        throw new ApiError("AGENT_CONTEXT_INVALID");
      if (!mounted.current || generation.current !== identity) return;
      const historical =
        owner.turns.some((turn) => !turn.workspace) ||
        owner.generations.length > 0;
      if (automatic && historical) {
        setBusy(false);
        return;
      }
      setLegacy(historical);
      session.current = owner;
      setTitle(owner.title);
      if (!preserveChoice && choiceEpoch.current === selectedEpoch) {
        const latest = [...owner.turns]
          .reverse()
          .find((turn) => turn.engineId && turn.modelId);
        setChoice({
          engineId: latest?.engineId ?? owner.engineId,
          modelId: latest?.modelId ?? owner.modelId,
        });
      }
      const loaded: Turn[] = owner.turns.map((turn) => ({
        workspace: turn.workspace,
        instruction: turn.instruction,
        createdAt: turn.createdAt,
        id: turn.id,
        sessionId: owner.id,
        context: turn.context,
        attachment: turn.attachment,
        reply: turn.reply,
        progress: "",
        status: turn.status,
        error: turn.errorCode ?? turn.applyError,
        proposal: turn.proposal ?? undefined,
        outcome: turn.outcome ?? undefined,
        applyResult: turn.applyResult ?? undefined,
      }));
      setTurns(loaded);
      setGenerations(owner.generations);
      setPendingGeneration(null);
      setHistoryOpen(false);
      follow.current = true;
      setFollowing(true);
      const pending = loaded.find((turn) => turn.status === "running");
      if (pending) void watch(owner, pending, identity);
      else setBusy(false);
    } catch (failure) {
      if (mounted.current && generation.current === identity) {
        setBusy(false);
        notice.report(failure);
      }
    }
  }
  useEffect(() => {
    mounted.current = true;
    const identity = generation.current;
    void refreshHistory()
      .then((data) => {
        if (
          mounted.current &&
          generation.current === identity &&
          !session.current &&
          data?.currentId
        )
          void load(data.currentId, false, true);
      })
      .catch(notice.report);
    return () => {
      mounted.current = false;
      detach();
    };
  }, [client, projectId]);
  useEffect(() => {
    if (active && follow.current && transcript.current)
      transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [turns, generations, active]);
  async function fresh(preserveChoice = false) {
    if (running.current) return;
    detach();
    const identity = generation.current;
    running.current = true;
    setBusy(true);
    setLegacy(false);
    session.current = null;
    setTurns([]);
    setGenerations([]);
    setPendingGeneration(null);
    setTitle("");
    if (!preserveChoice) setChoice(null);
    setHistoryOpen(false);
    try {
      await client?.conversationAction?.(projectId, "new", {
        action: "new",
        value: "",
      });
    } finally {
      if (mounted.current && generation.current === identity) {
        running.current = false;
        setBusy(false);
      }
    }
  }
  async function owner(identity: number, generationOnly = false) {
    if (!client || (!generationOnly && (!engine || !model)))
      throw new ApiError("AGENT_MODEL_UNAVAILABLE");
    if (session.current) return session.current;
    const created = await client.create(projectId, {
      requestId: crypto.randomUUID(),
      engineId:
        generationOnly && (!engine?.available || !model)
          ? "direct-api"
          : engine!.id,
      modelId:
        generationOnly && (!engine?.available || !model)
          ? "global-text-default"
          : model!.id,
    });
    if (!mounted.current || generation.current !== identity) {
      void client.close(projectId, created.id).catch(() => {});
      throw new ApiError("AGENT_CONTEXT_STALE");
    }
    session.current = created;
    setChoice({ engineId: created.engineId, modelId: created.modelId });
    return created;
  }
  async function send(retry?: Turn, supplied?: string) {
    if (
      running.current ||
      legacy ||
      !client ||
      (!composition.composing &&
        (!engine?.available ||
          !model ||
          !(retry?.instruction ?? supplied ?? textRef.current).trim()))
    )
      return;
    running.current = true;
    setBusy(true);
    generationBusy?.(true);
    const identity = generation.current;
    const intent = {
      key: `agent:send:${crypto.randomUUID()}`,
      dispatched: false,
    };
    sendIntent.current = intent;
    currentTurn.current = null;
    const valid = () =>
      mounted.current &&
      generation.current === identity &&
      sendIntent.current === intent;
    let turn: Turn | undefined;
    let writing = false;
    try {
      await composition.run(
        intent.key,
        async () => {
          if (!valid() || !engine?.available || !model) return;
          const input = retry?.instruction ?? supplied ?? textRef.current;
          if (!input.trim()) return;
          const epoch = draftEpoch.current;
          const prepared = await prepareWorkspace();
          const workspace = prepared.context;
          if (!valid()) return;
          const previous = turns[turns.length - 1];
          const confirms =
            /^(?:按这个改|就按这个改|确认修改|我确认此计划|I confirm the plan)[。.!！]*$/u.test(
              input.trim(),
            );
          if (confirms) {
            if (
              retry ||
              !previous?.id ||
              previous.status !== "completed" ||
              !previous.workspace ||
              previous.workspace.confirmationTurnId ||
              previous.workspace.manuscriptRevision !==
                workspace.manuscriptRevision ||
              previous.workspace.outlineRevision !== workspace.outlineRevision
            )
              throw new ApiError("AGENT_CONFIRMATION_INVALID");
            workspace.confirmationTurnId = previous.id;
          }
          turn = {
            instruction: input,
            createdAt: Date.now(),
            workspace,
            reply: "",
            progress: "",
            status: "running",
          };
          const current = turn;
          setTurns((items) => [...items, current]);
          currentTurn.current = current;
          const conversation = await owner(identity);
          if (!valid()) return;
          prepared.validate();
          current.sessionId = conversation.id;
          const requestId = crypto.randomUUID();
          writing = !!workspace.confirmationTurnId;
          if (writing) writerActive(true);
          intent.dispatched = true;
          let accepted: AgentTurn;
          try {
            accepted = await client.send(projectId, conversation.id, {
              requestId,
              instruction: input,
              workspace,
              engineId: engine.id,
              modelId: model.id,
            });
          } catch (failure) {
            const saved = await client.read(projectId, conversation.id);
            const recovered = saved.turns.find(
              (item) => item.requestId === requestId,
            );
            if (!recovered) throw failure;
            accepted = recovered;
          }
          if (!valid()) return;
          Object.assign(current, {
            id: accepted.id,
            createdAt: accepted.createdAt,
            workspace: accepted.workspace,
            status: accepted.status,
            reply: accepted.reply,
            error: accepted.errorCode ?? undefined,
          });
          setTitle(conversation.title || input.slice(0, 60));
          if (
            !retry &&
            supplied === undefined &&
            draftEpoch.current === epoch
          ) {
            textRef.current = "";
            setText("");
          }
          if (current.status === "running")
            await watch(conversation, current, identity, true);
        },
        valid,
      );
    } catch (failure) {
      if (valid()) {
        if (turn) {
          if (turn.status === "running") turn.status = "failed";
          turn.error = failure;
          redraw();
        }
        notice.report(failure);
      }
    } finally {
      if (writing) writerActive(false);
      if (valid()) {
        running.current = false;
        setBusy(false);
      }
    }
  }
  async function stop() {
    const turn = currentTurn.current,
      conversation = session.current,
      identity = generation.current;
    if (turn?.id && conversation && client) {
      try {
        const settled = await client.cancel(
          projectId,
          conversation.id,
          turn.id,
        );
        turn.context = settled.context;
        turn.status = settled.status;
        if (settled.status !== "running") turn.progress = "";
        turn.error = settled.errorCode ?? undefined;
        turn.reply = settled.reply || turn.reply;
        turn.proposal = settled.proposal ?? undefined;
        turn.outcome = settled.outcome ?? undefined;
        redraw();
        if (settled.status === "running") return;
      } catch (failure) {
        if (mounted.current && generation.current === identity)
          notice.report(failure);
        return;
      }
    } else if (sendIntent.current?.dispatched && conversation && client) {
      await client.close(projectId, conversation.id).catch(notice.report);
      if (
        mounted.current &&
        generation.current === identity &&
        session.current === conversation
      )
        session.current = null;
    }
    if (
      mounted.current &&
      generation.current === identity &&
      (session.current === conversation || session.current === null)
    ) {
      if (turn && !turn.id) {
        turn.status = "cancelled";
        turn.progress = "";
        redraw();
      }
      detach();
      setBusy(false);
    }
  }
  useEffect(() => {
    if (draftAction)
      draftAction.current = () => void runGeneration("draft", "");
    return () => {
      if (draftAction) draftAction.current = null;
    };
  });
  async function runGeneration(
    kind: "outline" | "draft",
    suppliedBrief?: string,
  ) {
    setMore(false);
    const instruction =
      kind === "outline" ? t.agentOutlinePlan : t.agentDraftPlan;
    await send(
      undefined,
      `${instruction}${(suppliedBrief ?? textRef.current).trim() ? `\n\n${suppliedBrief ?? textRef.current}` : ""}`,
    );
  }
  const timeline = [
    ...turns.map((turn) => ({ createdAt: turn.createdAt, turn, entry: null })),
    ...[...generations, ...(pendingGeneration ? [pendingGeneration] : [])].map(
      (entry) => ({
        createdAt: entry.createdAt,
        turn: null,
        entry,
      }),
    ),
  ].sort((a, b) => a.createdAt - b.createdAt);
  return (
    <div className="agent-conversation">
      {detailsSession && client?.requestDetails && (
        <AgentSessionDetails
          client={client}
          projectId={projectId}
          sessionId={detailsSession}
          t={t}
          active={active}
          close={() => setDetailsSession(null)}
          returnFocus={() => {
            if (historyTrigger.current?.isConnected)
              historyTrigger.current.focus();
          }}
        />
      )}
      <header className="agent-heading">
        <strong title={title}>{title || t.agentConversation}</strong>
        <div
          ref={historyMenu}
          className="agent-history-anchor"
          onPointerEnter={historyHover.onPointerEnter}
          onPointerLeave={historyHover.onPointerLeave}
          onPointerDown={historyHover.onPointerDown}
        >
          <button
            ref={historyTrigger}
            disabled={busy}
            className="quiet-button"
            aria-expanded={historyOpen}
            onClick={() => {
              focusHistory.current = !historyOpen;
              historyHover.setOpen(!historyOpen);
              if (historyOpen) historyTrigger.current?.focus();
            }}
          >
            {t.agentHistory}
          </button>
          {historyOpen && (
            <div
              className="agent-history-menu"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setHistoryOpen(false);
                }
              }}
            >
              {client?.requestDetails && (
                <>
                  <button
                    disabled={!session.current}
                    onClick={() => {
                      setDetailsSession(session.current?.id ?? null);
                      setHistoryOpen(false);
                    }}
                  >
                    {t.agentSessionDetails}
                  </button>
                </>
              )}
              <input
                ref={historySearch}
                aria-label={t.agentHistorySearch}
                placeholder={t.agentHistorySearch}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="agent-history-list">
                {history
                  .filter((item) =>
                    item.title
                      .toLocaleLowerCase()
                      .includes(search.toLocaleLowerCase()),
                  )
                  .map((item) => (
                    <div key={item.id} className="agent-history-row">
                      {renaming === item.id ? (
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            void client
                              ?.conversationAction?.(projectId, item.id, {
                                action: "rename",
                                value: rename,
                              })
                              .then(() => {
                                setRenaming(null);
                                if (session.current?.id === item.id)
                                  setTitle(rename);
                                return refreshHistory();
                              })
                              .catch(notice.report);
                          }}
                        >
                          <input
                            ref={renameInput}
                            aria-label={t.agentRename}
                            value={rename}
                            onChange={(event) => setRename(event.target.value)}
                          />
                          <button disabled={!rename.trim()}>
                            {t.markdownSave}
                          </button>
                        </form>
                      ) : (
                        <>
                          <button
                            className="quiet-button agent-history-title"
                            aria-current={
                              session.current?.id === item.id
                                ? "true"
                                : undefined
                            }
                            onClick={() => void load(item.id)}
                          >
                            {item.title || t.agentConversation}
                          </button>
                          <button
                            className="quiet-button"
                            aria-label={`${t.agentRename}: ${item.title}`}
                            onClick={() => {
                              setRenaming(item.id);
                              setRename(item.title);
                            }}
                          >
                            {t.agentRename}
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                {!history.length && (
                  <p className="muted">{t.agentHistoryEmpty}</p>
                )}
              </div>
            </div>
          )}
        </div>
        <button
          className="quiet-button"
          aria-label={t.agentNewConversation}
          disabled={busy}
          title={t.agentNewConversation}
          onClick={() => void fresh().catch(notice.report)}
        >
          ＋
        </button>
      </header>
      <div
        ref={transcript}
        className="agent-transcript"
        role="log"
        aria-label={t.agentConversation}
        aria-live="polite"
        onScroll={() => {
          const node = transcript.current!;
          follow.current =
            node.scrollHeight - node.scrollTop - node.clientHeight < 48;
          setFollowing(follow.current);
        }}
      >
        {!turns.length && !generations.length && (
          <p className="muted">{t.agentWelcome}</p>
        )}
        {timeline.map(({ turn, entry }, index) =>
          turn ? (
            <article
              className="agent-turn"
              key={turn.id ?? index}
              data-agent-status={turn.status}
            >
              <p className="agent-instruction">{turn.instruction}</p>
              <div className="agent-response">
                {turn.context && !turn.workspace && (
                  <p className="agent-turn-context muted">
                    {turn.context.research
                      ? t.agentResearchContext.replace(
                          "{document}",
                          turn.context.kind === "outline"
                            ? t.writingOutline
                            : t.manuscript,
                        )
                      : t.agentBatchContext
                          .replace(
                            "{document}",
                            turn.context.kind === "outline"
                              ? t.writingOutline
                              : t.manuscript,
                          )
                          .replace(
                            "{count}",
                            String(turn.context.batch?.comments.length ?? 0),
                          )}
                  </p>
                )}
                {turn.context?.research && (
                  <blockquote className="agent-research-quote">
                    {turn.context.selection?.quote}
                    {jump && turn.context.selection && (
                      <button
                        className="quiet-button"
                        onClick={() => {
                          try {
                            jump(turn.context!, turn.context!.selection!);
                          } catch (failure) {
                            notice.report(failure);
                          }
                        }}
                      >
                        {t.markdownGoToComment}
                      </button>
                    )}
                  </blockquote>
                )}
                <div className="agent-reply">
                  <MarkdownPreview text={turn.reply} />
                </div>
                {turn.context?.research && (
                  <section
                    className="agent-research-sources"
                    aria-label={t.agentResearchSources}
                  >
                    <p className="muted">
                      {turn.context.research.status === "pending" &&
                      turn.status !== "running"
                        ? t.agentResearchReadback
                        : t[`agentResearch_${turn.context.research.status}`]}
                    </p>
                    {turn.context.research.sources.length > 0 && (
                      <ul>
                        {turn.context.research.sources.map((source) => {
                          let href: string | undefined;
                          try {
                            if (source.url) {
                              validateExternalLink(source.url);
                              href = source.url;
                            }
                          } catch {
                            /* Persisted external data cannot introduce an unsafe link. */
                          }
                          return (
                            <li key={source.id}>
                              {href ? (
                                <a
                                  href={href}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  {source.title}
                                </a>
                              ) : (
                                <strong>{source.title}</strong>
                              )}
                              <span className="muted"> [{source.id}]</span>
                              <details>
                                <summary>{t.agentResearchExcerpt}</summary>
                                <p>{source.excerpt}</p>
                              </details>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                )}
                {(turn.progress ||
                  turn.error ||
                  turn.status !== "completed") && (
                  <p role="status" className="muted">
                    {turn.error
                      ? errorMessage(turn.error, t)
                      : turn.progress === "agentResearchWorking"
                        ? t.agentResearchWorking
                        : turn.progress === "agentWorking"
                          ? t.agentWorking
                          : turn.progress || t[`agentStatus_${turn.status}`]}
                  </p>
                )}
                {legacy && turn.proposal && (
                  <details className="agent-historical-proposal">
                    <summary>
                      {t.agentProposal}
                      {turn.outcome
                        ? ` · ${turn.outcome === "applied" ? t.agentApplied : t.agentDiscarded}`
                        : ""}
                    </summary>
                    {turn.proposal.batch ? (
                      turn.proposal.batch.changes.map((change) => (
                        <MarkdownPreview
                          key={change.scopeId}
                          text={change.text}
                        />
                      ))
                    ) : (
                      <MarkdownPreview text={turn.proposal.text} />
                    )}
                  </details>
                )}
                {!legacy &&
                  index === timeline.length - 1 &&
                  !turn.workspace?.confirmationTurnId &&
                  (["failed", "cancelled"].includes(turn.status) ||
                    (turn.status === "completed" &&
                      turn.context?.research &&
                      ["unavailable", "empty", "partial"].includes(
                        turn.context.research.status,
                      ))) && (
                    <button
                      className="quiet-button agent-retry"
                      disabled={busy}
                      aria-label={t.agentRetryFresh}
                      title={t.agentRetryFresh}
                      onClick={() => void send(turn)}
                    >
                      <WorkspaceIcon name="retry" />
                    </button>
                  )}
              </div>
            </article>
          ) : entry ? (
            <article
              className="agent-turn"
              key={entry.id}
              data-generation-status={entry.status}
            >
              <strong>
                {entry.kind === "outline"
                  ? t.markdownGenerateOutline
                  : t.markdownGenerateDraft}
              </strong>
              {entry.modelId && (
                <p className="muted">
                  {entry.engineId} · {entry.modelId}
                </p>
              )}
              {entry.instruction && (
                <p className="agent-instruction">{entry.instruction}</p>
              )}
              {entry.errorCode ? (
                <p role="status">{errorMessage(entry.errorCode, t)}</p>
              ) : entry.status === "running" ? (
                <p role="status">{t.markdownWritingProgress}</p>
              ) : null}
              {entry.text && (
                <>
                  {generationSaved(entry) && (
                    <p className="muted" role="status">
                      {t.markdownDraftSaved}
                    </p>
                  )}
                  <details>
                    <summary>{t.agentGenerationResult}</summary>
                    <MarkdownPreview text={entry.text} />
                  </details>
                </>
              )}
            </article>
          ) : null,
        )}
      </div>
      {!following && (
        <button
          className="agent-jump-latest"
          onClick={() => {
            follow.current = true;
            setFollowing(true);
            const node = transcript.current;
            if (node) node.scrollTop = node.scrollHeight;
          }}
        >
          {t.agentLatest}
        </button>
      )}
      <div className="agent-composer">
        <div className="agent-context-chip">
          <span className="agent-document-context" title={documentLabel}>
            {documentLabel}· {t.agentDocumentContext}
          </span>
          {pendingQuestions > 0 && (
            <span className="agent-pending-comments">
              {t.agentPendingQuestions.replace(
                "{count}",
                String(pendingQuestions),
              )}
            </span>
          )}
          {pendingComments > 0 && (
            <span className="agent-pending-comments">
              {t.agentPendingComments.replace(
                "{count}",
                String(pendingComments),
              )}
            </span>
          )}
        </div>
        {!engine?.available && (
          <p role="status" className="muted">
            {catalog.loading ? t.agentChecking : t.AGENT_UNAVAILABLE}{" "}
            <button
              className="quiet-button"
              onClick={() => openSettings("agent")}
            >
              {t.notificationOpenSettings}
            </button>
          </p>
        )}
        <p className="muted">
          {legacy ? t.agentLegacyReadOnly : t.agentConfirmationHelp}
        </p>
        <textarea
          disabled={legacy}
          id="markdown-agent-composer"
          aria-label={t.agentInstruction}
          placeholder={t.agentPlaceholder}
          value={text}
          onChange={(event) => {
            draftEpoch.current++;
            textRef.current = event.target.value;
            setText(event.target.value);
          }}
          onCompositionStart={() => {
            composerComposing.current = true;
            composition.composition("agent-composer", true);
          }}
          onCompositionEnd={() => {
            composerComposing.current = false;
            composition.composition("agent-composer", false);
          }}
          onBlur={() =>
            composition.blur("agent-composer", () => {
              composerComposing.current = false;
              composition.composition("agent-composer", false);
            })
          }
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (!event.shiftKey || event.ctrlKey || event.metaKey) &&
              !event.altKey &&
              !event.nativeEvent.isComposing &&
              !composerComposing.current &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault();
              if (!event.repeat) void send();
            }
          }}
        />
        <div className="agent-toolbar agent-composer-toolbar">
          <div
            className="agent-add-anchor"
            ref={moreMenu}
            onPointerEnter={moreHover.onPointerEnter}
            onPointerLeave={moreHover.onPointerLeave}
            onPointerDown={moreHover.onPointerDown}
          >
            <button
              className="quiet-button"
              aria-label={t.agentAdd}
              aria-expanded={more}
              onClick={() => moreHover.setOpen(!more)}
            >
              ＋
            </button>
            {more && (
              <div className="agent-add-menu">
                <button
                  disabled={busy || legacy || !engine?.available || !model}
                  onClick={() => void runGeneration("outline")}
                >
                  {t.markdownGenerateOutline}
                </button>
                <button
                  disabled={busy || legacy || !engine?.available || !model}
                  onClick={() => void runGeneration("draft")}
                >
                  {t.markdownGenerateDraft}
                </button>
              </div>
            )}
          </div>
          <AgentModelPicker
            disabled={busy}
            workspaceOnly
            catalog={catalog}
            choice={{
              engineId: choice.engineId,
              modelId:
                choice.engineId === "direct-api"
                  ? "global-text-default"
                  : (model?.id ?? choice.modelId),
            }}
            change={(next) => {
              if (running.current) return;
              if (next.engineId !== choice.engineId)
                void fresh(true).catch(notice.report);
              choiceEpoch.current++;
              setChoice(next);
            }}
            t={t}
          />
          {busy && pendingGeneration ? (
            <button disabled>{t.agentWorking}</button>
          ) : busy ? (
            <button onClick={() => void stop()}>{t.agentStop}</button>
          ) : (
            <button
              disabled={legacy || !text.trim() || !engine?.available || !model}
              onClick={() => void send()}
            >
              {t.agentSend}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
