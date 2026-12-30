import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", {
    value: "MacIntel",
    configurable: true,
  });
});

import type { EditorView } from "@codemirror/view";
import { mountEditor, pressKey, setCaret } from "./test-helpers";

const doc = `# 一级标题

> 引用内容

- 无序列内容

1. 有序内容

- [ ] 任务内容

正文内容
`;

const lines = [
  { text: "# 一级标题", contentStart: 2 },
  { text: "> 引用内容", contentStart: 2 },
  { text: "- 无序列内容", contentStart: 2 },
  { text: "1. 有序内容", contentStart: 0 },
  { text: "- [ ] 任务内容", contentStart: 6 },
] as const;

function mountMac(text = doc, platform?: "macos") {
  return mountEditor({ doc: text, mode: "immersive", ...(platform ? { platform } : {}) }).view;
}

function cmdArrowLeft(view: EditorView) {
  pressKey(view, "ArrowLeft", { metaKey: true });
}

describe("immersive mode on macOS", () => {
  it.each(lines)("clamps Cmd-ArrowLeft before the $text marker", ({ text, contentStart }) => {
    const view = mountMac();
    const target = view.state.doc.lineAt(doc.indexOf(text));
    setCaret(view, target.to);

    cmdArrowLeft(view);

    expect(view.state.selection.main.head).toBe(target.from + contentStart);
  });

  it("moves Ctrl-B past a hidden bullet at the boundary", () => {
    const view = mountMac("上一段\n\n- 无序列内容\n");
    const target = view.state.doc.line(3);
    setCaret(view, target.from);

    pressKey(view, "b", { code: "b", ctrlKey: true });

    expect(view.state.selection.main.head).toBe(target.from - 1);
  });

  it("moves Alt-ArrowLeft past the whole block at the boundary", () => {
    const view = mountMac("上一段\n\n- 无序列内容\n");
    setCaret(view, view.state.doc.line(3).from);

    pressKey(view, "ArrowLeft", { altKey: true });

    expect(view.state.selection.main.head).toBe(0);
  });

  it("makes Ctrl-H delete the whole marker like Backspace", () => {
    const view = mountMac("- 无序列内容\n");

    pressKey(view, "h", { ctrlKey: true });

    expect(view.state.doc.line(1).text).toBe("无序列内容");
    expect(view.state.selection.main.head).toBe(0);
  });

  it("merges the previous line on Alt-Backspace at the boundary", () => {
    const view = mountMac("上一行\n1. 有序文本\n");
    setCaret(view, view.state.doc.line(2).from);

    pressKey(view, "Backspace", { altKey: true });

    expect(view.state.doc.toString()).toBe("上一行1. 有序文本\n");
    expect(view.state.selection.main.head).toBe(3);
  });

  it("keeps syntax-left motion for a mid-line Ctrl-ArrowLeft", () => {
    const view = mountMac(
      "前缀 **粗体** 中间 [链接](http://a.b) 后缀 `code` 尾巴 foo(bar, baz)\n",
      "macos",
    );
    setCaret(view, view.state.doc.line(1).to);

    for (let index = 0; index < 5; index++) {
      pressKey(view, "ArrowLeft", { ctrlKey: true });
    }

    expect(view.state.selection.main.head).toBe(17);
  });

  it("keeps Cmd-ArrowLeft inside the line at the boundary", () => {
    const view = mountMac();
    const target = view.state.doc.lineAt(doc.indexOf("- 无序列内容"));
    setCaret(view, target.from + 2);

    cmdArrowLeft(view);

    expect(view.state.selection.main.head).toBe(target.from + 2);
  });

  it("moves Ctrl-ArrowLeft past the block at the boundary", () => {
    const view = mountMac("上一段\n\n- 无序列内容\n");
    setCaret(view, view.state.doc.line(3).from + 2);

    pressKey(view, "ArrowLeft", { ctrlKey: true });

    expect(view.state.selection.main.head).toBe(0);
  });

  it.each([
    ["Shift-Enter", "Enter", { shiftKey: true }],
    ["Ctrl-O", "o", { ctrlKey: true }],
  ] as const)("keeps the block intact with %s after Cmd-ArrowLeft", (_, key, eventInit) => {
    const view = mountMac("前一段\n\n- 无序文本\n", "macos");
    setCaret(view, view.state.doc.line(3).to);
    cmdArrowLeft(view);

    pressKey(view, key, eventInit);

    expect(view.state.doc.toString()).toBe("前一段\n\n\n- 无序文本\n");
  });

  it.each([
    ["an indented continuation list item", "- 甲\n  - 乙\n", 2, 4, "- 甲\n  -乙\n"],
    ["a loose continuation list item", "- 甲\n\n- 乙\n", 3, 2, "- 甲\n\n-乙\n"],
    ["a list inside a continuation quote", "> 甲\n> - 乙\n", 2, 4, "> 甲\n> -乙\n"],
  ] as const)("uses baseline Ctrl-H deletion on %s", (_, text, lineNumber, offset, expected) => {
    const view = mountMac(text, "macos");
    setCaret(view, view.state.doc.line(lineNumber).from + offset);

    pressKey(view, "h", { ctrlKey: true });

    expect(view.state.doc.toString()).toBe(expected);
  });

  it("leaves Alt-Backspace unchanged on the first document line", () => {
    const view = mountMac("- 文本\n");
    setCaret(view, 2);
    const dispatch = vi.spyOn(view, "dispatch");

    pressKey(view, "Backspace", { altKey: true });

    expect(dispatch).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe("- 文本\n");
    expect(view.state.selection.main.head).toBe(2);
  });

  it("merges the previous line on Alt-Backspace at a hidden boundary", () => {
    const view = mountMac("上一行\n\n- 文本\n");
    const target = view.state.doc.line(3);
    setCaret(view, target.from + 2);

    pressKey(view, "Backspace", { altKey: true });

    expect(view.state.doc.toString()).toBe("上一行\n- 文本\n");
    expect(view.state.selection.main.head).toBe(target.from + 1);
  });

  it("deletes an ordered task marker as one unit with Ctrl-H", () => {
    const view = mountMac("1. [ ] 甲\n");
    setCaret(view, 7);

    pressKey(view, "h", { ctrlKey: true });

    expect(view.state.doc.toString()).toBe("甲\n");
  });
});
