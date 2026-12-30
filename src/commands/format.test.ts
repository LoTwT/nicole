import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
});

import type { EditorView } from "@codemirror/view";
import type { AppPlatform } from "../app/platform";
import {
  dispatchComposition, mountEditor, pressKey, setCaret, setSelection,
} from "../editor/test-helpers";
import { formatToolbarStateFor } from "./format";
import { getCommand, slashCommands } from "./registry";

const platform: AppPlatform = "macos";
const mount = (doc: string) => mountEditor({ doc, platform });
const pressMod = (view: EditorView, key: string, shiftKey = false) =>
  pressKey(view, key, { metaKey: true, shiftKey });

describe("format commands", () => {
  it("toggles bold, italic, strikethrough and inline code", () => {
    const { view } = mount("hello");
    for (const [key, shift, wrapped] of [
      ["b", false, "**hello**"],
      ["i", false, "*hello*"],
      ["x", true, "~~hello~~"],
      ["e", false, "`hello`"],
    ] as const) {
      setSelection(view, 0, 5);
      pressMod(view, key, shift);
      expect(view.state.doc.toString()).toBe(wrapped);
      pressMod(view, key, shift);
      expect(view.state.doc.toString()).toBe("hello");
    }
  });

  it("applies and removes headings with the same shortcut", () => {
    const { view } = mount("标题");
    setCaret(view, 0);
    for (const [key, expected] of [["1", "# 标题"], ["2", "## 标题"]] as const) {
      pressMod(view, key);
      expect(view.state.doc.toString()).toBe(expected);
      pressMod(view, key);
      expect(view.state.doc.toString()).toBe("标题");
    }
  });

  it("toggles list, task and quote prefixes on every selected line", () => {
    const { view } = mount("一\n二");
    setSelection(view, 0, 3);
    for (const [key, expected] of [
      ["7", "1. 一\n2. 二"],
      ["8", "- 一\n- 二"],
      ["9", "- [ ] 一\n- [ ] 二"],
      [".", "> 一\n> 二"],
    ] as const) {
      pressMod(view, key, true);
      expect(view.state.doc.toString()).toBe(expected);
      pressMod(view, key, true);
      expect(view.state.doc.toString()).toBe("一\n二");
    }
  });

  it("wraps and unwraps the current line as a fenced code block", () => {
    const { view } = mount("代码");
    setCaret(view, 2);
    pressMod(view, "c", true);
    expect(view.state.doc.toString()).toBe("```\n代码\n```");
    pressMod(view, "c", true);
    expect(view.state.doc.toString()).toBe("代码");
  });

  it("keeps lines before and after when unwrapping a code block", () => {
    const { view } = mount("a\nhello\nb");
    setCaret(view, 2);
    pressMod(view, "c", true);
    expect(view.state.doc.toString()).toBe("a\n```\nhello\n```\nb");
    pressMod(view, "c", true);
    expect(view.state.doc.toString()).toBe("a\nhello\nb");
  });

  it("unwraps code blocks at document edges without joining lines", () => {
    const start = mount("```\nhello\n```\nb").view;
    setCaret(start, 4);
    pressMod(start, "c", true);
    expect(start.state.doc.toString()).toBe("hello\nb");

    const end = mount("a\n```\nhello\n```").view;
    setCaret(end, 8);
    pressMod(end, "c", true);
    expect(end.state.doc.toString()).toBe("a\nhello");
  });

  it("keeps formatting as its own undo step", () => {
    const editor = mount("");
    const { view } = editor;
    view.dispatch({ changes: { from: 0, insert: "hello" }, selection: { anchor: 5 }, userEvent: "input.type" });

    pressMod(view, "b");
    expect(view.state.doc.toString()).toBe("hello****");

    expect(editor.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("hello");
    expect(editor.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("");
  });

  it("inserts an empty fenced block with room for a language", () => {
    const { view } = mount("");
    pressMod(view, "c", true);
    expect(view.state.doc.toString()).toBe("```\n\n```");
    expect(view.state.selection.main.head).toBe(3);
    pressMod(view, "c", true);
    expect(view.state.doc.toString()).toBe("");
  });

  it("wins over basicSetup's Mod-i binding", () => {
    const { view } = mount("hello");
    setCaret(view, 2);
    pressMod(view, "i");
    expect(view.state.doc.toString()).toBe("he**llo");
  });

  it("does not run formatting while an IME composition is active", () => {
    const { view } = mount("标题");
    setCaret(view, 0);
    dispatchComposition(view, "compositionstart");
    pressMod(view, "1");
    expect(view.state.doc.toString()).toBe("标题");
    dispatchComposition(view, "compositionend");
  });

  it("reads inline, heading, list, quote and code state from the selection", () => {
    const doc = "**粗体** 普通\n\n## 标题\n\n- [ ] 任务\n\n> 引用\n\n```\n代码\n```\n";
    const { view } = mount(doc);

    setCaret(view, doc.indexOf("粗体"));
    let state = formatToolbarStateFor(view.state);
    expect(state.active.has("format.bold")).toBe(true);
    expect(state.paragraph).toBe("format.paragraph");
    expect(state.active.has("format.paragraph")).toBe(false);

    setCaret(view, doc.indexOf("标题"));
    state = formatToolbarStateFor(view.state);
    expect(state.paragraph).toBe("format.heading-2");
    expect(state.active.has("format.heading-2")).toBe(true);
    expect(state.active.has("format.bold")).toBe(false);

    setCaret(view, doc.indexOf("任务"));
    state = formatToolbarStateFor(view.state);
    expect(state.active.has("format.task-list")).toBe(true);
    expect(state.active.has("format.paragraph")).toBe(false);

    for (const [needle, id] of [["引用", "format.quote"], ["代码", "format.code-block"]] as const) {
      setCaret(view, doc.indexOf(needle));
      expect(formatToolbarStateFor(view.state).active.has(id)).toBe(true);
    }
  });

  it("turns headings into body text through the registered body command", () => {
    const { view } = mount("> ## 标题\n\n正文");
    setCaret(view, 4);
    const command = getCommand("format.paragraph")!;
    expect(command.keys).toBeUndefined();
    expect(slashCommands().map((item) => item.id)).not.toContain("format.paragraph");

    expect(command.run({ view, platform })).toBe(true);
    expect(view.state.doc.toString()).toBe("> 标题\n\n正文");
    expect(formatToolbarStateFor(view.state).paragraph).toBe("format.paragraph");
  });

  it("inserts block templates without explicit selection on non-empty lines without RangeError", () => {
    for (const [cmdId, doc, pos, expectedDoc, expectedHead] of [
      ["insert.horizontal-rule", "正文", 2, "正文\n---", "正文\n---".length],
      ["insert.callout", "正文", 1, "正文\n> [!note]\n> ", "正文\n> [!note]\n> ".length],
      ["insert.horizontal-rule", "第一行\n第二行", 1, "第一行\n---\n第二行", "第一行\n---".length],
      ["insert.math", "正文", 2, "正文\n$$\n\n$$", "正文\n$$\n".length],
    ] as const) {
      const { view } = mount(doc);
      setCaret(view, pos);
      expect(getCommand(cmdId)!.run({ view, platform })).toBe(true);
      expect(view.state.doc.toString()).toBe(expectedDoc);
      expect(view.state.selection.main.head).toBe(expectedHead);
    }
  });
});
