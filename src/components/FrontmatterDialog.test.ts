import { createApp, nextTick } from "vue";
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
    applyFrontmatter: (
      ...args: Parameters<typeof actual.applyFrontmatter>
    ) => frontmatterMocks.apply(...args),
  };
});

import FrontmatterDialog from "./FrontmatterDialog.vue";
import { readFrontmatter } from "../app/frontmatter";

let app: ReturnType<typeof createApp> | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  document.body.replaceChildren();
  if (frontmatterMocks.actualApply) {
    frontmatterMocks.apply.mockImplementation(frontmatterMocks.actualApply);
  }
});

it("leaves Escape and Tab to an active composition even when the key event omits isComposing", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const cancel = vi.fn();
  app = createApp(FrontmatterDialog, { draft: readFrontmatter("---\ntitle: 原文\n---\n正文"), onCancel: cancel });
  app.mount(host);
  await nextTick();
  await nextTick();
  const field = document.querySelector<HTMLTextAreaElement>("textarea")!;
  field.focus();
  field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  await nextTick();
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  field.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
  field.dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(false);
  field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  await nextTick();
  const wkEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  Object.defineProperty(wkEscape, "keyCode", { value: 229 });
  field.dispatchEvent(wkEscape);
  expect(wkEscape.defaultPrevented).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(cancel).toHaveBeenCalledOnce();
});

it("resets composition state when deleting or switching kind unmounts the composing input", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const cancel = vi.fn();
  const apply = vi.fn();
  app = createApp(FrontmatterDialog, {
    draft: readFrontmatter("---\ntitle: 原文\ndraft: maybe\n---\n正文"),
    onCancel: cancel,
    onApply: apply,
  });
  app.mount(host);
  await nextTick();
  await nextTick();

  const firstTextarea = document.querySelector<HTMLTextAreaElement>('[aria-label="字段 1 值"]')!;
  firstTextarea.focus();
  firstTextarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  await nextTick();

  document.querySelector<HTMLButtonElement>('[aria-label="删除字段 1"]')!.click();
  await nextTick();
  await nextTick();
  expect(firstTextarea.isConnected).toBe(false);

  const remainingTextarea = document.querySelector<HTMLTextAreaElement>('[aria-label="字段 1 值"]')!;
  remainingTextarea.focus();
  remainingTextarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  await nextTick();

  const kindSelect = document.querySelector<HTMLSelectElement>('[aria-label="字段 1 类型"]')!;
  kindSelect.value = "boolean";
  kindSelect.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  await nextTick();
  expect(remainingTextarea.isConnected).toBe(false);

  const boolSelect = document.querySelector<HTMLSelectElement>('[aria-label="字段 1 值"]')!;
  boolSelect.value = "true";
  boolSelect.dispatchEvent(new Event("change", { bubbles: true }));

  boolSelect.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }),
  );
  await vi.waitFor(() => {
    expect(apply).toHaveBeenCalledOnce();
  });

  boolSelect.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(cancel).toHaveBeenCalledOnce();
});

it("displays an inline alert when mocked applyFrontmatter throws", async () => {
  frontmatterMocks.apply.mockImplementation(() => {
    throw new Error("模拟 YAML 序列化失败");
  });
  const host = document.body.appendChild(document.createElement("div"));
  const apply = vi.fn();
  app = createApp(FrontmatterDialog, {
    draft: readFrontmatter("---\ntitle: 原文\n---\n正文"),
    onApply: apply,
  });
  app.mount(host);
  await nextTick();
  await nextTick();

  const submit = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (btn) => btn.textContent?.trim() === "应用修改",
  )!;
  submit.click();
  await nextTick();

  expect(apply).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("模拟 YAML 序列化失败");
});
