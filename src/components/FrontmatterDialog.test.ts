import { afterEach, expect, it, vi } from "vitest";

const frontmatterMocks = vi.hoisted(() => ({
  apply: vi.fn(),
  actualApply: null as null | typeof import("../app/frontmatter").applyFrontmatter,
}));

vi.mock("../app/frontmatter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/frontmatter")>();
  frontmatterMocks.actualApply = actual.applyFrontmatter;
  frontmatterMocks.apply.mockImplementation(actual.applyFrontmatter);
  return {
    ...actual,
    applyFrontmatter: (...args: Parameters<typeof actual.applyFrontmatter>) => frontmatterMocks.apply(...args),
  };
});

import FrontmatterDialog from "./FrontmatterDialog.vue";
import { readFrontmatter } from "../app/frontmatter";
import { clickButton, dispatchComposition, mountComponent, pressKey, setInputValue, settle } from "./test-helpers";

afterEach(() => {
  if (frontmatterMocks.actualApply) frontmatterMocks.apply.mockImplementation(frontmatterMocks.actualApply);
});

async function mountFrontmatter(markdown: string) {
  const cancel = vi.fn();
  const apply = vi.fn();
  mountComponent(FrontmatterDialog, { draft: readFrontmatter(markdown), onCancel: cancel, onApply: apply });
  await settle(2);
  return { cancel, apply };
}

it("leaves Escape and Tab to an active composition even when the key event omits isComposing", async () => {
  const { cancel } = await mountFrontmatter("---\ntitle: 原文\n---\n正文");
  const field = document.querySelector<HTMLTextAreaElement>("textarea")!;
  field.focus();
  dispatchComposition(field, "compositionstart");
  await settle(1);
  expect(pressKey(field, "Escape").defaultPrevented).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  expect(pressKey(field, "Tab", { shiftKey: true }).defaultPrevented).toBe(false);
  dispatchComposition(field, "compositionend");
  await settle(1);
  expect(pressKey(field, "Escape", { keyCode: 229 }).defaultPrevented).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  pressKey(field, "Escape");
  expect(cancel).toHaveBeenCalledOnce();
});

it("resets composition state when deleting or switching kind unmounts the composing input", async () => {
  const { cancel, apply } = await mountFrontmatter("---\ntitle: 原文\ndraft: maybe\n---\n正文");

  const firstTextarea = document.querySelector<HTMLTextAreaElement>('[aria-label="字段 1 值"]')!;
  firstTextarea.focus();
  dispatchComposition(firstTextarea, "compositionstart");
  await settle(1);

  document.querySelector<HTMLButtonElement>('[aria-label="删除字段 1"]')!.click();
  await settle(2);
  expect(firstTextarea.isConnected).toBe(false);

  const remainingTextarea = document.querySelector<HTMLTextAreaElement>('[aria-label="字段 1 值"]')!;
  remainingTextarea.focus();
  dispatchComposition(remainingTextarea, "compositionstart");
  await settle(1);

  setInputValue(document.querySelector<HTMLSelectElement>('[aria-label="字段 1 类型"]')!, "boolean");
  await settle(2);
  expect(remainingTextarea.isConnected).toBe(false);

  const boolSelect = document.querySelector<HTMLSelectElement>('[aria-label="字段 1 值"]')!;
  setInputValue(boolSelect, "true");
  pressKey(boolSelect, "Enter", { metaKey: true });
  await vi.waitFor(() => {
    expect(apply).toHaveBeenCalledOnce();
  });

  pressKey(boolSelect, "Escape");
  expect(cancel).toHaveBeenCalledOnce();
});

it("displays an inline alert when mocked applyFrontmatter throws", async () => {
  frontmatterMocks.apply.mockImplementation(() => {
    throw new Error("模拟 YAML 序列化失败");
  });
  const { apply } = await mountFrontmatter("---\ntitle: 原文\n---\n正文");
  clickButton(document, "应用修改");
  await settle(1);

  expect(apply).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("模拟 YAML 序列化失败");
});
