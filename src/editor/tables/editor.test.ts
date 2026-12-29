import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import MarkdownIt from "markdown-it";
import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import TableDialog from "../../components/TableDialog.vue";
import { createEditor, type EditorHandle, type EditorMode } from "../index";
import { editTableAtCursor, tableEditing, type TableEditorSession } from "./index";
import type { MarkdownTable } from "./model";

const source = "前文\n\n| A | B |\n| --- | :---: |\n| 1 | 2 |\n\n后文";
let host: HTMLElement;
let dialogMountHost: HTMLElement | null = null;
let dialogApp: ReturnType<typeof createApp> | null = null;
let activeSession: TableEditorSession | null = null;
let editor: EditorHandle | null = null;

function unmountDialog() {
  dialogApp?.unmount();
  dialogApp = null;
  dialogMountHost?.remove();
  dialogMountHost = null;
}

function bindSession(session: TableEditorSession | null) {
  unmountDialog();
  activeSession = session;
  if (!session) return;
  dialogMountHost = document.body.appendChild(document.createElement("div"));
  dialogApp = createApp(TableDialog, {
    table: session.table,
    startRow: session.startRow,
    startColumn: session.startColumn,
    onCancel: () => session.cancel(),
    onSource: () => {
      session.editSource();
    },
    onApply: (draft: MarkdownTable) => {
      session.apply(draft);
    },
  });
  dialogApp.mount(dialogMountHost);
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const buttons = (text: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].filter(
    (item) => item.textContent?.trim() === text,
  );
const click = (text: string, root: ParentNode = document.body) =>
  buttons(text, root)[0]!.click();
const cell = (row: number, column: number) =>
  dialog()!.querySelector<HTMLInputElement>(
    `input[data-table-row="${row}"][data-table-column="${column}"]`,
  )!;
const type = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

function mount(
  mode: EditorMode = "live",
  onSession?: (session: TableEditorSession | null) => void,
) {
  editor = createEditor({
    parent: host,
    doc: source,
    mode,
    onEditTable: (session) => {
      bindSession(session);
      onSession?.(session);
    },
  });
  ensureSyntaxTree(editor.view.state, editor.view.state.doc.length, 1000);
  return editor;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  editor?.destroy();
  editor = null;
  unmountDialog();
  activeSession = null;
  host.remove();
});

describe("table display and editing", () => {
  it("renders a table without modifying Markdown and reveals source when the caret enters it", () => {
    const instance = mount();
    expect(host.querySelector(".cm-nicole-table table")?.textContent).toBe("AB12");
    expect(instance.view.state.doc.toString()).toBe(source);
    click("编辑源码", host);
    expect(host.querySelector(".cm-nicole-table table")).toBeNull();
    expect(host.querySelector(".cm-content")?.textContent).toContain("| A | B |");
    expect(buttons("编辑表格", host)).toHaveLength(1);
  });

  it.each(["live", "immersive", "source"] as const)(
    "edits in %s with a single undo and leaves surrounding text intact",
    async (mode) => {
      const instance = mount(mode);
      instance.view.dispatch({
        selection: EditorSelection.cursor(source.indexOf("A")),
      });
      expect(editTableAtCursor(instance.view)).toBe(true);
      await nextTick();
      type(cell(1, 0), "修改");
      expect(instance.view.state.doc.toString()).toBe(source);
      click("应用修改");
      expect(instance.view.state.doc.toString()).toContain("| 修改 | 2 |");
      expect(instance.view.state.doc.toString()).toMatch(/^前文\n\n/);
      expect(instance.view.state.doc.toString()).toMatch(/\n\n后文$/);
      expect(instance.undo()).toBe(true);
      expect(instance.view.state.doc.toString()).toBe(source);
      expect(instance.redo()).toBe(true);
      expect(instance.view.state.doc.toString()).toContain("修改");
      if (mode === "source") expect(host.querySelector(".cm-nicole-table")).toBeNull();
    },
  );

  it("adds/removes rows and columns and changes alignment in the draft", async () => {
    const instance = mount();
    click("编辑表格", host);
    await nextTick();
    cell(1, 0).focus();
    click("下方插入行");
    await nextTick();
    type(cell(2, 0), "新增行");
    click("右侧插入列");
    await nextTick();
    type(cell(0, 1), "新增列");
    cell(1, 1).focus();
    const alignment = dialog()!.querySelector<HTMLSelectElement>(
      'select[aria-label="当前列对齐"]',
    )!;
    alignment.value = "right";
    alignment.dispatchEvent(new Event("change", { bubbles: true }));
    cell(1, 2).focus();
    click("删除当前列");
    await nextTick();
    cell(1, 0).focus();
    click("删除当前行");
    await nextTick();
    click("应用修改");
    expect(instance.view.state.doc.toString()).toBe(
      "前文\n\n| A | 新增列 |\n| --- | ---: |\n| 新增行 |  |\n\n后文",
    );
    instance.undo();
    expect(instance.view.state.doc.toString()).toBe(source);
  });

  it("Cancel and Escape discard the draft without moving the source selection, and defer to composition", async () => {
    const instance = mount();
    const originalSelection = instance.view.state.selection;
    click("编辑表格", host);
    await nextTick();
    type(cell(1, 0), "草稿");
    cell(1, 0).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
      }),
    );
    expect(dialog()).not.toBeNull();
    expect(instance.view.state.doc.toString()).toBe(source);
    click("取消");
    expect(dialog()).toBeNull();
    expect(instance.view.state.selection.eq(originalSelection, true)).toBe(true);

    click("编辑表格", host);
    await nextTick();
    cell(0, 0).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog()).toBeNull();
    expect(host.querySelector(".cm-nicole-table table")).not.toBeNull();
    expect(instance.view.state.selection.eq(originalSelection, true)).toBe(true);
    expect(instance.view.state.doc.toString()).toBe(source);
  });

  it("invalidates a stale session and notifies onEditTable(null) on document edits, mode changes, readOnly, and destroy", async () => {
    const transitions: boolean[] = [];
    const instance = mount("live", (session) => transitions.push(session !== null));

    click("编辑表格", host);
    await nextTick();
    const staleFirst = activeSession!;
    expect(staleFirst.valid).toBe(true);
    const editedDraft = { ...staleFirst.table, rows: [["旧草稿", "2"]] };

    instance.replaceDocument(source + "外部变化");
    expect(activeSession).toBeNull();
    expect(dialog()).toBeNull();
    expect(staleFirst.valid).toBe(false);
    expect(staleFirst.apply(editedDraft)).toBe(false);
    expect(staleFirst.editSource()).toBe(false);
    expect(instance.view.state.doc.toString()).toBe(source + "外部变化");

    click("编辑表格", host);
    await nextTick();
    expect(activeSession?.valid).toBe(true);
    instance.setMode("source");
    expect(activeSession).toBeNull();
    expect(dialog()).toBeNull();

    instance.view.dispatch({ selection: { anchor: source.indexOf("A") } });
    expect(editTableAtCursor(instance.view)).toBe(true);
    const beforeReadOnly = activeSession!;
    expect(beforeReadOnly.valid).toBe(true);
    instance.setReadOnly(true);
    expect(activeSession).toBeNull();
    expect(beforeReadOnly.valid).toBe(false);
    expect(beforeReadOnly.apply(editedDraft)).toBe(false);

    instance.setReadOnly(false);
    expect(editTableAtCursor(instance.view)).toBe(true);
    expect(activeSession?.valid).toBe(true);
    instance.destroy();
    editor = null;
    expect(activeSession).toBeNull();
    expect(dialog()).toBeNull();
    expect(transitions).toEqual([true, false, true, false, true, false, true, false]);
  });

  it("a no-op Apply preserves original spacing, moves caret to table end, and creates no undo entry", async () => {
    const instance = mount();
    click("编辑表格", host);
    await nextTick();
    click("应用修改");
    expect(instance.view.state.doc.toString()).toBe(source);
    expect(instance.view.state.selection.main.head).toBe(
      source.indexOf("\n\n后文"),
    );
    expect(instance.undo()).toBe(false);
  });

  it.each([
    "> | A | B |\n> |---|---|\n> |1|2|",
    "- | A | B |\n  |---|---|\n  |1|2|",
  ])("keeps container prefixes for nested tables", async (table) => {
    const doc = table + "\n\n后文";
    editor = createEditor({
      parent: host,
      doc,
      mode: "live",
      onEditTable: bindSession,
    });
    editor.view.dispatch({ selection: { anchor: doc.length } });
    expect(host.querySelector(".cm-nicole-table table")).not.toBeNull();
    click("编辑表格", host);
    await nextTick();
    type(cell(1, 0), "修改");
    click("应用修改");
    expect(editor.view.state.doc.toString()).toContain(
      table.startsWith(">") ? "> | 修改 | 2 |" : "  | 修改 | 2 |",
    );
    editor.undo();
    expect(editor.view.state.doc.toString()).toBe(doc);
  });

  it("does not insert raw HTML without the sanitized renderer", () => {
    editor = createEditor({
      parent: host,
      doc: "|<img src=x onerror=alert(1)>|B|\n|---|---|\n|x|y|\n\n末尾",
      mode: "immersive",
    });
    editor.view.dispatch({ selection: { anchor: editor.view.state.doc.length } });
    expect(host.querySelector(".cm-nicole-table img")).toBeNull();
    expect(host.querySelector(".cm-nicole-table th")?.textContent).toContain("<img");
  });

  it("keeps large tables in source rather than constructing an unbounded grid or form", () => {
    const rows = "|1|2|\n".repeat(1_001);
    const doc = "|A|B|\n|---|---|\n" + rows + "\n后文";
    const onEditTable = vi.fn();
    editor = createEditor({ parent: host, doc, onEditTable });
    expect(host.querySelector(".cm-nicole-table table")).toBeNull();
    expect(host.textContent).toContain("表格较大，请直接编辑源码");
    editor.view.dispatch({ selection: { anchor: doc.indexOf("A") } });
    expect(editTableAtCursor(editor.view)).toBe(false);
    expect(onEditTable).not.toHaveBeenCalled();
    expect(editor.view.state.doc.toString()).toBe(doc);
  });

  it("keeps structural additions within the cell limit without losing the draft", async () => {
    const doc = "|A|\n|---|\n" + "|x|\n".repeat(1_999);
    editor = createEditor({ parent: host, doc, onEditTable: bindSession });
    expect(editTableAtCursor(editor.view)).toBe(true);
    await nextTick();
    type(cell(1, 0), "保留草稿");
    const addRow = buttons("下方插入行")[0]!;
    const addColumn = buttons("右侧插入列")[0]!;
    expect(addRow.disabled).toBe(true);
    expect(addColumn.disabled).toBe(true);
    expect(dialog()!.textContent).toContain("表格已达到可视编辑上限");
    addRow.click();
    addColumn.click();
    expect(dialog()!.querySelectorAll("input")).toHaveLength(2_000);
    expect(cell(1, 0).value).toBe("保留草稿");
    expect(editor.view.state.doc.toString()).toBe(doc);
    click("应用修改");
    expect(editor.view.state.doc.toString()).toContain("| 保留草稿 |");
    expect(editor.undo()).toBe(true);
    expect(editor.view.state.doc.toString()).toBe(doc);
  });

  it("consumes only the table pipe escape before inline rendering and preserves the source", async () => {
    const table = "| `a\\|b` | `c\\\\\\|d` | e\\|f |\n| --- | --- | --- |\n| x | y | z |";
    const doc = "前文\n\n" + table + "\n\n后文";
    const markdownRenderer = new MarkdownIt();
    const expected = document.createElement("div");
    expected.innerHTML = markdownRenderer.render(table);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          markdown({ base: markdownLanguage }),
          tableEditing("live", {
            renderInline: async (value) => markdownRenderer.renderInline(value),
            onEditTable: bindSession,
          }),
        ],
      }),
    });
    try {
      await Promise.resolve();
      expect(
        [...host.querySelectorAll(".cm-nicole-table th")].map(
          (element) => element.innerHTML,
        ),
      ).toEqual(
        [...expected.querySelectorAll("th")].map((element) => element.innerHTML),
      );
      expect(host.querySelector(".cm-nicole-table code")?.textContent).toBe("a|b");
      view.dispatch({ selection: { anchor: doc.indexOf("`a") } });
      expect(editTableAtCursor(view)).toBe(true);
      await nextTick();
      expect(cell(0, 0).value).toBe("`a\\|b`");
      click("应用修改");
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });

  it("traps focus via AppDialog and leaves Enter/Esc to the IME until composition ends", async () => {
    const events: boolean[] = [];
    const instance = mount("live", (session) => events.push(session !== null));
    click("编辑表格", host);
    await nextTick();
    await nextTick();
    expect(dialog()).not.toBeNull();
    const targets = [
      ...dialog()!.querySelectorAll<HTMLElement>(
        "button:not([disabled]),input:not([disabled]),select:not([disabled])",
      ),
    ];
    targets.at(-1)!.focus();
    targets
      .at(-1)!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
      );
    expect(document.activeElement).toBe(targets[0]);
    targets[0]!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(targets.at(-1));
    const input = cell(1, 0);
    type(input, "组合完成");
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await nextTick();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog()).not.toBeNull();
    expect(instance.view.state.doc.toString()).toBe(source);
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await nextTick();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dialog()).toBeNull();
    expect(instance.view.state.doc.toString()).toContain("组合完成");
    expect(events).toEqual([true, false]);
  });

  it("forwards sanitized DOM link values as Markdown source and blocks middle-click navigation", async () => {
    const opened = vi.fn();
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: source,
        extensions: [
          markdown({ base: markdownLanguage }),
          tableEditing("live", {
            renderInline: async () =>
              '<a href="https://example.com/?q=&amp;copy;\\path">链接</a>',
            onOpenLink: opened,
          }),
        ],
      }),
    });
    await Promise.resolve();
    await Promise.resolve();
    const link = host.querySelector<HTMLAnchorElement>(".cm-nicole-table a")!;
    expect(link).not.toBeNull();
    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(clickEvent);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(opened).toHaveBeenCalledWith("https://example.com/?q=&amp;copy;\\\\path");
    const middle = new MouseEvent("auxclick", {
      button: 1,
      bubbles: true,
      cancelable: true,
    });
    link.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
    expect(opened).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it("aborts asynchronous cell rendering when its widget is destroyed", async () => {
    let resolve!: (html: string) => void;
    let signal: AbortSignal | undefined;
    const renderer = vi.fn((_source: string, options?: { signal?: AbortSignal }) => {
      signal = options?.signal;
      return new Promise<string>((done) => {
        resolve = done;
      });
    });
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: source,
        extensions: [
          markdown({ base: markdownLanguage }),
          tableEditing("live", { renderInline: renderer }),
        ],
      }),
    });
    const oldCell = [...host.querySelectorAll(".cm-nicole-table td")].at(-1)!;
    view.dispatch({ changes: { from: 0, insert: "前缀\n" } });
    view.destroy();
    expect(signal?.aborted).toBe(true);
    resolve("<strong>迟到内容</strong>");
    await Promise.resolve();
    expect(oldCell.querySelector("strong")).toBeNull();
  });

  it("reuses table DOM on edits above and targets shifted offsets for edit, dblclick, source, and Escape", async () => {
    const renderInline = vi.fn(async (value: string) => `<span>${value}</span>`);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: source,
        extensions: [
          markdown({ base: markdownLanguage }),
          tableEditing("live", { renderInline, onEditTable: bindSession }),
        ],
      }),
    });
    try {
      await Promise.resolve();
      const initialWidget = host.querySelector<HTMLElement>(".cm-nicole-table")!;
      const renderCallsBefore = renderInline.mock.calls.length;

      view.dispatch({ selection: EditorSelection.cursor(1) });
      view.dispatch({ selection: EditorSelection.cursor(source.length) });
      expect(host.querySelector(".cm-nicole-table")).toBe(initialWidget);
      expect(renderInline).toHaveBeenCalledTimes(renderCallsBefore);

      view.dispatch({
        changes: { from: 0, insert: "第一行\n第二行\n" },
        selection: EditorSelection.cursor(0),
      });
      expect(host.querySelector(".cm-nicole-table")).toBe(initialWidget);
      expect(renderInline).toHaveBeenCalledTimes(renderCallsBefore);

      initialWidget
        .querySelectorAll<HTMLTableCellElement>("td")[1]!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await nextTick();
      await nextTick();
      expect(dialog()).not.toBeNull();
      expect(activeSession?.startRow).toBe(1);
      expect(activeSession?.startColumn).toBe(1);
      expect(document.activeElement).toBe(cell(1, 1));
      expect(cell(1, 0).value).toBe("1");
      type(cell(1, 0), "已改");
      click("应用修改");
      expect(view.state.doc.toString()).toBe(
        "第一行\n第二行\n前文\n\n| A | B |\n| --- | :---: |\n| 已改 | 2 |\n\n后文",
      );

      view.dispatch({ selection: EditorSelection.cursor(0) });
      const widgetAfterApply = host.querySelector<HTMLElement>(".cm-nicole-table")!;
      view.dispatch({ changes: { from: 0, insert: "再加一行\n" } });
      expect(host.querySelector(".cm-nicole-table")).toBe(widgetAfterApply);
      click("编辑表格", host);
      await nextTick();
      expect(cell(1, 0).value).toBe("已改");
      type(cell(1, 0), "再改");
      click("应用修改");
      expect(view.state.doc.toString()).toBe(
        "再加一行\n第一行\n第二行\n前文\n\n| A | B |\n| --- | :---: |\n| 再改 | 2 |\n\n后文",
      );

      view.dispatch({ selection: EditorSelection.cursor(0) });
      const widgetBeforeSource = host.querySelector<HTMLElement>(".cm-nicole-table")!;
      view.dispatch({ changes: { from: 0, insert: "偏移A\n" } });
      expect(host.querySelector(".cm-nicole-table")).toBe(widgetBeforeSource);
      click("编辑源码", host);
      expect(view.state.selection.main.head).toBe(
        view.state.doc.toString().indexOf("| A | B |"),
      );
      expect(host.querySelector(".cm-nicole-table table")).toBeNull();

      view.dispatch({ selection: EditorSelection.cursor(0) });
      const widgetBeforeEsc = host.querySelector<HTMLElement>(".cm-nicole-table")!;
      view.dispatch({ changes: { from: 0, insert: "偏移B\n" } });
      expect(host.querySelector(".cm-nicole-table")).toBe(widgetBeforeEsc);
      widgetBeforeEsc.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(view.state.selection.main.head).toBe(
        view.state.doc.toString().indexOf("| A | B |"),
      );
      expect(host.querySelector(".cm-nicole-table table")).toBeNull();
    } finally {
      view.destroy();
    }
  });

  it("opens the table editor from leading indentation spaces in source mode", async () => {
    const indented = "  | A | B |\n  | --- | --- |\n  | 1 | 2 |\n";
    editor = createEditor({
      parent: host,
      doc: indented,
      mode: "source",
      onEditTable: bindSession,
    });
    for (const pos of [0, 1, 2]) {
      editor.view.dispatch({ selection: EditorSelection.cursor(pos) });
      expect(editTableAtCursor(editor.view)).toBe(true);
      await nextTick();
      expect(dialog()).not.toBeNull();
      click("取消");
      expect(dialog()).toBeNull();
    }
  });

  it("applies synchronous null and cached string inline renders without async work", () => {
    const doc = "前文\n\n| 指标 | 值 |\n| --- | --- |\n| 纯文本 | **加粗** |\n";
    const renderInline = vi.fn((cellSource: string) =>
      cellSource.includes("*") ? "<strong>加粗</strong>" : null,
    );
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          markdown({ base: markdownLanguage }),
          tableEditing("live", { renderInline }),
        ],
      }),
    });
    try {
      const cells = [...host.querySelectorAll(".cm-nicole-table th, .cm-nicole-table td")];
      expect(cells.map((node) => node.textContent)).toEqual([
        "指标",
        "值",
        "纯文本",
        "加粗",
      ]);
      expect(cells[3]?.querySelector("strong")?.textContent).toBe("加粗");
      expect(renderInline).toHaveBeenCalledTimes(4);
    } finally {
      view.destroy();
    }
  });

  it("caches rich table cell HTML across source/live mode toggles inside createEditor", async () => {
    const doc = "前文\n\n| 列 |\n| --- |\n| **加粗** |\n| 纯文本 110.5 MB |\n";
    editor = createEditor({ parent: host, doc, mode: "live" });
    await vi.waitFor(() => {
      expect(host.querySelector(".cm-nicole-table td strong")?.textContent).toBe(
        "加粗",
      );
    });
    editor.setMode("source");
    expect(host.querySelector(".cm-nicole-table")).toBeNull();
    editor.setMode("live");
    expect(host.querySelector(".cm-nicole-table td strong")?.textContent).toBe("加粗");
    const cells = [...host.querySelectorAll(".cm-nicole-table td")];
    expect(cells[1]?.textContent).toBe("纯文本 110.5 MB");
  });

  it("matches real inline preview DOM for NUL, entities, links, escaped pipes, and plain text", async () => {
    const { renderInlineMarkdownPreview } = await import("../rendering/preview");
    const cases = [
      "a\u0000b",
      "&copy;",
      "//127.0.0.1/a",
      "a\\|b",
      "**加粗**",
      "纯文本 110.5 MB",
    ];
    const doc = [
      "前文",
      "",
      "| 样本 |",
      "| --- |",
      ...cases.map((sample) => `| ${sample} |`),
      "",
    ].join("\n");
    editor = createEditor({ parent: host, doc, mode: "live" });
    const expectedTexts = await Promise.all(
      cases.map(async (raw) => {
        const unescaped = raw.replace(/\\\|/g, "|");
        const html = await renderInlineMarkdownPreview(unescaped);
        const box = document.createElement("div");
        box.innerHTML = html;
        return { text: box.textContent, hasStrong: box.querySelector("strong") !== null };
      }),
    );
    await vi.waitFor(() => {
      const cells = [...host.querySelectorAll(".cm-nicole-table td")];
      expect(cells).toHaveLength(cases.length);
      for (let i = 0; i < cases.length; i += 1) {
        expect(cells[i]!.textContent).toBe(expectedTexts[i]!.text);
        expect(cells[i]!.querySelector("strong") !== null).toBe(
          expectedTexts[i]!.hasStrong,
        );
      }
    });
  });

  it("does not serve stale cached table image URLs after parent directory rename", async () => {
    let dir = "dir-a";
    const doc = "前文\n\n| 图 |\n| --- |\n| ![pic](img.png) |\n";
    editor = createEditor({
      parent: host,
      doc,
      mode: "live",
      resolveImage: (src) => `nicole-image://localhost/1/${dir}/${src}`,
    });
    await vi.waitFor(() => {
      expect(host.querySelector(".cm-nicole-table td img")?.getAttribute("src")).toBe(
        "nicole-image://localhost/1/dir-a/img.png",
      );
    });
    dir = "dir-b";
    editor.setMode("source");
    editor.setMode("live");
    await vi.waitFor(() => {
      expect(host.querySelector(".cm-nicole-table td img")?.getAttribute("src")).toBe(
        "nicole-image://localhost/1/dir-b/img.png",
      );
    });
  });

  it("mounts only in-editor table widget styles without legacy modal overlay rules", () => {
    mount();
    const styles = [...document.querySelectorAll("style")]
      .map((node) => node.textContent ?? "")
      .join("\n");
    expect(styles).toContain(".cm-nicole-table");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(styles).toContain(":active:not(:disabled)");
    expect(styles).not.toContain(".cm-nicole-table-overlay");
    expect(styles).not.toContain(".cm-nicole-table-editor");
    expect(styles).not.toContain("nicole-table-dialog-in");
  });

  it("refuses to open a table session while readOnly", () => {
    const instance = mount("live");
    instance.setReadOnly(true);
    click("编辑表格", host);
    expect(activeSession).toBeNull();
    host
      .querySelector<HTMLTableCellElement>(".cm-nicole-table td")!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(activeSession).toBeNull();
    instance.view.dispatch({
      selection: EditorSelection.cursor(source.indexOf("A")),
    });
    expect(editTableAtCursor(instance.view)).toBe(false);
  });
});
