import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  appSetupState,
  appState,
  button,
  closeTabNamed,
  defaultSettings,
  deferred,
  dialog,
  dialogButton,
  EditorView,
  editorView,
  entry,
  folder,
  mocks,
  mountApp,
  mountAppWithApi,
  openFile,
  openFolder,
  openPath,
  replaceEditorText,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  sidebarButton,
  tabElements,
  tabNamed,
} from "./test-app-harness";

setupAppTestHarness();

describe("multi-tab shell", () => {
  it("distinguishes same-name files in the comparison document selector", async () => {
    await mountApp();
    await setupWorkspace({ "a/README.md": "# First\n", "b/README.md": "# Second\n" });
    await openPath("/notes/a/README.md");
    await openPath("/notes/b/README.md");
    appState.host.querySelector<HTMLButtonElement>("[data-comparison-toggle]")!.click();
    await settle();
    const options = [...appState.host.querySelectorAll<HTMLOptionElement>("#comparison-document option")];
    expect(options.map((option) => option.textContent)).toEqual(["a/README.md", "b/README.md"]);
    expect(options[0]!.value).not.toBe(options[1]!.value);
  });

  it("keeps table drafts in charge of shortcuts and native undo", async () => {
    await mountApp();
    await openFile("a.md", "# Title\n\n| A | B |\n| --- | --- |\n| one | two |\n");
    const view = editorView();
    view.dispatch({ changes: { from: 2, insert: "Edited " } });
    await settle();
    const edit = [...appState.host.querySelectorAll<HTMLButtonElement>(".cm-nicole-table button")]
      .find((button) => button.textContent === "编辑表格");
    expect(edit).toBeDefined();
    edit!.click();
    await settle();
    const field = document.querySelector<HTMLInputElement>("[data-nicole-table-dialog] input")!;
    expect(field).not.toBeNull();
    field.focus();
    const shortcut = new KeyboardEvent("keydown", { key: "w", code: "KeyW", metaKey: true, bubbles: true, cancelable: true });
    field.dispatchEvent(shortcut);
    expect(shortcut.defaultPrevented).toBe(true);
    expect(document.querySelector("[data-nicole-table-dialog]")).not.toBeNull();
    expect(editorView()).toBe(view);
    const doc = view.state.doc;
    const original = Object.getOwnPropertyDescriptor(document, "execCommand");
    const nativeUndo = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: nativeUndo });
    try {
      window.dispatchEvent(new CustomEvent("nicole:edit-command", { detail: "undo" }));
      expect(nativeUndo).toHaveBeenCalledWith("undo");
      expect(view.state.doc).toBe(doc);
    } finally {
      if (original) Object.defineProperty(document, "execCommand", original);
      else delete (document as unknown as { execCommand?: unknown }).execCommand;
    }
    dialogButton("取消").click();
    await settle();
    expect(document.querySelector("[data-nicole-table-dialog]")).toBeNull();
    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("reorders tabs and opens read-only comparison without replacing the active editor", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    const view = editorView();
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    vi.useFakeTimers();
    tabNamed("a.md").dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowRight", altKey: true, shiftKey: true, bubbles: true, cancelable: true,
    }));
    await settle();
    expect(tabElements().map((tab) => tab.textContent?.trim().split(/\s/)[0])).toEqual(["b.md", "a.md"]);
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(mocks.saveWorkspaceTabs.mock.lastCall?.[1].map((tab: { path: string }) => tab.path)).toEqual(["b.md", "a.md"]);
    appState.host.querySelector<HTMLButtonElement>("[data-comparison-toggle]")!.click();
    await settle();
    const select = appState.host.querySelector<HTMLSelectElement>("#comparison-document")!;
    const aId = [...select.options].find((option) => option.textContent === "a.md")!.value;
    select.value = aId;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(appState.host.querySelectorAll(".cm-editor")).toHaveLength(1);
    expect(editorView()).toBe(view);
    expect(view.state.doc.toString()).toBe("# B\n");
    expect(view.state.selection.main.from).toBe(2);
    expect(view.state.selection.main.to).toBe(3);
    appState.host.querySelector<HTMLButtonElement>('button[aria-label="关闭文档对照"]')!.click();
    await settle();
    expect(appState.host.querySelector("#comparison-pane")).toBeNull();
    expect(document.activeElement).toBe(appState.host.querySelector("[data-comparison-toggle]"));
    expect(editorView()).toBe(view);
  });

  it("keeps one editor view, restores selection and undo history", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "one\ntwo\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();
    let view = editorView();
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "three\n" },
      selection: { anchor: 6, head: 9 },
    });
    await settle();

    tabNamed("b.md").click();
    await settle();
    expect(appState.host.querySelectorAll(".cm-editor").length).toBe(1);
    expect(editorView().state.doc.toString()).toBe("# B\n");

    tabNamed("a.md").click();
    await settle();
    view = editorView();
    expect(appState.host.querySelectorAll(".cm-editor").length).toBe(1);
    expect(view.state.doc.toString()).toBe("one\ntwo\nthree\n");
    expect(view.state.selection.main.from).toBe(6);
    expect(view.state.selection.main.to).toBe(9);

    view.focus();
    window.dispatchEvent(
      new CustomEvent("nicole:edit-command", { detail: "undo" }),
    );
    await settle();
    expect(editorView().state.doc.toString()).toBe("one\ntwo\n");
  });

  it("restores the scroll position of a background tab", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "one\ntwo\nthree\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();

    const blockForSecondLine = (view: EditorView) => {
      const line = view.state.doc.line(2);
      return {
        from: line.from,
        to: line.to,
        top: 10,
        bottom: 24,
        height: 14,
      };
    };
    const height = vi
      .spyOn(EditorView.prototype, "lineBlockAtHeight")
      .mockImplementation(function (this: EditorView) {
        return blockForSecondLine(this) as never;
      });
    const block = vi
      .spyOn(EditorView.prototype, "lineBlockAt")
      .mockImplementation(function (this: EditorView, pos: number) {
        const line = this.state.doc.lineAt(pos);
        return {
          from: line.from,
          to: line.to,
          top: 10,
          bottom: 24,
          height: 14,
        } as never;
      });
    const padding = vi
      .spyOn(EditorView.prototype, "documentPadding", "get")
      .mockReturnValue({ top: 48, bottom: 112 });
    try {
      const first = editorView();
      first.scrollDOM.scrollTop = 24;
      tabNamed("b.md").click();
      await settle();
      tabNamed("a.md").click();
      await settle();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const restored = editorView();
      const restoredBlock = blockForSecondLine(restored);
      expect(restored.scrollDOM.scrollTop).toBe(24);
      expect(restored.state.doc.lineAt(restoredBlock.from).number).toBe(2);
    } finally {
      height.mockRestore();
      block.mockRestore();
      padding.mockRestore();
    }
  });

  it("saves the model's own path while another tab is active", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");

    tabNamed("a.md").click();
    await settle();
    replaceEditorText("# Mine\n");
    const write = deferred<void>();
    mocks.writeFile.mockImplementation(() => write.promise);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# Mine\n", 1);

    tabNamed("b.md").click();
    await settle();
    write.resolve();
    await settle();
    expect(editorView().state.doc.toString()).toBe("# B\n");
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    for (const call of mocks.writeFile.mock.calls) {
      expect(call[0]).toBe("a.md");
    }
  });

  it("saves a background tab to its own path when its autosave fires", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();
    replaceEditorText("# Background save\n");
    tabNamed("b.md").click();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(mocks.writeFile).toHaveBeenCalledWith(
      "a.md",
      "# Background save\n",
      1,
    );
    expect(editorView().state.doc.toString()).toBe("# B\n");
  });

  it("confirms closing a failed tab from the dot, shortcut, middle click and menu", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    mocks.writeFile.mockRejectedValue(new Error("permission denied"));
    replaceEditorText("# Unsaved\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    const dot = tabNamed("a.md").querySelector<HTMLButtonElement>(
      'button[aria-label^="关闭"]',
    );
    expect(dot).not.toBeNull();
    dot!.click();
    await settle();
    expect(dialog()?.textContent).toContain("关闭“a.md”");
    dialogButton("取消").click();
    await settle();
    expect(tabElements().length).toBe(1);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true }),
    );
    await settle();
    expect(dialog()).not.toBeNull();
    dialogButton("取消").click();
    await settle();

    tabNamed("a.md").dispatchEvent(
      new MouseEvent("auxclick", {
        button: 1,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(dialog()).not.toBeNull();
    dialogButton("取消").click();
    await settle();

    mocks.popupNativeMenu.mockResolvedValue("close-tab");
    tabNamed("a.md").dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    await settle();
    expect(dialog()).not.toBeNull();
    dialogButton("放弃更改并关闭").click();
    await settle();
    expect(tabElements().length).toBe(0);
    expect(appState.host.textContent).toContain("选择一个文件开始写作");

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "t",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    await settle();
    expect(tabElements().length).toBe(1);
    expect(editorView().state.doc.toString()).toBe("# A\n");
  });

  it("confirms closing a tab from the deletion banner", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    appState.watchEvents?.([{ op: "remove", path: "a.md", isDir: false }]);
    await settle();
    button("关闭标签页").click();
    await settle();
    expect(dialog()?.textContent).toContain("文件已在磁盘上被删除或移走");
    dialogButton("取消").click();
    await settle();
    expect(tabElements().length).toBe(1);
  });

  it("confirms a batch close that contains a failed tab", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({
      "a.md": "# A\n",
      "b.md": "# B\n",
      "c.md": "# C\n",
    });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    await openPath("/notes/c.md");
    mocks.writeFile.mockImplementation(async (path: string) => {
      if (path === "b.md") throw new Error("read-only");
    });
    tabNamed("b.md").click();
    await settle();
    replaceEditorText("# B edited\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    tabNamed("a.md").click();
    await settle();
    mocks.popupNativeMenu.mockResolvedValue("close-other-tabs");
    tabNamed("a.md").dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    await settle();
    expect(dialog()?.textContent).toContain("关闭这些标签页");
    expect(dialog()?.textContent).toContain("b.md");
    expect(dialog()?.textContent).toContain("保存失败");
    dialogButton("取消").click();
    await settle();
    expect(tabElements().length).toBe(3);

    tabNamed("a.md").dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    await settle();
    dialogButton("放弃更改并关闭").click();
    await settle();
    expect(tabElements().length).toBe(1);
    expect(tabNamed("a.md")).not.toBeNull();
  });

  it("remembers tabs per root and restores the active selection", async () => {
    await mountApp();
    const stored = new Map<
      string,
      { tabs: import("./services/backend").StoredTab[]; active: string }
    >();
    mocks.getWorkspaceTabs.mockImplementation(
      async (root: string) => stored.get(root) ?? { tabs: [], active: "" },
    );
    mocks.saveWorkspaceTabs.mockImplementation(
      async (
        root: string,
        tabs: import("./services/backend").StoredTab[],
        active: string,
      ) => {
        stored.set(root, { tabs, active });
      },
    );
    await setupWorkspace({ "a.md": "alpha\nbeta\n", "b.md": "one\ntwo\n" });
    mocks.openFolder.mockImplementation(async (path: string) =>
      folder(path, path === "/notes" ? 1 : 2),
    );
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    const view = editorView();
    view.dispatch({ selection: { anchor: 4, head: 7 } });
    await settle();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()?.textContent).toContain("当前文件夹的 2 个标签页会关闭");
    expect(dialog()?.textContent).toContain("切回“notes”时会恢复这些标签页");
    dialogButton("切换").click();
    await settle();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
    expect(stored.get("/notes")?.active).toBe("b.md");
    expect(stored.get("/notes")?.tabs.map((tab) => tab.path)).toEqual([
      "a.md",
      "b.md",
    ]);

    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();

    expect(tabElements().length).toBe(2);
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("one\ntwo\n");
    expect(editorView().state.selection.main.from).toBe(4);
    expect(editorView().state.selection.main.to).toBe(7);
  });

  it("restores tabs and selection after a restart", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    mocks.readFile.mockImplementation(async (path: string) =>
      path === "a.md" ? "alpha\nbeta\n" : "one\ntwo\n",
    );
    mocks.getWorkspaceTabs.mockResolvedValue({
      tabs: [
        {
          kind: "markdown",
          path: "a.md",
          selection: { ranges: [{ anchor: 3, head: 5 }], main: 0 },
          scrollTopLine: 1,
          scrollTopOffset: 0,
        },
        { kind: "markdown", path: "b.md" },
      ],
      active: "b.md",
    });

    await mountApp();

    expect(tabElements().length).toBe(2);
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("one\ntwo\n");
  });

  it("keeps single-file tabs out of the remembered workspace layout", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    await openPath("/tmp/single.md");
    dialogButton("只打开这个文件").click();
    await settle();
    expect(tabElements().length).toBe(2);

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()?.textContent).toContain("1 个标签页会关闭");
    dialogButton("切换").click();
    await settle();

    expect(tabElements().length).toBe(1);
    expect(tabNamed("single.md")).not.toBeNull();
    expect(editorView().state.doc.toString()).toBe("# Single\n");
    const notesCall = mocks.saveWorkspaceTabs.mock.calls.find(
      (call) => call[0] === "/notes",
    );
    expect(notesCall).not.toBeUndefined();
    expect(notesCall![1].map((tab: { path: string }) => tab.path)).toEqual([
      "a.md",
    ]);
    expect(JSON.stringify(notesCall)).not.toContain("single.md");

    await closeTabNamed("single.md");
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/tmp/single.md");
  });

  it("follows an external rename of a background tab and saves to the new path", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    appState.watchEvents?.([{ op: "rename", oldPath: "a.md", path: "c.md", isDir: false }]);
    await settle();
    expect(tabNamed("c.md").getAttribute("title")).toBe("notes/c.md");
    expect(appState.host.textContent).not.toContain("已删除或移走");

    tabNamed("c.md").click();
    await settle();
    replaceEditorText("# Renamed\n");
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledWith("c.md", "# Renamed\n", 1);
  });

  it("loads an external change into a background tab and marks deletion", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "one\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    mocks.readFile.mockImplementation(async (path: string) =>
      path === "a.md" ? "disk version\n" : "# B\n",
    );
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(appState.host.textContent).not.toContain("已在 Nicole 之外被修改");
    tabNamed("a.md").click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("disk version\n");

    tabNamed("b.md").click();
    await settle();
    appState.watchEvents?.([{ op: "remove", path: "a.md", isDir: false }]);
    await settle();
    expect(tabNamed("a.md").querySelector('[role="img"]')).not.toBeNull();
    tabNamed("a.md").click();
    await settle();
    expect(appState.host.textContent).toContain("此文件已在磁盘上被删除或移走");
  });

  it("pauses a dirty background tab on an external change", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();
    replaceEditorText("# Mine\n");
    tabNamed("b.md").click();
    await settle();

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    tabNamed("a.md").click();
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("keeps the top bar usable with fifteen tabs", async () => {
    await mountApp();
    const files: Record<string, string> = {};
    for (let index = 0; index < 15; index++) {
      files[`note-${index}.md`] = `# ${index}\n`;
    }
    await setupWorkspace(files);
    const scroll = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      for (const path of Object.keys(files)) {
        await openPath(`/notes/${path}`);
      }
      expect(tabElements().length).toBe(15);
      expect(tabElements().at(-1)?.getAttribute("aria-selected")).toBe("true");
      expect(
        appState.host
          .querySelector('[role="tablist"]')
          ?.className.includes("overflow-x-auto"),
      ).toBe(true);
      expect(scroll).toHaveBeenCalled();
      expect(
        appState.host.querySelector('[role="group"][aria-label="编辑模式"]'),
      ).not.toBeNull();
    } finally {
      if (original) {
        HTMLElement.prototype.scrollIntoView = original;
      } else {
        delete (HTMLElement.prototype as { scrollIntoView?: unknown })
          .scrollIntoView;
      }
    }
  });

  it("moves tab focus with the arrow keys and activates with Enter", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    const first = tabElements()[0]!;
    first.focus();
    first.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(document.activeElement).toBe(tabElements()[1]);
    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(tabElements()[1]!.getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# B\n");
  });

  it("shows the same-name disambiguation suffix", async () => {
    await mountApp();
    appState.tree = [
      entry("essay", "essay", { isDir: true }),
      entry("travel", "travel", { isDir: true }),
    ];
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries:
        path === "."
          ? appState.tree
          : path === "essay"
            ? [entry("README.md", "essay/README.md")]
            : path === "travel"
              ? [entry("README.md", "travel/README.md")]
              : [],
    }));
    mocks.readFile.mockImplementation(async (path: string) =>
      path === "essay/README.md" ? "essay\n" : "travel\n",
    );
    await openFolder();
    appState.host.querySelector<HTMLElement>('[data-tree-path="essay"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="travel"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="essay/README.md"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="travel/README.md"]')!.click();
    await settle();

    const labels = tabElements().map((tab) =>
      [...tab.querySelectorAll("span")]
        .map((span) => span.textContent?.trim() ?? "")
        .filter(Boolean)
        .join(" "),
    );
    expect(labels).toEqual(["README.md essay", "README.md travel"]);
  });

  it("opens one workspace tab when the same file is clicked twice during a read", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    const read = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "a.md" ? read.promise : Promise.resolve(""),
    );
    const row = appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!;
    row.click();
    row.click();
    await settle();
    expect(mocks.readFile).toHaveBeenCalledTimes(1);

    read.resolve("# A\n");
    await settle();
    expect(tabElements().length).toBe(1);
    expect(editorView().state.doc.toString()).toBe("# A\n");
  });

  it("does not reuse an old root's read for the same path in a new root", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# Old\n" });
    mocks.openFolder.mockImplementation(async (path: string) =>
      folder(path, path === "/notes" ? 1 : 2),
    );
    const oldRead = deferred<string>();
    const newRead = deferred<string>();
    let reads = 0;
    mocks.readFile.mockImplementation((path: string) => {
      if (path !== "a.md") return Promise.resolve("");
      reads += 1;
      return reads === 1 ? oldRead.promise : newRead.promise;
    });

    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();

    const newRow = appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]');
    expect(newRow).not.toBeNull();
    newRow!.click();
    await settle();
    expect(reads).toBe(2);

    oldRead.resolve("# Old\n");
    await settle();
    expect(tabElements().length).toBe(0);
    newRead.resolve("# New\n");
    await settle();
    expect(tabElements().length).toBe(1);
    expect(editorView().state.doc.toString()).toBe("# New\n");
    expect(tabNamed("a.md").getAttribute("title")).toBe("second/a.md");
  });

  it("drops a workspace read that finishes after the folder changed", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    mocks.openFolder.mockImplementation(async (path: string) =>
      folder(path, path === "/notes" ? 1 : 2),
    );
    const read = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "a.md" ? read.promise : Promise.resolve(""),
    );
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");

    read.resolve("# A\n");
    await settle();
    expect(tabElements().length).toBe(0);
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
  });

  it("does not show a read error from a folder that is no longer current", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    mocks.openFolder.mockImplementation(async (path: string) =>
      folder(path, path === "/notes" ? 1 : 2),
    );
    const read = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "a.md" ? read.promise : Promise.resolve(""),
    );
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();

    read.reject(new Error("gone"));
    await settle();
    expect(appState.host.textContent).not.toContain("读取失败");
    expect(tabElements().length).toBe(0);
  });

  it("drops a reopened read that finishes after the folder changed", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    await closeTabNamed("a.md");
    expect(tabElements().length).toBe(0);

    mocks.openFolder.mockImplementation(async (path: string) =>
      folder(path, path === "/notes" ? 1 : 2),
    );
    const read = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "a.md" ? read.promise : Promise.resolve(""),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "t",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    await settle();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    read.resolve("# A\n");
    await settle();
    expect(tabElements().length).toBe(0);
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
  });

  it("does not persist an empty layout while restoring tabs", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    mocks.getWorkspaceTabs.mockResolvedValue({
      tabs: [
        { kind: "markdown", path: "a.md" },
        { kind: "markdown", path: "b.md" },
      ],
      active: "a.md",
    });
    const first = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "a.md" ? first.promise : Promise.resolve("# B\n"),
    );

    await mountApp();

    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(
      mocks.saveWorkspaceTabs.mock.calls.some(
        (call) =>
          call[0] === "/notes" &&
          Array.isArray(call[1]) &&
          call[1].length === 0,
      ),
    ).toBe(false);
    hidden.mockRestore();

    first.resolve("# A\n");
    await settle();
    expect(tabElements().length).toBe(2);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
  });

  it("reuses the single-file tab when the same file is opened as a workspace file", async () => {
    await mountAppWithApi();
    const opened = appState.exposedApp!.value.openSingleFile("/notes/s.md", "s.md");
    await settle();
    await opened;
    expect(tabElements().length).toBe(1);

    appState.tree = [entry("s.md", "s.md")];
    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    await appState.exposedApp!.value.chooseFolder();
    await settle();
    mocks.readFile.mockClear();

    await openPath("/notes/s.md");
    expect(tabElements().length).toBe(1);
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(tabNamed("s.md").getAttribute("aria-selected")).toBe("true");
  });

  it("keeps one workspace tab when a file inside the root is opened as a single file", async () => {
    await mountAppWithApi();
    await setupWorkspace({ "s.md": "# S\n" });
    await openPath("/notes/s.md");
    expect(tabElements().length).toBe(1);

    mocks.acceptSingleFile.mockClear();
    const opened = await appState.exposedApp!.value.openSingleFile(
      "/notes/s.md",
      "s.md",
    );
    await settle();

    expect(opened).toBe(true);
    expect(mocks.acceptSingleFile).not.toHaveBeenCalled();
    expect(tabElements().length).toBe(1);
  });

  it("does not duplicate a file opened while its tab is being restored", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    const stored = deferred<{
      tabs: import("./services/backend").StoredTab[];
      active: string;
    }>();
    mocks.getWorkspaceTabs.mockReturnValue(stored.promise);
    mocks.readFile.mockResolvedValue("# A\n");

    await mountAppWithApi();
    await vi.waitFor(() =>
      expect(mocks.getWorkspaceTabs).toHaveBeenCalledWith("/notes"),
    );
    expect(tabElements().length).toBe(0);

    const opened = appState.exposedApp!.value.openWorkspaceFile("a.md", "a.md");
    await settle();
    expect(tabElements().length).toBe(1);

    stored.resolve({
      tabs: [{ kind: "markdown", path: "a.md" }],
      active: "a.md",
    });
    await opened;
    await settle();

    expect(tabElements().length).toBe(1);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# A\n");
  });

  it("restores a single-file tab instead of a duplicate workspace tab", async () => {
    await mountAppWithApi();
    const opened = appState.exposedApp!.value.openSingleFile("/notes/sub/s.md", "s.md");
    await settle();
    await opened;
    expect(tabElements().length).toBe(1);

    mocks.getWorkspaceTabs.mockResolvedValue({
      tabs: [{ kind: "markdown", path: "sub/s.md" }],
      active: "sub/s.md",
    });
    mocks.readFile.mockResolvedValue("# S\n");
    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    await appState.exposedApp!.value.chooseFolder();
    await settle();

    expect(tabElements().length).toBe(1);
    expect(tabElements()[0]!.getAttribute("title")).toBe("/notes/sub/s.md");
    expect(tabElements()[0]!.getAttribute("aria-selected")).toBe("true");
  });

  it("activates the single-file tab that replaces the restored active tab", async () => {
    await mountAppWithApi();
    appState.tree = [entry("x.md", "x.md")];
    mocks.readFile.mockImplementation(async (path: string) =>
      path === "x.md" ? "# X\n" : "",
    );
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: path === "." ? appState.tree : [],
    }));
    mocks.pickFolder.mockResolvedValue({ path: "/other", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/other"));
    button("打开文件夹").click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="x.md"]')!.click();
    await settle();

    const opened = appState.exposedApp!.value.openSingleFile("/notes/sub/s.md", "s.md");
    await settle();
    await opened;
    tabNamed("x.md").click();
    await settle();

    mocks.getWorkspaceTabs.mockResolvedValue({
      tabs: [{ kind: "markdown", path: "sub/s.md" }],
      active: "sub/s.md",
    });
    mocks.readFile.mockImplementation(async (path: string) =>
      path === "sub/s.md" ? "# S\n" : "# X\n",
    );
    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/notes", 2));
    const switching = appState.exposedApp!.value.chooseFolder();
    await settle();
    dialogButton("切换").click();
    await switching;
    await settle();

    expect(tabElements().length).toBe(1);
    expect(tabElements()[0]!.getAttribute("title")).toBe("/notes/sub/s.md");
    expect(tabElements()[0]!.getAttribute("aria-selected")).toBe("true");
  });

  it("keeps a tab opened during restore active when nothing is remembered", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    const stored = deferred<{
      tabs: import("./services/backend").StoredTab[];
      active: string;
    }>();
    mocks.getWorkspaceTabs.mockReturnValue(stored.promise);
    mocks.readFile.mockResolvedValue("# C\n");

    await mountAppWithApi();
    await vi.waitFor(() =>
      expect(mocks.getWorkspaceTabs).toHaveBeenCalledWith("/notes"),
    );
    const opened = appState.exposedApp!.value.openWorkspaceFile("c.md", "c.md");
    await settle();
    await opened;
    expect(tabNamed("c.md").getAttribute("aria-selected")).toBe("true");

    stored.resolve({ tabs: [], active: "" });
    await settle();

    expect(tabElements().length).toBe(1);
    expect(tabNamed("c.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# C\n");
  });

  it("keeps a tab opened during restore active when another tab is remembered", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    const stored = deferred<{
      tabs: import("./services/backend").StoredTab[];
      active: string;
    }>();
    mocks.getWorkspaceTabs.mockReturnValue(stored.promise);
    mocks.readFile.mockImplementation(async (path: string) =>
      path === "a.md" ? "# A\n" : "# C\n",
    );

    await mountAppWithApi();
    await vi.waitFor(() =>
      expect(mocks.getWorkspaceTabs).toHaveBeenCalledWith("/notes"),
    );
    const opened = appState.exposedApp!.value.openWorkspaceFile("c.md", "c.md");
    await settle();
    await opened;

    stored.resolve({
      tabs: [{ kind: "markdown", path: "a.md" }],
      active: "a.md",
    });
    await settle();

    expect(tabElements().length).toBe(2);
    expect(tabNamed("c.md").getAttribute("aria-selected")).toBe("true");
    expect(tabNamed("a.md").getAttribute("aria-selected")).not.toBe("true");
    expect(editorView().state.doc.toString()).toBe("# C\n");
  });
});

describe("tab persistence on close", () => {
  beforeEach(mountApp);

  it("writes the active tab and selection before finishing a window close", async () => {
    let savedLayout:
      | {
          root: string;
          tabs: import("./services/backend").StoredTab[];
          active: string;
        }
      | undefined;
    mocks.getWorkspaceTabs.mockResolvedValue({ tabs: [], active: "" });
    mocks.saveWorkspaceTabs.mockImplementation(
      async (
        root: string,
        tabs: import("./services/backend").StoredTab[],
        active: string,
      ) => {
        savedLayout = { root, tabs, active };
      },
    );
    await setupWorkspace({ "a.md": "# A\n", "b.md": "one\ntwo\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    editorView().dispatch({ selection: { anchor: 1, head: 4 } });
    await settle();

    await appState.closeHandler?.(9);
    await settle();

    expect(mocks.finishClose).toHaveBeenCalledWith(9, true);
    expect(savedLayout?.root).toBe("/notes");
    expect(savedLayout?.active).toBe("b.md");
    expect(savedLayout?.tabs.map((tab) => tab.path)).toEqual(["a.md", "b.md"]);
    expect(savedLayout?.tabs[1]?.selection).toEqual({
      ranges: [{ anchor: 1, head: 4 }],
      main: 0,
    });
  });

  it("saves every dirty tab before finishing a window close", async () => {
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");

    tabNamed("a.md").click();
    await settle();
    replaceEditorText("# A edited\n");
    tabNamed("b.md").click();
    await settle();
    replaceEditorText("# B edited\n");

    await openPath("/tmp/single.md");
    dialogButton("只打开这个文件").click();
    await settle();
    replaceEditorText("# Single edited\n");

    await appState.closeHandler?.(55);
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A edited\n", 1);
    expect(mocks.writeFile).toHaveBeenCalledWith("b.md", "# B edited\n", 1);
    expect(mocks.writeSingleFile).toHaveBeenCalledWith(
      "/tmp/single.md",
      "# Single edited\n",
    );
    expect(mocks.finishClose).toHaveBeenCalledWith(55, true);
  });

  it("downgrades clean workspace tabs renamed to visible non-markdown into preview tabs and deduplicates existing preview targets", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "# A\n",
      "b.md": "# B\n",
    });
    mocks.inspectTreeFile.mockResolvedValue({
      name: "a.txt",
      path: "a.txt",
      isDir: false,
      isMarkdown: false,
      size: 64,
      previewKind: "text",
      openPolicy: "direct",
    });
    mocks.readPreviewText.mockResolvedValue({
      content: "# A\n",
      size: 64,
      openPolicy: "direct",
    });

    await openPath("/notes/a.md");
    expect(appState.host.querySelector(".cm-editor")).not.toBeNull();

    appState.watchEvents?.([
      { op: "rename", oldPath: "a.md", path: "a.txt", isDir: false },
    ]);
    await settle();

    expect(appState.host.querySelector(".cm-editor")).toBeNull();
    expect(appState.host.querySelector("[data-file-preview]")).not.toBeNull();
    expect(mocks.inspectTreeFile).toHaveBeenCalledWith("a.txt", 1);
    const downgraded = appSetupState().tabs.find(
      (tab: { path: string }) => tab.path === "a.txt",
    );
    expect(downgraded?.kind).toBe("preview");

    await openPath("/notes/b.md");
    expect(tabElements()).toHaveLength(2);
    appState.watchEvents?.([
      { op: "rename", oldPath: "b.md", path: "a.txt", isDir: false },
    ]);
    await settle();

    expect(tabElements()).toHaveLength(1);
    expect(appState.host.querySelector(".cm-editor")).toBeNull();
    expect(appSetupState().tabs).toHaveLength(1);
    expect(appSetupState().tabs[0].kind).toBe("preview");
    expect(appSetupState().tabs[0].path).toBe("a.txt");
  });

  it("closes clean workspace and excluded preview tabs moved into hidden paths or node_modules without recording closed history", async () => {
    vi.useFakeTimers();
    await mountApp();
    await setupWorkspace({
      "notes/a.md": "# A\n",
      "keep.md": "# Keep\n",
    });
    await openPath("/notes/notes/a.md");
    await openPath("/notes/keep.md");
    await appSetupState().openPreviewEntry({
      path: "assets/diagram.png",
      name: "diagram.png",
      size: 128,
      previewKind: "image",
      openPolicy: "direct",
    });
    await appSetupState().openPreviewEntry({
      path: "docs/spec.pdf",
      name: "spec.pdf",
      size: 256,
      previewKind: "none",
      openPolicy: "direct",
    });
    appSetupState().showAllFiles = false;
    await settle();

    appState.watchEvents?.([
      { op: "rename", oldPath: "notes", path: ".notes", isDir: true },
      { op: "rename", oldPath: "assets", path: "node_modules", isDir: true },
      { op: "rename", oldPath: "docs", path: ".docs", isDir: true },
    ]);
    await settle();
    await vi.advanceTimersByTimeAsync(500);
    await settle();

    expect(
      appSetupState().tabs.map((tab: { path: string }) => tab.path),
    ).toEqual(["keep.md"]);
    expect(appSetupState().closedTabs).toEqual([]);
    expect(mocks.saveWorkspaceTabs.mock.calls.at(-1)?.[3]).toEqual(["keep.md"]);
  });

  it("protects dirty workspace tabs on external rename to non-markdown or hidden/node_modules by keeping path and marking deleted", async () => {
    vi.useFakeTimers();
    await mountApp();
    await setupWorkspace({
      "a.md": "# A\n",
      "notes/b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    replaceEditorText("# A unsaved\n");
    await openPath("/notes/notes/b.md");
    replaceEditorText("# B unsaved\n");

    appState.watchEvents?.([
      { op: "rename", oldPath: "a.md", path: "a.txt", isDir: false },
      { op: "rename", oldPath: "notes", path: "node_modules", isDir: true },
    ]);
    await settle();

    const tabA = appSetupState().tabs.find(
      (tab: { path: string }) => tab.path === "a.md",
    );
    const tabB = appSetupState().tabs.find(
      (tab: { path: string }) => tab.path === "notes/b.md",
    );
    expect(tabA?.kind).toBe("workspace");
    expect(tabA?.text).toBe("# A unsaved\n");
    expect(tabA?.externalState).toBe("deleted");
    expect(tabB?.kind).toBe("workspace");
    expect(tabB?.text).toBe("# B unsaved\n");
    expect(tabB?.externalState).toBe("deleted");
    expect(editorView().state.doc.toString()).toBe("# B unsaved\n");

    mocks.writeFile.mockClear();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("remaps dirty dotfile markdown tabs across visible parent folder renames and downgrades clean markdown renamed to dotfile non-markdown", async () => {
    vi.useFakeTimers();
    await mountApp();
    await setupWorkspace({
      "notes/.draft.md": "# Draft\n",
      "plain.md": "# Plain\n",
    });
    mocks.inspectTreeFile.mockResolvedValue({
      name: ".plain.txt",
      path: ".plain.txt",
      isDir: false,
      isMarkdown: false,
      size: 32,
      previewKind: "text",
      openPolicy: "direct",
    });
    mocks.readPreviewText.mockResolvedValue({
      content: "# Plain\n",
      size: 32,
      openPolicy: "direct",
    });
    appSetupState().showAllFiles = false;

    await openPath("/notes/plain.md");
    await openPath("/notes/notes/.draft.md");
    replaceEditorText("# Draft dirty\n");

    appState.watchEvents?.([
      { op: "rename", oldPath: "notes", path: "archive", isDir: true },
      { op: "rename", oldPath: "plain.md", path: ".plain.txt", isDir: false },
    ]);
    await settle();

    const draftTab = appSetupState().tabs.find(
      (tab: { path: string }) => tab.path === "archive/.draft.md",
    );
    expect(draftTab?.kind).toBe("workspace");
    expect(draftTab?.externalState).toBe("none");
    expect(draftTab?.text).toBe("# Draft dirty\n");

    const previewTab = appSetupState().tabs.find(
      (tab: { path: string }) => tab.path === ".plain.txt",
    );
    expect(previewTab?.kind).toBe("preview");

    await vi.advanceTimersByTimeAsync(1_200);
    expect(mocks.writeFile).toHaveBeenCalledWith(
      "archive/.draft.md",
      "# Draft dirty\n",
      1,
    );
  });

  it("copies Windows backslash absolute paths from tab context menus", async () => {
    await mountApp();
    await setupWorkspace({ "sub/a.md": "# Win\n" }, "C:\\Users\\alice\\ws");
    await openPath("C:\\Users\\alice\\ws\\sub\\a.md");

    mocks.popupNativeMenu.mockResolvedValueOnce("copy-path");
    tabNamed("a.md").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await settle();
    expect(mocks.copyText).toHaveBeenLastCalledWith(
      "C:\\Users\\alice\\ws\\sub\\a.md",
    );
  });

  it("copies Windows drive-root absolute paths without double backslashes", async () => {
    await mountApp();
    await setupWorkspace({ "sub/b.md": "# Root\n" }, "C:\\");
    await openPath("C:\\sub\\b.md");
    mocks.popupNativeMenu.mockResolvedValueOnce("copy-path");
    tabNamed("b.md").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await settle();
    expect(mocks.copyText).toHaveBeenLastCalledWith("C:\\sub\\b.md");
  });
});
