import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
});

import { defaultKeymap } from "@codemirror/commands";
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";

import type { AppPlatform } from "../app/platform";
import { setCommandKeybindings } from "../commands/keybinding-settings";
import { getCommand } from "../commands/registry";
import { createCommandKeymap } from "./keymap";
import { mountEditorHost, pressKey, setCaret } from "./test-helpers";

const platform: AppPlatform = "macos";
const views: EditorView[] = [];

function mountKeymapView(doc: string, extensions: Extension[], anchor?: number) {
  const view = new EditorView({
    parent: mountEditorHost(""),
    state: EditorState.create({
      doc,
      selection: anchor !== undefined ? { anchor } : undefined,
      extensions,
    }),
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  setCommandKeybindings({});
});

describe("createCommandKeymap", () => {
  it("does not let a formatting shortcut mutate a document frozen for reference updates", () => {
    const view = mountKeymapView("hello", [
      EditorState.readOnly.of(true),
      createCommandKeymap([getCommand("format.italic")!], platform),
    ]);
    pressKey(view, "i", { metaKey: true });
    expect(view.state.doc.toString()).toBe("hello");
  });

  it("does not remove Enter from document editing when file-tree rename is disabled", () => {
    setCommandKeybindings({ "file-tree.rename": "" });
    const view = mountKeymapView(
      "hello",
      [keymap.of(defaultKeymap), createCommandKeymap([getCommand("file-tree.rename")!], platform)],
      5,
    );
    runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Enter", code: "Enter" }), "editor");
    expect(view.state.doc.toString()).toBe("hello\n");
  });

  it("keeps a disabled editor key suppressed when the same key belongs only to the file tree", () => {
    setCommandKeybindings({ "format.italic": "", "file-tree.rename": "Mod-i" });
    const fallback = vi.fn(() => true);
    const view = mountKeymapView("hello", [
      keymap.of([{ key: "Mod-i", run: fallback }]),
      createCommandKeymap([getCommand("format.italic")!, getCommand("file-tree.rename")!], platform),
    ]);
    pressKey(view, "i", { metaKey: true });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("leaves disabled shortcut keys to an active IME composition", () => {
    setCommandKeybindings({ "format.italic": "" });
    const view = mountKeymapView("hello", [
      createCommandKeymap([getCommand("format.italic")!], platform),
    ]);
    vi.spyOn(view, "compositionStarted", "get").mockReturnValue(true);
    const handled = runScopeHandlers(
      view,
      new KeyboardEvent("keydown", { key: "i", code: "KeyI", metaKey: true }),
      "editor",
    );
    expect(handled).toBe(false);
  });

  it("wins over a competing Prec.high binding for the same key", () => {
    const competitor = vi.fn(() => true);
    const view = mountKeymapView("hello", [
      Prec.high(keymap.of([{ key: "Mod-i", run: competitor }])),
      createCommandKeymap([getCommand("format.italic")!], platform),
    ]);
    setCaret(view, 2);

    pressKey(view, "i", { metaKey: true });
    expect(competitor).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe("he**llo");
  });
});
