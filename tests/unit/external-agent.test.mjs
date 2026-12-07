import test from "node:test";
import assert from "node:assert/strict";
import {
  createHttpClient,
  ApiError,
} from "../../packages/platform-client/src/index.ts";

const scope = { projectId: "project", sessionId: "session", turnId: "turn" };
const event = (sequence, type, extra = {}) => ({
  sequence,
  ...scope,
  type,
  ...extra,
});
const frame = (events) => `event: agent\ndata: ${JSON.stringify(events)}\n\n`;
function response(text, cancelled) {
  return new Response(
    new ReadableStream({
      start(c) {
        const bytes = new TextEncoder().encode(text);
        c.enqueue(bytes.slice(0, 29));
        c.enqueue(bytes.slice(29));
      },
      cancel: cancelled,
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
test("EWA-AC03 HTTP client scopes requests, preserves unavailable errors and never resends", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ code: "AGENT_UNAVAILABLE" }), {
      status: 422,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const client = createHttpClient("http://local").agent;
    await assert.rejects(
      client.create("project", {
        requestId: "request",
        engineId: "codex",
        modelId: "gpt-5.4",
      }),
      (error) =>
        error instanceof ApiError && error.code === "AGENT_UNAVAILABLE",
    );
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "http://local/v1/markdown-projects/project/agent/sessions",
    );
    assert.equal(JSON.parse(calls[0].options.body).requestId, "request");
  } finally {
    globalThis.fetch = original;
  }
});
test("EWA-AC03 stream replay deduplicates, preserves UTF-8 and abort fences a queued proposal", async () => {
  const original = globalThis.fetch;
  let cancelled = 0;
  const abort = new AbortController(),
    seen = [];
  globalThis.fetch = async () =>
    response(
      frame([
        event(1, "text", { text: "中文" }),
        event(1, "text", { text: "duplicate" }),
        event(2, "proposal", { proposal: {} }),
        event(3, "final", {
          status: "completed",
          reply: "Done",
          errorCode: null,
        }),
      ]),
      () => {
        cancelled++;
      },
    );
  try {
    await createHttpClient("http://local").agent.stream(
      "project",
      "session",
      "turn",
      0,
      (event) => {
        seen.push(event);
        abort.abort();
      },
      abort.signal,
    );
    assert.deepEqual(
      seen.map((e) => e.text),
      ["中文"],
    );
    assert.equal(cancelled, 1);
  } finally {
    globalThis.fetch = original;
  }
});
test("EWA streams reject wrong scopes and terminal failures without accepting late proposals", async () => {
  const original = globalThis.fetch;
  try {
    for (const events of [
      [event(1, "text", { projectId: "other", text: "Cross-project" })],
      [
        event(1, "final", {
          status: "failed",
          reply: "",
          errorCode: "AGENT_OUTPUT_INVALID",
        }),
        event(2, "proposal", { proposal: {} }),
      ],
      [event(2, "text", { text: "Missing sequence" })],
    ]) {
      globalThis.fetch = async () => response(frame(events), () => {});
      const seen = [];
      await assert.rejects(
        createHttpClient("http://local").agent.stream(
          "project",
          "session",
          "turn",
          0,
          (e) => seen.push(e),
          new AbortController().signal,
        ),
        (error) => error.code === "AGENT_STREAM_INVALID",
      );
      assert.ok(seen.every((e) => e.type !== "proposal"));
    }
  } finally {
    globalThis.fetch = original;
  }
});
test("EWA complete stream delivers one final and a bounded partial frame fails", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      response(
        frame([
          event(1, "text", { text: "Reply" }),
          event(1, "text", { text: "duplicate" }),
          event(2, "final", {
            status: "completed",
            reply: "Reply",
            errorCode: null,
          }),
        ]),
        () => {},
      );
    const seen = [];
    await createHttpClient("http://local").agent.stream(
      "project",
      "session",
      "turn",
      0,
      (e) => seen.push(e),
      new AbortController().signal,
    );
    assert.deepEqual(
      seen.map((e) => e.type),
      ["text", "final"],
    );
    globalThis.fetch = async () =>
      response("x".repeat(8 * 1024 * 1024 + 1), () => {});
    await assert.rejects(
      createHttpClient("http://local").agent.stream(
        "project",
        "session",
        "turn",
        0,
        () => {},
        new AbortController().signal,
      ),
      (error) => error.code === "AGENT_OUTPUT_LIMIT",
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("EWA-AC01 exact captured UTF-8 patch preserves BOM, CRLF and Unicode outside the range", async () => {
  const { agentAttachment, proposalText } =
    await import("../../packages/editor-ui/src/agent/context.ts");
  const text = "\ufeff# 标题\r\n\r\nOriginal 中文.\r\n\r\nTail 😀\r\n";
  const start = new TextEncoder().encode(
    text.slice(0, text.indexOf("Original")),
  ).length;
  const quote = "Original 中文.";
  const capture = {
    projectId: "project",
    kind: "manuscript",
    revision: "revision",
    session: {},
    epoch: 1,
    text,
    selection: {
      range: { start, end: start + new TextEncoder().encode(quote).length },
      quote,
    },
  };
  const attachment = await agentAttachment(capture);
  assert.equal(attachment.buffer, null);
  assert.match(attachment.sourceDigest, /^[a-f0-9]{64}$/);
  const context = {
    projectId: capture.projectId,
    kind: capture.kind,
    revision: capture.revision,
    sourceDigest: attachment.sourceDigest,
    selection: capture.selection,
  };
  assert.equal(
    proposalText(capture, { id: "proposal", text: "Changed 你好", context }),
    text.replace(quote, "Changed 你好"),
  );
  for (const wrong of [
    { kind: "outline" },
    { revision: "new" },
    { projectId: "other" },
    { selection: { ...capture.selection, quote: "wrong" } },
  ])
    assert.throws(
      () =>
        proposalText(capture, {
          id: "proposal",
          text: "Changed",
          context: { ...context, ...wrong },
        }),
      /AGENT_PROPOSAL_STALE/,
    );
  assert.throws(
    () =>
      proposalText(
        { ...capture, text: text.replace(quote, "different") },
        { id: "proposal", text: "Changed", context },
      ),
    /AGENT_SELECTION_INVALID/,
  );
});

test("EWA-AC06 HTTP catalog uses authenticated global transport without a writing request", async () => {
  const original = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (url, options) => {
    paths.push([url, options.method]);
    return Response.json([
      {
        id: "codex",
        label: "Codex",
        available: false,
        status: "not_authenticated",
        models: [],
      },
    ]);
  };
  try {
    assert.equal(
      (await createHttpClient("http://local").agent.catalog())[0].status,
      "not_authenticated",
    );
    assert.deepEqual(paths, [["http://local/v1/agent/catalog", "GET"]]);
  } finally {
    globalThis.fetch = original;
  }
});

test("DSH-AC05–06 fresh configured Web defaults to DeepSeek while saved incompatible models require selection", async () => {
  const { defaultAgentChoice } =
    await import("../../packages/editor-ui/src/agent/catalog.ts");
  const engines = [
    { id: "codex", status: "not_configured", models: [] },
    {
      id: "deepseek",
      status: "not_authenticated",
      models: [{ id: "deepseek-flash" }],
    },
  ];
  assert.deepEqual(defaultAgentChoice(engines), {
    engineId: "deepseek",
    modelId: "",
  });
  const settings = {
    providers: [
      {
        id: "official",
        adapter: "openai_compatible",
        authMode: "bearer",
        baseUrl: "https://api.deepseek.com/v1",
      },
    ],
    bindings: [
      { category: "text", providerId: "official", modelId: "deepseek-flash" },
    ],
  };
  assert.equal(defaultAgentChoice(engines, settings).modelId, "deepseek-flash");
  settings.bindings[0].modelId = "retired-model";
  assert.equal(
    defaultAgentChoice(engines, settings).modelId,
    "retired-model",
    "never substitute the first offered model",
  );
  settings.providers[0].baseUrl = "https://proxy.example/v1";
  assert.equal(defaultAgentChoice(engines, settings).modelId, "");
  engines[1].status = "not_configured";
  assert.deepEqual(defaultAgentChoice(engines, settings), {
    engineId: "codex",
    modelId: "",
  });
});

test("DSH-AC08 an empty DeepSeek conversation preference inherits writing, while explicit models and Codex stay independent", async () => {
  const { conversationDefaults } =
    await import("../../packages/editor-ui/src/agent/catalog.ts");
  const writing = { engineId: "deepseek", modelId: "deepseek-flash" };
  assert.deepEqual(conversationDefaults(undefined, writing), writing);
  assert.deepEqual(
    conversationDefaults({ engineId: "deepseek", modelId: "" }, writing),
    writing,
  );
  const codex = { engineId: "codex", modelId: "codex-model" };
  assert.deepEqual(conversationDefaults(codex, writing), codex);
  const unavailable = { engineId: "deepseek", modelId: "saved-unavailable" };
  assert.deepEqual(conversationDefaults(unavailable, writing), unavailable);
});

test("AWR-AC06 grouped replacements preserve BOM, CRLF and all bytes between known scopes", async () => {
  const { proposalText } =
    await import("../../packages/editor-ui/src/agent/context.ts");
  const text =
    "\ufeff# City\r\n\r\nFirst 中文\r\n\r\nSecond detail\r\n\r\nLocked ending\r\n";
  const scope = (id, quote) => {
    const start = Buffer.byteLength(text.slice(0, text.indexOf(quote)));
    return {
      id,
      commentIds: [id],
      selection: {
        quote,
        range: { start, end: start + Buffer.byteLength(quote) },
      },
    };
  };
  const context = {
    projectId: "project",
    kind: "outline",
    revision: "saved",
    sourceDigest: "digest",
    selection: null,
    batch: {
      scopes: [scope("first", "First 中文"), scope("second", "Second detail")],
      comments: [],
      locks: [],
      unresolved: [],
    },
  };
  const proposal = {
    id: "proposal",
    context,
    text: "",
    batch: {
      changes: [
        { scopeId: "second", text: "More sound" },
        { scopeId: "first", text: "清晨" },
      ],
      unresolved: [],
    },
  };
  const capture = { ...context, session: {}, epoch: 1, text };
  assert.equal(
    proposalText(capture, proposal),
    text.replace("First 中文", "清晨").replace("Second detail", "More sound"),
  );
  assert.throws(
    () =>
      proposalText(capture, {
        ...proposal,
        batch: {
          ...proposal.batch,
          changes: [{ scopeId: "unknown", text: "No" }],
        },
      }),
    /AGENT_PROPOSAL_STALE/,
  );
  assert.throws(
    () =>
      proposalText(capture, {
        ...proposal,
        batch: {
          ...proposal.batch,
          changes: [proposal.batch.changes[0], proposal.batch.changes[0]],
        },
      }),
    /AGENT_SELECTION_INVALID/,
  );
});

test("DFA-AC04 workspace HTTP send forwards only chat and per-turn safety metadata without retry", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return new Response(
      JSON.stringify({ code: "AGENT_WORKSPACE_UNAVAILABLE" }),
      { status: 422, headers: { "content-type": "application/json" } },
    );
  };
  try {
    const client = createHttpClient("http://local").agent;
    const body = {
      requestId: "request",
      instruction: "Please plan an edit",
      engineId: "deepseek",
      modelId: "model",
      workspace: { manuscriptRevision: "saved", outlineRevision: null },
    };
    await assert.rejects(
      client.send("project", "session", body),
      /AGENT_WORKSPACE_UNAVAILABLE/,
    );
    assert.deepEqual(calls, [
      {
        url: "http://local/v1/markdown-projects/project/agent/sessions/session/turns",
        body,
      },
    ]);
    assert.equal(client.apply, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("WWP-AC05 document diff keeps unchanged lines neutral between separate edits", async () => {
  const { reviewLines } =
    await import("../../packages/editor-ui/src/agent/review-diff.ts");
  const lines = reviewLines(
    "Title\nOld 中文\nContext\nOld ending\nTail",
    "Title\nNew 中文\nContext\nNew ending\nTail",
  );
  assert.deepEqual(
    lines.filter((l) => l.kind === "context").map((l) => l.text),
    ["Title", "Context", "Tail"],
  );
  assert.deepEqual(
    lines
      .filter((l) => l.kind !== "added")
      .map((l) => l.text)
      .join("\n"),
    "Title\nOld 中文\nContext\nOld ending\nTail",
  );
  assert.deepEqual(
    lines
      .filter((l) => l.kind !== "removed")
      .map((l) => l.text)
      .join("\n"),
    "Title\nNew 中文\nContext\nNew ending\nTail",
  );
});
