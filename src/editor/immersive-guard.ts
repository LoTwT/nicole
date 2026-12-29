import {
  deleteCharBackward,
  deleteGroupBackward,
} from "@codemirror/commands";
import { deleteMarkupBackward } from "@codemirror/lang-markdown";
import {
  ensureSyntaxTree,
  forceParsing,
  syntaxTree,
  syntaxTreeAvailable,
} from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  Prec,
  type Extension,
  type SelectionRange,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

import { isMac, type AppPlatform } from "../app/platform";
import { frontmatterEnd } from "./markdown-context";
import type { EditorMode } from "./types";

const leadingMarkNames = new Set([
  "HeaderMark",
  "QuoteMark",
  "ListMark",
  "TaskMarker",
]);

export interface LeadingMarkInfo {
  start: number;
  contentStart: number;
  block: boolean;
}

interface LeadingMark {
  to: number;
  hidden: boolean;
}

function mayHaveLeadingMark(
  state: EditorState,
  line: { from: number; to: number },
) {
  let pos = line.from;
  while (
    pos < line.to &&
    (state.sliceDoc(pos, pos + 1) === " " ||
      state.sliceDoc(pos, pos + 1) === "\t")
  ) {
    pos++;
  }
  if (pos >= line.to) return false;
  const first = state.sliceDoc(pos, pos + 1);
  return (
    first === "#" ||
    first === ">" ||
    first === "-" ||
    first === "*" ||
    first === "+" ||
    first === "[" ||
    first === "=" ||
    (first >= "0" && first <= "9")
  );
}

export function leadingMarkInfo(
  state: EditorState,
  line: { from: number; to: number },
): LeadingMarkInfo {
  const none: LeadingMarkInfo = {
    start: line.from,
    contentStart: line.from,
    block: false,
  };
  const metadataEnd = frontmatterEnd(state) ?? 0;
  if (line.from < metadataEnd) return none;
  if (!mayHaveLeadingMark(state, line)) return none;

  const tree = ensureSyntaxTree(state, line.to, 20) ?? syntaxTree(state);
  const marks = new Map<number, LeadingMark>();
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      if (node.from < line.from || node.from > line.to) return;
      if (!leadingMarkNames.has(node.name)) return;
      let hidden = true;
      if (node.name === "ListMark") {
        const text = state.sliceDoc(node.from, node.to);
        const task = node.node.parent?.getChild("Task") !== null;
        hidden = task || /[-*+]/.test(text);
      }
      if (!marks.has(node.from)) marks.set(node.from, { to: node.to, hidden });
    },
  });

  let pos = line.from;
  let contentStart = line.from;
  let block = false;
  for (;;) {
    while (
      pos < line.to &&
      (state.sliceDoc(pos, pos + 1) === " " ||
        state.sliceDoc(pos, pos + 1) === "\t")
    ) {
      pos++;
    }
    contentStart = pos;
    const mark = marks.get(pos);
    if (mark === undefined) {
      return { start: block ? pos : line.from, contentStart, block };
    }
    block = true;
    if (!mark.hidden) {
      let scan = mark.to;
      for (;;) {
        while (
          scan < line.to &&
          (state.sliceDoc(scan, scan + 1) === " " ||
            state.sliceDoc(scan, scan + 1) === "\t")
        ) {
          scan++;
        }
        const next = marks.get(scan);
        if (next === undefined || !next.hidden) {
          return { start: pos, contentStart: scan, block: true };
        }
        scan = next.to;
      }
    }
    pos = mark.to;
    contentStart = pos;
  }
}

const blockNodeNames = new Set([
  "Blockquote",
  "BulletList",
  "OrderedList",
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
]);

export function startsBlockAtLine(
  state: EditorState,
  line: { from: number; to: number },
) {
  const tree = ensureSyntaxTree(state, line.to, 20) ?? syntaxTree(state);
  const text = state.sliceDoc(line.from, line.to);
  const firstContent = line.from + (text.length - text.trimStart().length);
  const outermost = { from: -1 };
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      if (outermost.from !== -1) return;
      if (!blockNodeNames.has(node.name)) return;
      if (node.from > firstContent || node.to <= line.from) return;
      outermost.from = node.from;
    },
  });
  return outermost.from >= line.from;
}

function clampImmersiveSelection(
  state: EditorState,
  selection: EditorSelection,
): EditorSelection {
  let ranges: SelectionRange[] | null = null;
  for (let index = 0; index < selection.ranges.length; index++) {
    const range = selection.ranges[index]!;
    if (!range.empty) continue;
    const line = state.doc.lineAt(range.head);
    const { start } = leadingMarkInfo(state, line);
    if (range.head >= start) continue;
    ranges ??= selection.ranges.slice();
    ranges[index] = EditorSelection.cursor(
      start,
      range.assoc,
      range.bidiLevel ?? undefined,
      range.goalColumn,
    );
  }
  return ranges === null
    ? selection
    : EditorSelection.create(ranges, selection.mainIndex);
}

function boundaryAt(
  state: EditorState,
  range: SelectionRange,
): { line: { from: number; to: number }; start: number } | null {
  if (!range.empty) return null;
  const line = state.doc.lineAt(range.head);
  const { start } = leadingMarkInfo(state, line);
  if (start === line.from || range.head !== start) return null;
  return { line, start };
}

function cursorCharLeftImmersive(view: EditorView): boolean {
  if (view.compositionStarted || view.composing) return false;
  const selection = view.state.selection;
  const ranges = selection.ranges.map((range) => {
    if (!range.empty) return EditorSelection.cursor(range.from);
    const boundary = boundaryAt(view.state, range);
    if (!boundary) return view.moveByChar(range, false);
    if (boundary.line.from === 0) {
      return EditorSelection.cursor(
        boundary.start,
        range.assoc,
        range.bidiLevel ?? undefined,
        range.goalColumn,
      );
    }
    return EditorSelection.cursor(
      boundary.line.from - 1,
      1,
      range.bidiLevel ?? undefined,
      range.goalColumn,
    );
  });
  const next = EditorSelection.create(ranges, selection.mainIndex);
  if (next.eq(selection, true)) return true;
  view.dispatch({
    selection: next,
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

function cursorGroupLeftImmersive(view: EditorView): boolean {
  if (view.compositionStarted || view.composing) return false;
  const selection = view.state.selection;
  if (!selection.ranges.some((range) => boundaryAt(view.state, range))) {
    return false;
  }
  const ranges = selection.ranges.map((range) => {
    if (!range.empty) return EditorSelection.cursor(range.from);
    const boundary = boundaryAt(view.state, range);
    if (!boundary) return view.moveByGroup(range, false);
    const fromStart = EditorSelection.cursor(
      boundary.line.from,
      range.assoc,
      range.bidiLevel ?? undefined,
      range.goalColumn,
    );
    return view.moveByGroup(fromStart, false);
  });
  const next = EditorSelection.create(ranges, selection.mainIndex);
  if (next.eq(selection, true)) return true;
  view.dispatch({
    selection: next,
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
}

function placeNativeCaret(view: EditorView, head: number) {
  const selection = (view.root as Document).getSelection?.() ?? null;
  if (!selection) return;
  const position = view.domAtPos(head);
  selection.collapse(position.node, position.offset);
}

function insertLineAboveImmersive(view: EditorView): boolean {
  if (view.state.readOnly || view.compositionStarted || view.composing) {
    return false;
  }
  const selection = view.state.selection;
  if (selection.ranges.length !== 1 || !selection.main.empty) return false;
  const line = view.state.doc.lineAt(selection.main.head);
  const info = leadingMarkInfo(view.state, line);
  if (
    !info.block ||
    selection.main.head !== info.start ||
    line.to <= info.contentStart ||
    !startsBlockAtLine(view.state, line)
  ) {
    return false;
  }
  const head = selection.main.head;
  const next = EditorSelection.cursor(
    head + 1,
    selection.main.assoc,
    selection.main.bidiLevel ?? undefined,
    selection.main.goalColumn,
  );
  view.dispatch({
    changes: { from: line.from, insert: "\n" },
    selection: next,
    scrollIntoView: true,
    userEvent: "input",
  });
  placeNativeCaret(view, next.head);
  return true;
}

function deleteMarkerImmersive(view: EditorView): boolean {
  if (view.state.readOnly || view.compositionStarted || view.composing) {
    return false;
  }
  const selection = view.state.selection;
  if (selection.ranges.length === 1 && selection.main.empty) {
    const line = view.state.doc.lineAt(selection.main.head);
    const info = leadingMarkInfo(view.state, line);
    if (
      info.block &&
      line.to > info.contentStart &&
      selection.main.head === info.contentStart
    ) {
      if (!startsBlockAtLine(view.state, line)) return false;
      view.dispatch({
        changes: { from: line.from, to: info.contentStart },
        selection: EditorSelection.cursor(line.from),
        scrollIntoView: true,
        userEvent: "delete.backward",
      });
      return true;
    }
  }
  return false;
}

function deleteBackwardImmersive(view: EditorView): boolean {
  if (view.state.readOnly || view.compositionStarted || view.composing) {
    return false;
  }
  const selection = view.state.selection;
  if (selection.ranges.length === 1 && selection.main.empty) {
    const line = view.state.doc.lineAt(selection.main.head);
    if (
      leadingMarkInfo(view.state, line).block &&
      !startsBlockAtLine(view.state, line)
    ) {
      return false;
    }
  }
  return (
    deleteMarkerImmersive(view) ||
    deleteMarkupBackward(view) ||
    deleteCharBackward(view)
  );
}

function deleteGroupBackwardImmersive(view: EditorView): boolean {
  if (view.state.readOnly || view.compositionStarted || view.composing) {
    return false;
  }
  const selection = view.state.selection;
  if (selection.ranges.length !== 1 || !selection.main.empty) {
    return deleteGroupBackward(view);
  }
  const boundary = boundaryAt(view.state, selection.main);
  if (!boundary) return deleteGroupBackward(view);
  if (boundary.line.from === 0) return true;
  view.dispatch({
    changes: { from: boundary.line.from - 1, to: boundary.line.from },
    selection: EditorSelection.cursor(boundary.line.from - 1),
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
}

function selectionParseTarget(state: EditorState): number {
  let upto = 0;
  for (const range of state.selection.ranges) {
    if (!range.empty) continue;
    const line = state.doc.lineAt(range.head);
    if (
      mayHaveLeadingMark(state, line) &&
      !syntaxTreeAvailable(state, line.to)
    ) {
      upto = Math.max(upto, line.to);
    }
  }
  return upto;
}

const parseRetries = new WeakMap<
  EditorView,
  { timer: number | null; attempts: number }
>();

function scheduleImmersiveParsing(view: EditorView) {
  if (view.dom.isConnected === false) return;
  let retry = parseRetries.get(view);
  if (retry?.timer != null) return;
  if (retry === undefined) {
    retry = { timer: null, attempts: 0 };
    parseRetries.set(view, retry);
  }
  const tick = () => {
    retry!.timer = null;
    if (view.dom.isConnected === false) {
      parseRetries.delete(view);
      return;
    }
    if (view.compositionStarted || view.composing) {
      retry!.timer = window.setTimeout(tick, 20);
      return;
    }
    const upto = selectionParseTarget(view.state);
    if (upto > 0) forceParsing(view, upto, 50);
    const adjusted = clampImmersiveSelection(
      view.state,
      view.state.selection,
    );
    if (adjusted !== view.state.selection) {
      view.dispatch({ selection: adjusted, userEvent: "select" });
    }
    if (selectionParseTarget(view.state) > 0 && retry!.attempts++ < 80) {
      retry!.timer = window.setTimeout(tick, 20);
    } else {
      parseRetries.delete(view);
    }
  };
  retry.timer = window.setTimeout(tick, 0);
}

export function cancelImmersiveParsing(view: EditorView): void {
  const retry = parseRetries.get(view);
  if (retry?.timer != null) clearTimeout(retry.timer);
  parseRetries.delete(view);
}

export function normalizeImmersiveSelection(view: EditorView): void {
  if (view.compositionStarted || view.composing) return;
  const adjusted = clampImmersiveSelection(view.state, view.state.selection);
  if (adjusted !== view.state.selection) {
    view.dispatch({ selection: adjusted, userEvent: "select" });
  }
  if (selectionParseTarget(view.state) > 0) {
    scheduleImmersiveParsing(view);
  }
}

export function immersiveSelectionGuard(): Extension {
  return [
    EditorView.updateListener.of((update) => {
      if (!update.selectionSet && !update.docChanged) return;
      normalizeImmersiveSelection(update.view);
    }),
    Prec.highest(
      keymap.of([
        { key: "ArrowLeft", run: cursorCharLeftImmersive },
        { mac: "Ctrl-b", run: cursorCharLeftImmersive },
        { key: "Ctrl-ArrowLeft", run: cursorGroupLeftImmersive },
        { key: "Alt-ArrowLeft", run: cursorGroupLeftImmersive },
        { key: "Backspace", run: deleteMarkerImmersive },
        { mac: "Ctrl-h", run: deleteBackwardImmersive },
        { mac: "Alt-Backspace", run: deleteGroupBackwardImmersive },
        { key: "Enter", run: insertLineAboveImmersive },
      ]),
    ),
  ];
}

export function attachImmersiveBoundaryKeyHandler(
  view: EditorView,
  options: {
    platform: AppPlatform;
    getMode: () => EditorMode;
    isBlocked: () => boolean;
  },
): () => void {
  const onBoundaryInsertKey = (event: KeyboardEvent) => {
    if (
      view.state.readOnly ||
      options.getMode() !== "immersive" ||
      event.defaultPrevented ||
      options.isBlocked()
    ) {
      return;
    }
    const shiftEnter =
      event.key === "Enter" &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey;
    const ctrlO =
      isMac(options.platform) &&
      event.key.toLowerCase() === "o" &&
      event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey;
    if ((shiftEnter || ctrlO) && insertLineAboveImmersive(view)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  view.contentDOM.addEventListener("keydown", onBoundaryInsertKey, true);
  return () => {
    view.contentDOM.removeEventListener("keydown", onBoundaryInsertKey, true);
  };
}
