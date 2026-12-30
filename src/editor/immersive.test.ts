import { undo, undoDepth } from "@codemirror/commands";
import { syntaxTreeAvailable } from "@codemirror/language";
import { EditorSelection, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";

import type { CreateEditorOptions, EditorHandle, EditorMode } from "./index";
import {
  dispatchComposition, mountEditor, pressKey, setCaret, setSelection, until, waitMs,
} from "./test-helpers";

const doc = `# 一级标题

> 引用内容

- 无序列内容

1. 有序内容

- [ ] 任务内容
- [x] 完成任务

正文内容
`;

const lines = {
  heading: { text: "# 一级标题", start: 2 },
  quote: { text: "> 引用内容", start: 2 },
  bullet: { text: "- 无序列内容", start: 2 },
  ordered: { text: "1. 有序内容", start: 0 },
  task: { text: "- [ ] 任务内容", start: 6 },
} as const;

const lineEntries = Object.entries(lines) as [
  keyof typeof lines,
  (typeof lines)[keyof typeof lines],
][];

function mount(
  mode: EditorMode = "immersive",
  text = doc,
  options: Partial<Omit<CreateEditorOptions, "parent">> = {},
) {
  return mountEditor({ doc: text, mode, ...options });
}

function lineOf(editor: EditorHandle, text: string, source = doc) {
  const index = source.indexOf(text);
  if (index < 0) throw new Error(`fixture is missing ${text}`);
  return editor.view.state.doc.lineAt(index);
}

function longDocumentForTest(linesCount: number) {
  let text = "# 大文档\n\n";
  for (let index = 0; index < linesCount; index++) {
    text += `第${index}段正文内容，用来拉长文档。\n\n`;
  }
  return text + "- 恢复列表\n";
}

describe("immersive mode line-start boundaries", () => {
  for (const [name, line] of lineEntries) {
    it(`keeps a line-start selection after the ${name} marker`, () => {
      const editor = mount();
      const target = lineOf(editor, line.text);
      setCaret(editor.view, target.from);
      expect(editor.view.state.selection.main.head).toBe(target.from + line.start);
    });

    it(`keeps Home after the ${name} marker`, () => {
      const editor = mount();
      const target = lineOf(editor, line.text);
      setCaret(editor.view, target.to);
      pressKey(editor.view, "Home");
      expect(editor.view.state.selection.main.head).toBe(target.from + line.start);
    });
  }

  it("moves left from the first visible character to the previous line end", () => {
    const editor = mount();
    const bullet = lineOf(editor, lines.bullet.text);
    setCaret(editor.view, bullet.from + lines.bullet.start);
    pressKey(editor.view, "ArrowLeft");
    expect(editor.view.state.selection.main.head).toBe(bullet.from - 1);
  });

  it("stays put when left is pressed on the first document line", () => {
    const editor = mount();
    const heading = lineOf(editor, lines.heading.text);
    setCaret(editor.view, heading.from + lines.heading.start);
    pressKey(editor.view, "ArrowLeft");
    expect(editor.view.state.selection.main.head).toBe(heading.from + lines.heading.start);
  });

  it("collapses a non-empty selection to its left edge with left arrow", () => {
    const editor = mount();
    const bullet = lineOf(editor, lines.bullet.text);
    setSelection(editor.view, bullet.to, bullet.from + 4);
    pressKey(editor.view, "ArrowLeft");
    expect(editor.view.state.selection.main.empty).toBe(true);
    expect(editor.view.state.selection.main.head).toBe(bullet.from + 4);
  });

  it("moves every empty cursor out of a block with left arrow", () => {
    const { view } = mount("immersive", "上一行\n\n- 无序列内容\n- 第二项\n");
    const first = view.state.doc.line(3);
    const second = view.state.doc.line(4);
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(first.from + 2),
        EditorSelection.cursor(second.from + 2),
      ]),
    });

    pressKey(view, "ArrowLeft");
    expect(view.state.selection.ranges.map((r) => r.head)).toEqual([first.from - 1, second.from - 1]);
  });

  it("keeps the standard left arrow on indented lines without markers", () => {
    const { view } = mount("immersive", "    缩进正文\n");
    setCaret(view, 6);
    pressKey(view, "ArrowLeft");
    expect(view.state.selection.main.head).toBe(5);
  });

  it("skips a tab after a list marker", () => {
    const { view } = mount("immersive", "-\t项目\n");
    setCaret(view, 0);
    expect(view.state.selection.main.head).toBe(2);
  });

  it("skips spaces and a tab after a list marker", () => {
    const { view } = mount("immersive", "- \t项目\n");
    setCaret(view, 0);
    expect(view.state.selection.main.head).toBe(3);
  });

  it("does not clamp tab-indented code blocks", () => {
    const { view } = mount("immersive", "\t- 项目\n");
    setCaret(view, 0);
    expect(view.state.selection.main.head).toBe(0);
  });

  it("handles nested quote and list markers", () => {
    const { view } = mount("immersive", "> - 引用列表\n");
    setCaret(view, 0);
    expect(view.state.selection.main.head).toBe(4);
  });

  it("handles an indented nested list", () => {
    const { view } = mount("immersive", "  - 项目\n");
    setCaret(view, 0);
    expect(view.state.selection.main.head).toBe(4);
  });

  it("does not treat plain or code lines as blocks", () => {
    const { view } = mount("immersive", "-abc\n#标题\n    code\n```\n- 代码\n```\n");
    for (const line of [1, 2, 3, 5]) {
      const target = view.state.doc.line(line);
      setCaret(view, target.from);
      expect(view.state.selection.main.head).toBe(target.from);
    }
  });

  it("leaves Shift selection unchanged", () => {
    const editor = mount();
    const contentStart = lineOf(editor, lines.bullet.text).from + lines.bullet.start;
    setCaret(editor.view, contentStart);
    pressKey(editor.view, "ArrowLeft", { shiftKey: true });
    expect(editor.view.state.selection.main.anchor).toBe(contentStart);
    expect(editor.view.state.selection.main.head).toBe(contentStart - 1);
  });

  it("ignores invalid selections that arrive during composition", () => {
    const editor = mount();
    const bullet = lineOf(editor, lines.bullet.text);
    dispatchComposition(editor.view, "compositionstart");
    setCaret(editor.view, bullet.from);
    expect(editor.view.state.selection.main.head).toBe(bullet.from);
    dispatchComposition(editor.view, "compositionend");
  });

  it("does not correct selections during IME composition", () => {
    const editor = mount("live");
    const heading = lineOf(editor, lines.heading.text);
    setCaret(editor.view, heading.from);
    dispatchComposition(editor.view, "compositionstart");
    editor.setMode("immersive");
    expect(editor.view.state.selection.main.head).toBe(heading.from);
    dispatchComposition(editor.view, "compositionend");
  });

  it("corrects a selection after a document change creates a block", async () => {
    const { view } = mount("immersive", "text\n");
    setCaret(view, 0);
    expect(view.state.selection.main.head).toBe(0);

    view.dispatch({ changes: { from: 0, insert: "- " } });
    await until(() => view.state.selection.main.head === 2, "the corrected selection");
    expect(view.state.selection.main.head).toBe(2);
  });

  it("normalizes the selection when immersive mode is entered", () => {
    const editor = mount("live");
    const heading = lineOf(editor, lines.heading.text);
    setCaret(editor.view, heading.from);
    editor.setMode("immersive");
    expect(editor.view.state.selection.main.head).toBe(heading.from + lines.heading.start);
  });

  it("normalizes a restored selection when the editor is created", () => {
    const editor = mountEditor({
      doc,
      mode: "immersive",
      restore: {
        selection: { ranges: [{ anchor: 0 }], main: 0 },
        history: null,
        scrollTopLine: null,
        scrollTopOffset: null,
      },
    });
    const heading = lineOf(editor, lines.heading.text);
    expect(editor.view.state.selection.main.head).toBe(heading.from + lines.heading.start);
  });

  it.each(["live", "source"] as const)("does not clamp line starts in %s mode", (mode) => {
    const editor = mount(mode);
    const heading = lineOf(editor, lines.heading.text);
    setCaret(editor.view, heading.from);
    expect(editor.view.state.selection.main.head).toBe(heading.from);
  });
});

describe("immersive mode Enter at the first visible character", () => {
  it.each(lineEntries)("inserts an empty line above the %s block", (_, line) => {
    const { view } = mount("immersive", `${line.text}\n`);
    setCaret(view, view.state.doc.line(1).from + line.start);
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe(`\n${line.text}\n`);
    expect(view.state.selection.main.head).toBe(line.start + 1);
  });

  it.each([
    ["ordered task", "1. [ ] 甲\n", 0],
    ["indented heading", "  # 甲\n", 4],
    ["indented quote", "  > 甲\n", 4],
  ] as const)("inserts an empty line above an %s first line", (_, text, start) => {
    const { view } = mount("immersive", text);
    setCaret(view, view.state.doc.line(1).from + start);
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe(`\n${text}`);
  });

  it("inserts an empty line above a non-first block", () => {
    const { view } = mount("immersive", "上一段\n\n- 无序列内容\n");
    const target = view.state.doc.line(3);
    setCaret(view, target.from);
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe("上一段\n\n\n- 无序列内容\n");
    expect(view.state.selection.main.head).toBe(target.from + lines.bullet.start + 1);
  });

  it("inserts an empty line above a nested block", () => {
    const { view } = mount("immersive", "> - 引用列表\n");
    setCaret(view, 0);
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe("\n> - 引用列表\n");
    expect(view.state.selection.main.head).toBe(5);
  });

  it.each([
    ["heading", "# ", "# \n\n"],
    ["quote", "> ", ">\n> \n"],
    ["bullet", "- ", "\n"],
    ["ordered", "1. ", "\n1. \n"],
    ["task", "- [ ] ", "\n"],
  ] as const)("keeps Enter unchanged on an empty %s block", (_, empty, expected) => {
    const { view } = mount("immersive", `${empty}\n`);
    setCaret(view, view.state.doc.line(1).from);
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe(expected);
  });

  it("keeps Enter unchanged in the middle of a block", () => {
    const first = mount("immersive", "# 标题文本\n");
    setCaret(first.view, first.view.state.doc.line(1).from + 4);
    pressKey(first.view, "Enter");
    const immersive = first.view.state.doc.toString();
    first.destroy();

    const second = mount("live", "# 标题文本\n");
    setCaret(second.view, second.view.state.doc.line(1).from + 4);
    pressKey(second.view, "Enter");
    expect(immersive).toBe(second.view.state.doc.toString());
  });

  it.each([
    ["heading", "一级标题"],
    ["quote", "引用内容"],
    ["bullet", "无序列内容"],
    ["task", "任务内容"],
  ] as const)("keeps Backspace deleting the whole %s marker", (name, expected) => {
    const editor = mount();
    const line = lines[name];
    const target = lineOf(editor, line.text);
    setCaret(editor.view, target.from + line.start);
    pressKey(editor.view, "Backspace");
    expect(editor.view.state.doc.line(target.number).text).toBe(expected);
  });
});

describe("immersive mode long-document corrections", () => {
  it("corrects a restored selection after the syntax tree reaches it", async () => {
    const text = longDocumentForTest(900);
    const offset = text.lastIndexOf("- 恢复列表");
    const editor = mountEditor({
      doc: text,
      mode: "immersive",
      restore: {
        selection: { ranges: [{ anchor: offset }], main: 0 },
        history: null,
        scrollTopLine: null,
        scrollTopOffset: null,
      },
    });
    const target = editor.view.state.doc.lineAt(offset);
    await until(() => editor.view.state.selection.main.head === target.from + 2, "the corrected selection");
    expect(editor.view.state.selection.main.head).toBe(target.from + 2);
  });

  it("corrects a far programmatic selection", async () => {
    const text = longDocumentForTest(900);
    const offset = text.lastIndexOf("- 恢复列表");
    const { view } = mount("immersive", text);
    const target = view.state.doc.lineAt(offset);
    setCaret(view, offset);
    await until(() => view.state.selection.main.head === target.from + 2, "the corrected selection");
    expect(view.state.selection.main.head).toBe(target.from + 2);
  });

  it("corrects a far selection in a 1.5 MB document", async () => {
    const text = longDocumentForTest(55000);
    const offset = text.lastIndexOf("- 恢复列表");
    const { view } = mount("immersive", text);
    const target = view.state.doc.lineAt(offset);
    setCaret(view, offset);
    await until(() => view.state.selection.main.head === target.from + 2, "the corrected selection", 10000);
    expect(view.state.selection.main.head).toBe(target.from + 2);
  }, 15000);

  it("keeps the scroll position and does not request scrolling for a fix", async () => {
    const { view } = mount("immersive", `# 标题\n\n${"正文\n".repeat(80)}`);
    view.scrollDOM.scrollTop = 120;
    const transactions: boolean[] = [];
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => {
          if (u.selectionSet) transactions.push(...u.transactions.map((tr) => tr.scrollIntoView));
        }),
      ),
    });
    setCaret(view, view.state.doc.line(1).from);

    await until(() => view.state.selection.main.head === 2, "the corrected selection");
    expect(view.scrollDOM.scrollTop).toBe(120);
    expect(transactions).not.toContain(true);
  });

  it("preserves a vertical movement goal column through a list line", () => {
    const { view } = mount("immersive", "0123456789\n- 无序列内容abcd\nxyz\n");
    const first = view.state.doc.line(1);
    const list = view.state.doc.line(2);
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(first.from + 1, 0, undefined, 1)]) });
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(list.from, 0, undefined, 1)]) });

    expect(view.state.selection.main.head).toBe(list.from + 2);
    expect(view.state.selection.main.goalColumn).toBe(1);
  });
});

describe("immersive mode second-round regressions", () => {
  it("requests scrolling and keeps one undo step per Enter above a block", () => {
    const { view } = mount("immersive", "前一段\n\n# 标题文本\n");
    setCaret(view, view.state.doc.line(3).from + 2);
    const scrollRequests: boolean[] = [];
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => {
          if (u.docChanged) scrollRequests.push(...u.transactions.map((tr) => tr.scrollIntoView));
        }),
      ),
    });

    pressKey(view, "Enter");
    pressKey(view, "Enter");

    expect(scrollRequests).toEqual([true, true]);
    const afterTwo = view.state.doc.toString();
    undo(view);
    expect(view.state.doc.toString()).toBe("前一段\n\n\n# 标题文本\n");
    undo(view);
    expect(view.state.doc.toString()).toBe("前一段\n\n# 标题文本\n");
    expect(afterTwo).toBe("前一段\n\n\n\n# 标题文本\n");
  });

  it("does not run the custom Enter during composition", () => {
    const { view } = mount("immersive", "# 标题文本\n");
    setCaret(view, 2);
    dispatchComposition(view, "compositionstart");
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe("# \n标题文本\n");
    dispatchComposition(view, "compositionend");
  });

  it("leaves multi-cursor Enter to the editor", () => {
    const { view } = mount("immersive", "# 甲\n# 乙\n");
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(view.state.doc.line(1).from + 2),
        EditorSelection.cursor(view.state.doc.line(2).from + 2),
      ]),
    });
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe("# \n甲\n# \n乙\n");
  });

  it.each([{ ctrlKey: true }, { altKey: true }])(
    "moves group-left from a boundary with modifier %o",
    (modifiers) => {
      const { view } = mount("immersive", "上一段\n\n- 文本\n");
      setCaret(view, view.state.doc.line(3).from + 2);
      pressKey(view, "ArrowLeft", modifiers);
      expect(view.state.selection.main.head).toBe(0);
    },
  );

  it("collapses a non-empty selection to its left edge with Alt-ArrowLeft", async () => {
    const { view } = mount("immersive", "上一段\n\n- 文本\n");
    await until(() => syntaxTreeAvailable(view.state, view.state.doc.length), "the syntax tree to cover the list");
    const target = view.state.doc.line(3);
    setSelection(view, target.to, target.from + 2);

    pressKey(view, "ArrowLeft", { altKey: true });
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.selection.main.head).toBe(target.from + 2);
  });

  it.each([
    ["Shift-Enter", "Enter", { shiftKey: true }, undefined],
    ["Ctrl-O", "o", { ctrlKey: true }, "macos" as const],
  ] as const)("inserts a blank line above a block with %s at the boundary", (_, key, eventInit, platform) => {
    const { view } = mount("immersive", "上一段\n\n- 文本\n", { platform });
    const target = view.state.doc.line(3);
    setCaret(view, target.from + 2);

    pressKey(view, key, eventInit);
    expect(view.state.doc.toString()).toBe("上一段\n\n\n- 文本\n");
    expect(view.state.selection.main.head).toBe(target.from + 3);
  });

  for (const mode of ["live", "source"] as const) {
    it(`keeps the ${mode} Shift-Enter behavior`, () => {
      const { view } = mount(mode, "# 标题文本\n");
      setCaret(view, view.state.doc.line(1).from + 2);
      const event = pressKey(view, "Enter", { shiftKey: true });
      expect(view.state.doc.toString()).toBe("# \n标题文本\n");
      expect(event.defaultPrevented).toBe(true);
    });

    it(`does not capture Ctrl-O in ${mode} mode`, () => {
      const { view } = mount(mode, "# 标题文本\n", { platform: "macos" });
      setCaret(view, view.state.doc.line(1).from + 2);
      const seen: string[] = [];
      const onKey = (e: KeyboardEvent) => seen.push(e.key);
      window.addEventListener("keydown", onKey);
      const event = pressKey(view, "o", { ctrlKey: true });
      window.removeEventListener("keydown", onKey);

      expect(view.state.doc.toString()).toBe("# 标题文本\n");
      expect(seen).toContain("o");
      expect(event.defaultPrevented).toBe(false);
    });
  }

  it.each(["linux", "windows"] as const)("leaves Ctrl-O to the application on %s", (platform) => {
    const { view } = mount("immersive", "# 标题文本\n", { platform });
    setCaret(view, view.state.doc.line(1).from + 2);
    const seen: string[] = [];
    const onKey = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener("keydown", onKey);
    const event = pressKey(view, "o", { ctrlKey: true });
    window.removeEventListener("keydown", onKey);

    expect(view.state.doc.toString()).toBe("# 标题文本\n");
    expect(seen).toContain("o");
    expect(event.defaultPrevented).toBe(false);
  });

  it("prevents the native default when the capture handler inserts a line", () => {
    const { view } = mount("immersive", "上一段\n\n- 文本\n");
    setCaret(view, view.state.doc.line(3).from + 2);
    const event = pressKey(view, "Enter", { shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("上一段\n\n\n- 文本\n");
  });

  it.each([
    ["Shift-Enter", "Enter", { shiftKey: true }, undefined],
    ["Ctrl-O", "o", { ctrlKey: true }, "macos" as const],
  ] as const)("keeps checkbox focus authoritative for %s", (_, key, eventInit, platform) => {
    const { view } = mount("immersive", "- [ ] 文本\n\n正文\n", { platform });
    const checkbox = view.contentDOM.querySelector<HTMLInputElement>("input.cm-nicole-checkbox-input");
    if (!checkbox) throw new Error("checkbox was not rendered");
    setCaret(view, view.state.doc.line(1).from + 6);
    checkbox.focus();

    pressKey(view, key, eventInit);
    expect(view.state.doc.toString()).toBe("- [ ] 文本\n\n正文\n");
    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it.each(["()", "[]", "{}", '""', "''"])("deletes a matching %s pair with Backspace", (pair) => {
    const { view } = mount("immersive", `前${pair}后\n`);
    setCaret(view, 2);
    pressKey(view, "Backspace");
    expect(view.state.doc.toString()).toBe("前后\n");
    expect(view.state.selection.main.head).toBe(1);
  });

  it.each([
    ["an indented continuation list item", "- 甲\n  - 乙\n", 2, 4, "- 甲\n  乙\n"],
    ["a loose continuation list item", "- 甲\n\n- 乙\n", 3, 2, "- 甲\n\n  乙\n"],
    ["a list inside a continuation quote", "> 甲\n> - 乙\n", 2, 4, "> 甲\n> 乙\n"],
  ] as const)("uses baseline Backspace deletion on %s", (_, text, lineNumber, offset, expected) => {
    const { view } = mount("immersive", text);
    setCaret(view, view.state.doc.line(lineNumber).from + offset);
    pressKey(view, "Backspace");
    expect(view.state.doc.toString()).toBe(expected);
  });

  it("keeps syntax-left motion for a mid-line Alt-ArrowLeft on Linux", () => {
    const { view } = mount(
      "immersive",
      "前缀 **粗体** 中间 [链接](http://a.b) 后缀 `code` 尾巴 foo(bar, baz)\n",
      { platform: "linux" },
    );
    setCaret(view, view.state.doc.line(1).to);
    for (let index = 0; index < 5; index++) pressKey(view, "ArrowLeft", { altKey: true });
    expect(view.state.selection.main.head).toBe(17);
  });

  it.each([
    ["a continuation quote line", "> 甲\n> 乙\n", 2, 2, "> 甲\n>\n> 乙\n"],
    ["a continuation list item", "- 甲\n- 乙\n", 2, 2, "- 甲\n-\n- 乙\n"],
    ["a nested list inside a quote", "> 甲\n> - 乙\n", 2, 4, "> 甲\n> -\n> - 乙\n"],
    ["a nested list inside a list", "- 甲\n  - 乙\n", 2, 4, "- 甲\n  -\n  - 乙\n"],
  ] as const)("keeps the baseline Enter behavior on %s", (_, text, lineNumber, offset, expected) => {
    const { view } = mount("immersive", text);
    setCaret(view, view.state.doc.line(lineNumber).from + offset);
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe(expected);
  });

  it("places the native caret after inserting above a block", () => {
    const { view } = mount("immersive", "# 标题文本\n");
    const target = view.state.doc.line(1);
    setCaret(view, target.from + 2);
    const collapse = vi.fn();
    vi.spyOn(document, "getSelection").mockReturnValue({ collapse } as unknown as Selection);

    pressKey(view, "Enter");

    const expected = view.domAtPos(target.from + 3);
    expect(collapse).toHaveBeenCalledTimes(1);
    expect(collapse).toHaveBeenCalledWith(expected.node, expected.offset);
  });

  it("requests scrolling when left leaves a block boundary", () => {
    const { view } = mount("immersive", "上一段\n\n- 文本\n");
    setCaret(view, view.state.doc.line(3).from + 2);
    const requests: boolean[] = [];
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => {
          if (u.selectionSet) requests.push(...u.transactions.map((tr) => tr.scrollIntoView));
        }),
      ),
    });

    pressKey(view, "ArrowLeft");
    expect(requests).toContain(true);
  });

  it("keeps an ordered task marker hidden at the line start", () => {
    const { view } = mount("immersive", "1. [ ] 甲\n");
    setCaret(view, view.state.doc.line(1).from);
    expect(view.state.selection.main.head).toBe(7);
  });

  it("deletes an ordered task marker as one unit with Backspace", () => {
    const { view } = mount("immersive", "1. [ ] 甲\n");
    setCaret(view, 7);
    pressKey(view, "Backspace");
    expect(view.state.doc.toString()).toBe("甲\n");
  });

  it.each(["* 文本", "+ 文本", "12. 文本"])("recognizes the %s prefix", (text) => {
    const { view } = mount("immersive", `${text}\n`);
    setCaret(view, view.state.doc.line(1).from);
    expect(view.state.selection.main.head).toBe(/^\d/.test(text) ? 0 : 2);
    pressKey(view, "Enter");
    expect(view.state.doc.toString()).toBe(`\n${text}\n`);
  });

  const unparsedDoc = longDocumentForTest(15000);

  function expectParseTimerCleared(stop: (editor: EditorHandle) => void) {
    const offset = unparsedDoc.lastIndexOf("- 恢复列表");
    const editor = mount("immersive", unparsedDoc);
    const setTimer = vi.spyOn(window, "setTimeout");
    setCaret(editor.view, offset);
    const parseTimers = setTimer.mock.calls.flatMap((call, i) =>
      call[1] === 0 ? [setTimer.mock.results[i]?.value as number] : [],
    );
    const clearTimer = vi.spyOn(window, "clearTimeout");

    stop(editor);

    expect(parseTimers.length).toBeGreaterThan(0);
    expect(clearTimer.mock.calls.some(([timer]) => parseTimers.includes(timer as number))).toBe(true);
  }

  it("schedules a restored selection on creation in an unparsed document", async () => {
    const offset = unparsedDoc.lastIndexOf("- 恢复列表");
    const editor = mountEditor({
      doc: unparsedDoc,
      mode: "immersive",
      restore: {
        selection: { ranges: [{ anchor: offset }], main: 0 },
        history: null,
        scrollTopLine: null,
        scrollTopOffset: null,
      },
    });
    const target = editor.view.state.doc.lineAt(offset);
    expect(editor.view.state.selection.main.head).toBe(offset);

    await until(() => editor.view.state.selection.main.head === target.from + 2, "the corrected selection", 10000);
    expect(editor.view.state.selection.main.head).toBe(target.from + 2);
  }, 15000);

  it("waits for composition before applying a far selection correction", async () => {
    const offset = unparsedDoc.lastIndexOf("- 恢复列表");
    const { view } = mount("immersive", unparsedDoc);
    const target = view.state.doc.lineAt(offset);
    setCaret(view, offset);
    dispatchComposition(view, "compositionstart");

    await waitMs(100);
    expect(view.state.selection.main.head).toBe(offset);

    dispatchComposition(view, "compositionend");
    await until(() => view.state.selection.main.head === target.from + 2, "the corrected selection", 10000);
    expect(view.state.selection.main.head).toBe(target.from + 2);
  }, 15000);

  it("clears a pending parse timer when switching modes", () => {
    expectParseTimerCleared((editor) => editor.setMode("live"));
  });

  it("clears a pending parse timer when destroyed", () => {
    expectParseTimerCleared((editor) => editor.destroy());
  });

  it("does not scroll, change the document or add history while correcting", async () => {
    const offset = unparsedDoc.lastIndexOf("- 恢复列表");
    const { view } = mount("immersive", unparsedDoc);
    const target = view.state.doc.lineAt(offset);
    const changed: boolean[] = [];
    const scrolled: boolean[] = [];
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((u) => {
          if (u.docChanged) changed.push(true);
          scrolled.push(...u.transactions.map((tr) => tr.scrollIntoView));
        }),
      ),
    });
    setCaret(view, offset);
    view.scrollDOM.scrollTop = 17;
    const undoBefore = undoDepth(view.state);

    await until(() => view.state.selection.main.head === target.from + 2, "the corrected selection", 10000);

    expect(changed).toEqual([]);
    expect(scrolled).not.toContain(true);
    expect(view.scrollDOM.scrollTop).toBe(17);
    expect(undoDepth(view.state)).toBe(undoBefore);
  }, 15000);

  it("does not block the event loop while correcting a far selection", async () => {
    const text = longDocumentForTest(220000);
    const offset = text.lastIndexOf("- 恢复列表");
    const { view } = mount("immersive", text);
    const started = performance.now();

    setCaret(view, offset);
    await waitMs(0);

    expect(performance.now() - started).toBeLessThan(400);
  }, 15000);

  it("does not dispatch boundary insertions or deletions when view.state.readOnly is true", () => {
    const initial = "上一段\n\n- 文本\n";
    const editor = mount("immersive", initial, { platform: "macos" });
    const { view } = editor;
    setCaret(view, view.state.doc.line(3).from + 2);
    editor.setReadOnly(true);

    expect(pressKey(view, "Enter", { shiftKey: true }).defaultPrevented).toBe(false);
    expect(pressKey(view, "o", { ctrlKey: true }).defaultPrevented).toBe(false);
    pressKey(view, "Enter");
    pressKey(view, "Backspace");
    pressKey(view, "h", { ctrlKey: true });
    pressKey(view, "Backspace", { altKey: true });

    expect(view.state.doc.toString()).toBe(initial);
  });
});
