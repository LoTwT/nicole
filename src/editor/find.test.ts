import { describe, expect, it, vi } from "vitest";

import type { AppPlatform } from "../app/platform";
import {
  dispatchComposition, mountEditor, pressKey, setCaret, setSelection, until,
} from "./test-helpers";

const mount = (doc: string, platform: AppPlatform = "macos") =>
  mountEditor({ doc, mode: "live", platform });

describe("find/replace controller", () => {
  it("seeds a one-line selection but leaves a cross-line selection alone", () => {
    const { view, search: controller } = mount("alpha\nbeta\ngamma");

    setSelection(view, 0, 5);
    controller.open(false);
    expect(controller.snapshot()).toMatchObject({
      open: true, replaceVisible: false, query: "alpha", total: 1,
    });

    controller.close();
    expect(controller.snapshot().open).toBe(false);
    setSelection(view, 0, 10);
    controller.open(true);
    expect(controller.snapshot()).toMatchObject({ query: "alpha", replaceVisible: true });
  });

  it("counts and wraps forward and backward, including case sensitivity", () => {
    const { view, search: controller } = mount("foo x foo y FOO");
    controller.open(false);
    controller.setQuery("foo");
    expect(controller.snapshot()).toMatchObject({ current: 0, total: 3, error: null });

    for (const [from, current] of [[0, 1], [6, 2], [12, 3], [0, 1]] as const) {
      controller.next();
      expect(view.state.selection.main.from).toBe(from);
      expect(controller.snapshot().current).toBe(current);
    }

    controller.previous();
    expect(view.state.selection.main.from).toBe(12);
    expect(controller.snapshot().current).toBe(3);

    controller.setCaseSensitive(true);
    expect(controller.snapshot()).toMatchObject({ current: 0, total: 2 });
    controller.next();
    expect(view.state.selection.main.from).toBe(0);
    expect(controller.snapshot().current).toBe(1);
  });

  it("keeps Chinese and emoji offsets aligned with CodeMirror", () => {
    const { view, search: controller } = mount("中文😀中文");
    controller.open(false);
    controller.setQuery("中文");
    expect(controller.snapshot().total).toBe(2);

    controller.next();
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(2);
    controller.next();
    expect(view.state.selection.main.from).toBe(4);
    expect(view.state.selection.main.to).toBe(6);
    controller.next();
    expect(view.state.selection.main.from).toBe(0);

    controller.setQuery("😀");
    expect(controller.snapshot().total).toBe(1);
    controller.next();
    expect(view.state.selection.main.from).toBe(2);
    expect(view.state.selection.main.to).toBe(4);
  });

  it("reports invalid regular expressions without throwing or editing", () => {
    const { view, search: controller } = mount("a+ b");
    controller.open(true);
    controller.setRegexp(true);
    controller.setQuery("(");
    controller.setReplacement("x");

    expect(controller.snapshot()).toMatchObject({ error: "invalid-regexp", current: 0, total: 0 });
    expect(() => controller.next()).not.toThrow();
    expect(() => controller.previous()).not.toThrow();
    expect(controller.replace()).toBe(false);
    expect(controller.replaceAll()).toBe(false);
    expect(view.state.doc.toString()).toBe("a+ b");
    expect(controller.snapshot().error).toBe("invalid-regexp");

    controller.setQuery("");
    expect(controller.snapshot()).toMatchObject({ error: null, current: 0, total: 0 });
    expect(controller.replaceAll()).toBe(false);
    expect(view.state.doc.toString()).toBe("a+ b");
  });

  it("replaces the current match with capture groups and supports undo", () => {
    const instance = mount("a1 b2\na3");
    const controller = instance.search;
    controller.open(true);
    controller.setRegexp(true);
    controller.setQuery("([a-z])(\\d)");
    controller.setReplacement("$2$1");
    expect(controller.snapshot().total).toBe(3);

    setSelection(instance.view, 0, 2);
    expect(controller.replace()).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("1a b2\na3");
    expect(instance.view.state.selection.main.from).toBe(3);
    expect(controller.snapshot()).toMatchObject({ current: 1, total: 2 });

    expect(instance.undo()).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("a1 b2\na3");
  });

  it("counts overlapping string matches consistently with navigation", () => {
    const instance = mount("aaa");
    const controller = instance.search;
    controller.open(false);
    controller.setQuery("aa");
    expect(controller.snapshot()).toMatchObject({ current: 0, total: 2 });

    setCaret(instance.view, 1);
    controller.next();
    expect(instance.view.state.selection.main.from).toBe(1);
    expect(instance.view.state.selection.main.to).toBe(3);
    expect(controller.snapshot()).toMatchObject({ current: 2, total: 2 });
    expect(instance.view.contentDOM.querySelectorAll(".cm-searchMatch-selected").length).toBeGreaterThan(0);

    controller.setReplacement("X");
    expect(controller.replaceAll()).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("Xa");
    expect(instance.undo()).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("aaa");
  });

  it("replaces all matches in one undo step and reports one model change", () => {
    const changes = vi.fn();
    const instance = mountEditor({ doc: "foo 中 foo 😀 foo", mode: "live", onChange: changes });
    const controller = instance.search;
    controller.open(true);
    controller.setQuery("foo");
    controller.setReplacement("bar");
    changes.mockClear();

    expect(controller.replaceAll()).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("bar 中 bar 😀 bar");
    expect(changes).toHaveBeenCalledTimes(1);
    expect(controller.snapshot()).toMatchObject({ current: 0, total: 0 });

    expect(instance.undo()).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("foo 中 foo 😀 foo");
    expect(changes).toHaveBeenCalledTimes(2);

    expect(instance.redo()).toBe(true);
    expect(instance.view.state.doc.toString()).toBe("bar 中 bar 😀 bar");
  });

  it("populates match decorations synchronously on open, query updates, and option toggles", () => {
    const { view, search: controller } = mount("Alpha x alpha y ALPHA");
    setSelection(view, 0, 5);
    controller.open(false);
    expect(view.contentDOM.querySelectorAll(".cm-searchMatch")).toHaveLength(3);
    expect(view.contentDOM.querySelectorAll(".cm-searchMatch-selected")).toHaveLength(1);

    controller.setCaseSensitive(true);
    expect(view.contentDOM.querySelectorAll(".cm-searchMatch")).toHaveLength(1);

    controller.setCaseSensitive(false);
    controller.setRegexp(true);
    controller.setQuery("alpha|y");
    expect(view.contentDOM.querySelectorAll(".cm-searchMatch")).toHaveLength(4);
  });

  it("highlights matches only while open and marks the selected match", async () => {
    const { view, search: controller } = mount("foo x foo");
    controller.open(false);
    controller.setQuery("foo");
    await until(() => view.contentDOM.querySelectorAll(".cm-searchMatch").length === 2, "two search highlights");
    expect(view.contentDOM.querySelectorAll(".cm-searchMatch-selected")).toHaveLength(0);

    controller.next();
    expect(view.contentDOM.querySelectorAll(".cm-searchMatch-selected")).toHaveLength(1);

    controller.close();
    expect(view.contentDOM.querySelectorAll(".cm-searchMatch")).toHaveLength(0);
  });

  it("maps search highlights during composition and rebuilds afterwards", async () => {
    const { view, search: controller } = mount("foo foo");
    controller.open(false);
    controller.setQuery("foo");
    await until(
      () => view.contentDOM.querySelectorAll(".cm-searchMatch").length === 2,
      "two search highlights before composing",
    );
    const before = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-searchMatch")];

    dispatchComposition(view, "compositionstart");
    view.dispatch({
      changes: { from: 0, insert: "foo " },
      selection: { anchor: 4 },
      userEvent: "input.type.compose",
    });
    await until(() => view.contentDOM.querySelectorAll(".cm-searchMatch").length === 2, "the mapped search highlights");
    const during = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-searchMatch")];
    expect(during[0]).toBe(before[0]);
    expect(during[1]).toBe(before[1]);

    dispatchComposition(view, "compositionend");
    view.dispatch({});
    await until(() => view.contentDOM.querySelectorAll(".cm-searchMatch").length === 3, "the rebuilt search highlights");
  });

  it("navigates matches in all three editor modes without changing Markdown", async () => {
    for (const mode of ["live", "immersive", "source"] as const) {
      const instance = mountEditor({ doc: "# 标题\n\n正文标题\n", mode });
      const controller = instance.search;
      controller.open(false);
      controller.setQuery("标题");
      expect(controller.snapshot().total).toBe(2);

      controller.next();
      expect(instance.view.state.selection.main.from).toBe(2);
      expect(instance.view.state.selection.main.to).toBe(4);
      expect(instance.view.state.doc.toString()).toBe("# 标题\n\n正文标题\n");
      await until(
        () => instance.view.contentDOM.querySelectorAll(".cm-searchMatch").length > 0,
        `the ${mode} search highlight`,
      );

      controller.setQuery("#");
      expect(controller.snapshot().total).toBe(1);
      controller.next();
      expect(instance.view.state.selection.main.from).toBe(0);
      expect(instance.view.state.selection.main.to).toBe(1);
      expect(instance.view.state.doc.toString()).toBe("# 标题\n\n正文标题\n");
      instance.destroy();
    }
  });

  it("uses F3 and Shift-F3 on Windows and Ctrl-F for find", () => {
    const instance = mount("foo foo foo", "windows");
    const { view } = instance;
    instance.search.open(false);
    instance.search.setQuery("foo");
    expect(instance.search.snapshot().current).toBe(0);

    expect(pressKey(view, "F3").defaultPrevented).toBe(true);
    expect(instance.search.snapshot().current).toBe(1);

    expect(pressKey(view, "F3", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(instance.search.snapshot().current).toBe(3);

    instance.search.close();
    expect(pressKey(view, "f", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(instance.search.snapshot().open).toBe(true);
  });
});
