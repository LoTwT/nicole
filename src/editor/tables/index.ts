import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

import { editorCompositionBridge, isEditorComposing } from "../composition-state";
import { frontmatterEnd } from "../markdown-context";
import { readLRU, writeLRU } from "../rendering/text-utils";
import type { EditorMode, ImageResolver } from "../types";
import { getViewportWindow, viewportWindowChanged, type ViewportWindow } from "../viewport-window";
import { MAX_TABLE_CELLS, cloneMarkdownTable, exceedsCellLimit, extractTableFromNode, serializeMarkdownTable, type MarkdownTable } from "./model";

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

interface TableEditingOptions {
  renderInline?: (source: string, options?: { resolveImage?: ImageResolver; signal?: AbortSignal }) => Promise<string | null> | string | null;
  resolveImage?: ImageResolver;
  onOpenLink?: (source: string) => void;
  onEditTable?: (session: TableEditorSession | null) => void;
}

interface TableRange { from: number; to: number; table: MarkdownTable; sourceOnly: boolean }
interface TableState { ranges: readonly TableRange[]; sourceVisible: readonly boolean[]; decorations: DecorationSet }

const controllers = new WeakMap<EditorView, TableController>();
const tableWidgetControllers = new WeakMap<HTMLElement, AbortController>();
const parsedTableCache = new Map<string, MarkdownTable | null>();
const MAX_TABLE_SOURCE_LENGTH = 256 * 1024;

export function tableRanges(state: EditorState, window: ViewportWindow | null = null): TableRange[] {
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
      let table: MarkdownTable | null;
      if (source.length > MAX_TABLE_SOURCE_LENGTH) {
        table = { source, headers: [], rows: [], alignments: [], headerPrefix: "", delimiterPrefix: "", rowPrefixes: [] };
      } else {
        const cached = readLRU(parsedTableCache, source);
        if (cached !== undefined) table = cached;
        else writeLRU(parsedTableCache, source, (table = extractTableFromNode(node.node, source, from)), 64);
      }
      if (table) {
        const sourceOnly = table.source.length > MAX_TABLE_SOURCE_LENGTH || exceedsCellLimit(table.headers.length, table.rows.length);
        ranges.push({ from, to, table, sourceOnly });
      }
      return false;
    },
  });
  return ranges;
}

const isRangeSelected = (state: EditorState, range: TableRange): boolean =>
  state.selection.ranges.some((s) => (s.empty ? s.head >= range.from && s.head < range.to : s.from < range.to && s.to > range.from));

function makeButton(label: string, action: () => void): HTMLButtonElement {
  const el = Object.assign(document.createElement("button"), { type: "button" as const, textContent: label });
  el.addEventListener("click", (e) => { e.preventDefault(); action(); });
  return el;
}

class TableWidget extends WidgetType {
  constructor(
    readonly table: MarkdownTable,
    readonly isSourceOnly: boolean,
    readonly options: TableEditingOptions,
    readonly sourceVisible: boolean,
  ) { super(); }

  override eq(other: TableWidget): boolean {
    return this.table.source === other.table.source && this.isSourceOnly === other.isSourceOnly && this.sourceVisible === other.sourceVisible;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = Object.assign(document.createElement("div"), { className: "cm-nicole-table", contentEditable: "false" });
    const toolbar = wrapper.appendChild(Object.assign(document.createElement("div"), { className: "cm-nicole-table-toolbar" }));
    toolbar.appendChild(makeButton("编辑表格", () => controllers.get(view)?.openAtDOM(wrapper))).disabled = this.isSourceOnly;
    if (this.isSourceOnly) toolbar.appendChild(document.createElement("span")).textContent = "表格较大，请直接编辑源码";
    if (this.sourceVisible) {
      wrapper.classList.add("cm-nicole-table-source-toolbar");
      return wrapper;
    }
    toolbar.appendChild(makeButton("编辑源码", () => controllers.get(view)?.sourceAtDOM(wrapper)));
    const scroll = wrapper.appendChild(Object.assign(document.createElement("div"), { className: "cm-nicole-table-scroll" }));
    const table = scroll.appendChild(document.createElement("table"));
    const head = table.createTHead().insertRow();
    const body = table.createTBody();
    const controller = new AbortController();
    tableWidgetControllers.set(wrapper, controller);
    const addCell = (row: HTMLTableRowElement, value: string, col: number, heading: boolean) => {
      const target = row.appendChild(document.createElement(heading ? "th" : "td"));
      const alignment = this.table.alignments[col];
      if (alignment) target.style.textAlign = alignment;
      const inlineSource = value.replace(/\\\|/g, "|");
      target.textContent = inlineSource;
      if (!this.options.renderInline) return;
      const { signal } = controller;
      const rendered = this.options.renderInline(inlineSource, { resolveImage: this.options.resolveImage, signal });
      if (typeof rendered === "string") target.innerHTML = rendered;
      else if (rendered !== null) {
        void rendered.then((html) => {
          if (html !== null && !signal.aborted && target.isConnected) { target.innerHTML = html; view.requestMeasure(); }
        }).catch(() => {});
      }
    };
    this.table.headers.forEach((v, col) => addCell(head, v, col, true));
    for (const values of this.table.rows) {
      const row = body.insertRow();
      this.table.headers.forEach((_, col) => addCell(row, values[col] ?? "", col, false));
    }
    table.addEventListener("dblclick", (e) => {
      const cell = (e.target as Element | null)?.closest<HTMLTableCellElement>("th, td");
      const row = cell?.parentElement as HTMLTableRowElement | null;
      if (cell && row && cell.cellIndex >= 0 && row.rowIndex >= 0) {
        controllers.get(view)?.openAtDOM(wrapper, row.rowIndex, cell.cellIndex);
      }
    });
    const hasLink = (e: Event) => (e.target as Element).closest("a");
    wrapper.addEventListener("click", (e) => {
      const link = hasLink(e);
      if (!link) return;
      e.preventDefault();
      const href = link.getAttribute("href");
      if (href) this.options.onOpenLink?.(href.replace(/&/g, "&amp;").replace(/\\/g, "\\\\"));
    });
    wrapper.addEventListener("auxclick", (e) => { if (hasLink(e)) e.preventDefault(); });
    wrapper.addEventListener("mousedown", (e) => { if (e.button === 1 && hasLink(e)) e.preventDefault(); });
    wrapper.addEventListener("keydown", (e) => {
      if (!e.isComposing && e.key === "Escape") { e.preventDefault(); controllers.get(view)?.sourceAtDOM(wrapper); }
    });
    return wrapper;
  }

  override ignoreEvent(): boolean { return true; }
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

  constructor(private readonly controller: TableController, private readonly range: TableRange, startRow: number, startColumn: number) {
    this.table = cloneMarkdownTable(range.table);
    this.startRow = Math.max(0, Math.min(startRow, range.table.rows.length));
    this.startColumn = Math.max(0, Math.min(startColumn, Math.max(0, range.table.headers.length - 1)));
  }

  get view(): EditorView { return this.controller.view; }
  get valid(): boolean { return !this.closed && !this.view.state.readOnly && this.controller.isCurrentSession(this, this.range); }

  markClosed(): boolean {
    if (this.closed) return false;
    this.closed = true;
    return true;
  }

  apply(draft: MarkdownTable): boolean {
    if (!this.valid || this.view.compositionStarted || this.view.composing || !draft.headers.length || exceedsCellLimit(draft.headers.length, draft.rows.length)) {
      return false;
    }
    const text = serializeMarkdownTable(draft, this.range.table);
    this.controller.closeSession(this);
    this.view.dispatch(
      text !== this.range.table.source
        ? {
            changes: { from: this.range.from, to: this.range.to, insert: text },
            selection: EditorSelection.cursor(this.range.from + text.length),
            annotations: isolateHistory.of("full"),
            userEvent: "input.table",
            scrollIntoView: true,
          }
        : { selection: EditorSelection.cursor(this.range.to), scrollIntoView: true },
    );
    this.view.focus();
    return true;
  }

  editSource(): boolean {
    const active = this.controller.isCurrentSession(this, this.range);
    this.controller.closeSession(this);
    if (!active) return false;
    this.view.dispatch({ selection: EditorSelection.cursor(this.range.from), scrollIntoView: true });
    this.view.focus();
    return true;
  }

  cancel(): void { if (this.controller.closeSession(this) && !this.controller.isDisposed()) this.view.focus(); }
  dispose(): void { this.controller.closeSession(this); }
}

class TableController {
  private session: EditorTableSession | null = null;
  private disposed = false;

  constructor(readonly view: EditorView, private readonly options: TableEditingOptions = {}, private readonly getRanges?: () => readonly TableRange[] | undefined) {
    controllers.set(view, this);
  }

  isDisposed(): boolean { return this.disposed; }
  isCurrentSession(candidate: EditorTableSession, range: TableRange): boolean { return this.session === candidate && this.valid(range); }

  rangeAtPosition(pos: number): TableRange | null {
    const cached = !isEditorComposing(this.view.state) ? this.getRanges?.() : undefined;
    const fromCache = cached?.find((c) => pos >= c.from && pos <= c.to);
    if (fromCache && this.valid(fromCache)) return fromCache;
    const line = this.view.state.doc.lineAt(pos);
    return tableRanges(this.view.state, { from: line.from, to: line.to }).find((c) => pos >= c.from && pos <= c.to) ?? null;
  }

  private rangeAtDOM(dom: HTMLElement): TableRange | null {
    if (this.disposed || !dom.isConnected) return null;
    try { return this.rangeAtPosition(this.view.posAtDOM(dom)); } catch { return null; }
  }

  openAtDOM(dom: HTMLElement, startRow = 0, startColumn = 0): boolean {
    const range = this.rangeAtDOM(dom);
    return range ? this.open(range, startRow, startColumn) : false;
  }

  sourceAtDOM(dom: HTMLElement): void {
    const range = this.rangeAtDOM(dom);
    if (!range) return;
    this.close();
    if (this.valid(range)) {
      this.view.dispatch({ selection: EditorSelection.cursor(range.from), scrollIntoView: true });
      this.view.focus();
    }
  }

  private valid(range: TableRange): boolean {
    return !this.disposed && range.to <= this.view.state.doc.length && this.view.state.sliceDoc(range.from, range.to) === range.table.source;
  }

  closeSession(candidate: EditorTableSession): boolean {
    const closed = candidate.markClosed();
    if (this.session !== candidate) return false;
    this.session = null;
    if (closed) this.options.onEditTable?.(null);
    return true;
  }

  close(): void { if (this.session) this.closeSession(this.session); }

  open(range: TableRange, startRow = 0, startColumn = 0): boolean {
    if (!this.valid(range) || range.sourceOnly || this.view.state.readOnly || this.view.compositionStarted || this.view.composing) return false;
    this.close();
    this.session = new EditorTableSession(this, range, startRow, startColumn);
    this.options.onEditTable?.(this.session);
    return true;
  }

  update(u: ViewUpdate): void { if (this.session && (u.docChanged || u.state.readOnly)) this.close(); }

  destroy(): void {
    this.disposed = true;
    this.close();
    if (controllers.get(this.view) === this) controllers.delete(this.view);
  }
}

export function editTableAtCursor(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const controller = controllers.get(view);
  const range = controller?.rangeAtPosition(view.state.selection.main.head);
  return controller && range ? controller.open(range) : false;
}

const buildTableDecorations = (ranges: readonly TableRange[], sourceVisible: readonly boolean[], options: TableEditingOptions): DecorationSet =>
  !ranges.length
    ? Decoration.none
    : Decoration.set(
        ranges.map((r, i) =>
          sourceVisible[i]
            ? Decoration.widget({ widget: new TableWidget(r.table, r.sourceOnly, options, true), block: true, side: -1 }).range(r.from)
            : Decoration.replace({ widget: new TableWidget(r.table, r.sourceOnly, options, false), block: true }).range(r.from, r.to),
        ),
        true,
      );

export function tableEditing(mode: EditorMode, options: TableEditingOptions = {}): Extension {
  const makeLifecycle = (getRanges?: (view: EditorView) => readonly TableRange[] | undefined) =>
    ViewPlugin.fromClass(
      class {
        readonly controller: TableController;
        constructor(view: EditorView) { this.controller = new TableController(view, options, getRanges ? () => getRanges(view) : undefined); }
        update(u: ViewUpdate) { this.controller.update(u); }
        destroy() { this.controller.destroy(); }
      },
    );

  if (mode === "source") return [makeLifecycle(), tableTheme];

  const createState = (state: EditorState): TableState => {
    const ranges = tableRanges(state, getViewportWindow(state));
    const sourceVisible = ranges.map((r) => isRangeSelected(state, r) || r.sourceOnly);
    return { ranges, sourceVisible, decorations: buildTableDecorations(ranges, sourceVisible, options) };
  };

  const field = StateField.define<TableState>({
    create: createState,
    update(value, tr) {
      if (isEditorComposing(tr.state)) return tr.docChanged ? { ...value, decorations: value.decorations.map(tr.changes) } : value;
      if (isEditorComposing(tr.startState) || tr.docChanged || viewportWindowChanged(tr) || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
        return createState(tr.state);
      }
      if (tr.selection && value.ranges.length > 0) {
        const visible = value.ranges.map((r) => isRangeSelected(tr.state, r) || r.sourceOnly);
        if (visible.some((flag, i) => flag !== value.sourceVisible[i])) {
          return { ranges: value.ranges, sourceVisible: visible, decorations: buildTableDecorations(value.ranges, visible, options) };
        }
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });

  return [editorCompositionBridge, field, makeLifecycle((v) => v.state.field(field, false)?.ranges), tableTheme];
}

const tableTheme = EditorView.baseTheme({
  ".cm-nicole-table": { margin: "0.75em 0", color: "var(--reading-fg)", fontFamily: "var(--reading-font-body)" },
  ".cm-nicole-table-toolbar": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", marginBottom: "8px" },
  ".cm-nicole-table button": {
    border: "1px solid var(--border-default)", borderRadius: "var(--radius-control)", background: "var(--surface-subtle)",
    color: "var(--text-primary)", padding: "4px 8px", font: "inherit", fontSize: "12px", cursor: "pointer", transition: "var(--transition-interactive)",
  },
  ".cm-nicole-table button:hover:not(:disabled)": { background: "var(--surface-muted)" },
  ".cm-nicole-table button:active:not(:disabled)": { transform: "scale(0.98)" },
  ".cm-nicole-table button:disabled": { opacity: "0.45", cursor: "default" },
  ".cm-nicole-table button:focus-visible": { outline: "2px solid var(--focus-ring-color)", outlineOffset: "2px", boxShadow: "var(--focus-ring-shadow)" },
  ".cm-nicole-table-scroll": { overflow: "auto", maxWidth: "100%" },
  ".cm-nicole-table table": { borderCollapse: "collapse", width: "100%", fontSize: "inherit" },
  ".cm-nicole-table td, .cm-nicole-table th": {
    border: "1px solid var(--reading-table-border, var(--border-default))", padding: "8px 12px", minWidth: "48px", verticalAlign: "top",
  },
  ".cm-nicole-table th": { background: "var(--reading-table-header-bg, var(--surface-subtle))", fontWeight: "600" },
  ".cm-nicole-table td p, .cm-nicole-table th p": { margin: "0" },
  ".cm-nicole-table-source-toolbar": { marginBottom: "4px" },
  "@media (prefers-contrast: more)": { ".cm-nicole-table button:focus-visible": { outlineWidth: "3px", boxShadow: "none" } },
  "@media (forced-colors: active)": { ".cm-nicole-table button:focus-visible": { outlineColor: "Highlight", boxShadow: "none" } },
  "@media (prefers-reduced-motion: reduce)": {
    ".cm-nicole-table button": { transition: "none" },
    ".cm-nicole-table button:active, .cm-nicole-table button:active:not(:disabled)": { transform: "none" },
  },
});
