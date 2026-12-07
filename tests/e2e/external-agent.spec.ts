import { test, expect, type Page } from "@playwright/test";
import { resolve } from "node:path";

const visual = (page: Page) => page.locator("#markdown-editor");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Message to Agent" });
async function setup(page: Page, fixture = true) {
  await page.addInitScript(() =>
    localStorage.setItem(
      "scenesparrow.application-preferences",
      JSON.stringify({ version: 1, saveMode: "off", saveDelaySeconds: 10 }),
    ),
  );
  if (fixture)
    await page.route(/\/src\/main\.tsx(?:\?.*)?$/, (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `import ${JSON.stringify(`/@fs/${resolve("tests/fixtures/external-agent-ui.tsx")}`)};`,
      }),
    );
  await page.goto("/");
  await expect(visual(page)).toBeVisible();
}
async function seed(page: Page) {
  await visual(page).fill("First paragraph.\n\nSecond paragraph.");
  await visual(page).press("Control+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
}
async function selectFirst(page: Page) {
  const projectId = new URL(page.url()).searchParams.get("project")!;
  const annotations = await (
    await page.request.get(
      `/api/v1/markdown-projects/${projectId}/documents/manuscript/annotations`,
    )
  ).json();
  if (annotations.comments.some((c: any) => c.status === "open" && !c.question))
    return;
  await visual(page).locator("p").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page
    .getByRole("toolbar", { name: "Selection actions" })
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Comments and locks",
    exact: true,
  });
  await dialog.getByRole("textbox").fill("Revise this passage");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}
async function agent(page: Page) {
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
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
async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}
async function calls(page: Page, type: string) {
  return page.evaluate(
    (type) =>
      (window as any).agentFixture.calls.filter((c: any) => c.type === type),
    type,
  );
}
async function hold(page: Page, key: string, value = true) {
  await page.evaluate(
    ({ key, value }) => {
      (window as any).agentFixture[key] = value;
    },
    { key, value },
  );
}
async function release(page: Page, key = "release") {
  await page.evaluate((key) => (window as any).agentFixture[key]?.(), key);
}

test("@web-smoke EWA-AC04–05 unavailable catalog, bilingual settings and built-in writing entry", async ({
  page,
}) => {
  await setup(page, false);
  await expect(
    page.getByRole("tab", { name: "Agent", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await agent(page);
  await expect(
    page
      .locator(".agent-composer")
      .getByText(
        "Agent is unavailable. Check its connection in Settings → Agent.",
      ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Open settings", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(
    dialog.getByRole("heading", { name: "Agent", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Check connection" }).click();
  await expect(
    dialog.getByText(
      "Codex is not configured. Ask the server operator to connect an isolated writing runner, then check again.",
    ),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Language", exact: true })
    .selectOption("zh-CN");
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeDisabled();
  await expect(
    page
      .locator(".agent-composer")
      .getByText("Agent 暂不可用。请在“设置 → Agent”中检查连接。"),
  ).toBeVisible();
});

test("EWA-AC04 transcript scroll keeps the composer visible and keyboard focus in desktop and narrow panes", async ({
  page,
}) => {
  await setup(page);
  await agent(page);
  for (let index = 0; index < 7; index++) {
    await composer(page).fill(`Question ${index}: ${"Context ".repeat(30)}`);
    await composer(page).press("Control+Enter");
    await expect(page.locator(".agent-turn")).toHaveCount(index + 1);
    await expect(page.locator(".agent-turn").last()).toHaveAttribute(
      "data-agent-status",
      "completed",
    );
    await expect(composer(page)).toBeFocused();
  }
  expect(
    await page
      .locator(".agent-transcript")
      .evaluate((node) => node.scrollHeight > node.clientHeight),
  ).toBe(true);
  await hold(page, "hold");
  await send(page, "A long answer while I read earlier turns");
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toBeVisible();
  const transcript = page.locator(".agent-transcript");
  await transcript.evaluate((node) => {
    node.scrollTop = 0;
    node.dispatchEvent(new Event("scroll"));
  });
  await expect(
    page.getByRole("button", { name: "Latest reply ↓", exact: true }),
  ).toBeVisible();
  await release(page);
  await expect(page.locator(".agent-turn").last()).toHaveAttribute(
    "data-agent-status",
    "completed",
  );
  expect(await transcript.evaluate((node) => node.scrollTop)).toBeLessThan(4);
  await page
    .getByRole("button", { name: "Latest reply ↓", exact: true })
    .click();
  await expect(composer(page)).toBeInViewport();
  await page.setViewportSize({ width: 760, height: 800 });
  await page
    .getByRole("button", { name: "Open assistant", exact: true })
    .click();
  await agent(page);
  await expect(composer(page)).toBeInViewport();
  const box = await page.locator(".agent-composer").boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(800);
  await page.screenshot({ path: ".artifacts/ewa-agent-narrow.png" });
});

for (const installation of [
  "fresh",
  "proxy",
  "unsupported",
  "misassigned",
] as const) {
  test(`DSH-AC08 ${installation}: one key and model configure writing, while conversation preferences stay independent`, async ({
    page,
  }) => {
    const view = await (await page.request.get("/api/v1/ai/settings")).json();
    view.settings.providers = [];
    view.settings.models = [];
    view.settings.bindings = [];
    view.presentCredentialRevisions = [];
    const parameters = {
      temperatureMilli: null,
      requestStreaming: false,
      requestNativeJson: false,
    };
    if (installation !== "fresh") {
      const provider = {
        id: crypto.randomUUID(),
        label: installation === "proxy" ? "DeepSeek proxy" : "Saved provider",
        adapter: "openai_compatible",
        baseUrl:
          installation === "proxy"
            ? "https://proxy.example/v1"
            : "https://api.deepseek.com/v1",
        authMode: "bearer",
        credentialRevision: "saved-key",
        revision: 1,
        ...(installation === "misassigned" ? { servicePreset: "openai" } : {}),
      };
      view.settings.providers.push(provider);
      view.presentCredentialRevisions.push("saved-key");
      view.settings.models.push({
        providerId: provider.id,
        id: "saved-unsupported-model",
        label: "Saved model",
        capabilities: Object.fromEntries(
          ["images", "streaming", "nativeJson"].map((kind) => [
            kind,
            {
              state: "unknown",
              source: "unknown",
              scope: "",
              observedAt: null,
            },
          ]),
        ),
        contextTokens: null,
        outputTokens: null,
      });
      view.settings.bindings.push({
        category: "text",
        providerId: provider.id,
        modelId: "saved-unsupported-model",
        parameters,
        revision: 1,
      });
    }
    const original = structuredClone(view.settings.bindings);
    let credentialWrites = 0;
    await page.route("**/api/v1/ai/settings", async (route) => {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        expect(body.expectedRevision).toBe(view.settings.revision);
        view.settings = body.settings;
        view.settings.revision++;
      }
      await route.fulfill({ json: view });
    });
    await page.route("**/api/v1/ai/credentials", async (route) => {
      const body = route.request().postDataJSON();
      expect(body.expectedRevision).toBe(view.settings.revision);
      expect(body.secret).toBe("SYNTHETIC_SETTINGS_KEY");
      credentialWrites++;
      view.settings.providers.find(
        (p: any) => p.id === body.providerId,
      ).credentialRevision = "new-key";
      view.presentCredentialRevisions.push("new-key");
      view.settings.revision++;
      await route.fulfill({ json: view });
    });
    await page.route("**/api/v1/agent/catalog", async (route) =>
      route.fulfill({
        json: [
          {
            id: "deepseek",
            label: "DeepSeek Harness",
            available: !!view.presentCredentialRevisions.length,
            status: view.presentCredentialRevisions.length
              ? "available"
              : "not_authenticated",
            models: [
              { id: "deepseek-flash", label: "DeepSeek Flash" },
              { id: "deepseek-v4-pro", label: "DeepSeek Pro" },
            ],
          },
          {
            id: "codex",
            label: "Codex",
            available: true,
            models: [{ id: "codex-model", label: "Codex model" }],
          },
        ],
      }),
    );
    await setup(page, false);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog", {
      name: "Settings",
      exact: true,
    });
    await expect(
      settings.locator(".settings-layout > nav > button"),
    ).toHaveText(["General", "Agent"]);
    await settings.getByRole("button", { name: "Agent", exact: true }).click();
    const writing = settings.getByRole("combobox", {
      name: "Harness model for writing actions",
      exact: true,
    });
    await expect(writing).toBeVisible();
    if (installation === "unsupported" || installation === "misassigned") {
      await expect(writing).toHaveValue("saved-unsupported-model");
      await expect(writing.locator("option:checked")).toHaveText(
        "saved-unsupported-model",
      );
    } else {
      await settings
        .getByRole("textbox", { name: "New API key", exact: true })
        .fill("SYNTHETIC_SETTINGS_KEY");
      await settings
        .getByRole("button", { name: "Save new key", exact: true })
        .click();
      await expect.poll(() => credentialWrites).toBe(1);
      await expect(
        settings.getByRole("textbox", { name: "New API key", exact: true }),
      ).toHaveValue("");
    }
    expect(view.settings.bindings).toEqual(original);
    await writing.selectOption("deepseek-flash");
    await expect
      .poll(() => view.settings.bindings[0]?.modelId)
      .toBe("deepseek-flash");
    await expect(
      settings.getByRole("combobox", {
        name: "Default Agent model",
        exact: true,
      }),
    ).toHaveCount(0);
    await writing.selectOption("deepseek-v4-pro");
    await expect
      .poll(() => view.settings.bindings[0]?.modelId)
      .toBe("deepseek-v4-pro");
    if (installation === "fresh") {
      await expect(page.locator(".notifications > *")).toHaveCount(0);
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.screenshot({
        path: ".artifacts/awr-provider-settings-1280.png",
      });
    }
    await settings
      .getByRole("combobox", { name: "Default Agent", exact: true })
      .selectOption("codex");
    await expect(
      settings.getByRole("combobox", { name: "Default Agent", exact: true }),
    ).toHaveValue("codex");
    await expect(settings.locator(".agent-settings > article")).toHaveCount(1);
    await expect(
      settings.getByRole("button", { name: "Test model", exact: true }),
    ).toHaveCount(0);
    expect(credentialWrites).toBe(
      installation === "unsupported" || installation === "misassigned" ? 0 : 1,
    );
    await settings
      .getByText("Advanced: direct API compatibility", { exact: true })
      .click();
    await settings
      .getByRole("button", { name: "Default models", exact: true })
      .click();
    await expect(
      settings.getByLabel("Manuscript model", { exact: true }),
    ).toHaveValue("harness");
    await expect(
      settings
        .getByLabel("Manuscript model", { exact: true })
        .locator("option")
        .filter({ hasText: "DeepSeek Pro" }),
    ).toHaveCount(0);
    if (installation === "proxy") {
      await settings
        .getByLabel("Manuscript model", { exact: true })
        .selectOption(
          JSON.stringify([original[0].providerId, original[0].modelId]),
        );
      await expect
        .poll(() => view.settings.bindings[0]?.providerId)
        .toBe(original[0].providerId);
    }
    await settings
      .getByRole("button", { name: "Model services", exact: true })
      .click();
    const services = settings.locator(".ai-service-list");
    await expect(
      services.getByRole("button", { name: /^DeepSeek/ }),
    ).toHaveCount(installation === "proxy" ? 1 : 0);
    if (installation === "misassigned") {
      await expect(
        settings.getByRole("textbox", { name: "API root", exact: true }),
      ).toHaveCount(0);
    }
    if (installation === "proxy") {
      await services.getByRole("button", { name: /DeepSeek proxy/ }).click();
      await expect(
        settings.getByRole("textbox", { name: "API root", exact: true }),
      ).toHaveValue("https://proxy.example/v1");
    }
  });
}

test("EWA-AC05 checking repaired availability in Settings updates the visible composer", async ({
  page,
}) => {
  await setup(page);
  await hold(page, "available", false);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const initialSettings = page.getByRole("dialog", {
    name: "Settings",
    exact: true,
  });
  await initialSettings
    .getByRole("button", { name: "Agent", exact: true })
    .click();
  await initialSettings
    .getByRole("button", { name: "Check connection", exact: true })
    .click();
  await initialSettings
    .getByRole("button", { name: "Close", exact: true })
    .click();

  await agent(page);
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Open settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await hold(page, "available", true);
  await settings.getByRole("button", { name: "Check connection" }).click();
  await expect(settings.getByText("Connected", { exact: true })).toHaveCount(1);
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await composer(page).fill("Question after repair");
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
  expect(await calls(page, "send")).toHaveLength(0);
});
