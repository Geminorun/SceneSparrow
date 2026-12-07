import { defineConfig, chromium } from "@playwright/test";
import base from "./playwright.config";
import { resolve } from "node:path";

const markdownRoot = (process.env.SCENESPARROW_E2E_MARKDOWN_ROOT ??= resolve(
  `.local/markdown-e2e-${Date.now()}`,
));

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: [
    "markdown-file-project.spec.ts",
    "direct-file-sync.spec.ts",
    "external-agent.spec.ts",
    "agent-conversations.spec.ts",
    "video-project.spec.ts",
  ],
  webServer: {
    ...base.webServer,
    command: "node scripts/dev.mjs",
    url: "http://127.0.0.1:5173",
    env: {
      SCENESPARROW_RENDER_BROWSER:
        process.env.SCENESPARROW_RENDER_BROWSER ??
        process.env.SCENESPARROW_TEST_BROWSER ??
        chromium.executablePath(),
      SCENESPARROW_MARKDOWN_PROJECTS_DIR: markdownRoot,
      SCENESPARROW_PROJECT_DIR: resolve(
        `.local/markdown-unused-sql-${Date.now()}`,
      ),
    },
  },
});
