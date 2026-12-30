import { syntaxTreeAvailable } from "@codemirror/language";
import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
});

import type { AppPlatform } from "../app/platform";
import type { CommandDefinition } from "../commands/types";
import { createEditor, type CreateEditorOptions, type EditorHandle, type EditorMode } from "./index";
import {
  createPasteEvent, dispatchComposition, mountEditor, mountEditorHost, nextFrame,
  pressKey, setCaret, setSelection, until, waitMs,
} from "./test-helpers";

const doc = `# 标题

正文有**加粗**和*斜体*，还有[链接](https://example.com)。

> 引用

- [ ] 待办
- 普通项
`;

const renderedText = (view: EditorView) => view.contentDOM.textContent ?? "";
const checkboxes = (view: EditorView) => view.contentDOM.querySelectorAll<HTMLElement>(".cm-nicole-checkbox");

async function settleTimer() {
  await waitMs(0);
  await nextFrame();
}

function mount(mode: EditorMode = "live", options: Partial<Omit<CreateEditorOptions, "parent">> = {}) {
  return mountEditor({ doc, mode, ...options });
}

function mountOn(
  platform: AppPlatform,
  mode: EditorMode = "live",
  options: Partial<Omit<CreateEditorOptions, "parent">> = {},
) {
  return mountEditor({ doc, mode, platform, ...options });
}

async function waitForTaskBoxes(view: EditorView, count = 1) {
  await until(
    () => checkboxes(view).length === count,
    `${count} task checkbox${count === 1 ? "" : "es"} to render`,
  );
}

async function mountWithTask(
  mode: EditorMode = "live",
  platform?: AppPlatform,
  options: Partial<Omit<CreateEditorOptions, "parent">> = {},
) {
  const instance = platform === undefined ? mount(mode, options) : mountOn(platform, mode, options);
  await waitForTaskBoxes(instance.view);
  return instance;
}

async function mountFocusedTask(
  mode: EditorMode = "live",
  platform?: AppPlatform,
  options: Partial<Omit<CreateEditorOptions, "parent">> = {},
) {
  const instance = await mountWithTask(mode, platform, options);
  const box = checkboxes(instance.view)[0]!;
  const input = box.querySelector<HTMLInputElement>("input")!;
  input.focus();
  return { instance, view: instance.view, box, input };
}

function testEditorCommand(
  id: string,
  keys: readonly string[],
  run: CommandDefinition["run"] = vi.fn(() => true),
  group: CommandDefinition["group"] = "insert",
): CommandDefinition {
  return { id, label: id, group, scope: "editor", keys: keys.map((key) => ({ key })), run };
}

function selectRenderedText(view: EditorView, from = 0, to = 2) {
  const line = view.contentDOM.querySelector(".cm-line")!;
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let text: Text | null = null;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.length >= Math.max(from, to)) { text = node; break; }
  }
  if (!text) throw new Error("expected a text node in the rendered line");
  const range = document.createRange();
  range.setStart(text, Math.min(from, text.data.length));
  range.setEnd(text, Math.min(to, text.data.length));
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function taskStart() {
  const index = doc.indexOf("- [ ] 待办");
  if (index < 0) throw new Error("fixture is missing the task item");
  return index;
}

function stubEditorLayout(options: {
  paddingTop: number | (() => number);
  paddingBottom?: number;
  blockHeight?: number;
  topForLine?: (lineNumber: number) => number;
  lineForHeight?: (view: EditorView, height: number) => number;
  onBlockAt?: () => void;
}) {
  const {
    paddingTop, paddingBottom = 0, blockHeight = 14,
    topForLine = () => 10, lineForHeight, onBlockAt,
  } = options;
  const makeBlock = (view: EditorView, lineNumber: number, fixedTop?: number) => {
    const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines);
    const line = view.state.doc.line(clamped);
    const top = fixedTop ?? topForLine(line.number);
    return { from: line.from, to: line.to, top, bottom: top + blockHeight, height: blockHeight } as never;
  };
  const blockAt = vi
    .spyOn(EditorView.prototype, "lineBlockAt")
    .mockImplementation(function (this: EditorView, pos: number) {
      onBlockAt?.();
      return makeBlock(this, this.state.doc.lineAt(pos).number);
    });
  const blockAtHeight = vi
    .spyOn(EditorView.prototype, "lineBlockAtHeight")
    .mockImplementation(function (this: EditorView, height: number) {
      return lineForHeight ? makeBlock(this, lineForHeight(this, height)) : makeBlock(this, 2, 10);
    });
  const padding = vi
    .spyOn(EditorView.prototype, "documentPadding", "get")
    .mockImplementation(() => ({
      top: typeof paddingTop === "function" ? paddingTop() : paddingTop,
      bottom: paddingBottom,
    }));
  return { makeBlock, blockAt, blockAtHeight, padding };
}

describe("createEditor", () => {
  it("switches between live, immersive and source modes on one view", async () => {
    const instance = mount("live");
    const { view } = instance;
    setCaret(view, doc.indexOf("加粗"));
    await until(() => renderedText(view).includes("**加粗**"), "the revealed bold markers");

    expect(instance.mode).toBe("live");
    expect(renderedText(view)).toContain("**加粗**");

    instance.setMode("immersive");
    await until(() => !renderedText(view).includes("**加粗**"), "the hidden bold markers");

    expect(instance.mode).toBe("immersive");
    expect(instance.view).toBe(view);
    expect(renderedText(view)).not.toContain("**加粗**");
    expect(renderedText(view)).toContain("加粗");

    instance.setMode("source");
    await until(() => renderedText(view).includes("# 标题"), "the source-mode heading");

    expect(instance.mode).toBe("source");
    expect(instance.view).toBe(view);
    expect(renderedText(view)).toContain("**加粗**");
    expect(renderedText(view)).toContain("# 标题");
    expect(view.state.doc.toString()).toBe(doc);
  }, 15000);
});

describe("IME composition", () => {
  it.each(["live", "immersive"] as const)(
    "keeps %s decorations while composing and rebuilds after it ends",
    async (mode) => {
      const instance = await mountWithTask(mode);
      const { view } = instance;
      const box = checkboxes(view)[0]!;
      expect(box).toBeDefined();
      const insertAt = taskStart();

      dispatchComposition(view, "compositionstart");
      expect(view.compositionStarted).toBe(true);

      view.dispatch({
        changes: { from: insertAt, insert: "拼" },
        selection: { anchor: insertAt + 1 },
        userEvent: "input.type.compose",
      });
      await nextFrame();

      expect(checkboxes(view)).toHaveLength(1);
      expect(checkboxes(view)[0]).toBe(box);

      dispatchComposition(view, "compositionend");
      expect(view.compositionStarted).toBe(false);

      view.dispatch({});
      await nextFrame();

      expect(checkboxes(view)).toHaveLength(0);
    },
  );

  it("ignores undo and redo while an IME composition is active", () => {
    const instance = mount("live");
    const { view } = instance;
    view.dispatch({ changes: { from: view.state.doc.length, insert: "!" } });

    dispatchComposition(view, "compositionstart");
    expect(instance.undo()).toBe(false);
    expect(view.state.doc.toString()).toBe(`${doc}!`);
    dispatchComposition(view, "compositionend");

    expect(instance.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);

    dispatchComposition(view, "compositionstart");
    expect(instance.redo()).toBe(false);
    expect(view.state.doc.toString()).toBe(doc);
    dispatchComposition(view, "compositionend");

    expect(instance.redo()).toBe(true);
    expect(view.state.doc.toString()).toBe(`${doc}!`);
  });

  it("reports both ends of a composition even when it changes nothing", () => {
    const onCompositionStart = vi.fn();
    const onCompositionEnd = vi.fn();
    const instance = createEditor({
      parent: mountEditorHost(""),
      doc,
      onCompositionStart,
      onCompositionEnd,
    });
    const { view } = instance;

    dispatchComposition(view, "compositionstart");
    expect(onCompositionStart).toHaveBeenCalledTimes(1);
    expect(onCompositionEnd).not.toHaveBeenCalled();
    dispatchComposition(view, "compositionend");
    expect(onCompositionEnd).toHaveBeenCalledTimes(1);

    dispatchComposition(view, "compositionstart");
    instance.destroy();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionend");
    expect(onCompositionStart).toHaveBeenCalledTimes(2);
    expect(onCompositionEnd).toHaveBeenCalledTimes(1);
  });

  it("rebuilds decorations for ordinary typing", async () => {
    const { view } = await mountWithTask("live");
    expect(checkboxes(view)).toHaveLength(1);

    const insertAt = taskStart();
    view.dispatch({
      changes: { from: insertAt, insert: "拼" },
      selection: { anchor: insertAt + 1 },
      userEvent: "input.type",
    });
    await nextFrame();

    expect(checkboxes(view)).toHaveLength(0);
  });
});

describe("task checkbox", () => {
  it("reuses the widget DOM and toggles the task at its current position", async () => {
    const { view } = await mountWithTask("live");
    const box = checkboxes(view)[0]!;
    const click = () =>
      box.querySelector("input")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    view.dispatch({ changes: { from: 0, insert: "前" }, selection: { anchor: 1 } });
    await nextFrame();

    expect(checkboxes(view)[0]).toBe(box);

    click();
    await nextFrame();
    expect(view.state.doc.toString()).toBe(`前${doc}`.replace("- [ ] 待办", "- [x] 待办"));
    expect(checkboxes(view)[0]).toBe(box);
    expect(checkboxes(view)[0]!.classList.contains("cm-nicole-checkbox-checked")).toBe(true);

    click();
    await nextFrame();
    expect(view.state.doc.toString()).toBe(`前${doc}`);
    expect(checkboxes(view)[0]!.classList.contains("cm-nicole-checkbox-checked")).toBe(false);
  });

  it("maps the selection through an external document replacement", () => {
    const instance = mount();
    const { view } = instance;
    setCaret(view, doc.indexOf("加粗") + 1);

    const next = `新增的前言\n\n${doc}`;
    instance.replaceDocument(next);

    expect(view.state.doc.toString()).toBe(next);
    const mapped = view.state.selection.main.head;
    expect(view.state.sliceDoc(mapped - 1, mapped + 1)).toBe("加粗");
  });

  it("keeps focus on the checkbox when it is toggled", async () => {
    const { view, box, input } = await mountFocusedTask("live");
    expect(document.activeElement).toBe(input);

    input.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await nextFrame();

    expect(view.state.doc.toString()).toContain("- [x] 待办");
    expect(checkboxes(view)[0]).toBe(box);
    expect(box.querySelector("input")).toBe(input);
    expect(input.checked).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it.each(["live", "immersive"] as const)(
    "keeps editing keys away from the document while the checkbox has focus (%s)",
    async (mode) => {
      const { view } = await mountWithTask(mode, "macos");
      const input = checkboxes(view)[0]!.querySelector("input")!;
      setCaret(view, doc.indexOf("加粗"));
      const before = view.state.doc.toString();
      const beforeSelection = view.state.selection.main.toJSON();
      input.focus();

      const blocked: Array<readonly [string, KeyboardEventInit?]> = [
        ["a"], ["Backspace"], ["Delete"], ["Enter"],
        ["ArrowLeft"], ["ArrowRight"], ["ArrowUp"], ["ArrowDown"],
        ["Backspace", { altKey: true }],
        ["A", { shiftKey: true }],
        ...Array.from("abcdefghijklmnopqrstuvwxyz").map((k) => [k, { ctrlKey: true }] as const),
        ["k", { ctrlKey: true, shiftKey: true }],
      ];
      const preventedAtTarget: boolean[] = [];
      const observe = (event: KeyboardEvent) => preventedAtTarget.push(event.defaultPrevented);
      input.addEventListener("keydown", observe);
      try {
        for (const [key, init] of blocked) {
          expect(pressKey(input, key, init).defaultPrevented).toBe(true);
        }
      } finally {
        input.removeEventListener("keydown", observe);
      }
      expect(preventedAtTarget).toEqual(blocked.map(() => true));
      await nextFrame();

      expect(view.state.doc.toString()).toBe(before);
      expect(view.state.selection.main.toJSON()).toEqual(beforeSelection);
      expect(document.activeElement).toBe(input);
    },
  );

  it("lets native keys and menu shortcuts through while the checkbox has focus", async () => {
    const { input } = await mountFocusedTask("live", "macos");
    const allowed: Array<readonly [string, KeyboardEventInit?]> = [
      [" "], ["Tab"], ["Tab", { altKey: true }], ["Escape"],
      ...(["q", "m", "h", "n", ","] as const).map((k) => [k, { metaKey: true }] as const),
    ];
    for (const [key, init] of allowed) {
      expect(pressKey(input, key, init).defaultPrevented).toBe(false);
    }
    expect(document.activeElement).toBe(input);
  });

  it("blocks every modified Space without toggling the task", async () => {
    const { view, input } = await mountFocusedTask("live", "macos");
    const before = view.state.doc.toString();
    const modifiedSpaces: KeyboardEventInit[] = [
      { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { metaKey: true },
      { ctrlKey: true, shiftKey: true }, { altKey: true, shiftKey: true },
      { metaKey: true, shiftKey: true }, { metaKey: true, ctrlKey: true },
    ];
    for (const modifiers of modifiedSpaces) {
      expect(pressKey(input, " ", modifiers).defaultPrevented).toBe(true);
      expect(input.checked).toBe(false);
      expect(document.activeElement).toBe(input);
    }
    await nextFrame();
    expect(view.state.doc.toString()).toBe(before);
  });

  it("does not swallow blocked keys before window-level listeners", async () => {
    const { input } = await mountFocusedTask("live");
    const windowKeydown = vi.fn();
    window.addEventListener("keydown", windowKeydown);
    try {
      expect(pressKey(input, "a").defaultPrevented).toBe(true);
      expect(windowKeydown).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("keydown", windowKeydown);
    }
  });

  it("clears a non-collapsed native selection when the checkbox gains focus", async () => {
    const { view } = await mountWithTask("live");
    const input = checkboxes(view)[0]!.querySelector("input")!;
    const at = doc.indexOf("加粗");
    setSelection(view, at, at + 2);
    const selection = selectRenderedText(view);
    expect(selection.rangeCount).toBe(1);
    expect(selection.isCollapsed).toBe(false);

    input.focus();

    expect(selection.rangeCount).toBe(0);
    expect(view.state.selection.main.from).toBe(at);
    expect(view.state.selection.main.to).toBe(at + 2);
    expect(document.activeElement).toBe(input);

    view.focus();
    expect(document.activeElement).not.toBe(input);
    expect(view.state.selection.main.from).toBe(at);
    expect(view.state.selection.main.to).toBe(at + 2);

    const collapsed = selectRenderedText(view, 1, 1);
    expect(collapsed.rangeCount).toBe(1);
    input.focus();
    expect(collapsed.rangeCount).toBe(0);
  });

  it("clears a non-collapsed native selection on a checkbox focusin", async () => {
    const { view, input } = await mountFocusedTask("live");
    const selection = selectRenderedText(view);
    expect(selection.rangeCount).toBe(1);
    expect(selection.isCollapsed).toBe(false);

    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(selection.rangeCount).toBe(0);
  });

  it("does not clear a native selection when focus returns to the editor", async () => {
    const { view } = await mountFocusedTask("live");
    view.focus();
    expect(view.hasFocus).toBe(true);

    const focus = vi.spyOn(view, "focus");
    const selection = selectRenderedText(view);
    const before = view.state.selection.main.toJSON();
    view.contentDOM.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));

    expect(selection.rangeCount).toBe(1);
    expect(focus).not.toHaveBeenCalled();
    expect(view.state.selection.main.toJSON()).toEqual(before);
  });

  it("repairs focus without changing the editor scroll position", async () => {
    for (const mode of ["live", "immersive"] as const) {
      const instance = await mountWithTask(mode, "macos");
      const { view } = instance;
      const input = checkboxes(view)[0]!.querySelector("input")!;
      view.scrollDOM.scrollTop = 321;
      input.focus();
      expect(view.scrollDOM.scrollTop).toBe(321);

      const focus = vi.spyOn(view, "focus").mockImplementation(() => undefined);
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: view.contentDOM }));
      view.contentDOM.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: input }));

      expect(focus).toHaveBeenCalledOnce();
      expect(view.scrollDOM.scrollTop).toBe(321);
      focus.mockRestore();
      instance.destroy();
    }
  });

  it.each(["live", "immersive"] as const)(
    "returns focus after replaceDocument removes the focused box (%s)",
    async (mode) => {
      const { instance, view, input } = await mountFocusedTask(mode, "macos");
      expect(document.activeElement).toBe(input);

      instance.replaceDocument("只有普通文字\n\n第二段\n");
      await settleTimer();

      expect(document.activeElement).toBe(view.contentDOM);
      expect(view.hasFocus).toBe(true);
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.selection.main.head).toBe(0);
    },
  );

  it("does not steal focus from another control", async () => {
    await mountFocusedTask("live", "macos");
    const outside = document.body.appendChild(document.createElement("input"));
    try {
      outside.focus();
      await settleTimer();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it("returns focus after undo removes the focused box", async () => {
    const instance = await mountWithTask("live", "macos");
    const { view } = instance;
    view.dispatch({ changes: { from: doc.length, insert: "\n- [ ] 新任务\n" } });
    await waitForTaskBoxes(view, 2);
    checkboxes(view)[1]!.querySelector("input")!.focus();

    expect(instance.undo()).toBe(true);
    await settleTimer();

    expect(view.state.doc.toString()).toBe(doc);
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.hasFocus).toBe(true);
  });

  it("recovers a box removed while the window is blurred after it returns", async () => {
    const { instance, view } = await mountFocusedTask("live", "macos");
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);

    instance.replaceDocument("只有普通文字\n\n第二段\n");
    await settleTimer();
    expect(document.activeElement).not.toBe(view.contentDOM);

    hasFocus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    await settleTimer();

    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.hasFocus).toBe(true);
  });

  it("does not take focus back from another control after the box is gone", async () => {
    const { instance } = await mountFocusedTask("live", "macos");
    const outside = document.body.appendChild(document.createElement("input"));
    try {
      instance.replaceDocument("只有普通文字\n\n第二段\n");
      outside.focus();
      await settleTimer();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it("keeps focus on a connected box across ordinary updates", async () => {
    const { instance, view, input } = await mountFocusedTask("live", "macos");
    view.dispatch({ changes: { from: 0, insert: "前" } });
    await settleTimer();

    expect(document.activeElement).toBe(input);
    expect(checkboxes(view)[0]!.querySelector("input")).toBe(input);

    instance.replaceDocument("只有普通文字\n\n第二段\n");
    await settleTimer();

    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.hasFocus).toBe(true);
  });

  it("blocks native editing events while the checkbox has focus", async () => {
    const { view, input } = await mountFocusedTask("live");
    const makeEditEvent = (type: string) =>
      type === "beforeinput"
        ? new InputEvent(type, { bubbles: true, cancelable: true })
        : new Event(type, { bubbles: true, cancelable: true });

    for (const type of ["beforeinput", "paste", "cut"]) {
      const event = makeEditEvent(type);
      const observe = (seen: Event) => expect(seen.defaultPrevented).toBe(true);
      input.addEventListener(type, observe);
      input.dispatchEvent(event);
      input.removeEventListener(type, observe);
      expect(event.defaultPrevented).toBe(true);
    }

    view.focus();
    for (const type of ["beforeinput", "paste", "cut"]) {
      const event = makeEditEvent(type);
      view.contentDOM.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it("does not take focus or the caret on mousedown", async () => {
    const { view } = await mountWithTask("live");
    const box = checkboxes(view)[0]!;
    const input = box.querySelector("input")!;
    const at = doc.indexOf("加粗");
    setCaret(view, at);
    view.focus();

    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    box.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(input);
    expect(view.state.selection.main.head).toBe(at);
  });

  it("only owns keys from the checkbox, not other page inputs", async () => {
    const { view } = mount("live");
    await nextFrame();

    const ordinary = view.contentDOM.appendChild(document.createElement("input"));
    ordinary.focus();
    expect(pressKey(ordinary, "a").defaultPrevented).toBe(false);

    const outside = Object.assign(document.createElement("input"), {
      className: "cm-nicole-checkbox-input",
    });
    document.body.append(outside);
    try {
      outside.focus();
      expect(pressKey(view, "a").defaultPrevented).toBe(false);
    } finally {
      outside.remove();
    }
  });

  it("lets CodeMirror see mouse events but not keyboard events on the widget", async () => {
    let clicks = 0;
    let keyups = 0;
    const { view } = await mountWithTask("live");
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.domEventHandlers({
          click: () => ((clicks += 1), false),
          keyup: () => ((keyups += 1), false),
        }),
      ),
    });
    const box = checkboxes(view)[0]!;
    box.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    box.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA", bubbles: true, cancelable: true }));
    expect(clicks).toBe(1);
    expect(keyups).toBe(0);
  });

  it("does not run an editor keymap binding for Space on the widget", async () => {
    const runSpace = vi.fn(() => true);
    const { input } = await mountFocusedTask("live", undefined, {
      commands: [testEditorCommand("test.space", ["Space"], runSpace)],
    });

    expect(pressKey(input, " ").defaultPrevented).toBe(false);
    expect(runSpace).not.toHaveBeenCalled();
  });

  it("forwards Find from the primary modifier on Windows", async () => {
    const { instance, view, input } = await mountFocusedTask("live", "windows");
    expect(pressKey(input, "f", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(instance.search.snapshot().open).toBe(true);
    expect(view.dom.querySelector(".cm-panel input")).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);

    input.focus();
    expect(pressKey(input, "g", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("forwards Ctrl-H, F3 and Shift-F3 from a focused task box", async () => {
    const { instance, view, input } = await mountFocusedTask("live", "windows");
    expect(pressKey(input, "h", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(instance.search.snapshot()).toMatchObject({ open: true, replaceVisible: true });

    instance.search.close({ restoreFocus: false });
    instance.search.setQuery("待办");
    input.focus();
    expect(pressKey(input, "F3").defaultPrevented).toBe(true);
    expect(view.state.selection.main.from).toBe(doc.indexOf("待办"));
    expect(view.state.selection.main.to).toBe(doc.indexOf("待办") + 2);

    setCaret(view, view.state.doc.length);
    await nextFrame();
    await waitForTaskBoxes(view);
    const previousInput = checkboxes(view)[0]!.querySelector("input")!;
    previousInput.focus();
    expect(pressKey(previousInput, "F3", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(view.state.selection.main.from).toBe(doc.indexOf("待办"));
  });

  it("forwards Select All from the primary modifier on Windows", async () => {
    const { view, input } = await mountFocusedTask("live", "windows");
    setCaret(view, 0);

    expect(pressKey(input, "a", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(doc.length);
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("forwards Meta shortcuts on macOS without handling them twice", async () => {
    const run = vi.fn(() => true);
    const { view, input } = await mountFocusedTask("live", "macos", {
      commands: [testEditorCommand("test.meta", ["Meta-f", "Meta-g", "Meta-a"], run)],
    });

    for (const key of ["f", "g", "a"] as const) {
      input.focus();
      expect(pressKey(input, key, { metaKey: true }).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(view.contentDOM);
    }
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("forwards find-previous with Shift but no other shifted or Alt shortcut", async () => {
    const [runG, runF, runA, runAlt] = [
      vi.fn(() => true), vi.fn(() => true), vi.fn(() => true), vi.fn(() => true),
    ];
    const { view, input } = await mountFocusedTask("live", "macos", {
      commands: [
        testEditorCommand("test.shift-g", ["Meta-Shift-g"], runG),
        testEditorCommand("test.shift-f", ["Meta-Shift-f"], runF),
        testEditorCommand("test.shift-a", ["Meta-Shift-a"], runA),
        testEditorCommand("test.alt-g", ["Meta-Alt-g"], runAlt),
      ],
    });

    expect(pressKey(input, "g", { metaKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(runG).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(view.contentDOM);

    for (const [key, run] of [["f", runF], ["a", runA]] as const) {
      input.focus();
      expect(pressKey(input, key, { metaKey: true, shiftKey: true }).defaultPrevented).toBe(false);
      expect(run).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);
    }

    input.focus();
    expect(pressKey(input, "g", { metaKey: true, altKey: true }).defaultPrevented).toBe(false);
    expect(runAlt).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("uses Ctrl as the primary modifier on Windows and Linux", async () => {
    for (const platform of ["windows", "linux"] as const) {
      const run = vi.fn(() => true);
      const { instance, view, input } = await mountFocusedTask("live", platform, {
        commands: [testEditorCommand("test.primary", ["Ctrl-a"], run)],
      });

      expect(pressKey(input, "a", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(run).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(view.contentDOM);

      const nextInput = checkboxes(view)[0]!.querySelector("input")!;
      nextInput.focus();
      expect(pressKey(nextInput, "g", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(nextInput);
      instance.destroy();
    }
  });

  it("keeps focus on the task box when find-next or find-previous returns false", async () => {
    const runNext = vi.fn(() => false);
    const runPrevious = vi.fn(() => false);
    const instance = mountOn("windows", "live", {
      commands: [
        testEditorCommand("test.closed-find-next", ["F3"], runNext, "app"),
        testEditorCommand("test.closed-find-prev", ["Shift-F3"], runPrevious, "app"),
      ],
    });
    instance.search.destroy();
    await waitForTaskBoxes(instance.view);
    const input = checkboxes(instance.view)[0]!.querySelector("input")!;
    input.focus();

    expect(pressKey(input, "F3").defaultPrevented).toBe(true);
    expect(runNext).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);

    expect(pressKey(input, "F3", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(runPrevious).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(input);
  });

  it("keeps macOS Control shortcuts away from editor commands", async () => {
    const run = vi.fn(() => true);
    const { input } = await mountFocusedTask("live", "macos", {
      commands: [testEditorCommand("test.control", ["Ctrl-a"], run)],
    });

    expect(pressKey(input, "a", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("recovers native Select All while the checkbox has focus", async () => {
    const { view } = await mountFocusedTask("live");
    setCaret(view, 0);

    const direct = new Event("selectstart", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(direct);

    expect(direct.defaultPrevented).toBe(true);
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(doc.length);
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("ignores selectstart outside the page background while the checkbox has focus", async () => {
    const { view, input } = await mountFocusedTask("live");
    setCaret(view, 4);
    const div = document.body.appendChild(document.createElement("div"));
    try {
      const event = new Event("selectstart", { bubbles: true, cancelable: true });
      div.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(view.state.selection.main.to).toBe(4);
      expect(document.activeElement).toBe(input);
    } finally {
      div.remove();
    }
  });

  it("does not turn a body selectstart into Select All after the checkbox lost focus", async () => {
    const { view } = await mountFocusedTask("live");
    setCaret(view, 4);
    view.focus();
    const before = view.state.selection.main.toJSON();

    const menu = new Event("selectstart", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(menu);

    expect(menu.defaultPrevented).toBe(false);
    expect(view.state.selection.main.toJSON()).toEqual(before);
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("removes its checkbox, document and window listeners when destroyed", async () => {
    const { instance } = await mountFocusedTask("live");
    const remove = vi.spyOn(instance.view.contentDOM, "removeEventListener");
    const removeDocument = vi.spyOn(document, "removeEventListener");
    const removeWindow = vi.spyOn(window, "removeEventListener");
    instance.destroy();

    for (const type of ["focusout", "focusin", "keydown", "beforeinput", "paste", "cut"]) {
      expect(remove).toHaveBeenCalledWith(type, expect.any(Function), true);
    }
    expect(removeDocument).toHaveBeenCalledWith("selectstart", expect.any(Function), true);
    expect(removeWindow).toHaveBeenCalledWith("focus", expect.any(Function));
  });
});

describe("preview decorations after a truncated parse", () => {
  it.each(["live", "immersive"] as const)(
    "draws preview decorations when a truncated first parse catches up (%s)",
    async (mode) => {
      const realNow = Date.now;
      let calls = 0;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => {
        calls += 1;
        return calls === 1 ? realNow() : realNow() + calls * 10_000;
      });
      let instance: EditorHandle;
      try {
        instance = mountOn("macos", mode);
      } finally {
        clock.mockRestore();
      }
      const { view } = instance;

      expect(syntaxTreeAvailable(view.state, view.state.doc.length)).toBe(false);
      expect(checkboxes(view)).toHaveLength(0);
      const selection = view.state.selection.toJSON();
      const text = view.state.doc.toString();
      const scrollTop = view.scrollDOM.scrollTop;
      const scrollRequests: boolean[] = [];
      view.dispatch({
        effects: StateEffect.appendConfig.of(
          EditorView.updateListener.of((update) => {
            scrollRequests.push(...update.transactions.map((tr) => tr.scrollIntoView));
          }),
        ),
      });

      await until(() => syntaxTreeAvailable(view.state, view.state.doc.length), "the full syntax tree", 4000);
      await until(() => checkboxes(view).length === 1, "the task checkbox", 4000);

      expect(checkboxes(view)).toHaveLength(1);
      expect(view.contentDOM.querySelector(".cm-nicole-h1")).not.toBeNull();
      expect(renderedText(view)).not.toContain("**加粗**");
      expect(renderedText(view)).toContain("加粗");
      expect(view.state.selection.toJSON()).toEqual(selection);
      expect(view.state.doc.toString()).toBe(text);
      expect(view.scrollDOM.scrollTop).toBe(scrollTop);
      expect(scrollRequests).not.toContain(true);
    },
    15000,
  );
});

describe("background restore state", () => {
  it("restores the selection and undo history into a new view", () => {
    const first = mountEditor({ doc: "one\ntwo\n" });
    first.view.dispatch({ changes: { from: 7, insert: "three\n" }, selection: { anchor: 2, head: 4 } });
    const restore = first.getRestoreState();
    first.destroy();

    expect(restore.selection?.ranges[0]).toEqual({ anchor: 2, head: 4 });
    expect(restore.history).not.toBeNull();

    const restored = mountEditor({ doc: "one\ntwo\nthree\n", restore });
    expect(restored.view.state.selection.main.from).toBe(2);
    expect(restored.view.state.selection.main.to).toBe(4);
    expect(restored.undo()).toBe(true);
    expect(restored.view.state.doc.toString()).toBe("one\ntwo\n");
  });

  it("restores multiple selections", () => {
    const instance = mountEditor({
      doc: "alpha beta gamma",
      restore: {
        selection: { ranges: [{ anchor: 0, head: 5 }, { anchor: 11, head: 16 }], main: 1 },
        history: null,
        scrollTopLine: null,
        scrollTopOffset: null,
      },
    });
    expect(instance.view.state.selection.ranges).toHaveLength(2);
    expect(instance.view.state.selection.main.from).toBe(11);
    expect(instance.view.state.selection.main.to).toBe(16);
  });

  it("clamps a stale selection to the current document", () => {
    const first = mountEditor({ doc: "alpha beta" });
    setSelection(first.view, 8, 10);
    const restore = first.getRestoreState();
    first.destroy();

    const clamped = mountEditor({ doc: "short", restore });
    expect(clamped.view.state.selection.main.from).toBe(5);
    expect(clamped.view.state.selection.main.to).toBe(5);
  });

  it("records and restores the anchor below the document's top padding", async () => {
    const { blockAtHeight } = stubEditorLayout({ paddingTop: 48, paddingBottom: 112 });
    const first = mountEditor({ doc: "one\ntwo\nthree" });
    first.view.scrollDOM.scrollTop = 70;
    const restore = first.getRestoreState();

    expect(blockAtHeight).toHaveBeenCalledWith(23);
    expect(restore.scrollTopLine).toBe(2);
    expect(restore.scrollTopOffset).toBe(12);

    first.destroy();
    const second = mountEditor({
      doc: "one\ntwo\nthree",
      restore: {
        selection: null,
        history: null,
        scrollTopLine: restore.scrollTopLine,
        scrollTopOffset: restore.scrollTopOffset,
      },
    });
    expect(second.view.scrollDOM.scrollTop).toBe(70);
    await nextFrame();
    expect(second.view.scrollDOM.scrollTop).toBe(70);
  });

  it("keeps the top line and its offset when the disk text is reloaded", async () => {
    const layout = stubEditorLayout({
      paddingTop: 48,
      paddingBottom: 112,
      blockHeight: 20,
      topForLine: (n) => (n - 1) * 20,
      lineForHeight: (_v, h) => Math.floor(Math.max(0, h) / 20) + 1,
    });
    const instance = mountEditor({ doc: "a\nb\nc\nd" });
    instance.view.scrollDOM.scrollTop = 100;
    const top = layout.makeBlock(instance.view, 3) as { from: number };
    expect(instance.view.state.doc.lineAt(top.from).text).toBe("c");

    instance.replaceDocument("x\na\nb\nc\nd");
    expect(instance.view.scrollDOM.scrollTop).toBe(120);
    await nextFrame();
    expect(instance.view.scrollDOM.scrollTop).toBe(120);
  });
});

describe("scroll restore correction", () => {
  const restoreLine2 = { selection: null, history: null, scrollTopLine: 2, scrollTopOffset: 12 };

  function trackScrollTop(element: HTMLElement, initial: number) {
    let value = initial;
    let writes = 0;
    Object.defineProperty(element, "scrollTop", {
      configurable: true,
      get: () => value,
      set: (next: number) => { writes += 1; value = next; },
    });
    return {
      get value() { return value; },
      set value(next: number) { value = next; },
      get writes() { return writes; },
    };
  }

  it("keeps correcting after the first measurement reveals the padding", async () => {
    let paddingTop = 0;
    stubEditorLayout({ paddingTop: () => paddingTop });
    const instance = mountEditor({ doc: "one\ntwo\nthree", restore: restoreLine2 });
    expect(instance.view.scrollDOM.scrollTop).toBe(22);

    paddingTop = 48;
    await nextFrame();
    expect(instance.view.scrollDOM.scrollTop).toBe(70);
    await nextFrame();
    expect(instance.view.scrollDOM.scrollTop).toBe(70);
  });

  it("stops correcting after the view is destroyed", async () => {
    let paddingTop = 0;
    let destroyedView = false;
    let readsAfterDestroy = 0;
    stubEditorLayout({
      paddingTop: () => paddingTop,
      onBlockAt: () => { if (destroyedView) readsAfterDestroy += 1; },
    });

    const instance = mountEditor({ doc: "one\ntwo\nthree", restore: restoreLine2 });
    const scroll = trackScrollTop(instance.view.scrollDOM, 22);
    destroyedView = true;
    instance.destroy();
    paddingTop = 48;
    await nextFrame();
    await nextFrame();

    expect(scroll.writes).toBe(0);
    expect(readsAfterDestroy).toBe(0);
  });

  it("lets a newer anchor request supersede the pending correction", async () => {
    let paddingTop = 0;
    let line2Reads = 0;
    stubEditorLayout({
      paddingTop: () => paddingTop,
      topForLine: (n) => (n === 2 ? 10 + 40 * line2Reads++ : 100),
    });

    const instance = mountEditor({ doc: "a\nb\nc", restore: restoreLine2 });
    expect(instance.view.scrollDOM.scrollTop).toBe(22);

    instance.replaceDocument("x\na\nb\nc");
    expect(instance.view.scrollDOM.scrollTop).toBe(112);

    paddingTop = 48;
    const readsBeforeFrames = line2Reads;
    for (let frame = 0; frame < 8; frame += 1) await nextFrame();

    expect(instance.view.scrollDOM.scrollTop).toBe(160);
    expect(line2Reads).toBe(readsBeforeFrames);
  });

  it.each(["wheel", "touchstart", "pointerdown", "keydown"])(
    "stops correcting after a user %s event",
    async (type) => {
      let paddingTop = 0;
      stubEditorLayout({ paddingTop: () => paddingTop });
      const instance = mountEditor({ doc: "one\ntwo\nthree", restore: restoreLine2 });
      const scroll = trackScrollTop(instance.view.scrollDOM, 22);
      instance.view.dom.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      const writesAfterEvent = scroll.writes;
      scroll.value = 1500;
      paddingTop = 48;
      await nextFrame();
      await nextFrame();

      expect(scroll.writes).toBe(writesAfterEvent);
      expect(scroll.value).toBe(1500);
    },
  );

  it("stops correcting when the user edits during it", async () => {
    let paddingTop = 0;
    stubEditorLayout({ paddingTop: () => paddingTop });
    const instance = mountEditor({ doc: "one\ntwo\nthree", restore: restoreLine2 });
    const scroll = trackScrollTop(instance.view.scrollDOM, 22);
    const { view } = instance;
    view.dispatch(view.state.replaceSelection("x"), { userEvent: "input.type" });
    const writesAfterEdit = scroll.writes;
    scroll.value = 500;
    paddingTop = 48;
    await nextFrame();
    await nextFrame();

    expect(scroll.writes).toBe(writesAfterEdit);
    expect(scroll.value).toBe(500);
  });
});

describe("async image insertion lifecycle guards", () => {
  it("refuses new tickets and cleans up existing tickets when readOnly or destroyed", () => {
    const instance = mount("live");
    vi.spyOn(instance.view, "posAtCoords").mockReturnValue(0);

    const earlyTicket = instance.createInsertionTicket(0, 0);
    expect(earlyTicket).not.toBeNull();

    instance.setReadOnly(true);
    expect(instance.createInsertionTicket(0, 0)).toBeNull();

    instance.insertImages(earlyTicket!, ["![](assets/blocked.png)"]);
    expect(instance.view.state.doc.toString()).toBe(doc);

    instance.setReadOnly(false);
    instance.insertImages(earlyTicket!, ["![](assets/blocked.png)"]);
    expect(instance.view.state.doc.toString()).toBe(doc);

    const destroyTicket = instance.createInsertionTicket(0, 0);
    expect(destroyTicket).not.toBeNull();
    instance.destroy();
    expect(instance.createInsertionTicket(0, 0)).toBeNull();
    expect(() => instance.insertImages(destroyTicket!, ["![](assets/after-destroy.png)"])).not.toThrow();
  });

  it("discards IME-queued insertions without throwing or writing if destroyed or set readOnly before microtask flush", async () => {
    const flushInsertionQueue = async () => { await Promise.resolve(); await nextFrame(); };

    const first = mount("live");
    vi.spyOn(first.view, "posAtCoords").mockReturnValue(0);
    dispatchComposition(first.view, "compositionstart");
    const firstTicket = first.createInsertionTicket(0, 0)!;
    first.insertImages(firstTicket, ["![](assets/tab-switch.png)"]);
    dispatchComposition(first.view, "compositionend");
    first.destroy();
    await flushInsertionQueue();

    const second = mount("live");
    vi.spyOn(second.view, "posAtCoords").mockReturnValue(0);
    dispatchComposition(second.view, "compositionstart");
    const microtaskReadOnlyTicket = second.createInsertionTicket(0, 0)!;
    second.insertImages(microtaskReadOnlyTicket, ["![](assets/frozen.png)"]);
    dispatchComposition(second.view, "compositionend");
    second.setReadOnly(true);
    await flushInsertionQueue();
    expect(second.view.state.doc.toString()).toBe(doc);

    second.setReadOnly(false);
    await flushInsertionQueue();
    second.insertImages(microtaskReadOnlyTicket, ["![](assets/frozen.png)"]);
    expect(second.view.state.doc.toString()).toBe(doc);

    dispatchComposition(second.view, "compositionstart");
    const midComposeReadOnlyTicket = second.createInsertionTicket(0, 0)!;
    second.insertImages(midComposeReadOnlyTicket, ["![](assets/mid.png)"]);
    second.setReadOnly(true);
    dispatchComposition(second.view, "compositionend");
    await flushInsertionQueue();
    second.setReadOnly(false);
    await flushInsertionQueue();
    second.insertImages(midComposeReadOnlyTicket, ["![](assets/mid.png)"]);
    expect(second.view.state.doc.toString()).toBe(doc);
  });

  it("blocks task checkbox toggling while readOnly or composing and keeps DOM checked state synchronized", async () => {
    const instance = await mountWithTask("live");
    const { view } = instance;
    const box = checkboxes(view)[0]!;
    const input = box.querySelector<HTMLInputElement>("input")!;
    expect(input.checked).toBe(false);

    instance.setReadOnly(true);
    const readOnlyClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    input.click();
    box.dispatchEvent(readOnlyClick);
    expect(readOnlyClick.defaultPrevented).toBe(true);
    expect(input.checked).toBe(false);
    expect(box.classList.contains("cm-nicole-checkbox-checked")).toBe(false);
    expect(view.state.doc.toString()).toContain("- [ ] 待办");

    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
    expect(input.checked).toBe(false);
    expect(box.classList.contains("cm-nicole-checkbox-checked")).toBe(false);
    expect(view.state.doc.toString()).toContain("- [ ] 待办");

    instance.setReadOnly(false);
    dispatchComposition(view, "compositionstart");
    input.click();
    expect(input.checked).toBe(false);
    expect(view.state.doc.toString()).toContain("- [ ] 待办");

    dispatchComposition(view, "compositionend");
    await Promise.resolve();
    await nextFrame();
    box.click();
    expect(view.state.doc.toString()).toContain("- [x] 待办");
  });

  it("blocks immersive link/image edit popovers while readOnly but preserves modifier-click link opening", () => {
    const onEditLinkImage = vi.fn();
    const onOpenLink = vi.fn();
    const text = "[外链](https://example.com) ![图](assets/a.png)\n";
    const instance = mountEditor({ doc: text, mode: "immersive", onEditLinkImage, onOpenLink });
    instance.setReadOnly(true);

    const clickAt = (clientX: number, metaKey = false) =>
      instance.view.contentDOM.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, clientX, clientY: 10, metaKey }),
      );

    vi.spyOn(instance.view, "posAtCoords").mockReturnValue(2);
    clickAt(10);
    expect(onEditLinkImage).not.toHaveBeenCalled();

    clickAt(10, true);
    expect(onOpenLink).toHaveBeenCalledWith("https://example.com");
    expect(onEditLinkImage).not.toHaveBeenCalled();

    vi.spyOn(instance.view, "posAtCoords").mockReturnValue(text.indexOf("![图]") + 2);
    clickAt(20);
    expect(onEditLinkImage).not.toHaveBeenCalled();
  });

  it("blocks pasteURLAsLink and historyKeymap undoSelection/redoSelection shortcuts while readOnly or composing", async () => {
    const onChange = vi.fn();
    const instance = mountEditor({ doc: "hello", mode: "live", onChange });
    const { view } = instance;
    const dispatchURLPaste = (url: string) => {
      const event = createPasteEvent({ plain: url });
      view.contentDOM.dispatchEvent(event);
      return event;
    };

    setSelection(view, 0, 5);
    instance.setReadOnly(true);
    onChange.mockClear();

    expect(dispatchURLPaste("https://example.com").defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("hello");
    expect(onChange).not.toHaveBeenCalled();

    instance.setReadOnly(false);
    dispatchComposition(view, "compositionstart");
    dispatchURLPaste("https://example.com");
    expect(view.state.doc.toString()).toBe("hello");
    expect(onChange).not.toHaveBeenCalled();
    dispatchComposition(view, "compositionend");
    await Promise.resolve();
    await nextFrame();

    view.dispatch({
      changes: { from: 5, insert: " world" },
      selection: { anchor: 11 },
      userEvent: "input.type",
    });
    expect(view.state.doc.toString()).toBe("hello world");

    instance.setReadOnly(true);
    onChange.mockClear();
    pressKey(view, "u", { ctrlKey: true });
    pressKey(view, "u", { metaKey: true });
    expect(view.state.doc.toString()).toBe("hello world");
    expect(onChange).not.toHaveBeenCalled();

    instance.setReadOnly(false);
    expect(instance.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("hello");

    instance.setReadOnly(true);
    onChange.mockClear();
    pressKey(view, "u", { altKey: true });
    pressKey(view, "u", { ctrlKey: true, shiftKey: true });
    pressKey(view, "u", { metaKey: true, shiftKey: true });
    expect(view.state.doc.toString()).toBe("hello");
    expect(onChange).not.toHaveBeenCalled();

    instance.setReadOnly(false);
    dispatchComposition(view, "compositionstart");
    pressKey(view, "u", { altKey: true });
    expect(view.state.doc.toString()).toBe("hello");
    dispatchComposition(view, "compositionend");
    await Promise.resolve();
    await nextFrame();

    setSelection(view, 0, 5);
    dispatchURLPaste("https://example.com");
    expect(view.state.doc.toString()).toBe("[hello](https://example.com)");
  });
});
