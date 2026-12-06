import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyField,
  historyKeymap,
  isolateHistory,
  redo as historyRedo,
  undo as historyUndo,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
  highlightSelectionMatches,
  selectNextOccurrence,
  selectSelectionMatches,
} from "@codemirror/search";
import {
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  RangeSetBuilder,
  type Extension,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightSpecialChars,
  keymap,
  rectangularSelection,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  codeLanguageHighlighting,
  createRichRenderingExtensions,
  mathMarkdown,
  richCalloutMarkerReplaces,
} from "./rendering";
let inlinePreviewModule: Promise<typeof import("./rendering/preview")> | null = null;
const MAX_TABLE_INLINE_CACHE = 256;
// Any character that can start Markdown inline syntax, math, HTML/entities,
// NUL normalization (\0 -> U+FFFD), or linkify-it URLs/emails/IDN domains.
// Cells without these render identically as plain textContent without loading
// markdown-it or DOMPurify.
const PLAIN_TABLE_CELL_SPECIAL = /[*_`~\\[\]<>!&$\0\n\r:@]|\.(?=\p{L})/u;

function isPlainTableCell(source: string): boolean {
  return !PLAIN_TABLE_CELL_SPECIAL.test(source);
}

function createTableInlineRenderer(cache: Map<string, string>) {
  return (
    source: string,
    options?: Parameters<
      typeof import("./rendering/preview").renderInlineMarkdownPreview
    >[1],
  ): Promise<string | null> | string | null => {
    if (isPlainTableCell(source)) {
      return null;
    }
    const cached = cache.get(source);
    if (cached !== undefined) {
      return cached;
    }
    inlinePreviewModule ??= import("./rendering/preview");
    let usedImageResolver = false;
    const renderOptions = options?.resolveImage
      ? {
          ...options,
          resolveImage: (src: string) => {
            usedImageResolver = true;
            return options.resolveImage!(src);
          },
        }
      : options;
    return inlinePreviewModule.then(async ({ renderInlineMarkdownPreview }) => {
      const html = await renderInlineMarkdownPreview(source, renderOptions);
      // Do not cache cells whose output depended on `resolveImage`, because
      // directory renames update `tab.path` in place without rebuilding the
      // editor instance.
      if (!options?.signal?.aborted && !usedImageResolver) {
        if (!cache.has(source) && cache.size >= MAX_TABLE_INLINE_CACHE) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(source, html);
      }
      return html;
    });
  };
}
import { calloutHeading } from "./rendering/syntax";
import type { SyntaxNode } from "@lezer/common";
import { tableEditing } from "./tables";

import type { AppPlatform } from "../app/platform";
import { commandRegistry } from "../commands/registry";
import {
  attachCheckboxFocusGuard,
  isTaskCheckboxFocused,
  type CheckboxFocusGuard,
} from "./checkbox-focus";
import {
  codeBlockBackground,
  codeBlockPlugin,
  collectCodeBlocks,
  selectionLayerClip,
} from "./code-block";
import {
  createFindReplaceController,
  findSearchExtension,
} from "./find";
import {
  attachImmersiveBoundaryKeyHandler,
  cancelImmersiveParsing,
  immersiveSelectionGuard,
  leadingMarkInfo,
  normalizeImmersiveSelection,
  startsBlockAtLine,
} from "./immersive-guard";
import { createCommandKeymap } from "./keymap";
import { resolveSmartPaste } from "./paste";
import { editorTheme, highlightStyle } from "./theme";
import { writingExtensions } from "./writing";
import { viewportWindowExtension } from "./viewport-window";
import { workspaceLinkCompletion } from "./link-completion";
import { frontmatterEnd } from "./markdown-context";
import {
  createLinkImageEditorSession,
  inlineTargetAt,
  linkEditorTarget,
  openLinkEditorEffect,
  type LinkImageEditorSession,
} from "./link-editor";
import {
  scrollAnchor,
  scrollTopForAnchor,
  visibleTopHeight,
  type ScrollAnchor,
} from "./scroll";
import {
  clearDirectInput,
  isBracketInputCharacter,
  isWrapCharacter,
  noteCompositionBeforeInput,
  noteCompositionEnd,
  noteCompositionInput,
  noteCompositionStart,
  noteDirectBeforeInput,
  noteDirectKeydown,
  planBracketInput,
  planWrapInput,
  takeDirectInput,
  takePendingCompositionTail,
  wrapContinuationActive,
  type DirectInputState,
  type WrapContinuation,
} from "./wrap";
import type {
  CreateEditorOptions,
  EditorHandle,
  EditorMode,
  EditorRestoreState,
  ImageResolver,
  InsertionTicket,
  PasteImageHandler,
  SavedSelection,
} from "./types";

export { collectCodeBlocks };
export type {
  CreateEditorOptions,
  EditorHandle,
  EditorMode,
  EditorRestoreState,
  InsertionTicket,
  SavedSelection,
} from "./types";
export type {
  FindReplaceController,
  FindReplaceOptions,
} from "./find";
export type {
  LinkImageEditorSession,
  LinkImageFieldValues,
} from "./link-editor";

const editorSetup: Extension = [
  highlightSpecialChars(),
  history(),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(),
  closeBrackets(),
  autocompletion(),
  rectangularSelection(),
  crosshairCursor(),
  highlightSelectionMatches(),
  keymap.of([
    ...closeBracketsKeymap,
    ...defaultKeymap,
    ...historyKeymap,
    ...completionKeymap,
    { key: "Mod-Shift-l", run: selectSelectionMatches },
    { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
  ]),
];

class BulletWidget extends WidgetType {
  override eq(other: WidgetType) {
    return other instanceof BulletWidget;
  }

  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-nicole-bullet";
    bullet.textContent = "•";
    return bullet;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  override eq(other: CheckboxWidget) {
    // Position is intentionally not part of the comparison: typing earlier in
    // the document would otherwise recreate every task box after the edit.
    return other.checked === this.checked;
  }

  // Updating the existing DOM instead of letting CodeMirror recreate it keeps
  // focus on the checkbox when it is toggled from the keyboard.
  override updateDOM(dom: HTMLElement) {
    const input = dom.querySelector<HTMLInputElement>(
      ".cm-nicole-checkbox-input",
    );
    if (!input) return false;
    dom.classList.toggle("cm-nicole-checkbox-checked", this.checked);
    input.checked = this.checked;
    return true;
  }

  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = this.checked
      ? "cm-nicole-checkbox cm-nicole-checkbox-checked"
      : "cm-nicole-checkbox";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.className = "cm-nicole-checkbox-input";
    input.setAttribute("aria-label", "切换任务完成状态");

    const mark = document.createElement("span");
    mark.className = "cm-nicole-checkbox-mark";
    mark.setAttribute("aria-hidden", "true");
    box.append(input, mark);

    // The box is drawn with CSS, so the native control only handles the click
    // and keyboard activation. Preventing mousedown keeps the caret and the
    // current selection in place while the task is toggled.
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", () => {
      // Don't cancel the click: the browser then toggles `checked` itself and
      // `updateDOM` keeps it in sync. Read the state from the document below,
      // because a reused DOM still closes over the old widget instance.
      const pos = view.posAtDOM(box);
      const checked = /x/i.test(view.state.sliceDoc(pos + 1, pos + 2));
      view.dispatch({
        changes: {
          from: pos + 1,
          to: pos + 2,
          insert: checked ? " " : "x",
        },
      });
    });
    return box;
  }

  // Keyboard events belong to the checkbox: Space toggles it natively and Tab
  // moves focus. Letting CodeMirror handle the rest would run its keymap
  // against the editor's last caret position, so Enter would split the
  // document while the user is on the task box. Mouse events stay with the
  // editor so clicking the box can be handled by its own listeners.
  override ignoreEvent(event: Event) {
    return event.type.startsWith("key");
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }

  override eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }

  // A click must reach the editor's link/image handler. Keyboard events still
  // belong to the document rather than to the non-focusable image.
  override ignoreEvent(event: Event) {
    return event.type.startsWith("key");
  }

  toDOM() {
    const image = document.createElement("img");
    image.src = this.src;
    image.alt = this.alt;
    image.loading = "lazy";
    image.decoding = "async";
    image.className = "cm-nicole-image";
    return image;
  }
}

class HorizontalRuleWidget extends WidgetType {
  override eq(other: WidgetType) {
    return other instanceof HorizontalRuleWidget;
  }

  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-nicole-hr";
    return rule;
  }
}

const hide = Decoration.replace({});

function activeLines(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
) {
  const lines = new Set<number>();
  if (visibleRanges.length === 0) return lines;
  const minLine = state.doc.lineAt(visibleRanges[0]!.from).number;
  const maxLine = state.doc.lineAt(
    visibleRanges[visibleRanges.length - 1]!.to,
  ).number;
  for (const range of state.selection.ranges) {
    const from = Math.max(minLine, state.doc.lineAt(range.from).number);
    const to = Math.min(maxLine, state.doc.lineAt(range.to).number);
    for (let line = from; line <= to; line++) lines.add(line);
  }
  return lines;
}

function selectionTouchesRange(
  state: EditorState,
  from: number,
  to: number,
): boolean {
  return state.selection.ranges.some(
    (range) => range.from <= to && range.to >= from,
  );
}

function isCalloutHeaderMarker(state: EditorState, node: SyntaxNode): boolean {
  if (
    node.to - node.from < 3 ||
    state.doc.sliceString(node.from, node.from + 2) !== "[!"
  ) {
    return false;
  }
  for (
    let current: SyntaxNode | null = node.parent;
    current;
    current = current.parent
  ) {
    if (current.name !== "Blockquote") continue;
    const quote = current.getChild("QuoteMark");
    if (!quote) continue;
    const line = state.doc.lineAt(quote.from);
    const start =
      quote.to + (state.doc.sliceString(quote.to, quote.to + 1) === " " ? 1 : 0);
    const heading = calloutHeading(state.doc.sliceString(start, line.to));
    if (
      heading &&
      node.from >= start &&
      node.to <= start + heading.markerLength
    ) {
      return true;
    }
  }
  return false;
}

const frontmatterLine = Decoration.line({ class: "cm-nicole-frontmatter" });
const frontmatterStartLine = Decoration.line({
  class: "cm-nicole-frontmatter cm-nicole-frontmatter-start",
});
const frontmatterEndLine = Decoration.line({
  class: "cm-nicole-frontmatter cm-nicole-frontmatter-end",
});

function buildFrontmatterDecorations(
  view: EditorView,
  end: number | null,
): DecorationSet {
  if (end === null) return Decoration.none;
  const lastNumber = view.state.doc.lineAt(end).number;
  const builder = new RangeSetBuilder<Decoration>();
  let addedUntil = 0;
  for (const { from, to } of view.visibleRanges) {
    if (from > end) break;
    const rangeStart = Math.max(1, view.state.doc.lineAt(from).number);
    const rangeEnd = Math.min(
      lastNumber,
      view.state.doc.lineAt(Math.min(to, end)).number,
    );
    for (
      let number = Math.max(rangeStart, addedUntil + 1);
      number <= rangeEnd;
      number++
    ) {
      const line = view.state.doc.line(number);
      const deco =
        number === 1
          ? frontmatterStartLine
          : number === lastNumber
            ? frontmatterEndLine
            : frontmatterLine;
      builder.add(line.from, line.from, deco);
      addedUntil = number;
    }
  }
  return builder.finish();
}

const frontmatterLinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private cachedDoc: EditorState["doc"];
    private cachedEnd: number | null;
    constructor(view: EditorView) {
      this.cachedDoc = view.state.doc;
      this.cachedEnd = frontmatterEnd(view.state);
      this.decorations = buildFrontmatterDecorations(view, this.cachedEnd);
    }
    update(update: ViewUpdate) {
      if (update.state.doc !== this.cachedDoc) {
        this.cachedDoc = update.state.doc;
        this.cachedEnd = frontmatterEnd(update.state);
        this.decorations = buildFrontmatterDecorations(
          update.view,
          this.cachedEnd,
        );
      } else if (update.viewportChanged) {
        this.decorations = buildFrontmatterDecorations(
          update.view,
          this.cachedEnd,
        );
      }
    }
  },
  { decorations: (value) => value.decorations },
);

function buildDecorations(
  view: EditorView,
  reveal: boolean,
  resolveImage: ImageResolver,
): DecorationSet {
  const { state } = view;
  const metadataEnd = frontmatterEnd(state) ?? 0;
  const active = reveal ? activeLines(state, view.visibleRanges) : new Set<number>();
  const quotedLines = new Set<number>();
  const ranges: { from: number; to: number; decoration: Decoration }[] = [];
  const add = (from: number, to: number, decoration: Decoration) =>
    ranges.push({ from, to, decoration });

  for (const { from, to } of view.visibleRanges) {
    const visibleFromLine = state.doc.lineAt(from).number;
    const visibleToLine = state.doc.lineAt(to).number;
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== "Document" && node.from < metadataEnd) return false;
        // Tables own their complete block and expose untouched source while
        // selected; inline preview decorations must not partially hide it.
        if (node.name === "Table") return false;
        if (richCalloutMarkerReplaces(state, node.from, node.to)) return false;
        const line = state.doc.lineAt(node.from);
        const heading = /^ATXHeading(\d)$/.exec(node.name);

        if (heading) {
          add(
            line.from,
            line.from,
            Decoration.line({ class: `cm-nicole-h${heading[1]}` }),
          );
        }

        if (node.name === "Blockquote") {
          const start = Math.max(line.number, visibleFromLine);
          const last = Math.min(state.doc.lineAt(node.to).number, visibleToLine);
          for (let number = start; number <= last; number++) {
            if (quotedLines.has(number)) continue;
            quotedLines.add(number);
            const target = state.doc.line(number);
            add(
              target.from,
              target.from,
              Decoration.line({ class: "cm-nicole-quote" }),
            );
          }
        }

        switch (node.name) {
          case "HeaderMark": {
            if (active.has(line.number)) break;
            const end =
              state.doc.sliceString(node.to, node.to + 1) === " "
                ? node.to + 1
                : node.to;
            add(node.from, end, hide);
            break;
          }
          case "EmphasisMark":
          case "CodeMark":
          case "StrikethroughMark": {
            const parent = node.node.parent;
            if (parent?.name === "FencedCode") break;
            const owner = parent ?? node;
            if (reveal && selectionTouchesRange(state, owner.from, owner.to)) {
              break;
            }
            add(node.from, node.to, hide);
            break;
          }
          case "QuoteMark": {
            if (active.has(line.number)) break;
            const end =
              state.doc.sliceString(node.to, node.to + 1) === " "
                ? node.to + 1
                : node.to;
            add(node.from, end, hide);
            break;
          }
          case "Link": {
            // On an active callout header line, rich rendering reveals `[!TYPE]`
            // for direct editing; do not hide its brackets as a shortcut link.
            if (
              reveal &&
              active.has(line.number) &&
              isCalloutHeaderMarker(state, node.node)
            ) {
              return false;
            }
            if (reveal && selectionTouchesRange(state, node.from, node.to)) {
              break;
            }
            const marks = node.node.getChildren("LinkMark");
            const url = node.node.getChild("URL");
            const [open, close] = marks;
            const last = marks[marks.length - 1];
            if (open && close && last) {
              const tailEnd = url ? last.to : close.to;
              if (
                state.doc.lineAt(close.from).number ===
                state.doc.lineAt(tailEnd).number
              ) {
                add(open.from, open.to, hide);
                add(close.from, tailEnd, hide);
              }
            }
            break;
          }
          case "Image": {
            // Stop descending whether rendered as a widget (to avoid overlapping
            // replace ranges from alt-text marks) or revealed for raw editing.
            if (reveal && selectionTouchesRange(state, node.from, node.to)) {
              return false;
            }
            const url = node.node.getChild("URL");
            if (!url) return false;
            const raw = state.doc.sliceString(url.from, url.to);
            const src = resolveImage(raw);
            if (!src) return false;
            if (
              state.doc.lineAt(node.from).number !==
              state.doc.lineAt(node.to).number
            ) {
              return false;
            }
            const text = state.doc.sliceString(node.from, node.to);
            const alt = /^!\[([^\]]*)\]/.exec(text)?.[1] ?? "";
            add(
              node.from,
              node.to,
              Decoration.replace({ widget: new ImageWidget(src, alt) }),
            );
            return false;
          }
          case "ListMark": {
            if (active.has(line.number)) break;
            const listItem = node.node.parent;
            const task = listItem?.getChild("Task");
            if (task) {
              add(node.from, task.from, hide);
            } else if (
              /[-*+]/.test(state.doc.sliceString(node.from, node.to))
            ) {
              add(
                node.from,
                node.to,
                Decoration.replace({ widget: new BulletWidget() }),
              );
            }
            break;
          }
          case "TaskMarker": {
            if (active.has(line.number)) break;
            const checked = /x/i.test(
              state.doc.sliceString(node.from, node.to),
            );
            add(
              node.from,
              node.to,
              Decoration.replace({ widget: new CheckboxWidget(checked) }),
            );
            break;
          }
          case "HorizontalRule":
            if (active.has(line.number)) break;
            add(
              node.from,
              node.to,
              Decoration.replace({ widget: new HorizontalRuleWidget() }),
            );
            break;
        }
      },
    });
  }

  ranges.sort(
    (a, b) =>
      a.from - b.from ||
      a.decoration.startSide - b.decoration.startSide ||
      b.to - a.to,
  );
  const builder = new RangeSetBuilder<Decoration>();
  let lastReplaceTo = -1;
  for (const range of ranges) {
    if (range.from < range.to) {
      if (range.from < lastReplaceTo) continue;
      lastReplaceTo = range.to;
    }
    builder.add(range.from, range.to, range.decoration);
  }
  return builder.finish();
}

function preview(reveal: boolean, resolveImage: ImageResolver): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      // Set when an update during a composition skipped the rebuild, so the
      // first later update refreshes the decorations even when it carries no
      // document, viewport or selection change of its own.
      private stale = false;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, reveal, resolveImage);
      }

      update(update: ViewUpdate) {
        const rebuild =
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          syntaxTree(update.startState) !== syntaxTree(update.state);

        if (update.view.compositionStarted) {
          // Replacing the DOM under an active IME composition makes WKWebView
          // drop the candidate window, so live preview and immersive mode keep
          // the current decorations until the composition ends. The mapped set
          // follows the edits without re-evaluating the syntax tree.
          // `compositionStarted` also covers the interval before the first
          // composition change, where `composing` is still false.
          if (update.docChanged) {
            this.decorations = this.decorations.map(update.changes);
          }
          this.stale ||= rebuild;
          return;
        }

        if (this.stale || rebuild) {
          this.stale = false;
          this.decorations = buildDecorations(
            update.view,
            reveal,
            resolveImage,
          );
        }
      }
    },
    { decorations: (value) => value.decorations },
  );

  if (reveal) return plugin;

  // Immersive mode: the cursor skips hidden Markdown markers instead of stepping into them.
  return [
    plugin,
    EditorView.atomicRanges.of(
      (view) => view.plugin(plugin)?.decorations ?? Decoration.none,
    ),
  ];
}

const markdownExtension = markdown({
  base: markdownLanguage,
  codeLanguages: languages,
  extensions: [mathMarkdown],
});

function modeExtension(
  mode: EditorMode,
  resolveImage: ImageResolver,
  renderInline: ReturnType<typeof createTableInlineRenderer>,
  onOpenLink?: (source: string) => void,
): Extension {
  const tables = tableEditing(mode, { resolveImage, onOpenLink, renderInline });
  switch (mode) {
    case "source":
      return tables;
    case "live":
      return [preview(true, resolveImage), tables, createRichRenderingExtensions({ mode })];
    case "immersive":
      return [preview(false, resolveImage), immersiveSelectionGuard(), tables, createRichRenderingExtensions({ mode })];
  }
}

function runtimePlatform(): AppPlatform {
  const platform = navigator.platform.toLowerCase();
  if (platform.includes("mac")) return "macos";
  if (platform.includes("win")) return "windows";
  return "linux";
}

const defaultResolveImage: ImageResolver = (src) => src;

function inlineTargetAtEvent(editorView: EditorView, event: MouseEvent) {
  const at = editorView.posAtCoords({
    x: event.clientX,
    y: event.clientY,
  });
  return at === null ? null : inlineTargetAt(editorView.state, at);
}

function currentScrollAnchor(view: EditorView) {
  const scrollTop = view.scrollDOM.scrollTop;
  const paddingTop = view.documentPadding.top;
  const block = view.lineBlockAtHeight(
    visibleTopHeight(scrollTop, paddingTop),
  );
  const line = view.state.doc.lineAt(block.from);
  const anchor = scrollAnchor(scrollTop, paddingTop, line.number, block.top);
  return { line, anchor };
}

function transferHasFiles(data: DataTransfer | null): boolean {
  if (!data) return false;
  return data.files.length > 0 || [...data.types].includes("Files");
}

function imageHandlers(
  onPasteImage: PasteImageHandler | undefined,
  createTicketAt: (at: number) => InsertionTicket,
): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      if (view.state.readOnly || view.compositionStarted) return false;
      const resolved = resolveSmartPaste(view.state, event.clipboardData);
      if (resolved.kind === "image") {
        if (!onPasteImage) return false;
        event.preventDefault();
        onPasteImage(createTicketAt(view.state.selection.main.head));
        return true;
      }
      if (resolved.kind === "markdown") {
        event.preventDefault();
        view.dispatch(
          view.state.replaceSelection(resolved.text),
          { userEvent: "input.paste", scrollIntoView: true },
        );
        return true;
      }
      return false;
    },
    drop(event) {
      if (!transferHasFiles(event.dataTransfer)) return false;
      // The browser would otherwise navigate to the dropped file. The native
      // MyGo drop event supplies the paths, token, and coordinates.
      event.preventDefault();
      return true;
    },
  });
}

interface PendingInsertion {
  ticketId: number;
  text: string;
}

interface TicketState {
  id: number;
  at: number;
}

function clampedPosition(value: unknown, docLength: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(docLength, value))
    : 0;
}

function selectionFromJSON(
  selection: SavedSelection | null | undefined,
  docLength: number,
): EditorSelection {
  if (!selection || !Array.isArray(selection.ranges) || selection.ranges.length === 0) {
    return EditorSelection.single(0);
  }
  const ranges = selection.ranges.map((range) =>
    EditorSelection.range(
      clampedPosition(range.anchor, docLength),
      clampedPosition(range.head ?? range.anchor, docLength),
    ),
  );
  const main = Math.min(
    Math.max(0, Number.isInteger(selection.main) ? selection.main : 0),
    ranges.length - 1,
  );
  return EditorSelection.create(ranges, main);
}

export function createEditor(options: CreateEditorOptions): EditorHandle {
  const {
    parent,
    doc,
    mode: initialMode = "live",
    platform = runtimePlatform(),
    commands = [],
    restore,
    find: initialFind,
    resolveImage = defaultResolveImage,
    onPasteImage,
    onChange,
    onCompositionEnd,
    onCompositionStart,
    onSelectionChange,
    onEditLinkImage,
    onOpenLink,
  } = options;

  const modeCompartment = new Compartment();
  const writingCompartment = new Compartment();
  const keymapCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();
  const tableInlineCache = new Map<string, string>();
  const renderTableInline = createTableInlineRenderer(tableInlineCache);
  let mode = initialMode;
  let linkSession: LinkImageEditorSession | null = null;
  let wrapContinuation: WrapContinuation | null = null;

  const enabledCommands = [...commands, ...commandRegistry];

  // An image insertion may arrive while an IME composition is still running.
  // It waits, and its ticket follows edits until the composition ends, so the
  // candidate window is never interrupted and the text lands where the user
  // dropped or pasted it.
  const pendingInsertions: PendingInsertion[] = [];
  const tickets = new Map<number, TicketState>();
  let nextTicketID = 1;
  let insertionScheduled = false;
  let view: EditorView;
  let destroyed = false;
  let scrollRestoreGeneration = 0;
  let stopScrollRestore: (() => void) | null = null;

  const anchorLine = (lineNumber: number) =>
    view.state.doc.line(
      Math.min(Math.max(1, lineNumber), view.state.doc.lines),
    );

  const cancelScrollRestore = () => {
    scrollRestoreGeneration++;
    stopScrollRestore?.();
    stopScrollRestore = null;
  };

  /**
   * Scrolls a line back to an in-line offset. The first assignment paints the
   * position right away, then up to six animation frames correct it against
   * the measured blocks: before the first measurement the top padding is still
   * zero and lines outside the viewport only have estimated heights, and
   * CodeMirror re-anchors estimated positions while it measures. Both would
   * otherwise move the restored line by several lines.
   *
   * The correction yields as soon as the user scrolls or types, the document
   * changes, the view is destroyed, or a newer anchor request arrives. The
   * alternative, mapping the anchor through every transaction, would make the
   * window in which the editor overrides the caret's own scrollIntoView and
   * the user's scroll longer; a new edit or external reload is the better
   * owner of the viewport, and reloads install a fresh anchor anyway.
   */
  const scrollToAnchor = (anchor: ScrollAnchor) => {
    cancelScrollRestore();
    const generation = scrollRestoreGeneration;
    const targetTop = () =>
      scrollTopForAnchor(
        anchor,
        view.documentPadding.top,
        view.lineBlockAt(anchorLine(anchor.line).from).top,
      );
    view.scrollDOM.scrollTop = targetTop();

    const userEvents = ["wheel", "touchstart", "pointerdown", "keydown"];
    const listenOptions = { capture: true, passive: true };
    const onUserInput = () => cancelScrollRestore();
    for (const event of userEvents) {
      view.dom.addEventListener(event, onUserInput, listenOptions);
    }
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      for (const event of userEvents) {
        view.dom.removeEventListener(event, onUserInput, listenOptions);
      }
      if (stopScrollRestore === stop) stopScrollRestore = null;
    };
    stopScrollRestore = stop;

    let frames = 0;
    let stable = 0;
    const settle = () => {
      if (destroyed || generation !== scrollRestoreGeneration) {
        stop();
        return;
      }
      if (frames++ >= 6) {
        stop();
        return;
      }
      const before = view.scrollDOM.scrollTop;
      view.scrollDOM.scrollTop = targetTop();
      stable =
        Math.abs(view.scrollDOM.scrollTop - before) < 0.5 ? stable + 1 : 0;
      if (stable < 2) requestAnimationFrame(settle);
      else stop();
    };
    requestAnimationFrame(settle);
  };

  const createTicketAt = (at: number): InsertionTicket => {
    const ticket: TicketState = { id: nextTicketID++, at };
    tickets.set(ticket.id, ticket);
    return ticket;
  };

  const presentLinkImage = (
    target: Parameters<typeof createLinkImageEditorSession>[1],
    preserveEditorFocus: boolean,
  ) => {
    linkSession?.dispose();
    const session = createLinkImageEditorSession(
      view,
      target,
      preserveEditorFocus,
      (invalidated) => {
        if (linkSession === invalidated) {
          linkSession = null;
          onEditLinkImage?.(null);
        }
      },
    );
    linkSession = session;
    onEditLinkImage?.(session);
  };

  const directInput: DirectInputState = {
    intent: null,
    composition: null,
    pendingCompositionEnd: null,
  };

  const insertTextAt = (at: number, text: string) => {
    const position = Math.max(0, Math.min(at, view.state.doc.length));
    const line = view.state.doc.lineAt(position);
    // Live and source modes keep the baseline placement: an image at the
    // beginning of a non-empty line gets its own line, otherwise it stays at
    // the cursor.
    if (mode !== "immersive") {
      const insert =
        position === line.from && line.length > 0 ? `${text}\n` : text;
      view.dispatch({
        changes: { from: position, insert },
        selection: { anchor: position + insert.length },
        annotations: isolateHistory.of("full"),
      });
      return;
    }

    const info = leadingMarkInfo(view.state, line);
    // A coordinate anywhere in a block's leading markup is ambiguous: putting
    // the image at that character would split the marker. Only on the block's
    // first line, treat the whole leading range as the block content start and
    // insert above the block; continuation lines keep the marker and place the
    // image after it. Empty blocks still receive the image after the marker.
    const inLeadingMarkup =
      info.block &&
      position <= info.contentStart &&
      line.to > info.contentStart &&
      startsBlockAtLine(view.state, line);
    const ownLine =
      inLeadingMarkup ||
      (!info.block && position === line.from && line.length > 0);
    const from = inLeadingMarkup
      ? line.from
      : info.block && position < info.contentStart
        ? info.contentStart
        : position;
    const insert = ownLine ? `${text}\n` : text;
    const anchor = inLeadingMarkup
      ? info.contentStart + insert.length
      : from + insert.length;
    view.dispatch({
      changes: { from, insert },
      selection: { anchor },
      // Keep every image insertion its own undo step, even when it follows
      // typing closely.
      annotations: isolateHistory.of("full"),
    });
  };

  const flushPendingInsertions = () => {
    insertionScheduled = false;
    if (view.compositionStarted || view.composing) return;
    while (pendingInsertions.length > 0) {
      const pending = pendingInsertions.shift()!;
      const ticket = tickets.get(pending.ticketId);
      if (!ticket) continue;
      insertTextAt(ticket.at, pending.text);
      tickets.delete(ticket.id);
    }
  };

  const scheduleInsertion = () => {
    if (insertionScheduled) return;
    insertionScheduled = true;
    queueMicrotask(flushPendingInsertions);
  };

  const insertImages = (ticket: InsertionTicket, markdown: readonly string[]) => {
    const current = tickets.get(ticket.id);
    if (!current) return;
    const text = markdown.filter((item) => item !== "").join("\n");
    if (text === "") {
      tickets.delete(ticket.id);
      return;
    }
    if (view.compositionStarted || view.composing) {
      pendingInsertions.push({ ticketId: ticket.id, text });
      return;
    }
    insertTextAt(current.at, text);
    tickets.delete(ticket.id);
  };

  // A composition tail, or another non-direct input that reaches
  // `inputHandler` (such as a spell-check replacement), keeps CodeMirror's
  // default semantics, except that a non-empty selection must never reach
  // closeBrackets pairing. `insert` is CodeMirror's own literal replacement
  // transaction for the observed input, so dispatching it preserves its
  // change mapping while bypassing the later input handlers.
  const applyNonDirectInput = (
    editorView: EditorView,
    text: string,
    insert: () => Transaction,
  ): boolean => {
    if (
      !isBracketInputCharacter(text) ||
      !editorView.state.selection.ranges.some((range) => !range.empty)
    ) {
      return false;
    }
    editorView.dispatch(insert());
    return true;
  };

  const handleCompositionStart = () => {
    noteCompositionStart(directInput, view.state);
    wrapContinuation = null;
    onCompositionStart?.();
  };

  const handleCompositionEnd = (event: Event) => {
    noteCompositionEnd(
      directInput,
      event instanceof CompositionEvent ? event.data : "",
      view.state,
    );
    onCompositionEnd?.();
    if (pendingInsertions.length > 0) scheduleInsertion();
  };

  // External edits are one change over the common prefix and suffix. That is
  // enough for CodeMirror to map the selection and scroll position through an
  // insertion or deletion elsewhere in the document.
  const replaceDocument = (text: string) => {
    const current = view.state.doc.toString();
    if (current === text) return;
    let prefix = 0;
    const limit = Math.min(current.length, text.length);
    while (prefix < limit && current[prefix] === text[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < limit - prefix &&
      current[current.length - 1 - suffix] === text[text.length - 1 - suffix]
    ) {
      suffix++;
    }
    const changes = ChangeSet.of(
      {
        from: prefix,
        to: current.length - suffix,
        insert: text.slice(prefix, text.length - suffix),
      },
      current.length,
    );
    const { line: topLine, anchor } = currentScrollAnchor(view);
    const mappedTop = changes.mapPos(topLine.from, 1);
    view.dispatch({ changes });
    // The top line keeps its text across an edit elsewhere, so it is the
    // stable reference for both the selection and the visible area.
    scrollToAnchor({
      line: view.state.doc.lineAt(mappedTop).number,
      offset: anchor.offset,
    });
  };

  let checkboxFocus: CheckboxFocusGuard | null = null;
  const extensions: Extension[] = [
    Prec.highest(
      EditorView.domEventHandlers({
        keydown(event, editorView) {
          noteDirectKeydown(directInput, event, editorView.state);
          if (
            event.key !== "`" ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.isComposing
          ) {
            wrapContinuation = null;
          }
          return false;
        },
        beforeinput(event, editorView) {
          const inputEvent = event as InputEvent;
          if (
            editorView.compositionStarted ||
            editorView.composing ||
            inputEvent.isComposing
          ) {
            noteCompositionBeforeInput(directInput, inputEvent);
            clearDirectInput(directInput);
            return false;
          }
          noteDirectBeforeInput(
            directInput,
            inputEvent,
            editorView.state,
          );
          return false;
        },
        focusout() {
          clearDirectInput(directInput);
          directInput.composition = null;
          wrapContinuation = null;
          return false;
        },
        mousedown(event, editorView) {
          if (
            event.defaultPrevented ||
            editorView.compositionStarted ||
            editorView.composing ||
            event.button !== 0 ||
            onOpenLink === undefined ||
            !(event.metaKey || event.ctrlKey) ||
            event.altKey ||
            event.shiftKey ||
            (event.target instanceof Element &&
              event.target.closest(".cm-nicole-checkbox"))
          ) {
            return false;
          }
          const target = inlineTargetAtEvent(editorView, event);
          if (target?.kind !== "link") return false;
          // CodeMirror adds a selection range during mousedown. Consume the
          // modified link gesture here so the later click can open it without
          // changing the selection or starting a drag.
          event.preventDefault();
          return true;
        },
        click(event, editorView) {
          if (
            event.defaultPrevented ||
            editorView.compositionStarted ||
            editorView.composing
          ) {
            return false;
          }
          if (event.target instanceof Element && event.target.closest(".cm-nicole-checkbox")) {
            return false;
          }
          const modifierClick =
            (event.metaKey || event.ctrlKey) &&
            !event.altKey &&
            !event.shiftKey;
          if (modifierClick && onOpenLink !== undefined) {
            const target = inlineTargetAtEvent(editorView, event);
            if (target?.kind !== "link") return false;
            event.preventDefault();
            onOpenLink(target.urlSource);
            return true;
          }
          if (
            mode !== "immersive" ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey
          ) {
            return false;
          }
          const target = inlineTargetAtEvent(editorView, event);
          if (!target) return false;
          presentLinkImage(target, true);
          return false;
        },
      }),
    ),
    Prec.highest(
      EditorView.inputHandler.of((editorView, _from, _to, text, insert) => {
        if (editorView.compositionStarted || editorView.composing) {
          noteCompositionInput(directInput, text);
          clearDirectInput(directInput);
          return false;
        }
        if (takePendingCompositionTail(directInput, text, editorView.state)) {
          wrapContinuation = null;
          return applyNonDirectInput(editorView, text, insert);
        }
        const character = takeDirectInput(directInput, text, editorView.state);
        if (character === null) {
          wrapContinuation = null;
          return applyNonDirectInput(editorView, text, insert);
        }
        const isBacktickContinuation =
          character === "`" &&
          wrapContinuationActive(
            editorView.state,
            character,
            wrapContinuation,
          );
        const plan = isWrapCharacter(character)
          ? planWrapInput(
              editorView.state,
              character,
              isBacktickContinuation ? wrapContinuation : null,
            )
          : planBracketInput(editorView.state, character);
        if (plan === null) {
          wrapContinuation = null;
          return false;
        }
        if (
          character === "[" &&
          mode === "immersive" &&
          plan.linkDrafts.length > 0
        ) {
          wrapContinuation = null;
          presentLinkImage(plan.linkDrafts, false);
          return true;
        }
        if (plan.noop) {
          wrapContinuation = null;
          return true;
        }
        editorView.dispatch({
          changes: plan.changes,
          selection: plan.selection,
          userEvent: "input.type",
          annotations: isolateHistory.of("full"),
        });
        wrapContinuation =
          character === "`" && plan.wrapped
            ? {
                doc: editorView.state.doc,
                selection: editorView.state.selection,
                character,
              }
            : null;
        return true;
      }),
    ),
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
    keymapCompartment.of(createCommandKeymap(enabledCommands, platform)),
    writingCompartment.of(writingExtensions(options.writingPreferences)),
    imageHandlers(onPasteImage, createTicketAt),
    EditorView.updateListener.of((update) => {
      // Keep the composition range evidence valid across document updates.
      // An external edit elsewhere must not make an already-complete no-op
      // composition look pending, and a late end must not use stale positions.
      if (directInput.composition !== null && update.docChanged) {
        const mapped = EditorSelection.single(
          directInput.composition.startRange.from,
          directInput.composition.startRange.to,
        ).map(update.changes).main;
        directInput.composition.startDoc = update.state.doc;
        directInput.composition.startRange = {
          from: mapped.from,
          to: mapped.to,
          text: update.state.sliceDoc(mapped.from, mapped.to),
        };
      }
      const pendingCompositionEnd = directInput.pendingCompositionEnd;
      if (pendingCompositionEnd !== null && update.state !== pendingCompositionEnd.state) {
        if (update.state.doc === pendingCompositionEnd.state.doc &&
            update.state.selection.eq(pendingCompositionEnd.state.selection, true)) {
          // Decoration refreshes preserve the pending IME input's content and range.
          pendingCompositionEnd.state = update.state;
        } else {
          directInput.pendingCompositionEnd = null;
        }
      }
      if (
        directInput.intent !== null &&
        (update.state.doc !== directInput.intent.doc ||
          !update.state.selection.eq(directInput.intent.selection, true))
      ) {
        clearDirectInput(directInput);
      }
      if (
        wrapContinuation !== null &&
        (update.state.doc !== wrapContinuation.doc ||
          !update.state.selection.eq(wrapContinuation.selection, true))
      ) {
        wrapContinuation = null;
      }
      linkSession?.update(update);
      const selectionChanged = !update.state.selection.eq(
        update.startState.selection,
        true,
      );
      if (
        selectionChanged &&
        !update.view.compositionStarted &&
        !update.view.composing
      ) {
        onSelectionChange?.();
      }
      for (const transaction of update.transactions) {
        if (!transaction.effects.some((effect) => effect.is(openLinkEditorEffect))) {
          continue;
        }
        presentLinkImage(linkEditorTarget(update.state), false);
        break;
      }
      checkboxFocus?.onViewUpdate();
      if (update.docChanged) {
        // The edit, not the pending restore, owns the viewport now.
        cancelScrollRestore();
        for (const ticket of tickets.values()) {
          ticket.at = update.changes.mapPos(ticket.at, 1);
        }
        onChange?.(update.state.doc.toString());
      }
      if (
        pendingInsertions.length > 0 &&
        !update.view.compositionStarted &&
        !update.view.composing
      ) {
        scheduleInsertion();
      }
    }),
    modeCompartment.of(modeExtension(mode, resolveImage, renderTableInline, onOpenLink)),
  ];

  let initialState: EditorState | null = null;
  if (restore?.history != null) {
    try {
      initialState = EditorState.fromJSON(
        {
          doc,
          selection: selectionFromJSON(restore.selection, doc.length).toJSON(),
          history: restore.history,
        },
        { extensions },
        { history: historyField },
      );
    } catch {
      // A history entry from a document that changed on disk should not keep
      // the tab from opening; fall back to the same text without history.
    }
  }
  view = new EditorView({
    parent,
    state:
      initialState ??
      EditorState.create({
        doc,
        selection: restore?.selection
          ? selectionFromJSON(restore.selection, doc.length)
          : undefined,
        extensions,
      }),
  });
  const find = createFindReplaceController(view, initialFind);
  view.contentDOM.addEventListener("compositionstart", handleCompositionStart);
  view.contentDOM.addEventListener("compositionend", handleCompositionEnd);

  const detachBoundaryInsertKey = attachImmersiveBoundaryKeyHandler(view, {
    platform,
    getMode: () => mode,
    isBlocked: () => isTaskCheckboxFocused(view),
  });
  checkboxFocus = attachCheckboxFocusGuard(view, {
    platform,
    isDestroyed: () => destroyed,
  });

  // Reconfiguring a compartment is not filtered by the newly installed
  // compartment, and an initial or restored selection is not a transaction at
  // all. Normalize both cases explicitly so entering immersive mode never
  // leaves the caret inside hidden markup. A live composition keeps its
  // selection untouched.
  if (mode === "immersive") normalizeImmersiveSelection(view);

  if (restore?.scrollTopLine != null) {
    scrollToAnchor({
      line: restore.scrollTopLine,
      offset: restore.scrollTopOffset ?? 0,
    });
  }

  return {
    get view() {
      return view;
    },
    get mode() {
      return mode;
    },
    search: find,
    setReadOnly(value) { view.dispatch({ effects: readOnlyCompartment.reconfigure([EditorState.readOnly.of(value), EditorView.editable.of(!value)]) }); },
    setWritingPreferences(value) { view.dispatch({effects:writingCompartment.reconfigure(writingExtensions(value))}); },
    refreshKeybindings() { view.dispatch({effects:keymapCompartment.reconfigure(createCommandKeymap(enabledCommands,platform))}); },
    setMode(next) {
      if (next === mode) return;
      mode = next;
      view.dispatch({
        effects: modeCompartment.reconfigure(
          modeExtension(next, resolveImage, renderTableInline, onOpenLink),
        ),
      });
      if (next === "immersive") {
        normalizeImmersiveSelection(view);
      } else {
        cancelImmersiveParsing(view);
      }
    },
    replaceDocument,
    undo() {
      return !view.compositionStarted && historyUndo(view);
    },
    redo() {
      return !view.compositionStarted && historyRedo(view);
    },
    insertPlainText(text) {
      if (
        destroyed ||
        view.state.readOnly ||
        view.compositionStarted ||
        view.composing
      ) {
        return false;
      }
      const normalized = text.replace(/\r\n?/g, "\n");
      if (normalized.length === 0) return false;
      view.dispatch(view.state.replaceSelection(normalized), {
        userEvent: "input.paste",
        scrollIntoView: true,
      });
      return true;
    },
    containsPoint(x, y) {
      const element = document.elementFromPoint(x, y);
      return element !== null && view.dom.contains(element);
    },
    createInsertionTicket(x, y) {
      const at = view.posAtCoords({ x, y });
      if (at === null) return null;
      return createTicketAt(at);
    },
    insertImages,
    getLayoutSnapshot() {
      const { anchor } = currentScrollAnchor(view);
      return {
        selection: view.state.selection.toJSON() as SavedSelection,
        scrollTopLine: anchor.line,
        scrollTopOffset: anchor.offset,
      };
    },
    getRestoreState() {
      const { anchor } = currentScrollAnchor(view);
      const stateJSON = view.state.toJSON({ history: historyField });
      return {
        selection: view.state.selection.toJSON() as SavedSelection,
        history: stateJSON.history ?? null,
        scrollTopLine: anchor.line,
        scrollTopOffset: anchor.offset,
      };
    },
    focus() {
      view.focus();
    },
    destroy() {
      destroyed = true;
      linkSession?.dispose();
      linkSession = null;
      clearDirectInput(directInput);
      directInput.composition = null;
      wrapContinuation = null;
      find.destroy();
      checkboxFocus.destroy();
      detachBoundaryInsertKey();
      cancelImmersiveParsing(view);
      stopScrollRestore?.();
      stopScrollRestore = null;
      pendingInsertions.length = 0;
      tickets.clear();
      tableInlineCache.clear();
      view.contentDOM.removeEventListener(
        "compositionstart",
        handleCompositionStart,
      );
      view.contentDOM.removeEventListener("compositionend", handleCompositionEnd);
      view.destroy();
    },
  };
}
