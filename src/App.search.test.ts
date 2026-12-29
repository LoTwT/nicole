import { nextTick } from "vue";
import { searchLineFromPart } from "./app/workspace-search";
import { describe, expect, it, vi } from "vitest";

import {
  appSetupState,
  appState,
  button,
  deferred,
  EditorView,
  editorView,
  entry,
  findPanel,
  folder,
  lastSearch,
  linkImageDialog,
  mocks,
  mountApp,
  mountAppWithApi,
  mountWithSettings,
  openFile,
  openFolder,
  openPath,
  outlinePanel,
  outlineToggle,
  paletteInput,
  paletteOffers,
  paletteOptions,
  pressAppShortcut,
  pressMod,
  pressPaletteShortcut,
  replaceEditorText,
  searchInput,
  searchLine,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  slashMenuElement,
  tabElements,
  tabNamed,
  treeRow,
  typeIntoEditor,
  typeLinkImageField,
  typePalette,
  typeSearch,
  typeSlashAtEnd,
  withViewportWidth,
} from "./test-app-harness";

setupAppTestHarness();

describe("workspace search", () => {
  it("opens from the sidebar, yields the tree on Escape, and restores focus", async () => {
    await mountApp();
    await openFile();
    const searchButton = [
      ...appState.host.querySelectorAll<HTMLButtonElement>("aside button"),
    ].find((item) =>
      item.getAttribute("aria-label")?.startsWith("搜索工作区"),
    );
    expect(searchButton).toBeDefined();
    expect(searchButton!.disabled).toBe(false);
    searchButton!.click();
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    expect(appState.host.querySelector('[data-tree-path="a.md"]')).toBeNull();
    expect(document.activeElement).toBe(searchInput());

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    searchInput().dispatchEvent(escape);
    await settle();
    expect(escape.defaultPrevented).toBe(true);
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
    expect(appState.host.querySelector('[data-tree-path="a.md"]')).not.toBeNull();
    expect(editorView().hasFocus).toBe(true);
  });

  it("requires a workspace and ignores a single-file tab", async () => {
    await mountAppWithApi();
    const withoutWorkspace = pressAppShortcut("f", true);
    await settle();
    expect(withoutWorkspace.defaultPrevented).toBe(true);
    expect(appState.searchSessions).toHaveLength(0);
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();

    await appState.exposedApp!.value.openSingleFile("/tmp/single.md", "single.md");
    await settle();
    const single = pressAppShortcut("f", true);
    await settle();
    expect(single.defaultPrevented).toBe(true);
    expect(appState.searchSessions).toHaveLength(0);
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();

    await openFolder();
    const withWorkspace = pressAppShortcut("f", true);
    await settle();
    expect(withWorkspace.defaultPrevented).toBe(true);
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    expect(appState.searchSessions).toHaveLength(0);
  });

  it("opens from the command palette", async () => {
    await mountApp();
    await openFolder();
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("全文搜索")).toBe(true);
    typePalette("quanwen");
    await vi.waitFor(() =>
      expect(paletteOptions()[0]?.textContent ?? "").toContain("全文搜索"),
    );
    paletteInput().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    expect(document.activeElement).toBe(searchInput());
  });

  it("streams results and opens the matching UTF-16 range centered", async () => {
    await mountApp();
    await openFile("a.md", "中文😀foo\r\nnext\r\n");
    pressAppShortcut("f", true);
    await settle();
    typeSearch("foo");
    await settle();
    expect(lastSearch().request).toEqual({
      generation: 1,
      query: "foo",
      caseSensitive: false,
      regex: false,
    });
    lastSearch().onLine(searchLine("a.md", 1, "中文😀foo", 4, "foo"));
    await settle();
    expect(appState.host.textContent).toContain("正在搜索");
    expect(appState.host.querySelector("[data-search-result]")).not.toBeNull();

    const scrollSpy = vi.spyOn(EditorView, "scrollIntoView");
    appState.host.querySelector<HTMLButtonElement>("[data-search-result]")!.click();
    await settle();
    const view = editorView();
    expect(view.state.doc.toString()).toBe("中文😀foo\nnext\n");
    expect(view.state.selection.main.from).toBe(4);
    expect(view.state.selection.main.to).toBe(7);
    expect(view.state.sliceDoc(4, 7)).toBe("foo");
    expect(scrollSpy).toHaveBeenCalledWith(4, { y: "center" });
    expect(view.hasFocus).toBe(true);
    scrollSpy.mockRestore();
  });

  it("keeps a dirty tab and relocates a moved match; reports a stale result", async () => {
    await mountApp();
    await openFile("a.md", "first\nfoo here\n");
    pressAppShortcut("f", true);
    await settle();
    typeSearch("foo");
    await settle();
    lastSearch().onLine(searchLine("a.md", 2, "foo here", 0, "foo"));
    await settle();

    const view = editorView();
    view.dispatch({ changes: { from: 0, insert: "X " } });
    await settle();
    mocks.readFile.mockClear();
    appState.host.querySelector<HTMLButtonElement>("[data-search-result]")!.click();
    await settle();
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe("X first\nfoo here\n");
    expect(view.state.selection.main.from).toBe(8);
    expect(view.state.selection.main.to).toBe(11);

    replaceEditorText("bar only\n");
    await settle();
    appState.host.querySelector<HTMLButtonElement>("[data-search-result]")!.click();
    await settle();
    expect(view.state.doc.toString()).toBe("bar only\n");
    expect(appState.host.textContent).toContain("搜索结果已过期，请重新搜索");
  });

  it("ignores a search result that finishes after another file is opened", async () => {
    await mountApp();
    const files = {
      "a.md": "# A\n",
      "b.md": "# B\n",
      "c.md": "# C\nfoo\n",
    };
    await setupWorkspace(files);
    await openPath("/notes/b.md");
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");

    const cRead = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "c.md"
        ? cRead.promise
        : Promise.resolve(files[path as keyof typeof files] ?? ""),
    );
    pressAppShortcut("f", true);
    await settle();
    typeSearch("foo");
    await settle();
    lastSearch().onLine(searchLine("c.md", 2, "foo", 0, "foo"));
    await settle();
    appState.host.querySelector<HTMLButtonElement>("[data-search-result]")!.click();
    await settle();
    expect(mocks.readFile).toHaveBeenCalledWith("c.md");
    expect(tabElements()).toHaveLength(1);

    searchInput().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    expect(tabElements()).toHaveLength(2);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    const view = editorView();
    view.dispatch({ selection: { anchor: 1, head: 2 } });
    view.focus();
    expect(view.state.doc.toString()).toBe("# A\n");

    cRead.resolve(files["c.md"]);
    await settle();

    expect(tabElements()).toHaveLength(2);
    expect(appState.host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      "a.md",
    );
    expect(editorView()).toBe(view);
    expect(editorView().state.doc.toString()).toBe("# A\n");
    expect(editorView().state.selection.main.from).toBe(1);
    expect(editorView().state.selection.main.to).toBe(2);
    expect(editorView().hasFocus).toBe(true);
  });

  it("honors a newer click on the same pending search result", async () => {
    await mountApp();
    const files = {
      "a.md": "# A\n",
      "b.md": "# B\n",
      "c.md": "# C\nfoo\n",
    };
    await setupWorkspace(files);
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");

    const cRead = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "c.md"
        ? cRead.promise
        : Promise.resolve(files[path as keyof typeof files] ?? ""),
    );
    pressAppShortcut("f", true);
    await settle();
    typeSearch("foo");
    await settle();
    lastSearch().onLine(searchLine("c.md", 2, "foo", 0, "foo"));
    await settle();
    const cResult = appState.host.querySelector<HTMLButtonElement>(
      '[data-search-path="c.md"] [data-search-result]',
    );
    expect(cResult).not.toBeNull();
    cResult!.click();
    await settle();
    expect(tabElements()).toHaveLength(2);

    tabNamed("a.md").click();
    await settle();
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");

    cResult!.click();
    await settle();
    cRead.resolve(files["c.md"]);
    await settle();

    expect(tabElements()).toHaveLength(3);
    expect(tabNamed("c.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe(files["c.md"]);
    expect(editorView().state.selection.main.from).toBe(4);
    expect(editorView().state.selection.main.to).toBe(7);
    expect(editorView().hasFocus).toBe(true);
  });

  it("lets a newer search result supersede a pending older result", async () => {
    await mountApp();
    const files = {
      "a.md": "# A\n",
      "c.md": "foo\n",
      "d.md": "foo\n",
    };
    await setupWorkspace(files);
    await openPath("/notes/a.md");

    const reads = {
      "c.md": deferred<string>(),
      "d.md": deferred<string>(),
    };
    mocks.readFile.mockImplementation((path: string) => {
      const read = reads[path as keyof typeof reads];
      if (read) return read.promise;
      return Promise.resolve(files[path as keyof typeof files] ?? "");
    });
    pressAppShortcut("f", true);
    await settle();
    typeSearch("foo");
    await settle();
    lastSearch().onLine(searchLine("c.md", 1, "foo", 0, "foo"));
    lastSearch().onLine(searchLine("d.md", 1, "foo", 0, "foo"));
    await settle();

    const cResult = appState.host.querySelector<HTMLButtonElement>(
      '[data-search-path="c.md"] [data-search-result]',
    );
    const dResult = appState.host.querySelector<HTMLButtonElement>(
      '[data-search-path="d.md"] [data-search-result]',
    );
    expect(cResult).not.toBeNull();
    expect(dResult).not.toBeNull();
    cResult!.click();
    await settle();
    dResult!.click();
    await settle();

    reads["c.md"].resolve(files["c.md"]);
    await settle();
    expect(appState.host.querySelector('[role="tab"]')).not.toBeNull();
    expect(tabElements()).toHaveLength(1);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");

    reads["d.md"].resolve(files["d.md"]);
    await settle();
    expect(tabElements()).toHaveLength(2);
    expect(tabNamed("d.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.selection.main.from).toBe(0);
    expect(editorView().state.selection.main.to).toBe(3);
  });

  it("reads a changed disk file without selecting an old offset", async () => {
    await mountApp();
    appState.tree = [entry("b.md", "b.md")];
    mocks.readFile.mockResolvedValue("different text\n");
    await openFolder();
    pressAppShortcut("f", true);
    await settle();
    typeSearch("foo");
    await settle();
    lastSearch().onLine(searchLine("b.md", 1, "foo", 0, "foo"));
    await settle();

    appState.host.querySelector<HTMLButtonElement>("[data-search-result]")!.click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("different text\n");
    expect(editorView().state.selection.main.empty).toBe(true);
    expect(appState.host.textContent).toContain("搜索结果已过期，请重新搜索");
  });

  it("reports a missing file instead of opening an empty tab", async () => {
    await mountApp();
    appState.tree = [entry("gone.md", "gone.md")];
    mocks.readFile.mockRejectedValue(new Error("ENOENT"));
    await openFolder();
    pressAppShortcut("f", true);
    await settle();
    typeSearch("foo");
    await settle();
    lastSearch().onLine(searchLine("gone.md", 1, "foo", 0, "foo"));
    await settle();

    appState.host.querySelector<HTMLButtonElement>("[data-search-result]")!.click();
    await settle();
    expect(appState.host.textContent).toContain("读取失败");
    expect(appState.host.querySelectorAll('[role="tab"]')).toHaveLength(0);
  });

  it("cancels the channel when the workspace switches", async () => {
    await mountAppWithApi();
    await openFolder();
    pressAppShortcut("f", true);
    await settle();
    typeSearch("needle");
    await settle();
    const session = lastSearch();

    mocks.pickFolder.mockResolvedValue({ path: "/other", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/other", 2));
    await appState.exposedApp!.value.chooseFolder();
    await settle();
    expect(session.close).toHaveBeenCalled();
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
  });

  it("cancels the channel when the workspace closes", async () => {
    await mountAppWithApi();
    await openFolder();
    pressAppShortcut("f", true);
    await settle();
    typeSearch("needle");
    await settle();
    const session = lastSearch();
    await appState.exposedApp!.value.closeWorkspace();
    await settle();
    expect(session.close).toHaveBeenCalled();
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
    expect(appState.host.textContent).toContain("开始写作");
  });

  it("works in the narrow overlay sidebar and dismisses the overlay first", async () => {
    await mountApp();
    await withViewportWidth(800, async () => {
      await openFolder();
      expect(appState.host.querySelector("aside")).toBeNull();
      const shortcut = pressAppShortcut("f", true);
      await settle();
      expect(shortcut.defaultPrevented).toBe(true);
      expect(appState.host.querySelector("aside")?.className).toContain(
        "sidebar--overlay",
      );
      expect(searchInput()).not.toBeNull();

      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(escape);
      await settle();
      expect(escape.defaultPrevented).toBe(true);
      expect(appState.host.querySelector("aside")).toBeNull();

      pressAppShortcut("f", true);
      await settle();
      expect(appState.host.querySelector("aside")?.className).toContain(
        "sidebar--overlay",
      );
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

      typeSearch("needle");
      await settle();
      searchInput().value = "";
      searchInput().dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      expect(appState.host.querySelector("aside")?.className).toContain(
        "sidebar--overlay",
      );
      expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
      expect(document.activeElement?.getAttribute("aria-label")).toContain(
        "搜索工作区",
      );
    });
  });

  it("leaves search and mounts the tree before creating a file", async () => {
    await mountApp();
    await openFile();
    pressAppShortcut("f", true);
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    editorView().focus();
    pressAppShortcut("n");
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
    expect(appState.host.querySelector('[data-tree-path="a.md"]')).not.toBeNull();
    const input = appState.host.querySelector<HTMLInputElement>(
      'input[aria-label="新建文件"]',
    );
    expect(input).not.toBeNull();
    expect(input!.value).toBe("未命名.md");
  });

  it("leaves the narrow search overlay in the tree before creating a file", async () => {
    await mountApp();
    await openFile();
    await withViewportWidth(800, async () => {
      pressAppShortcut("f", true);
      await settle();
      expect(appState.host.querySelector("aside")?.className).toContain(
        "sidebar--overlay",
      );
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

      editorView().focus();
      pressAppShortcut("n");
      await settle();
      expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
      expect(appState.host.querySelector('[data-tree-path="a.md"]')).not.toBeNull();
      expect(appState.host.querySelector("aside")?.className).toContain(
        "sidebar--overlay",
      );
      const input = appState.host.querySelector<HTMLInputElement>(
        'input[aria-label="新建文件"]',
      );
      expect(input).not.toBeNull();
      expect(input!.value).toBe("未命名.md");
    });
  });

  it("lets a slash menu own Escape without closing search", async () => {
    await mountApp();
    await openFile("a.md", "# A\n");
    pressAppShortcut("f", true);
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    editorView().focus();
    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    editorView().contentDOM.dispatchEvent(escape);
    await settle();
    expect(escape.defaultPrevented).toBe(true);
    expect(slashMenuElement()).toBeNull();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
  });

  it("closes a floating outline before search from the search input", async () => {
    await mountApp();
    await openFile("a.md", "# 文章\n\n## 一\n");
    await withViewportWidth(800, async () => {
      pressAppShortcut("f", true);
      await settle();
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()).not.toBeNull();
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

      searchInput().focus();
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      searchInput().dispatchEvent(escape);
      await settle();
      expect(escape.defaultPrevented).toBe(true);
      expect(outlinePanel()).toBeNull();
      expect(document.activeElement).toBe(searchInput());
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    });
  });

  it("keeps a fixed outline while find closes before search", async () => {
    await withViewportWidth(1100, async () => {
      await mountWithSettings({ outlineVisible: true });
      await openFile("a.md", "# 文章\n\n## 一\n");
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      pressAppShortcut("f", true);
      await settle();
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

      editorView().focus();
      pressMod("f", "KeyF", "macos");
      await settle();
      expect(findPanel()).not.toBeNull();
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

      searchInput().focus();
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      });
      searchInput().dispatchEvent(escape);
      await settle();
      expect(escape.defaultPrevented).toBe(true);
      expect(findPanel()).toBeNull();
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(editorView().hasFocus).toBe(true);
      expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    });
  });

  it("lets a slash menu and find panel each consume Escape before search", async () => {
    await mountApp();
    await openFile("a.md", "# A\n");
    pressAppShortcut("f", true);
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

    editorView().focus();
    pressMod("f", "KeyF", "macos");
    await settle();
    expect(findPanel()).not.toBeNull();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();

    const slashEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    editorView().contentDOM.dispatchEvent(slashEscape);
    await settle();
    expect(slashEscape.defaultPrevented).toBe(true);
    expect(slashMenuElement()).toBeNull();
    expect(findPanel()).not.toBeNull();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

    searchInput().focus();
    const findEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    searchInput().dispatchEvent(findEscape);
    await settle();
    expect(findEscape.defaultPrevented).toBe(true);
    expect(findPanel()).toBeNull();
    expect(editorView().hasFocus).toBe(true);
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

    const searchEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    });
    searchInput().focus();
    searchInput().dispatchEvent(searchEscape);
    await settle();
    expect(searchEscape.defaultPrevented).toBe(true);
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
  });

  it("does not treat IME keys as search exit or navigation", async () => {
    await mountApp();
    await openFile();
    pressAppShortcut("f", true);
    await settle();
    typeSearch("needle");
    await settle();

    const composing = new KeyboardEvent("keydown", {
      key: "Escape",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    searchInput().dispatchEvent(composing);
    await settle();
    expect(composing.defaultPrevented).toBe(false);
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

    const keyCode229 = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(keyCode229, "keyCode", { value: 229 });
    searchInput().dispatchEvent(keyCode229);
    await settle();
    expect(keyCode229.defaultPrevented).toBe(false);
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
  });

  it.each(["popup-cycle", "source-edit", "source-rebuild"] as const)(
    "drops a pending search result when its source changes: %s",
    async (change) => {
      await mountWithSettings({ editorMode: "source" });
      const target = "prefix\n\n# 目标\n\nend\n";
      await setupWorkspace({ "a.md": "source\n", "b.md": target });
      await openPath("/notes/a.md");
      const source = editorView();
      const read = deferred<string>();
      mocks.readFile.mockImplementationOnce(() => read.promise);
      const line = searchLineFromPart(
        searchLine("b.md", 3, "# 目标", 2, "目标"),
      )!;
      const opening = appSetupState().openSearchResult({
        generation: 1,
        line,
        match: line.matches[0],
      });
      expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
      if (change === "popup-cycle") {
        source.focus();
        pressMod("k", "KeyK", "macos");
        await settle();
        expect(linkImageDialog()).not.toBeNull();
        typeLinkImageField("链接", "https://example.com/new-owner");
      } else if (change === "source-edit") {
        typeIntoEditor("X");
      } else {
        await appSetupState().mountActive(false);
        expect(editorView()).not.toBe(source);
      }
      read.resolve(target);
      const result = await opening;
      await settle();
      expect(result).toBe(false);
      expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
      expect(
        [...appState.host.querySelectorAll('[role="tab"]')].some((tab) =>
          tab.textContent?.includes("b.md"),
        ),
      ).toBe(false);
      if (change === "popup-cycle") {
        expect(linkImageDialog()).not.toBeNull();
      }
    },
  );

  it("keeps a pending search result when its source remains current", async () => {
    await mountWithSettings({ editorMode: "source" });
    const target = "prefix\n\n# 目标\n\nend\n";
    await setupWorkspace({ "a.md": "source\n", "b.md": target });
    await openPath("/notes/a.md");
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    const line = searchLineFromPart(
      searchLine("b.md", 3, "# 目标", 2, "目标"),
    )!;
    const opening = appSetupState().openSearchResult({
      generation: 1,
      line,
      match: line.matches[0],
    });
    expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
    read.resolve(target);
    await expect(opening).resolves.toBe(true);
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.selection.main.from).toBe(10);
    expect(editorView().state.selection.main.to).toBe(12);
  });

  it("opens a search result from the start page without a source tab", async () => {
    await mountWithSettings({ editorMode: "source" });
    const target = "prefix\n\n# 目标\n\nend\n";
    await setupWorkspace({ "b.md": target });
    expect(tabElements()).toHaveLength(0);
    const line = searchLineFromPart(
      searchLine("b.md", 3, "# 目标", 2, "目标"),
    )!;
    await expect(
      appSetupState().openSearchResult({
        generation: 1,
        line,
        match: line.matches[0],
      }),
    ).resolves.toBe(true);
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.selection.main.from).toBe(10);
    expect(editorView().state.selection.main.to).toBe(12);
  });

  it("opens a search result from a preview tab without an editor", async () => {
    await mountApp();
    await setupWorkspace({
      "b.md": "prefix\n\n# 目标\n\nend\n",
      "cover.png": "png",
    });
    treeRow("cover.png").click();
    await settle();
    expect(tabNamed("cover.png").getAttribute("aria-selected")).toBe("true");
    const line = searchLineFromPart(
      searchLine("b.md", 3, "# 目标", 2, "目标"),
    )!;
    await expect(
      appSetupState().openSearchResult({
        generation: 1,
        line,
        match: line.matches[0],
      }),
    ).resolves.toBe(true);
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.selection.main.from).toBe(10);
    expect(editorView().state.selection.main.to).toBe(12);
  });

  it("closes the search channel when the page is destroyed", async () => {
    await mountApp();
    await openFolder();
    pressAppShortcut("f", true);
    await settle();
    typeSearch("needle");
    await settle();
    const session = lastSearch();
    appState.app?.unmount();
    appState.app = null;
    expect(session.close).toHaveBeenCalled();
  });

  it.each([false, true] as const)(
    "keeps a normal search handoff while ignoring a newer ordinary open: %s",
    async (ordinary) => {
      await mountWithSettings({ editorMode: "source" });
      const target = "prefix\n\n# 目标\n\nend\n";
      await setupWorkspace({
        "a.md": "source\n",
        "b.md": target,
      });
      await openPath("/notes/a.md");
      await openPath("/notes/b.md");
      tabNamed("a.md").click();
      await settle();
      const line = searchLineFromPart(
        searchLine("b.md", 3, "# 目标", 2, "目标"),
      )!;
      const opening = appSetupState().openSearchResult({
        generation: 1,
        line,
        match: line.matches[0],
      });
      await nextTick();
      expect(editorView().state.selection.main.head).toBe(0);
      if (ordinary) {
        appState.host.querySelector<HTMLElement>('[data-tree-path="b.md"]')!.click();
      }
      await opening;
      await settle();
      expect(editorView().state.selection.main.from).toBe(ordinary ? 0 : 10);
      expect(editorView().state.selection.main.to).toBe(ordinary ? 0 : 12);
    },
  );
});
