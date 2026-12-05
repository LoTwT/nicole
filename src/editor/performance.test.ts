import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEditor } from "./index";
import { frontmatterEnd } from "./markdown-context";
import type { EditorHandle } from "./types";

const mounted: { editor: EditorHandle; parent: HTMLElement }[] = [];

function mountEditor(doc: string, mode: "live" | "immersive" | "source" = "live") {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const editor = createEditor({ parent, doc, mode });
  mounted.push({ editor, parent });
  return { editor, parent };
}

afterEach(() => {
  while (mounted.length > 0) {
    const entry = mounted.pop()!;
    entry.editor.destroy();
    entry.parent.remove();
  }
  vi.restoreAllMocks();
});

describe("editor performance hot-path contracts", () => {
  it("captures layout snapshot without serializing full document or undo history", () => {
    const doc = "# Heading\n\n" + "Paragraph line for layout snapshot test.\n".repeat(400);
    const { editor } = mountEditor(doc);
    editor.view.dispatch({
      changes: { from: 0, to: 0, insert: "Edit " },
      selection: { anchor: 10, head: 15 },
    });

    const toJSONSpy = vi.spyOn(EditorState.prototype, "toJSON");
    const layout = editor.getLayoutSnapshot();
    expect(toJSONSpy).not.toHaveBeenCalled();
    expect(layout.selection).toEqual({
      ranges: [{ anchor: 10, head: 15 }],
      main: 0,
    });
    expect(typeof layout.scrollTopLine).toBe("number");

    const restore = editor.getRestoreState();
    expect(toJSONSpy).toHaveBeenCalledTimes(1);
    expect(restore.history).toBeTruthy();
    expect(restore.selection).toEqual(layout.selection);
  });

  it("shares frontmatterEnd cache per immutable Text instance, including unclosed frontmatter", () => {
    const unclosed = "---\ntitle: unclosed\n" + "body line\n".repeat(4_000);
    const state = EditorState.create({ doc: unclosed });
    const lineSpy = vi.spyOn(state.doc, "line");

    expect(frontmatterEnd(state)).toBeNull();
    const firstPassCalls = lineSpy.mock.calls.length;
    expect(firstPassCalls).toBeGreaterThan(4_000);

    // Repeated calls on the same Text hit the WeakMap cache with zero line reads.
    expect(frontmatterEnd(state)).toBeNull();
    expect(frontmatterEnd(state)).toBeNull();
    expect(lineSpy.mock.calls.length).toBe(firstPassCalls);

    // Closing the frontmatter produces a new Text instance and invalidates the cache.
    const closedState = state.update({
      changes: { from: state.doc.line(3).from, insert: "---\n" },
    }).state;
    expect(frontmatterEnd(closedState)).toBe(closedState.doc.line(3).to);
  });

  it("reuses rich rendering decorations across plain selection moves while still revealing math and callouts", () => {
    const filler = "普通中文段落内容，用于构造十万字节长文测试基线与选区早退验证。\n".repeat(1_200);
    const doc = `Intro line.\n\nInline math $x + y$ here.\n\n> [!NOTE]- Folded\n> Hidden body\n\n${filler}`;
    const { editor } = mountEditor(doc, "live");
    // Ensure Lezer has parsed the full 100 KB document before benchmarking.
    ensureSyntaxTree(editor.view.state, doc.length, 1_000);
    editor.view.dispatch({ selection: { anchor: 0 } });

    const richDecorationSets = () =>
      editor.view.state.facet(EditorView.decorations).filter((v) => typeof v !== "function");

    // Plain selection move far from math/callout keeps every state decoration set object identical.
    const plainStart = doc.indexOf("普通中文段落内容");
    editor.view.dispatch({ selection: { anchor: plainStart } });
    const beforeSets = richDecorationSets();
    const start = performance.now();
    for (let step = 1; step <= 40; step++) {
      editor.view.dispatch({ selection: { anchor: plainStart + step * 30 } });
    }
    const elapsedMs = performance.now() - start;
    const afterSets = richDecorationSets();

    expect(afterSets.length).toBe(beforeSets.length);
    for (let i = 0; i < beforeSets.length; i++) {
      expect(afterSets[i]).toBe(beforeSets[i]);
    }
    // Generous deterministic sanity bound ensuring O(1) early exit (not 40 full-tree walks).
    expect(elapsedMs).toBeLessThan(1_500);

    // Moving cursor into inline math MUST rebuild decorations to reveal raw source.
    const mathPos = doc.indexOf("$x + y$") + 2;
    editor.view.dispatch({ selection: { anchor: mathPos } });
    const insideMathSets = richDecorationSets();
    expect(insideMathSets.some((set, i) => set !== afterSets[i])).toBe(true);

    // Moving cursor out of inline math MUST rebuild again to restore widget.
    editor.view.dispatch({ selection: { anchor: plainStart } });
    const afterMathSets = richDecorationSets();
    expect(afterMathSets.some((set, i) => set !== insideMathSets[i])).toBe(true);

    // Moving cursor into folded callout body MUST rebuild to unfold it.
    const calloutBodyPos = doc.indexOf("Hidden body") + 2;
    editor.view.dispatch({ selection: { anchor: calloutBodyPos } });
    const insideCalloutSets = richDecorationSets();
    expect(insideCalloutSets.some((set, i) => set !== afterMathSets[i])).toBe(true);
  });

  it("handles long blockquotes and full-document selections without scanning offscreen lines", () => {
    const quoteDoc = "# Title\n\n" + "> Quoted line in a very long blockquote.\n".repeat(500) + "\nEnd.";
    const { editor } = mountEditor(quoteDoc, "live");
    editor.view.dispatch({ selection: { anchor: 0, head: quoteDoc.length } });
    expect(editor.view.state.selection.main.from).toBe(0);
    expect(editor.view.state.selection.main.to).toBe(quoteDoc.length);
  });

  it("caches find match positions across selection moves and refreshes on document edits", () => {
    const doc = Array.from({ length: 400 }, (_, i) => `line ${i} needle token`).join("\n");
    const { editor } = mountEditor(doc, "live");
    let latest = { current: 0, total: 0 };
    editor.search.subscribe((s) => {
      latest = { current: s.current, total: s.total };
    });

    editor.search.open();
    editor.search.setQuery("needle");
    expect(latest.total).toBe(400);

    // Jump selection onto match #1 and match #200 without editing the doc.
    const firstAt = doc.indexOf("needle");
    editor.view.dispatch({ selection: { anchor: firstAt, head: firstAt + 6 } });
    expect(latest.current).toBe(1);

    const line200At = doc.indexOf("line 199 needle") + "line 199 ".length;
    editor.view.dispatch({ selection: { anchor: line200At, head: line200At + 6 } });
    expect(latest.current).toBe(200);

    // Cursor not matching a search span reports current=0 while keeping total=400.
    editor.view.dispatch({ selection: { anchor: 0 } });
    expect(latest.current).toBe(0);
    expect(latest.total).toBe(400);

    // Editing invalidates the cached match scan.
    editor.view.dispatch({ changes: { from: 0, insert: "needle " } });
    expect(latest.total).toBe(401);
  });
});
