import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  StateField,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

import { editorCompositionBridge, isEditorComposing } from "../composition-state";
import { frontmatterEnd } from "../markdown-context";
import type { EditorMode, ImageResolver } from "../types";
import {
  getViewportWindow,
  viewportWindowChanged,
  type ViewportWindow,
} from "../viewport-window";
import {
  MAX_TABLE_CELLS,
  cloneMarkdownTable,
  exceedsCellLimit,
  extractTableFromNode,
  serializeMarkdownTable,
  type MarkdownTable,
} from "./model";

export { MAX_TABLE_CELLS, exceedsCellLimit };

export interface TableEditorSession {
  readonly view: EditorView;
  readonly table: MarkdownTable;
  readonly startRow: number;
  readonly startColumn: number;
  readonly valid: boolean;
  apply(draft: MarkdownTable): boolean;
  editSource(): boolean;
  cancel(): void;
  dispose(): void;
}

export interface TableEditingOptions {
  renderInline?: (
    source: string,
    options?: { resolveImage?: ImageResolver; signal?: AbortSignal },
  ) => Promise<string | null> | string | null;
  resolveImage?: ImageResolver;
  onOpenLink?: (source: string) => void;
  onEditTable?: (session: TableEditorSession | null) => void;
}

interface TableRange {
  from: number;
  to: number;
  table: MarkdownTable;
  sourceOnly: boolean;
}

interface TableState {
  ranges: readonly TableRange[];
  sourceVisible: readonly boolean[];
  decorations: DecorationSet;
}

const controllers = new WeakMap<EditorView, TableController>();
const tableWidgetControllers = new WeakMap<HTMLElement, AbortController>();
const MAX_TABLE_SOURCE_LENGTH = 256 * 1024;

function sourceOnly(table: MarkdownTable): boolean {
  return (
    table.source.length > MAX_TABLE_SOURCE_LENGTH ||
    exceedsCellLimit(table.headers.length, table.rows.length)
  );
}

export function tableRanges(
  state: EditorState,
  window: ViewportWindow | null = null,
): TableRange[] {
  const ranges: TableRange[] = [];
  const metadataEnd = frontmatterEnd(state) ?? 0;
  const tree = syntaxTree(state);
  tree.iterate({
    from: window?.from,
    to: window?.to,
    enter(node) {
      if (node.name !== "Document" && node.from < metadataEnd) return false;
      if (node.name !== "Table") return;
      if (node.to >= tree.length && tree.length < state.doc.length) return false;
      const from = state.doc.lineAt(node.from).from;
      const to = state.doc.lineAt(node.to).to;
      const source = state.sliceDoc(from, to);
      const table =
        source.length > MAX_TABLE_SOURCE_LENGTH
          ? {
              source,
              headers: [],
              rows: [],
              alignments: [],
              headerPrefix: "",
              delimiterPrefix: "",
              rowPrefixes: [],
            }
          : extractTableFromNode(node.node, source, from);
      if (table) ranges.push({ from, to, table, sourceOnly: sourceOnly(table) });
      return false;
    },
  });
  return ranges;
}

function selected(state: EditorState, range: TableRange): boolean {
  return state.selection.ranges.some((selection) =>
    selection.empty
      ? selection.head >= range.from && selection.head < range.to
      : selection.from < range.to && selection.to > range.from,
  );
}

function button(label: string, action: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", (event) => {
    event.preventDefault();
    action();
  });
  return element;
}

class TableWidget extends WidgetType {
  constructor(
    readonly table: MarkdownTable,
    readonly isSourceOnly: boolean,
    readonly options: TableEditingOptions,
    readonly sourceVisible: boolean,
  ) {
    super();
  }
  override eq(other: TableWidget): boolean {
    return (
      this.table.source === other.table.source &&
      this.isSourceOnly === other.isSourceOnly &&
      this.sourceVisible === other.sourceVisible
    );
  }
  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-nicole-table";
    wrapper.contentEditable = "false";
    const toolbar = wrapper.appendChild(document.createElement("div"));
    toolbar.className = "cm-nicole-table-toolbar";
    const edit = toolbar.appendChild(
      button("编辑表格", () => controllers.get(view)?.openAtDOM(wrapper)),
    );
    edit.disabled = this.isSourceOnly;
    if (this.isSourceOnly) {
      const notice = toolbar.appendChild(document.createElement("span"));
      notice.textContent = "表格较大，请直接编辑源码";
    }
    if (this.sourceVisible) {
      wrapper.classList.add("cm-nicole-table-source-toolbar");
      return wrapper;
    }
    toolbar.appendChild(
      button("编辑源码", () => controllers.get(view)?.sourceAtDOM(wrapper)),
    );
    const scroll = wrapper.appendChild(document.createElement("div"));
    scroll.className = "cm-nicole-table-scroll";
    const table = scroll.appendChild(document.createElement("table"));
    const head = table.createTHead().insertRow();
    const body = table.createTBody();
    const controller = new AbortController();
    tableWidgetControllers.set(wrapper, controller);
    const cell = (
      row: HTMLTableRowElement,
      value: string,
      column: number,
      heading: boolean,
    ) => {
      const target = row.appendChild(
        document.createElement(heading ? "th" : "td"),
      );
      const alignment = this.table.alignments[column];
      if (alignment) target.style.textAlign = alignment;
      const inlineSource = value.replace(/\\\|/g, "|");
      target.textContent = inlineSource;
      if (this.options.renderInline) {
        const signal = controller.signal;
        const rendered = this.options.renderInline(inlineSource, {
          resolveImage: this.options.resolveImage,
          signal,
        });
        if (typeof rendered === "string") {
          target.innerHTML = rendered;
        } else if (rendered !== null) {
          void rendered
            .then((html) => {
              if (html !== null && !signal.aborted && target.isConnected) {
                target.innerHTML = html;
                view.requestMeasure();
              }
            })
            .catch(() => {});
        }
      }
    };
    this.table.headers.forEach((value, column) =>
      cell(head, value, column, true),
    );
    this.table.rows.forEach((values) => {
      const row = body.insertRow();
      this.table.headers.forEach((_, column) =>
        cell(row, values[column] ?? "", column, false),
      );
    });
    table.addEventListener("dblclick", (event) => {
      const target = (
        event.target as Element | null
      )?.closest<HTMLTableCellElement>("th, td");
      const row = target?.parentElement as HTMLTableRowElement | null;
      if (!target || !row || target.cellIndex < 0 || row.rowIndex < 0) return;
      controllers.get(view)?.openAtDOM(wrapper, row.rowIndex, target.cellIndex);
    });
    wrapper.addEventListener("click", (event) => {
      const link = (event.target as Element).closest("a");
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("href");
      if (href) {
        this.options.onOpenLink?.(
          href.replace(/&/g, "&amp;").replace(/\\/g, "\\\\"),
        );
      }
    });
    wrapper.addEventListener("auxclick", (event) => {
      if ((event.target as Element).closest("a")) event.preventDefault();
    });
    wrapper.addEventListener("mousedown", (event) => {
      if (event.button === 1 && (event.target as Element).closest("a")) {
        event.preventDefault();
      }
    });
    wrapper.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        controllers.get(view)?.sourceAtDOM(wrapper);
      }
    });
    return wrapper;
  }
  override ignoreEvent(): boolean {
    return true;
  }
  override destroy(dom: HTMLElement): void {
    tableWidgetControllers.get(dom)?.abort();
    tableWidgetControllers.delete(dom);
  }
}

class EditorTableSession implements TableEditorSession {
  private closed = false;
  readonly table: MarkdownTable;
  readonly startRow: number;
  readonly startColumn: number;

  constructor(
    private readonly controller: TableController,
    private readonly range: TableRange,
    startRow: number,
    startColumn: number,
  ) {
    this.table = cloneMarkdownTable(range.table);
    this.startRow = Math.max(0, Math.min(startRow, range.table.rows.length));
    this.startColumn = Math.max(
      0,
      Math.min(startColumn, Math.max(0, range.table.headers.length - 1)),
    );
  }

  get view(): EditorView {
    return this.controller.view;
  }

  get valid(): boolean {
    return (
      !this.closed &&
      !this.view.state.readOnly &&
      this.controller.isCurrentSession(this, this.range)
    );
  }

  markClosed(): boolean {
    if (this.closed) return false;
    this.closed = true;
    return true;
  }

  apply(draft: MarkdownTable): boolean {
    if (
      !this.valid ||
      this.view.compositionStarted ||
      this.view.composing ||
      draft.headers.length === 0 ||
      exceedsCellLimit(draft.headers.length, draft.rows.length)
    ) {
      return false;
    }
    const text = serializeMarkdownTable(draft, this.range.table);
    this.controller.closeSession(this);
    if (text !== this.range.table.source) {
      this.view.dispatch({
        changes: {
          from: this.range.from,
          to: this.range.to,
          insert: text,
        },
        selection: EditorSelection.cursor(this.range.from + text.length),
        annotations: isolateHistory.of("full"),
        userEvent: "input.table",
        scrollIntoView: true,
      });
    } else {
      this.view.dispatch({
        selection: EditorSelection.cursor(this.range.to),
        scrollIntoView: true,
      });
    }
    this.view.focus();
    return true;
  }

  editSource(): boolean {
    if (!this.controller.isCurrentSession(this, this.range)) {
      this.controller.closeSession(this);
      return false;
    }
    this.controller.closeSession(this);
    this.view.dispatch({
      selection: EditorSelection.cursor(this.range.from),
      scrollIntoView: true,
    });
    this.view.focus();
    return true;
  }

  cancel(): void {
    const wasActive = this.controller.closeSession(this);
    if (wasActive && !this.controller.isDisposed()) {
      this.view.focus();
    }
  }

  dispose(): void {
    this.controller.closeSession(this);
  }
}

class TableController {
  private session: EditorTableSession | null = null;
  private disposed = false;

  constructor(
    readonly view: EditorView,
    private readonly options: TableEditingOptions = {},
    private readonly getRanges?: () => readonly TableRange[] | undefined,
  ) {
    controllers.set(view, this);
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  isCurrentSession(candidate: EditorTableSession, range: TableRange): boolean {
    return this.session === candidate && this.valid(range);
  }

  rangeAtPosition(pos: number): TableRange | null {
    const cached = !isEditorComposing(this.view.state)
      ? this.getRanges?.()
      : undefined;
    const fromCache = cached?.find(
      (candidate) => pos >= candidate.from && pos <= candidate.to,
    );
    if (fromCache && this.valid(fromCache)) return fromCache;
    const line = this.view.state.doc.lineAt(pos);
    return (
      tableRanges(this.view.state, { from: line.from, to: line.to }).find(
        (candidate) => pos >= candidate.from && pos <= candidate.to,
      ) ?? null
    );
  }

  rangeAtDOM(dom: HTMLElement): TableRange | null {
    if (this.disposed || !dom.isConnected) return null;
    let pos: number;
    try {
      pos = this.view.posAtDOM(dom);
    } catch {
      return null;
    }
    return this.rangeAtPosition(pos);
  }

  openAtDOM(dom: HTMLElement, startRow = 0, startColumn = 0): boolean {
    const range = this.rangeAtDOM(dom);
    return range ? this.open(range, startRow, startColumn) : false;
  }

  sourceAtDOM(dom: HTMLElement): void {
    const range = this.rangeAtDOM(dom);
    if (range) this.source(range);
  }

  source(range: TableRange): void {
    this.close();
    if (!this.valid(range)) return;
    this.view.dispatch({
      selection: EditorSelection.cursor(range.from),
      scrollIntoView: true,
    });
    this.view.focus();
  }

  private valid(range: TableRange): boolean {
    return (
      !this.disposed &&
      range.to <= this.view.state.doc.length &&
      this.view.state.sliceDoc(range.from, range.to) === range.table.source
    );
  }

  closeSession(candidate: EditorTableSession): boolean {
    const closed = candidate.markClosed();
    if (this.session !== candidate) {
      return false;
    }
    this.session = null;
    if (closed) {
      this.options.onEditTable?.(null);
    }
    return true;
  }

  close(): void {
    if (this.session !== null) {
      this.closeSession(this.session);
    }
  }

  open(range: TableRange, startRow = 0, startColumn = 0): boolean {
    if (
      !this.valid(range) ||
      range.sourceOnly ||
      this.view.state.readOnly ||
      this.view.compositionStarted ||
      this.view.composing
    ) {
      return false;
    }
    this.close();
    const next = new EditorTableSession(this, range, startRow, startColumn);
    this.session = next;
    this.options.onEditTable?.(next);
    return true;
  }

  update(update: ViewUpdate): void {
    if (
      this.session !== null &&
      (update.docChanged || update.state.readOnly)
    ) {
      this.close();
    }
  }

  destroy(): void {
    this.disposed = true;
    this.close();
    if (controllers.get(this.view) === this) {
      controllers.delete(this.view);
    }
  }
}

export function editTableAtCursor(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const controller = controllers.get(view);
  if (!controller) return false;
  const range = controller.rangeAtPosition(view.state.selection.main.head);
  return range ? controller.open(range) : false;
}

function buildTableDecorations(
  ranges: readonly TableRange[],
  sourceVisible: readonly boolean[],
  options: TableEditingOptions,
): DecorationSet {
  if (ranges.length === 0) return Decoration.none;
  const decorations = ranges.map((range, index) =>
    sourceVisible[index]
      ? Decoration.widget({
          widget: new TableWidget(range.table, range.sourceOnly, options, true),
          block: true,
          side: -1,
        }).range(range.from)
      : Decoration.replace({
          widget: new TableWidget(range.table, range.sourceOnly, options, false),
          block: true,
        }).range(range.from, range.to),
  );
  return Decoration.set(decorations, true);
}

export function tableEditing(
  mode: EditorMode,
  options: TableEditingOptions = {},
): Extension {
  if (mode === "source") {
    const lifecycle = ViewPlugin.fromClass(
      class {
        readonly controller: TableController;
        constructor(readonly view: EditorView) {
          this.controller = new TableController(view, options);
        }
        update(update: ViewUpdate) {
          this.controller.update(update);
        }
        destroy() {
          this.controller.destroy();
        }
      },
    );
    return [lifecycle, tableTheme];
  }
  const createState = (state: EditorState): TableState => {
    const ranges = tableRanges(state, getViewportWindow(state));
    const visible = ranges.map(
      (range) => selected(state, range) || range.sourceOnly,
    );
    return {
      ranges,
      sourceVisible: visible,
      decorations: buildTableDecorations(ranges, visible, options),
    };
  };
  const field = StateField.define<TableState>({
    create: createState,
    update(value, transaction) {
      const wasComposing = isEditorComposing(transaction.startState);
      const composing = isEditorComposing(transaction.state);
      if (composing) {
        return transaction.docChanged
          ? { ...value, decorations: value.decorations.map(transaction.changes) }
          : value;
      }
      if (
        wasComposing ||
        transaction.docChanged ||
        viewportWindowChanged(transaction) ||
        syntaxTree(transaction.state) !== syntaxTree(transaction.startState)
      ) {
        return createState(transaction.state);
      }
      if (transaction.selection && value.ranges.length > 0) {
        const visible = value.ranges.map(
          (range) => selected(transaction.state, range) || range.sourceOnly,
        );
        if (!visible.some((flag, index) => flag !== value.sourceVisible[index])) {
          return value;
        }
        return {
          ranges: value.ranges,
          sourceVisible: visible,
          decorations: buildTableDecorations(value.ranges, visible, options),
        };
      }
      return value;
    },
    provide: (field) =>
      EditorView.decorations.from(field, (value) => value.decorations),
  });
  const lifecycle = ViewPlugin.fromClass(
    class {
      readonly controller: TableController;
      constructor(readonly view: EditorView) {
        this.controller = new TableController(
          view,
          options,
          () => view.state.field(field, false)?.ranges,
        );
      }
      update(update: ViewUpdate) {
        this.controller.update(update);
      }
      destroy() {
        this.controller.destroy();
      }
    },
  );
  return [editorCompositionBridge, field, lifecycle, tableTheme];
}

const tableTheme = EditorView.baseTheme({
  ".cm-nicole-table": {
    margin: "0.75em 0",
    color: "var(--reading-fg)",
    fontFamily: "var(--reading-font-body)",
  },
  ".cm-nicole-table-toolbar": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "8px",
    marginBottom: "8px",
  },
  ".cm-nicole-table button": {
    border: "1px solid var(--border-default)",
    borderRadius: "var(--radius-control)",
    background: "var(--surface-subtle)",
    color: "var(--text-primary)",
    padding: "4px 8px",
    font: "inherit",
    fontSize: "12px",
    cursor: "pointer",
    transition: "var(--transition-interactive)",
  },
  ".cm-nicole-table button:hover:not(:disabled)": {
    background: "var(--surface-muted)",
  },
  ".cm-nicole-table button:active:not(:disabled)": {
    transform: "scale(0.98)",
  },
  ".cm-nicole-table button:disabled": {
    opacity: "0.45",
    cursor: "default",
  },
  ".cm-nicole-table button:focus-visible": {
    outline: "2px solid var(--focus-ring-color)",
    outlineOffset: "2px",
    boxShadow: "var(--focus-ring-shadow)",
  },
  ".cm-nicole-table-scroll": {
    overflow: "auto",
    maxWidth: "100%",
  },
  ".cm-nicole-table table": {
    borderCollapse: "collapse",
    width: "100%",
    fontSize: "inherit",
  },
  ".cm-nicole-table td, .cm-nicole-table th": {
    border: "1px solid var(--reading-table-border, var(--border-default))",
    padding: "8px 12px",
    minWidth: "48px",
    verticalAlign: "top",
  },
  ".cm-nicole-table th": {
    background: "var(--reading-table-header-bg, var(--surface-subtle))",
    fontWeight: "600",
  },
  ".cm-nicole-table td p, .cm-nicole-table th p": {
    margin: "0",
  },
  ".cm-nicole-table-source-toolbar": {
    marginBottom: "4px",
  },
  "@media (prefers-contrast: more)": {
    ".cm-nicole-table button:focus-visible": {
      outlineWidth: "3px",
      boxShadow: "none",
    },
  },
  "@media (forced-colors: active)": {
    ".cm-nicole-table button:focus-visible": {
      outlineColor: "Highlight",
      boxShadow: "none",
    },
  },
  "@media (prefers-reduced-motion: reduce)": {
    ".cm-nicole-table button": {
      transition: "none",
    },
    ".cm-nicole-table button:active, .cm-nicole-table button:active:not(:disabled)": {
      transform: "none",
    },
  },
});
