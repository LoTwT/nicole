import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

import { editorCompositionBridge, isEditorComposing } from "../composition-state";
import { frontmatterEnd } from "../markdown-context";
import type { EditorMode, ImageResolver } from "../types";
import {
  getViewportWindow,
  viewportWindowChanged,
  type ViewportWindow,
} from "../viewport-window";
import { cloneMarkdownTable, extractTableFromNode, serializeMarkdownTable, type MarkdownTable, type TableAlignment } from "./model";

export interface TableEditingOptions {
  renderInline?: (
    source: string,
    options?: { resolveImage?: ImageResolver; signal?: AbortSignal },
  ) => Promise<string | null> | string | null;
  resolveImage?: ImageResolver;
  onOpenLink?: (source: string) => void;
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
export const TABLE_DIALOG_EVENT = "nicole:table-dialog-change";
const MAX_TABLE_CELLS = 2_000;
const MAX_TABLE_SOURCE_LENGTH = 256 * 1024;

function exceedsCellLimit(columns: number, bodyRows: number): boolean {
  return columns * (bodyRows + 1) > MAX_TABLE_CELLS;
}

function sourceOnly(table: MarkdownTable): boolean {
  return table.source.length > MAX_TABLE_SOURCE_LENGTH ||
    exceedsCellLimit(table.headers.length, table.rows.length);
}

export function tableEditorDialogOpen(root: ParentNode = document): boolean {
  return root.querySelector("[data-nicole-table-dialog]") !== null;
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
      const table = source.length > MAX_TABLE_SOURCE_LENGTH
        ? { source, headers: [], rows: [], alignments: [], headerPrefix: "", delimiterPrefix: "", rowPrefixes: [] }
        : extractTableFromNode(node.node, source, from);
      if (table) ranges.push({ from, to, table, sourceOnly: sourceOnly(table) });
      return false;
    },
  });
  return ranges;
}

function selected(state: EditorState, range: TableRange): boolean {
  return state.selection.ranges.some((selection) => selection.empty
    ? selection.head >= range.from && selection.head < range.to
    : selection.from < range.to && selection.to > range.from);
}

function button(label: string, action: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", (event) => { event.preventDefault(); action(); });
  return element;
}

class TableWidget extends WidgetType {
  constructor(
    readonly table: MarkdownTable,
    readonly isSourceOnly: boolean,
    readonly options: TableEditingOptions,
    readonly sourceVisible: boolean,
  ) { super(); }
  override eq(other: TableWidget): boolean {
    return this.table.source === other.table.source &&
      this.isSourceOnly === other.isSourceOnly &&
      this.sourceVisible === other.sourceVisible;
  }
  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-nicole-table";
    wrapper.contentEditable = "false";
    const toolbar = wrapper.appendChild(document.createElement("div"));
    toolbar.className = "cm-nicole-table-toolbar";
    const edit = toolbar.appendChild(button("编辑表格", () => controllers.get(view)?.openAtDOM(wrapper)));
    edit.disabled = this.isSourceOnly;
    if (this.isSourceOnly) {
      const notice = toolbar.appendChild(document.createElement("span"));
      notice.textContent = "表格较大，请直接编辑源码";
    }
    if (this.sourceVisible) {
      wrapper.classList.add("cm-nicole-table-source-toolbar");
      return wrapper;
    }
    toolbar.appendChild(button("编辑源码", () => controllers.get(view)?.sourceAtDOM(wrapper)));
    const scroll = wrapper.appendChild(document.createElement("div"));
    scroll.className = "cm-nicole-table-scroll";
    const table = scroll.appendChild(document.createElement("table"));
    const head = table.createTHead().insertRow();
    const body = table.createTBody();
    const controller = new AbortController();
    tableWidgetControllers.set(wrapper, controller);
    const cell = (row: HTMLTableRowElement, value: string, column: number, heading: boolean) => {
      const target = row.appendChild(document.createElement(heading ? "th" : "td"));
      const alignment = this.table.alignments[column];
      if (alignment) target.style.textAlign = alignment;
      const inlineSource = value.replace(/\\\|/g, "|");
      target.textContent = inlineSource;
      if (this.options.renderInline) {
        const signal = controller.signal;
        const rendered = this.options.renderInline(inlineSource, { resolveImage: this.options.resolveImage, signal });
        if (typeof rendered === "string") {
          target.innerHTML = rendered;
        } else if (rendered !== null) {
          void rendered.then((html) => {
            if (html !== null && !signal.aborted && target.isConnected) {
              target.innerHTML = html;
              view.requestMeasure();
            }
          }).catch(() => {});
        }
      }
    };
    this.table.headers.forEach((value, column) => cell(head, value, column, true));
    this.table.rows.forEach((values) => {
      const row = body.insertRow();
      this.table.headers.forEach((_, column) => cell(row, values[column] ?? "", column, false));
    });
    table.addEventListener("dblclick", (event) => {
      const target = (event.target as Element | null)?.closest<HTMLTableCellElement>("th, td");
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
        this.options.onOpenLink?.(href.replace(/&/g, "&amp;").replace(/\\/g, "\\\\"));
      }
    });
    wrapper.addEventListener("auxclick", (event) => {
      if ((event.target as Element).closest("a")) event.preventDefault();
    });
    wrapper.addEventListener("mousedown", (event) => {
      if (event.button === 1 && (event.target as Element).closest("a")) event.preventDefault();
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
  override ignoreEvent(): boolean { return true; }
  override destroy(dom: HTMLElement): void {
    tableWidgetControllers.get(dom)?.abort();
    tableWidgetControllers.delete(dom);
  }
}

class TableController {
  private panel: HTMLElement | null = null;
  private session: TableRange | null = null;
  private disposed = false;
  constructor(
    readonly view: EditorView,
    private readonly getRanges?: () => readonly TableRange[] | undefined,
  ) { controllers.set(view, this); }

  rangeAtPosition(pos: number): TableRange | null {
    const cached = !isEditorComposing(this.view.state) ? this.getRanges?.() : undefined;
    const fromCache = cached?.find((candidate) => pos >= candidate.from && pos <= candidate.to);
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
    this.view.dispatch({ selection: EditorSelection.cursor(range.from), scrollIntoView: true });
    this.view.focus();
  }

  private valid(range: TableRange): boolean {
    return !this.disposed && range.to <= this.view.state.doc.length &&
      this.view.state.sliceDoc(range.from, range.to) === range.table.source;
  }

  close(): void {
    const wasOpen = this.panel !== null;
    this.panel?.remove();
    this.panel = null;
    this.session = null;
    if (wasOpen) this.view.dom.dispatchEvent(new CustomEvent(TABLE_DIALOG_EVENT, { detail: { open: false }, bubbles: true }));
  }

  open(range: TableRange, startRow = 0, startColumn = 0): boolean {
    if (!this.valid(range) || range.sourceOnly || this.view.state.readOnly || this.view.compositionStarted || this.view.composing) return false;
    this.close();
    this.session = range;
    const draft = cloneMarkdownTable(range.table);
    let selectedRow = startRow;
    let selectedColumn = startColumn;
    let composing = false;
    const overlay = document.createElement("div");
    overlay.className = "cm-nicole-table-overlay";
    const panel = overlay.appendChild(document.createElement("section"));
    panel.className = "cm-nicole-table-editor";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "编辑表格");
    panel.dataset.nicoleTableDialog = "";
    const title = panel.appendChild(document.createElement("h2"));
    title.textContent = "编辑表格";
    const hint = panel.appendChild(document.createElement("p"));
    hint.textContent = "单元格支持 Markdown。Tab 切换单元格，⌘/Ctrl+Enter 应用，Esc 取消。";
    const actions = panel.appendChild(document.createElement("div"));
    actions.className = "cm-nicole-table-actions";
    const grid = panel.appendChild(document.createElement("div"));
    grid.className = "cm-nicole-table-scroll cm-nicole-table-grid";
    const footer = panel.appendChild(document.createElement("div"));
    footer.className = "cm-nicole-table-actions cm-nicole-table-footer";
    const cancel = () => {
      this.close();
      this.view.focus();
    };
    const source = () => this.source(range);
    const apply = () => {
      if (composing || this.view.state.readOnly || !this.valid(range) || this.session !== range) return;
      const text = serializeMarkdownTable(draft, range.table);
      this.close();
      if (text !== range.table.source) {
        this.view.dispatch({
          changes: { from: range.from, to: range.to, insert: text },
          selection: EditorSelection.cursor(range.from + text.length),
          annotations: isolateHistory.of("full"),
          userEvent: "input.table",
          scrollIntoView: true,
        });
      } else {
        this.view.dispatch({ selection: EditorSelection.cursor(range.to), scrollIntoView: true });
      }
      this.view.focus();
    };
    const rebuild = () => {
      grid.replaceChildren();
      actions.replaceChildren();
      selectedColumn = Math.min(selectedColumn, draft.headers.length - 1);
      selectedRow = Math.min(selectedRow, draft.rows.length);
      const addRow = actions.appendChild(button("下方插入行", () => {
        if (exceedsCellLimit(draft.headers.length, draft.rows.length + 1)) return;
        const after = selectedRow;
        draft.rows.splice(after, 0, draft.headers.map(() => ""));
        draft.rowPrefixes.splice(after, 0, draft.rowPrefixes[Math.max(0, after - 1)] ?? draft.delimiterPrefix);
        selectedRow = after + 1;
        rebuild();
      }));
      addRow.disabled = exceedsCellLimit(draft.headers.length, draft.rows.length + 1);
      const deleteRow = actions.appendChild(button("删除当前行", () => {
        if (selectedRow === 0) return;
        draft.rows.splice(selectedRow - 1, 1);
        draft.rowPrefixes.splice(selectedRow - 1, 1);
        selectedRow = Math.max(0, selectedRow - 1);
        rebuild();
      }));
      deleteRow.disabled = selectedRow === 0;
      const addColumn = actions.appendChild(button("右侧插入列", () => {
        if (exceedsCellLimit(draft.headers.length + 1, draft.rows.length)) return;
        const after = selectedColumn + 1;
        draft.headers.splice(after, 0, "");
        draft.alignments.splice(after, 0, null);
        for (const row of draft.rows) {
          while (row.length < after) row.push("");
          row.splice(after, 0, "");
        }
        selectedColumn = after;
        rebuild();
      }));
      addColumn.disabled = exceedsCellLimit(draft.headers.length + 1, draft.rows.length);
      const deleteColumn = actions.appendChild(button("删除当前列", () => {
        if (draft.headers.length === 1) return;
        draft.headers.splice(selectedColumn, 1);
        draft.alignments.splice(selectedColumn, 1);
        for (const row of draft.rows) row.splice(selectedColumn, 1);
        rebuild();
      }));
      deleteColumn.disabled = draft.headers.length === 1;
      const alignment = actions.appendChild(document.createElement("select"));
      alignment.setAttribute("aria-label", "当前列对齐");
      for (const [value, label] of [["", "默认对齐"], ["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]]) {
        const option = alignment.appendChild(document.createElement("option"));
        option.value = value!;
        option.textContent = label!;
      }
      alignment.value = draft.alignments[selectedColumn] ?? "";
      alignment.addEventListener("change", () => { draft.alignments[selectedColumn] = (alignment.value || null) as TableAlignment; });
      if (addRow.disabled || addColumn.disabled) {
        const notice = actions.appendChild(document.createElement("span"));
        notice.setAttribute("role", "status");
        notice.textContent = "表格已达到可视编辑上限，请删除行列或编辑源码后继续添加。";
      }
      const table = grid.appendChild(document.createElement("table"));
      [draft.headers, ...draft.rows].forEach((values, rowIndex) => {
        const row = table.insertRow();
        const label = row.insertCell();
        label.textContent = rowIndex === 0 ? "表头" : String(rowIndex);
        draft.headers.forEach((_, column) => {
          const cell = row.insertCell();
          const input = cell.appendChild(document.createElement("input"));
          input.type = "text";
          input.value = values[column] ?? "";
          input.setAttribute("aria-label", rowIndex === 0 ? `表头，第 ${column + 1} 列` : `第 ${rowIndex} 行，第 ${column + 1} 列`);
          input.dataset.tableRow = String(rowIndex);
          input.dataset.tableColumn = String(column);
          input.addEventListener("focus", () => {
            selectedRow = rowIndex;
            selectedColumn = column;
            deleteRow.disabled = selectedRow === 0;
            alignment.value = draft.alignments[column] ?? "";
          });
          input.addEventListener("input", () => {
            while (values.length <= column) values.push("");
            values[column] = input.value;
          });
        });
      });
      const target = grid.querySelector<HTMLInputElement>(`input[data-table-row="${selectedRow}"][data-table-column="${selectedColumn}"]`);
      target?.focus();
    };
    footer.appendChild(button("编辑源码", source));
    footer.appendChild(button("取消", cancel));
    const applyButton = footer.appendChild(button("应用修改", apply));
    applyButton.className = "cm-nicole-table-apply";
    overlay.addEventListener("compositionstart", () => { composing = true; });
    overlay.addEventListener("compositionend", () => { composing = false; });
    overlay.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (composing || event.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); cancel(); }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); apply(); }
      if (event.key === "Tab") {
        const targets = [...panel.querySelectorAll<HTMLElement>("button:not(:disabled),input,select")];
        const first = targets[0];
        const last = targets.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    });
    overlay.addEventListener("mousedown", (event) => event.stopPropagation());
    this.view.dom.appendChild(overlay);
    this.panel = overlay;
    rebuild();
    this.view.dom.dispatchEvent(new CustomEvent(TABLE_DIALOG_EVENT, { detail: { open: true }, bubbles: true }));
    return true;
  }

  update(update: ViewUpdate): void {
    if (this.session && update.docChanged) this.close();
  }
  destroy(): void {
    this.disposed = true;
    this.close();
    controllers.delete(this.view);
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
  const decorations = ranges.map((range, index) => sourceVisible[index]
    ? Decoration.widget({ widget: new TableWidget(range.table, range.sourceOnly, options, true), block: true, side: -1 }).range(range.from)
    : Decoration.replace({ widget: new TableWidget(range.table, range.sourceOnly, options, false), block: true }).range(range.from, range.to));
  return Decoration.set(decorations, true);
}

export function tableEditing(mode: EditorMode, options: TableEditingOptions = {}): Extension {
  if (mode === "source") {
    const lifecycle = ViewPlugin.fromClass(class {
      readonly controller: TableController;
      constructor(readonly view: EditorView) { this.controller = new TableController(view); }
      update(update: ViewUpdate) { this.controller.update(update); }
      destroy() { this.controller.destroy(); }
    });
    return [lifecycle, tableTheme];
  }
  const createState = (state: EditorState): TableState => {
    const ranges = tableRanges(state, getViewportWindow(state));
    const visible = ranges.map((range) => selected(state, range) || range.sourceOnly);
    return { ranges, sourceVisible: visible, decorations: buildTableDecorations(ranges, visible, options) };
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
        const visible = value.ranges.map((range) => selected(transaction.state, range) || range.sourceOnly);
        if (!visible.some((flag, index) => flag !== value.sourceVisible[index])) return value;
        return {
          ranges: value.ranges,
          sourceVisible: visible,
          decorations: buildTableDecorations(value.ranges, visible, options),
        };
      }
      return value;
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });
  const lifecycle = ViewPlugin.fromClass(class {
    readonly controller: TableController;
    constructor(readonly view: EditorView) {
      this.controller = new TableController(view, () => view.state.field(field, false)?.ranges);
    }
    update(update: ViewUpdate) { this.controller.update(update); }
    destroy() { this.controller.destroy(); }
  });
  return [editorCompositionBridge, field, lifecycle, tableTheme];
}

const tableTheme = EditorView.baseTheme({
  ".cm-nicole-table": { margin: "0.75em 0", color: "var(--reading-fg)", fontFamily: "var(--reading-font-body)" },
  ".cm-nicole-table-toolbar, .cm-nicole-table-actions": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", marginBottom: "8px" },
  ".cm-nicole-table button, .cm-nicole-table-editor button": { border: "1px solid var(--border-default)", borderRadius: "var(--radius-control)", background: "var(--surface-subtle)", color: "var(--text-primary)", padding: "4px 8px", font: "inherit", fontSize: "12px", cursor: "pointer", transition: "var(--transition-interactive)" },
  ".cm-nicole-table button:hover:not(:disabled), .cm-nicole-table-editor button:hover:not(:disabled)": { background: "var(--surface-muted)" },
  ".cm-nicole-table button:active:not(:disabled), .cm-nicole-table-editor button:active:not(:disabled)": { transform: "scale(0.98)" },
  ".cm-nicole-table button:disabled, .cm-nicole-table-editor button:disabled": { opacity: "0.45", cursor: "default" },
  ".cm-nicole-table-editor select": { border: "1px solid var(--nicole-field-border)", borderRadius: "var(--radius-control)", background: "var(--surface-canvas)", color: "var(--text-primary)", padding: "4px 8px", font: "inherit", fontSize: "12px", cursor: "pointer", transition: "var(--transition-interactive)" },
  ".cm-nicole-table-editor select:hover:not(:disabled)": { borderColor: "var(--border-strong)" },
  ".cm-nicole-table button:focus-visible, .cm-nicole-table-editor :focus-visible": { outline: "2px solid var(--focus-ring-color)", outlineOffset: "2px", boxShadow: "var(--focus-ring-shadow)" },
  ".cm-nicole-table-editor input:focus-visible": { outlineOffset: "1px" },
  ".cm-nicole-table-scroll": { overflow: "auto", maxWidth: "100%" },
  ".cm-nicole-table table, .cm-nicole-table-editor table": { borderCollapse: "collapse", width: "100%", fontSize: "inherit" },
  ".cm-nicole-table td, .cm-nicole-table th": { border: "1px solid var(--reading-table-border, var(--border-default))", padding: "8px 12px", minWidth: "48px", verticalAlign: "top" },
  ".cm-nicole-table th": { background: "var(--reading-table-header-bg, var(--surface-subtle))", fontWeight: "600" },
  ".cm-nicole-table td p, .cm-nicole-table th p": { margin: "0" },
  ".cm-nicole-table-source-toolbar": { marginBottom: "4px" },
  ".cm-nicole-table-overlay": { position: "fixed", inset: "0", padding: "16px", zIndex: "var(--z-modal)", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--scrim)", fontFamily: "var(--font-sans)", whiteSpace: "normal", animation: "nicole-table-scrim-in var(--motion-duration-feedback) var(--ease-standard)" },
  ".cm-nicole-table-editor": { width: "min(760px, 100%)", maxHeight: "100%", overflow: "auto", boxSizing: "border-box", border: "1px solid var(--border-default)", borderRadius: "var(--radius-card)", padding: "20px", background: "var(--surface-elevated)", color: "var(--text-primary)", boxShadow: "var(--shadow-lg)", fontSize: "13px", animation: "nicole-table-dialog-in var(--motion-duration-enter) var(--ease-emphasized)" },
  ".cm-nicole-table-editor h2": { margin: "0", fontSize: "16px", fontWeight: "600" },
  ".cm-nicole-table-editor p": { margin: "8px 0 16px", color: "var(--text-secondary)", lineHeight: "1.5" },
  ".cm-nicole-table-grid": { maxHeight: "55vh", margin: "12px 0" },
  ".cm-nicole-table-editor td": { padding: "4px", border: "1px solid var(--border-default)", minWidth: "32px" },
  ".cm-nicole-table-editor input": { boxSizing: "border-box", minWidth: "120px", width: "100%", padding: "4px 8px", border: "1px solid var(--nicole-field-border)", borderRadius: "var(--radius-sm)", color: "var(--text-primary)", background: "var(--surface-canvas)", font: "inherit", transition: "var(--transition-interactive)" },
  ".cm-nicole-table-editor input:hover:not(:disabled)": { borderColor: "var(--border-strong)" },
  ".cm-nicole-table-footer": { justifyContent: "flex-end", marginBottom: "0" },
  ".cm-nicole-table-editor .cm-nicole-table-apply": { color: "var(--nicole-primary-content)", background: "var(--nicole-primary-fill)", borderColor: "var(--nicole-primary-fill)" },
  ".cm-nicole-table-editor .cm-nicole-table-apply:hover:not(:disabled)": { color: "var(--nicole-primary-content-hover)", background: "var(--nicole-primary-fill-hover)", borderColor: "var(--nicole-primary-fill-hover)" },
  ".cm-nicole-table-editor .cm-nicole-table-apply:active:not(:disabled)": { color: "var(--nicole-primary-content-active)", background: "var(--nicole-primary-fill-active)", borderColor: "var(--nicole-primary-fill-active)" },
  ".cm-nicole-table-editor .cm-nicole-table-apply:focus-visible": { "--focus-ring-color": "var(--focus-ring-on-accent-color)", "--focus-ring-shadow": "var(--focus-ring-on-accent-shadow)" },
  "@keyframes nicole-table-scrim-in": { from: { opacity: "0" } },
  "@keyframes nicole-table-dialog-in": { from: { opacity: "0", transform: "translateY(4px) scale(0.985)" } },
  "@media (prefers-contrast: more)": {
    ".cm-nicole-table button:focus-visible, .cm-nicole-table-editor :focus-visible": { outlineWidth: "3px", boxShadow: "none" },
  },
  "@media (forced-colors: active)": {
    ".cm-nicole-table button:focus-visible, .cm-nicole-table-editor :focus-visible": { outlineColor: "Highlight", boxShadow: "none" },
  },
  "@media (prefers-reduced-motion: reduce)": {
    ".cm-nicole-table-overlay, .cm-nicole-table-editor": { animation: "none" },
    ".cm-nicole-table button, .cm-nicole-table-editor button, .cm-nicole-table-editor select, .cm-nicole-table-editor input": { transition: "none" },
    ".cm-nicole-table button:active, .cm-nicole-table button:active:not(:disabled), .cm-nicole-table-editor button:active, .cm-nicole-table-editor button:active:not(:disabled)": { transform: "none" },
  },
});
