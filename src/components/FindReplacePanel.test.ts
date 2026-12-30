import { h } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createEditor, type EditorHandle } from "../editor";
import FindReplacePanel from "./FindReplacePanel.vue";
import {
  cleanupMounted,
  dispatchComposition,
  findButton,
  mountComponent,
  pressKey,
  setInputValue,
  settle,
} from "./test-helpers";

let editor: EditorHandle | null = null;

function mount(doc = "foo foo", platform: "macos" | "windows" = "macos") {
  cleanupMounted();
  editor?.destroy();
  document.body.innerHTML = '<div id="editor"></div><div id="panel"></div>';
  const editorParent = document.querySelector<HTMLElement>("#editor")!;
  const panelParent = document.querySelector<HTMLElement>("#panel")!;
  editorParent.style.height = "600px";
  editor = createEditor({ parent: editorParent, doc, mode: "live", platform });
  const controller = editor.search;
  mountComponent(() => h(FindReplacePanel, { controller, platform }), {
    host: panelParent,
  });
  return editor;
}

const flushPanel = () => settle(2);

function panel(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-find-replace]");
}

function findInput(): HTMLInputElement {
  const input = panel()?.querySelector<HTMLInputElement>('input[aria-label="查找"]');
  if (!input) throw new Error("find input not found");
  return input;
}

function replaceInput(): HTMLInputElement {
  const input = panel()?.querySelector<HTMLInputElement>('input[aria-label="替换为"]');
  if (!input) throw new Error("replace input not found");
  return input;
}

function iconButton(label: string): HTMLButtonElement {
  const button = panel()?.querySelector<HTMLButtonElement>(
    `button[aria-label^="${label}"]`,
  );
  if (!button) throw new Error(`button ${label} not found`);
  return button;
}

const textButton = (label: string) => findButton(panel()!, label);
const countText = () => panel()?.textContent?.replace(/\s+/g, " ") ?? "";

afterEach(() => {
  cleanupMounted();
  editor?.destroy();
  editor = null;
});

describe("FindReplacePanel", () => {
  it("shows only the find row on open and reveals replace from the registry", async () => {
    const instance = mount();
    instance.search.open(false);
    await flushPanel();

    const root = panel()!;
    expect(root.getAttribute("role")).toBe("search");
    expect(root.style.top).toBe("8px");
    expect(root.style.right).toBe("14px");
    expect(root.style.width).toContain("380px");
    expect(root.style.width).toContain("100%");
    expect(document.activeElement).toBe(findInput());
    expect(panel()?.querySelector('input[aria-label="替换为"]')).toBeNull();

    pressKey(findInput(), "f", { code: "KeyF", altKey: true, metaKey: true });
    await flushPanel();
    expect(replaceInput()).toBeInstanceOf(HTMLInputElement);
    expect(document.activeElement).toBe(findInput());

    pressKey(findInput(), "f", { code: "KeyF", metaKey: true });
    await flushPanel();
    expect(panel()?.querySelector('input[aria-label="替换为"]')).toBeNull();
  });

  it("updates counts, navigates and replaces through the panel controls", async () => {
    const instance = mount("foo foo");
    instance.search.open(true);
    await flushPanel();

    setInputValue(findInput(), "foo");
    await flushPanel();
    expect(countText()).toContain("0/2");
    expect(instance.view.contentDOM.querySelectorAll(".cm-searchMatch")).toHaveLength(2);

    iconButton("下一个匹配").click();
    await flushPanel();
    expect(countText()).toContain("1/2");
    iconButton("下一个匹配").click();
    await flushPanel();
    expect(countText()).toContain("2/2");
    iconButton("上一个匹配").click();
    await flushPanel();
    expect(countText()).toContain("1/2");

    setInputValue(replaceInput(), "bar");
    await flushPanel();
    textButton("全部替换").click();
    await flushPanel();
    expect(instance.view.state.doc.toString()).toBe("bar bar");
    expect(countText()).toContain("0/0");

    instance.undo();
    await flushPanel();
    expect(instance.view.state.doc.toString()).toBe("foo foo");
  });

  it("keeps overlapping matches aligned with counts, status and current mark", async () => {
    const instance = mount("aaa");
    instance.search.open(false);
    await flushPanel();
    setInputValue(findInput(), "aa");
    await flushPanel();
    expect(countText()).toContain("0/2");

    instance.view.dispatch({ selection: { anchor: 1 } });
    await flushPanel();
    iconButton("下一个匹配").click();
    await flushPanel();
    expect(countText()).toContain("2/2");
    const status = panel()!.querySelector<HTMLElement>(
      '[role="status"][aria-live="polite"]',
    )!;
    expect(status.textContent).toBe("第 2 项，共 2 项");
    expect(
      instance.view.contentDOM.querySelector(".cm-searchMatch-selected")?.textContent,
    ).toBe("aa");
  });

  it("keeps an invalid regular expression stable and disables replacement", async () => {
    const instance = mount("a+ b");
    instance.search.open(true);
    await flushPanel();

    iconButton("使用正则表达式").click();
    setInputValue(findInput(), "(");
    await flushPanel();

    expect(countText()).toContain("正则无效");
    expect(textButton("替换").disabled).toBe(true);
    expect(textButton("全部替换").disabled).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("a+ b");
  });

  it("announces state and exposes named toggle buttons", async () => {
    const instance = mount("foo");
    instance.search.open(false);
    await flushPanel();

    const status = panel()!.querySelector<HTMLElement>(
      '[role="status"][aria-live="polite"]',
    )!;
    expect(status.textContent).toBe("查找内容为空");

    setInputValue(findInput(), "foo");
    await flushPanel();
    expect(status.textContent).toBe("未选中匹配，共 1 项");

    setInputValue(findInput(), "zzz");
    await flushPanel();
    expect(status.textContent).toBe("无匹配");
    expect(panel()?.textContent).toContain("0/0");
    expect(iconButton("下一个匹配").disabled).toBe(true);

    setInputValue(findInput(), "foo");
    await flushPanel();

    const caseToggle = iconButton("区分大小写");
    expect(caseToggle.getAttribute("aria-pressed")).toBe("false");
    caseToggle.click();
    await flushPanel();
    expect(caseToggle.getAttribute("aria-pressed")).toBe("true");
    expect(iconButton("使用正则表达式").getAttribute("aria-pressed")).toBe("false");
    expect(iconButton("关闭").getAttribute("aria-label")).toBe("关闭");
  });

  it("leaves IME keys to the candidate window, then closes with Escape", async () => {
    const instance = mount("foo foo");
    instance.search.open(false);
    await flushPanel();
    const input = findInput();
    const before = instance.view.state.selection.main;

    dispatchComposition(input, "compositionstart");
    const composingEnter = pressKey(input, "Enter", { isComposing: true });
    await flushPanel();
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(instance.view.state.selection.main).toEqual(before);

    const composingEscape = pressKey(input, "Escape", { isComposing: true });
    await flushPanel();
    expect(composingEscape.defaultPrevented).toBe(false);
    expect(panel()).not.toBeNull();

    dispatchComposition(input, "compositionend");
    const escape = pressKey(input, "Escape");
    await flushPanel();
    expect(escape.defaultPrevented).toBe(true);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(instance.view.contentDOM);
  });

  it("stops Escape from reaching lower layers", async () => {
    const instance = mount();
    instance.search.open(false);
    await flushPanel();
    const onWindow = vi.fn();
    window.addEventListener("keydown", onWindow);
    try {
      pressKey(findInput(), "Escape");
      await flushPanel();
      expect(onWindow).not.toHaveBeenCalled();
      expect(panel()).toBeNull();
    } finally {
      window.removeEventListener("keydown", onWindow);
    }
  });

  it("uses high-contrast selected-row surface for active case/regexp toggles", async () => {
    const instance = mount();
    instance.search.open(false);
    await flushPanel();

    const caseBtn = iconButton("区分大小写");
    const regexBtn = iconButton("使用正则表达式");
    caseBtn.click();
    regexBtn.click();
    await flushPanel();

    expect(caseBtn.classList.contains("bg-[var(--nicole-selected-row)]")).toBe(true);
    expect(regexBtn.classList.contains("bg-[var(--nicole-selected-row)]")).toBe(true);
    expect(caseBtn.classList.contains("bg-[var(--accent-soft)]")).toBe(false);
    expect(regexBtn.classList.contains("bg-[var(--accent-soft)]")).toBe(false);
  });
});
