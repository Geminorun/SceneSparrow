import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type {
  AgentSession,
  AgentTurn,
  AgentGeneration,
} from "../../packages/contracts/src/index";

const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Message to Agent" });
async function fixture(page: Page, batchPreview = false) {
  const sessions = new Map<string, AgentSession>();
  const reads: string[] = [];
  const current = new Map<string, string | null>();
  const requests = new Map<
    string,
    { engineId: string; modelId: string; instructions: string; text: string }
  >();
  const submitted: {
    session: string;
    instruction: string;
    history: string[];
    engineId: string;
    modelId: string;
  }[] = [];
  const applies: { proposalId: string; scopeId?: string }[] = [];
  let held: (() => void) | undefined;
  await page.addInitScript(() => {
    localStorage.setItem(
      "scenesparrow.application-preferences",
      JSON.stringify({
        version: 1,
        saveMode: "off",
        saveDelaySeconds: 10,
        agentDefault: { engineId: "codex", modelId: "fixture-model" },
      }),
    );
    localStorage.setItem(
      "scenesparrow.workspace-panes",
      JSON.stringify({ right: { tab: "planning", collapsed: false } }),
    );
  });
  await page.route("**/api/v1/agent/catalog", (route) =>
    route.fulfill({
      json: [
        {
          id: "codex",
          label: "Codex",
          available: true,
          models: [{ id: "fixture-model", label: "Fixture model" }],
        },
        {
          id: "deepseek",
          label: "DeepSeek",
          available: true,
          models: [
            { id: "deepseek-flash", label: "Flash" },
            { id: "deepseek-v4-pro", label: "Pro" },
          ],
        },
      ],
    }),
  );
  await page.route(
    /\/api\/v1\/markdown-projects\/[^/]+\/agent\/sessions(?:\/.*)?$/,
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      const match = path.match(
        /markdown-projects\/([^/]+)\/agent\/sessions(?:\/([^/]+))?(?:\/turns(?:\/([^/]+)(?:\/(events|cancel|apply|request))?)?)?$/,
      )!;
      const [, projectId, id, turnId, action] = match;
      const body = route.request().postDataJSON();
      if (!id && route.request().method() === "GET") {
        return route.fulfill({
          json: {
            currentId: current.get(projectId!) ?? null,
            conversations: [...sessions.values()]
              .filter((s) => s.projectId === projectId)
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map(
                ({
                  id,
                  projectId,
                  title,
                  engineId,
                  modelId,
                  updatedAt,
                  turns,
                }) => ({
                  questionIds: [
                    ...new Set(
                      turns.flatMap((t) =>
                        t.attachment.questionId
                          ? [t.attachment.questionId]
                          : [],
                      ),
                    ),
                  ],
                  id,
                  projectId,
                  title,
                  engineId,
                  modelId,
                  updatedAt,
                }),
              ),
          },
        });
      }
      if (!id) {
        const session: AgentSession = {
          id: randomUUID(),
          projectId: projectId!,
          requestId: body.requestId,
          engineId: body.engineId,
          modelId: body.modelId,
          title: "",
          updatedAt: Date.now(),
          turns: [],
          generations: [],
        };
        sessions.set(session.id, session);
        return route.fulfill({ json: session });
      }
      if (body?.action === "new") {
        current.set(projectId!, null);
        return route.fulfill({ contentType: "application/json", json: null });
      }
      const session = sessions.get(id)!;
      if (!turnId && !body) {
        reads.push(id);
        return route.fulfill({ json: session });
      }
      if (body?.action) {
        if (body.action === "open") current.set(projectId!, id);
        if (body.action === "rename") session.title = body.value;
        return route.fulfill({ contentType: "application/json", json: null });
      }
      if (!turnId) {
        const turn: AgentTurn = {
          id: randomUUID(),
          requestId: body.requestId,
          createdAt: Date.now(),
          engineId: body.engineId ?? session.engineId,
          modelId: body.modelId ?? session.modelId,
          instruction: body.instruction,
          attachment: body.attachment,
          reply: "",
          status: "running",
          errorCode: null,
          proposal: null,
          outcome: null,
          applyResult: null,
          applyError: null,
          context: {
            projectId: projectId!,
            kind: body.attachment.kind,
            revision: body.attachment.revision,
            sourceDigest: body.attachment.sourceDigest,
            selection: body.attachment.selection,
          },
        };
        if (body.attachment.research)
          turn.context.research = { status: "pending", sources: [] };
        if (batchPreview && !body.attachment.research) {
          const annotations = await (
            await page.request.get(
              `/api/v1/markdown-projects/${projectId}/documents/${turn.context.kind}/annotations`,
            )
          ).json();
          const comments = annotations.comments.filter(
            (c: any) => c.status === "open" && !c.question,
          );
          const scopes = comments
            .filter(
              (c: any) =>
                c.anchor.resolvedStart !== null &&
                !annotations.locks.some((l: any) =>
                  l.anchors.some(
                    (a: any) =>
                      a.resolvedStart < c.anchor.resolvedEnd &&
                      a.resolvedEnd > c.anchor.resolvedStart,
                  ),
                ),
            )
            .map((c: any) => ({
              id: `scope-${c.id}`,
              selection: {
                range: {
                  start: c.anchor.resolvedStart,
                  end: c.anchor.resolvedEnd,
                },
                quote: c.anchor.quote,
              },
              commentIds: [c.id],
            }));
          turn.context.batch = {
            comments,
            locks: annotations.locks,
            scopes,
            unresolved: comments
              .filter(
                (c: any) =>
                  !scopes.some((scope: any) => scope.commentIds.includes(c.id)),
              )
              .map((c: any) => ({ commentIds: [c.id], reason: "locked" })),
          };
        }
        submitted.push({
          session: id,
          instruction: turn.instruction,
          engineId: turn.engineId!,
          modelId: turn.modelId!,
          history: session.turns
            .filter((t) => t.status === "completed")
            .map((t) => t.reply),
        });
        if (body.captureRequest === true)
          requests.set(turn.id, {
            engineId: turn.engineId!,
            modelId: turn.modelId!,
            instructions: "Synthetic application instructions 中文",
            text: JSON.stringify({
              instruction: turn.instruction,
              text: "Captured original document 中文",
            }),
          });
        session.turns.push(turn);
        session.title ||= turn.instruction.slice(0, 60);
        session.updatedAt = Date.now();
        current.set(projectId!, id);
        return route.fulfill({ json: turn });
      }
      const turn = session.turns.find((t) => t.id === turnId)!;
      if (action === "request")
        return route.fulfill({
          json: {
            projectId,
            sessionId: id,
            turnId,
            status: turn.status,
            engineId: turn.engineId ?? session.engineId,
            modelId: turn.modelId ?? session.modelId,
            request: requests.get(turn.id) ?? null,
          },
        });
      if (action === "apply") {
        const docPath = `/api/v1/markdown-projects/${projectId}/documents/${turn.context.kind}`;
        const doc = await (await page.request.get(docPath)).json();
        applies.push(body);
        const prior = turn.applyResult?.appliedScopeIds ?? [];
        const changes = turn.proposal!.batch!.changes.filter(
          (change) =>
            !prior.includes(change.scopeId) &&
            (!body.scopeId || body.scopeId === change.scopeId),
        );
        const scopes = turn.context.batch!.scopes;
        const edits = changes
          .map((change) => {
            const scope = scopes.find((s) => s.id === change.scopeId)!;
            const delta = turn
              .proposal!.batch!.changes.filter((c) => prior.includes(c.scopeId))
              .reduce((delta, c) => {
                const earlier = scopes.find((s) => s.id === c.scopeId)!;
                return (
                  delta +
                  (earlier.selection.range.end <= scope.selection.range.start
                    ? Buffer.byteLength(c.text) -
                      Buffer.byteLength(earlier.selection.quote)
                    : 0)
                );
              }, 0);
            return {
              change,
              scope,
              start: scope.selection.range.start + delta,
              end: scope.selection.range.end + delta,
            };
          })
          .sort((a, b) => b.start - a.start);
        let bytes = Buffer.from(doc.text);
        for (const edit of edits)
          bytes = Buffer.concat([
            bytes.subarray(0, edit.start),
            Buffer.from(edit.change.text),
            bytes.subarray(edit.end),
          ]);
        const saved = await page.request.post(docPath, {
          data: { revision: doc.revision, text: bytes.toString() },
        });
        expect(saved.ok()).toBe(true);
        const result = await saved.json();
        for (const { scope } of edits) {
          for (const id of scope.commentIds)
            await page.request.post(`${docPath}/annotations`, {
              data: { action: "resolve", id },
            });
        }
        const appliedScopeIds = [...prior, ...changes.map((c) => c.scopeId)];
        const complete =
          appliedScopeIds.length === turn.proposal!.batch!.changes.length;
        if (complete) turn.outcome = "applied";
        turn.applyResult = {
          projectId: projectId!,
          kind: turn.context.kind,
          revision: result.revision,
          proposalId: turn.proposal!.id,
          appliedScopeIds,
          complete,
        };
        return route.fulfill({ json: turn.applyResult });
      }
      if (action === "cancel") {
        turn.status = "cancelled";
        if (turn.context.research?.status === "pending")
          turn.context.research.status = "cancelled";
        return route.fulfill({ json: turn });
      }
      if (turn.attachment.research && turn.status === "running") {
        turn.context.research = {
          status:
            turn.instruction === "Wait for source lookup"
              ? "pending"
              : turn.instruction === "Unavailable search"
                ? "unavailable"
                : turn.instruction === "Wait for partial sources"
                  ? "partial"
                  : "complete",
          sources: ["Wait for source lookup", "Unavailable search"].includes(
            turn.instruction,
          )
            ? []
            : [
                {
                  id: turn.instruction.includes("公开")
                    ? "public-1"
                    : "references/湖泊调查.md",
                  title: turn.instruction.includes("公开")
                    ? "Public lake survey · 公开调查"
                    : "湖泊调查 · Project survey",
                  url: turn.instruction.includes("公开")
                    ? "https://evidence.example/lake-survey"
                    : null,
                  excerpt:
                    "调查显示，湖泊面积随季节与水位变化。The measured area varies with water level.",
                },
              ],
        };
      }
      if (
        [
          "Wait in the original project",
          "Wait for source lookup",
          "Wait for partial sources",
        ].includes(turn.instruction)
      )
        await new Promise<void>((resolve) => {
          held = resolve;
        });
      if (turn.status !== "cancelled") {
        turn.status =
          turn.instruction === "Fail inference" ? "failed" : "completed";
        turn.errorCode = turn.status === "failed" ? "AGENT_UNAVAILABLE" : null;
        turn.reply =
          turn.status === "failed" ? "" : `Saved answer: ${turn.instruction}`;
      }
      const events: unknown[] = [];
      if (
        batchPreview &&
        turn.context.batch &&
        turn.instruction.startsWith("Revise")
      ) {
        turn.proposal = {
          id: randomUUID(),
          context: turn.context,
          text: "",
          batch: {
            changes: turn.context.batch.scopes.map((scope, n) => ({
              scopeId: scope.id,
              text:
                n === 0
                  ? "清晨，城市醒来 · The city wakes at dawn."
                  : "A tram crosses the square; 铃声传来。",
            })),
            unresolved: turn.context.batch.unresolved,
          },
        };
        events.push({
          type: "proposal",
          sequence: 1,
          projectId,
          sessionId: id,
          turnId,
          proposal: turn.proposal,
        });
      }
      events.push({
        type: "final",
        sequence: events.length + 1,
        projectId,
        sessionId: id,
        turnId,
        status: turn.status,
        reply: turn.reply,
        errorCode: turn.errorCode,
      });
      await route.fulfill({
        contentType: "text/event-stream",
        body: `event: agent\ndata: ${JSON.stringify(events)}\n\n`,
      });
    },
  );
  await page.route("**/api/v1/ai/configuration", (route) =>
    route.fulfill({ json: { configuration: { fingerprint: "fixture" } } }),
  );
  await page.route("**/api/v1/markdown-projects/*/writing", async (route) => {
    const body = route.request().postDataJSON(),
      owner = sessions.get(body.conversationId)!;
    const entry: AgentGeneration = {
      id: body.actionId,
      engineId: "direct-api",
      modelId: "actual-generation-model",
      kind: body.kind,
      instruction: body.brief,
      status: "completed",
      text:
        body.kind === "outline"
          ? "# 城市之声 · City voices\n\n---\n\n- Opening\n  - 清晨街道"
          : "Generated draft 中文",
      errorCode: null,
      revision: body.revision,
      outlineRevision: body.outlineRevision ?? null,
      createdAt: Date.now(),
    };
    owner.generations.push(entry);
    owner.title ||= body.brief;
    current.set(owner.projectId, owner.id);
    return route.fulfill({
      json: { actionId: body.actionId, text: entry.text },
    });
  });
  return {
    sessions,
    reads,
    submitted,
    applies,
    waiting: () => !!held,
    release: () => held?.(),
  };
}
async function saveQuestion(page: Page, text: string, passageText?: string) {
  const editor = page.locator("#markdown-editor");
  const passage = passageText
    ? editor.locator("p").filter({ hasText: passageText }).first()
    : editor.locator("p").first();
  await passage.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page
    .getByRole("toolbar", { name: "Selection actions" })
    .getByRole("button", { name: "Ask", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Question", exact: true });
  await dialog
    .getByRole("textbox", { name: "Question", exact: true })
    .fill(text);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}
async function sendQuestions(page: Page) {
  await page.getByRole("button", { name: "Send", exact: true }).click();
}
async function chooseModel(page: Page, engineId: string, modelId: string) {
  await page
    .getByRole("button", { name: "Provider and model", exact: true })
    .click();
  const menu = page.getByRole("dialog", {
    name: "Provider and model",
    exact: true,
  });
  await menu.locator(`[role="tab"][data-engine-id="${engineId}"]`).click();
  await menu.getByTitle(modelId, { exact: true }).click();
}
async function send(page: Page, instruction: string) {
  await composer(page).fill(instruction);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}
async function openHistory(page: Page) {
  await page.getByRole("button", { name: "History", exact: true }).click();
  return page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
}

test("AWR-AC03 history survives refresh, reopens saved context and keeps project ownership", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  await expect(
    page.getByRole("tab", { name: "Agent", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await send(page, "Explain the opening 中文");
  await expect(
    page.getByText("Saved answer: Explain the opening 中文", { exact: true }),
  ).toBeVisible();
  const originalId = [...state.sessions.keys()][0]!;
  await page
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  await send(page, "A second conversation");
  await expect(
    page.getByText("Saved answer: A second conversation", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Saved answer: A second conversation", { exact: true }),
  ).toBeVisible();
  const search = await openHistory(page);
  await search.fill("opening");
  await expect(search).toBeFocused();
  await page
    .getByRole("button", {
      name: "Rename: Explain the opening 中文",
      exact: true,
    })
    .click();
  await page
    .getByRole("textbox", { name: "Rename", exact: true })
    .fill("开场讨论 · Opening notes");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .getByRole("button", { name: "开场讨论 · Opening notes", exact: true })
    .click();
  await send(page, "Continue with the saved context");
  await expect(
    page.getByText("Saved answer: Continue with the saved context", {
      exact: true,
    }),
  ).toBeVisible();
  expect(state.submitted.at(-1)?.session).toBe(originalId);
  expect(state.submitted.at(-1)?.history).toEqual([
    "Saved answer: Explain the opening 中文",
  ]);
  await send(page, "Wait in the original project");
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toBeVisible();
  await expect.poll(state.waiting).toBe(true);
  await page.getByRole("button", { name: "Project", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "New project", exact: true })
    .click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("project"))
    .not.toBe(state.sessions.get(originalId)!.projectId);
  const newProject = new URL(page.url()).searchParams.get("project");
  state.release();
  await expect(composer(page)).toBeVisible();
  await expect(
    page.getByText("Saved answer: Wait in the original project", {
      exact: true,
    }),
  ).toHaveCount(0);
  expect(state.sessions.get(originalId)!.projectId).not.toBe(newProject);
  await expect
    .poll(() => state.sessions.get(originalId)!.turns.at(-1)?.status)
    .toBe("completed");
});

test("AWR-AC04/12 unified generation, chronological results, compact history and provider settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await fixture(page);
  await page.goto("/");
  await composer(page).fill("Write a bilingual city story 中文");
  await page.getByRole("button", { name: "Add action", exact: true }).click();
  await page
    .getByRole("button", { name: "Generate Outline", exact: true })
    .click();
  await expect(
    page.locator(".writing-view-switch button[aria-pressed=true]"),
  ).toHaveText("Outline");
  await expect(page.locator("#markdown-outline-editor")).toContainText(
    "城市之声",
  );
  await page.getByRole("button", { name: "Add action", exact: true }).click();
  await page
    .getByRole("button", { name: "Write Draft from Outline", exact: true })
    .click();
  await expect(
    page.locator(".writing-view-switch button[aria-pressed=true]"),
  ).toHaveText("Manuscript");
  await expect(page.locator("#markdown-editor")).toContainText(
    "Generated draft 中文",
  );
  await expect(
    page.getByText("Saved to manuscript.md", { exact: true }),
  ).toBeVisible();
  await send(page, "Explain the generated draft");
  await expect(
    page.getByText("Saved answer: Explain the generated draft", {
      exact: true,
    }),
  ).toBeVisible();
  const cards = page.locator(".agent-turn");
  await expect(cards.first()).toContainText("Generate Outline");
  await expect(cards.last()).toContainText("Explain the generated draft");
  await page.reload();
  await expect(
    page.getByText("Saved answer: Explain the generated draft", {
      exact: true,
    }),
  ).toBeVisible();
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
  await openHistory(page);
  await page.screenshot({ path: ".artifacts/awr-agent-history-1280.png" });
  await page
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .press("Escape");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Settings", exact: true })
    .getByRole("button", { name: "Agent", exact: true })
    .click();
  await expect(page.locator(".agent-settings > article")).toHaveCount(1);
  await page.screenshot({ path: ".artifacts/awr-provider-settings-1280.png" });
  await page
    .getByRole("dialog", { name: "Settings", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.setViewportSize({ width: 960, height: 720 });
  await page
    .getByRole("button", { name: "Open assistant", exact: true })
    .click();
  await openHistory(page);
  await expect(composer(page)).toBeInViewport();
  await page.screenshot({ path: ".artifacts/awr-agent-history-960.png" });
});

test("MAI-AC05–06 / AWR-AC06/12 ordinary send captures the document notes and keeps one compact batch preview", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const state = await fixture(page, true);
  await page.goto("/");
  await expect(page.locator("#markdown-editor")).toBeVisible();
  const projectId = new URL(page.url()).searchParams.get("project")!;
  const text =
    "# 城市之声 · City voices\n\nFirst opening 中文\n\nSecond detail\n\nLocked ending\n";
  const docPath = `/api/v1/markdown-projects/${projectId}/documents/outline`;
  const saved = await (
    await page.request.post(docPath, { data: { revision: null, text } })
  ).json();
  for (const quote of [
    "First opening 中文",
    "Second detail",
    "Locked ending",
  ]) {
    const start = Buffer.byteLength(text.slice(0, text.indexOf(quote)));
    const range = { start, end: start + Buffer.byteLength(quote) };
    const result = await page.request.post(`${docPath}/annotations`, {
      data: {
        action: "comment",
        revision: saved.revision,
        range,
        text:
          quote === "First opening 中文"
            ? "让开场更有画面感 · Add a vivid opening"
            : quote === "Second detail"
              ? "Add a concrete sound in the square"
              : "Keep the quiet ending",
      },
    });
    expect(result.ok()).toBe(true);
    if (quote === "Locked ending")
      expect(
        (
          await page.request.post(`${docPath}/annotations`, {
            data: { action: "lock", revision: saved.revision, ranges: [range] },
          })
        ).ok(),
      ).toBe(true);
  }
  await page.reload();
  await expect(page.locator("#markdown-editor")).toBeVisible();
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
  await page.locator("#markdown-outline-editor p").first().click();
  await page.keyboard.press("End");
  await send(page, "Revise this draft using the comments · 按批注修改");
  await expect(page.locator(".agent-batch-summary")).toHaveText(
    "2 applicable · 1 unresolved",
  );
  expect(
    [...state.sessions.values()][0]!.turns[0]!.attachment.selection,
  ).toBeNull();
  const pendingOwner = [...state.sessions.values()][0]!;
  const pendingProposal = pendingOwner.turns[0]!.proposal;
  await composer(page).fill("Keep this unsent draft");
  await chooseModel(page, "deepseek", "deepseek-v4-pro");
  await expect(composer(page)).toHaveValue("Keep this unsent draft");
  await expect(page.locator(".agent-batch-summary")).toHaveText(
    "2 applicable · 1 unresolved",
  );
  expect(pendingOwner.turns[0]!.proposal).toEqual(pendingProposal);
  expect(state.sessions.size).toBe(1);

  await expect(page.locator(".agent-turn-context")).toHaveText(
    "Outline · 3 open comments",
  );
  await expect(
    page.getByRole("button", { name: "Apply remaining", exact: true }),
  ).toHaveCount(0);
  const review = page.getByRole("dialog", {
    name: "Review changes",
    exact: true,
  });
  for (const width of [1280, 960]) {
    await page.setViewportSize({ width, height: 720 });
    if (width === 960)
      await page
        .getByRole("button", { name: "Open assistant", exact: true })
        .click();
    await expect(composer(page)).toBeInViewport();
    await page
      .getByRole("button", { name: "Review changes", exact: true })
      .click();
    await expect(review).toBeVisible();
    await expect(
      review.getByText("Change 1 of 2", { exact: true }),
    ).toBeVisible();
    await expect(review).toContainText("让开场更有画面感");
    await expect(
      review.getByRole("button", { name: "Previous", exact: true }),
    ).toBeDisabled();
    await expect(
      review.getByRole("button", { name: "Apply this change", exact: true }),
    ).toHaveClass("primary-button");
    const bounds = await review.boundingBox();
    expect(bounds!.width).toBeGreaterThan(800);
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(720);
    await page.screenshot({ path: `/tmp/mai-review-${width}.png` });
    await review.getByRole("button", { name: "Next", exact: true }).click();
    await expect(
      review.getByText("Change 2 of 2", { exact: true }),
    ).toBeVisible();
    await expect(
      review.getByRole("button", { name: "Next", exact: true }),
    ).toBeDisabled();
    await review.getByRole("button", { name: "Previous", exact: true }).click();
    if (width === 960) await page.keyboard.press("Escape");
    else await page.mouse.click(2, 2);
    await expect(review).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Review changes", exact: true }),
    ).toBeFocused();
  }
  await expect(composer(page)).toHaveValue("Keep this unsent draft");
  expect(pendingOwner.turns[0]!.proposal).toEqual(pendingProposal);
  expect((await (await page.request.get(docPath)).json()).text).toBe(text);
  await expect(page.locator(".agent-pending-comments")).toHaveText(
    "Open comments: 3",
  );
  await page
    .getByRole("button", { name: "Review changes", exact: true })
    .click();
  await review
    .getByRole("button", { name: "Jump to original", exact: true })
    .click();
  await expect(page.locator("#markdown-outline-editor")).toBeFocused();
  await expect(page.locator(".agent-context-chip")).toContainText(
    "Displayed document",
  );
  await page
    .getByRole("button", { name: "Open assistant", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Review changes", exact: true })
    .click();
  await review
    .getByRole("button", { name: "Apply this change", exact: true })
    .click();
  await expect(
    review.getByText("Change 1 of 1", { exact: true }),
  ).toBeVisible();
  expect(state.applies[0]).toEqual({
    proposalId: pendingProposal!.id,
    scopeId: pendingProposal!.batch!.changes[0]!.scopeId,
  });
  let partial = await (await page.request.get(docPath)).json();
  expect(partial.text).toContain("Second detail");
  expect(partial.text).toContain("The city wakes at dawn");
  await page.reload();
  await expect(page.locator("#markdown-editor")).toBeVisible();
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Open assistant", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Review changes", exact: true })
    .click();
  await expect(
    review.getByText("Change 1 of 1", { exact: true }),
  ).toBeVisible();
  await review
    .getByRole("button", { name: "Apply remaining", exact: true })
    .click();
  await expect(page.getByText("Applied", { exact: true })).toBeVisible();
  expect(state.applies[1]).toEqual({ proposalId: pendingProposal!.id });
  await expect(page.locator(".agent-pending-comments")).toHaveText(
    "Open comments: 1",
  );
  const live = await (await page.request.get(docPath)).json();
  expect(live.text).toContain("The city wakes at dawn");
  expect(live.text).toContain("Locked ending");
  await page.reload();
  await expect(page.locator("#markdown-editor")).toBeVisible();
  await page
    .getByRole("button", { name: "Open assistant", exact: true })
    .click();
  await expect(page.getByText("Applied", { exact: true })).toBeVisible();
  const remaining = await (
    await page.request.get(`${docPath}/annotations`)
  ).json();
  expect(
    remaining.comments
      .filter((comment: any) => comment.status === "open")
      .map((comment: any) => comment.text),
  ).toEqual(["Keep the quiet ending"]);
});

test("AWR-AC08 Ask waits for a question, keeps research read-only, and restores project/public citations in history", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  const editor = page.locator("#markdown-editor");
  await editor.fill(
    "鄱阳湖面积约三千平方公里。\n\nKeep this paragraph unchanged.",
  );
  await editor.press("Control+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const projectId = new URL(page.url()).searchParams.get("project")!;
  const path = `/api/v1/markdown-projects/${projectId}/documents/manuscript`;
  const before = await (await page.request.get(path)).json();
  const quote = "鄱阳湖面积约三千平方公里。";
  await page.request.post(`${path}/annotations`, {
    data: {
      action: "comment",
      revision: before.revision,
      range: { start: 0, end: Buffer.byteLength(quote) },
      text: "保留此处批注 · Keep this comment",
    },
  });
  const annotations = await (
    await page.request.get(`${path}/annotations`)
  ).json();
  await page.reload();
  await saveQuestion(page, "湖泊面积有何依据？");
  expect(state.submitted).toHaveLength(0);
  await sendQuestions(page);
  await expect(
    page.getByText("湖泊调查 · Project survey", { exact: true }),
  ).toBeVisible();
  const original = [...state.sessions.values()][0]!;
  const researched = original.turns.find((turn) => turn.attachment.research)!;
  expect(researched.attachment.selection?.quote).toBe(quote);
  await expect(
    page
      .locator(".agent-turn-context")
      .filter({ hasText: "Read-only research" })
      .first(),
  ).toHaveText("Manuscript · Read-only research");
  await expect(
    page.getByRole("button", { name: "Apply remaining", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
  await saveQuestion(page, "请用公开资料查证这句话的出处。");
  await sendQuestions(page);
  const citation = page.getByRole("link", {
    name: "Public lake survey · 公开调查",
    exact: true,
  });
  await expect(citation).toHaveAttribute(
    "href",
    "https://evidence.example/lake-survey",
  );
  await page.reload();
  await expect(citation).toBeVisible();
  await expect(
    page.getByText("湖泊调查 · Project survey", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  await openHistory(page);
  await page
    .getByRole("button", {
      name: "Revise the document according to its pending revision notes.",
      exact: true,
    })
    .click();
  await expect(citation).toBeVisible();
  expect(await (await page.request.get(path)).json()).toEqual(before);
  const after = await (await page.request.get(`${path}/annotations`)).json();
  expect(after.comments.filter((c: any) => !c.question)).toEqual(
    annotations.comments,
  );
  expect(
    after.comments
      .filter((c: any) => c.question)
      .every((c: any) => c.status === "resolved"),
  ).toBe(true);
});

test("AWR-AC09 cancelled and unavailable research remain retryable with the captured quote", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  const editor = page.locator("#markdown-editor");
  await editor.fill("A selected lake claim.\n\nUnrelated document text.");
  await editor.press("Control+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await saveQuestion(page, "Wait for source lookup");
  await sendQuestions(page);
  await expect.poll(state.waiting).toBe(true);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator(".agent-turn")).toHaveAttribute(
    "data-agent-status",
    "cancelled",
  );
  state.release();
  await page.reload();
  await expect(page.locator(".agent-turn")).toContainText(
    "Source lookup was cancelled.",
  );
  await expect(page.locator(".agent-instruction")).toHaveText(
    "Wait for source lookup",
  );
  const projectId = new URL(page.url()).searchParams.get("project")!;
  const path = `/api/v1/markdown-projects/${projectId}/documents/manuscript/annotations`;
  const question = (await (await page.request.get(path)).json()).comments[0];
  await page.request.post(path, {
    data: {
      action: "edit",
      id: question.id,
      revision: question.anchor.sourceRevision,
      previousText: question.text,
      text: "Unavailable search",
    },
  });
  await page.reload();
  await sendQuestions(page);
  await expect(page.locator(".agent-turn").last()).toContainText(
    "Public search is unavailable or not configured",
  );
  await page.reload();
  await expect(page.locator(".agent-turn").last()).toContainText(
    "Unavailable search",
  );
  await page
    .locator(".agent-turn")
    .first()
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  await expect
    .poll(() => [...state.sessions.values()][0]?.turns.length)
    .toBe(3);
  const retried = [...state.sessions.values()][0]!.turns[2]!;
  expect(retried.attachment.research).toBe(true);
  expect(retried.attachment.selection?.quote).toBe("A selected lake claim.");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  state.release();
});

test("WWP-AC14 saved questions run in document order, retain failures and resist tab rerouting", async ({
  page,
}) => {
  const state = await fixture(page, true);
  await page.goto("/");
  const editor = page.locator("#markdown-editor");
  await editor.fill("First claim.\n\nSecond claim.\n\nRevision note.");
  await editor.press("Control+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await saveQuestion(page, "Fail inference", "Second claim.");
  await saveQuestion(page, "Wait for partial sources");
  const projectId = new URL(page.url()).searchParams.get("project")!;
  const path = `/api/v1/markdown-projects/${projectId}/documents/manuscript`;
  const doc = await (await page.request.get(path)).json();
  await page.request.post(`${path}/annotations`, {
    data: {
      action: "comment",
      revision: doc.revision,
      range: {
        start: Buffer.byteLength("First claim.\n\nSecond claim.\n\n"),
        end: Buffer.byteLength(doc.text),
      },
      text: "Improve the ending",
    },
  });
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
  await page.reload();
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Manuscript", exact: true })
    .click();
  await expect(
    page.getByText("2 pending questions", { exact: true }),
  ).toBeVisible();
  // Blank Send still routes revision notes through the existing proposal path.
  await sendQuestions(page);
  await expect.poll(state.waiting).toBe(true);
  await composer(page).fill("Keep this newer free-text draft");
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
  const outline = page.locator("#markdown-outline-editor");
  await outline.fill("An unrelated outline.");
  await outline.press("Control+s");
  const outlineDoc = await (
    await page.request.get(path.replace("manuscript", "outline"))
  ).json();
  await page.request.post(
    `${path.replace("manuscript", "outline")}/annotations`,
    {
      data: {
        action: "comment",
        question: true,
        revision: outlineDoc.revision,
        range: { start: 0, end: Buffer.byteLength(outlineDoc.text) },
        text: "Later outline question",
      },
    },
  );
  state.release();
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toHaveCount(0);
  const turns = [...state.sessions.values()][0]!.turns;
  expect(turns.map((t) => t.instruction)).toEqual([
    "Revise the document according to its pending revision notes.",
    "Wait for partial sources",
    "Fail inference",
  ]);
  expect(turns.every((t) => t.context.kind === "manuscript")).toBe(true);
  expect(
    turns
      .filter((t) => t.attachment.research)
      .map((t) => t.attachment.selection!.quote),
  ).toEqual(["First claim.", "Second claim."]);
  expect(turns[0]!.context.batch!.comments.map((c) => c.text)).toEqual([
    "Improve the ending",
  ]);
  await expect(composer(page)).toHaveValue("Keep this newer free-text draft");
  await expect(page.locator(".agent-turn").nth(1)).toContainText(
    "Partial sources. Some references or search results were unavailable.",
  );
  const after = await (await page.request.get(`${path}/annotations`)).json();
  expect(
    after.comments.find((c: any) => c.text === "Wait for partial sources")
      .status,
  ).toBe("resolved");
  expect(
    after.comments.find((c: any) => c.text === "Fail inference").status,
  ).toBe("open");
  expect((await (await page.request.get(path)).json()).text).toBe(doc.text);
  await page.reload();
  expect(
    state.submitted.filter((s) => s.instruction === "Wait for partial sources"),
  ).toHaveLength(1);
  await page
    .locator(".agent-turn")
    .nth(1)
    .getByRole("button", { name: "Show anchor", exact: true })
    .click();
  await expect(
    page
      .locator(".writing-view-switch")
      .getByRole("button", { name: "Manuscript", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("WWP-AC14 a lost question-close acknowledgment recovers the saved answer without another inference", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  await send(page, "An unrelated conversation");
  await expect(page.locator(".agent-turn")).toHaveAttribute(
    "data-agent-status",
    "completed",
  );
  const unrelated = [...state.sessions.keys()][0]!;
  await page
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  const editor = page.locator("#markdown-editor");
  await editor.fill("A saved claim.");
  await editor.press("Control+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await saveQuestion(page, "Unavailable search");
  const projectId = new URL(page.url()).searchParams.get("project")!;
  const path = `/api/v1/markdown-projects/${projectId}/documents/manuscript/annotations`;
  let failClose = true,
    holdClose = false;
  let releaseClose: (() => void) | undefined;
  await page.route(`**${path}`, async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().postDataJSON().action === "answerQuestion" &&
      failClose
    ) {
      failClose = false;
      return route.fulfill({
        status: 503,
        json: { code: "MARKDOWN_STORAGE_UNAVAILABLE" },
      });
    }
    if (
      route.request().method() === "POST" &&
      route.request().postDataJSON().action === "answerQuestion" &&
      holdClose
    ) {
      const response = await route.fetch();
      await new Promise<void>((resolve) => {
        releaseClose = resolve;
      });
      return route.fulfill({ response });
    }
    return route.continue();
  });
  const before = state.reads.length;
  await composer(page).fill("Also explain the wider context.");
  await sendQuestions(page);
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toHaveCount(0);
  expect(state.submitted.slice(1).map((t) => t.instruction)).toEqual([
    "Unavailable search",
    "Also explain the wider context.",
  ]);
  expect(state.reads.slice(before)).not.toContain(unrelated);
  expect((await (await page.request.get(path)).json()).comments[0].status).toBe(
    "open",
  );
  await page.reload();
  await expect(
    page.getByText("1 pending questions", { exact: true }),
  ).toBeVisible();
  holdClose = true;
  await sendQuestions(page);
  await expect.poll(() => !!releaseClose).toBe(true);
  await saveQuestion(page, "A newer question saved during answer readback");
  releaseClose!();
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("1 pending questions", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".markdown-comment-marker")).toHaveAttribute(
    "aria-label",
    /A newer question saved during answer readback/,
  );
  expect(
    state.submitted.filter((t) => t.instruction === "Unavailable search"),
  ).toHaveLength(1);
  expect((await (await page.request.get(path)).json()).comments[0].status).toBe(
    "resolved",
  );
});

for (const action of ["Stop", "New conversation"] as const) {
  test(`WWP-AC14 ${action} stops the captured question queue`, async ({
    page,
  }) => {
    const state = await fixture(page);
    await page.goto("/");
    const editor = page.locator("#markdown-editor");
    await editor.fill("First claim.\n\nSecond claim.");
    await editor.press("Control+s");
    await expect(page.getByTestId("save-status")).toHaveText("Saved");
    await saveQuestion(page, "Keep this later question", "Second claim.");
    await saveQuestion(page, "Wait for source lookup");
    await sendQuestions(page);
    await expect.poll(state.waiting).toBe(true);
    await page.getByRole("button", { name: action, exact: true }).click();
    state.release();
    await expect(
      page.getByRole("button", { name: "Stop", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("2 pending questions", { exact: true }),
    ).toBeVisible();
    expect(state.submitted.map((t) => t.instruction)).toEqual([
      "Wait for source lookup",
    ]);
  });
}

test("MAI-AC04: keyboard send shares guarded flow and preserves IME, newline and newer drafts", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  const input = composer(page);
  await expect(input).toBeVisible();
  await input.press("Enter");
  await input.fill("First line");
  await input.press("Shift+Enter");
  await input.pressSequentially("Second line");
  expect(state.submitted).toHaveLength(0);
  await input.dispatchEvent("compositionstart");
  await input.dispatchEvent("keydown", {
    key: "Enter",
    keyCode: 229,
    isComposing: false,
  });
  await input.dispatchEvent("compositionend");
  await input.dispatchEvent("keydown", { key: "Enter", repeat: true });
  expect(state.submitted).toHaveLength(0);
  await input.press("Enter");
  await expect.poll(() => state.submitted.length).toBe(1);
  expect(state.submitted[0]!.instruction).toBe("First line\nSecond line");
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeVisible();
  await input.fill("Wait in the original project");
  await input.press("ControlOrMeta+Enter");
  await expect.poll(state.waiting).toBe(true);
  await input.fill("Newer unsent draft 中文");
  await input.press("Enter");
  expect(state.submitted).toHaveLength(2);
  state.release();
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeVisible();
  await expect(input).toHaveValue("Newer unsent draft 中文");
  await page.route("**/api/v1/agent/catalog", (route) =>
    route.fulfill({
      json: [{ id: "codex", label: "Codex", available: false, models: [] }],
    }),
  );
  await page.reload();
  await input.fill("Unavailable model must not send");
  await input.press("Enter");
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeDisabled();
  expect(state.submitted).toHaveLength(2);
});

test("MAI-AC07–08 Web details show saved session and opt-in requests with copy and download", async ({
  page,
  context,
}) => {
  const state = await fixture(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await send(page, "Older message without capture");
  await expect(
    page.getByText("Saved answer: Older message without capture", {
      exact: true,
    }),
  ).toBeVisible();
  await openHistory(page);
  const capture = page.getByRole("checkbox", {
    name: "Capture requests for new messages",
  });
  await expect(capture).not.toBeChecked();
  await capture.check();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await send(page, "New captured message 中文");
  await expect(
    page.getByText("Saved answer: New captured message 中文", { exact: true }),
  ).toBeVisible();
  const owner = [...state.sessions.values()][0]!;
  await page.reload();
  await openHistory(page);
  await page
    .getByRole("button", { name: "Session details", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Session details" });
  const json = dialog.getByLabel("Session JSON", { exact: true });
  await expect(json).toContainText(owner.id);
  expect(JSON.parse((await json.textContent()) || "null")).toEqual(owner);
  await dialog.getByRole("button", { name: "Copy JSON", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("JSON copied.");
  expect(
    JSON.parse(await page.evaluate(() => navigator.clipboard.readText())),
  ).toEqual(owner);
  const downloaded = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: "Download JSON", exact: true })
    .click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe(`agent-${owner.id}.json`);
  const { readFile } = await import("node:fs/promises");
  expect(JSON.parse(await readFile((await file.path())!, "utf8"))).toEqual(
    owner,
  );
  await page.mouse.click(2, 2);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "History", exact: true }),
  ).toBeFocused();
  await openHistory(page);
  await page
    .getByRole("button", { name: "Session details", exact: true })
    .click();
  await dialog.getByLabel("Details content").selectOption(owner.turns[0]!.id);
  await expect(
    dialog.getByText("JSON copied.", { exact: true }),
  ).not.toBeVisible();
  await expect(
    dialog.getByText("No captured request is available for this turn."),
  ).toBeVisible();
  await dialog.getByLabel("Details content").selectOption(owner.turns[1]!.id);
  await expect(json).toContainText("Synthetic application instructions 中文");
  await expect(json).toContainText("Captured original document 中文");
  expect(JSON.parse((await json.textContent()) || "null").request.modelId).toBe(
    "fixture-model",
  );
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "History", exact: true }),
  ).toBeFocused();
  await openHistory(page);
  await page
    .getByRole("button", { name: "Session details", exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "History", exact: true }),
  ).toBeFocused();
});

test("WWP-AC01 explicit drafting commands share generation while questions stay chat", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
  await page.locator("#markdown-outline-editor").fill("# Plan\n\n- Opening");
  await composer(page).fill("嗯，那么根据大纲生成文稿吧。");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("#markdown-editor")).toContainText(
    "Generated draft 中文",
  );
  expect(state.submitted).toHaveLength(0);
  let owner = [...state.sessions.values()][0]!;
  expect(owner.generations).toHaveLength(1);
  expect(owner.generations[0]!.instruction).toBe(
    "嗯，那么根据大纲生成文稿吧。",
  );
  await expect(page.locator(".agent-turn")).toContainText(
    "actual-generation-model",
  );
  await expect(
    page
      .locator(".writing-view-switch")
      .getByRole("button", { name: "Draft preview", exact: true }),
  ).toHaveCount(0);
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
  await page
    .locator(".agent-turn")
    .getByRole("button", { name: "Open manuscript", exact: true })
    .click();
  await expect(page.locator("#markdown-editor")).toContainText(
    "Generated draft 中文",
  );
  await send(page, "如何根据大纲生成文稿？");
  await expect.poll(() => state.submitted.length).toBe(1);
  await send(
    page,
    "The phrase “根据大纲生成文稿” appears in the instructions.",
  );
  await expect.poll(() => state.submitted.length).toBe(2);
  page.once("dialog", (dialog) => dialog.accept());
  await send(page, "Please generate a manuscript from the outline.");
  await expect
    .poll(() => [...state.sessions.values()][0]!.generations.length)
    .toBe(2);
  expect(state.sessions.size).toBe(1);
  expect(state.submitted).toHaveLength(2);
});

test("WWP-AC02 model switching keeps the conversation and freezes accepted turns and details", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  await send(page, "Legacy context");
  await expect(
    page.getByText("Saved answer: Legacy context", { exact: true }),
  ).toBeVisible();
  const owner = [...state.sessions.values()][0]!;
  delete owner.turns[0]!.engineId;
  delete owner.turns[0]!.modelId;
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  await page.route(
    `**/api/v1/markdown-projects/*/agent/sessions/${owner.id}`,
    async (route) => {
      if (route.request().method() === "GET") await readGate;
      await route.fallback();
    },
  );
  await page.reload();
  const choice = page.getByRole("button", {
    name: "Provider and model",
    exact: true,
  });
  await chooseModel(page, "deepseek", "deepseek-flash");
  releaseRead();
  await expect(page.locator(".agent-instruction")).toHaveText("Legacy context");
  await expect(choice).toHaveAttribute("data-model-id", "deepseek-flash");
  await send(page, "Wait in the original project");
  await expect.poll(state.waiting).toBe(true);
  await composer(page).fill("Newer unsent draft 中文");
  await chooseModel(page, "deepseek", "deepseek-v4-pro");
  await expect(composer(page)).toHaveValue("Newer unsent draft 中文");
  await expect(page.locator(".agent-turn")).toHaveCount(2);
  expect(state.sessions.size).toBe(1);
  expect(owner.turns[1]!.modelId).toBe("deepseek-flash");
  state.release();
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeVisible();
  await openHistory(page);
  await page
    .getByRole("checkbox", { name: "Capture requests for new messages" })
    .check();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await send(page, "Pro follow-up");
  await expect(
    page.getByText("Saved answer: Pro follow-up", { exact: true }),
  ).toBeVisible();
  expect(state.submitted[2]!.session).toBe(owner.id);
  expect(state.submitted[2]!.modelId).toBe("deepseek-v4-pro");
  expect(state.submitted[2]!.history).toContain("Saved answer: Legacy context");
  expect(owner.title).toBe("Legacy context");
  await page.reload();
  await expect(choice).toHaveAttribute("data-model-id", "deepseek-v4-pro");
  await openHistory(page);
  await page
    .getByRole("button", { name: "Session details", exact: true })
    .click();
  const details = page.getByRole("dialog", { name: "Session details" });
  const options = details.getByLabel("Details content");
  await expect(options.locator("option").nth(1)).toContainText(
    "codex · fixture-model",
  );
  await expect(options.locator("option").nth(2)).toContainText(
    "deepseek · deepseek-flash",
  );
  await options.selectOption(owner.turns[2]!.id);
  await expect(
    details.getByLabel("Session JSON", { exact: true }),
  ).toContainText("deepseek-v4-pro");
  await details.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  await expect(page.locator(".agent-turn")).toHaveCount(0);
});

test("WWP-AC06 Agent hover menus preserve the composer caret and explicit History focuses search", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/");
  const input = composer(page);
  await input.fill("Keep my unsent instruction 中文");
  await input.focus();
  const history = page.getByRole("button", { name: "History", exact: true });
  await history.hover();
  const search = page.getByRole("textbox", {
    name: "Search conversations",
    exact: true,
  });
  await expect(search).toBeVisible();
  await expect(input).toBeFocused();
  await search.hover();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(input).toBeFocused();
  await page.waitForTimeout(250);
  await expect(search).toBeHidden();
  await history.click();
  await expect(search).toBeFocused();
  await input.click();
  await expect(search).toBeHidden();
  await expect(input).toBeFocused();
  await page.getByRole("button", { name: "Add action", exact: true }).hover();
  const add = page.locator(".agent-add-menu");
  await expect(add).toBeVisible();
  await add
    .getByRole("button", { name: "Write Draft from Outline", exact: true })
    .hover();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(add).toBeHidden();
  await expect(input).toHaveValue("Keep my unsent instruction 中文");
});

test("WWP-AC12–13 keyboard model chooser fits a narrow Markdown conversation and keeps the draft", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.addInitScript(() =>
    localStorage.setItem(
      "scenesparrow.workspace-panes",
      JSON.stringify({
        right: { tab: "planning", collapsed: false, width: 320 },
      }),
    ),
  );
  await page.goto("/");
  await send(
    page,
    "**The opening**\n\n- A quiet square\n- A passing tram\n\n`Keep the details concrete.`",
  );
  const reply = page.locator(".agent-reply");
  await expect(reply.locator("strong")).toHaveText("The opening");
  await expect(reply.locator("li")).toHaveCount(2);
  const bubble = await page.locator(".agent-instruction").boundingBox();
  const answer = await reply.boundingBox();
  expect(bubble!.x).toBeGreaterThan(answer!.x);
  await composer(page).fill("Keep this unsent paragraph 中文");
  const trigger = page.getByRole("button", {
    name: "Provider and model",
    exact: true,
  });
  const menu = page.getByRole("dialog", {
    name: "Provider and model",
    exact: true,
  });
  await trigger.focus();
  await trigger.press("ArrowDown");
  await expect(
    menu.getByRole("option", { name: "Fixture model", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(
    menu.getByRole("tab", { name: "Codex", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await expect(
    menu.getByRole("option", { name: "Flash", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveText("Pro");
  await expect(composer(page)).toHaveValue("Keep this unsent paragraph 中文");
  expect(state.sessions.size).toBe(1);
  await trigger.press("ArrowUp");
  await expect(
    menu.getByRole("option", { name: "Pro", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await composer(page).click();
  await expect(menu).toBeHidden();
  await expect(composer(page)).toBeFocused();
  await page
    .locator(".agent-conversation")
    .screenshot({ path: "/tmp/wwp-t05-conversation-320.png" });
  await trigger.click();
  const bounds = await menu.boundingBox();
  const pane = await page
    .getByRole("complementary", { name: "Assistant", exact: true })
    .boundingBox();
  expect(pane!.width).toBe(320);
  expect(bounds!.x).toBeGreaterThanOrEqual(pane!.x);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(pane!.x + pane!.width);
  expect(
    await menu.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.screenshot({ path: "/tmp/wwp-t05-conversation-model-320.png" });
  await page
    .locator(".agent-conversation")
    .screenshot({ path: "/tmp/wwp-t05-conversation-320-detail.png" });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => state.submitted.length).toBe(2);
  expect(state.submitted[1]!.modelId).toBe("deepseek-v4-pro");
  expect(state.submitted[1]!.session).toBe(state.submitted[0]!.session);
});

for (const reopen of [false, true]) {
  test(`WWP-AC13 ${reopen ? "restored" : "captured"} retry keeps its document and the unsent composer`, async ({
    page,
  }) => {
    const state = await fixture(page);
    await page.goto("/");
    const editor = page.locator("#markdown-editor");
    await editor.fill("Original manuscript for retry.");
    await editor.press("Control+s");
    await expect(page.getByTestId("save-status")).toHaveText("Saved");
    await send(page, "Wait in the original project");
    await expect.poll(state.waiting).toBe(true);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    state.release();
    const original = [...state.sessions.values()][0]!.turns[0]!;
    if (reopen) await page.reload();
    await page
      .locator(".writing-view-switch")
      .getByRole("button", { name: "Outline", exact: true })
      .click();
    await composer(page).fill("A new unsent outline request");
    await page
      .locator(".agent-turn")
      .first()
      .getByRole("button", { name: "Retry", exact: true })
      .click();
    await expect.poll(() => state.submitted.length).toBe(2);
    const retried = [...state.sessions.values()][0]!.turns[1]!;
    expect(retried.instruction).toBe(original.instruction);
    expect(retried.attachment).toEqual(original.attachment);
    expect(retried.context.kind).toBe("manuscript");
    await expect(composer(page)).toHaveValue("A new unsent outline request");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    state.release();
    await page
      .locator(".writing-view-switch")
      .getByRole("button", { name: "Manuscript", exact: true })
      .click();
    await editor.fill("A newer manuscript must not replace retry context.");
    await editor.press("Control+s");
    await expect(page.getByTestId("save-status")).toHaveText("Saved");
    await page
      .locator(".agent-turn")
      .first()
      .getByRole("button", { name: "Retry", exact: true })
      .click();
    await expect(page.locator(".agent-turn").last()).toHaveAttribute(
      "data-agent-status",
      "failed",
    );
    expect(state.submitted.length).toBe(2);
    await expect(composer(page)).toHaveValue("A new unsent outline request");
  });
}

test("WWP-AC13 generation retry keeps the newer composer and its recorded brief", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto("/");
  await send(page, "Start a conversation");
  await expect(page.locator(".agent-turn")).toHaveAttribute(
    "data-agent-status",
    "completed",
  );
  const owner = [...state.sessions.values()][0]!;
  owner.generations.push({
    id: randomUUID(),
    engineId: "direct-api",
    modelId: "actual-generation-model",
    kind: "outline",
    instruction: "Original generation brief",
    status: "failed",
    text: "",
    errorCode: "AI_PROVIDER_ERROR",
    revision: "",
    outlineRevision: null,
    createdAt: Date.now(),
  });
  await page.reload();
  await expect(page.locator('[data-generation-status="failed"]')).toContainText(
    "actual-generation-model",
  );
  await composer(page).fill("Keep my newer unsent brief");
  await page
    .locator('[data-generation-status="failed"]')
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  await expect.poll(() => owner.generations.length).toBe(2);
  await expect(
    page.locator('[data-generation-status="completed"]'),
  ).toContainText("actual-generation-model");
  expect(owner.generations[1]!.instruction).toBe("Original generation brief");
  await expect(composer(page)).toHaveValue("Keep my newer unsent brief");
});

test.describe("WWP-AC12 touch and unavailable models", () => {
  test.use({ hasTouch: true });
  test("tap selection preserves the draft and unavailable engines cannot send", async ({
    page,
  }) => {
    await fixture(page);
    await page.route("**/api/v1/agent/catalog", (route) =>
      route.fulfill({
        json: [
          {
            id: "codex",
            label: "Codex",
            available: true,
            models: [{ id: "fixture-model", label: "Fixture model" }],
          },
          {
            id: "deepseek",
            label: "DeepSeek",
            available: false,
            models: [{ id: "deepseek-flash", label: "Flash" }],
          },
          { id: "claude", label: "Claude", available: false, models: [] },
        ],
      }),
    );
    await page.goto("/");
    await composer(page).fill("A draft while the provider is unavailable");
    const trigger = page.getByRole("button", {
      name: "Provider and model",
      exact: true,
    });
    const menu = page.getByRole("dialog", {
      name: "Provider and model",
      exact: true,
    });
    await trigger.tap();
    await menu.getByRole("tab", { name: "Claude", exact: true }).tap();
    await expect(menu.getByRole("status")).toHaveText("No models available");
    await expect(menu.getByRole("option")).toHaveCount(0);
    await menu.getByRole("tab", { name: "DeepSeek", exact: true }).tap();
    await expect(menu.getByText("Unavailable", { exact: true })).toBeVisible();
    await menu.getByRole("option", { name: "Flash", exact: true }).tap();
    await expect(menu).toBeHidden();
    await expect(trigger).toHaveText("Flash");
    await expect(composer(page)).toHaveValue(
      "A draft while the provider is unavailable",
    );
    await expect(
      page.getByRole("button", { name: "Send", exact: true }),
    ).toBeDisabled();
    await trigger.tap();
    await composer(page).tap();
    await expect(menu).toBeHidden();
  });
});
