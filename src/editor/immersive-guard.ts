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
import type { EditorMode } from "./types";

// Structural Markdown markers that can start a line. Emphasis and link marks
// are intentionally absent: typing before them does not change the block.
const leadingMarkNames = new Set([
  "HeaderMark",
  "QuoteMark",
  "ListMark",
  "TaskMarker",
]);

export interface LeadingMarkInfo {
  /** First position the caret may occupy without entering hidden markup. */
  start: number;
  /** First position after every leading marker, including visible ones. */
  contentStart: number;
  /** Whether the line starts with a heading, quote, list or task marker. */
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

/**
 * Classifies the structural markers at the start of a line. Heading, quote,
 * bullet and task markers are hidden or replaced by widgets, so the caret
 * skips them. An ordered-list number stays visible and can be edited, so it
 * only contributes to `contentStart` (used to tell empty blocks from blocks
 * with content).
 */
export function leadingMarkInfo(
  state: EditorState,
  line: { from: number; to: number },
): LeadingMarkInfo {
  const none: LeadingMarkInfo = {
    start: line.from,
    contentStart: line.from,
    block: false,
  };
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
      // A visible ordered-list number: the caret may stop before it, but the
      // block still has no content when only the marker and spaces follow.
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

/**
 * A multi-line quote or list is one block even though every continuation line
 * starts with its own marker. The special block-first-line rules (Enter,
 * Backspace/Ctrl-H, and image placement) belong only to the first line of the
 * outermost syntax block; later lines keep the normal Markdown behavior.
 * Nested blocks inherit the same outer-block check.
 */
export function startsBlockAtLine(
  state: EditorState,
  line: { from: number; to: number },
) {
  const tree = ensureSyntaxTree(state, line.to, 20) ?? syntaxTree(state);
  const text = state.sliceDoc(line.from, line.to);
  const firstContent = line.from + (text.length - text.trimStart().length);
  // Iteration is pre-order, so the first matching block node is the outermost
  // one containing this line. Indented headings and quotes start at
  // `firstContent`, not at `line.from`.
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

/** Keeps empty selections out of hidden line-leading markers. */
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

/**
 * Leftward motions at the first visible character would otherwise be pulled
 * back to the line start by the atomic range and then clamped to the same place
 * again. Move past the whole block instead. Non-empty ranges collapse to their
 * left edge, and other ranges use CodeMirror's normal character motion.
 */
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

/**
 * Word/group-left from a block boundary should continue from the position a
 * standard caret would have at the line start, where CodeMirror can move to
 * the previous group instead of being pulled back by the atomic range.
 */
function cursorGroupLeftImmersive(view: EditorView): boolean {
  if (view.compositionStarted || view.composing) return false;
  const selection = view.state.selection;
  // Only the boundary needs the special path. Off-boundary selections keep
  // CodeMirror's default cursorSyntaxLeft behavior.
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

/**
 * WKWebView can leave a stale element-level selection in the content DOM after
 * an editor view is rebuilt (for example a tab switch or restore) and a key is
 * handled before the user makes a real click. When the first line is shifted by
 * a structural edit, CodeMirror's observer then reads that stale element offset
 * back as the start of the document. Put the native caret on the text node we
 * actually selected, so the observer cannot overwrite the transaction selection.
 */
function placeNativeCaret(view: EditorView, head: number) {
  const selection = (view.root as Document).getSelection?.() ?? null;
  if (!selection) return;
  const position = view.domAtPos(head);
  selection.collapse(position.node, position.offset);
}

/**
 * At the first visible character, insert an empty plain line above the block
 * and keep the caret before its original text. Empty blocks, mid-line carets,
 * empty selections with several ranges and other modes keep the default Enter
 * behavior.
 */
function insertLineAboveImmersive(view: EditorView): boolean {
  if (view.compositionStarted || view.composing) return false;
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

/** Delete a whole hidden leading marker as one unit at a block boundary. */
function deleteMarkerImmersive(view: EditorView): boolean {
  if (view.compositionStarted || view.composing) return false;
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
      // Ordered task items expose their number and brackets to the parser, so
      // deleteMarkupBackward would remove only one character of the combined
      // prefix. Delete the whole leading marker as one unit instead.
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

/** Ctrl-H keeps its existing fallback when no whole marker is being deleted. */
function deleteBackwardImmersive(view: EditorView): boolean {
  if (view.compositionStarted || view.composing) return false;
  const selection = view.state.selection;
  if (selection.ranges.length === 1 && selection.main.empty) {
    const line = view.state.doc.lineAt(selection.main.head);
    if (
      leadingMarkInfo(view.state, line).block &&
      !startsBlockAtLine(view.state, line)
    ) {
      // Continuation lines keep the baseline Ctrl-H behavior, which is not
      // the whole-marker deletion used on a block's first line.
      return false;
    }
  }
  return (
    deleteMarkerImmersive(view) ||
    deleteMarkupBackward(view) ||
    deleteCharBackward(view)
  );
}

/**
 * Option-Backspace at a block boundary merges with the previous line, which is
 * what the same key does from line.from in live and source modes.
 */
function deleteGroupBackwardImmersive(view: EditorView): boolean {
  if (view.compositionStarted || view.composing) return false;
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

/**
 * Returns the furthest line end among empty selections that may have a leading
 * marker not yet covered by the syntax tree, or 0 when every such line is
 * already parsed.
 */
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

/**
 * The syntax tree is not guaranteed to cover a restored or programmatically
 * selected position. Parse only up to the selected lines in short slices, then
 * apply the selection correction once the tree reaches them.
 */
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

/** Stops any scheduled incremental parsing retry for a view. */
export function cancelImmersiveParsing(view: EditorView): void {
  const retry = parseRetries.get(view);
  if (retry?.timer != null) clearTimeout(retry.timer);
  parseRetries.delete(view);
}

/**
 * Clamps empty selections out of hidden line-leading markers and schedules
 * sliced parsing when the syntax tree has not reached the selected line yet.
 * A live composition keeps its selection untouched.
 */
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

/**
 * Immersive-mode selection guard. An update listener corrects keyboard,
 * pointer and programmatic selections after they are applied, and the key
 * bindings add the boundary behavior. None of this touches decorations, so an
 * active IME composition is not disturbed.
 */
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

/**
 * WKWebView performs Shift-Enter and Ctrl-O in its native editor before a
 * normal keymap handler can claim them. Capture these two keys while the
 * caret is at a block boundary, before WebKit inserts its own line break.
 */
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
