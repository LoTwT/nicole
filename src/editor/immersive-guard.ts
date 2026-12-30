import { deleteCharBackward, deleteGroupBackward } from "@codemirror/commands";
import { deleteMarkupBackward } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, forceParsing, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorSelection, Prec, type EditorState, type Extension, type SelectionRange } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

import { isMac, type AppPlatform } from "../app/platform";
import { frontmatterEnd } from "./markdown-context";
import type { EditorMode } from "./types";

const LEADING_MARKS = new Set(["HeaderMark", "QuoteMark", "ListMark", "TaskMarker"]);
const BLOCK_NODE_PATTERN = /^(?:Blockquote|BulletList|OrderedList|ATXHeading[1-6]|SetextHeading[12])$/;

interface LeadingMarkInfo { start: number; contentStart: number; block: boolean }

function skipLineSpaces(state: EditorState, pos: number, to: number): number {
  while (pos < to) {
    const ch = state.sliceDoc(pos, pos + 1);
    if (ch !== " " && ch !== "\t") break;
    pos++;
  }
  return pos;
}

function mayHaveLeadingMark(state: EditorState, line: { from: number; to: number }): boolean {
  const pos = skipLineSpaces(state, line.from, line.to);
  return pos < line.to && /^[#>\-*+[=0-9]$/.test(state.sliceDoc(pos, pos + 1));
}

export function leadingMarkInfo(state: EditorState, line: { from: number; to: number }): LeadingMarkInfo {
  if (line.from < (frontmatterEnd(state) ?? 0) || !mayHaveLeadingMark(state, line)) {
    return { start: line.from, contentStart: line.from, block: false };
  }
  const tree = ensureSyntaxTree(state, line.to, 20) ?? syntaxTree(state);
  const marks = new Map<number, { to: number; hidden: boolean }>();
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      if (node.from < line.from || node.from > line.to || !LEADING_MARKS.has(node.name)) return;
      const hidden = node.name !== "ListMark" || node.node.parent?.getChild("Task") !== null || /[-*+]/.test(state.sliceDoc(node.from, node.to));
      if (!marks.has(node.from)) marks.set(node.from, { to: node.to, hidden });
    },
  });

  let pos = line.from, block = false;
  for (;;) {
    pos = skipLineSpaces(state, pos, line.to);
    const mark = marks.get(pos);
    if (!mark) return { start: block ? pos : line.from, contentStart: pos, block };
    block = true;
    if (!mark.hidden) {
      let scan = mark.to;
      for (;;) {
        scan = skipLineSpaces(state, scan, line.to);
        const next = marks.get(scan);
        if (!next?.hidden) return { start: pos, contentStart: scan, block: true };
        scan = next.to;
      }
    }
    pos = mark.to;
  }
}

export function startsBlockAtLine(state: EditorState, line: { from: number; to: number }): boolean {
  const tree = ensureSyntaxTree(state, line.to, 20) ?? syntaxTree(state);
  const firstContent = skipLineSpaces(state, line.from, line.to);
  let outermostFrom = -1;
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      if (outermostFrom === -1 && BLOCK_NODE_PATTERN.test(node.name) && node.from <= firstContent && node.to > line.from) {
        outermostFrom = node.from;
      }
    },
  });
  return outermostFrom >= line.from;
}

const cursorLike = (pos: number, r: SelectionRange, assoc = r.assoc) =>
  EditorSelection.cursor(pos, assoc, r.bidiLevel ?? undefined, r.goalColumn);
const isComposingView = (view: EditorView) => view.compositionStarted || view.composing;
const isEditBlocked = (view: EditorView) => view.state.readOnly || isComposingView(view);

function clampImmersiveSelection(state: EditorState, selection: EditorSelection): EditorSelection {
  let ranges: SelectionRange[] | null = null;
  for (let i = 0; i < selection.ranges.length; i++) {
    const r = selection.ranges[i]!;
    if (!r.empty) continue;
    const { start } = leadingMarkInfo(state, state.doc.lineAt(r.head));
    if (r.head < start) { (ranges ??= selection.ranges.slice())[i] = cursorLike(start, r); }
  }
  return ranges ? EditorSelection.create(ranges, selection.mainIndex) : selection;
}

function boundaryAt(state: EditorState, range: SelectionRange): { line: { from: number; to: number }; start: number } | null {
  if (!range.empty) return null;
  const line = state.doc.lineAt(range.head);
  const { start } = leadingMarkInfo(state, line);
  return start !== line.from && range.head === start ? { line, start } : null;
}

function moveImmersive(view: EditorView, mapRange: (state: EditorState, r: SelectionRange) => SelectionRange, requireBoundary = false): boolean {
  if (isComposingView(view)) return false;
  const { state } = view;
  const { selection } = state;
  if (requireBoundary && !selection.ranges.some((r) => boundaryAt(state, r))) return false;
  const next = EditorSelection.create(selection.ranges.map((r) => (r.empty ? mapRange(state, r) : EditorSelection.cursor(r.from))), selection.mainIndex);
  if (!next.eq(selection, true)) view.dispatch({ selection: next, scrollIntoView: true, userEvent: "select" });
  return true;
}

const cursorCharLeftImmersive = (view: EditorView) =>
  moveImmersive(view, (state, r) => {
    const b = boundaryAt(state, r);
    return !b ? view.moveByChar(r, false) : b.line.from === 0 ? cursorLike(b.start, r) : cursorLike(b.line.from - 1, r, 1);
  });

const cursorGroupLeftImmersive = (view: EditorView) =>
  moveImmersive(view, (state, r) => {
    const b = boundaryAt(state, r);
    return view.moveByGroup(b ? cursorLike(b.line.from, r) : r, false);
  }, true);

function singleBlockCursor(view: EditorView, atKey: "start" | "contentStart") {
  if (isEditBlocked(view)) return null;
  const { state } = view;
  const { selection } = state;
  if (selection.ranges.length !== 1 || !selection.main.empty) return null;
  const line = state.doc.lineAt(selection.main.head);
  const info = leadingMarkInfo(state, line);
  return info.block && line.to > info.contentStart && selection.main.head === info[atKey] && startsBlockAtLine(state, line)
    ? { main: selection.main, line, info }
    : null;
}

function insertLineAboveImmersive(view: EditorView): boolean {
  const hit = singleBlockCursor(view, "start");
  if (!hit) return false;
  const next = cursorLike(hit.main.head + 1, hit.main);
  view.dispatch({ changes: { from: hit.line.from, insert: "\n" }, selection: next, scrollIntoView: true, userEvent: "input" });
  const domSel = (view.root as Document).getSelection?.();
  if (domSel) {
    const pos = view.domAtPos(next.head);
    domSel.collapse(pos.node, pos.offset);
  }
  return true;
}

function deleteMarkerImmersive(view: EditorView): boolean {
  const hit = singleBlockCursor(view, "contentStart");
  if (!hit) return false;
  view.dispatch({
    changes: { from: hit.line.from, to: hit.info.contentStart },
    selection: EditorSelection.cursor(hit.line.from),
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
  return true;
}

function deleteBackwardImmersive(view: EditorView): boolean {
  if (isEditBlocked(view)) return false;
  const { state } = view;
  const { selection } = state;
  if (selection.ranges.length === 1 && selection.main.empty) {
    const line = state.doc.lineAt(selection.main.head);
    if (leadingMarkInfo(state, line).block && !startsBlockAtLine(state, line)) return false;
  }
  return deleteMarkerImmersive(view) || deleteMarkupBackward(view) || deleteCharBackward(view);
}

function deleteGroupBackwardImmersive(view: EditorView): boolean {
  if (isEditBlocked(view)) return false;
  const { state } = view;
  const { selection } = state;
  const boundary = selection.ranges.length === 1 && selection.main.empty ? boundaryAt(state, selection.main) : null;
  if (!boundary) return deleteGroupBackward(view);
  if (boundary.line.from > 0) {
    view.dispatch({
      changes: { from: boundary.line.from - 1, to: boundary.line.from },
      selection: EditorSelection.cursor(boundary.line.from - 1),
      scrollIntoView: true,
      userEvent: "delete.backward",
    });
  }
  return true;
}

function selectionParseTarget(state: EditorState): number {
  let upto = 0;
  for (const r of state.selection.ranges) {
    if (!r.empty) continue;
    const line = state.doc.lineAt(r.head);
    if (mayHaveLeadingMark(state, line) && !syntaxTreeAvailable(state, line.to)) upto = Math.max(upto, line.to);
  }
  return upto;
}

const parseRetries = new WeakMap<EditorView, { timer: number | null; attempts: number }>();

function scheduleImmersiveParsing(view: EditorView) {
  if (view.dom.isConnected === false) return;
  let retry = parseRetries.get(view);
  if (retry?.timer != null) return;
  if (!retry) parseRetries.set(view, (retry = { timer: null, attempts: 0 }));
  const tick = () => {
    retry!.timer = null;
    if (view.dom.isConnected === false) { parseRetries.delete(view); return; }
    if (isComposingView(view)) { retry!.timer = window.setTimeout(tick, 20); return; }
    const upto = selectionParseTarget(view.state);
    if (upto > 0) forceParsing(view, upto, 50);
    const adjusted = clampImmersiveSelection(view.state, view.state.selection);
    if (adjusted !== view.state.selection) view.dispatch({ selection: adjusted, userEvent: "select" });
    if (selectionParseTarget(view.state) > 0 && retry!.attempts++ < 80) retry!.timer = window.setTimeout(tick, 20);
    else parseRetries.delete(view);
  };
  retry.timer = window.setTimeout(tick, 0);
}

export function cancelImmersiveParsing(view: EditorView): void {
  const retry = parseRetries.get(view);
  if (retry?.timer != null) clearTimeout(retry.timer);
  parseRetries.delete(view);
}

export function normalizeImmersiveSelection(view: EditorView): void {
  if (isComposingView(view)) return;
  const adjusted = clampImmersiveSelection(view.state, view.state.selection);
  if (adjusted !== view.state.selection) view.dispatch({ selection: adjusted, userEvent: "select" });
  if (selectionParseTarget(view.state) > 0) scheduleImmersiveParsing(view);
}

export const immersiveSelectionGuard = (): Extension => [
  EditorView.updateListener.of((u) => { if (u.selectionSet || u.docChanged) normalizeImmersiveSelection(u.view); }),
  Prec.highest(keymap.of([
    { key: "ArrowLeft", run: cursorCharLeftImmersive },
    { mac: "Ctrl-b", run: cursorCharLeftImmersive },
    { key: "Ctrl-ArrowLeft", run: cursorGroupLeftImmersive },
    { key: "Alt-ArrowLeft", run: cursorGroupLeftImmersive },
    { key: "Backspace", run: deleteMarkerImmersive },
    { mac: "Ctrl-h", run: deleteBackwardImmersive },
    { mac: "Alt-Backspace", run: deleteGroupBackwardImmersive },
    { key: "Enter", run: insertLineAboveImmersive },
  ])),
];

export function attachImmersiveBoundaryKeyHandler(
  view: EditorView,
  options: { platform: AppPlatform; getMode: () => EditorMode; isBlocked: () => boolean },
): () => void {
  const onKeydown = (e: KeyboardEvent) => {
    if (view.state.readOnly || options.getMode() !== "immersive" || e.defaultPrevented || options.isBlocked() || e.altKey || e.metaKey) return;
    const shiftEnter = e.key === "Enter" && e.shiftKey && !e.ctrlKey;
    const ctrlO = isMac(options.platform) && e.key.toLowerCase() === "o" && e.ctrlKey && !e.shiftKey;
    if ((shiftEnter || ctrlO) && insertLineAboveImmersive(view)) { e.preventDefault(); e.stopPropagation(); }
  };
  view.contentDOM.addEventListener("keydown", onKeydown, true);
  return () => view.contentDOM.removeEventListener("keydown", onKeydown, true);
}
