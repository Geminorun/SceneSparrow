import { test, expect, type Page } from "@playwright/test";
import { resolve, join } from "node:path";
import { readFile, writeFile, rename } from "node:fs/promises";

const root = process.env.SCENESPARROW_E2E_MARKDOWN_ROOT!;
const manuscript = (page: Page) => page.locator("#markdown-editor");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Message to Agent" });
const id = (page: Page) => new URL(page.url()).searchParams.get("project")!;
const file = (page: Page, kind = "manuscript") =>
  join(root, id(page), `${kind}.md`);
const sends = (page: Page) =>
  page.evaluate(() =>
    (window as any).agentFixture.calls.filter(
      (call: any) => call.type === "send",
    ),
  );
async function setup(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem(
      "scenesparrow.application-preferences",
      JSON.stringify({ version: 1, saveMode: "off", saveDelaySeconds: 10 }),
    ),
  );
  await page.route(/\/src\/main\.tsx(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `import ${JSON.stringify(`/@fs/${resolve("tests/fixtures/external-agent-ui.tsx")}`)};`,
    }),
  );
  await page.route("**/__fixture/workspace-write", async (route) => {
    const body = route.request().postDataJSON();
    const path = join(root, body.projectId, "manuscript.md");
    await writeFile(
      `${path}.native`,
      "# Native saved manuscript\n\n文件工具直接写入。\n",
    );
    await rename(`${path}.native`, path);
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await expect(manuscript(page)).toBeVisible();
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
}
async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(page.locator(".agent-turn").last()).toHaveAttribute(
    "data-agent-status",
    "completed",
  );
}
async function choose(page: Page, provider: string, model: string) {
  await page
    .getByRole("button", { name: "Provider and model", exact: true })
    .click();
  const menu = page.getByRole("dialog", {
    name: "Provider and model",
    exact: true,
  });
  await menu.locator(`[role="tab"][data-engine-id="${provider}"]`).click();
  await menu.getByTitle(model, { exact: true }).click();
}
async function tab(page: Page, name: string) {
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name, exact: true })
    .click();
}

test("@web-smoke DFA-AC04/06 normal pane flushes both files, sends plain chat, and reads native/standalone changes without Apply", async ({
  page,
}) => {
  await setup(page);
  await manuscript(page).fill("Secret unsaved manuscript content.");
  await tab(page, "Outline");
  await page
    .locator("#markdown-outline-editor")
    .fill("# Saved outline\n\n秘密大纲。");
  await send(page, "Question: what do the saved files contain?");
  expect(await readFile(file(page), "utf8")).toContain(
    "Secret unsaved manuscript content.",
  );
  expect(await readFile(file(page, "outline"), "utf8")).toContain("秘密大纲");
  const first = (await sends(page))[0].body;
  expect(Object.keys(first).sort()).toEqual([
    "engineId",
    "instruction",
    "modelId",
    "requestId",
    "workspace",
  ]);
  expect(JSON.stringify(first)).not.toContain("Secret unsaved");
  expect(JSON.stringify(first)).not.toContain("秘密大纲");
  expect(first.workspace.confirmationTurnId).toBeUndefined();
  await send(page, "Please propose a whole-manuscript edit.");
  const before = await readFile(file(page), "utf8");
  expect(before).toContain("Secret unsaved manuscript content.");
  await send(page, "I confirm the plan");
  expect((await sends(page))[2].body.workspace.confirmationTurnId).toBeTruthy();
  await tab(page, "Manuscript");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(manuscript(page)).toContainText("文件工具直接写入");
  await expect(
    page.getByRole("button", { name: /Apply|Review changes/ }),
  ).toHaveCount(0);
  await expect(page.locator(".agent-retry")).toHaveCount(0);
  const path = file(page);
  await writeFile(
    `${path}.external`,
    "Standalone Agent saved this manuscript.",
  );
  await rename(`${path}.external`, path);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(manuscript(page)).toContainText(
    "Standalone Agent saved this manuscript.",
  );
});

test("DFA-AC07 a changed baseline rejects confirmation and preserves the typed instruction", async ({
  page,
}) => {
  await setup(page);
  await send(page, "Plan an edit.");
  await tab(page, "Outline");
  await page
    .locator("#markdown-outline-editor")
    .fill("New outline after the plan.");
  await composer(page).fill("按这个改");
  await composer(page).press("Enter");
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
  expect((await sends(page)).length).toBe(1);
  await expect(composer(page)).toHaveValue("按这个改");
  await expect(
    page.getByText(
      "The confirmation no longer matches the latest plan and saved files. Ask for a fresh plan.",
      { exact: true },
    ),
  ).toBeVisible();
  await send(page, "Please revise the plan for the new outline.");
  await send(page, "按这个改");
  expect((await sends(page)).length).toBe(3);
});

test("MAI-AC04 / DFA-AC02 IME and pending launch retain committed input and newer composer drafts", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as any).agentFixture.holdCreate = true;
  });
  await composer(page).dispatchEvent("compositionstart");
  await composer(page).fill("尚未提交");
  await page
    .getByRole("button", { name: "Send", exact: true })
    .dispatchEvent("click");
  expect((await sends(page)).length).toBe(0);
  await composer(page).fill("完整中文指令");
  await composer(page).dispatchEvent("compositionend");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).agentFixture.calls.filter(
            (c: any) => c.type === "create",
          ).length,
      ),
    )
    .toBe(1);
  await composer(page).fill("Newer unsent draft");
  await page.evaluate(() => (window as any).agentFixture.releaseCreate());
  await expect(page.locator(".agent-turn").last()).toHaveAttribute(
    "data-agent-status",
    "completed",
  );
  expect((await sends(page))[0].body.instruction).toBe("完整中文指令");
  await expect(composer(page)).toHaveValue("Newer unsent draft");
  await composer(page).press("Shift+Enter");
  await expect(composer(page)).toHaveValue("Newer unsent draft\n");
});

test("DFA-AC07 same Agent model retains chat; changing Agent starts fresh and history remains readable", async ({
  page,
}) => {
  await setup(page);
  await send(page, "Our first plan");
  await composer(page).fill("Unsent draft");
  await choose(page, "codex", "openai.gpt-5.4-mini");
  await expect(page.locator(".agent-turn")).toHaveCount(1);
  await expect(composer(page)).toHaveValue("Unsent draft");
  await send(page, "Follow up on our plan");
  expect((await sends(page))[1].body.modelId).toBe("openai.gpt-5.4-mini");
  await choose(page, "claude", "sonnet");
  await expect(page.locator(".agent-turn")).toHaveCount(0);
  await send(page, "New Agent starts here");
  const creates = await page.evaluate(() =>
    (window as any).agentFixture.calls.filter((c: any) => c.type === "create"),
  );
  expect(creates).toHaveLength(2);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Search conversations", exact: true })
    .fill("Our first plan");
  await page
    .getByRole("button", { name: "Our first plan", exact: true })
    .click();
  await expect(page.locator(".agent-turn")).toHaveCount(2);
  await page.reload();
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page
    .getByRole("button", { name: "Our first plan", exact: true })
    .click();
  await expect(page.locator(".agent-turn")).toHaveCount(2);
});

test("DFA-AC07 only latest eligible reply retries and completed/aborted writes never replay", async ({
  page,
}) => {
  await setup(page);
  for (const text of ["fail first discussion", "fail latest discussion"]) {
    await composer(page).fill(text);
    await composer(page).press("Enter");
    await expect(page.locator(".agent-turn").last()).toHaveAttribute(
      "data-agent-status",
      "failed",
    );
  }
  await expect(page.locator(".agent-retry")).toHaveCount(1);
  await page.locator(".agent-retry").click();
  await expect(page.locator(".agent-turn")).toHaveCount(3);
  expect(
    (await sends(page))[2].body.workspace.confirmationTurnId,
  ).toBeUndefined();
  await send(page, "A fresh edit plan");
  await page.evaluate(() => {
    (window as any).agentFixture.hold = true;
  });
  await composer(page).fill("确认修改");
  await composer(page).press("Enter");
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Provider and model", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "History", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator(".agent-turn").last()).toHaveAttribute(
    "data-agent-status",
    "cancelled",
  );
  await expect(page.locator(".agent-retry")).toHaveCount(0);
  expect(await readFile(file(page), "utf8")).not.toContain(
    "Native saved manuscript",
  );
});

test("DFA-AC06 explicit outline and draft shortcuts request plans through the same ordinary conversation", async ({
  page,
}) => {
  await setup(page);
  for (const name of ["Generate Outline", "Write Draft from Outline"]) {
    await page.getByRole("button", { name: "Add action", exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page.locator(".agent-turn").last()).toHaveAttribute(
      "data-agent-status",
      "completed",
    );
  }
  const calls = await sends(page);
  expect(calls).toHaveLength(2);
  expect(calls[0].body.instruction).toContain("outline.md");
  expect(calls[1].body.instruction).toContain("manuscript.md");
  expect(
    calls.every((call: any) => !call.body.workspace.confirmationTurnId),
  ).toBe(true);
  expect(await readFile(file(page), "utf8")).not.toContain(
    "Native saved manuscript",
  );
});

test("MAI-AC05 / WWP-AC06 history hover preserves the caret; keyboard model menu fits a narrow pane", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "scenesparrow.workspace-panes",
      JSON.stringify({ right: { tab: "agent", collapsed: false, width: 320 } }),
    ),
  );
  await setup(page);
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
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await history.click();
  await expect(search).toBeFocused();
  await input.click();
  await expect(search).toBeHidden();
  const trigger = page.getByRole("button", {
    name: "Provider and model",
    exact: true,
  });
  await trigger.focus();
  await trigger.press("ArrowDown");
  const menu = page.getByRole("dialog", {
    name: "Provider and model",
    exact: true,
  });
  await expect(
    menu.getByRole("option", { name: "GPT 5.4", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("data-model-id", "openai.gpt-5.4-mini");
  await expect(input).toHaveValue("Keep my unsent instruction 中文");
  await trigger.click();
  const bounds = await menu.boundingBox();
  const pane = await page
    .getByRole("complementary", { name: "Assistant", exact: true })
    .boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(pane!.x);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(pane!.x + pane!.width);
  expect(
    await menu.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("DFA-AC07 legacy history and captured request details remain readable without live Apply or redispatch", async ({
  page,
  context,
}) => {
  await setup(page);
  await send(page, "Seed workspace history");
  await page.evaluate(() => {
    const entries = JSON.parse(
      localStorage.getItem("workspace-agent-fixture")!,
    );
    const owner = entries[0][1];
    owner.title = "Historical conversation";
    delete owner.turns[0].workspace;
    owner.turns[0].reply = "Historical reply";
    owner.turns[0].status = "failed";
    owner.turns[0].proposal = {
      id: crypto.randomUUID(),
      context: owner.turns[0].context,
      text: "Historical replacement",
    };
    localStorage.setItem("workspace-agent-fixture", JSON.stringify(entries));
  });
  await page.reload();
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page
    .getByRole("button", { name: "Historical conversation", exact: true })
    .click();
  await expect(
    page.getByText("Historical reply", { exact: true }),
  ).toBeVisible();
  await page.getByText("Suggested replacement", { exact: true }).click();
  await expect(
    page.getByText("Historical replacement", { exact: true }),
  ).toBeVisible();
  await expect(composer(page)).toBeDisabled();
  await expect(page.locator(".agent-retry")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Apply|Review changes/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Capture requests for new messages" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Session details", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Session details",
    exact: true,
  });
  const json = dialog.getByLabel("Session JSON", { exact: true });
  await expect(json).toContainText("Historical reply");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await dialog.getByRole("button", { name: "Copy JSON", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("JSON copied.");
  const downloaded = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: "Download JSON", exact: true })
    .click();
  expect((await downloaded).suggestedFilename()).toMatch(/^agent-.*\.json$/);
  const old = JSON.parse((await json.textContent())!);
  await dialog.getByLabel("Details content").selectOption(old.turns[0].id);
  await expect(json).toContainText("Historical captured source");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "History", exact: true }),
  ).toBeFocused();
  expect(await sends(page)).toHaveLength(0);
});

test("DFA-AC02 launch revalidates both buffers after session creation and preserves a failed save", async ({
  page,
}) => {
  await setup(page);
  await tab(page, "Outline");
  await page.locator("#markdown-outline-editor").fill("Unsaved outline");
  await page.route(
    "**/api/v1/markdown-projects/*/documents/outline",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 409, json: { code: "MARKDOWN_CONFLICT" } })
        : route.continue(),
  );
  await composer(page).fill("Plan from these files");
  await composer(page).press("Enter");
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
  expect(await sends(page)).toHaveLength(0);
  await expect(page.locator("#markdown-outline-editor")).toHaveText(
    "Unsaved outline",
  );
  await page.unroute("**/api/v1/markdown-projects/*/documents/outline");
  await page.locator("#markdown-outline-editor").press("Control+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await page.evaluate(() => {
    (window as any).agentFixture.holdCreate = true;
  });
  await composer(page).press("Enter");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).agentFixture.calls.filter(
            (c: any) => c.type === "create",
          ).length,
      ),
    )
    .toBe(1);
  await tab(page, "Manuscript");
  await manuscript(page).fill("New body while session starts");
  await page.evaluate(() => (window as any).agentFixture.releaseCreate());
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
  expect(await sends(page)).toHaveLength(0);
  await expect(manuscript(page)).toHaveText("New body while session starts");
  await expect(composer(page)).toHaveValue("Plan from these files");
});

test("DFA-AC07 stopping pending creation fences its late acknowledgment from a fresh conversation", async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => {
    (window as any).agentFixture.holdCreate = true;
  });
  await composer(page).fill("Old launch");
  await composer(page).press("Enter");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).agentFixture.calls.filter(
            (c: any) => c.type === "create",
          ).length,
      ),
    )
    .toBe(1);
  await expect(
    page.getByRole("button", { name: "New conversation", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Project", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "New project", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.evaluate(() => {
    (window as any).agentFixture.holdCreate = false;
  });
  await send(page, "Fresh launch");
  await page.evaluate(() => (window as any).agentFixture.releaseCreate());
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).agentFixture.calls.filter(
            (c: any) => c.type === "close",
          ).length,
      ),
    )
    .toBe(1);
  const calls = await sends(page);
  expect(calls).toHaveLength(1);
  expect(calls[0].body.instruction).toBe("Fresh launch");
  await expect(page.locator(".agent-turn").last()).toContainText(
    "Fresh launch",
  );
});

test("DFA-AC04 workspace model failure is localized and retains both saved files", async ({
  page,
}) => {
  await setup(page);
  await manuscript(page).fill("Keep this manuscript");
  await tab(page, "Outline");
  await page.locator("#markdown-outline-editor").fill("Keep this outline");
  await page.evaluate(() => {
    (window as any).agentFixture.failureCode = "PROVIDER_SERVER_FAILED";
  });
  await page
    .getByRole("combobox", { name: "Language", exact: true })
    .selectOption("zh-CN");
  const input = page.locator("#markdown-agent-composer");
  await input.fill("fail model request");
  await input.press("Enter");
  await expect(page.locator(".agent-turn").last()).toHaveAttribute(
    "data-agent-status",
    "failed",
  );
  await expect(
    page
      .getByText("上游服务返回服务器错误。请稍后重试。", { exact: true })
      .first(),
  ).toBeVisible();
  expect(await readFile(file(page), "utf8")).toBe("Keep this manuscript");
  expect(await readFile(file(page, "outline"), "utf8")).toBe(
    "Keep this outline",
  );
});
