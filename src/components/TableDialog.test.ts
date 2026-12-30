import { describe, expect, it, vi } from "vitest";

import {
  parseMarkdownTable,
  serializeMarkdownTable,
  type MarkdownTable,
} from "../editor/tables/model";
import TableDialog from "./TableDialog.vue";
import {
  clickButton,
  dispatchComposition,
  findButton,
  mountComponent,
  pressKey,
  setInputValue,
  settle,
} from "./test-helpers";

function mountTableDialog(
  options: {
    source?: string;
    startRow?: number;
    startColumn?: number;
    host?: HTMLElement;
    onCancel?: () => void;
    onSource?: () => void;
    onApply?: (draft: MarkdownTable) => void;
  } = {},
) {
  const table = parseMarkdownTable(
    options.source ?? "| A | B |\n| --- | :---: |\n| 1 | 2 |",
  )!;
  const onCancel = options.onCancel ?? vi.fn();
  const onSource = options.onSource ?? vi.fn();
  const onApply = options.onApply ?? vi.fn();
  const { host } = mountComponent(
    TableDialog,
    {
      table,
      startRow: options.startRow,
      startColumn: options.startColumn,
      onCancel,
      onSource,
      onApply,
    },
    options.host ? { host: options.host } : undefined,
  );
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

describe("TableDialog", () => {
  it("teleports a 760px AppDialog to body, focuses startRow/startColumn, and keeps Escape/Tab active after scrim blur", async () => {
    const isolatedHost = document.body.appendChild(document.createElement("div"));
    isolatedHost.style.isolation = "isolate";
    const { onCancel } = mountTableDialog({
      source: "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |",
      startRow: 2,
      startColumn: 1,
      host: isolatedHost,
    });
    await settle(6);

    const dialog = dialogElement();
    expect(isolatedHost.contains(dialog)).toBe(false);
    expect(dialog.parentElement?.classList.contains("app-modal-scrim")).toBe(true);
    expect(dialog.style.width).toContain("760px");
    expect(dialog.querySelector("[data-nicole-table-dialog]")).not.toBeNull();
    expect(document.activeElement).toBe(cellInput(2, 1));

    dialog.parentElement!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    expect(onCancel).not.toHaveBeenCalled();

    const tabFromBody = pressKey(document.body, "Tab");
    expect(tabFromBody.defaultPrevented).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);

    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    const escFromBody = pressKey(document.body, "Escape");
    expect(escFromBody.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("ignores WKWebView IME Escape with keyCode 229 and active composition without losing draft", async () => {
    const { onCancel, onApply } = mountTableDialog();
    await settle(6);

    const input = cellInput(1, 0);
    input.focus();
    setInputValue(input, "草稿值");

    const wkEscape = pressKey(input, "Escape", { keyCode: 229 });
    expect(wkEscape.defaultPrevented).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();

    dispatchComposition(input, "compositionstart");
    await settle(6);

    const plainEscapeWhileComposing = pressKey(input, "Escape");
    expect(plainEscapeWhileComposing.defaultPrevented).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();

    pressKey(input, "Enter", { metaKey: true });
    expect(onApply).not.toHaveBeenCalled();

    dispatchComposition(input, "compositionend");
    await settle(6);

    pressKey(input, "Enter", { metaKey: true });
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
    await settle(6);

    const rowInput = cellInput(1, 0);
    rowInput.focus();
    dispatchComposition(rowInput, "compositionstart");
    await settle(6);

    clickButton(dialogElement(), "删除当前行");
    await settle(6);
    expect(rowInput.isConnected).toBe(false);

    const colInput = cellInput(1, 1);
    colInput.focus();
    dispatchComposition(colInput, "compositionstart");
    await settle(6);

    clickButton(dialogElement(), "删除当前列");
    await settle(6);
    expect(colInput.isConnected).toBe(false);

    const remaining = cellInput(1, 0);
    remaining.focus();
    pressKey(remaining, "Enter", { ctrlKey: true });
    expect(onApply).toHaveBeenCalledOnce();

    pressKey(remaining, "Escape");
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("preserves extra GFM cells and enforces the 2000-cell visual limit", async () => {
    const { onApply, onSource } = mountTableDialog({
      source: "| A | B |\n|---|---|\n|1|2|hidden|\n|3|",
    });
    await settle(6);

    setInputValue(cellInput(1, 0), "改");
    clickButton(dialogElement(), "应用修改");
    const serialized = serializeMarkdownTable(vi.mocked(onApply).mock.calls[0]![0]);
    expect(parseMarkdownTable(serialized)?.rows).toEqual([["改", "2", "hidden"], ["3"]]);

    clickButton(dialogElement(), "编辑源码");
    expect(onSource).toHaveBeenCalledOnce();

    mountTableDialog({ source: "|A|\n|---|\n" + "|x|\n".repeat(1_999) });
    await settle(6);
    const dialog = dialogElement();
    expect(findButton(dialog, "下方插入行").disabled).toBe(true);
    expect(findButton(dialog, "右侧插入列").disabled).toBe(true);
    expect(dialog.querySelector('[role="status"]')?.textContent).toContain(
      "表格已达到可视编辑上限",
    );
  });
});
