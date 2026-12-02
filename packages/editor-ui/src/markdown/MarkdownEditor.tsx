import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Plugin } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import StarterKit from "@tiptap/starter-kit";
import { ApiError } from "@scenesparrow/platform-client";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import type {
  MarkdownAnnotations,
  MarkdownComment,
  MarkdownRange,
} from "@scenesparrow/contracts";
import { useNoticeOwner } from "../feedback/NotificationPresenter";
import type en from "../locales/en.json";
import { CanonicalIdentity } from "../manuscript/identity";
import type { CompositionActions } from "../project-session/composition-actions";
import {
  sourceTextRange,
  sourceFromEditor,
  utf8Offset,
  type SourceProjection,
} from "./source-projection";
import {
  anchorRange,
  editorBlocks,
  commentSpans,
  blockDeletion,
} from "./editor-annotations";

function lockRanges(source: string, annotations?: MarkdownAnnotations) {
  return (
    annotations?.locks.flatMap(({ anchors }) =>
      anchors.flatMap((anchor) => {
        const range = anchorRange(source, anchor);
        return range ? [range] : [];
      }),
    ) ?? []
  );
}

export function MarkdownEditor({
  projection,
  t,
  composition,
  changed,
  save,
  ready,
  scope = "markdown",
  autofocus = true,
  guard,
  selection,
  lock,
  comment,
  annotations,
}: {
  projection: SourceProjection;
  guard?: (source: string) => boolean;
  lock?: (ranges: MarkdownRange[], source: string, locked?: boolean) => void;
  comment?: (
    source: string,
    range: MarkdownRange,
    text: string,
    existing?: MarkdownComment,
    resolve?: boolean,
    question?: boolean,
  ) => Promise<MarkdownComment | undefined>;
  annotations?: MarkdownAnnotations;
  selection?: (
    ranges: { start: number; end: number }[],
    range: { start: number; end: number },
    source: string,
    explicit: boolean,
    text?: string,
  ) => void;
  scope?: string;
  autofocus?: boolean;
  t: typeof en;
  composition: CompositionActions;
  changed: (source: string) => void;
  save: () => void;
  ready: (editor: Editor | null) => void;
}) {
  const notice = useNoticeOwner();
  const shell = useRef<HTMLDivElement>(null);
  const [gutter, setGutter] = useState<
    {
      top: number;
      height: number;
      index: number;
      quote: string;
      range: MarkdownRange;
      source: string;
    }[]
  >([]);
  const controls = useMemo(() => {
    if (!gutter.length) return [];
    const ranges = lockRanges(gutter[0]!.source, annotations);
    return gutter.map((block) => ({
      ...block,
      locked: ranges.some(
        ({ start, end }) =>
          start <= block.range.start && end >= block.range.end,
      ),
    }));
  }, [gutter, annotations]);
  const [blockSelection, setBlockSelection] = useState<{
    source: string;
    indices: number[];
    anchor: number;
  } | null>(null);
  const blockSelectionRef = useRef(blockSelection);
  blockSelectionRef.current = blockSelection;
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const blockMenu = useRef<HTMLDivElement>(null);
  const [deletedCount, setDeletedCount] = useState(0);
  const capturedText = useRef<{
    source: string;
    from: number;
    to: number;
    range: MarkdownRange;
  } | null>(null);
  const [toolbar, setToolbar] = useState<{ left: number; top: number } | null>(
    null,
  );
  const [note, setNote] = useState<{
    source: string;
    range: MarkdownRange;
    from: number;
    to: number;
    left: number;
    top: number;
    existing?: MarkdownComment;
    question?: boolean;
  } | null>(null);
  const [notePosition, setNotePosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  const [noteText, setNoteText] = useState("");
  const noteTextRef = useRef(noteText);
  noteTextRef.current = noteText;
  const [hoveredBlock, setHoveredBlock] = useState(-1);
  const [noteBusy, setNoteBusy] = useState(false);
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const noteOpen = useRef(openNote);
  noteOpen.current = openNote;
  const callbacks = useRef({ changed, save, guard, selection });
  callbacks.current = { changed, save, guard, selection };
  const serialized = useRef<{ doc: ProseMirrorNode; source: string } | null>(
    null,
  );
  function serialize(doc: ProseMirrorNode) {
    if (serialized.current?.doc === doc) return serialized.current.source;
    const source = sourceFromEditor(projection, doc.toJSON());
    serialized.current = { doc, source };
    return source;
  }
  const editor = useEditor({
    extensions: [
      Extension.create({
        name: "markdownSourceGuard",
        addProseMirrorPlugins: () => [
          new Plugin({
            filterTransaction: (transaction) => {
              if (!transaction.docChanged) return true;
              try {
                const source = serialize(transaction.doc);
                if (
                  callbacks.current.guard &&
                  !callbacks.current.guard(source)
                ) {
                  queueMicrotask(() => notice.report("MARKDOWN_LOCKED"));
                  return false;
                }
                return true;
              } catch (error) {
                queueMicrotask(() =>
                  notice.report(
                    error instanceof Error &&
                      error.message === "DOCUMENT_TOO_LARGE"
                      ? "DOCUMENT_RESOURCE_LIMIT"
                      : "MARKDOWN_VISUAL_EDIT_UNSUPPORTED",
                  ),
                );
                return false;
              }
            },
          }),
        ],
      }),
      Extension.create({
        name: "markdownAnnotations",
        addProseMirrorPlugins: () => [
          new Plugin({
            props: {
              decorations(state) {
                const source = serialize(state.doc);
                const blocks = editorBlocks(state.doc, source);
                const decorations: Decoration[] = [];
                const lockedRanges = lockRanges(source, annotationsRef.current);
                for (const [index, { block, position }] of blocks.entries()) {
                  const locked = lockedRanges.some(
                    ({ start, end }) =>
                      start <= block.start && end >= block.end,
                  );
                  const selected =
                    blockSelectionRef.current?.source === source &&
                    blockSelectionRef.current.indices.includes(index);
                  decorations.push(
                    Decoration.node(
                      position.start,
                      position.start + position.size,
                      {
                        class: `${locked ? "markdown-locked-block" : "markdown-lockable-block"}${selected ? " markdown-selected-block" : ""}`,
                        "data-lock-block": String(index),
                      },
                    ),
                  );
                }
                for (const comment of annotationsRef.current?.comments ?? []) {
                  if (comment.status !== "open") continue;
                  const range = anchorRange(source, comment.anchor);
                  if (!range) continue;
                  const spans = commentSpans(state.doc, source, range, blocks);
                  for (const span of spans)
                    decorations.push(
                      Decoration.inline(span.from, span.to, {
                        class: "markdown-comment-highlight",
                        "data-comment-id": comment.id,
                      }),
                    );
                  const last = spans.at(-1);
                  if (last)
                    decorations.push(
                      Decoration.widget(
                        last.to,
                        () => {
                          const button = document.createElement("button");
                          button.type = "button";
                          button.className = "markdown-comment-marker";
                          button.setAttribute(
                            "aria-label",
                            `${t.markdownComments}: ${comment.text}`,
                          );
                          const icon = document.createElementNS(
                            "http://www.w3.org/2000/svg",
                            "svg",
                          );
                          icon.setAttribute("viewBox", "0 0 24 24");
                          icon.setAttribute("aria-hidden", "true");
                          const path = document.createElementNS(
                            icon.namespaceURI,
                            "path",
                          );
                          path.setAttribute("d", "M4 4h16v12H9l-5 4z");
                          icon.append(path);
                          button.append(icon);
                          button.addEventListener("mousedown", (event) =>
                            event.preventDefault(),
                          );
                          button.addEventListener("click", () =>
                            noteOpen.current(comment),
                          );
                          return button;
                        },
                        { key: `${comment.id}:${comment.text}`, side: 1 },
                      ),
                    );
                }
                return DecorationSet.create(state.doc, decorations);
              },
            },
          }),
        ],
      }),
      StarterKit.configure({
        codeBlock: false,
        blockquote: false,
        strike: false,
        underline: false,
        link: false,
        trailingNode: false,
      }),
      CanonicalIdentity.configure({
        attributeName: "blockId",
        types: [
          "paragraph",
          "heading",
          "bulletList",
          "orderedList",
          "listItem",
          "horizontalRule",
        ],
      }),
    ],
    content: projection.document,
    editorProps: {
      attributes: {
        id:
          scope === "markdown" ? "markdown-editor" : "markdown-outline-editor",
        role: "textbox",
        "aria-label": t.markdownText,
        "aria-multiline": "true",
      },
      handleKeyDown: (_view, event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "s"
        ) {
          event.preventDefault();
          callbacks.current.save();
          return true;
        }
        if (event.key === "Escape" && blockSelectionRef.current) {
          event.preventDefault();
          chooseBlocks(null);
          return true;
        }
        if (
          (event.key === "Delete" || event.key === "Backspace") &&
          blockSelectionRef.current &&
          !event.isComposing &&
          event.keyCode !== 229 &&
          !composing.current
        ) {
          event.preventDefault();
          deleteBlocks();
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        compositionstart: () => {
          composing.current = true;
          clearTimeout(settle.current);
          capturedText.current = null;
          setToolbar(null);
          composition.composition(scope, true);
          return false;
        },
        compositionend: () => {
          queueMicrotask(() => {
            sync();
            composing.current = false;
            composition.composition(scope, false);
            if (editor) selected(editor);
          });
          return false;
        },
        blur: () => {
          composition.blur(scope, () => {
            sync();
            composition.composition(scope, false);
          });
          return false;
        },
      },
    },
    onSelectionUpdate: ({ editor }) => {
      chooseBlocks(null);
      selected(editor);
    },
    onUpdate: ({ editor }) => {
      chooseBlocks(null);
      capturedText.current = null;
      callbacks.current.changed(serialize(editor.state.doc));
      selected(editor);
    },
  });
  function selected(editor: Editor) {
    if (!callbacks.current.selection) return;
    const source = serialize(editor.state.doc);
    const mapping = editorBlocks(editor.state.doc, source);
    const blocks = mapping.map(({ block }) => block);
    const positions = mapping.map(({ position }) => position);
    const { from, to, empty } = editor.state.selection;
    const chosen = blocks
      .filter((_, index) => {
        const p = positions[index];
        return (
          p &&
          (empty
            ? from > p.start && from < p.end
            : from < p.end && to > p.start)
        );
      })
      .map((block) => ({
        start: utf8Offset(source, block.start),
        end: utf8Offset(source, block.end),
      }));
    if (chosen.length) {
      let range = { start: chosen[0]!.start, end: chosen.at(-1)!.end };
      if (!empty) {
        const indices = blocks
          .map((block, index) => ({ block, position: positions[index] }))
          .filter(
            ({ position }) =>
              position && from < position.end && to > position.start,
          );
        const first = indices[0],
          last = indices.at(-1);
        if (first?.position && last?.position) {
          const start = sourceTextRange(
            source,
            first.block,
            from - first.position.textStart,
            to - first.position.textStart,
          );
          const end = sourceTextRange(
            source,
            last.block,
            from - last.position.textStart,
            to - last.position.textStart,
          );
          if (!start || !end) range = { start: 0, end: 0 };
          else
            range = {
              start: utf8Offset(source, start.start),
              end: utf8Offset(source, end.end),
            };
        }
      }
      capturedText.current =
        !empty && range.end > range.start ? { source, from, to, range } : null;
      callbacks.current.selection(
        chosen,
        range,
        source,
        !empty,
        empty ? "" : editor.state.doc.textBetween(from, to, "\n", "\n"),
      );
    } else {
      capturedText.current = null;
      callbacks.current.selection([], { start: 0, end: 0 }, source, !empty);
    }
    clearTimeout(settle.current);
    setToolbar(null);
    if (!empty && !composing.current)
      settle.current = setTimeout(() => {
        if (composing.current || editor.state.selection.empty) return;
        measureToolbar();
      }, 160);
  }
  function chooseBlocks(value: typeof blockSelection) {
    const previous = blockSelectionRef.current;
    if (
      previous === value ||
      (previous &&
        value &&
        previous.source === value.source &&
        previous.anchor === value.anchor &&
        previous.indices.length === value.indices.length &&
        previous.indices.every((index, i) => index === value.indices[i]))
    )
      return;
    blockSelectionRef.current = value;
    setBlockSelection(value);
    setMenu(null);
    if (value) {
      clearTimeout(settle.current);
      capturedText.current = null;
      setToolbar(null);
    }
    if (editor && !editor.isDestroyed)
      editor.view.dispatch(editor.state.tr.setMeta("blockSelection", true));
  }
  function blockRanges() {
    if (!editor || !blockSelectionRef.current) return [];
    const chosen = blockSelectionRef.current;
    if (serialize(editor.state.doc) !== chosen.source) return [];
    return editorBlocks(editor.state.doc, chosen.source)
      .filter((_, index) => chosen.indices.includes(index))
      .map(({ block }) => ({
        start: utf8Offset(chosen.source, block.start),
        end: utf8Offset(chosen.source, block.end),
      }));
  }
  function pickBlock(index: number, shift = false, toggle = false) {
    if (!editor) return;
    const source = serialize(editor.state.doc);
    const previous =
      blockSelectionRef.current?.source === source
        ? blockSelectionRef.current
        : null;
    const anchor = previous?.anchor ?? index;
    const indices = shift
      ? Array.from(
          { length: Math.abs(index - anchor) + 1 },
          (_, i) => Math.min(index, anchor) + i,
        )
      : toggle && previous
        ? previous.indices.includes(index)
          ? previous.indices.filter((value) => value !== index)
          : [...previous.indices, index]
        : [index];
    chooseBlocks(
      indices.length
        ? { source, indices, anchor: shift ? anchor : index }
        : null,
    );
  }
  function deleteBlocks() {
    const chosen = blockSelectionRef.current;
    if (!editor || !chosen || chosen.source !== serialize(editor.state.doc))
      return;
    const deletion = blockDeletion(
      editor.state.doc,
      chosen.source,
      chosen.indices,
    );
    let transaction = closeHistory(editor.state.tr);
    for (const range of deletion.ranges)
      transaction = transaction.delete(range.from, range.to);
    const source = serialize(transaction.doc);
    if (callbacks.current.guard && !callbacks.current.guard(source)) {
      notice.report("MARKDOWN_LOCKED");
      return;
    }
    editor.view.dispatch(transaction);
    editor.view.dispatch(closeHistory(editor.state.tr));
    setDeletedCount(deletion.count);
    chooseBlocks(null);
    editor.view.dom.focus({ preventScroll: true });
  }
  function insideBlockSelection(target: HTMLElement) {
    const indices = blockSelectionRef.current?.indices ?? [];
    let block = target.closest("[data-lock-block]");
    while (block) {
      if (indices.includes(Number(block.getAttribute("data-lock-block"))))
        return true;
      block = block.parentElement?.closest("[data-lock-block]") ?? null;
    }
    return false;
  }
  function menuLock(locked: boolean) {
    const chosen = blockSelectionRef.current;
    const ranges = blockRanges();
    if (chosen && ranges.length) lock?.(ranges, chosen.source, locked);
    setMenu(null);
  }
  function measureToolbar() {
    const captured = capturedText.current;
    if (
      !editor ||
      !captured ||
      captured.source !== serialize(editor.state.doc) ||
      composing.current
    ) {
      setToolbar(null);
      return;
    }
    const start = editor.view.coordsAtPos(captured.from);
    const end = editor.view.coordsAtPos(captured.to);
    const main = shell.current
      ?.closest(".manuscript-main")
      ?.getBoundingClientRect();
    const top = Math.max(0, main?.top ?? 0);
    const bottom = Math.min(
      window.innerHeight,
      main?.bottom ?? window.innerHeight,
    );
    const visible =
      Math.max(start.bottom, end.bottom) > top &&
      Math.min(start.top, end.top) < bottom;
    setToolbar(visible ? placement(captured.to, 168, 44) : null);
  }
  function placement(pos: number, width: number, height: number) {
    if (!editor) return { left: 0, top: 0 };
    const coords = editor.view.coordsAtPos(pos);
    const main = shell.current
      ?.closest(".manuscript-main")
      ?.getBoundingClientRect();
    const right = Math.min(
      window.innerWidth - 8,
      main?.right ?? window.innerWidth - 8,
    );
    const left = Math.max(8, main?.left ?? 8);
    const bottom = Math.min(
      window.innerHeight - 8,
      main?.bottom ?? window.innerHeight - 8,
    );
    const top = Math.max(8, main?.top ?? 8);
    return {
      left: Math.max(left, Math.min(coords.left, right - width)),
      top: Math.max(top, Math.min(coords.bottom + 6, bottom - height)),
    };
  }
  function openNote(existing?: MarkdownComment, question = existing?.question) {
    if (!editor || composing.current) return;
    const source = serialize(editor.state.doc);
    const { from, to } = editor.state.selection;
    let range: MarkdownRange | undefined;
    let passage = { from, to };
    if (existing) {
      const anchor = anchorRange(source, existing.anchor);
      const spans = anchor && commentSpans(editor.state.doc, source, anchor);
      if (!anchor || !spans?.length) return;
      range = {
        start: utf8Offset(source, anchor.start),
        end: utf8Offset(source, anchor.end),
      };
      passage = { from: spans[0]!.from, to: spans.at(-1)!.to };
    } else {
      const captured = capturedText.current;
      if (
        !captured ||
        captured.source !== source ||
        editor.state.selection.from !== captured.from ||
        editor.state.selection.to !== captured.to
      ) {
        setToolbar(null);
        return;
      }
      range = captured.range;
      passage = { from: captured.from, to: captured.to };
    }
    setNotePosition(null);
    setNote({
      source,
      range,
      question: !!question,
      ...passage,
      ...placement(passage.to, 300, 244),
      ...(existing ? { existing } : {}),
    });
    setNoteText(existing?.text ?? "");
    setToolbar(null);
  }
  function closeNote(captured = note, restoreFocus = true) {
    if (!captured || !editor || noteRef.current !== captured) return;
    const { from, to } = captured;
    setNote(null);
    if (restoreFocus && serialize(editor.state.doc) === captured.source) {
      editor.commands.setTextSelection({ from, to });
      editor.view.dom.focus({ preventScroll: true });
    }
  }
  async function saveNote(resolve = false) {
    if (!note || !comment || noteBusy) return;
    const captured = note;
    setNoteBusy(true);
    try {
      await composition.run(`inline-comment:${scope}`, async () => {
        if (editor?.isDestroyed || noteRef.current !== captured) return;
        if (serialize(editor!.state.doc) !== captured.source)
          throw new ApiError("MARKDOWN_CONFLICT");
        const input = noteTextRef.current;
        const saved = await comment(
          captured.source,
          captured.range,
          input,
          captured.existing,
          resolve,
          captured.question,
        );
        if (editor?.isDestroyed || noteRef.current !== captured) return;
        if (noteTextRef.current !== input) {
          const { existing: _old, ...retained } = captured;
          setNote({
            ...retained,
            ...(saved?.status === "open" ? { existing: saved } : {}),
          });
          return;
        }
        const focused =
          document.activeElement === document.body ||
          (document.activeElement instanceof HTMLElement &&
            !!document.activeElement.closest(".markdown-inline-comment"));
        closeNote(captured, focused);
      });
    } catch (failure) {
      notice.report(failure);
    } finally {
      setNoteBusy(false);
    }
  }
  useEffect(() => {
    if (!menu) return;
    blockMenu.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (
        !(event.target as HTMLElement).closest(
          ".markdown-block-menu,.markdown-block-controls,.markdown-block-selection-summary",
        )
      )
        setMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu]);
  useEffect(() => {
    if (note) noteInput.current?.focus();
  }, [note]);

  function sync() {
    if (editor) callbacks.current.changed(serialize(editor.state.doc));
  }
  useLayoutEffect(() => {
    const view = editor?.view;
    // Focus the mounted view before an edit can change its selection.
    if (autofocus && view?.dom.isConnected) view.focus();
  }, [editor, autofocus]);
  useEffect(() => {
    ready(editor);
    if (editor) selected(editor);
    return () => {
      ready(null);
      composition.composition(scope, false);
    };
  }, [editor]);
  useEffect(() => {
    if (editor) editor.view.dom.setAttribute("aria-label", t.markdownText);
  }, [editor, t.markdownText]);
  useEffect(() => {
    if (!editor || !shell.current) return;
    editor.view.dispatch(editor.state.tr.setMeta("annotations", true));
    const measure = () => {
      if (!shell.current) return;
      const origin = shell.current.getBoundingClientRect();
      // Hidden editors stay mounted, but their zero positions would stack the controls.
      if (origin.height === 0) {
        setGutter([]);
        return;
      }
      const source = serialize(editor.state.doc);
      measureToolbar();
      const open = noteRef.current;
      if (open && open.source === source)
        setNotePosition(placement(open.to, 300, 244));
      setGutter(
        editorBlocks(editor.state.doc, source).flatMap(
          ({ block, position }, index) => {
            const dom = editor.view.nodeDOM(position.start);
            if (!(dom instanceof HTMLElement)) return [];
            const box = dom.getBoundingClientRect();
            return [
              {
                top: box.top - origin.top,
                height: box.height,
                index,
                quote: source.slice(block.start, block.end),
                source,
                range: {
                  start: block.start,
                  end: block.end,
                },
              },
            ];
          },
        ),
      );
    };
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    editor.on("update", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(shell.current);
    shell.current
      .closest(".manuscript-main")
      ?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      observer.disconnect();
      editor.off("update", schedule);
      shell.current
        ?.closest(".manuscript-main")
        ?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [editor, annotations]);
  useEffect(
    () => () => {
      clearTimeout(settle.current);
      composition.composition(`inline-comment:${scope}:input`, false);
      composition.cancel(`inline-comment:${scope}`);
    },
    [],
  );
  return (
    <div
      className="markdown-editor-shell"
      ref={shell}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setMenu(null);
          chooseBlocks(null);
        }
        if (
          (event.key === "Delete" || event.key === "Backspace") &&
          blockSelectionRef.current &&
          !(event.target as HTMLElement).closest(".tiptap,textarea") &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          deleteBlocks();
        }
      }}
      onMouseDown={(event) => {
        const target = (event.target as HTMLElement).closest(
          "[data-lock-block]",
        );
        if (
          event.button === 2 &&
          target &&
          insideBlockSelection(event.target as HTMLElement)
        )
          event.preventDefault();
        if (
          event.button === 0 &&
          (event.target as HTMLElement).closest(".tiptap")
        )
          chooseBlocks(null);
      }}
      onContextMenu={(event) => {
        const target = (event.target as HTMLElement).closest(
          "[data-lock-block]",
        );
        if (!editor || !target) return;
        event.preventDefault();
        const index = Number(target.getAttribute("data-lock-block"));
        const chosen = blockSelectionRef.current;
        if (!chosen || !insideBlockSelection(event.target as HTMLElement)) {
          const source = serialize(editor.state.doc);
          const text = capturedText.current;
          const indices =
            text?.source === source
              ? editorBlocks(editor.state.doc, source).flatMap(
                  ({ position }, i) =>
                    text.from < position.end && text.to > position.start
                      ? [i]
                      : [],
                )
              : [];
          if (indices.includes(index))
            chooseBlocks({ source, indices, anchor: indices[0]! });
          else pickBlock(index);
        }
        setMenu({
          left: Math.max(8, Math.min(event.clientX, window.innerWidth - 240)),
          top: Math.max(8, Math.min(event.clientY, window.innerHeight - 180)),
        });
      }}
      onMouseLeave={() => setHoveredBlock(-1)}
      onMouseMove={(event) => {
        const target = (event.target as HTMLElement).closest(
          "[data-lock-block]",
        );
        setHoveredBlock(
          target ? Number(target.getAttribute("data-lock-block")) : -1,
        );
      }}
    >
      <EditorContent editor={editor} />
      {toolbar && !note && (
        <div
          className="markdown-selection-toolbar"
          role="toolbar"
          aria-label={t.markdownSelectionActions}
          style={toolbar}
          onMouseDown={(event) => event.preventDefault()}
        >
          <button onClick={() => openNote(undefined, true)}>
            {t.markdownAsk}
          </button>
          <button onClick={() => openNote()}>{t.markdownCommentAction}</button>
        </div>
      )}
      {lock &&
        controls.map((block) => (
          <div
            key={block.index}
            className={`markdown-block-controls${block.locked ? " is-locked" : ""}${block.index === hoveredBlock ? " is-hovered" : ""}`}
            data-lock-block={block.index}
            style={{ top: block.top, height: block.height }}
          >
            <button
              aria-label={
                block.locked ? t.markdownUnlockBlock : t.markdownLockBlock
              }
              title={`${block.locked ? t.markdownUnlockBlock : t.markdownLockBlock}: ${block.quote}`}
              className={block.locked ? "markdown-lock-marker" : undefined}
              onMouseDown={(event) => event.preventDefault()}
              aria-pressed={block.locked}
              onClick={(event) => {
                if (event.shiftKey || event.ctrlKey || event.metaKey)
                  pickBlock(
                    block.index,
                    event.shiftKey,
                    event.ctrlKey || event.metaKey,
                  );
                else {
                  chooseBlocks(null);
                  lock(
                    [
                      {
                        start: utf8Offset(block.source, block.range.start),
                        end: utf8Offset(block.source, block.range.end),
                      },
                    ],
                    block.source,
                    !block.locked,
                  );
                }
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "ArrowDown" ||
                  (event.shiftKey && event.key === "F10")
                ) {
                  event.preventDefault();
                  if (!blockSelectionRef.current?.indices.includes(block.index))
                    pickBlock(block.index);
                  setMenu(
                    placement(
                      editorBlocks(editor!.state.doc, block.source)[
                        block.index
                      ]!.position.start,
                      240,
                      180,
                    ),
                  );
                }
              }}
            >
              <WorkspaceIcon name={block.locked ? "lock" : "unlock"} />
            </button>
          </div>
        ))}
      <span className="visually-hidden" role="status">
        {deletedCount > 0
          ? t.markdownBlocksDeleted.replace("{count}", String(deletedCount))
          : ""}
      </span>
      {blockSelection && blockSelection.indices.length > 1 && (
        <div className="markdown-block-selection-summary" role="status">
          {t.markdownBlocksSelected.replace(
            "{count}",
            String(blockSelection.indices.length),
          )}
          <button
            onClick={() =>
              setMenu(
                menu
                  ? null
                  : placement(
                      editorBlocks(editor!.state.doc, blockSelection.source)[
                        blockSelection.indices[0]!
                      ]!.position.start,
                      240,
                      180,
                    ),
              )
            }
          >
            {t.markdownBlockActions}
          </button>
        </div>
      )}
      {menu &&
        blockSelection &&
        (() => {
          const ranges = blockRanges();
          const source = blockSelection.source;
          const anchors =
            annotations?.locks
              .flatMap((value) => value.anchors)
              .flatMap((anchor) => {
                const range = anchorRange(source, anchor);
                return range
                  ? [
                      {
                        start: utf8Offset(source, range.start),
                        end: utf8Offset(source, range.end),
                      },
                    ]
                  : [];
              }) ?? [];
          const unlocked = ranges.filter(
            (range) =>
              !anchors.some(
                (anchor) =>
                  anchor.start === range.start && anchor.end === range.end,
              ),
          ).length;
          const locked = ranges.length - unlocked;
          const count = blockDeletion(
            editor!.state.doc,
            source,
            blockSelection.indices,
          ).count;
          return (
            <div
              className="markdown-block-menu"
              ref={blockMenu}
              onKeyDown={(event) => {
                if (
                  !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
                )
                  return;
                event.preventDefault();
                const items = [
                  ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    "button:not(:disabled)",
                  ),
                ];
                const current = items.indexOf(
                  document.activeElement as HTMLButtonElement,
                );
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? items.length - 1
                      : (current +
                          (event.key === "ArrowDown" ? 1 : -1) +
                          items.length) %
                        items.length;
                items[next]?.focus();
              }}
              role="menu"
              aria-label={t.markdownBlockActions}
              style={menu}
            >
              <button
                role="menuitem"
                disabled={!unlocked}
                onClick={() => menuLock(true)}
              >
                {t.markdownLockCount.replace("{count}", String(unlocked))}
              </button>
              <button
                role="menuitem"
                disabled={!locked}
                onClick={() => menuLock(false)}
              >
                {t.markdownUnlockCount.replace("{count}", String(locked))}
              </button>
              <button role="menuitem" onClick={deleteBlocks}>
                {t.markdownDeleteCount.replace("{count}", String(count))}
              </button>
            </div>
          );
        })()}
      {note && (
        <div
          className="markdown-inline-comment"
          role="dialog"
          aria-label={note.question ? t.agentQuestion : t.markdownComments}
          style={notePosition ?? { left: note.left, top: note.top }}
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              !event.nativeEvent.isComposing &&
              !composing.current
            ) {
              event.preventDefault();
              event.stopPropagation();
              closeNote();
            }
          }}
        >
          <label>
            {note.question ? t.agentQuestion : t.markdownCommentText}
            <textarea
              ref={noteInput}
              value={noteText}
              maxLength={16384}
              onChange={(event) => setNoteText(event.target.value)}
              onCompositionStart={() => {
                composing.current = true;
                composition.composition(`inline-comment:${scope}:input`, true);
              }}
              onCompositionEnd={() => {
                composing.current = false;
                composition.composition(`inline-comment:${scope}:input`, false);
              }}
              onBlur={() =>
                composition.blur(`inline-comment:${scope}:input`, () => {
                  composing.current = false;
                  composition.composition(
                    `inline-comment:${scope}:input`,
                    false,
                  );
                })
              }
            />
          </label>
          <div className="markdown-inline-comment-actions">
            <button
              disabled={noteBusy || !noteText.trim()}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void saveNote()}
            >
              {t.markdownSave}
            </button>
            {note.existing && (
              <button
                disabled={noteBusy}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void saveNote(true)}
              >
                {t.markdownResolveComment}
              </button>
            )}
            <button disabled={noteBusy} onClick={() => closeNote()}>
              {t.close}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
