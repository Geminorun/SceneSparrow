import { test, expect, type Page } from "@playwright/test";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

const root = process.env.SCENESPARROW_E2E_MARKDOWN_ROOT;
if (!root)
  throw new Error(
    "Markdown Playwright config must provide the disposable fixture root.",
  );
const manuscript = (page: Page) => page.locator("#markdown-editor");
const outline = (page: Page) => page.locator("#markdown-outline-editor");
const projectId = (page: Page) =>
  new URL(page.url()).searchParams.get("project")!;
const directory = (page: Page) => join(root!, projectId(page));
const api = (page: Page) => `/api/v1/markdown-projects/${projectId(page)}`;
async function replace(page: Page, kind: string, text: string | Buffer) {
  const file = join(directory(page), `${kind}.md`);
  await writeFile(`${file}.tmp`, text);
  await rename(`${file}.tmp`, file);
}
async function focus(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}
async function tab(page: Page, name: string) {
  await page
    .locator(".writing-view-switch")
    .getByRole("button", { name, exact: true })
    .click();
}
async function autosaveOff(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem(
      "scenesparrow.application-preferences",
      JSON.stringify({ version: 1, saveMode: "off", saveDelaySeconds: 10 }),
    ),
  );
}
async function open(page: Page, text = "Original manuscript") {
  await autosaveOff(page);
  await page.goto("/");
  await expect(manuscript(page)).toBeVisible();
  await replace(page, "manuscript", text);
  await focus(page);
  await expect(manuscript(page)).toContainText(text.split("\n")[0]!);
}

test("DFA-AC01: atomic document replacements and first outline creation preserve the other buffer and active tab", async ({
  page,
}) => {
  await open(page);
  await manuscript(page).fill("Unsaved browser manuscript");
  await tab(page, "Outline");
  await replace(page, "outline", "# First saved outline\n\n中文大纲");
  await expect(outline(page)).toContainText("中文大纲");
  await replace(page, "outline", "# Replaced outline\n\n第二版");
  await focus(page);
  await expect(outline(page)).toContainText("第二版");
  await expect(outline(page)).toBeVisible();
  await tab(page, "Manuscript");
  await expect(manuscript(page)).toContainText("Unsaved browser manuscript");
  await replace(page, "manuscript", "External manuscript");
  await focus(page);
  await expect(page.getByLabel("Browser draft", { exact: true })).toHaveValue(
    "Unsaved browser manuscript",
  );
  await expect(page.getByLabel("Saved file", { exact: true })).toHaveValue(
    "External manuscript",
  );
  expect(await readFile(join(directory(page), "manuscript.md"), "utf8")).toBe(
    "External manuscript",
  );
  await page
    .getByRole("button", { name: "Use saved file", exact: true })
    .click();
  await expect(manuscript(page)).toContainText("External manuscript");
  await tab(page, "Outline");
  await expect(outline(page)).toContainText("第二版");
  await page.context().setOffline(true);
  await replace(page, "manuscript", "Latest while disconnected");
  await focus(page);
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be read" }),
  ).toBeVisible();
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(manuscript(page)).toContainText("Latest while disconnected");
  await expect(outline(page)).toBeVisible();
  await expect(outline(page)).toContainText("第二版");
});

test("DFA-AC02: Chinese composition and unreadable or missing source retain browser input and pause saves", async ({
  page,
}) => {
  await open(page);
  await manuscript(page).dispatchEvent("compositionstart");
  await replace(page, "manuscript", "Saved during 中文输入");
  await focus(page);
  await expect(page.getByLabel("Browser draft", { exact: true })).toHaveValue(
    "Original manuscript",
  );
  await manuscript(page).fill("中文输入中的浏览器草稿");
  await manuscript(page).dispatchEvent("compositionend");
  await expect(manuscript(page)).toContainText("中文输入中的浏览器草稿");
  await page
    .getByRole("button", { name: "Use saved file", exact: true })
    .click();
  await expect(manuscript(page)).toContainText("Saved during 中文输入");
  await replace(page, "manuscript", Buffer.from([255]));
  await focus(page);
  await expect(
    page.getByRole("alert").filter({ hasText: "could not be read" }),
  ).toBeVisible();
  await expect(manuscript(page)).toContainText("Saved during 中文输入");
  await unlink(join(directory(page), "manuscript.md"));
  await focus(page);
  await expect(manuscript(page)).toContainText("Saved during 中文输入");
  await replace(page, "manuscript", "Recovered valid source");
  await focus(page);
  await expect(manuscript(page)).toContainText("Recovered valid source");
});

test("DFA-AC02: delayed browser save acknowledgement cannot replace an observed external version or newer local input", async ({
  page,
}) => {
  await open(page);
  let release!: () => void;
  let saved!: () => void;
  const arrived = new Promise<void>((resolve) => {
    saved = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    /\/api\/v1\/markdown-projects\/[a-f0-9-]+$/,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      saved();
      await gate;
      await route.fulfill({ response });
    },
  );
  await manuscript(page).fill("Browser save in flight");
  await page.keyboard.press("Control+s");
  await arrived;
  await manuscript(page).fill("Newer unsent browser input");
  await replace(page, "manuscript", "External after browser save");
  await focus(page);
  await expect(page.getByLabel("Saved file", { exact: true })).toHaveValue(
    "External after browser save",
  );
  release();
  await expect(manuscript(page)).toContainText("Newer unsent browser input");
  await expect(page.getByLabel("Browser draft", { exact: true })).toHaveValue(
    "Newer unsent browser input",
  );
  const disk = await page.request.get(api(page));
  expect((await disk.json()).text).toBe("External after browser save");
});

test("DFA-AC03: external annotation resolution retains comment quotes, reports lock violation and never reverts disk", async ({
  page,
}) => {
  await open(page, "Protected paragraph\n\nComment passage\n\nAdjacent text");
  const saved = await (await page.request.get(api(page))).json();
  const endpoint = `${api(page)}/documents/manuscript/annotations`;
  const lock = await page.request.post(endpoint, {
    data: {
      action: "lock",
      revision: saved.revision,
      ranges: [{ start: 0, end: 19 }],
    },
  });
  expect(lock.ok()).toBeTruthy();
  const comment = await page.request.post(endpoint, {
    data: {
      action: "comment",
      revision: saved.revision,
      range: { start: 21, end: 36 },
      text: "Keep this editorial instruction",
    },
  });
  expect(comment.ok()).toBeTruthy();
  await page.reload();
  await expect(manuscript(page)).toContainText("Protected paragraph");
  await replace(
    page,
    "manuscript",
    "Protected paragraph\n\nComment passage\n\nAdjacent edited text",
  );
  await focus(page);
  await expect(manuscript(page)).toContainText("Adjacent edited text");
  let data = await (await page.request.get(endpoint)).json();
  expect(data.locks[0].anchors[0].resolvedStart).toBe(0);
  await replace(
    page,
    "manuscript",
    "Protected paragraph\n\nRemoved comment target\n\nAdjacent edited text",
  );
  await focus(page);
  await expect(manuscript(page)).toContainText("Removed comment target");
  data = await (await page.request.get(endpoint)).json();
  expect(data.comments[0].anchor.quote).toBe("Comment passage");
  expect(data.comments[0].anchor.resolvedStart).toBeNull();
  expect(data.comments[0].status).toBe("open");
  await replace(
    page,
    "manuscript",
    "Changed protected paragraph\n\nRemoved comment target\n\nAdjacent edited text",
  );
  await focus(page);
  await expect(manuscript(page)).toContainText("Changed protected paragraph");
  await expect(page.getByLabel("Browser draft", { exact: true })).toHaveValue(
    /Protected paragraph/,
  );
  await expect(
    page.getByRole("alert").filter({ hasText: "lock" }).first(),
  ).toBeVisible();
  expect(
    await readFile(join(directory(page), "manuscript.md"), "utf8"),
  ).toContain("Changed protected paragraph");
});

test("DFA-AC02: typing while recovery reads disk preserves the newer browser draft", async ({
  page,
}) => {
  await open(page);
  await manuscript(page).fill("Draft before recovery");
  await replace(page, "manuscript", "External recovery version");
  await focus(page);
  await expect(page.getByLabel("Saved file", { exact: true })).toHaveValue(
    "External recovery version",
  );
  let release!: () => void;
  let arrived!: () => void;
  const started = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delay = true;
  await page.route(/\/documents\/manuscript$/, async (route) => {
    if (!delay) return route.continue();
    delay = false;
    const response = await route.fetch();
    arrived();
    await gate;
    await route.fulfill({ response });
  });
  await page
    .getByRole("button", { name: "Use saved file", exact: true })
    .click();
  await started;
  await manuscript(page).fill("New browser draft while recovery waits");
  const completed = page.waitForResponse(/\/documents\/manuscript$/);
  release();
  await completed;
  await expect(manuscript(page)).toContainText(
    "New browser draft while recovery waits",
  );
  await expect(page.getByLabel("Browser draft", { exact: true })).toHaveValue(
    "New browser draft while recovery waits",
  );
  await page
    .getByRole("button", { name: "Use saved file", exact: true })
    .click();
  await expect(manuscript(page)).toContainText("External recovery version");
});
