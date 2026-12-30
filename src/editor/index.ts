import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyField, historyKeymap, isolateHistory, redo as historyRedo, undo as historyUndo } from "@codemirror/commands";
import { markdownKeymap, markdownLanguage, pasteURLAsLink } from "@codemirror/lang-markdown";
import { Language, LanguageSupport, bracketMatching, defaultHighlightStyle, indentOnInput, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { highlightSelectionMatches, selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import { ChangeSet, Compartment, EditorSelection, EditorState, Prec, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, crosshairCursor, drawSelection, dropCursor, highlightSpecialChars, keymap, rectangularSelection, type Command, type DecorationSet, type KeyBinding, type ViewUpdate } from "@codemirror/view";
import { MarkdownParser, parseCode } from "@lezer/markdown";

import type { AppPlatform } from "../app/platform";
import { commandRegistry } from "../commands/registry";
import { decodeLinkDestination } from "../image-url";
import { attachCheckboxFocusGuard, isTaskCheckboxFocused, type CheckboxFocusGuard } from "./checkbox-focus";
import { codeBlockBackground, codeBlockPlugin, collectCodeBlocks, selectionLayerClip } from "./code-block";
import { composingDecorationPlugin, isViewComposing } from "./composition-state";
import { createFindReplaceController, findSearchExtension } from "./find";
import { attachImmersiveBoundaryKeyHandler, cancelImmersiveParsing, immersiveSelectionGuard, leadingMarkInfo, normalizeImmersiveSelection, startsBlockAtLine } from "./immersive-guard";
import { jumpHighlightExtension } from "./jump-highlight";
import { createCommandKeymap } from "./keymap";
import { workspaceLinkCompletion } from "./link-completion";
import { createLinkImageEditorSession, inlineTargetAt, linkEditorTarget, openLinkEditorEffect, type LinkImageEditorSession } from "./link-editor";
import { frontmatterEnd } from "./markdown-context";
import { resolveSmartPaste } from "./paste";
import { codeLanguageHighlighting, createRichRenderingExtensions, frontmatterMarkdown, mathMarkdown, resolveCalloutAt, resolveCalloutBlockquote, selectionTouchesRange } from "./rendering";
import { resolveFencedCodeParser } from "./rendering/code-languages";
import { readLRU, writeLRU } from "./rendering/text-utils";
import { scrollAnchor, scrollTopForAnchor, visibleTopHeight, type ScrollAnchor } from "./scroll";
import { tableEditing, type TableEditorSession } from "./tables";
import { editorTheme, highlightStyle } from "./theme";
import type { CreateEditorOptions, EditorHandle, EditorMode, ImageResolver, InsertionTicket, SavedSelection } from "./types";
import { viewportWindowExtension } from "./viewport-window";
import { createWrapInput } from "./wrap";
import { writingExtensions } from "./writing";

export { collectCodeBlocks };
export type { CreateEditorOptions, EditorHandle, EditorMode, EditorRestoreState, InsertionTicket, SavedSelection } from "./types";
export type { FindReplaceController, FindReplaceOptions } from "./find";
export type { LinkImageEditorSession, LinkImageFieldValues } from "./link-editor";
export type { TableEditorSession } from "./tables";

let inlinePreviewModule: Promise<typeof import("./rendering/preview")> | null = null;
const PLAIN_TABLE_CELL_SPECIAL = /[*_`~\\[\]<>!&$\0\n\r:@]|\.(?=\p{L})/u;
const domComposing = (view: EditorView) => view.compositionStarted || view.composing;

function createTableInlineRenderer(cache: Map<string, string>) {
  return (
    source: string,
    options?: Parameters<typeof import("./rendering/preview").renderInlineMarkdownPreview>[1],
  ): Promise<string | null> | string | null => {
    if (!PLAIN_TABLE_CELL_SPECIAL.test(source)) return null;
    const cached = readLRU(cache, source);
    if (cached !== undefined) return cached;
    inlinePreviewModule ??= import("./rendering/preview");
    let usedImageResolver = false;
    const renderOptions = options?.resolveImage
      ? { ...options, resolveImage: (src: string) => ((usedImageResolver = true), options.resolveImage!(src)) }
      : options;
    return inlinePreviewModule.then(async ({ renderInlineMarkdownPreview }) => {
      const html = await renderInlineMarkdownPreview(source, renderOptions);
      if (!options?.signal?.aborted && !usedImageResolver) writeLRU(cache, source, html, 256);
      return html;
    });
  };
}

function guardKeymap(bindings: readonly KeyBinding[], readOnlyResult: boolean): KeyBinding[] {
  const wrap = (fn?: Command): Command | undefined =>
    fn && ((view) => (isViewComposing(view) ? false : view.state.readOnly ? readOnlyResult : fn(view)));
  return bindings.map((b) => ({
    ...b,
    run: wrap(b.run),
    shift: wrap(b.shift),
    any: b.any && ((view, ev) => (isViewComposing(view) ? false : view.state.readOnly ? readOnlyResult : b.any!(view, ev))),
  }));
}

const editorSetup: Extension = [
  highlightSpecialChars(), history(), drawSelection(), dropCursor(),
  EditorState.allowMultipleSelections.of(true), indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(), closeBrackets(), autocompletion(),
  rectangularSelection(), crosshairCursor(), highlightSelectionMatches(),
  keymap.of([
    ...closeBracketsKeymap, ...defaultKeymap, ...guardKeymap(historyKeymap, true), ...completionKeymap,
    { key: "Mod-Shift-l", run: selectSelectionMatches },
    { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
  ]),
];

class StaticSpanWidget extends WidgetType {
  constructor(readonly className: string, readonly text = "") { super(); }
  override eq(other: WidgetType) {
    return other instanceof StaticSpanWidget && other.className === this.className && other.text === this.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = this.className;
    if (this.text) span.textContent = this.text;
    return span;
  }
}

const BULLET_DECO = Decoration.replace({ widget: new StaticSpanWidget("cm-nicole-bullet", "•") });
const HR_DECO = Decoration.replace({ widget: new StaticSpanWidget("cm-nicole-hr") });
const hide = Decoration.replace({});

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) { super(); }
  override eq(other: CheckboxWidget) { return other.checked === this.checked; }
  override updateDOM(dom: HTMLElement) {
    const input = dom.querySelector<HTMLInputElement>(".cm-nicole-checkbox-input");
    if (!input) return false;
    dom.classList.toggle("cm-nicole-checkbox-checked", this.checked);
    input.checked = this.checked;
    return true;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = this.checked ? "cm-nicole-checkbox cm-nicole-checkbox-checked" : "cm-nicole-checkbox";
    const input = Object.assign(document.createElement("input"), {
      type: "checkbox", checked: this.checked, className: "cm-nicole-checkbox-input",
    });
    input.setAttribute("aria-label", "切换任务完成状态");
    const mark = Object.assign(document.createElement("span"), { className: "cm-nicole-checkbox-mark" });
    mark.setAttribute("aria-hidden", "true");
    box.append(input, mark);

    const readChecked = () => {
      const pos = view.posAtDOM(box);
      return { pos, checked: /x/i.test(view.state.sliceDoc(pos + 1, pos + 2)) };
    };
    const syncFromDoc = () => {
      const { checked } = readChecked();
      input.checked = checked;
      box.classList.toggle("cm-nicole-checkbox-checked", checked);
    };
    const isBlocked = () => view.state.readOnly || isViewComposing(view);

    box.addEventListener("mousedown", (e) => e.preventDefault());
    input.addEventListener("change", (e) => { if (isBlocked()) { e.preventDefault(); syncFromDoc(); } });
    box.addEventListener("click", (e) => {
      if (isBlocked()) {
        e.preventDefault();
        if (e.target !== input) syncFromDoc();
        queueMicrotask(syncFromDoc);
        return;
      }
      const { pos, checked } = readChecked();
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: checked ? " " : "x" } });
    });
    return box;
  }
  override ignoreEvent(event: Event) { return event.type.startsWith("key"); }
}

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) { super(); }
  override eq(other: ImageWidget) { return other.src === this.src && other.alt === this.alt; }
  override ignoreEvent(event: Event) { return event.type.startsWith("key"); }
  toDOM() {
    return Object.assign(document.createElement("img"), {
      src: this.src, alt: this.alt, loading: "lazy" as const, decoding: "async" as const, className: "cm-nicole-image",
    });
  }
}

function activeLines(state: EditorState, visibleRanges: readonly { from: number; to: number }[]): Set<number> {
  const lines = new Set<number>();
  if (!visibleRanges.length) return lines;
  const minLine = state.doc.lineAt(visibleRanges[0]!.from).number;
  const maxLine = state.doc.lineAt(visibleRanges[visibleRanges.length - 1]!.to).number;
  for (const r of state.selection.ranges) {
    const end = Math.min(maxLine, state.doc.lineAt(r.to).number);
    for (let n = Math.max(minLine, state.doc.lineAt(r.from).number); n <= end; n++) lines.add(n);
  }
  return lines;
}

const FM_LINE = Decoration.line({ class: "cm-nicole-frontmatter" });
const FM_START = Decoration.line({ class: "cm-nicole-frontmatter cm-nicole-frontmatter-start" });
const FM_END = Decoration.line({ class: "cm-nicole-frontmatter cm-nicole-frontmatter-end" });

function buildFrontmatterDecorations(view: EditorView, end: number | null): DecorationSet {
  if (end === null) return Decoration.none;
  const lastNumber = view.state.doc.lineAt(end).number;
  const builder = new RangeSetBuilder<Decoration>();
  let addedUntil = 0;
  for (const { from, to } of view.visibleRanges) {
    if (from > end) break;
    const rangeEnd = Math.min(lastNumber, view.state.doc.lineAt(Math.min(to, end)).number);
    for (let n = Math.max(1, view.state.doc.lineAt(from).number, addedUntil + 1); n <= rangeEnd; n++) {
      const lineFrom = view.state.doc.line(n).from;
      builder.add(lineFrom, lineFrom, n === 1 ? FM_START : n === lastNumber ? FM_END : FM_LINE);
      addedUntil = n;
    }
  }
  return builder.finish();
}

const frontmatterLinePlugin = composingDecorationPlugin<{ doc: EditorState["doc"]; end: number | null }>({
  isComposing: domComposing,
  create: (view) => {
    const end = frontmatterEnd(view.state);
    return { decorations: buildFrontmatterDecorations(view, end), state: { doc: view.state.doc, end } };
  },
  shouldMarkStale: (u, s) => u.docChanged || u.state.doc !== s.doc || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state),
  shouldRebuild: (u, s) => u.docChanged || u.state.doc !== s.doc || u.viewportChanged,
  rebuild: (u, s, wasStale) => {
    const end = wasStale || u.docChanged || u.state.doc !== s.doc ? frontmatterEnd(u.state) : s.end;
    return { decorations: buildFrontmatterDecorations(u.view, end), state: { doc: u.state.doc, end } };
  },
});

const ATX_HEADING_DECOS: Readonly<Record<string, Decoration>> = Object.fromEntries(
  [1, 2, 3, 4, 5, 6].map((n) => [`ATXHeading${n}`, Decoration.line({ class: `cm-nicole-h${n}` })]),
);
const QUOTE_LINE_DECO = Decoration.line({ class: "cm-nicole-quote" });

interface PreviewState {
  active: Set<number>;
  sensitive: { from: number; to: number; touched: boolean }[];
}

function buildDecorations(view: EditorView, reveal: boolean, resolveImage: ImageResolver): { decorations: DecorationSet; state: PreviewState } {
  const { state } = view;
  const metadataEnd = frontmatterEnd(state) ?? 0;
  const active = reveal ? activeLines(state, view.visibleRanges) : new Set<number>();
  const sensitive: PreviewState["sensitive"] = [];
  const quotedLines = new Set<number>();
  const ranges: { from: number; to: number; decoration: Decoration }[] = [];
  const add = (from: number, to: number, decoration: Decoration) => ranges.push({ from, to, decoration });
  const isSensitiveTouched = (from: number, to: number): boolean => {
    if (!reveal) return false;
    const touched = selectionTouchesRange(state, from, to);
    sensitive.push({ from, to, touched });
    return touched;
  };
  const onActiveLine = (pos: number) => active.size > 0 && active.has(state.doc.lineAt(pos).number);

  const replacedCalloutMarkers: { from: number; to: number }[] = [];
  let lastOwnerFrom = -1;
  let lastOwnerTo = -1;
  let lastOwnerTouched = false;

  for (const { from, to } of view.visibleRanges) {
    const visibleFromLine = state.doc.lineAt(from).number;
    const visibleToLine = state.doc.lineAt(to).number;
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if ((node.name !== "Document" && node.from < metadataEnd) || node.name === "Table") return false;
        if (replacedCalloutMarkers.some((s) => node.from >= s.from && node.to <= s.to)) return false;

        const headingDeco = ATX_HEADING_DECOS[node.name];
        if (headingDeco) {
          const lf = state.doc.lineAt(node.from).from;
          add(lf, lf, headingDeco);
          return;
        }
        if (node.name === "Blockquote") {
          const callout = resolveCalloutBlockquote(state, node.node);
          if (callout && !selectionTouchesRange(state, callout.line.from, callout.line.to)) {
            replacedCalloutMarkers.push({ from: callout.markerFrom, to: callout.markerTo });
          }
          const endLine = Math.min(state.doc.lineAt(node.to).number, visibleToLine);
          for (let n = Math.max(state.doc.lineAt(node.from).number, visibleFromLine); n <= endLine; n++) {
            if (!quotedLines.has(n)) {
              quotedLines.add(n);
              const lf = state.doc.line(n).from;
              add(lf, lf, QUOTE_LINE_DECO);
            }
          }
          return;
        }

        switch (node.name) {
          case "HeaderMark":
          case "QuoteMark":
            if (!onActiveLine(node.from)) add(node.from, state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to, hide);
            break;
          case "EmphasisMark":
          case "CodeMark":
          case "StrikethroughMark": {
            const parent = node.node.parent;
            if (parent?.name === "FencedCode") break;
            const owner = parent ?? node;
            if (reveal) {
              if (owner.from !== lastOwnerFrom || owner.to !== lastOwnerTo) {
                lastOwnerFrom = owner.from;
                lastOwnerTo = owner.to;
                lastOwnerTouched = isSensitiveTouched(owner.from, owner.to);
              }
              if (lastOwnerTouched) break;
            }
            add(node.from, node.to, hide);
            break;
          }
          case "Link": {
            if (reveal && onActiveLine(node.from) && node.to - node.from >= 3 && state.doc.sliceString(node.from, node.from + 2) === "[!") {
              const callout = resolveCalloutAt(state, node.node.parent);
              if (callout && node.from >= callout.markerFrom && node.to <= callout.markerTo) return false;
            }
            if (isSensitiveTouched(node.from, node.to)) break;
            const [open, close] = node.node.getChildren("LinkMark");
            if (open && close && state.doc.lineAt(close.from).number === state.doc.lineAt(node.to).number) {
              add(open.from, open.to, hide);
              add(close.from, node.to, hide);
            }
            break;
          }
          case "Image": {
            if (isSensitiveTouched(node.from, node.to)) return false;
            const url = node.node.getChild("URL");
            const src = url ? resolveImage(decodeLinkDestination(state.doc.sliceString(url.from, url.to))) : null;
            if (!src || state.doc.lineAt(node.from).number !== state.doc.lineAt(node.to).number) return false;
            const [open, close] = node.node.getChildren("LinkMark");
            add(node.from, node.to, Decoration.replace({ widget: new ImageWidget(src, open && close ? state.doc.sliceString(open.to, close.from) : "") }));
            return false;
          }
          case "ListMark": {
            if (onActiveLine(node.from)) break;
            const task = node.node.parent?.getChild("Task");
            if (task) add(node.from, task.from, hide);
            else if (/[-*+]/.test(state.doc.sliceString(node.from, node.to))) add(node.from, node.to, BULLET_DECO);
            break;
          }
          case "TaskMarker":
            if (!onActiveLine(node.from)) add(node.from, node.to, Decoration.replace({ widget: new CheckboxWidget(/x/i.test(state.doc.sliceString(node.from, node.to))) }));
            break;
          case "HorizontalRule":
            if (!onActiveLine(node.from)) add(node.from, node.to, HR_DECO);
            break;
        }
      },
    });
  }

  ranges.sort((a, b) => a.from - b.from || a.decoration.startSide - b.decoration.startSide || b.to - a.to);
  const builder = new RangeSetBuilder<Decoration>();
  let lastReplaceTo = -1;
  for (const range of ranges) {
    if (range.from < range.to) {
      if (range.from < lastReplaceTo) continue;
      lastReplaceTo = range.to;
    }
    builder.add(range.from, range.to, range.decoration);
  }
  return { decorations: builder.finish(), state: { active, sensitive } };
}

function preview(reveal: boolean, resolveImage: ImageResolver): Extension {
  const isStructural = (u: ViewUpdate) => u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state);
  const sameSet = (a: Set<number>, b: Set<number>) => {
    if (a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  };
  const plugin = composingDecorationPlugin<PreviewState>({
    create: (view) => buildDecorations(view, reveal, resolveImage),
    shouldMarkStale: (u) => isStructural(u) || (reveal && u.selectionSet),
    shouldRebuild: (u, s, stale) =>
      isStructural(u) ||
      (reveal && u.selectionSet &&
        (stale ||
          !sameSet(s.active, activeLines(u.state, u.view.visibleRanges)) ||
          s.sensitive.some((item) => selectionTouchesRange(u.state, item.from, item.to) !== item.touched))),
    rebuild: (u) => buildDecorations(u.view, reveal, resolveImage),
  });
  return reveal ? plugin : [plugin, EditorView.atomicRanges.of((v) => v.plugin(plugin)?.decorations ?? Decoration.none)];
}

const markdownParser = markdownLanguage.parser;
if (!(markdownParser instanceof MarkdownParser)) {
  throw new RangeError("Expected markdownLanguage.parser to be a MarkdownParser");
}

const markdownExtension = new LanguageSupport(
  new Language(
    markdownLanguage.data,
    markdownParser.configure([frontmatterMarkdown, mathMarkdown, parseCode({ codeParser: resolveFencedCodeParser })]),
    [],
    "markdown",
  ),
  [pasteURLAsLink, Prec.high(keymap.of(guardKeymap(markdownKeymap, false)))],
);

function modeExtension(
  mode: EditorMode,
  resolveImage: ImageResolver,
  renderInline: ReturnType<typeof createTableInlineRenderer>,
  onOpenLink?: (source: string) => void,
  onEditTable?: (session: TableEditorSession | null) => void,
): Extension {
  const tables = tableEditing(mode, { resolveImage, onOpenLink, renderInline, onEditTable });
  if (mode === "source") return tables;
  const rich = createRichRenderingExtensions({ mode });
  return mode === "live" ? [preview(true, resolveImage), tables, rich] : [preview(false, resolveImage), immersiveSelectionGuard(), tables, rich];
}

function runtimePlatform(): AppPlatform {
  const p = navigator.platform.toLowerCase();
  return p.includes("mac") ? "macos" : p.includes("win") ? "windows" : "linux";
}

function currentScrollAnchor(view: EditorView) {
  const scrollTop = view.scrollDOM.scrollTop;
  const paddingTop = view.documentPadding.top;
  const block = view.lineBlockAtHeight(visibleTopHeight(scrollTop, paddingTop));
  const line = view.state.doc.lineAt(block.from);
  return { line, anchor: scrollAnchor(scrollTop, paddingTop, line.number, block.top) };
}

function selectionFromJSON(selection: SavedSelection | null | undefined, docLength: number): EditorSelection {
  if (!selection || !Array.isArray(selection.ranges) || !selection.ranges.length) return EditorSelection.single(0);
  const clamp = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(docLength, v)) : 0);
  const ranges = selection.ranges.map((r) => EditorSelection.range(clamp(r.anchor), clamp(r.head ?? r.anchor)));
  return EditorSelection.create(ranges, Math.min(Math.max(0, Number.isInteger(selection.main) ? selection.main : 0), ranges.length - 1));
}

export function createEditor(options: CreateEditorOptions): EditorHandle {
  const {
    parent, doc, mode: initialMode = "live", platform = runtimePlatform(), commands = [],
    restore, find: initialFind, resolveImage = (src: string) => src,
    onPasteImage, onChange, onCompositionEnd, onCompositionStart,
    onSelectionChange, onEditLinkImage, onEditTable, onOpenLink,
  } = options;

  const [modeCompartment, writingCompartment, keymapCompartment, readOnlyCompartment] = [
    new Compartment(), new Compartment(), new Compartment(), new Compartment(),
  ];
  const tableInlineCache = new Map<string, string>();
  const renderTableInline = createTableInlineRenderer(tableInlineCache);
  const enabledCommands = [...commands, ...commandRegistry];

  let mode = initialMode;
  let linkSession: LinkImageEditorSession | null = null;
  const pendingInsertions: { ticketId: number; text: string }[] = [];
  const tickets = new Map<number, { id: number; at: number }>();
  let nextTicketID = 1;
  let insertionScheduled = false;
  let view: EditorView;
  let destroyed = false;
  let scrollRestoreGen = 0;
  let stopScrollRestore: (() => void) | null = null;

  const cancelScrollRestore = () => {
    scrollRestoreGen++;
    stopScrollRestore?.();
    stopScrollRestore = null;
  };

  const scrollToAnchor = (anchor: ScrollAnchor) => {
    cancelScrollRestore();
    const gen = scrollRestoreGen;
    const targetTop = () => {
      const line = view.state.doc.line(Math.min(Math.max(1, anchor.line), view.state.doc.lines));
      return scrollTopForAnchor(anchor, view.documentPadding.top, view.lineBlockAt(line.from).top);
    };
    view.scrollDOM.scrollTop = targetTop();

    const userEvents = ["wheel", "touchstart", "pointerdown", "keydown"];
    const opts = { capture: true, passive: true };
    for (const ev of userEvents) view.dom.addEventListener(ev, cancelScrollRestore, opts);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      for (const ev of userEvents) view.dom.removeEventListener(ev, cancelScrollRestore, opts);
      if (stopScrollRestore === stop) stopScrollRestore = null;
    };
    stopScrollRestore = stop;

    let frames = 0;
    let stable = 0;
    const settle = () => {
      if (destroyed || gen !== scrollRestoreGen || frames++ >= 6) { stop(); return; }
      const before = view.scrollDOM.scrollTop;
      view.scrollDOM.scrollTop = targetTop();
      stable = Math.abs(view.scrollDOM.scrollTop - before) < 0.5 ? stable + 1 : 0;
      if (stable < 2) requestAnimationFrame(settle);
      else stop();
    };
    requestAnimationFrame(settle);
  };

  const createTicketAt = (at: number): InsertionTicket => {
    const ticket = { id: nextTicketID++, at };
    tickets.set(ticket.id, ticket);
    return ticket;
  };

  const presentLinkImage = (target: Parameters<typeof createLinkImageEditorSession>[1], preserveEditorFocus: boolean) => {
    if (destroyed || view.state.readOnly) return;
    linkSession?.dispose();
    const session = createLinkImageEditorSession(view, target, preserveEditorFocus, (invalidated) => {
      if (linkSession === invalidated) { linkSession = null; onEditLinkImage?.(null); }
    });
    linkSession = session;
    onEditLinkImage?.(session);
  };

  const wrap = createWrapInput({
    isImmersive: () => mode === "immersive",
    onLinkDrafts: (drafts) => presentLinkImage(drafts, false),
  });

  const insertTextAt = (at: number, text: string) => {
    const pos = Math.max(0, Math.min(at, view.state.doc.length));
    const line = view.state.doc.lineAt(pos);
    let from = pos;
    let ownLine = pos === line.from && line.length > 0;
    let anchorBase = pos;
    if (mode === "immersive") {
      const info = leadingMarkInfo(view.state, line);
      const inLeading = info.block && pos <= info.contentStart && line.to > info.contentStart && startsBlockAtLine(view.state, line);
      ownLine = inLeading || (!info.block && ownLine);
      from = inLeading ? line.from : info.block && pos < info.contentStart ? info.contentStart : pos;
      anchorBase = inLeading ? info.contentStart : from;
    }
    const insert = ownLine ? `${text}\n` : text;
    view.dispatch({
      changes: { from, insert },
      selection: { anchor: anchorBase + insert.length },
      annotations: isolateHistory.of("full"),
    });
  };

  const discardPendingInsertions = () => {
    for (const pending of pendingInsertions.splice(0)) tickets.delete(pending.ticketId);
  };

  const flushPendingInsertions = () => {
    insertionScheduled = false;
    if (destroyed || view.state.readOnly) { discardPendingInsertions(); return; }
    if (domComposing(view)) return;
    while (pendingInsertions.length > 0) {
      if (destroyed || view.state.readOnly) { discardPendingInsertions(); return; }
      const pending = pendingInsertions.shift()!;
      const ticket = tickets.get(pending.ticketId);
      if (ticket) { tickets.delete(ticket.id); insertTextAt(ticket.at, pending.text); }
    }
  };

  const scheduleInsertion = () => {
    if (!insertionScheduled && !destroyed) {
      insertionScheduled = true;
      queueMicrotask(flushPendingInsertions);
    }
  };

  const insertImages = (ticket: InsertionTicket, markdown: readonly string[]) => {
    const current = tickets.get(ticket.id);
    if (!current) return;
    const text = destroyed || view.state.readOnly ? "" : markdown.filter(Boolean).join("\n");
    if (!text) { tickets.delete(ticket.id); return; }
    if (domComposing(view)) { pendingInsertions.push({ ticketId: ticket.id, text }); return; }
    tickets.delete(ticket.id);
    insertTextAt(current.at, text);
  };

  const handleCompositionStart = () => { wrap.onCompositionStart(view.state); onCompositionStart?.(); };
  const handleCompositionEnd = (event: Event) => {
    if (destroyed) return;
    wrap.onCompositionEnd(event instanceof CompositionEvent ? event.data : "", view.state);
    onCompositionEnd?.();
    if (!destroyed && pendingInsertions.length > 0) scheduleInsertion();
  };

  const replaceDocument = (text: string) => {
    const current = view.state.doc.toString();
    if (current === text) return;
    const limit = Math.min(current.length, text.length);
    let prefix = 0;
    while (prefix < limit && current[prefix] === text[prefix]) prefix++;
    let suffix = 0;
    while (suffix < limit - prefix && current[current.length - 1 - suffix] === text[text.length - 1 - suffix]) suffix++;
    const changes = ChangeSet.of(
      { from: prefix, to: current.length - suffix, insert: text.slice(prefix, text.length - suffix) },
      current.length,
    );
    const { line: topLine, anchor } = currentScrollAnchor(view);
    view.dispatch({ changes });
    scrollToAnchor({ line: view.state.doc.lineAt(changes.mapPos(topLine.from, 1)).number, offset: anchor.offset });
  };

  const isCheckboxTarget = (e: Event) => e.target instanceof Element && Boolean(e.target.closest(".cm-nicole-checkbox"));
  const inlineTargetAtEvent = (v: EditorView, e: MouseEvent) => {
    const at = v.posAtCoords({ x: e.clientX, y: e.clientY });
    return at === null ? null : inlineTargetAt(v.state, at);
  };
  const modifierLinkAtEvent = (v: EditorView, e: MouseEvent) => {
    if (!onOpenLink || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return null;
    const target = inlineTargetAtEvent(v, e);
    return target?.kind === "link" ? target : null;
  };

  let checkboxFocus: CheckboxFocusGuard | null = null;
  const extensions: Extension[] = [
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(event, editorView) { wrap.keydown(event, editorView.state); return false; },
        beforeinput(event, editorView) { wrap.beforeinput(event as InputEvent, editorView.state, domComposing(editorView)); return false; },
        focusout() { wrap.reset(); return false; },
        mousedown(event, editorView) {
          if (event.defaultPrevented || domComposing(editorView) || event.button !== 0 || isCheckboxTarget(event) || !modifierLinkAtEvent(editorView, event)) {
            return false;
          }
          event.preventDefault();
          return true;
        },
        click(event, editorView) {
          if (event.defaultPrevented || domComposing(editorView) || isCheckboxTarget(event)) return false;
          const link = modifierLinkAtEvent(editorView, event);
          if (link) { event.preventDefault(); onOpenLink!(link.urlSource); return true; }
          if (!editorView.state.readOnly && mode === "immersive" && !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) {
            const target = inlineTargetAtEvent(editorView, event);
            if (target) presentLinkImage(target, true);
          }
          return false;
        },
        paste(event, editorView) {
          if (destroyed || editorView.state.readOnly) { event.preventDefault(); return true; }
          return isViewComposing(editorView);
        },
      }),
    ),
    wrap.inputHandler,
    editorSetup,
    viewportWindowExtension,
    options.linkCompletion ? workspaceLinkCompletion(options.linkCompletion) : [],
    readOnlyCompartment.of([]),
    EditorView.lineWrapping,
    markdownExtension,
    syntaxHighlighting(highlightStyle),
    codeLanguageHighlighting,
    findSearchExtension,
    frontmatterLinePlugin,
    codeBlockPlugin,
    codeBlockBackground,
    selectionLayerClip,
    editorTheme,
    jumpHighlightExtension(),
    keymapCompartment.of(createCommandKeymap(enabledCommands, platform)),
    writingCompartment.of(writingExtensions(options.writingPreferences)),
    EditorView.domEventHandlers({
      paste(event, editorView) {
        if (destroyed || editorView.state.readOnly || domComposing(editorView)) return false;
        const resolved = resolveSmartPaste(editorView.state, event.clipboardData);
        if (resolved.kind === "image") {
          if (!onPasteImage) return false;
          event.preventDefault();
          onPasteImage(createTicketAt(editorView.state.selection.main.head));
          return true;
        }
        if (resolved.kind === "markdown") {
          event.preventDefault();
          editorView.dispatch(editorView.state.replaceSelection(resolved.text), { userEvent: "input.paste", scrollIntoView: true });
          return true;
        }
        return false;
      },
      drop(event) {
        const data = event.dataTransfer;
        if (!data || (data.files.length === 0 && ![...data.types].includes("Files"))) return false;
        event.preventDefault();
        return true;
      },
    }),
    EditorView.updateListener.of((update) => {
      wrap.syncUpdate(update);
      linkSession?.update(update);
      if (!update.state.selection.eq(update.startState.selection, true) && !domComposing(update.view)) onSelectionChange?.();
      if (!update.state.readOnly && update.transactions.some((tr) => tr.effects.some((e) => e.is(openLinkEditorEffect)))) {
        presentLinkImage(linkEditorTarget(update.state), false);
      }
      checkboxFocus?.onViewUpdate();
      if (update.docChanged) {
        cancelScrollRestore();
        for (const ticket of tickets.values()) ticket.at = update.changes.mapPos(ticket.at, 1);
        onChange?.(update.state.doc.toString());
      }
      if (!destroyed && !update.state.readOnly && pendingInsertions.length > 0 && !domComposing(update.view)) scheduleInsertion();
    }),
    modeCompartment.of(modeExtension(mode, resolveImage, renderTableInline, onOpenLink, onEditTable)),
  ];

  let initialState: EditorState | null = null;
  if (restore?.history != null) {
    try {
      initialState = EditorState.fromJSON(
        { doc, selection: selectionFromJSON(restore.selection, doc.length).toJSON(), history: restore.history },
        { extensions },
        { history: historyField },
      );
    } catch {}
  }
  view = new EditorView({
    parent,
    state: initialState ?? EditorState.create({
      doc,
      selection: restore?.selection ? selectionFromJSON(restore.selection, doc.length) : undefined,
      extensions,
    }),
  });
  const find = createFindReplaceController(view, initialFind);
  view.contentDOM.addEventListener("compositionstart", handleCompositionStart);
  view.contentDOM.addEventListener("compositionend", handleCompositionEnd);

  const detachBoundaryInsertKey = attachImmersiveBoundaryKeyHandler(view, {
    platform, getMode: () => mode, isBlocked: () => isTaskCheckboxFocused(view),
  });
  checkboxFocus = attachCheckboxFocusGuard(view, { platform, isDestroyed: () => destroyed });

  if (mode === "immersive") normalizeImmersiveSelection(view);
  if (restore?.scrollTopLine != null) scrollToAnchor({ line: restore.scrollTopLine, offset: restore.scrollTopOffset ?? 0 });

  const getLayoutSnapshot = () => {
    const { anchor } = currentScrollAnchor(view);
    return { selection: view.state.selection.toJSON() as SavedSelection, scrollTopLine: anchor.line, scrollTopOffset: anchor.offset };
  };

  return {
    get view() { return view; },
    get mode() { return mode; },
    search: find,
    setReadOnly(value) {
      if (destroyed) return;
      if (value) discardPendingInsertions();
      view.dispatch({ effects: readOnlyCompartment.reconfigure([EditorState.readOnly.of(value), EditorView.editable.of(!value)]) });
    },
    setWritingPreferences(value) { view.dispatch({ effects: writingCompartment.reconfigure(writingExtensions(value)) }); },
    refreshKeybindings() { view.dispatch({ effects: keymapCompartment.reconfigure(createCommandKeymap(enabledCommands, platform)) }); },
    setMode(next) {
      if (next === mode) return;
      mode = next;
      view.dispatch({ effects: modeCompartment.reconfigure(modeExtension(next, resolveImage, renderTableInline, onOpenLink, onEditTable)) });
      if (next === "immersive") normalizeImmersiveSelection(view);
      else cancelImmersiveParsing(view);
    },
    replaceDocument,
    undo: () => !view.state.readOnly && !view.compositionStarted && historyUndo(view),
    redo: () => !view.state.readOnly && !view.compositionStarted && historyRedo(view),
    insertPlainText(text) {
      if (destroyed || view.state.readOnly || domComposing(view)) return false;
      const normalized = text.replace(/\r\n?/g, "\n");
      if (!normalized) return false;
      view.dispatch(view.state.replaceSelection(normalized), { userEvent: "input.paste", scrollIntoView: true });
      return true;
    },
    containsPoint(x, y) {
      if (destroyed) return false;
      const el = document.elementFromPoint(x, y);
      return el !== null && view.dom.contains(el);
    },
    createInsertionTicket(x, y) {
      if (destroyed || view.state.readOnly) return null;
      const at = view.posAtCoords({ x, y });
      return at === null ? null : createTicketAt(at);
    },
    insertImages,
    getLayoutSnapshot,
    getRestoreState: () => ({ ...getLayoutSnapshot(), history: view.state.toJSON({ history: historyField }).history ?? null }),
    focus: () => view.focus(),
    destroy() {
      destroyed = true;
      linkSession?.dispose();
      linkSession = null;
      wrap.reset();
      find.destroy();
      checkboxFocus.destroy();
      detachBoundaryInsertKey();
      cancelImmersiveParsing(view);
      stopScrollRestore?.();
      stopScrollRestore = null;
      pendingInsertions.length = 0;
      tickets.clear();
      tableInlineCache.clear();
      view.contentDOM.removeEventListener("compositionstart", handleCompositionStart);
      view.contentDOM.removeEventListener("compositionend", handleCompositionEnd);
      view.destroy();
    },
  };
}
