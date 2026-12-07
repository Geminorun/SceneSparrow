// Playwright-only native workspace fixture; the product bundle never imports this module.
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../packages/editor-ui/src/app/App";
import {
  createHttpClient,
  type ExternalWritingClient,
} from "../../packages/platform-client/src/index";
import type {
  AgentSession,
  AgentTurn,
} from "../../packages/contracts/src/index";
import "../../packages/editor-ui/src/styles.css";

const client = createHttpClient();
const sessions = new Map<string, AgentSession>(
  JSON.parse(localStorage.getItem("workspace-agent-fixture") ?? "[]"),
);
const currentIds = new Map<string, string | null>();
const persist = () =>
  localStorage.setItem(
    "workspace-agent-fixture",
    JSON.stringify([...sessions]),
  );
const fixture = {
  calls: [] as { type: string; body?: any }[],
  hold: false,
  release: null as (() => void) | null,
  holdSend: false,
  releaseSend: null as (() => void) | null,
  holdCreate: false,
  releaseCreate: null as (() => void) | null,
  available: true,
  failureCode: "AGENT_UNAVAILABLE",
};
(window as any).agentFixture = fixture;
const agent: ExternalWritingClient = {
  async requestDetails(projectId, sessionId, turnId) {
    const turn = sessions
      .get(sessionId)!
      .turns.find((turn) => turn.id === turnId)!;
    return {
      projectId,
      sessionId,
      turnId,
      status: turn.status,
      request: turn.workspace
        ? null
        : {
            engineId: "codex",
            modelId: "openai.gpt-5.4",
            instructions: "Historical application instructions",
            text: "Historical captured source",
          },
    };
  },
  async history(projectId) {
    return {
      currentId: currentIds.get(projectId) ?? null,
      conversations: [...sessions.values()]
        .filter((s) => s.projectId === projectId)
        .map(({ turns, generations, requestId, ...summary }) => summary),
    };
  },
  async conversationAction(projectId, id, action) {
    if (action.action === "new") currentIds.set(projectId, null);
    if (action.action === "open") currentIds.set(projectId, id);
    if (action.action === "rename") {
      sessions.get(id)!.title = action.value;
      persist();
    }
  },
  async catalog() {
    fixture.calls.push({ type: "catalog" });
    return [
      {
        id: "codex",
        label: "Codex",
        available: fixture.available,
        models: [
          { id: "openai.gpt-5.4", label: "GPT 5.4" },
          { id: "openai.gpt-5.4-mini", label: "GPT Mini" },
        ],
      },
      {
        id: "claude",
        label: "Claude",
        available: fixture.available,
        models: [{ id: "sonnet", label: "Sonnet" }],
      },
    ];
  },
  async create(projectId, request) {
    fixture.calls.push({ type: "create", body: request });
    if (fixture.holdCreate)
      await new Promise<void>((resolve) => {
        fixture.releaseCreate = resolve;
      });
    const session: AgentSession = {
      id: crypto.randomUUID(),
      projectId,
      engineId: request.engineId,
      modelId: request.modelId,
      turns: [],
      requestId: request.requestId,
      title: "",
      updatedAt: Date.now(),
      generations: [],
    };
    sessions.set(session.id, session);
    persist();
    return session;
  },
  async read(_, id) {
    return sessions.get(id)!;
  },
  async close(_, id) {
    fixture.calls.push({ type: "close", body: id });
  },
  async send(projectId, id, request) {
    if (!("workspace" in request))
      throw Error("Legacy snapshot dispatch is forbidden");
    fixture.calls.push({ type: "send", body: request });
    const session = sessions.get(id)!;
    const duplicate = session.turns.find(
      (t) => t.requestId === request.requestId,
    );
    if (duplicate) return duplicate;
    const turn: AgentTurn = {
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      requestId: request.requestId,
      engineId: request.engineId,
      modelId: request.modelId,
      instruction: request.instruction,
      workspace: request.workspace,
      context: {
        projectId,
        kind: "manuscript",
        revision: null,
        sourceDigest: "",
        selection: null,
      },
      attachment: {
        kind: "manuscript",
        revision: null,
        sourceDigest: "",
        selection: null,
        buffer: null,
      },
      status: "running",
      errorCode: null,
      proposal: null,
      reply: "",
      outcome: null,
      applyResult: null,
      applyError: null,
    };
    session.turns.push(turn);
    session.title ||= request.instruction.slice(0, 60);
    session.updatedAt = Date.now();
    currentIds.set(projectId, id);
    persist();
    if (fixture.holdSend)
      await new Promise<void>((resolve) => {
        fixture.releaseSend = resolve;
      });
    return turn;
  },
  async cancel(_, id, turnId) {
    const turn = sessions.get(id)!.turns.find((t) => t.id === turnId)!;
    turn.status = "cancelled";
    fixture.release?.();
    persist();
    return turn;
  },
  async stream(projectId, id, turnId, _, emit, signal) {
    const turn = sessions.get(id)!.turns.find((t) => t.id === turnId)!;
    const scope = { projectId, sessionId: id, turnId };
    emit({ type: "progress", sequence: 1, ...scope, text: "agentWorking" });
    if (fixture.hold)
      await new Promise<void>((resolve) => {
        fixture.release = resolve;
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    if (signal.aborted) return;
    if (turn.status !== "cancelled") {
      if (turn.workspace?.confirmationTurnId) {
        const response = await fetch("/__fixture/workspace-write", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId, instruction: turn.instruction }),
        });
        if (!response.ok) throw Error("Fixture disk write failed");
        turn.reply = "Saved manuscript.md through native file tools.";
      } else
        turn.reply = turn.instruction.includes("Question")
          ? "Answer from the project files."
          : "Plan: update manuscript.md after your confirmation.";
      turn.status = turn.instruction.includes("fail") ? "failed" : "completed";
      turn.errorCode = turn.status === "failed" ? fixture.failureCode : null;
    }
    persist();
    emit({
      type: "final",
      sequence: 2,
      ...scope,
      status: turn.status,
      reply: turn.reply,
      errorCode: turn.errorCode,
    });
  },
};
createRoot(document.getElementById("root")!).render(
  <App client={{ ...client, agent }} />,
);
