import { h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", {
    value: "MacIntel",
    configurable: true,
  });
});

const headingMocks = vi.hoisted(() => ({
  extract: vi.fn(),
  pending: vi.fn<() => Promise<void> | null>(() => null),
  actualExtract: null as null | typeof import("../editor/headings").extractHeadingsWithStatus,
  actualPending: null as null | typeof import("../editor/headings").pendingHeadingScanner,
}));

vi.mock("../editor/headings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../editor/headings")>();
  headingMocks.actualExtract = actual.extractHeadingsWithStatus;
  headingMocks.actualPending = actual.pendingHeadingScanner;
  headingMocks.extract.mockImplementation(actual.extractHeadingsWithStatus);
  headingMocks.pending.mockImplementation(actual.pendingHeadingScanner);
  return {
    ...actual,
    extractHeadingsWithStatus: (
      ...args: Parameters<typeof actual.extractHeadingsWithStatus>
    ) => headingMocks.extract(...args),
    pendingHeadingScanner: () => headingMocks.pending(),
  };
});

import { EditorView } from "@codemirror/view";
import Outline from "./Outline.vue";
import { createEditor, type EditorHandle } from "../editor";
import type { HeadingExtraction } from "../editor/headings";
import {
  cleanupMounted,
  dispatchComposition,
  mountComponent,
  settle,
} from "./test-helpers";

let host: HTMLElement;
let unmountOutline: (() => void) | null = null;
let editor: EditorHandle | null = null;
let navigations = 0;

const flushOutline = () => settle(20);

function startDeadKeyComposition(view: EditorView) {
  dispatchComposition(view.contentDOM, "compositionstart");
  view.contentDOM.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    }),
  );
}

function appendDoc(view: EditorView, insert: string) {
  view.dispatch({ changes: { from: view.state.doc.length, insert } });
}

function mount(
  doc: string,
  composeFirst = false,
  beforeMount?: (view: EditorView) => void,
) {
  cleanupMounted();
  editor?.destroy();
  const parent = document.body.appendChild(document.createElement("div"));
  host = document.body.appendChild(document.createElement("div"));
  const currentText = ref(doc);
  editor = createEditor({
    parent,
    doc,
    onChange: (value) => {
      currentText.value = value;
    },
  });
  const outline = editor;
  if (composeFirst) {
    dispatchComposition(outline.view.contentDOM, "compositionstart");
  }
  beforeMount?.(outline.view);
  ({ unmount: unmountOutline } = mountComponent(
    () =>
      h(Outline, {
        view: outline.view,
        text: currentText.value,
        onNavigate: () => {
          navigations += 1;
        },
      }),
    { host },
  ));
  return editor;
}

function headingButtons(): HTMLButtonElement[] {
  return [...host.querySelectorAll<HTMLButtonElement>("[data-outline-heading]")];
}

function headingTexts(): string[] {
  return headingButtons().map((button) => button.textContent?.trim() ?? "");
}

beforeEach(() => {
  navigations = 0;
  editor = null;
  unmountOutline = null;
  vi.clearAllMocks();
  if (headingMocks.actualExtract) {
    headingMocks.extract.mockImplementation(headingMocks.actualExtract);
  }
  if (headingMocks.actualPending) {
    headingMocks.pending.mockImplementation(headingMocks.actualPending);
  }
});

afterEach(() => {
  cleanupMounted();
  unmountOutline = null;
  editor?.destroy();
  editor = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Outline", () => {
  it("lists H1–H3, omits the article title and indents relative to minimum level without guide lines", async () => {
    mount(
      ["# 文章标题", "", "## 第一节", "", "### 细节", "", "#### 不显示", ""].join("\n"),
    );
    await flushOutline();

    const list = host.querySelector<HTMLElement>("[data-outline-list]");
    expect(list?.className).not.toContain("border-l");
    expect(headingTexts()).toEqual(["第一节", "细节"]);
    const [first, second] = headingButtons();
    expect(first?.getAttribute("style")).toContain("padding-left: 8px");
    expect(first?.className).toContain("text-[13px]");
    expect(first?.className).toContain("text-[var(--text-secondary)]");
    expect(first?.className).not.toContain("border-l-2");
    expect(second?.getAttribute("style")).toContain("padding-left: 20px");
    expect(second?.className).toContain("text-[12px]");
    expect(second?.className).toContain("text-[var(--text-muted)]");
  });

  it("distinguishes three visible heading levels cleanly and adds section breathing space after nested items", async () => {
    mount(
      [
        "# 第一篇",
        "",
        "## 第一章",
        "",
        "### 小节",
        "",
        "# 第二篇",
        "",
        "# 第三篇",
        "",
      ].join("\n"),
    );
    await flushOutline();

    expect(headingTexts()).toEqual(["第一篇", "第一章", "小节", "第二篇", "第三篇"]);
    const items = Array.from(host.querySelectorAll<HTMLLIElement>("li"));
    expect(items[0]?.className).not.toContain("mt-1.5");
    expect(items[3]?.className).toContain("mt-1.5");
    expect(items[4]?.className).not.toContain("mt-1.5");
    const [h1, h2, h3] = headingButtons();
    expect(h1?.getAttribute("style")).toContain("padding-left: 8px");
    expect(h1?.className).toContain("font-medium");
    expect(h2?.getAttribute("style")).toContain("padding-left: 20px");
    expect(h2?.className).toContain("text-[13px]");
    expect(h3?.getAttribute("style")).toContain("padding-left: 32px");
    expect(h3?.className).toContain("text-[12px]");
    expect(h3?.className).toContain("text-[var(--text-muted)]");
  });

  it("shows a clear empty state and labels an empty heading", async () => {
    mount("# 文章标题\n");
    await flushOutline();
    expect(host.textContent).toContain("没有标题");

    mount("# 文章标题\n\n## #\n");
    await flushOutline();
    expect(headingTexts()).toEqual(["空标题"]);
    expect(host.textContent).not.toContain("没有标题");
  });

  it("jumps to the line start with a 24px top margin and returns focus", async () => {
    const doc = "# 文章标题\n\n## 第二节\n\n正文\n";
    const { view } = mount(doc);
    await flushOutline();
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    const dispatch = vi.spyOn(view, "dispatch");

    headingButtons()[0]!.click();
    await flushOutline();

    const position = doc.indexOf("## 第二节");
    expect(view.state.selection.main.head).toBe(position);
    expect(scroll).toHaveBeenCalledWith(position, { y: "start", yMargin: 24 });
    const effect = scroll.mock.results[0]?.value;
    expect(dispatch.mock.calls.some(([spec]) => spec?.effects === effect)).toBe(true);
    expect(document.activeElement).toBe(view.contentDOM);
    expect(navigations).toBe(1);
  });

  it("moves the active section with the visible top line", async () => {
    const { view } = mount("# 文章\n\n## 第一节\n\n正文\n\n## 第二节\n\n更多\n");
    await flushOutline();
    let topLine = 1;
    vi.spyOn(view, "lineBlockAtHeight").mockImplementation(
      () => ({ from: view.state.doc.line(topLine).from }) as never,
    );

    topLine = 5;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    await nextTick();
    expect(headingButtons()[0]?.getAttribute("data-active")).toBe("true");
    expect(headingButtons()[1]?.getAttribute("data-active")).toBeNull();

    topLine = 7;
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    await nextTick();
    expect(headingButtons()[0]?.getAttribute("data-active")).toBeNull();
    const active = headingButtons()[1]!;
    expect(active.getAttribute("data-active")).toBe("true");
    expect(active.getAttribute("aria-current")).toBe("location");
    expect(active.classList.contains("text-[var(--text-accent)]")).toBe(true);
    expect(active.classList.contains("font-medium")).toBe(true);
    expect(active.classList.contains("border-l-2")).toBe(false);
    expect(active.classList.contains("bg-[var(--surface-subtle)]")).toBe(false);
    expect(headingButtons()[0]!.classList.contains("text-[var(--text-secondary)]")).toBe(
      true,
    );
    expect(headingButtons()[0]!.classList.contains("text-[var(--text-accent)]")).toBe(
      false,
    );
  });

  it("updates 300ms after the last document change", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n");
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);

    appendDoc(view, "\n## 第二节\n");
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);

    await vi.advanceTimersByTimeAsync(299);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);

    await vi.advanceTimersByTimeAsync(1);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节", "第二节"]);
  });

  it("ignores old heading positions after an edit until the refresh", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n\n正文\n");
    await flushOutline();
    view.dispatch({ selection: { anchor: 0 } });

    view.dispatch({ changes: { from: 0, insert: "\n" } });
    await flushOutline();
    const selectionAfterEdit = view.state.selection.main;
    headingButtons()[0]!.click();
    await flushOutline();

    expect(navigations).toBe(0);
    expect(view.state.selection.main.eq(selectionAfterEdit)).toBe(true);

    await vi.advanceTimersByTimeAsync(300);
    await flushOutline();
    const position = view.state.doc.toString().indexOf("## 第一节");
    headingButtons()[0]!.click();
    await flushOutline();
    expect(navigations).toBe(1);
    expect(view.state.selection.main.head).toBe(position);
  });

  it("does not jump below the shortened document before the refresh", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n\n正文\n");
    await flushOutline();

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
    await flushOutline();
    const selectionAfterEdit = view.state.selection.main;
    expect(() => headingButtons()[0]!.click()).not.toThrow();
    expect(navigations).toBe(0);
    expect(view.state.selection.main.eq(selectionAfterEdit)).toBe(true);

    await vi.advanceTimersByTimeAsync(300);
    await flushOutline();
    expect(host.textContent).toContain("没有标题");
  });

  it("recovers after a real CodeMirror dead-key composition ends", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n");
    await flushOutline();
    startDeadKeyComposition(view);
    expect(view.compositionStarted).toBe(true);
    expect(view.composing).toBe(false);

    appendDoc(view, "\n## 第二节\n");
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);
    const callsBeforeEnd = headingMocks.extract.mock.calls.length;

    await vi.advanceTimersByTimeAsync(19);
    expect(view.compositionStarted).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(view.compositionStarted).toBe(false);
    expect(view.composing).toBe(false);
    expect(headingMocks.extract).toHaveBeenCalledTimes(callsBeforeEnd);

    await vi.advanceTimersByTimeAsync(130);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);

    await vi.advanceTimersByTimeAsync(149);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);
    await vi.advanceTimersByTimeAsync(1);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节", "第二节"]);
    const callsAfterRefresh = headingMocks.extract.mock.calls.length;

    await vi.advanceTimersByTimeAsync(1000);
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(callsAfterRefresh);
  });

  it("recovers when mounted after the edit but before a real dead-key composition ends", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n", false, (editorView) => {
      startDeadKeyComposition(editorView);
      expect(editorView.compositionStarted).toBe(true);
      expect(editorView.composing).toBe(false);
      appendDoc(editorView, "\n## 第二节\n");
    });
    await flushOutline();
    expect(headingTexts()).toEqual([]);
    expect(host.textContent).not.toContain("没有标题");

    await vi.advanceTimersByTimeAsync(20);
    expect(view.compositionStarted).toBe(false);
    expect(view.composing).toBe(false);
    await vi.advanceTimersByTimeAsync(279);
    await flushOutline();
    expect(headingTexts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节", "第二节"]);
  });

  it("waits for the composition to end before the first extraction", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n", true);
    await flushOutline();
    expect(headingTexts()).toEqual([]);
    expect(host.textContent).not.toContain("没有标题");

    await vi.advanceTimersByTimeAsync(1000);
    await flushOutline();
    expect(headingMocks.extract).not.toHaveBeenCalled();

    dispatchComposition(view.contentDOM, "compositionend");
    await vi.advanceTimersByTimeAsync(300);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);
  });

  it("pauses updates during composition and resumes after it ends", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n");
    await flushOutline();

    dispatchComposition(view.contentDOM, "compositionstart");
    appendDoc(view, "\n## 组合中\n");
    await flushOutline();
    await vi.advanceTimersByTimeAsync(1000);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节"]);

    dispatchComposition(view.contentDOM, "compositionend");
    await vi.advanceTimersByTimeAsync(300);
    await flushOutline();
    expect(headingTexts()).toEqual(["第一节", "组合中"]);
  });

  it("resumes after a cancelled composition with no document change", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n");
    await flushOutline();
    const calls = headingMocks.extract.mock.calls.length;

    dispatchComposition(view.contentDOM, "compositionstart");
    await vi.advanceTimersByTimeAsync(1000);
    expect(headingMocks.extract).toHaveBeenCalledTimes(calls);

    dispatchComposition(view.contentDOM, "compositionend");
    await vi.advanceTimersByTimeAsync(300);
    await flushOutline();
    expect(headingMocks.extract.mock.calls.length).toBeGreaterThan(calls);
    expect(headingTexts()).toEqual(["第一节"]);
  });

  it("marks a partially parsed list and fills it in later", async () => {
    vi.useFakeTimers();
    const doc = "## 前半\n\n## 后半\n";
    headingMocks.extract.mockReturnValueOnce({
      headings: [{ level: 2, text: "前半", position: 0, line: 1 }],
      complete: false,
    } satisfies HeadingExtraction);
    headingMocks.extract.mockReturnValueOnce({
      headings: [
        { level: 2, text: "前半", position: 0, line: 1 },
        { level: 2, text: "后半", position: doc.indexOf("## 后半"), line: 3 },
      ],
      complete: true,
    } satisfies HeadingExtraction);

    mount(doc);
    await flushOutline();
    expect(headingTexts()).toEqual(["前半"]);
    expect(host.textContent).toContain("文档较大，部分标题尚未解析");

    await vi.advanceTimersByTimeAsync(300);
    await flushOutline();
    expect(headingTexts()).toEqual(["前半", "后半"]);
    expect(host.textContent).not.toContain("文档较大，部分标题尚未解析");
  });

  it("clears the composition-end check when the outline unmounts", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n");
    await flushOutline();
    dispatchComposition(view.contentDOM, "compositionstart");
    appendDoc(view, "\n## 迟到\n");
    await flushOutline();
    const during = vi.getTimerCount();
    const calls = headingMocks.extract.mock.calls.length;

    unmountOutline?.();
    unmountOutline = null;
    expect(vi.getTimerCount()).toBeLessThan(during);
    await vi.advanceTimersByTimeAsync(1000);
    expect(headingMocks.extract).toHaveBeenCalledTimes(calls);
  });

  it("clears timers and listeners when the outline unmounts", async () => {
    vi.useFakeTimers();
    const { view } = mount("# 文章\n\n## 第一节\n");
    await flushOutline();
    const lineBlock = vi.spyOn(view, "lineBlockAtHeight");
    const calls = headingMocks.extract.mock.calls.length;

    appendDoc(view, "\n## 迟到\n");
    await flushOutline();
    unmountOutline?.();
    unmountOutline = null;

    await vi.advanceTimersByTimeAsync(1000);
    expect(headingMocks.extract).toHaveBeenCalledTimes(calls);

    lineBlock.mockClear();
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(lineBlock).not.toHaveBeenCalled();
  });

  it("defers full-document parsing on mount for large documents above 32 KiB", async () => {
    vi.useFakeTimers();
    const doc = `# 文章标题\n\n## 第一节\n\n${"正文内容段落。\n".repeat(4500)}\n## 结尾\n`;
    expect(doc.length).toBeGreaterThan(32_768);
    headingMocks.extract.mockReturnValueOnce({
      headings: [
        { level: 1, text: "文章标题", position: 0, line: 1 },
        { level: 2, text: "第一节", position: doc.indexOf("## 第一节"), line: 3 },
      ],
      complete: false,
    } satisfies HeadingExtraction);
    headingMocks.extract.mockReturnValueOnce({
      headings: [
        { level: 1, text: "文章标题", position: 0, line: 1 },
        { level: 2, text: "第一节", position: doc.indexOf("## 第一节"), line: 3 },
        { level: 2, text: "结尾", position: doc.indexOf("## 结尾"), line: 4506 },
      ],
      complete: true,
    } satisfies HeadingExtraction);

    mount(doc);
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(1);
    expect(headingMocks.extract.mock.calls[0]?.[1]).toBe(0);
    expect(headingTexts()).toEqual(["第一节"]);

    await vi.advanceTimersByTimeAsync(500);
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(300);
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(2);
    expect(headingMocks.extract.mock.calls[1]?.[1]).toBe(40);
    expect(headingTexts()).toEqual(["第一节", "结尾"]);
  });

  it("deduplicates slow scanner load callbacks and skips subscribing on zero-budget mount", async () => {
    vi.useFakeTimers();
    let resolveLoad!: () => void;
    const slowLoad = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    const doc = `# 标题\n\n## 第一节\n\n${"正文内容段落。\n".repeat(4500)}\n## 结尾\n`;
    headingMocks.pending.mockReturnValue(slowLoad);
    headingMocks.extract.mockReturnValue({
      headings: [
        { level: 1, text: "标题", position: 0, line: 1 },
        { level: 2, text: "第一节", position: doc.indexOf("## 第一节"), line: 3 },
      ],
      complete: false,
    } satisfies HeadingExtraction);

    mount(doc);
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(1);
    expect(headingMocks.extract.mock.calls[0]?.[1]).toBe(0);
    expect(headingMocks.pending).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1450);
    await flushOutline();
    const callsBeforeResolve = headingMocks.extract.mock.calls.length;
    expect(callsBeforeResolve).toBe(4);

    headingMocks.pending.mockReturnValue(null);
    resolveLoad();
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(callsBeforeResolve + 1);
  });

  it("does not run scanner-loaded refresh while IME composition is active", async () => {
    vi.useFakeTimers();
    let resolveLoad!: () => void;
    const slowLoad = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    const doc = "## 第一节\n\n## 第二节\n";
    headingMocks.pending.mockReturnValue(slowLoad);
    headingMocks.extract.mockReturnValue({
      headings: [{ level: 2, text: "第一节", position: 0, line: 1 }],
      complete: false,
    } satisfies HeadingExtraction);

    const { view } = mount(doc);
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(1);

    dispatchComposition(view.contentDOM, "compositionstart");
    headingMocks.pending.mockReturnValue(null);
    resolveLoad();
    await flushOutline();
    expect(headingMocks.extract).toHaveBeenCalledTimes(1);
  });

  it("computes heading hierarchy bounds in O(1) call-stack depth without spreading heading arrays into Math.min or Math.max", async () => {
    const realMin = Math.min;
    const realMax = Math.max;
    const minSpy = vi.spyOn(Math, "min").mockImplementation((...values: number[]) => {
      if (values.length > 4) throw new RangeError("Maximum call stack size exceeded");
      return realMin(...values);
    });
    const maxSpy = vi.spyOn(Math, "max").mockImplementation((...values: number[]) => {
      if (values.length > 4) throw new RangeError("Maximum call stack size exceeded");
      return realMax(...values);
    });
    try {
      mount(["# 一", "## 二", "### 三", "## 四", "### 五", "# 六", "## 七", "### 八"].join("\n\n"));
      await flushOutline();
      expect(headingTexts()).toEqual(["一", "二", "三", "四", "五", "六", "七", "八"]);
    } finally {
      minSpy.mockRestore();
      maxSpy.mockRestore();
    }
  });
});
