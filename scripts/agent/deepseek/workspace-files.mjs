import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  realpathSync,
  readSync,
  writeSync,
  fsyncSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { WORKSPACE_ROOT, workspaceGrant } from "./policy.mjs";

const limits = {
  "manuscript.md": 2 * 1024 * 1024,
  "outline.md": 256 * 1024,
  "project.json": 1024,
  "locks.json": 4 * 1024 * 1024,
  "comments.json": 4 * 1024 * 1024,
  "AGENTS.md": 64 * 1024,
};
const writable = new Set(["manuscript.md", "outline.md"]);
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const fail = () => {
  throw Error("Workspace file access denied");
};
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const unchanged = (a, b) =>
  same(a, b) &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;
function regular(info) {
  if (!info.isFile() || info.nlink !== 1) fail();
}
function text(bytes) {
  const value = decoder.decode(bytes);
  if (value.includes("\0")) fail();
  return value;
}

/** Linux FD-relative operations keep atomic replacement inside the verified project. */
export function openWorkspace(grant, root = WORKSPACE_ROOT) {
  workspaceGrant({ workspace: grant });
  let parent;
  let directory;
  try {
    if (realpathSync(root) !== root || !lstatSync(root).isDirectory()) fail();
    parent = openSync(
      root,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const project = `${root}/${grant.projectId}`;
    directory = openSync(
      `${root}/${grant.projectId}`,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    if (realpathSync(project) !== project) fail();
    const relative = `/proc/self/fd/${directory}`;
    const check = (signal) => {
      signal?.throwIfAborted();
      if (
        !same(lstatSync(root), fstatSync(parent)) ||
        !same(lstatSync(project), fstatSync(directory)) ||
        realpathSync(project) !== project
      )
        fail();
    };
    const read = (name, signal) => {
      check(signal);
      if (!Object.hasOwn(limits, name)) fail();
      let fd;
      try {
        fd = openSync(
          `${relative}/${name}`,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        const info = fstatSync(fd);
        regular(info);
        if (info.size > limits[name]) fail();
        const buffer = Buffer.alloc(limits[name] + 1);
        let count = 0;
        while (count < buffer.length) {
          const size = readSync(fd, buffer, count, buffer.length - count, null);
          if (!size) break;
          count += size;
        }
        if (count > limits[name]) fail();
        check(signal);
        if (!unchanged(info, fstatSync(fd))) fail();
        return { content: text(buffer.subarray(0, count)), info };
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    };
    const authorize = (signal) => {
      const manifest = JSON.parse(read("project.json", signal).content);
      if (
        manifest.format !== "scenesparrow" ||
        manifest.formatVersion !== 1 ||
        manifest.projectId !== grant.projectId ||
        manifest.manuscript !== "manuscript.md"
      )
        fail();
    };
    authorize();
    const protect =
      (operation) =>
      (...args) => {
        try {
          return operation(...args);
        } catch {
          fail();
        }
      };
    const write = (name, content, signal, expected) => {
      authorize(signal);
      if (
        !grant.write ||
        !writable.has(name) ||
        typeof content !== "string" ||
        Buffer.byteLength(content) > limits[name] ||
        content.includes("\0") ||
        text(Buffer.from(content)) !== content
      )
        fail();
      let before;
      try {
        before = lstatSync(`${relative}/${name}`);
        regular(before);
        if (
          expected &&
          (!unchanged(expected.info, before) ||
            read(name, signal).content !== expected.content)
        )
          fail();
      } catch (error) {
        if (error.code !== "ENOENT" || name !== "outline.md" || expected)
          throw error;
      }
      const temporary = `${relative}/.agent-${randomUUID()}.tmp`;
      let fd;
      try {
        fd = openSync(
          temporary,
          constants.O_WRONLY |
            constants.O_CREAT |
            constants.O_EXCL |
            constants.O_NOFOLLOW,
          0o600,
        );
        const bytes = Buffer.from(content);
        let offset = 0;
        while (offset < bytes.length)
          offset += writeSync(fd, bytes, offset, bytes.length - offset);
        fsyncSync(fd);
        check(signal);
        let current;
        try {
          current = lstatSync(`${relative}/${name}`);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (before ? !current || !unchanged(before, current) : current) fail();
        if (current) regular(current);
        renameSync(temporary, `${relative}/${name}`);
        fsyncSync(directory);
        return `Saved ${name}`;
      } finally {
        if (fd !== undefined) closeSync(fd);
        try {
          unlinkSync(temporary);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    };
    return {
      read: protect((name, signal) => {
        authorize(signal);
        return read(name, signal).content;
      }),
      readWindow: protect((name, offset = 0, limit = 32 * 1024, signal) => {
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 32 * 1024
        )
          fail();
        authorize(signal);
        const { content } = read(name, signal);
        if (
          offset > content.length ||
          (offset > 0 && /[\uDC00-\uDFFF]/u.test(content[offset] ?? ""))
        )
          fail();
        let end = Math.min(offset + limit, content.length);
        if (end < content.length && /[\uDC00-\uDFFF]/u.test(content[end]))
          end++;
        return {
          text: content.slice(offset, end),
          next_offset: end < content.length ? end : null,
        };
      }),
      write: protect(write),
      edit: protect((name, oldText, newText, signal) => {
        if (
          !grant.write ||
          !writable.has(name) ||
          typeof oldText !== "string" ||
          !oldText.length ||
          typeof newText !== "string"
        )
          fail();
        authorize(signal);
        const before = read(name, signal);
        const offset = before.content.indexOf(oldText);
        if (offset < 0 || before.content.indexOf(oldText, offset + 1) !== -1)
          fail();
        return write(
          name,
          before.content.slice(0, offset) +
            newText +
            before.content.slice(offset + oldText.length),
          signal,
          before,
        );
      }),
      close() {
        closeSync(directory);
        closeSync(parent);
      },
    };
  } catch {
    if (directory !== undefined) closeSync(directory);
    if (parent !== undefined) closeSync(parent);
    fail();
  }
}
