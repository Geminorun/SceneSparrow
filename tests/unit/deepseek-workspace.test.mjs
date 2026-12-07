import nodeTest from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  lstatSync,
  readdirSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { openWorkspace } from "../../scripts/agent/deepseek/workspace-files.mjs";
import {
  credentialHandshake,
  workspaceGrant,
  admit,
  WORKSPACE_ROOT,
} from "../../scripts/agent/deepseek/policy.mjs";

const projectId = "12345678-1234-1234-1234-123456789abc";
const test = process.platform === "linux" ? nodeTest : nodeTest.skip;
function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), "dfa-files-"));
  const project = join(root, projectId);
  mkdirSync(project);
  writeFileSync(
    join(project, "project.json"),
    JSON.stringify({
      format: "scenesparrow",
      formatVersion: 1,
      projectId,
      manuscript: "manuscript.md",
    }),
  );
  writeFileSync(join(project, "manuscript.md"), "# 中文\nA unique passage\n");
  const files = openWorkspace({ projectId, write: true }, root);
  try {
    run({ root, project, files });
  } finally {
    files.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("DFA-AC04 workspace handshake grants only canonical project CWD and text prompts", () => {
  const workspace = { projectId, write: false };
  assert.equal(
    credentialHandshake({ protocolVersion: 1, apiKey: null, workspace }),
    null,
  );
  assert.deepEqual(workspaceGrant({ workspace }), workspace);
  for (const invalid of [
    null,
    {},
    { projectId, write: 1 },
    { projectId: projectId.toUpperCase(), write: true },
    { projectId: "../secret", write: true },
    { ...workspace, cwd: "/secret" },
  ]) {
    assert.throws(() =>
      credentialHandshake({
        protocolVersion: 1,
        apiKey: null,
        workspace: invalid,
      }),
    );
  }
  const message = (cwd, mcpServers = []) => ({
    jsonrpc: "2.0",
    method: "session/new",
    params: { cwd, mcpServers },
  });
  assert(admit(message(`${WORKSPACE_ROOT}/${projectId}`), workspace));
  assert(!admit(message("/tmp/writing"), workspace));
  assert(!admit(message(`${WORKSPACE_ROOT}/${projectId}/..`), workspace));
  assert(
    !admit(
      message(`${WORKSPACE_ROOT}/${projectId}`, [{ command: "sh" }]),
      workspace,
    ),
  );
  assert(
    !admit(
      {
        jsonrpc: "2.0",
        method: "session/prompt",
        params: { prompt: [{ type: "resource", text: "private" }] },
      },
      workspace,
    ),
  );
});

test("DFA-AC04/05 native file operations read exact bytes, replace atomically, edit and create outline", () =>
  fixture(({ root, project, files }) => {
    const path = join(project, "manuscript.md");
    assert.equal(files.read("manuscript.md"), "# 中文\nA unique passage\n");
    files.write("manuscript.md", "\uFEFF# 中文\r\nA unique passage\n");
    const before = lstatSync(path).ino;
    files.edit("manuscript.md", "unique passage", "revised passage");
    assert.notEqual(
      lstatSync(path).ino,
      before,
      "edit uses atomic replacement",
    );
    assert.equal(
      readFileSync(path, "utf8"),
      "\uFEFF# 中文\r\nA revised passage\n",
    );
    files.write("outline.md", "# Outline\n");
    assert.equal(
      readFileSync(join(project, "outline.md"), "utf8"),
      "# Outline\n",
    );
    assert.throws(() => files.edit("manuscript.md", "", "bad"));
    files.write("manuscript.md", "repeat repeat");
    assert.throws(() => files.edit("manuscript.md", "repeat", "bad"));
    assert.throws(() => files.edit("manuscript.md", "missing", "bad"));
    assert.deepEqual(readdirSync(project).sort(), [
      "manuscript.md",
      "outline.md",
      "project.json",
    ]);
    const planning = openWorkspace({ projectId, write: false }, root);
    try {
      assert.equal(planning.read("manuscript.md"), "repeat repeat");
      assert.throws(() => planning.write("manuscript.md", "bad"));
      assert.throws(() => planning.edit("manuscript.md", "repeat", "bad"));
    } finally {
      planning.close();
    }
  }));

test("DFA-AC04 bounded reads continue through a maximal manuscript without splitting Unicode", () =>
  fixture(({ files }) => {
    const prefix = "\uFEFF" + "中😀\n".repeat(200000);
    const content =
      prefix + "x".repeat(2 * 1024 * 1024 - Buffer.byteLength(prefix));
    files.write("manuscript.md", content);
    let offset = 0;
    let captured = "";
    do {
      const window = files.readWindow("manuscript.md", offset, 32768);
      assert(Buffer.byteLength(window.text) <= 128 * 1024);
      captured += window.text;
      offset = window.next_offset;
    } while (offset !== null);
    assert.equal(captured, content);
    assert.throws(() => files.readWindow("manuscript.md", 0, 32769));
    assert.throws(() => files.readWindow("manuscript.md", -1));
  }));

test("DFA-AC05 edit preserves an external write detected after its read", () =>
  fixture(({ project, files }) => {
    const original = fs.lstatSync;
    let changed = false;
    fs.lstatSync = (path, ...args) => {
      if (String(path).endsWith("/manuscript.md") && !changed) {
        changed = true;
        writeFileSync(path, "External replacement\n");
      }
      return original(path, ...args);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => files.edit("manuscript.md", "unique", "revised"));
    } finally {
      fs.lstatSync = original;
      syncBuiltinESMExports();
    }
    assert(changed);
    assert.equal(
      readFileSync(join(project, "manuscript.md"), "utf8"),
      "External replacement\n",
    );
  }));

test("DFA-AC05 a stale edit does not recreate an externally deleted outline", () =>
  fixture(({ project, files }) => {
    const outline = join(project, "outline.md");
    writeFileSync(outline, "# Original outline\n");
    const original = fs.lstatSync;
    let removed = false;
    fs.lstatSync = (path, ...args) => {
      if (String(path).endsWith("/outline.md") && !removed) {
        unlinkSync(path);
        removed = true;
      }
      return original(path, ...args);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => files.edit("outline.md", "Original", "Revised"));
    } finally {
      fs.lstatSync = original;
      syncBuiltinESMExports();
    }
    assert(removed);
    assert.throws(() => readFileSync(outline), { code: "ENOENT" });
  }));

test("DFA-AC05 denies sibling, sidecar writes, traversal, symlink, hardlink and special files", () =>
  fixture(({ root, project, files }) => {
    const original = files.read("manuscript.md");
    for (const file of [
      "../manuscript.md",
      "/etc/passwd",
      "./manuscript.md",
      "nested/manuscript.md",
      "..\\manuscript.md",
      "task.md",
      "plan.md",
      "credentials.json",
      "constructor",
      "toString",
    ]) {
      assert.throws(() => files.read(file));
      assert.throws(() => files.write(file, "bad"));
    }
    for (const file of [
      "locks.json",
      "comments.json",
      "project.json",
      "AGENTS.md",
    ])
      assert.throws(() => files.write(file, "bad"));
    assert.equal(files.read("manuscript.md"), original);
    const privateFile = join(root, "private");
    writeFileSync(privateFile, "PRIVATE");
    for (const create of [
      () => symlinkSync(privateFile, join(project, "outline.md")),
      () => linkSync(privateFile, join(project, "outline.md")),
      () => mkdirSync(join(project, "outline.md")),
      () =>
        assert.equal(
          spawnSync("mkfifo", [join(project, "outline.md")]).status,
          0,
        ),
    ]) {
      create();
      assert.throws(() => files.read("outline.md"));
      assert.throws(() => files.write("outline.md", "bad"));
      rmSync(join(project, "outline.md"), { recursive: true });
    }
    assert.equal(readFileSync(privateFile, "utf8"), "PRIVATE");
  }));

test("DFA-AC05 rejects invalid text, oversized files, cancellation and changed project identity", () =>
  fixture(({ root, project, files }) => {
    const original = files.read("manuscript.md");
    const signal = AbortSignal.abort();
    assert.throws(() => files.write("manuscript.md", "bad", signal));
    assert.throws(() => files.edit("manuscript.md", "unique", "bad", signal));
    assert.throws(() => files.read("manuscript.md", signal));
    assert.throws(() => files.write("outline.md", "x".repeat(256 * 1024 + 1)));
    assert.throws(() => files.write("manuscript.md", "bad\0text"));
    assert.throws(() => files.write("manuscript.md", "bad\ud800text"));
    assert.equal(files.read("manuscript.md"), original);
    writeFileSync(join(project, "outline.md"), Buffer.from([0xff]));
    assert.throws(() => files.read("outline.md"));
    writeFileSync(join(project, "outline.md"), "x".repeat(256 * 1024 + 1));
    assert.throws(() => files.read("outline.md"));
    writeFileSync(join(project, "project.json"), "{}");
    assert.throws(() => files.read("manuscript.md"));
    assert.throws(() => files.write("manuscript.md", "bad"));
    renameSync(project, join(root, "moved"));
    symlinkSync(join(root, "moved"), project);
    assert.throws(() => files.read("manuscript.md"));
    assert.throws(() => openWorkspace({ projectId, write: true }, root));
    unlinkSync(project);
  }));
