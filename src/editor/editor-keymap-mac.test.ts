import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
});

import { mountEditor, pressKey, setSelection } from "./test-helpers";

const doc = `# 标题

正文有**加粗**和*斜体*，还有[链接](https://example.com)。

> 引用

- [ ] 待办
- 普通项
`;

describe("editor command keymap on macOS", () => {
  it("toggles bold with the Mod-b binding in immersive mode", () => {
    const { view } = mountEditor({ doc, mode: "immersive", platform: "macos" });
    const anchor = doc.indexOf("普通项");
    setSelection(view, anchor, anchor + "普通项".length);
    pressKey(view, "b", { metaKey: true });

    expect(view.state.doc.toString()).toContain("**普通项**");
  });

  it("runs app commands before basicSetup's default keymap", () => {
    const { view } = mountEditor({
      doc,
      platform: "macos",
      commands: [
        {
          id: "test.insert",
          label: "插入 I",
          group: "insert",
          scope: "editor",
          keys: [{ key: "Mod-i" }],
          run: ({ view: v }) => {
            v?.dispatch({ changes: { from: 0, insert: "I" } });
            return true;
          },
        },
      ],
    });

    pressKey(view, "i", { metaKey: true });
    expect(view.state.doc.toString()).toBe(`I${doc}`);
  });

  it("preserves Mod-d and Mod-Shift-l multi-occurrence selection bindings under editorSetup", () => {
    const { view } = mountEditor({ doc: "alpha beta alpha gamma alpha", platform: "macos" });

    setSelection(view, 0, 5);
    pressKey(view, "d", { metaKey: true });
    expect(view.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([[0, 5], [11, 16]]);

    setSelection(view, 0, 5);
    pressKey(view, "L", { metaKey: true, shiftKey: true, keyCode: 76 });
    expect(view.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [0, 5], [11, 16], [23, 28],
    ]);
  });
});
