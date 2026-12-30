import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandStorage } from "../commands/search";
import { createSnippetCommands } from "../commands/snippets";
import type { CommandDefinition } from "../commands/types";
import type { EditorHandle } from "./index";
import {
  createSlashMenu,
  placeSlashMenu,
  type SlashMenuController,
  type SlashMenuSnapshot,
} from "./slash";
import {
  dispatchComposition, mountEditor, pressKey, setCaret, setSelection, waitMs,
} from "./test-helpers";

let editor: EditorHandle | null = null;
let controller: SlashMenuController | null = null;
let state: SlashMenuSnapshot = null;
let storage: CommandStorage;

const placeholderCommand = (): CommandDefinition => ({
  id: "test.placeholder",
  label: "placeholder",
  group: "insert",
  scope: "editor",
  inSlashMenu: true,
  run: () => true,
});

function fakeStorage(): CommandStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

function mount(
  doc = "",
  loadPinyin = async () => ({ full: (text: string) => text, initials: (text: string) => text }),
  options: {
    commands?: Parameters<typeof createSlashMenu>[0]["commands"];
    onOpen?: () => void;
    onClose?: () => void;
  } = {},
) {
  controller?.destroy();
  editor?.destroy();
  editor = mountEditor({ doc, platform: "macos" });
  controller = createSlashMenu({
    view: editor.view,
    platform: "macos",
    storage,
    onChange: (next) => { state = next; },
    loadPinyin,
    ...options,
  });
  return editor.view;
}

function type(view: EditorView, text: string, compose = false) {
  const range = view.state.selection.main;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert: text },
    selection: { anchor: range.from + text.length },
    userEvent: compose ? "input.type.compose" : "input.type",
  });
}

function slashKey(
  view: EditorView,
  key: string,
  options: { code?: string; composing?: boolean; keyCode?: number } = {},
) {
  pressKey(view, key, {
    code: options.code ?? key,
    isComposing: options.composing ?? false,
    keyCode: options.keyCode ?? (options.composing ? 229 : 0),
  });
}

beforeEach(() => {
  state = null;
  storage = fakeStorage();
});

afterEach(() => {
  controller?.destroy();
  controller = null;
  editor = null;
});

describe("slash trigger", () => {
  it("opens at the line start and after a space", async () => {
    const view = mount();
    type(view, "/");
    expect(state?.trigger).toBe("/");
    expect(state?.query).toBe("");

    controller?.close();
    const second = mount("hello");
    setCaret(second, 5);
    type(second, " ");
    type(second, "/");
    expect(state?.trigger).toBe("/");
    expect(state?.query).toBe("");
    await waitMs();
  });

  it("does not open inside a sentence or when replacing a selection", () => {
    const view = mount("hello");
    setCaret(view, 5);
    type(view, "/");
    expect(state).toBeNull();

    setSelection(view, 0, 6);
    type(view, "/");
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/");
  });

  it("ignores a slash inserted by paste or another programmatic edit", () => {
    const view = mount();
    view.dispatch({ changes: { from: 0, insert: "/" }, selection: { anchor: 1 }, userEvent: "input.paste" });
    expect(state).toBeNull();
  });

  it("opens for the ideographic comma at valid positions only", () => {
    const lineStart = mount("一\n");
    setCaret(lineStart, 2);
    type(lineStart, "、");
    expect(state?.trigger).toBe("、");

    controller?.close();
    const sentence = mount("中文");
    setCaret(sentence, 2);
    type(sentence, "、");
    expect(state).toBeNull();
  });

  it("closes when the cursor leaves the trigger without deleting text", () => {
    const view = mount();
    type(view, "/");
    type(view, "b");
    expect(state?.query).toBe("b");

    setCaret(view, 0);
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/b");
  });

  it("keeps the query when Escape closes the menu", () => {
    const view = mount();
    type(view, "/");
    type(view, "biao");

    slashKey(view, "Escape");
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/biao");
  });

  it("does not trigger inside code, inline code, frontmatter or HTML blocks", () => {
    const cases = [
      { doc: "```\n\n```", position: 4, name: "fenced code" },
      { doc: "    code", position: 4, name: "indented code" },
      { doc: "` code`", position: 2, name: "inline code" },
      { doc: "---\ntitle: x\n---\n\nbody", position: 4, name: "frontmatter" },
      { doc: "<div>\nhello\n</div>\n\nbody", position: 6, name: "HTML block" },
      { doc: "```\n", position: 4, name: "unclosed fenced code" },
      { doc: "```js\nfoo\n", position: 10, name: "unclosed fenced code with info" },
      { doc: "<div> ", position: 6, name: "HTML block at document end" },
      { doc: "    foo ", position: 8, name: "indented code at document end" },
    ];
    for (const item of cases) {
      const view = mount(item.doc);
      setCaret(view, item.position);
      type(view, "/");
      expect(state, item.name).toBeNull();
    }

    for (const doc of ["```\ncode\n```\n", "```\na\n```\n"]) {
      const after = mount(doc);
      setCaret(after, after.state.doc.length);
      type(after, "/");
      expect(state?.trigger).toBe("/");
    }
  });

  it("closes when the query contains whitespace", () => {
    const immediate = mount();
    type(immediate, "/");
    type(immediate, " ");
    expect(state).toBeNull();
    expect(immediate.state.doc.toString()).toBe("/ ");

    controller?.close();
    const view = mount("yes ");
    setCaret(view, 4);
    type(view, "/");
    type(view, "no");
    type(view, " ");
    expect(state).toBeNull();

    slashKey(view, "Enter");
    expect(view.state.doc.toString()).toBe("yes /no \n");
    expect(view.state.doc.toString()).not.toContain("- [ ]");
  });

  it("closes on whitespace even while pinyin loading is pending", async () => {
    let release!: (matcher: { full(text: string): string; initials(text: string): string }) => void;
    const pending = new Promise<{ full(text: string): string; initials(text: string): string }>(
      (resolve) => { release = resolve; },
    );
    const view = mount("", () => pending);

    type(view, "/");
    type(view, " ");

    expect(state).toBeNull();
    release({ full: (text) => text, initials: (text) => text });
    await waitMs();
  });

  it("closes when the cursor moves back into the query", () => {
    const view = mount();
    type(view, "/");
    type(view, "biao");
    setCaret(view, 3);
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/biao");
  });

  it("closes on a non-user document change", () => {
    const view = mount();
    type(view, "/");
    view.dispatch({ changes: { from: 0, insert: "x" } });
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("x/");
  });

  it("closes when the editor loses focus", () => {
    const view = mount();
    type(view, "/");
    view.contentDOM.dispatchEvent(new FocusEvent("blur"));
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/");
  });
});

describe("slash search and execution", () => {
  it("matches pinyin keywords and executes the selected command", async () => {
    const view = mount();
    type(view, "/");
    type(view, "biao");
    await waitMs();

    const index = state?.items.findIndex((item) => item.id === "format.heading-1");
    expect(index).toBeGreaterThanOrEqual(0);
    controller?.execute(index);

    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("# ");
  });

  it("executes with Enter and records the command as recent", async () => {
    const view = mount();
    type(view, "/");
    type(view, "biao");
    await waitMs();
    const index = state?.items.findIndex((item) => item.id === "format.heading-1");
    if (index !== undefined) controller?.highlight(index);

    slashKey(view, "Enter");
    expect(view.state.doc.toString()).toBe("# ");

    type(view, "/");
    expect(state?.items[0]?.id).toBe("format.heading-1");
  });

  it("moves the selection with arrow keys", () => {
    const view = mount();
    type(view, "/");
    expect(state?.selectedIndex).toBe(0);

    slashKey(view, "ArrowDown");
    expect(state?.selectedIndex).toBe(1);
    slashKey(view, "ArrowUp");
    expect(state?.selectedIndex).toBe(0);
  });

  it("resets the selected item when the query changes", () => {
    const view = mount();
    type(view, "/");
    slashKey(view, "ArrowDown");
    expect(state?.selectedIndex).toBe(1);

    type(view, "b");
    expect(state?.selectedIndex).toBe(0);
  });

  it("undoes trigger deletion and command execution in one step", async () => {
    const view = mount();
    type(view, "/");
    type(view, "biao");
    await waitMs();
    controller?.execute(state?.items.findIndex((item) => item.id === "format.heading-1"));
    expect(view.state.doc.toString()).toBe("# ");

    expect(editor?.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("/biao");
    expect(editor?.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("");
  });

  it("adds a lazily loaded template and undoes it as one step", async () => {
    let commands = [placeholderCommand()];
    const onOpen = vi.fn();
    const view = mount("", undefined, { commands: () => commands, onOpen });
    type(view, "/");
    expect(onOpen).toHaveBeenCalledOnce();

    commands = [
      ...commands,
      ...createSnippetCommands([{ id: "snippet:letter.md", label: "letter", body: "Hi{{cursor}}!" }]),
    ];
    controller?.refreshCommands();
    expect(state?.items.some((item) => item.id === "snippet:letter.md")).toBe(true);

    type(view, "letter");
    await waitMs();
    controller?.execute(state?.items.findIndex((item) => item.id === "snippet:letter.md"));

    expect(view.state.doc.toString()).toBe("Hi!");
    expect(view.state.selection.main.head).toBe(2);
    expect(editor?.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("/letter");
    expect(editor?.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("");
  });

  it("refreshes the command list on every open but not during composition", async () => {
    let commands = [placeholderCommand()];
    const onOpen = vi.fn();
    const view = mount("", undefined, { commands: () => commands, onOpen });
    type(view, "/");
    expect(onOpen).toHaveBeenCalledOnce();

    commands = [
      ...commands,
      ...createSnippetCommands([{ id: "snippet:letter.md", label: "letter", body: "Hi" }]),
    ];
    dispatchComposition(view, "compositionstart");
    controller?.setCommandLoading(true);
    controller?.refreshCommands();
    expect(state?.loading).toBe(false);
    expect(state?.items.some((item) => item.id === "snippet:letter.md")).toBe(false);

    dispatchComposition(view, "compositionend");
    await waitMs();
    expect(state?.loading).toBe(true);
    expect(state?.items.some((item) => item.id === "snippet:letter.md")).toBe(true);
    controller?.setCommandLoading(false);

    controller?.close();
    setCaret(view, view.state.doc.length);
    type(view, " ");
    type(view, "/");
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("closes through the full lifecycle after executing a template", async () => {
    const onClose = vi.fn();
    const commands = createSnippetCommands([
      { id: "snippet:letters.md", label: "letters", body: "Hi{{cursor}}!" },
    ]);
    const view = mount("", undefined, { commands: () => commands, onClose });
    type(view, "/");
    type(view, "letters");
    await waitMs();
    const index = state?.items.findIndex((item) => item.id === "snippet:letters.md");
    expect(index).toBeGreaterThanOrEqual(0);

    controller?.execute(index);

    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("Hi!");
    expect(view.state.selection.main.head).toBe(2);
    expect(onClose).toHaveBeenCalledOnce();

    controller?.close();
    controller?.destroy();
    expect(onClose).toHaveBeenCalledOnce();
    expect(editor?.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("/letters");
    expect(editor?.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe("");
  });

  it("destroys an open menu through the close lifecycle once", async () => {
    const onClose = vi.fn();
    const commands = createSnippetCommands([{ id: "snippet:letters.md", label: "letters", body: "Hi" }]);
    const view = mount("", undefined, { commands: () => commands, onClose });
    type(view, "/");
    expect(state).not.toBeNull();

    controller?.destroy();
    expect(state).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();

    controller?.destroy();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps a template-only query open while commands load", async () => {
    let commands = [placeholderCommand()];
    const view = mount("", undefined, { commands: () => commands });
    type(view, "/");
    controller?.setCommandLoading(true);
    type(view, "letter");
    await waitMs();

    expect(state).not.toBeNull();
    expect(state?.loading).toBe(true);
    expect(state?.items).toHaveLength(0);

    commands = [
      ...commands,
      ...createSnippetCommands([{ id: "snippet:letter.md", label: "letter", body: "Hi{{cursor}}!" }]),
    ];
    controller?.setCommandLoading(false);
    const index = state?.items.findIndex((item) => item.id === "snippet:letter.md");
    expect(index).toBeGreaterThanOrEqual(0);
    controller?.execute(index);
    expect(view.state.doc.toString()).toBe("Hi!");
  });

  it("closes after a load with no match and preserves the query", async () => {
    const view = mount("", undefined, { commands: () => [placeholderCommand()] });
    type(view, "/");
    controller?.setCommandLoading(true);
    type(view, "zzz");
    await waitMs();
    expect(state?.loading).toBe(true);

    controller?.setCommandLoading(false);
    controller?.refreshCommands();
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/zzz");
  });

  it("treats Enter as normal input when the loading row has no items", async () => {
    const view = mount("", undefined, { commands: () => [placeholderCommand()] });
    type(view, "/");
    controller?.setCommandLoading(true);
    type(view, "letter");
    await waitMs();
    expect(state?.items).toHaveLength(0);

    slashKey(view, "Enter");
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/letter\n");
  });

  it("closes without a match and keeps typing in the document", async () => {
    const view = mount();
    type(view, "/");
    type(view, "zzz");
    await waitMs();

    expect(state).toBeNull();
    type(view, "a");
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe("/zzza");
  });
});

describe("slash IME handling", () => {
  it("leaves keys to the IME during composition", async () => {
    const view = mount();
    type(view, "、");
    await waitMs();
    dispatchComposition(view, "compositionstart");
    type(view, "b", true);

    const selected = state?.selectedIndex;
    for (const k of ["Enter", "ArrowDown", "Escape"]) {
      slashKey(view, k, { code: "Process", composing: true });
    }

    expect(state).not.toBeNull();
    expect(state?.selectedIndex).toBe(selected);
    expect(view.state.doc.toString()).not.toContain("# ");
    dispatchComposition(view, "compositionend");
  });

  it("keeps a new snapshot hidden while composition input continues", async () => {
    let commands = [placeholderCommand()];
    const view = mount("", undefined, { commands: () => commands });
    type(view, "/");
    controller?.setCommandLoading(true);
    dispatchComposition(view, "compositionstart");
    type(view, "letter", true);
    await waitMs();

    commands = [
      ...commands,
      ...createSnippetCommands([{ id: "snippet:letters.md", label: "letters", body: "Hi" }]),
    ];
    controller?.setCommandLoading(false);
    controller?.refreshCommands();
    expect(state?.items.some((item) => item.id === "snippet:letters.md")).toBe(false);

    type(view, "s", true);
    await waitMs();
    expect(state?.items.some((item) => item.id === "snippet:letters.md")).toBe(false);

    dispatchComposition(view, "compositionend");
    await waitMs();
    expect(state?.items.some((item) => item.id === "snippet:letters.md")).toBe(true);
  });

  it.each([
    ["no match", "zzz", "/zzz"],
    ["whitespace", " ", "/ "],
  ] as const)("waits for composition to end before closing on %s", async (_, input, expected) => {
    const view = mount();
    type(view, "/");
    await waitMs();
    dispatchComposition(view, "compositionstart");
    type(view, input, true);
    expect(state).not.toBeNull();

    dispatchComposition(view, "compositionend");
    await waitMs();
    expect(state).toBeNull();
    expect(view.state.doc.toString()).toBe(expected);
  });

  it("does not execute a keyCode 229 event without compositionstart", () => {
    const view = mount();
    type(view, "/");
    type(view, "b");

    slashKey(view, "Enter", { keyCode: 229 });
    expect(state).not.toBeNull();
    expect(view.state.doc.toString()).not.toContain("# ");
  });
});

describe("slash menu positioning", () => {
  const viewport = { width: 800, height: 600 };
  const menu = { width: 260, height: 200 };

  it("opens below the cursor with the window margin", () => {
    expect(placeSlashMenu({ left: 100, top: 100, bottom: 120 }, menu, viewport))
      .toEqual({ left: 100, top: 124, placement: "below" });
  });

  it("flips above when there is no room below", () => {
    expect(placeSlashMenu({ left: 100, top: 500, bottom: 520 }, menu, viewport))
      .toEqual({ left: 100, top: 296, placement: "above" });
  });

  it("keeps the menu inside the window", () => {
    expect(placeSlashMenu({ left: 700, top: 100, bottom: 120 }, menu, viewport))
      .toEqual({ left: 532, top: 124, placement: "below" });
    expect(placeSlashMenu({ left: 0, top: 10, bottom: 20 }, menu, { width: 200, height: 120 }))
      .toEqual({ left: 8, top: 8, placement: "below" });
  });

  it("exposes live cursor coordinates and notifies geometry subscribers on host resize", () => {
    const observed: { callback: ResizeObserverCallback; target: Element }[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class FakeResizeObserver {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { observed.push({ callback: this.callback, target }); }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    try {
      const view = mount();
      let currentCoords = { left: 120, right: 128, top: 180, bottom: 200 };
      vi.spyOn(view, "coordsAtPos").mockImplementation(() => currentCoords);

      type(view, "/");
      expect(state?.anchor).toEqual({ left: 120, top: 180, bottom: 200 });
      expect(state?.readAnchor?.()).toEqual({ left: 120, top: 180, bottom: 200 });

      const onGeometry = vi.fn();
      const unsubscribe = state?.subscribe?.(onGeometry);

      currentCoords = { left: 160, right: 168, top: 90, bottom: 110 };
      expect(state?.readAnchor?.()).toEqual({ left: 160, top: 90, bottom: 110 });

      const hostEntry = observed.find((entry) => entry.target === view.dom);
      expect(hostEntry).toBeDefined();
      hostEntry?.callback([], {} as ResizeObserver);
      expect(onGeometry).toHaveBeenCalledTimes(1);

      unsubscribe?.();
      hostEntry?.callback([], {} as ResizeObserver);
      expect(onGeometry).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("refuses to open while readOnly and closes or blocks keyboard and click execution on readOnly transition", () => {
    const view = mount();
    editor!.setReadOnly(true);
    type(view, "/");
    expect(state).toBeNull();

    editor!.setReadOnly(false);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" }, selection: { anchor: 0 } });
    type(view, "/");
    expect(state).not.toBeNull();

    editor!.setReadOnly(true);
    expect(state).toBeNull();
    controller?.execute(0);
    slashKey(view, "Enter");
    expect(view.state.doc.toString()).toBe("/");
  });
});
