import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import type { CreateEditorOptions, EditorMode, LinkImageEditorSession } from "./index";
import {
  createMarkdownState,
  dispatchComposition,
  dispatchDomInput,
  mountEditor,
  pressKey,
  setSelection,
  waitMs,
} from "./test-helpers";
import { planWrapInput } from "./wrap";

const multiSelection = EditorState.allowMultipleSelections.of(true);

function stateFor(
  doc: string,
  selection?: EditorSelection | { anchor: number; head: number },
) {
  return createMarkdownState(doc, selection, [multiSelection]);
}

function applyPlan(state: EditorState, character: "*" | "`" | "~" | "[") {
  const plan = planWrapInput(state, character);
  expect(plan).not.toBeNull();
  return state.update({ changes: plan!.changes, selection: plan!.selection }).state;
}

function mountWrap(
  doc = "文字",
  mode: EditorMode = "source",
  selection: EditorSelection | { anchor: number; head?: number } | null = { anchor: 0, head: 2 },
  onEditLinkImage?: CreateEditorOptions["onEditLinkImage"],
) {
  const editor = mountEditor({ doc, mode, platform: "macos", onEditLinkImage });
  if (selection) {
    editor.view.dispatch({
      selection:
        selection instanceof EditorSelection
          ? selection
          : { anchor: selection.anchor, head: selection.head ?? selection.anchor },
    });
  }
  editor.view.focus();
  return editor;
}

function inputHandlerOnly(view: EditorView, character: string): boolean {
  const range = view.state.selection.main;
  return view.state.facet(EditorView.inputHandler).some((handler) =>
    handler(view, range.from, range.to, character, () =>
      view.state.update({
        changes: { from: range.from, to: range.to, insert: character },
        selection: { anchor: range.from + character.length },
      }),
    ),
  );
}

function typeDirect(view: EditorView, character: string): boolean {
  pressKey(view, character, { shiftKey: character === "*" || character === "~" });
  return inputHandlerOnly(view, character);
}

describe("selection wrapping", () => {
  it("wraps a single selection with emphasis and keeps the text selected", () => {
    const next = applyPlan(stateFor("什么样的工具", { anchor: 0, head: 6 }), "*");
    expect(next.doc.toString()).toBe("*什么样的工具*");
    expect(next.selection.main.from).toBe(1);
    expect(next.selection.main.to).toBe(7);
  });

  it("adds a second emphasis layer when * is typed again", () => {
    const first = applyPlan(stateFor("什么样的工具", { anchor: 0, head: 6 }), "*");
    const second = applyPlan(first, "*");
    expect(second.doc.toString()).toBe("**什么样的工具**");
    expect(second.selection.main.from).toBe(2);
    expect(second.selection.main.to).toBe(8);
  });

  it("keeps surrounding spaces outside the markers", () => {
    const next = applyPlan(stateFor(" 文字 ", { anchor: 0, head: 4 }), "*");
    expect(next.doc.toString()).toBe(" *文字* ");
    expect(next.selection.main.from).toBe(2);
    expect(next.selection.main.to).toBe(4);
  });

  it("keeps Unicode edge whitespace outside the markers", () => {
    const next = applyPlan(stateFor("\u3000文字\u3000", { anchor: 0, head: 4 }), "*");
    expect(next.doc.toString()).toBe("\u3000*文字*\u3000");
    expect(next.selection.main.from).toBe(2);
    expect(next.selection.main.to).toBe(4);
  });

  it("wraps with one tilde as strikethrough and ignores a repeat", () => {
    const once = applyPlan(stateFor("已经废弃的写法", { anchor: 0, head: 7 }), "~");
    expect(once.doc.toString()).toBe("~~已经废弃的写法~~");
    const again = planWrapInput(once, "~");
    expect(again?.noop).toBe(true);
    expect(again?.changes.empty).toBe(true);
  });

  it("replaces a multi-line selection instead of wrapping", () => {
    const next = applyPlan(stateFor("第一行\n第二行", { anchor: 0, head: 7 }), "*");
    expect(next.doc.toString()).toBe("*");
  });

  it("replaces selections inside code, inline code, frontmatter and HTML", () => {
    const cases: [string, number, number][] = [
      ["```\n文字\n```\n", 4, 6],
      ["`文字`\n", 1, 3],
      ["---\na: 文字\n---\n", 7, 9],
      ["<div>\n文字\n</div>\n", 6, 8],
    ];
    for (const [doc, from, to] of cases) {
      const next = applyPlan(stateFor(doc, { anchor: from, head: to }), "*");
      expect(next.doc.toString()).toBe(doc.slice(0, from) + "*" + doc.slice(to));
    }
  });

  it("never creates a link from [ inside a code block", () => {
    const next = applyPlan(stateFor("```\n文字\n```\n", { anchor: 4, head: 6 }), "[");
    expect(next.doc.toString()).toBe("```\n[\n```\n");
  });

  it("replaces when any selection crosses a line or contains only whitespace", () => {
    expect(applyPlan(stateFor("ab\ncd", { anchor: 1, head: 4 }), "[").doc.toString()).toBe("a[d");
    expect(applyPlan(stateFor("   ", { anchor: 0, head: 3 }), "*").doc.toString()).toBe("*");
  });

  it("handles a mixed multi-cursor input without pairing brackets", () => {
    const state = stateFor(
      "abcdef",
      EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.cursor(5)]),
    );
    const next = applyPlan(state, "[");
    expect(next.doc.toString()).toBe("[de[f");
    expect(next.selection.ranges.map((range) => range.head)).toEqual([1, 4]);
  });

  it("returns null for an all-empty selection so closeBrackets keeps ownership", () => {
    const state = stateFor("ab", { anchor: 1, head: 1 });
    expect(planWrapInput(state, "[")).toBeNull();
    expect(planWrapInput(state, "*")).toBeNull();
  });

  it("keeps Unicode edge whitespace outside single and batch link drafts", () => {
    const single = planWrapInput(stateFor("\u3000文字\u3000", { anchor: 0, head: 4 }), "[")!;
    expect(single.linkDrafts).toEqual([
      { from: 0, to: 4, text: "文字", leading: "\u3000", trailing: "\u3000" },
    ]);

    const multiState = stateFor(
      "\u3000甲\u3000 \u3000乙\u3000",
      EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)]),
    );
    const batch = planWrapInput(multiState, "[")!;
    expect(batch.linkDrafts.map((draft) => draft.text)).toEqual(["甲", "乙"]);
    expect(batch.linkDrafts.map((draft) => draft.leading)).toEqual(["\u3000", "\u3000"]);
    expect(batch.linkDrafts.map((draft) => draft.trailing)).toEqual(["\u3000", "\u3000"]);
  });

  it("wraps a selection as a link and puts the caret inside the empty URL", () => {
    const next = applyPlan(stateFor("文字", { anchor: 0, head: 2 }), "[");
    expect(next.doc.toString()).toBe("[文字]()");
    expect(next.selection.main.head).toBe(5);
  });
});

describe("direct input integration", () => {
  it("undoes a whole wrapping step and layers two emphasis inputs", () => {
    const editor = mountWrap("文字", "live");
    const { view } = editor;

    expect(typeDirect(view, "*")).toBe(true);
    expect(view.state.doc.toString()).toBe("*文字*");
    editor.undo();
    expect(view.state.doc.toString()).toBe("文字");

    setSelection(view, 0, 2);
    expect(typeDirect(view, "*")).toBe(true);
    expect(typeDirect(view, "*")).toBe(true);
    expect(view.state.doc.toString()).toBe("**文字**");
    editor.undo();
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("wraps when the direct input arrives before its late keydown", async () => {
    const editor = mountWrap();
    const { view } = editor;

    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*文字*");
    expect(view.state.selection.main.from).toBe(1);
    expect(view.state.selection.main.to).toBe(3);

    editor.undo();
    expect(view.state.doc.toString()).toBe("文字");
  });

  it("keeps the beforeinput intent when a 229 keydown arrives before inputHandler", async () => {
    const { view } = mountWrap();
    await dispatchDomInput(view, "*", { betweenKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("does not reuse a beforeinput intent after the selection changes", async () => {
    const { view } = mountWrap();
    view.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "*",
        bubbles: true,
        cancelable: true,
      }),
    );
    setSelection(view, 1, 2);
    expect(inputHandlerOnly(view, "*")).toBe(false);
    expect(view.state.doc.toString()).toBe("文字");
  });

  it("clears a beforeinput intent when the editor loses focus", async () => {
    const { view } = mountWrap();
    view.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "*",
        bubbles: true,
        cancelable: true,
      }),
    );
    view.contentDOM.blur();
    await waitMs(0);

    await dispatchDomInput(view, "*", { beforeInput: false });
    expect(view.state.doc.toString()).toBe("*");
  });

  it.each([
    ["`", "`文字`"],
    ["~", "~~文字~~"],
    ["[", "[文字]()"],
  ] as const)("uses the same late-key boundary for %s", async (character, expected) => {
    const { view } = mountWrap();
    await dispatchDomInput(view, character, { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe(expected);
  });

  it("keeps backtick continuation when the first keydown arrives late", () => {
    const { view } = mountWrap();
    expect(typeDirect(view, "`")).toBe(true);
    expect(view.state.doc.toString()).toBe("`文字`");

    pressKey(view, "`", { keyCode: 229 });

    expect(typeDirect(view, "`")).toBe(true);
    expect(view.state.doc.toString()).toBe("``文字``");
  });

  it("opens the immersive link draft through the late DOM input path", async () => {
    let session: LinkImageEditorSession | null = null;
    const { view } = mountWrap("文字", "immersive", { anchor: 0, head: 2 }, (next) => {
      session = next;
    });

    await dispatchDomInput(view, "[", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("文字");
    expect(session).not.toBeNull();
    expect(session!.fields).toEqual([{ text: "文字", url: "" }]);
    session!.dispose();
  });

  it("keeps an early direct key through the asynchronous DOM input path", async () => {
    const { view } = mountWrap();
    await dispatchDomInput(view, "*", { beforeKeydown: true });
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("does not wrap insertText from a composition", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    await dispatchDomInput(view, "*", { isComposing: false, lateKeydown: "229" });
    dispatchComposition(view, "compositionend");
    expect(view.state.doc.toString()).toBe("*");
  });

  it("keeps a composition tail literal, then accepts the next direct input", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "*");
    dispatchComposition(view, "compositionend", "*");
    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*");

    view.dispatch({
      changes: { from: 0, to: 1, insert: "文字" },
      selection: { anchor: 0, head: 2 },
    });
    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("accepts direct input after a composition result before compositionend", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "*");
    await dispatchDomInput(view, "*", { isComposing: true });
    dispatchComposition(view, "compositionend", "");
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "文字" },
      selection: { anchor: 0, head: 2 },
    });
    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("keeps a preedit input literal when the composition final data differs", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "ab");
    await dispatchDomInput(view, "ab", {
      inputType: "insertCompositionText",
      isComposing: true,
    });
    setSelection(view, 0, 2);
    dispatchComposition(view, "compositionupdate", "*");
    dispatchComposition(view, "compositionend", "*");
    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*");
  });

  it("keeps an unreconciled composition cleanup input literal", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "a");
    await dispatchDomInput(view, "a", {
      inputType: "insertCompositionText",
      isComposing: true,
    });

    dispatchComposition(view, "compositionupdate", "");
    await dispatchDomInput(view, "*", {
      inputType: "insertCompositionText",
      isComposing: true,
      settleMs: 0,
    });
    dispatchComposition(view, "compositionend");
    await waitMs(30);
    expect(view.state.doc.toString()).toBe("*");
  });

  it("accepts direct input after an empty composition end", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "*");
    dispatchComposition(view, "compositionend");
    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("invalidates a pending composition tail when the selection changes", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "*");
    dispatchComposition(view, "compositionend", "*");
    setSelection(view, 0, 1);
    setSelection(view, 0, 2);
    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("keeps a delayed composition source literal after compositionend", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "*");
    view.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertCompositionText",
        data: "*",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    dispatchComposition(view, "compositionend", "*");
    await dispatchDomInput(view, "*", {
      inputType: "insertCompositionText",
      isComposing: true,
      beforeInput: false,
    });
    expect(view.state.doc.toString()).toBe("*");
  });

  it("accepts a fresh direct input after an old key and selection return", async () => {
    const { view } = mountWrap();
    pressKey(view, "*", { shiftKey: true });
    setSelection(view, 0, 1);
    setSelection(view, 0, 2);
    await dispatchDomInput(view, "*", { lateKeydown: "229" });
    expect(view.state.doc.toString()).toBe("*文字*");
  });

  it("does not wrap when compositionend arrives before the late keydown", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    await dispatchDomInput(view, "*", { isComposing: true });
    dispatchComposition(view, "compositionend");
    pressKey(view, "*", { shiftKey: true, keyCode: 229 });
    expect(view.state.doc.toString()).toBe("*");
  });

  it("does not wrap a composition that ends before the DOM input flushes", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    view.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertCompositionText",
        data: "*",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    dispatchComposition(view, "compositionend");
    await dispatchDomInput(view, "*", {
      inputType: "insertCompositionText",
      isComposing: true,
      beforeInput: false,
    });
    expect(view.state.doc.toString()).toBe("*");
  });

  it("keeps a composition tail literal when the DOM changes before compositionend", async () => {
    const { view } = mountWrap();
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "[");
    dispatchDomInput(view, "[", {
      inputType: "insertCompositionText",
      isComposing: true,
      settleMs: 0,
    });
    expect(view.state.doc.toString()).toBe("文字");

    dispatchComposition(view, "compositionend", "[");
    await waitMs(30);
    expect(view.state.doc.toString()).toBe("[");
    expect(view.state.selection.main.from).toBe(1);
    expect(view.state.selection.main.to).toBe(1);
  });

  it("finishes a composition whose result already equals the selected text", async () => {
    const { view } = mountWrap("*", "source", { anchor: 0, head: 1 });
    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "*");
    await dispatchDomInput(view, "*", {
      inputType: "insertCompositionText",
      isComposing: true,
      mutateDom: false,
    });
    dispatchComposition(view, "compositionend", "*");
    await waitMs(60);
    expect(view.compositionStarted).toBe(false);
    expect(view.state.doc.toString()).toBe("*");

    await dispatchDomInput(view, "*", { beforeKeydown: { keyCode: 56 } });
    expect(view.state.doc.toString()).toBe("***");
    expect(view.state.selection.main.from).toBe(1);
    expect(view.state.selection.main.to).toBe(2);
  });

  it.each([false, true])(
    "keeps the next direct after a same-text composition with an external replacement (during=%s)",
    async (updateDuringComposition) => {
      const editor = mountWrap("*\n原文", "source", { anchor: 0, head: 1 });
      const { view } = editor;
      if (!updateDuringComposition) editor.replaceDocument("*\n外部");

      dispatchComposition(view, "compositionstart");
      dispatchComposition(view, "compositionupdate", "*");
      await dispatchDomInput(view, "*", {
        inputType: "insertCompositionText",
        isComposing: true,
        mutateDom: false,
      });
      if (updateDuringComposition) editor.replaceDocument("*\n外部");

      expect(view.compositionStarted).toBe(true);
      expect(view.state.doc.toString()).toBe("*\n外部");
      expect(view.state.selection.main.from).toBe(0);
      expect(view.state.selection.main.to).toBe(1);
      expect(view.contentDOM.querySelector(".cm-line")!.textContent).toBe("*");

      dispatchComposition(view, "compositionend", "*");
      await waitMs(60);
      expect(view.compositionStarted).toBe(false);
      expect(view.state.doc.toString()).toBe("*\n外部");
      expect(view.state.selection.main.to).toBe(1);

      await dispatchDomInput(view, "*", { beforeKeydown: { keyCode: 56 } });
      expect(view.state.doc.toString()).toBe("***\n外部");
      expect(view.state.selection.main.from).toBe(1);
      expect(view.state.selection.main.to).toBe(2);
    },
  );

  it("keeps a late composition tail literal after an external replacement during it", async () => {
    const editor = mountWrap("*\n原文", "source", { anchor: 0, head: 1 });
    const { view } = editor;

    dispatchComposition(view, "compositionstart");
    dispatchComposition(view, "compositionupdate", "*");
    await dispatchDomInput(view, "*", {
      inputType: "insertCompositionText",
      isComposing: true,
      mutateDom: false,
    });
    editor.replaceDocument("*\n外部");

    dispatchComposition(view, "compositionend", "[");
    await waitMs(60);
    expect(view.state.doc.toString()).toBe("*\n外部");

    await dispatchDomInput(view, "[");
    expect(view.state.doc.toString()).toBe("[\n外部");
    expect(view.state.selection.main.from).toBe(1);
    expect(view.state.selection.main.to).toBe(1);
  });

  it.each([
    "insertFromPaste",
    "insertFromDrop",
    "insertReplacementText",
    "insertCompositionText",
  ])("does not wrap %s with an insertText payload", async (inputType) => {
    const { view } = mountWrap();
    await dispatchDomInput(view, "*", { inputType });
    expect(view.state.doc.toString()).toBe("*");
  });

  it("replaces a non-empty selection with a literal bracket, not a pair", () => {
    const { view } = mountWrap("文字", "live");
    expect(typeDirect(view, "(")).toBe(true);
    expect(view.state.doc.toString()).toBe("(");
    expect(view.state.selection.main.head).toBe(1);

    view.dispatch({ changes: { from: 0, to: 1, insert: "文字" } });
    setSelection(view, 2);
    expect(typeDirect(view, "(")).toBe(true);
    expect(view.state.doc.toString()).toBe("文字()");
  });

  it("leaves an all-empty [ to closeBrackets", () => {
    const { view } = mountWrap("", "live", null);
    expect(typeDirect(view, "[")).toBe(true);
    expect(view.state.doc.toString()).toBe("[]");
  });

  it("does not wrap paste or IME input even with a non-empty selection", () => {
    const { view } = mountWrap("文字", "live");
    expect(typeDirect(view, "*")).toBe(true);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "文字" } });
    setSelection(view, 0, 2);

    const range = view.state.selection.main;
    const handled = view.state
      .facet(EditorView.inputHandler)
      .some((handler) => handler(view, range.from, range.to, "*", () => view.state.update({})));
    expect(handled).toBe(false);

    pressKey(view, "`", { keyCode: 229 });
    const ime = view.state
      .facet(EditorView.inputHandler)
      .some((handler) => handler(view, 0, 2, "·", () => view.state.update({})));
    expect(ime).toBe(false);
    expect(view.state.doc.toString()).toBe("文字");
  });

  it("opens an immersive [ draft without touching the document", () => {
    let session: LinkImageEditorSession | null = null;
    const { view } = mountWrap("文字", "immersive", { anchor: 0, head: 2 }, (next) => {
      session = next;
    });
    expect(typeDirect(view, "[")).toBe(true);
    expect(view.state.doc.toString()).toBe("文字");
    expect(session).not.toBeNull();
    expect(session!.kind).toBe("link");
    expect(session!.isNew).toBe(true);
    session!.dispose();
    expect(view.state.doc.toString()).toBe("文字");
  });

  it("layers consecutive backticks and invalidates the continuation after selection changes", () => {
    const { view } = mountWrap("文字", "live");
    expect(typeDirect(view, "`")).toBe(true);
    expect(view.state.doc.toString()).toBe("`文字`");
    expect(typeDirect(view, "`")).toBe(true);
    expect(view.state.doc.toString()).toBe("``文字``");
    expect(view.state.selection.main.from).toBe(2);
    expect(view.state.selection.main.to).toBe(4);

    setSelection(view, 4);
    setSelection(view, 2, 4);
    expect(typeDirect(view, "`")).toBe(true);
    expect(view.state.doc.toString()).toBe("`````");
  });

  it("keeps every immersive multi-selection link draft virtual until one commit", () => {
    let session: LinkImageEditorSession | null = null;
    const multi = EditorSelection.create([
      EditorSelection.range(0, 1),
      EditorSelection.range(2, 3),
    ]);
    const editor = mountWrap("甲 乙", "immersive", multi, (next) => {
      session = next;
    });
    const { view } = editor;
    expect(typeDirect(view, "[")).toBe(true);
    expect(view.state.doc.toString()).toBe("甲 乙");
    expect(session).not.toBeNull();
    expect(session!.fields).toEqual([
      { text: "甲", url: "" },
      { text: "乙", url: "" },
    ]);
    expect(
      session!.complete([
        { text: "甲", url: "a" },
        { text: "乙", url: "b" },
      ]),
    ).toBe(true);
    expect(view.state.doc.toString()).toBe("[甲](a) [乙](b)");
    editor.undo();
    expect(view.state.doc.toString()).toBe("甲 乙");
    expect(session!.valid).toBe(false);
  });

  it("cancels the whole immersive batch when one target changes", () => {
    let session: LinkImageEditorSession | null = null;
    const multi = EditorSelection.create([
      EditorSelection.range(0, 1),
      EditorSelection.range(2, 3),
    ]);
    const { view } = mountWrap("甲 乙", "immersive", multi, (next) => {
      session = next;
    });
    expect(typeDirect(view, "[")).toBe(true);
    const opened = session!;
    view.dispatch({ changes: { from: 0, to: 1, insert: "X" } });
    expect(session).toBeNull();
    expect(opened.valid).toBe(false);
    expect(
      opened.complete([
        { text: "甲", url: "a" },
        { text: "乙", url: "b" },
      ]),
    ).toBe(false);
    expect(view.state.doc.toString()).toBe("X 乙");
  });

  it("replaces a non-direct bracket input literally instead of letting closeBrackets wrap", () => {
    const { view } = mountWrap("文字", "live");
    expect(inputHandlerOnly(view, "[")).toBe(true);
    expect(view.state.doc.toString()).toBe("[");
  });

  it("leaves a literal bracket from real DOM replacement input", async () => {
    const { view } = mountWrap();
    await dispatchDomInput(view, "[", { inputType: "insertReplacementText" });
    expect(view.state.doc.toString()).toBe("[");
  });

  it("turns a live [ into a link with the caret in the URL", () => {
    const { view } = mountWrap("文字", "live");
    expect(typeDirect(view, "[")).toBe(true);
    expect(view.state.doc.toString()).toBe("[文字]()");
    expect(view.state.selection.main.head).toBe(5);
  });
});
