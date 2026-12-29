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
import {
  markdownKeymap,
  markdownLanguage,
  pasteURLAsLink,
} from "@codemirror/lang-markdown";
import {
  Language,
  LanguageSupport,
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { MarkdownParser, parseCode } from "@lezer/markdown";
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
  frontmatterMarkdown,
  mathMarkdown,
  richCalloutMarkerReplaces,
} from "./rendering";
let inlinePreviewModule: Promise<typeof import("./rendering/preview")> | null = null;
const MAX_TABLE_INLINE_CACHE = 256;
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
import { resolveFencedCodeParser } from "./rendering/code-languages";
import type { SyntaxNode } from "@lezer/common";
import { tableEditing, type TableEditorSession } from "./tables";

import type { AppPlatform } from "../app/platform";
import { commandRegistry } from "../commands/registry";
import {
  attachCheckboxFocusGuard,
  isTaskCheckboxFocused,
  type CheckboxFocusGuard,
} from "./checkbox-focus";
import { isEditorComposing } from "./composition-state";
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
import { jumpHighlightExtension } from "./jump-highlight";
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
export type { TableEditorSession } from "./tables";

function guardHistoryCommand(
  fn: ((view: EditorView) => boolean) | undefined,
): ((view: EditorView) => boolean) | undefined {
  if (!fn) return undefined;
  return (view) => {
    if (
      view.compositionStarted ||
      view.composing ||
      isEditorComposing(view.state)
    ) {
      return false;
    }
    if (view.state.readOnly) {
      return true;
    }
    return fn(view);
  };
}

const guardedHistoryKeymap = historyKeymap.map((binding) => ({
  ...binding,
  run: guardHistoryCommand(binding.run),
  shift: guardHistoryCommand(binding.shift),
  any: binding.any
    ? (view: EditorView, event: KeyboardEvent) => {
        if (
          view.compositionStarted ||
          view.composing ||
          isEditorComposing(view.state)
        ) {
          return false;
        }
        if (view.state.readOnly) {
          return true;
        }
        return binding.any!(view, event);
      }
    : undefined,
}));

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
    ...guardedHistoryKeymap,
    ...completionKeymap,
    { key: "Mod-Shift-l", run: selectSelectionMatches },
    { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
  ]),
];

class StaticSpanWidget extends WidgetType {
  constructor(
    readonly className: string,
    readonly text = "",
  ) {
    super();
  }

  override eq(other: WidgetType) {
    return (
      other instanceof StaticSpanWidget &&
      other.className === this.className &&
      other.text === this.text
    );
  }

  toDOM() {
    const span = document.createElement("span");
    span.className = this.className;
    if (this.text) span.textContent = this.text;
    return span;
  }
}

const BULLET_DECO = Decoration.replace({
  widget: new StaticSpanWidget("cm-nicole-bullet", "•"),
});
const HR_DECO = Decoration.replace({
  widget: new StaticSpanWidget("cm-nicole-hr"),
});

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  override eq(other: CheckboxWidget) {
    return other.checked === this.checked;
  }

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

    const syncCheckedFromDoc = () => {
      const pos = view.posAtDOM(box);
      const checked = /x/i.test(view.state.sliceDoc(pos + 1, pos + 2));
      input.checked = checked;
      box.classList.toggle("cm-nicole-checkbox-checked", checked);
      return checked;
    };

    const isCheckboxBlocked = () =>
      view.state.readOnly ||
      view.compositionStarted ||
      view.composing ||
      isEditorComposing(view.state);

    box.addEventListener("mousedown", (event) => event.preventDefault());
    input.addEventListener("change", (event) => {
      if (isCheckboxBlocked()) {
        event.preventDefault();
        syncCheckedFromDoc();
      }
    });
    box.addEventListener("click", (event) => {
      if (isCheckboxBlocked()) {
        event.preventDefault();
        if (event.target !== input) {
          syncCheckedFromDoc();
        }
        queueMicrotask(syncCheckedFromDoc);
        return;
      }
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
    private stale = false;
    constructor(view: EditorView) {
      this.cachedDoc = view.state.doc;
      this.cachedEnd = frontmatterEnd(view.state);
      this.decorations = buildFrontmatterDecorations(view, this.cachedEnd);
    }
    update(update: ViewUpdate) {
      const docChanged =
        update.docChanged || update.state.doc !== this.cachedDoc;
      if (update.view.compositionStarted || update.view.composing) {
        if (update.docChanged) {
          this.decorations = this.decorations.map(update.changes);
        }
        if (
          docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.stale = true;
        }
        return;
      }
      if (this.stale || docChanged) {
        this.stale = false;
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

const ATX_HEADING_DECOS: Readonly<Record<string, Decoration>> = {
  ATXHeading1: Decoration.line({ class: "cm-nicole-h1" }),
  ATXHeading2: Decoration.line({ class: "cm-nicole-h2" }),
  ATXHeading3: Decoration.line({ class: "cm-nicole-h3" }),
  ATXHeading4: Decoration.line({ class: "cm-nicole-h4" }),
  ATXHeading5: Decoration.line({ class: "cm-nicole-h5" }),
  ATXHeading6: Decoration.line({ class: "cm-nicole-h6" }),
};
const QUOTE_LINE_DECO = Decoration.line({ class: "cm-nicole-quote" });

interface SensitiveRange {
  from: number;
  to: number;
  touched: boolean;
}

interface BuiltDecorations {
  decorations: DecorationSet;
  active: Set<number>;
  sensitive: SensitiveRange[];
}

function sameNumberSet(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

function buildDecorations(
  view: EditorView,
  reveal: boolean,
  resolveImage: ImageResolver,
): BuiltDecorations {
  const { state } = view;
  const metadataEnd = frontmatterEnd(state) ?? 0;
  const active = reveal ? activeLines(state, view.visibleRanges) : new Set<number>();
  const sensitive: SensitiveRange[] = [];
  const quotedLines = new Set<number>();
  const ranges: { from: number; to: number; decoration: Decoration }[] = [];
  const add = (from: number, to: number, decoration: Decoration) =>
    ranges.push({ from, to, decoration });
  const isSensitiveTouched = (from: number, to: number): boolean => {
    if (!reveal) return false;
    const touched = selectionTouchesRange(state, from, to);
    sensitive.push({ from, to, touched });
    return touched;
  };

  for (const { from, to } of view.visibleRanges) {
    const visibleFromLine = state.doc.lineAt(from).number;
    const visibleToLine = state.doc.lineAt(to).number;
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== "Document" && node.from < metadataEnd) return false;
        if (node.name === "Table") return false;
        if (richCalloutMarkerReplaces(state, node.from, node.to)) return false;

        const headingDeco = ATX_HEADING_DECOS[node.name];
        if (headingDeco) {
          const line = state.doc.lineAt(node.from);
          add(line.from, line.from, headingDeco);
          return;
        }

        if (node.name === "Blockquote") {
          const start = Math.max(state.doc.lineAt(node.from).number, visibleFromLine);
          const last = Math.min(state.doc.lineAt(node.to).number, visibleToLine);
          for (let number = start; number <= last; number++) {
            if (quotedLines.has(number)) continue;
            quotedLines.add(number);
            const target = state.doc.line(number);
            add(target.from, target.from, QUOTE_LINE_DECO);
          }
          return;
        }

        switch (node.name) {
          case "HeaderMark": {
            const line = state.doc.lineAt(node.from);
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
            if (reveal) {
              const touched = selectionTouchesRange(state, owner.from, owner.to);
              sensitive.push({ from: owner.from, to: owner.to, touched });
              if (touched) break;
            }
            add(node.from, node.to, hide);
            break;
          }
          case "QuoteMark": {
            const line = state.doc.lineAt(node.from);
            if (active.has(line.number)) break;
            const end =
              state.doc.sliceString(node.to, node.to + 1) === " "
                ? node.to + 1
                : node.to;
            add(node.from, end, hide);
            break;
          }
          case "Link": {
            if (
              reveal &&
              active.has(state.doc.lineAt(node.from).number) &&
              isCalloutHeaderMarker(state, node.node)
            ) {
              return false;
            }
            if (isSensitiveTouched(node.from, node.to)) break;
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
            if (isSensitiveTouched(node.from, node.to)) return false;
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
            const line = state.doc.lineAt(node.from);
            if (active.has(line.number)) break;
            const listItem = node.node.parent;
            const task = listItem?.getChild("Task");
            if (task) {
              add(node.from, task.from, hide);
            } else if (
              /[-*+]/.test(state.doc.sliceString(node.from, node.to))
            ) {
              add(node.from, node.to, BULLET_DECO);
            }
            break;
          }
          case "TaskMarker": {
            const line = state.doc.lineAt(node.from);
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
          case "HorizontalRule": {
            const line = state.doc.lineAt(node.from);
            if (active.has(line.number)) break;
            add(node.from, node.to, HR_DECO);
            break;
          }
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
  return { decorations: builder.finish(), active, sensitive };
}

function preview(reveal: boolean, resolveImage: ImageResolver): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private active: Set<number>;
      private sensitive: SensitiveRange[];
      private stale = false;

      constructor(view: EditorView) {
        const built = buildDecorations(view, reveal, resolveImage);
        this.decorations = built.decorations;
        this.active = built.active;
        this.sensitive = built.sensitive;
      }

      private selectionAffectsDecorations(update: ViewUpdate): boolean {
        const nextActive = activeLines(update.state, update.view.visibleRanges);
        if (!sameNumberSet(this.active, nextActive)) return true;
        for (const item of this.sensitive) {
          if (selectionTouchesRange(update.state, item.from, item.to) !== item.touched) {
            return true;
          }
        }
        return false;
      }

      update(update: ViewUpdate) {
        const structural =
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state);
        const rebuild =
          structural ||
          (reveal && update.selectionSet && (this.stale || this.selectionAffectsDecorations(update)));

        if (update.view.compositionStarted) {
          if (update.docChanged) {
            this.decorations = this.decorations.map(update.changes);
          }
          this.stale ||= structural || (reveal && update.selectionSet);
          return;
        }

        if (this.stale || rebuild) {
          this.stale = false;
          const built = buildDecorations(
            update.view,
            reveal,
            resolveImage,
          );
          this.decorations = built.decorations;
          this.active = built.active;
          this.sensitive = built.sensitive;
        }
      }
    },
    { decorations: (value) => value.decorations },
  );

  if (reveal) return plugin;

  return [
    plugin,
    EditorView.atomicRanges.of(
      (view) => view.plugin(plugin)?.decorations ?? Decoration.none,
    ),
  ];
}

const markdownParser = markdownLanguage.parser;
if (!(markdownParser instanceof MarkdownParser)) {
  throw new RangeError("Expected markdownLanguage.parser to be a MarkdownParser");
}
const guardedMarkdownKeymap = markdownKeymap.map((binding) => ({
  ...binding,
  run: binding.run
    ? (view: EditorView) =>
        !view.state.readOnly &&
        !view.compositionStarted &&
        !view.composing &&
        !isEditorComposing(view.state) &&
        binding.run!(view)
    : undefined,
  shift: binding.shift
    ? (view: EditorView) =>
        !view.state.readOnly &&
        !view.compositionStarted &&
        !view.composing &&
        !isEditorComposing(view.state) &&
        binding.shift!(view)
    : undefined,
}));

const markdownExtension = new LanguageSupport(
  new Language(
    markdownLanguage.data,
    markdownParser.configure([
      frontmatterMarkdown,
      mathMarkdown,
      parseCode({ codeParser: resolveFencedCodeParser }),
    ]),
    [],
    "markdown",
  ),
  [pasteURLAsLink, Prec.high(keymap.of(guardedMarkdownKeymap))],
);

function modeExtension(
  mode: EditorMode,
  resolveImage: ImageResolver,
  renderInline: ReturnType<typeof createTableInlineRenderer>,
  onOpenLink?: (source: string) => void,
  onEditTable?: (session: TableEditorSession | null) => void,
): Extension {
  const tables = tableEditing(mode, {
    resolveImage,
    onOpenLink,
    renderInline,
    onEditTable,
  });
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
  isDestroyed: () => boolean,
): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      if (
        isDestroyed() ||
        view.state.readOnly ||
        view.compositionStarted ||
        view.composing
      ) {
        return false;
      }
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
    onEditTable,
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
    if (destroyed || view.state.readOnly) return;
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
      annotations: isolateHistory.of("full"),
    });
  };

  const discardPendingInsertions = () => {
    while (pendingInsertions.length > 0) {
      const pending = pendingInsertions.shift()!;
      tickets.delete(pending.ticketId);
    }
  };

  const flushPendingInsertions = () => {
    insertionScheduled = false;
    if (destroyed || view.state.readOnly) {
      discardPendingInsertions();
      return;
    }
    if (view.compositionStarted || view.composing) return;
    while (pendingInsertions.length > 0) {
      if (destroyed || view.state.readOnly) {
        discardPendingInsertions();
        return;
      }
      const pending = pendingInsertions.shift()!;
      const ticket = tickets.get(pending.ticketId);
      if (!ticket) continue;
      tickets.delete(ticket.id);
      insertTextAt(ticket.at, pending.text);
    }
  };

  const scheduleInsertion = () => {
    if (insertionScheduled || destroyed) return;
    insertionScheduled = true;
    queueMicrotask(flushPendingInsertions);
  };

  const insertImages = (ticket: InsertionTicket, markdown: readonly string[]) => {
    const current = tickets.get(ticket.id);
    if (!current) return;
    if (destroyed || view.state.readOnly) {
      tickets.delete(ticket.id);
      return;
    }
    const text = markdown.filter((item) => item !== "").join("\n");
    if (text === "") {
      tickets.delete(ticket.id);
      return;
    }
    if (view.compositionStarted || view.composing) {
      pendingInsertions.push({ ticketId: ticket.id, text });
      return;
    }
    tickets.delete(ticket.id);
    insertTextAt(current.at, text);
  };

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
    if (destroyed) return;
    noteCompositionEnd(
      directInput,
      event instanceof CompositionEvent ? event.data : "",
      view.state,
    );
    onCompositionEnd?.();
    if (!destroyed && pendingInsertions.length > 0) scheduleInsertion();
  };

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
            editorView.state.readOnly ||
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
        paste(event, editorView) {
          if (destroyed || editorView.state.readOnly) {
            event.preventDefault();
            return true;
          }
          if (
            editorView.compositionStarted ||
            editorView.composing ||
            isEditorComposing(editorView.state)
          ) {
            return true;
          }
          return false;
        },
      }),
    ),
    Prec.highest(
      EditorView.inputHandler.of((editorView, _from, _to, text, insert) => {
        if (editorView.state.readOnly) {
          return false;
        }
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
    jumpHighlightExtension(),
    keymapCompartment.of(createCommandKeymap(enabledCommands, platform)),
    writingCompartment.of(writingExtensions(options.writingPreferences)),
    imageHandlers(onPasteImage, createTicketAt, () => destroyed),
    EditorView.updateListener.of((update) => {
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
        if (!update.state.readOnly) {
          presentLinkImage(linkEditorTarget(update.state), false);
        }
        break;
      }
      checkboxFocus?.onViewUpdate();
      if (update.docChanged) {
        cancelScrollRestore();
        for (const ticket of tickets.values()) {
          ticket.at = update.changes.mapPos(ticket.at, 1);
        }
        onChange?.(update.state.doc.toString());
      }
      if (
        !destroyed &&
        !update.state.readOnly &&
        pendingInsertions.length > 0 &&
        !update.view.compositionStarted &&
        !update.view.composing
      ) {
        scheduleInsertion();
      }
    }),
    modeCompartment.of(
      modeExtension(
        mode,
        resolveImage,
        renderTableInline,
        onOpenLink,
        onEditTable,
      ),
    ),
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
    } catch {}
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
    setReadOnly(value) {
      if (destroyed) return;
      if (value) {
        discardPendingInsertions();
      }
      view.dispatch({
        effects: readOnlyCompartment.reconfigure([
          EditorState.readOnly.of(value),
          EditorView.editable.of(!value),
        ]),
      });
    },
    setWritingPreferences(value) { view.dispatch({effects:writingCompartment.reconfigure(writingExtensions(value))}); },
    refreshKeybindings() { view.dispatch({effects:keymapCompartment.reconfigure(createCommandKeymap(enabledCommands,platform))}); },
    setMode(next) {
      if (next === mode) return;
      mode = next;
      view.dispatch({
        effects: modeCompartment.reconfigure(
          modeExtension(
            next,
            resolveImage,
            renderTableInline,
            onOpenLink,
            onEditTable,
          ),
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
      return !view.state.readOnly && !view.compositionStarted && historyUndo(view);
    },
    redo() {
      return !view.state.readOnly && !view.compositionStarted && historyRedo(view);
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
      if (destroyed) return false;
      const element = document.elementFromPoint(x, y);
      return element !== null && view.dom.contains(element);
    },
    createInsertionTicket(x, y) {
      if (destroyed || view.state.readOnly) return null;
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
