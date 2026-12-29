import { createApp, nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseMarkdownTable, serializeMarkdownTable, type MarkdownTable } from "../editor/tables/model";
import TableDialog from "./TableDialog.vue";

let app: ReturnType<typeof createApp> | null = null;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await nextTick();
  }
}

function mountTableDialog(options: {
  source?: string;
  startRow?: number;
  startColumn?: number;
  onCancel?: () => void;
  onSource?: () => void;
  onApply?: (draft: MarkdownTable) => void;
} = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const table = parseMarkdownTable(
    options.source ?? "| A | B |\n| --- | :---: |\n| 1 | 2 |",
  )!;
  const onCancel = options.onCancel ?? vi.fn();
  const onSource = options.onSource ?? vi.fn();
  const onApply = options.onApply ?? vi.fn();
  app = createApp(TableDialog, {
    table,
    startRow: options.startRow,
    startColumn: options.startColumn,
    onCancel,
    onSource,
    onApply,
  });
  app.mount(host);
  return { host, table, onCancel, onSource, onApply };
}

function dialogElement(): HTMLElement {
  const el = document.body.querySelector<HTMLElement>('[role="dialog"]');
  if (!el) throw new Error("dialog not found");
  return el;
}

function cellInput(row: number, column: number): HTMLInputElement {
  const el = dialogElement().querySelector<HTMLInputElement>(
    `input[data-table-row="${row}"][data-table-column="${column}"]`,
  );
  if (!el) throw new Error(`cell (${row}, ${column}) not found`);
  return el;
}

function clickButton(label: string) {
  const btn = [...dialogElement().querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`button ${label} not found`);
  btn.click();
}

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.replaceChildren();
});

describe("TableDialog", () => {
  it("teleports a 760px AppDialog to body, focuses startRow/startColumn, and keeps Escape/Tab active after scrim blur", async () => {
    const isolatedHost = document.body.appendChild(document.createElement("div"));
    isolatedHost.style.isolation = "isolate";
    const onCancel = vi.fn();
    const table = parseMarkdownTable("| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |")!;
    app = createApp(TableDialog, {
      table,
      startRow: 2,
      startColumn: 1,
      onCancel,
    });
    app.mount(isolatedHost);
    await settle();

    const dialog = dialogElement();
    expect(isolatedHost.contains(dialog)).toBe(false);
    expect(dialog.parentElement?.classList.contains("app-modal-scrim")).toBe(true);
    expect(dialog.style.width).toContain("760px");
    expect(dialog.querySelector("[data-nicole-table-dialog]")).not.toBeNull();
    expect(document.activeElement).toBe(cellInput(2, 1));

    const scrim = dialog.parentElement!;
    scrim.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    expect(onCancel).not.toHaveBeenCalled();

    const tabFromBody = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(tabFromBody);
    expect(tabFromBody.defaultPrevented).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);

    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    const escFromBody = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(escFromBody);
    expect(escFromBody.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("ignores WKWebView IME Escape with keyCode 229 and active composition without losing draft", async () => {
    const { onCancel, onApply } = mountTableDialog();
    await settle();

    const input = cellInput(1, 0);
    input.focus();
    input.value = "草稿值";
    input.dispatchEvent(new Event("input", { bubbles: true }));

    const wkEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(wkEscape, "keyCode", { value: 229 });
    input.dispatchEvent(wkEscape);
    expect(wkEscape.defaultPrevented).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();

    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await settle();

    const plainEscapeWhileComposing = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(plainEscapeWhileComposing);
    expect(plainEscapeWhileComposing.defaultPrevented).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onApply).not.toHaveBeenCalled();

    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await settle();

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onApply).toHaveBeenCalledOnce();
    expect(serializeMarkdownTable(vi.mocked(onApply).mock.calls[0]![0])).toContain(
      "| 草稿值 | 2 |",
    );
  });

  it("resets composition state when deleting the currently composing row or column unmounts the input", async () => {
    const { onCancel, onApply } = mountTableDialog({
      source: "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |",
      startRow: 1,
      startColumn: 0,
    });
    await settle();

    const rowInput = cellInput(1, 0);
    rowInput.focus();
    rowInput.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await settle();

    clickButton("删除当前行");
    await settle();
    expect(rowInput.isConnected).toBe(false);

    const colInput = cellInput(1, 1);
    colInput.focus();
    colInput.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await settle();

    clickButton("删除当前列");
    await settle();
    expect(colInput.isConnected).toBe(false);

    const remaining = cellInput(1, 0);
    remaining.focus();
    remaining.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onApply).toHaveBeenCalledOnce();

    remaining.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("preserves extra GFM cells and enforces the 2000-cell visual limit", async () => {
    const { onApply, onSource } = mountTableDialog({
      source: "| A | B |\n|---|---|\n|1|2|hidden|\n|3|",
    });
    await settle();

    const first = cellInput(1, 0);
    first.value = "改";
    first.dispatchEvent(new Event("input", { bubbles: true }));
    clickButton("应用修改");
    const serialized = serializeMarkdownTable(vi.mocked(onApply).mock.calls[0]![0]);
    expect(parseMarkdownTable(serialized)?.rows).toEqual([
      ["改", "2", "hidden"],
      ["3"],
    ]);

    clickButton("编辑源码");
    expect(onSource).toHaveBeenCalledOnce();

    app?.unmount();
    app = null;
    document.body.replaceChildren();

    mountTableDialog({
      source: "|A|\n|---|\n" + "|x|\n".repeat(1_999),
    });
    await settle();
    const dialog = dialogElement();
    const addRow = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "下方插入行",
    )!;
    const addCol = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "右侧插入列",
    )!;
    expect(addRow.disabled).toBe(true);
    expect(addCol.disabled).toBe(true);
    expect(dialog.querySelector('[role="status"]')?.textContent).toContain(
      "表格已达到可视编辑上限",
    );
  });
});
