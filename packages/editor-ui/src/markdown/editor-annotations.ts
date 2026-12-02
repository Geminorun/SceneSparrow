import type { Node } from "@tiptap/pm/model";
import type { MarkdownAnchor } from "@scenesparrow/contracts";
import {
  sourceBlocks,
  sourceTextRange,
  utf16Offset,
} from "./source-projection";

type EditorBlock = {
  block: ReturnType<typeof sourceBlocks>[number];
  position: {
    start: number;
    end: number;
    textStart: number;
    size: number;
    textSize: number;
  };
};
const blockMaps = new WeakMap<
  Node,
  { source: string; blocks: EditorBlock[] }
>();
export function editorBlocks(doc: Node, source: string): EditorBlock[] {
  const cached = blockMaps.get(doc);
  if (cached?.source === source) return cached.blocks;
  const blocks = sourceBlocks(source);
  const positions: {
    start: number;
    end: number;
    textStart: number;
    size: number;
    textSize: number;
  }[] = [];
  doc.descendants((node, pos, parent) => {
    if (
      node.type.name === "heading" ||
      node.type.name === "listItem" ||
      (node.type.name === "paragraph" &&
        parent?.type.name === "doc" &&
        node.content.size > 0)
    ) {
      const item = node.type.name === "listItem";
      positions.push({
        start: pos,
        textStart: pos + (item ? 2 : 1),
        end: pos + (item ? node.firstChild!.nodeSize + 1 : node.nodeSize),
        size: node.nodeSize,
        textSize: item ? node.firstChild!.content.size : node.content.size,
      });
    }
  });
  const mapping = blocks
    .map((block, index) => ({ block, position: positions[index]! }))
    .filter(({ position }) => position);
  blockMaps.set(doc, { source, blocks: mapping });
  return mapping;
}

export function anchorRange(source: string, anchor: MarkdownAnchor) {
  if (anchor.resolvedStart === null || anchor.resolvedEnd === null) return null;
  const start = utf16Offset(source, anchor.resolvedStart);
  const end = utf16Offset(source, anchor.resolvedEnd);
  if (source.slice(start, end) === anchor.quote) return { start, end };
  const first = source.indexOf(anchor.quote);
  return first >= 0 && source.indexOf(anchor.quote, first + 1) < 0
    ? { start: first, end: first + anchor.quote.length }
    : null;
}

/** Source spans may include mark delimiters; highlight only their displayed text. */
export function commentSpans(
  doc: Node,
  source: string,
  range: { start: number; end: number },
  blocks = editorBlocks(doc, source),
) {
  return blocks.flatMap(({ block, position }) => {
    if (range.start >= block.contentEnd || range.end <= block.start) return [];
    function boundary(offset: number, end: boolean) {
      let low = 0,
        high = position.textSize;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const span = sourceTextRange(source, block, mid, mid + 1);
        if (span && (end ? span.start < offset : span.end <= offset))
          low = mid + 1;
        else high = mid;
      }
      return low;
    }
    const from = position.textStart + boundary(range.start, false);
    const to = position.textStart + boundary(range.end, true);
    return from < to ? [{ from, to }] : [];
  });
}

/** Remove list containers only when their last selected item disappears. */
export function blockDeletion(doc: Node, source: string, indices: number[]) {
  const blocks = editorBlocks(doc, source);
  const chosen = new Set(indices.map((index) => blocks[index]?.position.start));
  const ranges: { from: number; to: number }[] = [];
  function visit(node: Node, pos: number): boolean {
    if (node.type.name !== "doc" && chosen.has(pos)) return true;
    if (
      node.type.name !== "doc" &&
      node.type.name !== "bulletList" &&
      node.type.name !== "orderedList" &&
      node.type.name !== "listItem"
    )
      return false;
    const children: { node: Node; pos: number; removed: boolean }[] = [];
    node.forEach((child, offset) => {
      const start = pos + (node.type.name === "doc" ? 0 : 1) + offset;
      children.push({ node: child, pos: start, removed: visit(child, start) });
    });
    const list =
      node.type.name === "bulletList" || node.type.name === "orderedList";
    if (list && children.every((child) => child.removed)) return true;
    for (const child of children)
      if (child.removed)
        ranges.push({ from: child.pos, to: child.pos + child.node.nodeSize });
    return false;
  }
  visit(doc, 0);
  const roots = ranges.filter(
    (range) =>
      !ranges.some(
        (parent) =>
          parent !== range &&
          parent.from <= range.from &&
          parent.to >= range.to,
      ),
  );
  const count = blocks.filter(({ position }) =>
    roots.some(
      (range) =>
        position.start >= range.from &&
        position.start + position.size <= range.to,
    ),
  ).length;
  return { ranges: roots.sort((a, b) => b.from - a.from), count };
}
