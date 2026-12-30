import { describe, expect, it } from "vitest";

import type { EditorHandle } from "./index";
import { mountEditor, setCaret } from "./test-helpers";

const linesOf = (handle: EditorHandle) => [
  ...handle.view.dom.querySelectorAll<HTMLElement>(".cm-line"),
];

describe("frontmatter metadata line styling", () => {
  const closedDoc = [
    "---", "title: 写作指南", "tags:", "  - 写作", "---", "", "# 写作指南",
  ].join("\n");

  it.each(["live", "immersive", "source"] as const)(
    "styles closed frontmatter lines as metadata without hiding source in %s mode",
    (mode) => {
      const lines = linesOf(mountEditor({ doc: closedDoc, mode }));
      expect(lines.length).toBeGreaterThanOrEqual(7);
      expect(lines[0]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
      expect(lines[0]!.classList.contains("cm-nicole-frontmatter-start")).toBe(true);
      expect(lines[1]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
      expect(lines[4]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
      expect(lines[4]!.classList.contains("cm-nicole-frontmatter-end")).toBe(true);
      expect(lines[6]!.classList.contains("cm-nicole-frontmatter")).toBe(false);
      expect(lines[1]!.textContent).toBe("title: 写作指南");
    },
  );

  it("does not style unclosed frontmatter blocks and invalidates cache when closing delimiter is added or removed", () => {
    const handle = mountEditor({ doc: "---\ntitle: 未闭合\n# 正文", mode: "live" });
    for (const line of linesOf(handle)) {
      expect(line.classList.contains("cm-nicole-frontmatter")).toBe(false);
    }

    handle.view.dispatch({ changes: { from: handle.view.state.doc.line(2).to, insert: "\n---" } });
    expect(linesOf(handle)[0]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
    expect(linesOf(handle)[1]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
    expect(linesOf(handle)[2]!.classList.contains("cm-nicole-frontmatter-end")).toBe(true);
    expect(linesOf(handle)[3]!.classList.contains("cm-nicole-frontmatter")).toBe(false);

    const closingLine = handle.view.state.doc.line(3);
    handle.view.dispatch({ changes: { from: closingLine.from - 1, to: closingLine.to } });
    for (const line of linesOf(handle)) {
      expect(line.classList.contains("cm-nicole-frontmatter")).toBe(false);
    }
  });

  it("maps frontmatter line decorations without rescanning during IME composition and rebuilds on composition end", () => {
    const handle = mountEditor({ doc: "---\ntitle: 组合中\n# 正文", mode: "live" });

    Object.defineProperty(handle.view, "composing", { configurable: true, value: true });
    handle.view.dispatch({ changes: { from: handle.view.state.doc.line(2).to, insert: "\n---" } });
    for (const line of linesOf(handle)) {
      expect(line.classList.contains("cm-nicole-frontmatter")).toBe(false);
    }

    Object.defineProperty(handle.view, "composing", { configurable: true, value: false });
    setCaret(handle.view, 0);
    expect(linesOf(handle)[0]!.classList.contains("cm-nicole-frontmatter-start")).toBe(true);
    expect(linesOf(handle)[1]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
    expect(linesOf(handle)[2]!.classList.contains("cm-nicole-frontmatter-end")).toBe(true);
    expect(linesOf(handle)[3]!.classList.contains("cm-nicole-frontmatter")).toBe(false);

    Object.defineProperty(handle.view, "compositionStarted", { configurable: true, value: true });
    handle.view.dispatch({
      changes: { from: handle.view.state.doc.line(2).to, insert: "\nauthor: ni" },
    });
    expect(linesOf(handle)[0]!.classList.contains("cm-nicole-frontmatter-start")).toBe(true);
    expect(linesOf(handle)[3]!.classList.contains("cm-nicole-frontmatter-end")).toBe(true);
    expect(linesOf(handle)[2]!.classList.contains("cm-nicole-frontmatter")).toBe(false);

    Object.defineProperty(handle.view, "compositionStarted", { configurable: true, value: false });
    setCaret(handle.view, 0);
    expect(linesOf(handle)[2]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
    expect(linesOf(handle)[3]!.classList.contains("cm-nicole-frontmatter-end")).toBe(true);
  });
});
