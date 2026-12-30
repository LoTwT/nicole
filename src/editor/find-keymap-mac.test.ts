import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
});

import { getSearchQuery, searchPanelOpen } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";
import { mountEditor, pressKey, setCaret, setSelection, until } from "./test-helpers";

const pressMeta = (
  view: EditorView,
  key: string,
  options: { altKey?: boolean; shiftKey?: boolean; keyCode?: number } = {},
) => pressKey(view, key, { metaKey: true, ...options });

describe("find shortcuts on macOS", () => {
  it("opens Nicole's panel from the registry without a CodeMirror panel", () => {
    const instance = mountEditor({ doc: "one two", mode: "live" });

    expect(pressMeta(instance.view, "f").defaultPrevented).toBe(true);
    expect(instance.search.snapshot()).toMatchObject({ open: true, replaceVisible: false });
    expect(instance.view.dom.querySelector(".cm-panel input")).toBeNull();

    expect(pressMeta(instance.view, "f", { altKey: true }).defaultPrevented).toBe(true);
    expect(instance.search.snapshot().replaceVisible).toBe(true);
  });

  it("ignores F3 on macOS without opening a hidden panel or changing an invalid query", () => {
    const instance = mountEditor({ doc: "foo", mode: "live" });
    setSelection(instance.view, 0, 3);
    instance.search.open(true);
    instance.search.setRegexp(true);
    instance.search.setQuery("(");
    instance.search.setReplacement("x");
    expect(instance.search.snapshot()).toMatchObject({ error: "invalid-regexp", query: "(" });

    expect(pressKey(instance.view, "F3").defaultPrevented).toBe(false);
    expect(instance.search.snapshot()).toMatchObject({
      error: "invalid-regexp", query: "(", current: 0, total: 0,
    });
    expect(getSearchQuery(instance.view.state).search).toBe("(");
    expect(getSearchQuery(instance.view.state).valid).toBe(false);
    expect(searchPanelOpen(instance.view.state)).toBe(false);
    expect(instance.search.replaceAll()).toBe(false);
    expect(instance.view.state.doc.toString()).toBe("foo");
  });

  it("forwards Alt-Mod-F from a task box and restores the box on close", async () => {
    const instance = mountEditor({ doc: "- [ ] 待办\n\n正文\n", mode: "live" });
    setCaret(instance.view, instance.view.state.doc.length);
    await until(
      () => instance.view.contentDOM.querySelector(".cm-nicole-checkbox-input") !== null,
      "the task checkbox",
    );
    const checkbox = instance.view.contentDOM.querySelector<HTMLInputElement>(".cm-nicole-checkbox-input")!;
    checkbox.focus();

    expect(pressMeta(instance.view, "f", { altKey: true }).defaultPrevented).toBe(true);
    expect(instance.search.snapshot()).toMatchObject({ open: true, replaceVisible: true });
    expect(document.activeElement).toBe(instance.view.contentDOM);

    instance.search.close();
    expect(document.activeElement).toBe(checkbox);
  });

  it("keeps Mod-g and Shift-Mod-g navigation", () => {
    const instance = mountEditor({ doc: "o o o", mode: "live" });
    instance.search.open(false);
    instance.search.setQuery("o");
    expect(instance.search.snapshot().current).toBe(0);

    expect(pressMeta(instance.view, "g").defaultPrevented).toBe(true);
    expect(instance.search.snapshot().current).toBe(1);
    const nextFrom = instance.view.state.selection.main.from;

    expect(pressMeta(instance.view, "G", { shiftKey: true, keyCode: 71 }).defaultPrevented).toBe(true);
    expect(instance.view.state.selection.main.from).not.toBe(nextFrom);
    expect(instance.search.snapshot().current).toBe(3);
  });
});
