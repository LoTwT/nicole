import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createEditor, type EditorHandle, type EditorMode } from "./index";

let host: HTMLElement;
let editor: EditorHandle | null = null;

beforeEach(() => {
  document.body.innerHTML = '<div id="editor-host"></div>';
  host = document.querySelector<HTMLElement>("#editor-host")!;
});

afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.innerHTML = "";
});

function mount(doc: string, mode: EditorMode) {
  editor?.destroy();
  editor = createEditor({ parent: host, doc, mode });
  return editor;
}

describe("frontmatter metadata line styling", () => {
  const closedDoc = [
    "---",
    "title: 写作指南",
    "tags:",
    "  - 写作",
    "---",
    "",
    "# 写作指南",
  ].join("\n");

  for (const mode of ["live", "immersive", "source"] as const) {
    it(`styles closed frontmatter lines as metadata without hiding source in ${mode} mode`, () => {
      const handle = mount(closedDoc, mode);
      const lines = [...handle.view.dom.querySelectorAll<HTMLElement>(".cm-line")];
      expect(lines.length).toBeGreaterThanOrEqual(7);
      expect(lines[0]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
      expect(lines[0]!.classList.contains("cm-nicole-frontmatter-start")).toBe(true);
      expect(lines[1]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
      expect(lines[4]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
      expect(lines[4]!.classList.contains("cm-nicole-frontmatter-end")).toBe(true);
      // Body lines after closing delimiter do not get metadata styling.
      expect(lines[6]!.classList.contains("cm-nicole-frontmatter")).toBe(false);
      // Source text stays completely intact and editable.
      expect(lines[1]!.textContent).toBe("title: 写作指南");
    });
  }

  it("does not style unclosed frontmatter blocks and invalidates cache when closing delimiter is added or removed", () => {
    const unclosedDoc = ["---", "title: 未闭合", "# 正文"].join("\n");
    const handle = mount(unclosedDoc, "live");
    const linesOf = () => [
      ...handle.view.dom.querySelectorAll<HTMLElement>(".cm-line"),
    ];
    for (const line of linesOf()) {
      expect(line.classList.contains("cm-nicole-frontmatter")).toBe(false);
    }

    // Inserting a closing `---` line updates cached boundary and styles lines 1-3.
    const insertAt = handle.view.state.doc.line(2).to;
    handle.view.dispatch({ changes: { from: insertAt, insert: "\n---" } });
    expect(linesOf()[0]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
    expect(linesOf()[1]!.classList.contains("cm-nicole-frontmatter")).toBe(true);
    expect(linesOf()[2]!.classList.contains("cm-nicole-frontmatter-end")).toBe(true);
    expect(linesOf()[3]!.classList.contains("cm-nicole-frontmatter")).toBe(false);

    // Removing the closing `---` clears metadata styling immediately.
    const closingLine = handle.view.state.doc.line(3);
    handle.view.dispatch({
      changes: { from: closingLine.from - 1, to: closingLine.to },
    });
    for (const line of linesOf()) {
      expect(line.classList.contains("cm-nicole-frontmatter")).toBe(false);
    }
  });
});
