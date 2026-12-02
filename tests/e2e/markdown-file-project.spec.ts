import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { zip, zipEntries } from "../fixtures/documents.mjs";

const editor = (page: Page) => page.locator("#markdown-editor");
const fileMenuButton = (page: Page) =>
  page.getByRole("button", { name: "Project", exact: true });
const fileMenu = (page: Page) =>
  page.getByRole("menu", { name: "Project", exact: true });
async function projectAction(page: Page, name: string) {
  await fileMenuButton(page).click();
  await fileMenu(page).getByRole("menuitem", { name, exact: true }).click();
}
async function openExportMenu(page: Page) {
  await projectAction(page, "Export");
  return page.getByRole("menu", { name: "Export", exact: true });
}
const save = (page: Page) => projectAction(page, "Save");
const projectId = (page: Page) =>
  new URL(page.url()).searchParams.get("project");
async function exported(page: Page) {
  const download = page.waitForEvent("download");
  const formats = await openExportMenu(page);
  await formats
    .getByRole("menuitem", { name: "Markdown", exact: true })
    .click();
  const file = await download;
  return readFile((await file.path())!);
}
async function importFile(page: Page, buffer: Buffer, name = "returned.md") {
  const selected = page.waitForEvent("filechooser");
  await projectAction(page, "Import file…");
  await (
    await selected
  ).setFiles({
    name,
    mimeType: name.endsWith(".zip") ? "application/zip" : "text/markdown",
    buffer,
  });
}

async function preferences(page: Page, mode: string, delay?: string) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "General", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Autosave", exact: true })
    .selectOption(mode);
  if (delay)
    await page
      .getByRole("combobox", { name: "Save delay", exact: true })
      .selectOption(delay);
  await page
    .getByRole("dialog", { name: "Settings", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();
}
async function manuscript(page: Page) {
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Manuscript", exact: true })
    .click();
}
async function source(page: Page) {
  await page.locator(".document-menu > summary").click();
  await page
    .locator(".document-menu")
    .getByRole("button", { name: "Edit Markdown source", exact: true })
    .click();
  return page
    .getByRole("dialog")
    .getByRole("textbox", { name: "Markdown source", exact: true });
}
async function closeSource(page: Page) {
  await page
    .getByRole("button", { name: "Close Markdown source", exact: true })
    .click();
}

async function openCommentTools(page: Page) {
  await page.locator(".document-menu > summary").click();
  await page
    .getByRole("button", { name: "Manage comments", exact: true })
    .click();
}
async function closeCommentTools(page: Page) {
  await page
    .getByRole("dialog", { name: "Manage comments", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();
}

test("@web-smoke MAW-AC01–02: restored chrome, panes, visual editing, local history and same-ID reopen", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeFocused();
  const id = projectId(page);
  await preferences(page, "off");
  const raw = Buffer.from(
    "\ufeff# Title\r\n\r\nFirst **bold** paragraph.\r\n\r\n* untouched list\r\n* second item\r\n\r\nFinal paragraph.\r\n",
  );
  await importFile(page, raw);
  await expect(editor(page).locator("h1")).toHaveText("Title");
  const importedId = projectId(page);
  expect(importedId).not.toBe(id);
  expect(await exported(page)).toEqual(raw);
  await expect(page.locator(".workspace-ribbon")).toBeVisible();
  await expect(page.locator(".settings-trigger svg")).toBeVisible();
  await fileMenuButton(page).press("ArrowDown");
  await expect(fileMenu(page).getByRole("menuitem")).toHaveCount(5);
  await expect(
    fileMenu(page).getByRole("menuitem", { name: "New project" }),
  ).toBeFocused();
  const menuBox = await fileMenu(page).boundingBox();
  expect(menuBox!.x).toBeGreaterThanOrEqual(0);
  expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await page.keyboard.press("End");
  await expect(
    fileMenu(page).getByRole("menuitem", { name: "Export" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const formats = page.getByRole("menu", { name: "Export", exact: true });
  await expect(
    formats.getByRole("menuitem", { name: "Markdown" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    formats.getByRole("menuitem", {
      name: "Manuscript and outline exchange ZIP",
    }),
  ).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(formats).toBeHidden();
  await expect(
    fileMenu(page).getByRole("menuitem", { name: "Export" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(fileMenuButton(page)).toBeFocused();
  await expect(fileMenu(page)).toBeHidden();
  await expect(
    page.getByRole("tab", { name: "Library", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "Comments", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "Agent", exact: true }),
  ).toHaveCount(1);
  const contents = page.getByRole("navigation", {
    name: "Contents",
    exact: true,
  });
  await expect(
    contents.getByRole("button", { name: "Title", exact: true }),
  ).toBeVisible();
  const originalEditor = await editor(page).evaluate((node) => {
    (window as any).__mawEditor = node;
    return true;
  });
  expect(originalEditor).toBe(true);
  const leftResize = page.getByRole("separator", {
    name: "Resize navigator",
    exact: true,
  });
  await leftResize.focus();
  await leftResize.press("End");
  await expect(leftResize).toHaveAttribute("aria-valuenow", "360");
  await page
    .getByRole("button", { name: "Close navigator", exact: true })
    .click();
  await expect(contents).toBeHidden();
  await page
    .getByRole("button", { name: "Open navigator", exact: true })
    .click();
  expect(
    await editor(page).evaluate((node) => node === (window as any).__mawEditor),
  ).toBe(true);
  await contents.getByRole("button", { name: "Title", exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await editor(page).locator("p").last().click();
  await editor(page).press("End");
  await editor(page).pressSequentially(" Edited.");
  await fileMenuButton(page).press("ArrowDown");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const expected = raw
    .toString()
    .replace("Final paragraph.", "Final paragraph. Edited.");
  expect((await savedFile(page)).text).toBe(expected);
  await editor(page).press("ControlOrMeta+z");
  await expect(editor(page)).not.toContainText("Edited.");
  await editor(page).press("ControlOrMeta+Shift+z");
  await expect(editor(page)).toContainText("Edited.");
  await page.reload();
  await expect(editor(page)).toContainText("Final paragraph. Edited.");
  expect(projectId(page)).toBe(importedId);
  expect(await exported(page)).toEqual(Buffer.from(expected));
  await expect(
    page.getByRole("separator", { name: "Resize navigator", exact: true }),
  ).toHaveAttribute("aria-valuenow", "360");
  await projectAction(page, "New project");
  await expect(editor(page)).toHaveText("");
  await page.goto(`/?project=${importedId}`);
  await expect(editor(page)).toContainText("Final paragraph. Edited.");
  await page.goto("/");
  await expect(editor(page)).toContainText("Final paragraph. Edited.");
  expect(projectId(page)).toBe(importedId);
  await importFile(page, Buffer.from("unsupported"), "other.txt");
  await expect(
    page.getByRole("alert").filter({ hasText: "Choose one Markdown" }),
  ).toBeVisible();
  expect(projectId(page)).toBe(importedId);
  await page.setViewportSize({ width: 390, height: 700 });
  const narrowFormats = await openExportMenu(page);
  await expect(narrowFormats).toBeVisible();
  const narrowBox = (await narrowFormats.boundingBox())!;
  expect(narrowBox.x).toBeGreaterThanOrEqual(0);
  expect(narrowBox.x + narrowBox.width).toBeLessThanOrEqual(390);
  await page.getByRole("combobox", { name: "Language" }).click();
  await expect(fileMenu(page)).toBeHidden();
});

test("@web-smoke MAW-AC02: source fallback preserves unsupported Markdown bytes and source edits retain untouched mixed endings", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  const raw = Buffer.from(
    "\ufeff# 中文\r\n<!-- untouched -->\r[link](../source.md)\n",
  );
  await importFile(page, raw);
  await expect(page.locator(".source-fallback")).toBeVisible();
  expect(await exported(page)).toEqual(raw);
  const input = await source(page);
  await expect(input).toHaveValue(
    "# 中文\n<!-- untouched -->\n[link](../source.md)\n",
  );
  await closeSource(page);
  await save(page);
  expect(await exported(page)).toEqual(raw);
  await page.reload();
  const edit = page.locator(".source-fallback textarea");
  await expect(edit).toHaveValue(
    "# 中文\n<!-- untouched -->\n[link](../source.md)\n",
  );
  expect(await exported(page)).toEqual(raw);
  await edit.fill("# 中文\n<!-- untouched -->\n[link](../changed.md)\n");
  await save(page);
  expect(await exported(page)).toEqual(
    Buffer.from(raw.toString().replace("source.md", "changed.md")),
  );
  await importFile(page, Buffer.from([0xff, 0xfe]));
  await expect(
    page.getByRole("alert").filter({ hasText: "Choose one UTF-8" }),
  ).toBeVisible();
  expect(await exported(page)).toEqual(
    Buffer.from(raw.toString().replace("source.md", "changed.md")),
  );
});

test("MAW-AC02: structural visual edits do not merge paragraphs across original single-newline boundaries", async ({
  page,
}) => {
  await page.goto("/");
  await importFile(page, Buffer.from("# Title\nbody\n"));
  await editor(page)
    .locator("h1")
    .evaluate((heading) => {
      heading.closest<HTMLElement>("[contenteditable]")!.focus();
      const range = document.createRange();
      range.selectNodeContents(heading);
      range.collapse(false);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
  await editor(page).press("Enter");
  await expect(editor(page).locator("p")).toHaveCount(2);
  await editor(page).pressSequentially("Inserted paragraph");
  await save(page);
  await page.reload();
  await expect(editor(page).locator("p")).toHaveCount(2);
  await expect(editor(page).locator("p").nth(0)).toHaveText(
    "Inserted paragraph",
  );
  await expect(editor(page).locator("p").nth(1)).toHaveText("body");
});

test("MFP-AC03–05: held save and create acknowledgments retain newer typing, IME download settles, invalid reopen stays an error", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  const original = projectId(page);
  await editor(page).fill("captured");
  let release!: () => void;
  let captured!: () => void;
  const seen = new Promise<void>((resolve) => {
    captured = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/markdown-projects/*", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    captured();
    await held;
    await route.fulfill({ response });
  });
  await save(page);
  await seen;
  await editor(page).press("ControlOrMeta+End");
  await editor(page).pressSequentially(" newer");
  const identity = await editor(page).evaluate((element) => {
    (window as any).__markdownEditor = element;
    return document.getSelection()?.anchorOffset;
  });
  release();
  await expect(page.getByTestId("save-status")).toHaveText("Unsaved changes");
  await expect(editor(page)).toHaveText("captured newer");
  expect(
    await editor(page).evaluate(
      (element, selection) =>
        element === (window as any).__markdownEditor &&
        document.getSelection()?.anchorOffset === selection,
      identity,
    ),
  ).toBe(true);
  await page.unroute("**/api/v1/markdown-projects/*");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  let releaseCreate!: () => void;
  let creating!: () => void;
  const createSeen = new Promise<void>((resolve) => {
    creating = resolve;
  });
  const createHeld = new Promise<void>((resolve) => {
    releaseCreate = resolve;
  });
  await page.route("**/api/v1/markdown-projects", async (route) => {
    const response = await route.fetch();
    creating();
    await createHeld;
    await route.fulfill({ response });
  });
  await projectAction(page, "New project");
  await createSeen;
  await editor(page).press("ControlOrMeta+End");
  await editor(page).pressSequentially(" while creating");
  releaseCreate();
  await expect(
    page.getByRole("alert").filter({ hasText: "Newer edits" }),
  ).toBeVisible();
  expect(projectId(page)).toBe(original);
  await expect(editor(page)).toHaveText("captured newer while creating");
  const formats = await openExportMenu(page);
  await editor(page).dispatchEvent("compositionstart");
  const download = page.waitForEvent("download");
  await formats
    .getByRole("menuitem", { name: "Markdown", exact: true })
    .dispatchEvent("click");
  await editor(page).fill("settled IME 中文");
  await editor(page).dispatchEvent("compositionend");
  expect(await readFile((await (await download).path())!)).toEqual(
    Buffer.from("settled IME 中文"),
  );
  await page.unrouteAll();
  await page.goto("/?project=not-a-project");
  await expect(
    page.getByRole("alert").filter({ hasText: "project is incomplete" }),
  ).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  expect(projectId(page)).toBe("not-a-project");
});

test("MFP-AC04: a real stale save retains local text and prevents project switching", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  const id = projectId(page);
  const path = `/api/v1/markdown-projects/${id}`;
  const initial = await (await page.request.get(path)).json();
  const external = await page.request.post(path, {
    data: { text: "external version", revision: initial.revision },
  });
  expect(external.ok()).toBe(true);
  await editor(page).pressSequentially("local draft");
  await save(page);
  await expect(
    page.getByRole("alert").filter({ hasText: "saved document changed" }),
  ).toBeVisible();
  await expect(editor(page)).toHaveText("local draft");
  expect(await exported(page)).toEqual(Buffer.from("local draft"));
  await projectAction(page, "New project");
  await fileMenuButton(page).click();
  await expect(
    fileMenu(page).getByRole("menuitem", {
      name: "New project",
      exact: true,
    }),
  ).toBeEnabled();
  expect(projectId(page)).toBe(id);
  await expect(editor(page)).toHaveText("local draft");
  await editor(page).press("ControlOrMeta+z");
  await expect(editor(page)).not.toHaveText("local draft");
  await editor(page).press("ControlOrMeta+Shift+z");
  await expect(editor(page)).toHaveText("local draft");
  expect((await (await page.request.get(path)).json()).text).toBe(
    "external version",
  );
});

async function mockWriting(
  page: Page,
  reply: (kind: string) => Promise<string> | string,
) {
  const submitted: any[] = [];
  const results: any[] = [];
  await page.route(
    /\/api\/v1\/markdown-projects\/[^/]+\/agent\/sessions\/[^/]+$/,
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const owner = await response.json();
      owner.generations = results
        .filter((entry) => entry.conversationId === owner.id)
        .map(({ conversationId, ...entry }) => entry);
      await route.fulfill({ response, json: owner });
    },
  );
  await page.route("**/api/v1/ai/configuration", (route) =>
    route.fulfill({
      json: { configuration: { fingerprint: "browser-fixture" } },
    }),
  );
  await page.route("**/api/v1/markdown-projects/*/writing", async (route) => {
    const body = route.request().postDataJSON();
    submitted.push(body);
    try {
      const text = await reply(body.kind);
      results.push({
        conversationId: body.conversationId,
        id: body.actionId,
        kind: body.kind,
        instruction: body.brief,
        text,
        status: "completed",
        errorCode: null,
        revision: body.revision,
        outlineRevision: body.outlineRevision ?? null,
        createdAt: Date.now(),
      });
      await route.fulfill({ json: { actionId: body.actionId, text } });
    } catch {
      /* A project switch or navigation can close the requesting page. */
    }
  });
  return submitted;
}
async function openGenerationMenu(page: Page, label = "Add action") {
  if (!(await page.locator(".agent-add-menu").isVisible()))
    await page.getByRole("button", { name: label, exact: true }).click();
}
async function generateFromComposer(page: Page, kind: "outline" | "draft") {
  if (kind === "draft") page.once("dialog", (dialog) => dialog.accept());
  await openGenerationMenu(page);
  await page
    .getByRole("button", {
      name:
        kind === "outline" ? "Generate Outline" : "Write Draft from Outline",
      exact: true,
    })
    .click();
}
async function beginWriting(page: Page) {
  await page
    .getByRole("textbox", { name: "Message to Agent", exact: true })
    .fill("Write a bilingual story");
  await generateFromComposer(page, "outline");
  await expect(
    page.getByRole("textbox", { name: "Editable outline", exact: true }),
  ).toHaveText("OutlineOpening");
}
async function savedFile(page: Page) {
  return page.evaluate(async () => {
    const id = new URL(location.href).searchParams.get("project");
    return (await fetch(`/api/v1/markdown-projects/${id}`)).json();
  });
}

test("@web-smoke WWP-AC10: generated drafts save directly and reopen with both files", async ({
  page,
}) => {
  const submitted = await mockWriting(page, (kind) =>
    kind === "outline"
      ? "# Outline\n\n- Opening"
      : "# Draft\n\nGenerated 中文.",
  );
  await page.goto("/");
  await preferences(page, "off");
  await beginWriting(page);
  await outlineEditor(page).locator("li").click();
  await outlineEditor(page).press("End");
  await outlineEditor(page).pressSequentially(" user ending");
  await generateFromComposer(page, "draft");
  await expect(editor(page)).toHaveText("DraftGenerated 中文.");
  await expect(editor(page).locator("script")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Outline preview", exact: true }),
  ).toHaveCount(0);
  expect(submitted[1].outline).toContain("Opening user ending");
  expect((await savedFile(page)).text).toBe("# Draft\n\nGenerated 中文.");
  await expect(
    page.getByRole("region", { name: "Draft preview", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".agent-turn").last()).toContainText(
    "Saved to manuscript.md",
  );
  await outlineTab(page);
  await page
    .getByRole("button", { name: "Open manuscript", exact: true })
    .click();
  await expect(editor(page)).toBeVisible();
  await page.reload();
  await expect(editor(page)).toHaveText("DraftGenerated 中文.");
  await outlineTab(page);
  await expect(outlineEditor(page)).toContainText("Opening user ending");
  await page
    .getByRole("button", { name: "Open manuscript", exact: true })
    .click();
  await expect(editor(page)).toBeVisible();
  await editor(page).fill("Later saved manuscript edits");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const laterSaved = (await savedFile(page)).text;
  await page.reload();
  await expect(editor(page)).toHaveText("Later saved manuscript edits");
  const result = page.locator(".agent-turn").last();
  await expect(result).not.toContainText("Saved to manuscript.md");
  await result.getByText("Generated result", { exact: true }).click();
  await expect(
    result
      .locator(".markdown-preview")
      .getByRole("heading", { name: "Draft", exact: true }),
  ).toBeVisible();
  await expect(result.locator(".markdown-preview p")).toHaveText(
    "Generated 中文.",
  );
  await result
    .getByRole("button", { name: "Draft preview", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "changed since generation began",
  );
  expect((await savedFile(page)).text).toBe(laterSaved);
});

test("WFW-AC04: repeated clicks dispatch once, typing stays writable, conflicts retain both texts and switched projects ignore late drafts", async ({
  page,
}) => {
  let release!: (value: string) => void;
  let held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const submitted = await mockWriting(page, (kind) =>
    kind === "outline" ? "# Outline\n\n- Opening" : held,
  );
  await page.goto("/");
  await preferences(page, "off");
  await editor(page).fill("Initial manuscript");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await beginWriting(page);
  await manuscript(page);
  await openGenerationMenu(page);
  const generate = page.getByRole("button", {
    name: "Write Draft from Outline",
    exact: true,
  });
  page.once("dialog", (dialog) => dialog.accept());
  await generate.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect.poll(() => submitted.length).toBe(2);
  await expect(editor(page)).toBeEditable();
  await editor(page).fill("Newer local writing during generation");
  release("# Unapplied draft\n\nGenerated text");
  const preview = page.getByRole("region", {
    name: "Draft preview",
    exact: true,
    includeHidden: true,
  });
  await expect(preview).toContainText(
    "The manuscript or outline changed since generation began.",
  );
  await expect(
    preview.getByRole("button", { name: "Use Draft", exact: true }),
  ).toBeDisabled();
  await expect(editor(page)).toHaveText(
    "Newer local writing during generation",
  );
  expect((await savedFile(page)).text).toBe("Initial manuscript");
  await expect(preview).toContainText("Unapplied draft");
  held = new Promise<string>((resolve) => {
    release = resolve;
  });
  await generateFromComposer(page, "draft");
  await expect.poll(() => submitted.length).toBe(3);
  await projectAction(page, "New project");
  await expect(editor(page)).toHaveText("");
  release("# Late draft from previous project");
  await expect(
    page.getByRole("region", { name: "Draft preview", exact: true }),
  ).toHaveCount(0);
  await expect(editor(page)).toHaveText("");
});

test("WFW-AC03–04: in-flight adoption preserves newer input and pauses autosave until an explicit save", async ({
  page,
}) => {
  await mockWriting(page, (kind) =>
    kind === "outline"
      ? "# Outline\n\n- Opening"
      : "# Adopted draft\n\nSaved generation",
  );
  await page.goto("/");
  await editor(page).fill("Initial manuscript");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await preferences(page, "after_delay");
  await preferences(page, "after_delay", "5");
  await beginWriting(page);
  await manuscript(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saved!: () => void;
  const arrived = new Promise<void>((resolve) => {
    saved = resolve;
  });
  await page.route(/\/api\/v1\/markdown-projects\/[^/]+$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    saved();
    await gate;
    await route.fulfill({ response });
  });
  await generateFromComposer(page, "draft");
  await arrived;
  await manuscript(page);
  await editor(page).fill("Newer local keystrokes while adopting");
  release();
  await expect(
    page.getByRole("region", { name: "Draft preview", exact: true }),
  ).toHaveCount(0);
  await expect(editor(page)).toHaveText(
    "Newer local keystrokes while adopting",
  );
  await expect(
    page.locator(".manuscript-main > .markdown-conflict"),
  ).toContainText("autosave is paused");
  await page.waitForTimeout(5500);
  expect((await savedFile(page)).text).toBe(
    "# Adopted draft\n\nSaved generation",
  );
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  expect((await savedFile(page)).text).toBe(
    "Newer local keystrokes while adopting",
  );
});

test("@web-smoke WFW-AC04: model errors use the selected locale and retain the manuscript and outline", async ({
  page,
}) => {
  await mockWriting(page, () => "# Outline\n\n- Opening");
  await page.goto("/");
  await editor(page).fill("Keep my manuscript");
  await beginWriting(page);
  await manuscript(page);
  await page.route("**/api/v1/markdown-projects/*/writing", (route) =>
    route.fulfill({ status: 422, json: { code: "PROVIDER_SERVER_FAILED" } }),
  );
  await page
    .getByRole("combobox", { name: "Language", exact: true })
    .selectOption("zh-CN");
  page.once("dialog", (dialog) => dialog.accept());
  await openGenerationMenu(page, "添加操作");
  await page
    .getByRole("button", { name: "根据大纲写草稿", exact: true })
    .click();
  await expect(
    page.getByText("上游服务返回服务器错误。请稍后重试。", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("#markdown-editor")).toHaveText(
    "Keep my manuscript",
  );
  await expect(page.locator("#markdown-outline-editor")).toHaveText(
    "OutlineOpening",
  );
});

test("WFW-AC03: adoption waits for an in-flight save of exactly the captured text and keeps its valid revision", async ({
  page,
}) => {
  await mockWriting(page, (kind) =>
    kind === "outline"
      ? "# Outline\n\n- Opening"
      : "# Draft after pending save",
  );
  await page.goto("/");
  await preferences(page, "off");
  await editor(page).fill("Saved baseline");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await beginWriting(page);
  await manuscript(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saved!: () => void;
  const arrived = new Promise<void>((resolve) => {
    saved = resolve;
  });
  let writes = 0;
  await page.route(/\/api\/v1\/markdown-projects\/[^/]+$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    const response = await route.fetch();
    if (writes === 1) {
      saved();
      await gate;
    }
    await route.fulfill({ response });
  });
  await editor(page).fill("Captured buffered text");
  await save(page);
  await arrived;
  await generateFromComposer(page, "draft");
  expect(writes).toBe(1);
  release();
  await expect(editor(page)).toHaveText("Draft after pending save");
  expect(writes).toBe(2);
  expect((await savedFile(page)).text).toBe("# Draft after pending save");
});

async function packageFrom(page: Page) {
  const downloaded = page.waitForEvent("download");
  const formats = await openExportMenu(page);
  await formats
    .getByRole("menuitem", { name: /^Manuscript and outline exchange ZIP/ })
    .click();
  return zipEntries(await readFile((await (await downloaded).path())!));
}
async function importPackage(page: Page, bytes: Buffer) {
  await importFile(page, bytes, "returned.zip");
}

test("@web-smoke WFW-AC05–06: byte-preserving package review, guarded apply and independent returned project", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  const raw = Buffer.from("\ufeff# Original 中文\r\nKeep\rline\n");
  await importFile(page, raw);
  await expect(editor(page)).toContainText("Original 中文");
  const id = projectId(page);
  const entries = await packageFrom(page);
  await expect(
    page.getByText("Project ZIP ready for your agent.", { exact: false }),
  ).toBeVisible();
  expect(entries["project/manuscript.md"]).toEqual(raw);
  expect(JSON.parse(entries["project/project.json"]).projectId).toBe(id);
  const returned = "\ufeff# Returned 中文\r\nAdded line\r\n";
  entries["project/manuscript.md"] = Buffer.from(returned);
  await importPackage(page, zip(entries));
  const preview = page.getByRole("region", {
    name: "Review imported changes",
    exact: true,
    includeHidden: true,
  });
  await expect(preview).toContainText("Original 中文");
  await expect(preview).toContainText("Returned 中文");
  expect((await savedFile(page)).text).toBe(raw.toString());
  await preview
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(preview).toHaveCount(0);
  expect(projectId(page)).toBe(id);
  expect(await exported(page)).toEqual(Buffer.from(returned));
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const manuscript = document.getElementById("markdown-editor");
      if (!manuscript) return;
      manuscript.dataset.focusedOnMount = String(
        document.activeElement === manuscript,
      );
      observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await expect(editor(page)).toContainText("Returned 中文");
  expect(await editor(page).getAttribute("data-focused-on-mount")).toBe("true");
  // The exported base is now stale; the unsaved draft must survive a separate save.
  await editor(page).fill("Unsaved current draft");
  await importPackage(page, zip(entries));
  await expect(preview).toContainText("changed since export");
  await expect(
    preview.getByRole("button", { name: "Apply Changes", exact: true }),
  ).toBeDisabled();
  await preview
    .getByRole("button", {
      name: "Save Returned Text as New Project",
      exact: true,
    })
    .click();
  const separate = preview.getByRole("link", {
    name: "Open Saved Project in New Tab",
    exact: true,
  });
  await expect(separate).toBeVisible();
  const forkId = new URL(
    (await separate.getAttribute("href"))!,
  ).searchParams.get("project");
  expect(forkId).not.toBe(id);
  expect(
    (
      await (
        await page.request.get(`/api/v1/markdown-projects/${forkId}`)
      ).json()
    ).text,
  ).toBe(returned);
  await expect(editor(page)).toHaveText("Unsaved current draft");
  expect((await savedFile(page)).text).toBe(returned);
  await preview
    .getByRole("button", { name: "Keep Current Draft", exact: true })
    .click();
  await importPackage(page, Buffer.from("bad ZIP"));
  await expect(
    page.getByRole("alert").filter({ hasText: "valid project ZIP" }),
  ).toBeVisible();
  await expect(editor(page)).toHaveText("Unsaved current draft");
  const wrong = {
    ...entries,
    "project/project.json": JSON.stringify({
      ...JSON.parse(entries["project/project.json"]),
      projectId: crypto.randomUUID(),
    }),
  };
  await importPackage(page, zip(wrong));
  await expect(
    page.getByRole("alert").filter({ hasText: "another project" }),
  ).toBeVisible();
  await expect(editor(page)).toHaveText("Unsaved current draft");
});

test("WFW-AC06: local and stored changes after preview cannot overwrite, unchanged ZIP has no apply", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  const entries = await packageFrom(page);
  const preview = page.getByRole("region", {
    name: "Review imported changes",
    exact: true,
    includeHidden: true,
  });
  await importPackage(page, zip(entries));
  await expect(preview).toContainText("no changes to apply");
  await expect(
    preview.getByRole("button", { name: "Apply Changes", exact: true }),
  ).toHaveCount(0);
  entries["project/manuscript.md"] = Buffer.from("Returned candidate");
  await importPackage(page, zip(entries));
  await manuscript(page);
  await editor(page).fill("Local intervening draft");
  await page
    .getByRole("button", { name: "Review imported changes", exact: true })
    .click();
  await expect(
    preview.getByRole("button", { name: "Apply Changes", exact: true }),
  ).toBeDisabled();
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const fresh = await packageFrom(page);
  fresh["project/manuscript.md"] = Buffer.from("Fresh returned candidate");
  await importPackage(page, zip(fresh));
  const stored = await savedFile(page);
  await page.request.post(`/api/v1/markdown-projects/${projectId(page)}`, {
    data: { revision: stored.revision, text: "External intervening write" },
  });
  await preview
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(preview).toContainText("changed since export");
  await expect(preview).toContainText("Fresh returned candidate");
  await expect(editor(page)).toHaveText("Local intervening draft");
  expect((await savedFile(page)).text).toBe("External intervening write");
});

test("WFW-AC05–06: save-and-download settles IME, and held application keeps newer input", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  await editor(page).fill("Before composition");
  const formats = await openExportMenu(page);
  await editor(page).dispatchEvent("compositionstart");
  const download = page.waitForEvent("download");
  await formats
    .getByRole("menuitem", {
      name: "Manuscript and outline exchange ZIP (save first)",
      exact: true,
    })
    .dispatchEvent("click");
  await editor(page).fill("Settled 中文");
  await editor(page).dispatchEvent("compositionend");
  const entries = zipEntries(await readFile((await (await download).path())!));
  expect(entries["project/manuscript.md"].toString()).toBe("Settled 中文");
  expect(JSON.parse(entries["exchange.json"]).baseRevision).toBe(
    (await savedFile(page)).revision,
  );
  entries["project/manuscript.md"] = Buffer.from("Accepted returned draft");
  await importPackage(page, zip(entries));
  const preview = page.getByRole("region", {
    name: "Review imported changes",
    exact: true,
    includeHidden: true,
  });
  await expect(preview).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived!: () => void;
  const saved = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route(/\/api\/v1\/markdown-projects\/[^/]+$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    arrived();
    await held;
    await route.fulfill({ response });
  });
  await preview
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await saved;
  await manuscript(page);
  await editor(page).fill("Newer input during acceptance");
  release();
  await expect(preview).toHaveCount(1);
  await page
    .getByRole("button", { name: "Review imported changes", exact: true })
    .click();
  await expect(preview).toContainText("Accepted returned draft");
  await expect(
    preview.getByRole("button", { name: "Apply Changes", exact: true }),
  ).toBeDisabled();
  await expect(editor(page)).toHaveText("Newer input during acceptance");
  await expect(
    page.locator(".manuscript-main > .markdown-conflict"),
  ).toContainText("autosave is paused");
  expect((await savedFile(page)).text).toBe("Accepted returned draft");
});

test("MAW-AC02: unsupported visual edits preserve the current manuscript", async ({
  page,
}) => {
  await page.goto("/");
  const manuscriptEditor = editor(page);
  await manuscriptEditor.fill("Keep this paragraph");
  await manuscriptEditor.press("ControlOrMeta+a");
  await manuscriptEditor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "List item\n\nSecond paragraph");
    clipboardData.setData(
      "text/html",
      "<ul><li><p>List item</p><p>Second paragraph</p></li></ul>",
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true }),
    );
  });
  await expect(page.getByRole("alert")).toContainText(
    "This format needs Markdown source",
  );
  await expect(manuscriptEditor).toHaveText("Keep this paragraph");
  await save(page);
  expect((await savedFile(page)).text).toBe("Keep this paragraph");
});

test("MAW-AC02: source projection bounds and adjacency preserve bytes without unsafe visual projection", async () => {
  const { projectSource, sourceFromEditor } =
    await import("../../packages/editor-ui/src/markdown/source-projection");
  const raw = "\ufeff# Title\r\nbody\r\n\r\n* unchanged\r\n* list\r\n";
  const projected = projectSource(raw)!;
  expect(sourceFromEditor(projected, projected.document)).toBe(raw);
  expect(
    sourceFromEditor(projected, {
      type: "doc",
      content: [{ type: "paragraph" }],
    }),
  ).toBe("");
  const document = structuredClone(projected.document);
  document.content!.splice(1, 0, {
    type: "paragraph",
    attrs: { blockId: crypto.randomUUID() },
    content: [{ type: "text", text: "Inserted" }],
  });
  expect(sourceFromEditor(projected, document)).toBe(
    "\ufeff# Title\r\n\r\nInserted\r\n\r\nbody\r\n\r\n* unchanged\r\n* list\r\n",
  );
  expect(projectSource("```js\ncode\n```\n")).toBeNull();
  expect(projectSource("x".repeat(1200000))).toBeNull();
});

async function outlineFile(page: Page) {
  return (
    await page.request.get(
      `/api/v1/markdown-projects/${projectId(page)}/documents/outline`,
    )
  ).json();
}
const outlineEditor = (page: Page) => page.locator("#markdown-outline-editor");
async function outlineTab(page: Page) {
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name: "Outline", exact: true })
    .click();
}

test("@web-smoke MOR-AC01: optional outline, exact bytes, independent saves, reopen and empty outline", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  expect((await outlineFile(page)).revision).toBeNull();
  await editor(page).fill("Manuscript stays independent");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const manuscriptSaved = await savedFile(page);
  const raw = "\ufeff# Saved outline 中文\r\n\r\n* Untouched\r\n";
  const response = await page.request.post(
    `/api/v1/markdown-projects/${projectId(page)}/documents/outline`,
    { data: { revision: null, text: raw } },
  );
  expect(response.ok()).toBe(true);
  await page.reload();
  await outlineTab(page);
  await expect(outlineEditor(page)).toContainText("Saved outline 中文");
  expect(await exported(page)).toEqual(Buffer.from(raw));
  const saved = await outlineFile(page);
  expect(saved.revision).toMatch(/^[a-f0-9]{64}$/);
  await outlineEditor(page).click();
  await outlineEditor(page).press("ControlOrMeta+a");
  await outlineEditor(page).press("Backspace");
  await outlineEditor(page).press("ControlOrMeta+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const empty = await outlineFile(page);
  expect(empty.text).toBe("");
  expect(empty.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(empty.revision).not.toBe(saved.revision);
  expect(await savedFile(page)).toEqual(manuscriptSaved);
  await page.reload();
  await outlineTab(page);
  await expect(outlineEditor(page)).toHaveText("");
  expect((await outlineFile(page)).revision).toBe(empty.revision);
  await manuscript(page);
  expect(await exported(page)).toEqual(Buffer.from(manuscriptSaved.text));
});

test("MOR-AC02: held outline save, active manuscript save and settled IME preserve independent buffers", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("Captured outline");
  let release!: () => void;
  let arrived!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route(
    "**/api/v1/markdown-projects/*/documents/outline",
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      arrived();
      await held;
      await route.fulfill({ response });
    },
  );
  await save(page);
  await seen;
  await outlineEditor(page).dispatchEvent("compositionstart");
  await outlineEditor(page).fill("Captured outline 中文 newer");
  await outlineEditor(page).dispatchEvent("compositionend");
  await manuscript(page);
  await editor(page).fill("Independent active manuscript");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  expect((await savedFile(page)).text).toBe("Independent active manuscript");
  expect((await outlineFile(page)).text).toBe("Captured outline");
  await editor(page).click();
  release();
  await expect(editor(page)).toBeFocused();
  await outlineTab(page);
  await expect(page.getByTestId("save-status")).toHaveText("Unsaved changes");
  await expect(outlineEditor(page)).toHaveText("Captured outline 中文 newer");
  await fileMenuButton(page).click();
  await outlineEditor(page).dispatchEvent("compositionstart");
  await fileMenu(page)
    .getByRole("menuitem", { name: "Save", exact: true })
    .dispatchEvent("click");
  await outlineEditor(page).fill("Settled final 中文");
  await outlineEditor(page).dispatchEvent("compositionend");
  await expect
    .poll(async () => (await outlineFile(page)).text)
    .toBe("Settled final 中文");
  expect((await savedFile(page)).text).toBe("Independent active manuscript");
});

test("MOR-AC02: delayed autosave retains its document across a tab switch", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "after_delay", "5");
  await outlineTab(page);
  await outlineEditor(page).fill("Delayed outline");
  await manuscript(page);
  await editor(page).fill("Independent delayed manuscript");
  await expect
    .poll(async () => (await outlineFile(page)).text, { timeout: 10000 })
    .toBe("Delayed outline");
  await expect
    .poll(async () => (await savedFile(page)).text, { timeout: 10000 })
    .toBe("Independent delayed manuscript");
});

test("MOR-AC03: blank brief, failed outline save prevents dispatch, stale draft remains for review", async ({
  page,
}) => {
  let release!: (text: string) => void;
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const submitted = await mockWriting(page, () => held);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("# Saved outline\n\nUser plan");
  await page.route(
    "**/api/v1/markdown-projects/*/documents/outline",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 409, json: { code: "MARKDOWN_CONFLICT" } })
        : route.continue(),
  );
  await generateFromComposer(page, "draft");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(submitted).toHaveLength(0);
  await expect(outlineEditor(page)).toContainText("User plan");
  await page.unroute("**/api/v1/markdown-projects/*/documents/outline");
  await generateFromComposer(page, "draft");
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0].brief).toBe("");
  expect(submitted[0].outlineRevision).toBe((await outlineFile(page)).revision);
  await outlineEditor(page).fill("Newer outline while generating");
  release("# Earlier draft\n\nKeep for review");
  const preview = page.getByRole("region", {
    name: "Draft preview",
    exact: true,
  });
  await expect(preview).toContainText("changed since generation began");
  await expect(
    preview.getByRole("button", { name: "Use Draft", exact: true }),
  ).toBeDisabled();
  await expect(preview).toContainText("Keep for review");
  expect((await savedFile(page)).text).toBe("");
  await outlineTab(page);
  await expect(outlineEditor(page)).toHaveText(
    "Newer outline while generating",
  );
});

test("MOR-AC03: an outline saved in another browser atomically rejects draft adoption and retains preview", async ({
  page,
}) => {
  let release!: (text: string) => void;
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const submitted = await mockWriting(page, () => held);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("Original outline");
  await generateFromComposer(page, "draft");
  const preview = page.getByRole("region", {
    name: "Draft preview",
    exact: true,
  });
  await expect.poll(() => submitted.length).toBe(1);
  const outline = await outlineFile(page);
  expect(
    (
      await page.request.post(
        `/api/v1/markdown-projects/${projectId(page)}/documents/outline`,
        {
          data: {
            revision: outline.revision,
            text: "Outline changed in another browser",
          },
        },
      )
    ).ok(),
  ).toBe(true);
  release("# Retained draft\n\nEarlier saved outline");
  await expect(preview).toContainText("changed since generation began");
  await expect(
    preview.getByRole("button", { name: "Use Draft", exact: true }),
  ).toBeDisabled();
  await expect(preview).toContainText("Retained draft");
  expect((await savedFile(page)).text).toBe("");
  expect((await outlineFile(page)).text).toBe(
    "Outline changed in another browser",
  );
});

test("MOR-AC01: unavailable outline retains independent manuscript access without becoming an absent outline", async ({
  page,
}) => {
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  await editor(page).fill("Readable manuscript");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await page.route("**/api/v1/markdown-projects/*/documents/outline", (route) =>
    route.fulfill({ status: 422, json: { code: "MARKDOWN_TEXT_INVALID" } }),
  );
  await page.reload();
  await expect(editor(page)).toHaveText("Readable manuscript");
  await editor(page).fill("Manuscript remains writable");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  expect(await exported(page)).toEqual(
    Buffer.from("Manuscript remains writable"),
  );
  await outlineTab(page);
  await expect(outlineEditor(page)).toHaveCount(0);
  await expect(page.locator(".outline-surface")).toContainText(
    "Could not open the saved outline",
  );
  await fileMenuButton(page).click();
  await expect(
    fileMenu(page).getByRole("menuitem", { name: "Save", exact: true }),
  ).toBeDisabled();
});

test("MOR-AC03: regeneration confirms replacement and retains a result if the outline changed", async ({
  page,
}) => {
  let release!: (text: string) => void;
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const submitted = await mockWriting(page, () => held);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("Keep this accepted outline");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await page
    .getByRole("textbox", { name: "Message to Agent", exact: true })
    .fill("Revise the outline");
  await openGenerationMenu(page);
  const regenerate = page.getByRole("button", {
    name: "Generate Outline",
    exact: true,
  });
  page.once("dialog", (dialog) => dialog.dismiss());
  await regenerate.click();
  await expect(
    page.getByRole("textbox", { name: "Message to Agent", exact: true }),
  ).toHaveValue("Revise the outline");
  expect(submitted).toHaveLength(0);
  page.once("dialog", (dialog) => dialog.accept());
  await generateFromComposer(page, "outline");
  await expect.poll(() => submitted.length).toBe(1);
  await outlineEditor(page).fill("Newer local outline");
  release("# Proposed earlier outline");
  const retained = page.getByText("Generated result", {
    exact: true,
  });
  await retained.click();
  await expect(
    page.locator(".agent-turn").getByRole("heading", {
      name: "Proposed earlier outline",
      exact: true,
    }),
  ).toBeVisible();
  expect((await outlineFile(page)).text).toBe("Keep this accepted outline");
  await expect(outlineEditor(page)).toHaveText("Newer local outline");
});

async function selectBlocks(
  target: ReturnType<typeof editor>,
  selector: string,
  first: number,
  last: number,
) {
  await target.evaluate(
    (node, { selector, first, last }) => {
      const blocks = node.querySelectorAll(selector);
      const range = document.createRange();
      range.setStart(blocks[first]!, 0);
      range.setEnd(blocks[last]!, blocks[last]!.childNodes.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      (node as HTMLElement).focus();
      document.dispatchEvent(new Event("selectionchange"));
    },
    { selector, first, last },
  );
}
async function annotationsFile(page: Page, kind = "outline") {
  return (
    await page.request.get(
      `/api/v1/markdown-projects/${projectId(page)}/documents/${kind}/annotations`,
    )
  ).json();
}

test("@web-smoke MOR-AC04: shared block locks survive reload, guard source and visual edits, preserve unlocked list siblings", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  await editor(page).fill("Protected manuscript paragraph");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await editor(page).locator("p").click();
  await page
    .locator(".markdown-editor-shell")
    .filter({ has: editor(page) })
    .getByRole("button", { name: "Lock block", exact: true })
    .click();
  await expect
    .poll(async () => (await annotationsFile(page, "manuscript")).locks.length)
    .toBe(1);
  const raw =
    "\ufeff# Plan 中文\r\n\r\n* first **locked**\r\n* second locked\r\n* editable sibling\r\n";
  await page.request.post(
    `/api/v1/markdown-projects/${projectId(page)}/documents/outline`,
    { data: { revision: null, text: raw } },
  );
  await page.reload();
  await outlineTab(page);
  await expect(outlineEditor(page)).toContainText("Plan 中文");
  await selectBlocks(outlineEditor(page), "h1, li", 0, 2);
  await openCommentTools(page);
  await page
    .locator(".markdown-review")
    .getByRole("button", { name: "Lock selected blocks", exact: true })
    .click();
  await expect
    .poll(async () => (await annotationsFile(page)).locks[0]?.anchors.length)
    .toBe(3);
  await page.reload();
  await outlineTab(page);
  await expect(
    page.locator(".outline-surface .markdown-lock-marker"),
  ).toHaveCount(3);
  await expect
    .poll(async () =>
      page
        .locator(".outline-surface .markdown-lock-marker")
        .evaluateAll(
          (nodes) =>
            new Set(
              nodes.map(
                (node) => (node as HTMLElement).parentElement!.style.top,
              ),
            ).size,
        ),
    )
    .toBe(3);
  await outlineEditor(page).locator("li").last().click();
  await outlineEditor(page).press("End");
  await outlineEditor(page).pressSequentially(" edited");
  await save(page);
  await expect
    .poll(async () => (await outlineFile(page)).text)
    .toBe(raw.replace("* editable sibling", "- editable sibling edited"));
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await selectBlocks(outlineEditor(page), "li p", 0, 0);
  await page.keyboard.type(" forbidden");
  await expect(outlineEditor(page)).not.toContainText("forbidden");
  const input = await source(page);
  await input.fill("Deleted protected source");
  await expect(input).not.toHaveValue("Deleted protected source");
  await closeSource(page);
  await manuscript(page);
  await expect(
    page.locator(".document-layout .markdown-lock-marker"),
  ).toHaveCount(1);
  await editor(page).fill("forbidden manuscript rewrite");
  await expect(editor(page)).toHaveText("Protected manuscript paragraph");
});

test("@web-smoke MOR-AC04–05: a generated outline with unsupported syntax is editable, lockable, and commentable", async ({
  page,
}) => {
  const raw =
    "\ufeff# 大纲\r\n\r\n> source-only quote\r\n\r\n- 中文目标\r\n- Unlocked\r\n";
  await mockWriting(page, () => raw);
  await page.goto("/");
  await preferences(page, "off");
  await page.getByRole("textbox", { name: "Message to Agent" }).fill("Write");
  await generateFromComposer(page, "outline");
  const fallback = page.locator(".outline-surface .source-fallback");
  const input = fallback.getByRole("textbox", { name: "Editable outline" });
  const visible = "# 大纲\n\n> source-only quote\n\n- 中文目标\n- Unlocked\n";
  await expect(input).toHaveValue(visible);
  expect((await outlineFile(page)).text).toBe(raw);
  async function selectText(field: typeof input, quote: string) {
    await field.focus();
    await field.evaluate((node: HTMLTextAreaElement, text) => {
      const start = node.value.indexOf(text);
      node.setSelectionRange(start, start + text.length);
      document.dispatchEvent(new Event("selectionchange"));
    }, quote);
  }
  await selectText(input, "中文目标");
  await fallback.getByRole("button", { name: "Lock selected blocks" }).click();
  await expect(
    fallback.getByRole("button", { name: "Unlock", exact: true }),
  ).toBeVisible();
  expect((await annotationsFile(page)).locks[0].anchors[0].quote).toBe(
    "- 中文目标",
  );
  await fallback.getByRole("button", { name: "Comment on selection" }).click();
  await page.locator("#markdown-comment-composer").fill("Clarify");
  await page
    .locator(".markdown-review")
    .getByRole("button", { name: "Comment on selection" })
    .click();
  await expect(page.locator(".markdown-comment")).toContainText("Clarify");
  expect((await annotationsFile(page)).comments[0].anchor.quote).toBe(
    "中文目标",
  );
  await closeCommentTools(page);
  await input.fill(visible.replace("中文目标", "Blocked"));
  await expect(input).toHaveValue(visible);
  const updated = visible
    .replace(
      "> source-only quote",
      "> source-only quote\n\nExtra paragraph before the locked block",
    )
    .replace("Unlocked", "Edited");
  await input.fill(updated);
  await selectText(input, "中文目标");
  await expect(
    fallback.getByRole("button", { name: "Unlock", exact: true }),
  ).toBeEnabled();
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  expect((await outlineFile(page)).text).toBe(
    `\ufeff${updated.replaceAll("\n", "\r\n")}`,
  );
  const modalSource = await source(page);
  await modalSource.fill(updated.replace("> source-only quote\n\n", ""));
  await selectText(modalSource, "Edited");
  await page
    .getByRole("dialog", { name: "Markdown source" })
    .getByRole("button", { name: "Comment on selection" })
    .click();
  await page.locator("#markdown-comment-composer").fill("Keep this word");
  await page
    .locator(".markdown-review")
    .getByRole("button", { name: "Comment on selection" })
    .click();
  await expect(page.locator(".markdown-comment").last()).toContainText(
    "Keep this word",
  );
  expect((await annotationsFile(page)).comments[1].anchor.quote).toBe("Edited");
});

test("MOR-AC01: the copy icon copies unsaved Markdown from the current document", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await preferences(page, "off");
  await importFile(page, Buffer.from("# 文稿\n\n[原始链接](./notes.md)\n"));
  const manuscriptSource = page.locator(
    ".document-layout .source-fallback textarea",
  );
  await expect(manuscriptSource).toBeVisible();
  await manuscriptSource.fill("# 文稿\n\n[尚未保存](./notes.md)\n");
  const copy = page.getByRole("button", { name: "Copy Markdown", exact: true });
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await copy.click();
  await expect.poll(clipboard).toBe("# 文稿\n\n[尚未保存](./notes.md)\n");
  expect((await savedFile(page)).text).toContain("[原始链接]");
  await outlineTab(page);
  await outlineEditor(page).fill("未保存的大纲");
  await copy.click();
  await expect.poll(clipboard).toBe("未保存的大纲");
  expect((await outlineFile(page)).revision).toBeNull();
});

test("@web-smoke MOR-AC05: multi-block comments follow outline, survive edits and keep detached quote for resolution", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  const raw =
    "# Comment span\n\n- First target\n- Second target\n\nUnrelated tail";
  await page.request.post(
    `/api/v1/markdown-projects/${projectId(page)}/documents/outline`,
    { data: { revision: null, text: raw } },
  );
  await page.reload();
  await outlineTab(page);
  await expect(outlineEditor(page)).toContainText("Comment span");
  await selectBlocks(outlineEditor(page), "h1, li", 0, 2);
  await page
    .getByRole("toolbar", { name: "Selection actions" })
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  const inlineNote = page.getByRole("dialog", {
    name: "Comments and locks",
    exact: true,
  });
  await expect(inlineNote.getByRole("textbox")).toBeFocused();
  await inlineNote.getByRole("textbox").fill("Clarify these beats");
  await inlineNote.getByRole("button", { name: "Save", exact: true }).click();
  await openCommentTools(page);
  await expect(page.locator(".markdown-comment")).toContainText(
    "Clarify these beats",
  );
  const state = await annotationsFile(page);
  expect(state.comments[0].anchor.quote).toBe(
    "# Comment span\n\n- First target\n- Second target",
  );
  await closeCommentTools(page);
  await manuscript(page);
  await openCommentTools(page);
  await expect(page.locator(".markdown-comment")).toHaveCount(0);
  await page.reload();
  await outlineTab(page);
  await openCommentTools(page);
  await expect(page.locator(".markdown-comment")).toContainText(
    "Clarify these beats",
  );
  await closeCommentTools(page);
  await outlineEditor(page).locator("p").last().click();
  await outlineEditor(page).press("End");
  await outlineEditor(page).pressSequentially(" changed");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await openCommentTools(page);
  await page
    .locator(".markdown-comment")
    .getByRole("button", { name: "Show anchor", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("textbox")).toHaveValue(
    raw + " changed",
  );
  await closeSource(page);
  const input = await source(page);
  await input.fill("Only unrelated tail remains");
  await closeSource(page);
  await save(page);
  await openCommentTools(page);
  await expect(page.locator(".markdown-comment")).toContainText(
    "Anchor needs repositioning",
  );
  await expect(page.locator(".markdown-comment blockquote")).toHaveText(
    "# Comment span\n\n- First target\n- Second target",
  );
  await page.reload();
  await outlineTab(page);
  await openCommentTools(page);
  await page
    .locator(".markdown-comment")
    .getByRole("button", { name: "Resolve", exact: true })
    .click();
  await expect(page.locator(".markdown-comment")).toHaveAttribute(
    "data-comment-status",
    "resolved",
  );
});

test("@web-smoke MOR-AC06: comment proposal previews only its scope and a hidden live lock blocks adoption", async ({
  page,
}) => {
  await mockWriting(page, () => "unused");
  await page.goto("/");
  await preferences(page, "off");
  const raw = "# Scope\n\nTarget paragraph 中文\n\nUntouched tail";
  await page.request.post(
    `/api/v1/markdown-projects/${projectId(page)}/documents/outline`,
    { data: { revision: null, text: raw } },
  );
  await page.reload();
  await outlineTab(page);
  await expect(outlineEditor(page)).toContainText("Target paragraph 中文");
  await selectBlocks(outlineEditor(page), "p", 0, 0);
  await page
    .getByRole("toolbar", { name: "Selection actions" })
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  const inlineNote = page.getByRole("dialog", {
    name: "Comments and locks",
    exact: true,
  });
  await inlineNote.getByRole("textbox").fill("Improve this paragraph");
  await inlineNote.getByRole("button", { name: "Save", exact: true }).click();
  await openCommentTools(page);
  await expect(page.locator(".markdown-comment")).toContainText(
    "Improve this paragraph",
  );
  const before = await outlineFile(page);
  const comment = (await annotationsFile(page)).comments[0];
  let calls = 0;
  const actionIds: string[] = [];
  await page.route(
    "**/api/v1/markdown-projects/*/documents/outline/scoped",
    (route) => {
      calls++;
      const body = route.request().postDataJSON();
      actionIds.push(body.actionId);
      if (calls === 1) return route.abort("failed");
      return route.fulfill({
        json: {
          actionId: body.actionId,
          text: "Revised selected paragraph",
          range: {
            start: comment.anchor.resolvedStart,
            end: comment.anchor.resolvedEnd,
          },
          fingerprint: createHash("sha256")
            .update(comment.anchor.quote)
            .digest("hex"),
        },
      });
    },
  );
  await page
    .locator(".markdown-comment")
    .getByRole("button", { name: "Propose AI revision", exact: true })
    .click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page
    .locator(".markdown-comment")
    .getByRole("button", { name: "Propose AI revision", exact: true })
    .click();
  const preview = page.getByRole("region", {
    name: "Selected scope preview",
    exact: true,
  });
  await expect(preview).toContainText("Revised selected paragraph");
  expect(await outlineFile(page)).toEqual(before);
  expect(calls).toBe(2);
  expect(actionIds[0]).toBe(actionIds[1]);
  const annotationPath = `/api/v1/markdown-projects/${projectId(page)}/documents/outline/annotations`;
  const locked = await (
    await page.request.post(annotationPath, {
      data: {
        action: "lock",
        revision: before.revision,
        ranges: [
          {
            start: comment.anchor.resolvedStart,
            end: comment.anchor.resolvedEnd,
          },
        ],
      },
    })
  ).json();
  await preview
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(
    page.locator('[data-error-code="MARKDOWN_LOCKED"]'),
  ).toContainText("Unlock protected blocks");
  await expect(preview).toContainText("Revised selected paragraph");
  expect(await outlineFile(page)).toEqual(before);
  await page.request.post(annotationPath, {
    data: { action: "unlock", id: locked.locks[0].id },
  });
  await preview
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect
    .poll(async () => (await outlineFile(page)).text)
    .toBe(raw.replace("Target paragraph 中文", "Revised selected paragraph"));
  await expect(outlineEditor(page)).toContainText("Revised selected paragraph");
});

test("MOR-AC07: export flushes both captured buffers through an outstanding save", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("Earlier outline");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived!: () => void;
  const pending = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  let first = true;
  await page.route(/\/documents\/outline$/, async (route) => {
    if (route.request().method() !== "POST" || !first) return route.continue();
    first = false;
    const response = await route.fetch();
    arrived();
    await held;
    await route.fulfill({ response });
  });
  await save(page);
  await pending;
  await outlineEditor(page).fill("Captured outline 中文");
  await manuscript(page);
  await editor(page).fill("Captured manuscript");
  const formats = await openExportMenu(page);
  const downloaded = page.waitForEvent("download");
  await formats
    .getByRole("menuitem", { name: /^Manuscript and outline exchange ZIP/ })
    .click();
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  expect((await outlineFile(page)).text).toBe("Earlier outline");
  release();
  const entries = zipEntries(
    await readFile((await (await downloaded).path())!),
  );
  expect(entries["project/outline.md"].toString()).toBe(
    "Captured outline 中文",
  );
  expect(entries["project/manuscript.md"].toString()).toBe(
    "Captured manuscript",
  );
  expect(JSON.parse(entries["exchange.json"]).outlineBaseRevision).toBe(
    (await outlineFile(page)).revision,
  );
  await expect(editor(page)).toHaveText("Captured manuscript");
  await outlineTab(page);
  await expect(outlineEditor(page)).toHaveText("Captured outline 中文");
});

test("@web-smoke MOR-AC07–08: independent document review, separate confirmations and live locks", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  await editor(page).fill("Original manuscript");
  await outlineTab(page);
  await outlineEditor(page).fill("Original outline");
  const entries = await packageFrom(page);
  entries["project/outline.md"] = Buffer.from("Returned outline");
  await manuscript(page);
  await editor(page).fill("Local manuscript draft");
  const exportedManuscript = await savedFile(page);
  await page.request.post(`/api/v1/markdown-projects/${projectId(page)}`, {
    data: {
      revision: exportedManuscript.revision,
      text: "Stored concurrent manuscript",
    },
  });
  await importPackage(page, zip(entries));
  const preview = page.getByRole("region", {
    name: "Review imported changes",
    exact: true,
  });
  const outlineReview = preview.getByRole("region", {
    name: "Outline",
    exact: true,
  });
  await expect(
    preview.getByRole("region", { name: "Manuscript", exact: true }),
  ).toHaveCount(0);
  await outlineReview
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(outlineEditor(page)).toBeVisible();
  expect((await outlineFile(page)).text).toBe("Returned outline");
  expect((await savedFile(page)).text).toBe("Stored concurrent manuscript");
  await manuscript(page);
  await expect(editor(page)).toHaveText("Local manuscript draft");
  // Reopen the stored snapshots for two independently confirmed returns.
  await page.reload();
  const both = await packageFrom(page);
  both["project/manuscript.md"] = Buffer.from("Returned manuscript");
  both["project/outline.md"] = Buffer.from("Second returned outline");
  both["project/locks.json"] = Buffer.from('{"locks":["untrusted"]}');
  both["project/comments.json"] = Buffer.from('{"comments":["untrusted"]}');
  await importPackage(page, zip(both));
  await preview
    .getByRole("region", { name: "Outline", exact: true })
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(
    preview.getByRole("region", { name: "Outline", exact: true }),
  ).toHaveCount(0);
  await expect(preview).toBeVisible();
  expect((await outlineFile(page)).text).toBe("Second returned outline");
  expect((await savedFile(page)).text).toBe("Stored concurrent manuscript");
  await preview
    .getByRole("region", { name: "Manuscript", exact: true })
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(preview).toHaveCount(0);
  expect((await savedFile(page)).text).toBe("Returned manuscript");
  expect((await annotationsFile(page, "manuscript")).locks).toEqual([]);
  expect((await annotationsFile(page)).comments).toEqual([]);
  // A lock added after preview blocks only its document and keeps both candidates.
  const locked = await packageFrom(page);
  locked["project/manuscript.md"] = Buffer.from("Blocked return");
  locked["project/outline.md"] = Buffer.from("Independent third outline");
  await importPackage(page, zip(locked));
  const manuscriptSnapshot = await savedFile(page);
  const lock = await page.request.post(
    `/api/v1/markdown-projects/${projectId(page)}/documents/manuscript/annotations`,
    {
      data: {
        action: "lock",
        revision: manuscriptSnapshot.revision,
        ranges: [{ start: 0, end: Buffer.byteLength(manuscriptSnapshot.text) }],
      },
    },
  );
  expect(lock.ok()).toBe(true);
  const manuscriptReview = preview.getByRole("region", {
    name: "Manuscript",
    exact: true,
  });
  await manuscriptReview
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(manuscriptReview).toContainText("locked");
  await expect(manuscriptReview).toContainText("Blocked return");
  await preview
    .getByRole("region", { name: "Outline", exact: true })
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(
    preview.getByRole("region", { name: "Outline", exact: true }),
  ).toHaveCount(0);
  expect((await outlineFile(page)).text).toBe("Independent third outline");
  expect((await savedFile(page)).text).toBe("Returned manuscript");
  await expect(
    manuscriptReview.getByRole("button", {
      name: "Apply Changes",
      exact: true,
    }),
  ).toBeDisabled();
});

test("MOR-AC07: export aborts on a failed save or intervening edit and retains both buffers", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  await editor(page).fill("Retained manuscript");
  await outlineTab(page);
  await outlineEditor(page).fill("Retained outline");
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.route(/\/documents\/outline$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fulfill({ status: 409, json: { code: "MARKDOWN_CONFLICT" } });
  });
  let formats = await openExportMenu(page);
  await formats
    .getByRole("menuitem", { name: /^Manuscript and outline exchange ZIP/ })
    .click();
  await expect(
    page.locator('[data-error-code="MARKDOWN_CONFLICT"]'),
  ).toBeVisible();
  expect(downloads).toBe(0);
  await expect(outlineEditor(page)).toHaveText("Retained outline");
  await manuscript(page);
  await expect(editor(page)).toHaveText("Retained manuscript");
  await page.unroute(/\/documents\/outline$/);
  await editor(page).fill("Captured before wait");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived!: () => void;
  const pending = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route(/\/api\/v1\/markdown-projects\/[^/]+$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    arrived();
    await held;
    await route.fulfill({ response });
  });
  formats = await openExportMenu(page);
  await formats
    .getByRole("menuitem", { name: /^Manuscript and outline exchange ZIP/ })
    .click();
  await pending;
  await outlineTab(page);
  await outlineEditor(page).fill("Newer outline while exporting");
  release();
  await expect(
    page.locator('[data-error-code="MARKDOWN_EXCHANGE_EXPORT_CHANGED"]'),
  ).toBeVisible();
  await expect(outlineEditor(page)).toHaveText("Newer outline while exporting");
  await manuscript(page);
  await expect(editor(page)).toHaveText("Captured before wait");
  expect(downloads).toBe(0);
});

test("@web-smoke MOR-AC09: null outline base adds a saved empty file and legacy return preserves it", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  const entries = await packageFrom(page);
  expect(JSON.parse(entries["exchange.json"]).outlineBaseRevision).toBeNull();
  expect(entries["project/outline.md"]).toBeUndefined();
  expect((await outlineFile(page)).revision).toBeNull();
  entries["project/outline.md"] = Buffer.from("");
  await importPackage(page, zip(entries));
  const preview = page.getByRole("region", {
    name: "Review imported changes",
    exact: true,
  });
  await preview
    .getByRole("region", { name: "Outline", exact: true })
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(outlineEditor(page)).toBeVisible();
  const empty = await outlineFile(page);
  expect(empty.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(empty.text).toBe("");
  const legacy = {
    "exchange.json": Buffer.from(
      JSON.stringify({
        baseRevision: JSON.parse(entries["exchange.json"]).baseRevision,
      }),
    ),
    "project/project.json": entries["project/project.json"],
    "project/manuscript.md": Buffer.from("Legacy manuscript return"),
  };
  await importPackage(page, zip(legacy));
  await expect(
    preview.getByRole("region", { name: "Outline", exact: true }),
  ).toHaveCount(0);
  await preview
    .getByRole("region", { name: "Manuscript", exact: true })
    .getByRole("button", { name: "Apply Changes", exact: true })
    .click();
  await expect(preview).toHaveCount(0);
  expect((await savedFile(page)).text).toBe("Legacy manuscript return");
  expect(await outlineFile(page)).toEqual(empty);
});

for (const width of [1280, 960]) {
  test(`AWR-AC01–02/12: shared canvas and inline review at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    const raw =
      "\ufeff# 城市之声 · City voices\r\n\r\n---\r\n\r\nA **quiet** opening.\r\n\r\n* 街道清晨\r\n  * *Nested* detail\r\n\r\nReview this passage 中文.\r\n";
    await mockWriting(page, () => raw);
    await page.goto("/");
    await preferences(page, "off");
    if (width === 960)
      await page
        .getByRole("button", { name: "Open assistant", exact: true })
        .click();
    await page
      .getByRole("textbox", { name: "Message to Agent" })
      .fill("Write a bilingual outline");
    await generateFromComposer(page, "outline");
    const outline = outlineEditor(page);
    if (width === 960)
      await page
        .getByRole("button", { name: "Close assistant", exact: true })
        .click();
    await expect(outline.locator("hr")).toBeVisible();
    await expect(outline.locator("li li em")).toHaveText("Nested");
    const canvas = page.locator(".outline-surface .markdown-editor-shell");
    const firstLock = canvas.locator(".markdown-block-controls button").first();
    const before = await outline.locator("h1").boundingBox();
    await firstLock.focus();
    await expect(firstLock).toBeFocused();
    await firstLock.press("Enter");
    await expect(outline.locator("h1")).toHaveClass(/markdown-locked-block/);
    const after = await outline.locator("h1").boundingBox();
    expect(after?.x).toBe(before?.x);
    expect(after?.width).toBe(before?.width);
    const paragraph = outline.locator(":scope > p").last();
    await paragraph.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    const toolbar = page.getByRole("toolbar", { name: "Selection actions" });
    await expect(toolbar.getByRole("button")).toHaveCount(2);
    await expect(
      toolbar.getByRole("button", { name: "Ask", exact: true }),
    ).toBeVisible();
    const passageBefore = await paragraph.boundingBox();
    await toolbar.getByRole("button", { name: "Comment", exact: true }).click();
    const popover = page.getByRole("dialog", {
      name: "Comments and locks",
      exact: true,
    });
    await expect(popover.getByRole("textbox")).toBeFocused();
    await popover
      .getByRole("textbox")
      .fill("补充现场细节 · Add a concrete detail.");
    await popover.getByRole("button", { name: "Save", exact: true }).click();
    await expect(popover).toBeHidden();
    await expect(outline).toBeFocused();
    expect((await paragraph.boundingBox())?.y).toBe(passageBefore?.y);
    await expect(outline.locator(".markdown-comment-highlight")).toHaveText(
      "Review this passage 中文.",
    );
    const noteId = (await annotationsFile(page)).comments[0].id;
    await outline.locator(".markdown-comment-marker").click();
    await expect(popover.getByRole("textbox")).toHaveValue(
      "补充现场细节 · Add a concrete detail.",
    );
    await popover.getByRole("textbox").fill("Revised instruction 中文");
    await popover.getByRole("button", { name: "Save", exact: true }).click();
    expect((await annotationsFile(page)).comments[0].id).toBe(noteId);
    await page.reload();
    await page
      .locator(".writing-view-switch")
      .getByRole("button", { name: "Outline", exact: true })
      .click();
    if (width === 1280) {
      const heading = page
        .getByRole("navigation", { name: "Contents", exact: true })
        .getByRole("button", { name: "城市之声 · City voices", exact: true });
      await expect(heading).toBeVisible();
      await heading.click();
      await expect(outline).toBeFocused();
    }
    await outline.locator(".markdown-comment-marker").click();
    await expect(popover.getByRole("textbox")).toHaveValue(
      "Revised instruction 中文",
    );
    await page.screenshot({
      path: `.artifacts/awr-phase-1-outline-${width}.png`,
    });
    await popover.getByRole("textbox").press("Escape");
    await expect(outline).toBeFocused();
    await paragraph.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Edited.");
    await save(page);
    expect((await outlineFile(page)).text).toBe(
      raw.replace(
        "Review this passage 中文.",
        "Review this passage 中文. Edited.",
      ),
    );
    await paragraph.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await toolbar.getByRole("button", { name: "Ask", exact: true }).click();
    const question = page.getByRole("dialog", {
      name: "Question",
      exact: true,
    });
    await expect(question.getByRole("textbox")).toBeFocused();
    await question.getByRole("textbox").fill("What supports this passage?");
    await question.getByRole("button", { name: "Save", exact: true }).click();
    await expect(outline).toBeFocused();
    expect(
      (await annotationsFile(page)).comments.filter((c: any) => c.question),
    ).toHaveLength(1);
    await manuscript(page);
    await editor(page).fill("Manuscript block 中文");
    const manuscriptLock = page
      .locator(".document-layout .markdown-block-controls button")
      .first();
    await manuscriptLock.focus();
    await manuscriptLock.press("Enter");
    await expect(editor(page).locator("p").first()).toHaveClass(
      /markdown-locked-block/,
    );
    const manuscriptWidth = await editor(page).boundingBox();
    await page
      .locator(".writing-view-switch")
      .getByRole("button", { name: "Outline", exact: true })
      .click();
    expect((await outline.boundingBox())?.width).toBe(manuscriptWidth?.width);
    await outline.locator(".markdown-comment-marker").first().click();
    await popover.getByRole("button", { name: "Resolve", exact: true }).click();
    await expect(outline.locator(".markdown-comment-marker")).toHaveCount(1);
    expect((await annotationsFile(page)).comments[0].status).toBe("resolved");
  });
}

test("AWR-AC02: inline comment saves preserve newer drafts, note ownership and IME input", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  await editor(page).fill("A passage to review.");
  async function comment() {
    await editor(page)
      .locator(":scope > p")
      .first()
      .click({ position: { x: 8, y: 8 } });
    await page.keyboard.press("ControlOrMeta+Home");
    for (let index = 0; index < "A passage to review.".length; index++)
      await page.keyboard.press("Shift+ArrowRight");
    await page
      .getByRole("toolbar", { name: "Selection actions" })
      .getByRole("button", { name: "Comment", exact: true })
      .click();
  }
  const popover = page.getByRole("dialog", {
    name: "Comments and locks",
    exact: true,
  });
  let release: () => void = () => {};
  let held: Promise<void> = Promise.resolve();
  let pending = false;
  await page.route(/\/documents\/manuscript\/annotations$/, async (route) => {
    if (
      route.request().method() === "POST" &&
      ["comment", "edit"].includes(route.request().postDataJSON().action)
    ) {
      pending = true;
      await held;
    }
    await route.continue();
  });
  const hold = () => {
    pending = false;
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  await comment();
  await popover.getByRole("textbox").fill("Initial note");
  hold();
  await popover.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => pending).toBe(true);
  await popover.getByRole("textbox").fill("Newer draft while saving");
  release();
  await expect(
    popover.getByRole("button", { name: "Save", exact: true }),
  ).toBeEnabled();
  await expect(popover.getByRole("textbox")).toHaveValue(
    "Newer draft while saving",
  );
  await popover.getByRole("button", { name: "Save", exact: true }).click();
  await expect(popover).toBeHidden();
  expect((await annotationsFile(page, "manuscript")).comments).toHaveLength(1);
  await editor(page).locator(".markdown-comment-marker").click();
  await popover.getByRole("textbox").fill("Delayed old note");
  hold();
  await popover.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => pending).toBe(true);
  await popover.getByRole("textbox").press("Escape");
  await comment();
  await popover.getByRole("textbox").fill("Newly opened note");
  release();
  await expect(
    popover.getByRole("button", { name: "Save", exact: true }),
  ).toBeEnabled();
  await expect(popover.getByRole("textbox")).toBeFocused();
  await expect(popover.getByRole("textbox")).toHaveValue("Newly opened note");
  await popover.getByRole("textbox").dispatchEvent("compositionstart");
  await popover.getByRole("button", { name: "Save", exact: true }).click();
  await popover.getByRole("textbox").fill("最终批注 · Final IME note");
  await popover.getByRole("textbox").dispatchEvent("compositionend");
  await expect(popover).toBeHidden();
  const comments = (await annotationsFile(page, "manuscript")).comments;
  expect(comments).toHaveLength(2);
  expect(comments[0].text).toBe("Delayed old note");
  expect(comments[1].text).toBe("最终批注 · Final IME note");
  await editor(page).locator(".markdown-comment-marker").first().click();
  await popover.getByRole("textbox").dispatchEvent("compositionstart");
  await popover.getByRole("button", { name: "Resolve", exact: true }).click();
  expect((await annotationsFile(page, "manuscript")).comments[0].status).toBe(
    "open",
  );
  await popover.getByRole("textbox").dispatchEvent("compositionend");
  await expect(popover).toBeHidden();
  expect((await annotationsFile(page, "manuscript")).comments[0].status).toBe(
    "resolved",
  );
});

test("MAI-AC01–03: block gestures, subtree delete/undo, legacy unlock and real mouse comments survive narrow scrolling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });
  await page.goto("/");
  await preferences(page, "off");
  const raw =
    "# 中文标题\n\n第一段 **保留**。\n\n- 父项\n  - 子项\n    - 孙项\n- 兄弟\n\n最后一段中文。\n\n" +
    Array.from({ length: 12 }, (_, i) => `后续段落 ${i}。`).join("\n\n");
  await importFile(page, Buffer.from(raw));
  const canvas = page.locator(".document-layout .markdown-editor-shell");
  const handles = canvas.locator(".markdown-block-controls button");
  await handles.nth(3).click({ force: true, modifiers: ["ControlOrMeta"] });
  await handles.nth(3).press("ArrowDown");
  await page
    .getByRole("menuitem", { name: "Lock blocks (1)", exact: true })
    .click();
  await expect(editor(page).locator("li").nth(1)).toHaveClass(
    /markdown-locked-block/,
  );
  await expect(editor(page).locator("li").first()).not.toHaveClass(
    /markdown-locked-block/,
  );
  await handles.nth(2).click({ force: true, modifiers: ["ControlOrMeta"] });
  await handles.nth(2).press("Delete");
  await expect(editor(page).locator("li")).toHaveCount(4);
  await handles.nth(3).click({ force: true, modifiers: ["ControlOrMeta"] });
  await handles.nth(3).press("ArrowDown");
  await page
    .getByRole("menuitem", { name: "Unlock blocks (1)", exact: true })
    .click();
  await expect(editor(page).locator("li").nth(1)).not.toHaveClass(
    /markdown-locked-block/,
  );
  // A right click on another gutter must not turn a distant text selection into a delete target.
  await editor(page).locator("h1").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await handles.nth(5).click({ button: "right", force: true });
  await page
    .getByRole("menuitem", { name: "Delete blocks (1)", exact: true })
    .click();
  await expect(editor(page).locator("h1")).toHaveText("中文标题");
  await expect(editor(page).locator("li")).toHaveCount(3);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page).locator("li")).toHaveCount(4);
  await handles.nth(2).click({ force: true, modifiers: ["ControlOrMeta"] });
  await editor(page).locator("li").first().click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Delete blocks (3)", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: "Delete blocks (3)", exact: true })
    .click();
  await expect(editor(page).locator("li")).toHaveText(["兄弟"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page).locator("li")).toHaveCount(4);
  await handles.first().press("Escape");
  await handles.first().click({ force: true, modifiers: ["ControlOrMeta"] });
  await handles.nth(1).click({ modifiers: ["Shift"], force: true });
  await editor(page).locator("h1").click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Lock blocks (2)", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: "Lock blocks (2)", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await annotationsFile(page, "manuscript")).locks[0]?.anchors.length,
    )
    .toBe(2);
  await handles.first().press("Escape");
  await handles.first().click({ force: true, modifiers: ["ControlOrMeta"] });
  await handles.first().press("ArrowDown");
  await page
    .getByRole("menuitem", { name: "Unlock blocks (1)", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await annotationsFile(page, "manuscript")).locks[0]?.anchors.length,
    )
    .toBe(1);
  await handles.first().press("Escape");
  await handles.first().click({ force: true, modifiers: ["ControlOrMeta"] });
  await handles.nth(1).click({ modifiers: ["ControlOrMeta"], force: true });
  await editor(page).locator("h1").click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Lock blocks (1)", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Unlock blocks (1)", exact: true }),
  ).toBeVisible();
  await handles.first().press("Escape");
  await handles.nth(1).click({ force: true, modifiers: ["ControlOrMeta"] });
  await handles.nth(1).press("Delete");
  await expect(editor(page)).toContainText("第一段 保留。");
  await handles.first().press("Escape");
  // Drag through a heading and list items with the real pointer, then scroll before clicking Comment.
  await editor(page)
    .locator("h1")
    .click({ position: { x: 2, y: 10 } });
  const first = await editor(page).locator("h1").boundingBox();
  const last = await editor(page).locator("li > p").nth(1).boundingBox();
  await page.mouse.move(first!.x + 2, first!.y + first!.height / 2);
  await page.mouse.down();
  await page.mouse.move(last!.x + last!.width - 5, last!.y + last!.height / 2, {
    steps: 15,
  });
  await page.mouse.up();
  const toolbar = page.getByRole("toolbar", {
    name: "Selection actions",
    exact: true,
  });
  await expect(toolbar).toBeVisible();
  await page
    .locator(".manuscript-main")
    .evaluate((node) => node.scrollBy(0, 28));
  const endpoint = await editor(page).locator("li > p").nth(1).boundingBox();
  await page.setViewportSize({
    width: 980,
    height: Math.floor(endpoint!.y - 4),
  });
  const viewport = await page.locator(".manuscript-main").boundingBox();
  expect(
    (await editor(page).locator("li > p").nth(1).boundingBox())!.y,
  ).toBeGreaterThan(viewport!.y + viewport!.height);
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole("button", { name: "Comment", exact: true }).click();
  await page.setViewportSize({ width: 980, height: 720 });
  const popover = page.getByRole("dialog", {
    name: "Comments and locks",
    exact: true,
  });
  await popover.getByRole("textbox").fill("解释中文列表。");
  await page
    .locator(".manuscript-main")
    .evaluate((node) => node.scrollBy(0, 12));
  await popover.getByRole("button", { name: "Save", exact: true }).click();
  await expect(popover).toBeHidden();
  const notes = await annotationsFile(page, "manuscript");
  expect(notes.comments[0].anchor.quote).toContain("中文标题");
  expect(notes.comments[0].anchor.quote).toContain("子项");
});

for (const kind of ["manuscript", "outline"] as const) {
  test(`@web-smoke MAI-AC01: ${kind} empty nested items save/reopen and whole-block keyboard deletion has one undo`, async ({
    page,
  }) => {
    await page.goto("/");
    await preferences(page, "off");
    const path = `/api/v1/markdown-projects/${projectId(page)}/documents/${kind}`;
    const initial = await (await page.request.get(path)).json();
    const raw =
      "# 保留标题\n\n* Parent\n  * Child\n  *\n* **Sibling**\n\n原文尾段。\n";
    await page.request.post(path, {
      data: { revision: initial.revision, text: raw },
    });
    const target = kind === "outline" ? outlineEditor(page) : editor(page);
    const canvas = page.locator(
      kind === "outline"
        ? ".outline-surface .markdown-editor-shell"
        : ".document-layout .markdown-editor-shell",
    );
    const handles = canvas.locator(".markdown-block-controls button");
    async function reopen() {
      await page.reload();
      if (kind === "outline") {
        await expect(target).toBeAttached();
        // Let the mounted, hidden outline go through its gutter measurement.
        await target.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              );
            }),
        );
        await expect(handles).toHaveCount(0);
        await outlineTab(page);
      }
    }
    await reopen();
    await expect(target.locator("li")).toHaveCount(4);
    await expect(target.locator("li > p").nth(2)).toHaveText("");
    await handles.nth(3).click({ modifiers: ["ControlOrMeta"] });
    await expect(target.locator("li").nth(2)).toHaveClass(
      /markdown-selected-block/,
    );
    await handles.nth(3).press("Backspace");
    await expect(target.locator("li")).toHaveCount(3);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(target.locator("li")).toHaveCount(4);
    await save(page);
    await reopen();
    await expect(target.locator("li")).toHaveCount(4);
    await handles.nth(1).click({ modifiers: ["ControlOrMeta"] });
    await expect(target.locator("li").first()).toHaveClass(
      /markdown-selected-block/,
    );
    await handles.nth(1).press("Delete");
    await expect(target.locator("li")).toHaveText(["Sibling"]);
    await expect(target.locator("h1")).toHaveText("保留标题");
    await expect(target).toContainText("原文尾段。");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(target.locator("li")).toHaveCount(4);
    await handles.first().click({ modifiers: ["ControlOrMeta"] });
    await handles.first().press("Delete");
    await expect(target.locator("h1")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(target.locator("h1")).toHaveText("保留标题");
  });
}

test("WWP-AC01 visible draft actions read locked outlines and preserve composer input", async ({
  page,
}) => {
  let release!: (text: string) => void;
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const submitted = await mockWriting(page, () => held);
  await page.goto("/");
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("# Locked plan\n\n- Opening");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const outline = await outlineFile(page);
  const { sourceBlocks } =
    await import("../../packages/editor-ui/src/markdown/source-projection");
  const block = sourceBlocks(outline.text)[0]!;
  const locked = await page.request.post(
    `/api/v1/markdown-projects/${projectId(page)}/documents/outline/annotations`,
    {
      data: {
        action: "lock",
        revision: outline.revision,
        ranges: [
          {
            start: Buffer.byteLength(outline.text.slice(0, block.start)),
            end: Buffer.byteLength(outline.text.slice(0, block.end)),
          },
        ],
      },
    },
  );
  expect(locked.ok()).toBe(true);
  await page.reload();
  await outlineTab(page);
  await expect(
    outlineEditor(page).locator(".markdown-locked-block"),
  ).toHaveCount(1);
  const composer = page.getByRole("textbox", {
    name: "Message to Agent",
    exact: true,
  });
  await composer.fill("Unrelated unsent message 中文");
  await page
    .getByRole("button", { name: "Close assistant", exact: true })
    .click();
  const action = page.getByRole("button", {
    name: "Write from outline",
    exact: true,
  });
  await action.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect.poll(() => submitted.length).toBe(1);
  await expect(action).toBeDisabled();
  await expect(
    page
      .locator(".manuscript-header")
      .getByText("Generating… You can keep writing.", { exact: true }),
  ).toBeVisible();
  expect(submitted[0].brief).toBe("");
  expect(submitted[0].outline).toBe(outline.text);
  await manuscript(page);
  release("# Draft from locked outline");
  await page
    .getByRole("button", { name: "Open assistant", exact: true })
    .click();
  await expect(composer).toHaveValue("Unrelated unsent message 中文");
  await expect(page.locator("#markdown-editor")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Draft preview", exact: true }),
  ).not.toBeVisible();
  await expect(editor(page)).toContainText("Draft from locked outline");
  expect((await savedFile(page)).text).toBe("# Draft from locked outline");
  await page
    .getByRole("button", { name: "Open manuscript", exact: true })
    .click();
  await expect(editor(page)).toBeVisible();
  await expect(composer).toHaveValue("Unrelated unsent message 中文");
});

test("WWP-AC03–04: document menus lock all without a selection and source comments retain selection through IME", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  await editor(page).fill(
    "# Manuscript\n\nFirst paragraph\n\nSecond paragraph",
  );
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  const actions: any[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/annotations"))
      actions.push(request.postDataJSON());
  });
  for (const kind of ["manuscript", "outline"] as const) {
    if (kind === "outline") {
      await outlineTab(page);
      await outlineEditor(page).fill("# Outline\n\nFirst beat\n\nSecond beat");
      await save(page);
      await expect(page.getByTestId("save-status")).toHaveText("Saved");
    }
    await page.locator(".document-menu > summary").click();
    await page
      .getByRole("button", { name: "Lock all blocks", exact: true })
      .click();
    await expect(page.locator(".document-lock-state")).toHaveText(
      "All blocks locked",
    );
    expect(actions.at(-1).action).toBe("lockAll");
    expect(actions.at(-1).ranges).toBeUndefined();
    expect((await annotationsFile(page, kind)).locks[0].anchors).toHaveLength(
      3,
    );
    const raw = await source(page);
    await raw.focus();
    await raw.evaluate((node: HTMLTextAreaElement) => {
      const start = node.value.indexOf("First");
      node.setSelectionRange(start, start + 5);
      node.dispatchEvent(new Event("select", { bubbles: true }));
    });
    await page
      .getByRole("dialog", { name: "Markdown source", exact: true })
      .getByRole("button", { name: "Unlock", exact: true })
      .click();
    await expect(page.locator(".document-lock-state")).toHaveText(
      "Some blocks locked",
    );
    await page.locator(".document-menu > summary").click();
    await page
      .getByRole("button", { name: "Unlock all blocks", exact: true })
      .click();
    await expect(page.locator(".document-lock-state")).toHaveText(
      "All blocks unlocked",
    );
  }
  const raw = await source(page);
  await raw.focus();
  await raw.evaluate((node: HTMLTextAreaElement) => {
    const start = node.value.indexOf("Second beat");
    node.setSelectionRange(start, start + "Second beat".length);
    node.dispatchEvent(new Event("select", { bubbles: true }));
  });
  const selected = await raw.evaluate((node: HTMLTextAreaElement) => [
    node.selectionStart,
    node.selectionEnd,
  ]);
  await raw.dispatchEvent("compositionstart");
  await page
    .getByRole("dialog", { name: "Markdown source", exact: true })
    .getByRole("button", { name: "Comment on selection", exact: true })
    .click();
  const comments = page.getByRole("dialog", {
    name: "Manage comments",
    exact: true,
  });
  await expect(comments).not.toBeVisible();
  await raw.dispatchEvent("compositionend");
  await expect(comments).toBeVisible();
  await page
    .locator("#markdown-comment-composer")
    .fill("Keep this source selection");
  await comments
    .getByRole("button", { name: "Comment on selection", exact: true })
    .click();
  await expect(comments.locator(".markdown-comment")).toContainText(
    "Keep this source selection",
  );
  expect((await annotationsFile(page)).comments[0].anchor.quote).toBe(
    "Second beat",
  );
  await closeCommentTools(page);
  await expect(raw).toBeFocused();
  expect(
    await raw.evaluate((node: HTMLTextAreaElement) => [
      node.selectionStart,
      node.selectionEnd,
    ]),
  ).toEqual(selected);
});

test("WWP-AC06 menus hover without focus changes, cross to panels, and dismiss deliberately", async ({
  page,
}) => {
  await page.goto("/");
  await editor(page).fill("Keep the caret here");
  await editor(page).focus();
  await fileMenuButton(page).hover();
  await expect(fileMenu(page)).toBeVisible();
  await expect(editor(page)).toBeFocused();
  await fileMenu(page)
    .getByRole("menuitem", { name: "Export", exact: true })
    .hover();
  const formats = page.getByRole("menu", { name: "Export", exact: true });
  await expect(formats).toBeVisible();
  await formats
    .getByRole("menuitem", { name: "Remotion project", exact: true })
    .hover();
  await expect(formats).toBeVisible();
  await expect(editor(page)).toBeFocused();
  await page.screenshot({ path: "/tmp/wwp-project-menu.png" });
  await page.keyboard.press("Escape");
  await expect(fileMenu(page)).toBeHidden();
  await expect(editor(page)).toBeFocused();
  await page.waitForTimeout(250);
  await expect(fileMenu(page)).toBeHidden();

  await fileMenuButton(page).hover();
  await expect(fileMenu(page)).toBeVisible();
  await fileMenuButton(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    fileMenu(page).getByRole("menuitem", {
      name: "New project",
      exact: true,
    }),
  ).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await expect(
    formats.getByRole("menuitem", { name: "Markdown", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(fileMenuButton(page)).toBeFocused();

  await fileMenuButton(page).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(fileMenu(page)).toBeHidden();
  await expect(
    page.getByRole("dialog", { name: "Settings", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await fileMenuButton(page).hover();
  await expect(fileMenu(page)).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Settings", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Settings", exact: true }),
  ).toBeHidden();
  await page.keyboard.press("Escape");
  await editor(page).focus();
  await page.locator(".document-menu > summary").hover();
  await expect(page.locator(".document-menu")).toHaveAttribute("open", "");
  await page
    .getByRole("button", { name: "Manage comments", exact: true })
    .hover();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".document-menu")).not.toHaveAttribute("open", "");
  await editor(page).hover();
  await expect(page.locator(".markdown-block-menu")).toHaveCount(0);
});

test("WWP-AC06 native backdrop preserves source and comment drafts and ignores drags from inside", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  const input = await source(page);
  await input.fill("# Retained source\n\nUnsent document input 中文");
  const dialog = page.getByRole("dialog", {
    name: "Markdown source",
    exact: true,
  });
  const box = (await input.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  const behind = (await page
    .getByRole("button", { name: "Settings", exact: true })
    .boundingBox())!;
  await page.mouse.click(
    behind.x + behind.width / 2,
    behind.y + behind.height / 2,
  );
  await expect(dialog).toBeHidden();
  await expect(editor(page)).toContainText("Unsent document input 中文");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeHidden();
  await source(page);
  await expect(input).toHaveValue(
    "# Retained source\n\nUnsent document input 中文",
  );
  await page.keyboard.press("Escape");
  await openCommentTools(page);
  const comments = page.getByRole("dialog", {
    name: "Manage comments",
    exact: true,
  });
  const note = comments.getByRole("textbox").first();
  await note.fill("Unsent comment 中文");
  await page.mouse.click(2, 2);
  await expect(comments).toBeHidden();
  await openCommentTools(page);
  await expect(note).toHaveValue("Unsent comment 中文");
  await closeCommentTools(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.mouse.click(2, 2);
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Settings", exact: true }),
  ).toBeFocused();
});

test("WWP-AC07 contents rows retain duplicate heading positions and body list markers", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  const input = await source(page);
  await input.fill(
    "# Opening\n\n- Body bullet\n\n## Same title\n\nFirst passage\n\n## Same title\n\nSecond passage\n\n### Deep heading\n\nEnding",
  );
  await closeSource(page);
  const contents = page.getByRole("navigation", {
    name: "Contents",
    exact: true,
  });
  const rows = contents.getByRole("button");
  await expect(rows).toHaveText([
    "Opening",
    "Same title",
    "Same title",
    "Deep heading",
  ]);
  expect(
    await contents
      .locator("ul")
      .evaluate((node) => getComputedStyle(node).listStyleType),
  ).toBe("none");
  expect(
    await editor(page)
      .locator("ul")
      .evaluate((node) => getComputedStyle(node).listStyleType),
  ).not.toBe("none");
  expect(
    await rows
      .nth(3)
      .evaluate((node) => getComputedStyle(node).paddingInlineStart),
  ).toBe("28px");
  await rows.nth(2).click({
    position: { x: (await rows.nth(2).boundingBox())!.width - 5, y: 12 },
  });
  await expect(rows.nth(2)).toHaveAttribute("aria-current", "location");
  expect(
    await editor(page).evaluate((node) => {
      const selection = window.getSelection();
      return (
        node.contains(selection?.anchorNode ?? null) &&
        selection?.anchorNode?.parentElement?.closest("h2")?.nextElementSibling
          ?.textContent
      );
    }),
  ).toBe("Second passage");
  await editor(page).locator("h1").click();
  await expect(rows.first()).toHaveAttribute("aria-current", "location");
  await page.screenshot({ path: "/tmp/wwp-contents.png" });
});

test.describe("touch command menus", () => {
  test.use({ hasTouch: true, locale: "zh-CN" });
  test("WWP-AC06/08 Chinese touch menus activate explicitly and native backdrop dismisses", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(editor(page)).toBeVisible();
    const trigger = page.getByRole("button", { name: "工程", exact: true });
    const menu = page.getByRole("menu", { name: "工程", exact: true });
    await trigger.dispatchEvent("pointerenter", { pointerType: "touch" });
    await page.waitForTimeout(250);
    await expect(menu).toBeHidden();
    await trigger.tap();
    await menu.getByRole("menuitem", { name: "导出", exact: true }).tap();
    const formats = page.getByRole("menu", { name: "导出", exact: true });
    await expect(
      formats.getByRole("menuitem", {
        name: "文稿与大纲交换 ZIP",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      formats.getByRole("menuitem", { name: "Remotion 工程", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: "/tmp/wwp-project-menu-zh-touch.png" });
    await page.touchscreen.tap(600, 300);
    await expect(menu).toBeHidden();
    await trigger.tap();
    await menu.getByRole("menuitem", { name: "打开视频", exact: true }).tap();
    const video = page.locator("dialog.writing-dialog");
    await expect(video).toBeVisible();
    await page.touchscreen.tap(2, 2);
    await expect(video).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test("@web-smoke WWP-AC09: both documents toggle one full gutter block and unlock individually after Lock all", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  for (const kind of ["manuscript", "outline"] as const) {
    const path = `/api/v1/markdown-projects/${projectId(page)}/documents/${kind}`;
    const initial = await (await page.request.get(path)).json();
    expect(
      (
        await page.request.post(path, {
          data: {
            revision: initial.revision,
            text: "# 标题\n\nFirst paragraph\n\nSecond paragraph",
          },
        })
      ).ok(),
    ).toBe(true);
    await page.reload();
    if (kind === "outline") await outlineTab(page);
    const target = kind === "outline" ? outlineEditor(page) : editor(page);
    const canvas = target.locator("..").locator("..");
    const handles = canvas.locator(".markdown-block-controls button");
    await handles.first().click();
    await expect(target.locator(".markdown-locked-block")).toHaveCount(1);
    await expect(page.locator(".markdown-block-selection-summary")).toHaveCount(
      0,
    );
    expect((await annotationsFile(page, kind)).locks[0].anchors).toHaveLength(
      1,
    );
    await handles.first().focus();
    await handles.first().press("Enter");
    await expect(target.locator(".markdown-locked-block")).toHaveCount(0);
    await target.evaluate((node) => {
      const observer = new MutationObserver(() => {
        if (node.querySelectorAll(".markdown-locked-block").length !== 3)
          return;
        observer.disconnect();
        const shell = node.closest(".markdown-editor-shell")!;
        shell.setAttribute(
          "data-lock-all-gutter-count",
          String(shell.querySelectorAll(".markdown-lock-marker").length),
        );
      });
      observer.observe(node, {
        subtree: true,
        attributes: true,
        attributeFilter: ["class"],
      });
    });
    await page.locator(".document-menu > summary").click();
    await page
      .getByRole("button", { name: "Lock all blocks", exact: true })
      .click();
    await expect(target.locator(".markdown-locked-block")).toHaveCount(3);
    await expect(canvas).toHaveAttribute("data-lock-all-gutter-count", "3");
    await handles.nth(1).click();
    await expect(target.locator(".markdown-locked-block")).toHaveCount(2);
    expect(
      (await annotationsFile(page, kind)).locks.flatMap(
        (lock: any) => lock.anchors,
      ),
    ).toHaveLength(2);
    await target.locator("p").first().click();
    await target.press("End");
    await target.pressSequentially(" editable");
    await expect(target).toContainText("First paragraph editable");
    await handles.first().click({ modifiers: ["ControlOrMeta"] });
    await expect(page.locator(".markdown-block-selection-summary")).toHaveCount(
      0,
    );
    await handles.nth(2).click({ modifiers: ["Shift"] });
    await expect(
      page.locator(".markdown-block-selection-summary"),
    ).toContainText("Selected blocks: 3");
    await handles.first().press("ArrowDown");
    await expect(
      page.getByRole("menuitem", { name: "Unlock blocks (2)", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("WWP-AC11: Outline comes first and live rendered manuscript statistics retain selection across tabs", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  await importFile(
    page,
    Buffer.from(
      "# Title\n\n你好 **world42** and `label`  \nnext\n\n- Alpha beta\n- 三四",
    ),
  );
  await expect(page.locator(".writing-view-switch button")).toHaveText([
    "Outline",
    "Manuscript",
  ]);
  const footer = page.locator(".markdown-document-statistics");
  await expect(footer).toContainText("11 words");
  await expect(footer).toContainText("3 paragraphs");
  await selectBlocks(editor(page), "p", 0, 0);
  await expect(footer).toContainText("6 selected words");
  await outlineTab(page);
  await expect(footer).toHaveCount(0);
  await manuscript(page);
  await expect(footer).toContainText("6 selected words");
  await page
    .getByRole("toolbar", { name: "Selection actions", exact: true })
    .getByRole("button", { name: "Comment", exact: true })
    .click();
  const note = page.getByRole("dialog", {
    name: "Comments and locks",
    exact: true,
  });
  await note.getByRole("textbox").fill("Annotation words must not count 注释");
  await note.getByRole("button", { name: "Save", exact: true }).click();
  await expect(note).toBeHidden();
  await expect(footer).toContainText("11 words");
  await expect(footer).toContainText("3 paragraphs");
  await editor(page).locator("p").first().click();
  await editor(page).press("End");
  await editor(page).pressSequentially(" extra");
  await expect(editor(page)).toBeFocused();
  await expect(footer).toContainText("12 words");
  await expect(footer).not.toContainText("selected words");
});

test("WWP-AC10: replacement confirms before dispatch and switched tabs keep their view after direct save", async ({
  page,
}) => {
  let release!: (text: string) => void;
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const submitted = await mockWriting(page, () => held);
  await page.goto("/");
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("Saved plan");
  await manuscript(page);
  await editor(page).fill("Existing manuscript");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await openGenerationMenu(page);
  page.once("dialog", (dialog) => dialog.dismiss());
  await page
    .getByRole("button", { name: "Write Draft from Outline", exact: true })
    .click();
  await expect(
    page.locator(".agent-turn[data-generation-status=running]"),
  ).toHaveCount(0);
  expect(submitted).toHaveLength(0);
  expect((await savedFile(page)).text).toBe("Existing manuscript");
  await generateFromComposer(page, "draft");
  await expect.poll(() => submitted.length).toBe(1);
  await outlineTab(page);
  release("# Replacement\n\nAutomatically saved");
  await expect(page.locator(".agent-turn").last()).toContainText(
    "Saved to manuscript.md",
  );
  await expect(outlineEditor(page)).toBeVisible();
  expect((await savedFile(page)).text).toBe(
    "# Replacement\n\nAutomatically saved",
  );
  await page
    .getByRole("button", { name: "Open manuscript", exact: true })
    .click();
  await expect(editor(page)).toContainText("Automatically saved");
});

test("WWP-AC10: a live manuscript lock rejects automatic replacement and retains the generated result", async ({
  page,
}) => {
  let release!: (text: string) => void;
  const held = new Promise<string>((resolve) => {
    release = resolve;
  });
  const submitted = await mockWriting(page, () => held);
  await page.goto("/");
  await preferences(page, "off");
  await outlineTab(page);
  await outlineEditor(page).fill("Outline for generation");
  await manuscript(page);
  await editor(page).fill("Original protected manuscript");
  await save(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await generateFromComposer(page, "draft");
  await expect.poll(() => submitted.length).toBe(1);
  const before = await savedFile(page);
  const response = await page.request.post(
    `/api/v1/markdown-projects/${projectId(page)}/documents/manuscript/annotations`,
    {
      data: {
        action: "lockBlocks",
        revision: before.revision,
        ranges: [{ start: 0, end: Buffer.byteLength(before.text) }],
        locked: true,
      },
    },
  );
  expect(response.ok()).toBe(true);
  release("# Retained locked draft\n\nGenerated replacement");
  const preview = page.getByRole("region", {
    name: "Draft preview",
    exact: true,
  });
  await expect(preview).toContainText("Retained locked draft");
  expect((await savedFile(page)).text).toBe(before.text);
  const card = page.locator(".agent-turn").last();
  await expect(card).not.toContainText("Saved to manuscript.md");
  await card.getByText("Generated result", { exact: true }).click();
  await expect(card.locator(".markdown-preview")).toContainText(
    "Generated replacement",
  );
});

test("WWP-AC11: footer stays at the right bottom of short and scrolling manuscripts without moving input", async ({
  page,
}) => {
  await page.goto("/");
  await preferences(page, "off");
  const main = page.locator(".manuscript-main");
  const footer = page.locator(".markdown-document-statistics");
  async function placement() {
    const pane = (await main.boundingBox())!;
    const box = (await footer.boundingBox())!;
    const count = (await footer.locator("span").last().boundingBox())!;
    expect(Math.abs(box.y + box.height - pane.y - pane.height)).toBeLessThan(2);
    expect(Math.abs(box.x + box.width - pane.x - pane.width)).toBeLessThan(20);
    expect(box.x + box.width - count.x - count.width).toBeLessThan(32);
  }
  await importFile(page, Buffer.from("# Short\n\nOne paragraph."));
  await placement();
  await importFile(
    page,
    Buffer.from(
      "# Long\n\n" +
        Array.from(
          { length: 60 },
          (_, index) => `Paragraph ${index} with editable words.`,
        ).join("\n\n"),
    ),
  );
  await placement();
  await main.evaluate((node) => {
    node.scrollTop = node.scrollHeight / 2;
  });
  await placement();
  await main.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await placement();
  await editor(page).locator("p").last().click();
  await editor(page).press("End");
  const scroll = await main.evaluate((node) => node.scrollTop);
  await editor(page).press("Shift+Home");
  await expect(footer).toContainText("selected words");
  expect(
    Math.abs((await main.evaluate((node) => node.scrollTop)) - scroll),
  ).toBeLessThan(2);
  await expect(editor(page)).toBeFocused();
  await placement();
  await page.screenshot({ path: "/tmp/wwp-stage1-footer.png" });
});
