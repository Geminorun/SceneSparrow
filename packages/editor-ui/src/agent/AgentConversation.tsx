import { useCommandMenu } from "../ui/use-command-menu";
import { useDialogBackdrop } from "../ui/use-dialog-backdrop";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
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
  MarkdownComment,
  AgentTurn,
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
import { reviewLines } from "./review-diff";
import { trapDialogFocus } from "../ui/dialog-focus";
import { agentAttachment, proposalText, type AgentCapture } from "./context";
import { MarkdownPreview } from "../markdown/MarkdownPreview";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { AgentModelPicker } from "./AgentModelPicker";
import { AgentSessionDetails } from "./AgentSessionDetails";
import { conversationDefaults, type AgentCatalog } from "./catalog";

function requestsDraft(text: string) {
  return (
    /^(?:嗯[，,\s]*)?(?:那么|那就)?[，,\s]*(?:请|帮我|请帮我)?(?:根据|按照|基于)大纲(?:生成|写出|写)(?:文稿|初稿|稿件)(?:吧)?[。！!]?$/u.test(
      text.trim(),
    ) ||
    /^(?:please\s+)?(?:(?:write|generate|draft)\s+(?:(?:a|the)\s+)?(?:manuscript|draft)\s+(?:from|based on|using)|write from)\s+(?:the\s+)?outline[.!]?$/i.test(
      text.trim(),
    )
  );
}

type Turn = {
  instruction: string;
  createdAt: number;
  id?: string;
  sessionId?: string;
  capture?: AgentCapture;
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
  captureQuestions,
  settleQuestion,
  refreshQuestions,
  composition,
  prepareIntent,
  validate,
  apply,
  restoreCapture,
  jump,
  generate,
  openGeneration,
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
  refreshQuestions?: (
    capture: AgentCapture,
    questions: MarkdownComment[],
  ) => Promise<MarkdownComment[]>;
  captureQuestions?: (capture?: AgentCapture) => MarkdownComment[];
  settleQuestion?: (
    capture: AgentCapture,
    question: MarkdownComment,
  ) => Promise<void>;
  composition: CompositionActions;
  prepareIntent: () => () => Promise<AgentCapture>;
  validate: (capture: AgentCapture) => void;
  apply: (
    capture: AgentCapture,
    proposal: AgentProposal,
    sessionId: string,
    turnId: string,
    scopeId?: string,
  ) => Promise<AgentApplyResult>;
  restoreCapture: (context: AgentContext) => AgentCapture;
  jump?: (context: AgentContext, selection: AgentSelection) => void;
  generate: (
    kind: "outline" | "draft",
    brief: string,
    conversation: () => Promise<string>,
  ) => Promise<boolean>;
  openGeneration: (generation: AgentGeneration) => Promise<void>;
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
  const [reviewTurn, setReviewTurn] = useState<Turn | null>(null);
  const [changeIndex, setChangeIndex] = useState(0);
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const reviewTrigger = useRef<HTMLButtonElement | null>(null);
  function dismissReview() {
    reviewDialog.current?.close();
    setReviewTurn(null);
    if (reviewTrigger.current?.isConnected) reviewTrigger.current.focus();
  }
  useEffect(() => {
    const dialog = reviewDialog.current;
    if (reviewTurn && active) dialog?.showModal();
    else if (dialog?.open) dialog.close();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, [reviewTurn, active]);
  const reviewBackdrop = useDialogBackdrop(dismissReview);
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
    setReviewTurn(null);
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
  async function load(id: string, preserveChoice = false) {
    if (!client) return;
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
          void load(data.currentId);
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
  async function fresh() {
    detach();
    session.current = null;
    setBusy(false);
    setTurns([]);
    setGenerations([]);
    setPendingGeneration(null);
    setTitle("");
    setChoice(null);
    setHistoryOpen(false);
    await client?.conversationAction?.(projectId, "new", {
      action: "new",
      value: "",
    });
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
    return created;
  }
  async function send(retry?: Turn) {
    if (
      running.current ||
      !client ||
      ((!engine?.available || !model) &&
        !composition.composing &&
        !requestsDraft(retry?.instruction ?? textRef.current)) ||
      (!composition.composing &&
        !(retry?.instruction ?? textRef.current).trim() &&
        !pendingQuestions &&
        !pendingComments)
    )
      return;
    running.current = true;
    setBusy(true);
    const identity = generation.current,
      prepareContext = prepareIntent(),
      questionSnapshot = retry ? [] : (captureQuestions?.() ?? []);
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
    try {
      await composition.run(
        intent.key,
        async () => {
          if (!valid()) return;
          const input = retry?.instruction ?? textRef.current;
          if (!retry && requestsDraft(input)) {
            await runGeneration("draft", undefined, true);
            return;
          }
          if (!engine?.available || !model) return;
          const epoch = draftEpoch.current;
          let preflight: Turn | undefined;
          if (retry || !questionSnapshot.length) {
            turn = preflight = {
              instruction: input || t.agentReviseNotes,
              createdAt: Date.now(),
              reply: "",
              progress: "",
              status: "running",
            };
            const pending = turn;
            setTurns((items) => [...items, pending]);
            currentTurn.current = pending;
          }
          const capture =
            retry?.capture ??
            (retry?.context
              ? restoreCapture(retry.context)
              : await prepareContext());
          if (!valid()) return;
          const baseAttachment = await agentAttachment(capture);
          if (
            retry?.attachment &&
            retry.attachment.sourceDigest !== baseAttachment.sourceDigest
          )
            throw new ApiError("AGENT_CONTEXT_STALE");
          const questions =
            questionSnapshot.length && refreshQuestions
              ? await refreshQuestions(capture, questionSnapshot)
              : questionSnapshot;
          if (!valid()) return;
          // Find persisted receipts before retrying an open question: a lost
          // answer/annotation acknowledgement must never create another paid turn.
          const previous: AgentTurn[] = [];
          if (questions.length) {
            const history = await client.history?.(projectId);
            if (!history) throw new ApiError("AGENT_STREAM_INTERRUPTED");
            for (const item of history.conversations) {
              if (
                !item.questionIds?.some((id) =>
                  questions.some((q) => q.id === id),
                )
              )
                continue;
              const saved = await client.read(projectId, item.id);
              if (!valid()) return;
              previous.push(...saved.turns);
            }
          }
          const tasks: {
            instruction: string;
            attachment: AgentAttachment;
            question?: MarkdownComment;
          }[] = [];
          for (const question of questions) {
            const {
              resolvedStart: start,
              resolvedEnd: end,
              quote,
            } = question.anchor;
            if (start === null || end === null) continue;
            const delivered = previous.find(
              (t) =>
                t.attachment?.questionId === question.id &&
                t.instruction === question.text &&
                t.attachment.selection?.quote === quote &&
                t.status === "completed",
            );
            if (delivered) {
              if (
                delivered.attachment.sourceDigest !==
                  baseAttachment.sourceDigest ||
                delivered.attachment.revision !== capture.revision ||
                delivered.attachment.selection?.range.start !== start ||
                delivered.attachment.selection?.range.end !== end
              ) {
                notice.report("AGENT_CONTEXT_STALE");
                continue;
              }
              try {
                await settleQuestion?.(capture, question);
              } catch (failure) {
                notice.report(failure);
              }
              if (!valid()) return;
              continue;
            }
            if (
              previous.some(
                (t) =>
                  t.attachment?.questionId === question.id &&
                  t.status === "running",
              )
            )
              throw new ApiError("AGENT_STREAM_INTERRUPTED");
            tasks.push({
              instruction: question.text,
              question,
              attachment: {
                ...baseAttachment,
                questionId: question.id,
                research: true,
                buffer: null,
                selection: { range: { start, end }, quote },
              },
            });
          }
          if (retry || pendingComments || input.trim()) {
            const attachment = retry?.attachment ?? baseAttachment;
            if (capture.selection && !retry?.attachment)
              attachment.research = true;
            const instruction = input.trim()
              ? input
              : pendingComments
                ? t.agentReviseNotes
                : "";
            if (instruction) {
              if (pendingComments && !retry)
                tasks.unshift({ instruction, attachment });
              else tasks.push({ instruction, attachment });
            }
          }
          for (const task of tasks) {
            if (!valid()) return;
            validate(capture);
            const pending = preflight;
            preflight = undefined;
            turn = pending ?? {
              instruction: task.instruction,
              createdAt: Date.now(),
              reply: "",
              progress: "",
              status: "running",
              capture,
              attachment: task.attachment,
            };
            const current = turn;
            Object.assign(current, { capture, attachment: task.attachment });
            if (!pending) setTurns((items) => [...items, current]);
            currentTurn.current = current;
            const conversation = await owner(identity);
            if (!valid()) return;
            validate(capture);
            current.sessionId = conversation.id;
            const requestId = crypto.randomUUID();
            intent.dispatched = true;
            let accepted: AgentTurn;
            try {
              accepted = await client.send(projectId, conversation.id, {
                requestId,
                instruction: task.instruction,
                attachment: task.attachment,
                engineId: engine.id,
                modelId: model.id,
                ...(client.requestDetails &&
                applicationPreferences.getSnapshot().agentRequestCapture
                  ? { captureRequest: true }
                  : {}),
              });
            } catch (failure) {
              const saved = await client.read(projectId, conversation.id);
              const recovered = saved.turns.find(
                (t) => t.requestId === requestId,
              );
              if (!recovered) throw failure;
              accepted = recovered;
            }
            if (!valid()) return;
            Object.assign(current, {
              id: accepted.id,
              createdAt: accepted.createdAt,
              context: accepted.context,
              attachment: accepted.attachment,
              status: accepted.status,
              reply: accepted.reply,
              proposal: accepted.proposal ?? undefined,
            });
            setTitle(conversation.title || task.instruction.slice(0, 60));
            if (
              !task.question &&
              draftEpoch.current === epoch &&
              retry === undefined
            ) {
              textRef.current = "";
              setText("");
            }
            const settled =
              current.status === "running"
                ? await watch(conversation, current, identity, true)
                : accepted;
            if (!valid()) return;
            // Research readback is durable before closing its unchanged question.
            if (settled === undefined || settled?.status === "running")
              throw new ApiError("AGENT_STREAM_INTERRUPTED");
            if (settled) {
              Object.assign(current, {
                status: settled.status,
                reply: settled.reply,
                context: settled.context,
                error: settled.errorCode ?? undefined,
              });
              redraw();
            }
            const question =
              task.question ??
              (retry?.attachment?.questionId
                ? captureQuestions?.(capture).find(
                    (q) =>
                      q.id === retry.attachment!.questionId &&
                      q.text === task.instruction &&
                      q.anchor.quote === task.attachment.selection?.quote &&
                      q.anchor.resolvedStart ===
                        task.attachment.selection?.range.start &&
                      q.anchor.resolvedEnd ===
                        task.attachment.selection?.range.end,
                  )
                : undefined);
            if (question && settled?.status === "completed") {
              try {
                await settleQuestion?.(capture, question);
              } catch (failure) {
                notice.report(failure);
              }
            }
            if (!valid()) return;
            if (current.status === "cancelled") return;
          }
        },
        valid,
      );
    } catch (failure) {
      if (valid()) {
        if (turn) {
          if (turn.status === "running") turn.status = "failed";
          turn.error = failure;
          delete turn.proposal;
          redraw();
        }
        notice.report(failure);
      }
    } finally {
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
    reserved = false,
  ) {
    if (running.current && !reserved) return;
    const identity = generation.current;
    running.current = true;
    setBusy(true);
    setMore(false);
    generationBusy?.(true);
    currentTurn.current = null;
    setPendingGeneration({
      id: `pending-${crypto.randomUUID()}`,
      kind,
      instruction: suppliedBrief ?? textRef.current,
      status: "running",
      text: "",
      errorCode: null,
      revision: "",
      outlineRevision: null,
      createdAt: Date.now(),
    });
    try {
      await composition.run(
        `agent:generation:${crypto.randomUUID()}`,
        async () => {
          if (!mounted.current || generation.current !== identity) return;
          const brief = suppliedBrief ?? textRef.current,
            epoch = draftEpoch.current;
          setPendingGeneration(
            (current) => current && { ...current, instruction: brief },
          );
          const completed = await generate(kind, brief, async () => {
            if (!mounted.current || generation.current !== identity)
              throw new ApiError("AGENT_CONTEXT_STALE");
            return (await owner(identity, true)).id;
          });
          if (!completed) return;
          const conversation = session.current;
          if (!conversation) throw new ApiError("AGENT_CONTEXT_STALE");
          if (mounted.current && generation.current === identity) {
            if (suppliedBrief === undefined && epoch === draftEpoch.current) {
              setText("");
              textRef.current = "";
            }
            await load(conversation.id, true);
          }
        },
      );
    } catch (failure) {
      if (mounted.current && generation.current === identity) {
        notice.report(failure);
        if (session.current) await load(session.current.id, true);
      }
    } finally {
      if (mounted.current && generation.current === identity) {
        running.current = false;
        setBusy(false);
      }
      if (mounted.current && generation.current === identity)
        setPendingGeneration(null);
      if (mounted.current) generationBusy?.(false);
      void refreshHistory().catch(notice.report);
    }
  }
  function applyTurn(turn: Turn, scopeId?: string) {
    if (turn.applying || !turn.sessionId || !turn.id) return;
    turn.applying = true;
    redraw();
    void Promise.resolve()
      .then(() => {
        const capture = turn.proposal!.batch
          ? restoreCapture(turn.proposal!.context)
          : (turn.capture ?? restoreCapture(turn.proposal!.context));
        if (!turn.proposal!.batch) proposalText(capture, turn.proposal!);
        return apply(
          capture,
          turn.proposal!,
          turn.sessionId!,
          turn.id!,
          scopeId,
        );
      })
      .then((result) => {
        turn.applyResult = result;
        delete turn.capture;
        delete turn.error;
        if (result.complete !== false) {
          turn.outcome = "applied";
          dismissReview();
        } else setChangeIndex(0);
      })
      .catch((failure) => {
        turn.error = failure;
        notice.report(failure);
      })
      .finally(() => {
        turn.applying = false;
        redraw();
      });
  }
  function proposalControls(
    turn: Turn,
    scopeId?: string,
    selected?: AgentSelection | null,
  ) {
    return turn.outcome ? (
      <p role="status">
        {turn.outcome === "applied" ? t.agentApplied : t.agentDiscarded}
      </p>
    ) : (
      <div className="agent-toolbar">
        <button
          className="quiet-button"
          disabled={turn.applying}
          onClick={() =>
            void client
              ?.conversationAction?.(projectId, turn.sessionId!, {
                action: "discard",
                value: turn.id!,
              })
              .then(() => {
                turn.outcome = "discarded";
                dismissReview();
                redraw();
              })
              .catch(notice.report)
          }
        >
          {t.agentDiscard}
        </button>
        {jump && selected && (
          <button
            className="quiet-button"
            onClick={() => {
              try {
                // Leave the native top layer before focusing the original editor.
                reviewDialog.current?.close();
                setReviewTurn(null);
                const appliedIds = turn.applyResult?.appliedScopeIds ?? [];
                let delta = 0;
                for (const done of turn.proposal!.batch?.changes ?? []) {
                  if (!appliedIds.includes(done.scopeId)) continue;
                  const original = turn.proposal!.context.batch?.scopes.find(
                    (item) => item.id === done.scopeId,
                  )?.selection;
                  if (original && original.range.end <= selected.range.start)
                    delta +=
                      new TextEncoder().encode(done.text).length -
                      new TextEncoder().encode(original.quote).length;
                }
                jump(
                  {
                    ...turn.proposal!.context,
                    revision:
                      turn.applyResult?.revision ??
                      turn.proposal!.context.revision,
                  },
                  {
                    ...selected,
                    range: {
                      start: selected.range.start + delta,
                      end: selected.range.end + delta,
                    },
                  },
                );
              } catch (failure) {
                notice.report(failure);
              }
            }}
          >
            {t.agentJumpOriginal}
          </button>
        )}
        <div className="agent-review-main-actions">
          {turn.proposal?.batch && (
            <button disabled={turn.applying} onClick={() => applyTurn(turn)}>
              {t.agentApplyRemaining}
            </button>
          )}
          <button
            className="primary-button"
            disabled={turn.applying}
            onClick={() => applyTurn(turn, scopeId)}
          >
            {t.agentApplyChange}
          </button>
        </div>
      </div>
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
  const reviewChanges = reviewTurn?.proposal?.batch?.changes.filter(
    (c) => !reviewTurn.applyResult?.appliedScopeIds?.includes(c.scopeId),
  );
  const reviewCount = reviewChanges?.length ?? 1;
  const reviewChange = reviewChanges?.[Math.min(changeIndex, reviewCount - 1)];
  const reviewScope = reviewTurn?.proposal?.context.batch?.scopes.find(
    (scope) => scope.id === reviewChange?.scopeId,
  );
  const reviewSelection =
    reviewScope?.selection ?? reviewTurn?.proposal?.context.selection;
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
                  <label className="agent-capture-setting">
                    <input
                      type="checkbox"
                      checked={preferences.agentRequestCapture === true}
                      onChange={(event) =>
                        applicationPreferences.update({
                          agentRequestCapture: event.target.checked,
                        })
                      }
                    />
                    {t.agentCaptureRequests}
                  </label>
                  <p className="muted">{t.agentCaptureExplanation}</p>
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
                {turn.context && (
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
                {turn.proposal &&
                  !turn.context?.research &&
                  turn.status === "completed" && (
                    <section
                      className="agent-proposal"
                      aria-label={t.agentProposal}
                    >
                      <p className="agent-batch-summary">
                        {turn.proposal.batch
                          ? t.agentBatchSummary
                              .replace(
                                "{changes}",
                                String(turn.proposal.batch.changes.length),
                              )
                              .replace(
                                "{unresolved}",
                                String(
                                  turn.proposal.batch.unresolved.reduce(
                                    (n, item) => n + item.commentIds.length,
                                    0,
                                  ),
                                ),
                              )
                          : t.agentProposal}
                      </p>
                      {turn.outcome ? (
                        proposalControls(turn)
                      ) : (
                        <button
                          className="quiet-button agent-review-link"
                          onClick={(event) => {
                            reviewTrigger.current = event.currentTarget;
                            setChangeIndex(0);
                            setReviewTurn(turn);
                          }}
                        >
                          {t.agentReviewChanges}
                        </button>
                      )}
                    </section>
                  )}
                {(["failed", "cancelled"].includes(turn.status) ||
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
                  <button
                    onClick={() =>
                      void openGeneration(entry).catch(notice.report)
                    }
                  >
                    {entry.kind === "draft"
                      ? generationSaved(entry)
                        ? t.markdownOpenManuscript
                        : t.markdownDraftPreview
                      : t.writingOutline}
                  </button>
                </>
              )}
              {entry.status === "failed" && (
                <button
                  className="quiet-button agent-retry"
                  disabled={busy}
                  aria-label={t.agentRetryFresh}
                  title={t.agentRetryFresh}
                  onClick={() =>
                    void runGeneration(entry.kind, entry.instruction)
                  }
                >
                  <WorkspaceIcon name="retry" />
                </button>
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
        {!engine?.available && choice.engineId !== "direct-api" && (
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
        <textarea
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
                  disabled={busy || !text.trim()}
                  onClick={() => void runGeneration("outline")}
                >
                  {t.markdownGenerateOutline}
                </button>
                <button
                  disabled={busy}
                  onClick={() => void runGeneration("draft")}
                >
                  {t.markdownGenerateDraft}
                </button>
              </div>
            )}
          </div>
          <AgentModelPicker
            catalog={catalog}
            choice={{
              engineId: choice.engineId,
              modelId:
                choice.engineId === "direct-api"
                  ? "global-text-default"
                  : (model?.id ?? choice.modelId),
            }}
            change={(next) => {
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
              disabled={
                (!text.trim() && !pendingQuestions && !pendingComments) ||
                ((!engine?.available || !model) && !requestsDraft(text))
              }
              onClick={() => void send()}
            >
              {t.agentSend}
            </button>
          )}
        </div>
      </div>
      {reviewTurn?.proposal &&
        createPortal(
          <dialog
            ref={reviewDialog}
            {...reviewBackdrop}
            className="agent-review-dialog"
            onKeyDown={(event) => trapDialogFocus(event, event.currentTarget)}
            aria-label={t.agentReviewChanges}
            onCancel={(event) => {
              event.preventDefault();
              dismissReview();
            }}
            onClose={() => setReviewTurn(null)}
          >
            <header className="agent-review-heading">
              <div>
                <h2>{t.agentReviewChanges}</h2>
                <p className="muted">
                  {reviewTurn.proposal.context.kind === "outline"
                    ? t.writingOutline
                    : t.manuscript}
                </p>
              </div>
              <nav
                className="agent-review-navigation"
                aria-label={t.agentChangeNavigation}
              >
                <button
                  disabled={changeIndex === 0}
                  onClick={() => setChangeIndex(changeIndex - 1)}
                >
                  {t.agentPreviousChange}
                </button>
                <span>
                  {t.agentChangePosition
                    .replace(
                      "{current}",
                      String(reviewCount ? changeIndex + 1 : 0),
                    )
                    .replace("{total}", String(reviewCount))}
                </span>
                <button
                  disabled={changeIndex + 1 >= reviewCount}
                  onClick={() => setChangeIndex(changeIndex + 1)}
                >
                  {t.agentNextChange}
                </button>
              </nav>
              <button
                autoFocus
                className="quiet-button"
                onClick={dismissReview}
              >
                {t.close}
              </button>
            </header>
            <div className="agent-review-body">
              {(() => {
                const proposal = reviewTurn.proposal!;
                const change = reviewChange;
                const scope = reviewScope;
                const selection = reviewSelection;
                const count = reviewCount;
                return (
                  <>
                    {selection && (
                      <p className="agent-change-location">
                        {selection.quote
                          .split("\n")
                          .find((line) => line.trim())
                          ?.slice(0, 100)}
                      </p>
                    )}
                    {scope && (
                      <ul className="agent-batch-comments">
                        {scope.commentIds.map((id) => (
                          <li key={id}>
                            {
                              proposal.context.batch?.comments.find(
                                (item) => item.id === id,
                              )?.text
                            }
                          </li>
                        ))}
                      </ul>
                    )}
                    {count > 0 && (
                      <div className="agent-document-diff">
                        {reviewLines(
                          selection?.quote ?? "",
                          change?.text ?? proposal.text,
                        ).map((line, index) => (
                          <div
                            key={index}
                            className={`agent-diff-line agent-diff-${line.kind}`}
                          >
                            <span
                              aria-hidden="true"
                              className="agent-diff-sign"
                            >
                              {line.kind === "removed"
                                ? "−"
                                : line.kind === "added"
                                  ? "+"
                                  : " "}
                            </span>
                            <span>{line.text || "\u00a0"}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {!!proposal.batch?.unresolved.length && (
                      <ul className="agent-batch-unresolved">
                        {proposal.batch.unresolved.flatMap((item) =>
                          item.commentIds.map((id) => (
                            <li key={id}>
                              <span>{t[`agentBatch_${item.reason}`]}</span>:{" "}
                              {
                                proposal.context.batch?.comments.find(
                                  (comment) => comment.id === id,
                                )?.text
                              }
                            </li>
                          )),
                        )}
                      </ul>
                    )}
                  </>
                );
              })()}
            </div>
            <footer className="agent-review-footer">
              {!!reviewTurn.error && (
                <p role="status" className="markdown-conflict">
                  {errorMessage(reviewTurn.error, t)}
                </p>
              )}
              {proposalControls(
                reviewTurn,
                reviewChange?.scopeId,
                reviewSelection,
              )}
            </footer>
          </dialog>,
          document.body,
        )}
    </div>
  );
}
