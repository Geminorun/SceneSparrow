import test from "node:test";
import { protectsSource } from "../../packages/editor-ui/src/markdown/annotations.ts";
import assert from "node:assert/strict";
import {
  projectSource,
  sourceFromEditor,
  sourceBlocks,
  sourceTextRange,
} from "../../packages/editor-ui/src/markdown/source-projection.ts";

test("MOR-AC04: editing a sibling preserves individually protected list item bytes", () => {
  const source = "\ufeff# Plan\r\n\r\n* **locked 中文**\r\n* editable\r\n";
  const projection = projectSource(source);
  const doc = JSON.parse(
    JSON.stringify(projection.document, (key, value) =>
      key === "marks" && !value.length ? undefined : value,
    ),
  );
  doc.content[1].content[1].content[0].content[0].text = "new sibling";
  assert.equal(
    sourceFromEditor(projection, doc),
    source.replace("* editable", "- new sibling"),
  );
  const chosen = sourceBlocks(source).filter(
    (block) => block.type === "listItem",
  );
  assert.equal(
    source.slice(chosen[0].start, chosen[0].end),
    "* **locked 中文**",
  );
});

test("MOR-AC01: deleting all formatted outline content clears a retained empty heading and BOM", () => {
  for (const type of ["heading", "paragraph"]) {
    const projection = projectSource("\ufeff# Existing\r\n\r\n* Bullet\r\n");
    assert.equal(
      sourceFromEditor(projection, {
        type: "doc",
        content: [{ type, attrs: type === "heading" ? { level: 1 } : {} }],
      }),
      "",
    );
  }
  const blank = projectSource("\ufeff\r\n\r\n");
  assert.equal(sourceFromEditor(blank, blank.document), "\ufeff\r\n\r\n");
});

test("MOR-AC05: text selections map exactly through marks, repeated words, escapes and entities", () => {
  for (const [source, from, to, expected] of [
    ["A **bold** and plain tail", 2, 16, "**bold** and plain"],
    ["same same same", 5, 9, "same"],
    ["A \\*literal\\* and &amp; tail", 2, 11, "\\*literal\\*"],
    ["A `code` tail", 2, 6, "`code`"],
  ]) {
    const block = sourceBlocks(source)[0];
    const range = sourceTextRange(source, block, from, to);
    assert.equal(source.slice(range.start, range.end), expected, source);
  }
});

test("MOR-AC04: visual protection permits an ancestor rename and rejects structural moves and new-neighbor moves", () => {
  const before = "# Parent\n\nProtected\n\nAfter";
  const start = before.indexOf("Protected");
  const annotations = {
    locks: [
      {
        anchors: [
          { quote: "Protected", resolvedStart: start, resolvedEnd: start + 9 },
        ],
      },
    ],
    comments: [],
  };
  assert.equal(
    protectsSource(before, before.replace("Parent", "Renamed"), annotations),
    true,
  );
  assert.equal(
    protectsSource(
      before,
      before.replace("Protected", "# New parent\n\nProtected"),
      annotations,
    ),
    false,
  );
  assert.equal(
    protectsSource(
      "New neighbor\n\nProtected",
      "Protected\n\nNew neighbor",
      annotations,
    ),
    false,
  );
  assert.equal(
    protectsSource(before, before.replace("Protected", "Changed"), annotations),
    false,
  );
});

test("AWR-AC01: mixed visual Markdown preserves thematic break and untouched bytes", () => {
  for (const rule of ["---", "* * *", "___"]) {
    const source = `\ufeff# 中文 Outline\r\n\r\n${rule}\r\n\r\nA **bold** paragraph.\r\n\r\n* Parent\r\n  * *Nested* child\r\n\r\nTail.\r\n`;
    const projection = projectSource(source);
    assert.ok(projection);
    assert.equal(projection.document.content[1].type, "horizontalRule");
    assert.equal(sourceFromEditor(projection, projection.document), source);
    const document = structuredClone(projection.document);
    document.content.at(-1).content[0].text = "Edited tail.";
    assert.equal(
      sourceFromEditor(projection, document),
      source.replace("Tail.", "Edited tail."),
    );
  }
});

test("AWR-AC02: source comments highlight only anchored text through Markdown marks and shifted bytes", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(
    new URL("../../packages/editor-ui/package.json", import.meta.url),
  );
  const { Node, Schema } = require("@tiptap/pm/model");
  const { anchorRange, commentSpans } =
    await import("../../packages/editor-ui/src/markdown/editor-annotations.ts");
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "text*" },
      text: { group: "inline" },
    },
  });
  const source = "A **bold** and 中文 tail";
  const doc = Node.fromJSON(schema, {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "A bold and 中文 tail" }],
      },
    ],
  });
  const start = source.indexOf("**bold**");
  const end = source.indexOf(" tail");
  assert.deepEqual(commentSpans(doc, source, { start, end }), [
    { from: 3, to: 14 },
  ]);
  const anchor = {
    quote: "中文",
    resolvedStart: source.indexOf("中文"),
    resolvedEnd: source.indexOf("中文") + 6,
  };
  assert.deepEqual(anchorRange("Prefix\n\n" + source, anchor), {
    start: 23,
    end: 25,
  });
  assert.equal(
    anchorRange("中文 中文", { ...anchor, resolvedStart: 1, resolvedEnd: 2 }),
    null,
  );
});

test("MAI-AC01: blank nested items reopen and deletion preserves sibling markup bytes", async () => {
  const source =
    "\ufeff# 中文标题\r\n\r\n* **父项**\r\n\r\n  *\r\n  * *保留*\r\n* 兄弟\r\n\r\nTail\r\n";
  const projection = projectSource(source);
  assert.ok(projection);
  assert.equal(sourceFromEditor(projection, projection.document), source);
  const doc = structuredClone(projection.document);
  doc.content[1].content[0].content[1].content.splice(0, 1);
  const deleted = sourceFromEditor(projection, doc);
  assert.ok(projectSource(deleted));
  const blank = structuredClone(projection.document);
  blank.content[1].content[0].content[1].content[0].content[0].content = [];
  const blankSource = sourceFromEditor(projection, blank);
  assert.ok(projectSource(blankSource));
  assert.equal(
    projectSource(blankSource).document.content[1].content[0].content[1].content
      .length,
    2,
  );
  assert.match(deleted, /\* \*保留\*/);
  assert.match(deleted, /\* 兄弟/);
  const emptyParent = projectSource("-\n  - Child\n- Sibling");
  assert.ok(emptyParent);
  assert.equal(
    emptyParent.document.content[0].content[0].content[0].content.length,
    0,
  );
  assert.equal(
    sourceFromEditor(emptyParent, emptyParent.document),
    "-\n  - Child\n- Sibling",
  );
  const reopened = projectSource(deleted);
  assert.equal(sourceFromEditor(reopened, reopened.document), deleted);
});

test("MAI-AC01: selected nested parent deletion counts its complete subtree and prunes empty containers", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(
    new URL("../../packages/editor-ui/package.json", import.meta.url),
  );
  const { Node, Schema } = require("@tiptap/pm/model");
  const { blockDeletion } =
    await import("../../packages/editor-ui/src/markdown/editor-annotations.ts");
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "text*" },
      bulletList: { group: "block", content: "listItem+" },
      listItem: { content: "paragraph bulletList*" },
      text: { group: "inline" },
    },
  });
  const source = "- Parent\n  - Child\n    - Grandchild\n- Sibling";
  const doc = Node.fromJSON(schema, projectSource(source).document);
  const parent = blockDeletion(doc, source, [0]);
  assert.equal(parent.count, 3);
  assert.equal(parent.ranges.length, 1);
  const child = blockDeletion(doc, source, [1]);
  assert.equal(child.count, 2);
  assert.equal(child.ranges.length, 1);
  const all = blockDeletion(doc, source, [0, 3]);
  assert.equal(all.count, 4);
  assert.deepEqual(all.ranges, [{ from: 0, to: doc.content.size }]);
});

test("WWP-AC14: empty visual paragraphs do not shift later source anchors", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(
    new URL("../../packages/editor-ui/package.json", import.meta.url),
  );
  const { Node, Schema } = require("@tiptap/pm/model");
  const { editorBlocks, commentSpans } =
    await import("../../packages/editor-ui/src/markdown/editor-annotations.ts");
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "text*" },
      text: { group: "inline" },
    },
  });
  const source = "First\n\n\n\nSecond";
  const doc = Node.fromJSON(schema, {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "First" }] },
      { type: "paragraph" },
      { type: "paragraph", content: [{ type: "text", text: "Second" }] },
    ],
  });
  assert.deepEqual(
    editorBlocks(doc, source).map(({ block, position }) => [
      source.slice(block.start, block.end),
      doc.textBetween(
        position.textStart,
        position.textStart + position.textSize,
      ),
    ]),
    [
      ["First", "First"],
      ["Second", "Second"],
    ],
  );
  assert.deepEqual(commentSpans(doc, source, { start: 9, end: 15 }), [
    { from: 10, to: 16 },
  ]);
});
