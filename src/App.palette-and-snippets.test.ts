import type { WorkspaceSnippets } from "./services/mygo";
import { beforeEach, describe, expect, it, vi } from "vitest";

const slashMocks = vi.hoisted(() => ({ destroy: vi.fn() }));

vi.mock("./editor/slash", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./editor/slash")>();
  return {
    ...actual,
    createSlashMenu: (
      options: Parameters<typeof actual.createSlashMenu>[0],
    ) => {
      const controller = actual.createSlashMenu(options);
      return {
        ...controller,
        destroy() {
          slashMocks.destroy();
          controller.destroy();
        },
      };
    },
  };
});

const headingMocks = vi.hoisted(() => ({
  extract: vi.fn(),
  pending: vi.fn<() => Promise<void> | null>(() => null),
  actualExtract: null as
    | null
    | typeof import("./editor/headings").extractHeadingsWithStatus,
  actualPending: null as
    | null
    | typeof import("./editor/headings").pendingHeadingScanner,
}));

vi.mock("./editor/headings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./editor/headings")>();
  headingMocks.actualExtract = actual.extractHeadingsWithStatus;
  headingMocks.actualPending = actual.pendingHeadingScanner;
  headingMocks.extract.mockImplementation(actual.extractHeadingsWithStatus);
  headingMocks.pending.mockImplementation(actual.pendingHeadingScanner);
  return {
    ...actual,
    extractHeadingsWithStatus: (
      ...args: Parameters<typeof actual.extractHeadingsWithStatus>
    ) => headingMocks.extract(...args),
    pendingHeadingScanner: () => headingMocks.pending(),
  };
});

import {
  appSetupState,
  appState,
  button,
  closePalette,
  deferred,
  dialog,
  dialogButton,
  EditorView,
  editorView,
  folder,
  mocks,
  mountApp,
  openFile,
  openFolder,
  openPath,
  paletteAnnouncement,
  paletteInput,
  paletteOffers,
  paletteOptions,
  pressAppShortcut,
  pressMod,
  pressPaletteShortcut,
  replaceEditorText,
  settle,
  settlePaletteAnnouncement,
  setupAppTestHarness,
  setupWorkspace,
  sidebarButton,
  slashMenuElement,
  slashOption,
  tabElements,
  tabNamed,
  treeRow,
  typeIntoEditor,
  typePalette,
  typeSlashAtEnd,
} from "./test-app-harness";

setupAppTestHarness();

describe("command palette", () => {
  beforeEach(mountApp);

  it("runs a pinyin command against the saved selection and remembers it", async () => {
    await openFile("a.md", "Alpha selection here\n");
    const view = editorView();
    const start = view.state.doc.toString().indexOf("selection");
    view.focus();
    view.dispatch({ selection: { anchor: start, head: start + "selection".length } });
    await settle();

    pressPaletteShortcut("P");
    await settle();
    expect(paletteInput().value).toBe("");
    expect(paletteOptions().some((item) => item.textContent?.includes("加粗"))).toBe(
      true,
    );
    expect(paletteOptions().some((item) => item.textContent?.includes("设置"))).toBe(
      true,
    );
    expect(
      paletteOptions().some((item) => item.textContent?.includes("全文搜索")),
    ).toBe(true);
    expect(
      paletteOptions().some((item) => item.textContent?.includes("重命名")),
    ).toBe(false);

    typePalette("jiacu");
    await vi.waitFor(() =>
      expect(paletteOptions()[0]?.textContent ?? "").toContain("加粗"),
    );
    editorView().dispatch({ selection: { anchor: 0 } });
    paletteInput().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();

    expect(editorView().state.doc.toString()).toBe(
      "Alpha **selection** here\n",
    );
    expect(localStorage.getItem("nicole:commands:recent")).toContain(
      "format.bold",
    );

    pressPaletteShortcut("P");
    await settle();
    expect(paletteOptions()[0]?.textContent ?? "").toContain("加粗");
  });

  it("does not offer editor commands without a Markdown tab", async () => {
    await settle();
    expect(
      appState.host.querySelector('button[aria-label^="显示或隐藏大纲"]'),
    ).toBeNull();
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOptions().some((item) => item.textContent?.includes("打开文件夹"))).toBe(
      true,
    );
    expect(paletteOptions().some((item) => item.textContent?.includes("加粗"))).toBe(
      false,
    );
    expect(
      paletteOptions().some((item) => item.textContent?.includes("关闭标签页")),
    ).toBe(false);
    expect(
      paletteOptions().some((item) =>
        item.textContent?.includes("重新打开关闭的标签页"),
      ),
    ).toBe(false);
  });

  it("offers save and tab commands only when they can act", async () => {
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("立即保存")).toBe(true);
    expect(paletteOffers("关闭标签页")).toBe(true);
    expect(paletteOffers("下一个标签页")).toBe(false);
    expect(paletteOffers("上一个标签页")).toBe(false);
    expect(paletteOffers("重新打开关闭的标签页")).toBe(false);
    await closePalette();

    await openPath("/notes/b.md");
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("下一个标签页")).toBe(true);
    expect(paletteOffers("上一个标签页")).toBe(true);
    expect(paletteOffers("重新打开关闭的标签页")).toBe(false);
    await closePalette();

    pressAppShortcut("w");
    await settle();
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("立即保存")).toBe(true);
    expect(paletteOffers("关闭标签页")).toBe(true);
    expect(paletteOffers("下一个标签页")).toBe(false);
    expect(paletteOffers("上一个标签页")).toBe(false);
    expect(paletteOffers("重新打开关闭的标签页")).toBe(true);
  });

  it("lists workspace commands only with an open workspace", async () => {
    await settle();
    pressPaletteShortcut("P");
    await settle();
    for (const label of [
      "新建文件",
      "立即保存",
      "显示或隐藏侧栏",
      "下一个标签页",
      "上一个标签页",
      "重新打开关闭的标签页",
    ]) {
      expect(paletteOffers(label), label).toBe(false);
    }
    await closePalette();

    await openFolder();
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("新建文件")).toBe(true);
    expect(paletteOffers("显示或隐藏侧栏")).toBe(true);
    for (const label of [
      "立即保存",
      "下一个标签页",
      "上一个标签页",
      "重新打开关闭的标签页",
    ]) {
      expect(paletteOffers(label), label).toBe(false);
    }
  });

  it("hides save while a preview tab is active", async () => {
    await setupWorkspace({ "a.md": "# A\n", "cover.png": "png" });
    await openPath("/notes/a.md");
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("立即保存")).toBe(true);
    await closePalette();

    treeRow("cover.png").click();
    await settle();
    expect(tabNamed("cover.png").getAttribute("aria-selected")).toBe("true");
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("立即保存")).toBe(false);
    await closePalette();

    tabNamed("a.md").click();
    await settle();
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("立即保存")).toBe(true);
  });

  it("keeps save for a single-file Markdown tab without a workspace", async () => {
    await settle();
    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();

    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("立即保存")).toBe(true);
    expect(paletteOffers("新建文件")).toBe(false);
    expect(paletteOffers("显示或隐藏侧栏")).toBe(false);
    expect(paletteOffers("下一个标签页")).toBe(false);
    expect(paletteOffers("上一个标签页")).toBe(false);
    expect(paletteOffers("重新打开关闭的标签页")).toBe(false);
    await closePalette();

    pressAppShortcut("w");
    await settle();
    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("重新打开关闭的标签页")).toBe(false);
  });

  it("lists markdown files with recent ones first and reuses an open tab", async () => {
    vi.useFakeTimers();
    await setupWorkspace({
      "a.md": "# A\n",
      "b.md": "# B\n",
      "notes/c.md": "# C\n",
    });
    await openPath("/notes/b.md");
    await openPath("/notes/a.md");
    tabNamed("b.md");
    await settle();

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "p",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(paletteInput().value).toBe("");
    expect(mocks.listFiles).toHaveBeenCalled();
    const labels = paletteOptions().map((item) =>
      item.querySelector(".truncate")?.textContent,
    );
    expect(labels).toEqual(["a.md", "b.md", "c.md"]);

    const bOption = paletteOptions().find((item) =>
      item.textContent?.includes("b.md"),
    );
    bOption!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();
    expect(tabElements().length).toBe(2);
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");

    await vi.advanceTimersByTimeAsync(500);
    await settle();
    const latest = mocks.saveWorkspaceTabs.mock.calls.at(-1);
    expect(latest?.[0]).toBe("/notes");
    expect(latest?.[3]).toEqual(["b.md", "a.md"]);
  });

  it("restores the recent file order from tabs.json after switching roots", async () => {
    vi.useFakeTimers();
    const stored = new Map<
      string,
      {
        tabs: import("./services/backend").StoredTab[];
        active: string;
        recentFiles?: string[];
      }
    >();
    mocks.getWorkspaceTabs.mockImplementation(
      async (root: string) => stored.get(root) ?? { tabs: [], active: "" },
    );
    mocks.saveWorkspaceTabs.mockImplementation(
      async (
        root: string,
        tabs: import("./services/backend").StoredTab[],
        active: string,
        recentFiles: string[],
      ) => {
        stored.set(root, { tabs, active, recentFiles });
      },
    );
    await setupWorkspace({
      "a.md": "# A\n",
      "b.md": "# B\n",
      "c.md": "# C\n",
    });
    mocks.openFolder.mockImplementation(async (path: string) =>
      folder(path, path === "/notes" ? 1 : 2),
    );
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.saveWorkspaceTabs.mock.calls.at(-1)?.[3]).toEqual([
      "b.md",
      "a.md",
    ]);

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    dialogButton("切换").click();
    await settle();
    expect(stored.get("/notes")?.recentFiles).toEqual(["b.md", "a.md"]);

    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();

    pressAppShortcut("p");
    await settle();
    const labels = paletteOptions().map((item) =>
      item.querySelector(".truncate")?.textContent,
    );
    expect(labels).toEqual(["b.md", "a.md", "c.md"]);
  });

  it("lists headings by level and jumps to the selected line", async () => {
    const text = "# One\n\n## Two\n\n### Three\n";
    await openFile("a.md", text);
    const view = editorView();
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    const dispatch = vi.spyOn(view, "dispatch");
    pressPaletteShortcut("O");
    await settle();
    expect(paletteInput().value).toBe("");
    expect(paletteOptions().map((item) => item.textContent)).toEqual([
      expect.stringContaining("One"),
      expect.stringContaining("Two"),
      expect.stringContaining("Three"),
    ]);
    expect(paletteOptions()[1]?.getAttribute("style")).toContain(
      "padding-left: 20px",
    );

    paletteOptions()[1]!.dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    await settle();
    expect(editorView().state.selection.main.head).toBe(text.indexOf("## Two"));
    expect(scroll).toHaveBeenCalledWith(text.indexOf("## Two"), {
      y: "start",
    });
    const scrollEffect = scroll.mock.results[0]?.value;
    expect(
      dispatch.mock.calls.some(([spec]) => spec?.effects === scrollEffect),
    ).toBe(true);
    expect(
      editorView().dom.contains(document.activeElement),
    ).toBe(true);
  });

  it("extracts headings on the first heading mode and caches them", async () => {
    await openFile("a.md", "# Old\n");
    pressAppShortcut("p");
    await settle();
    expect(paletteInput().value).toBe("");
    expect(headingMocks.extract).not.toHaveBeenCalled();

    typePalette("@");
    await settle();
    expect(headingMocks.extract).toHaveBeenCalledTimes(1);
    expect(paletteInput().value).toBe("");
    expect(paletteOptions().map((item) => item.textContent)).toEqual([
      expect.stringContaining("Old"),
    ]);

    pressAppShortcut("p");
    await settle();
    pressAppShortcut("O", true);
    await settle();
    expect(headingMocks.extract).toHaveBeenCalledTimes(1);
    expect(paletteOptions().map((item) => item.textContent)).toEqual([
      expect.stringContaining("Old"),
    ]);
  });

  it("closes the palette when an external load changes the active document", async () => {
    await openFile("a.md", "# One\n\n## Two\n");
    pressPaletteShortcut("O");
    await settle();
    expect(paletteInput()).not.toBeNull();

    mocks.readFile.mockResolvedValue(
      "Intro paragraph\n\n# One\n\n## Two\n",
    );
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    await vi.waitFor(() => {
      expect(
        document.querySelector(
          '[role="combobox"][aria-label^="命令面板"]',
        ),
      ).toBeNull();
    });
  });

  it("does not jump to a heading position after an external change", async () => {
    const text = "# One\n\n## Two\n";
    await openFile("a.md", text);
    pressPaletteShortcut("O");
    await settle();
    const two = paletteOptions().find((item) =>
      item.textContent?.includes("Two"),
    );
    if (!two) throw new Error("heading option not found");

    const updated = `Intro paragraph\n\n${text}`;
    replaceEditorText(updated);
    const headAfterChange = editorView().state.selection.main.head;
    two.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();

    expect(editorView().state.doc.toString()).toBe(updated);
    expect(editorView().state.selection.main.head).toBe(headAfterChange);
  });

  it("does not run an editor command against stale selection positions", async () => {
    await openFile("a.md", "abc def\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: 4, head: 7 } });
    await settle();

    pressPaletteShortcut("P");
    await settle();
    typePalette("jiacu");
    await vi.waitFor(() => {
      expect(paletteOptions()[0]?.textContent ?? "").toContain("加粗");
    });
    const bold = paletteOptions()[0]!;

    const updated = "XXXX abc def\n";
    replaceEditorText(updated);
    bold.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();

    expect(editorView().state.doc.toString()).toBe(updated);
  });

  it("reports a partial heading extraction", async () => {
    await openFile("a.md", "# A\n");
    headingMocks.extract.mockReturnValueOnce({
      headings: [{ level: 1, text: "A", position: 0, line: 1 }],
      complete: false,
    });
    pressPaletteShortcut("O");
    await settle();
    expect(document.body.textContent).toContain(
      "文档较大，部分标题尚未解析",
    );
  });

  it("closes the palette on external change racing with pending heading scanner hydration", async () => {
    await openFile("a.md", "# Old\n\n## Tail\n");
    const pendingLoad = deferred<void>();
    headingMocks.pending.mockReturnValue(pendingLoad.promise);
    headingMocks.extract.mockReturnValueOnce({
      headings: [{ level: 1, text: "Old", position: 0, line: 1 }],
      complete: false,
    });
    try {
      pressPaletteShortcut("O");
      await settle();
      expect(
        document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
      ).not.toBeNull();

      const view = editorView();
      headingMocks.pending.mockReturnValue(null);
      pendingLoad.resolve();
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "# New\n\n## Fresh\n" },
      });
      await settle();

      expect(
        document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
      ).toBeNull();
    } finally {
      if (headingMocks.actualExtract) {
        headingMocks.extract.mockImplementation(headingMocks.actualExtract);
      }
      if (headingMocks.actualPending) {
        headingMocks.pending.mockImplementation(headingMocks.actualPending);
      }
    }
  });

  it("retries heading extraction on mode switch after a failed scanner load", async () => {
    await openFile("a.md", "# Alpha\n\n## Beta\n");
    const failedLoad = deferred<void>();
    headingMocks.pending.mockReturnValue(failedLoad.promise);
    headingMocks.extract.mockReturnValueOnce({
      headings: [{ level: 1, text: "Alpha", position: 0, line: 1 }],
      complete: false,
    });
    try {
      pressPaletteShortcut("O");
      await settle();
      expect(document.body.textContent).toContain("文档较大，部分标题尚未解析");

      headingMocks.pending.mockReturnValue(null);
      failedLoad.reject(new Error("chunk failed"));
      await settle();

      pressAppShortcut("P", true);
      await settle();
      pressAppShortcut("O", true);
      await settle();
      expect(paletteOptions().map((item) => item.textContent)).toEqual([
        expect.stringContaining("Alpha"),
        expect.stringContaining("Beta"),
      ]);
      expect(document.body.textContent).not.toContain("文档较大，部分标题尚未解析");
    } finally {
      if (headingMocks.actualExtract) {
        headingMocks.extract.mockImplementation(headingMocks.actualExtract);
      }
      if (headingMocks.actualPending) {
        headingMocks.pending.mockImplementation(headingMocks.actualPending);
      }
    }
  });

  it("switches modes with shortcuts while keeping the query", async () => {
    await openFile("a.md", "# Heading\n");
    pressAppShortcut("p");
    await settle();
    typePalette("a");
    await settle();

    const command = pressAppShortcut("P", true);
    await settle();
    expect(command.defaultPrevented).toBe(true);
    expect(paletteInput().value).toBe("a");
    expect(paletteInput().getAttribute("aria-label")).toContain("命令");

    pressAppShortcut("O", true);
    await settle();
    expect(paletteInput().value).toBe("a");
    expect(paletteInput().getAttribute("aria-label")).toContain("标题");

    const file = pressAppShortcut("p");
    await settle();
    expect(file.defaultPrevented).toBe(true);
    expect(paletteInput().value).toBe("a");
    expect(paletteInput().getAttribute("aria-label")).toContain("文件名");

    pressAppShortcut("p");
    await settle();
    expect(paletteInput().value).toBe("a");
    expect(paletteInput().getAttribute("aria-label")).toContain("文件名");
  });

  it("announces modes switched by palette shortcuts", async () => {
    await openFile("a.md", "# Heading\n");
    pressAppShortcut("p");
    await settle();
    const region = paletteAnnouncement();
    vi.useFakeTimers();
    await settlePaletteAnnouncement();
    expect(region.textContent).toBe("");

    pressAppShortcut("P", true);
    await settlePaletteAnnouncement();
    expect(region.textContent).toBe("命令模式");

    pressAppShortcut("O", true);
    await settlePaletteAnnouncement();
    expect(region.textContent).toBe("标题模式");

    pressAppShortcut("p");
    await settlePaletteAnnouncement();
    expect(region.textContent).toBe("文件模式");

    pressAppShortcut("p");
    await settle();
    expect(region.textContent).toBe("");
    await settlePaletteAnnouncement();
    expect(region.textContent).toBe("文件模式");
  });

  it("does not close the tab with the palette open outside the input", async () => {
    await openFile();
    pressAppShortcut("p");
    await settle();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    pressAppShortcut("w");
    await settle();
    expect(tabElements().length).toBe(1);
    expect(paletteInput()).not.toBeNull();
  });

  it("does not open the palette while a modal dialog is showing", async () => {
    await openFile();
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()).not.toBeNull();

    pressAppShortcut("p");
    pressAppShortcut("P", true);
    pressAppShortcut("O", true);
    await settle();

    expect(dialog()).not.toBeNull();
    expect(
      document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
    ).toBeNull();
  });

  it("closes popovers when opened and consumes Escape itself", async () => {
    await openFile();
    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();

    pressPaletteShortcut("P");
    await settle();
    expect(slashMenuElement()).toBeNull();
    expect(paletteInput()).not.toBeNull();

    paletteInput().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(
      document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
    ).toBeNull();
    expect(editorView().state.doc.toString()).toBe("# A\n/");
  });

  it("closes the compact mode menu before opening the palette", async () => {
    const originalWidth = window.innerWidth;
    try {
      await openFile();
      window.innerWidth = 700;
      window.dispatchEvent(new Event("resize"));
      await settle();
      const modeButton = appState.host.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"]',
      );
      expect(modeButton).not.toBeNull();
      modeButton!.click();
      await settle();
      expect(appState.host.querySelector('[role="menu"]')).not.toBeNull();

      pressPaletteShortcut("P");
      await settle();
      expect(appState.host.querySelector('[role="menu"]')).toBeNull();
      expect(paletteInput()).not.toBeNull();
    } finally {
      window.innerWidth = originalWidth;
      window.dispatchEvent(new Event("resize"));
      await settle();
    }
  });

});

describe("slash menu with tabs", () => {
  beforeEach(mountApp);

  it("destroys the previous slash controller when switching tabs", async () => {
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");

    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();

    const destroyedBefore = slashMocks.destroy.mock.calls.length;
    tabNamed("a.md").click();
    await settle();
    expect(slashMenuElement()).toBeNull();
    expect(slashMocks.destroy.mock.calls.length).toBe(destroyedBefore + 1);
  });

  it("closes the slash menu when an external change replaces the document", async () => {
    vi.useFakeTimers();
    await openFile("a.md", "# A\n");
    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalled();

    appState.openFileText = "# Disk\n";
    mocks.readFile.mockResolvedValue(appState.openFileText);
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();

    expect(slashMenuElement()).toBeNull();
    expect(editorView().state.doc.toString()).toBe("# Disk\n");
  });

  it("closes the slash menu and recreates it when switching tabs", async () => {
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");

    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();

    tabNamed("a.md").click();
    await settle();
    expect(slashMenuElement()).toBeNull();

    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();
  });

  it("keeps slash commands and format shortcuts on a restored tab", async () => {
    await setupWorkspace({ "a.md": "one\ntwo\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();

    const view = editorView();
    view.dispatch({ changes: { from: 0, insert: "X" } });
    expect(view.state.doc.toString()).toBe("Xone\ntwo\n");

    tabNamed("b.md").click();
    await settle();
    tabNamed("a.md").click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("Xone\ntwo\n");

    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();

    editorView().contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(slashMenuElement()).toBeNull();

    const restored = editorView();
    restored.dispatch({ selection: { anchor: 1, head: 4 } });
    pressMod("b", "KeyB", "macos");
    await settle();
    expect(restored.state.doc.toString()).toContain("X**one**\ntwo\n");
  });
});

describe("workspace user templates", () => {
  beforeEach(mountApp);

  it("loads a template from slash and saves the document as one undo step", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 9, 12, 0));
    await openFile("a.md", "");
    mocks.listSnippets.mockResolvedValue({
      snippets: [
        {
          id: "snippet:letter.md",
          label: "letter",
          body: "{{date}}\n{{cursor}}x",
        },
      ],
      warnings: [],
    });
    expect(mocks.listSnippets).not.toHaveBeenCalled();

    typeSlashAtEnd();
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledWith(1);

    typeIntoEditor("letter");
    await settle();
    const option = slashOption("letter");
    expect(option).not.toBeUndefined();
    option!.click();
    await settle();

    expect(editorView().state.doc.toString()).toBe("2026-11-09\nx");
    expect(editorView().state.selection.main.head).toBe(11);

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith(
      "a.md",
      "2026-11-09\nx",
      1,
    );

    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(editorView().state.doc.toString()).toBe("/letter");
    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(editorView().state.doc.toString()).toBe("");
  });

  it("shows loading for a template-only slash query and reveals it in the open menu", async () => {
    await openFile("a.md", "");
    const snapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValue(snapshot.promise);

    typeSlashAtEnd();
    await settle();
    typeIntoEditor("letter");
    await settle();

    expect(slashMenuElement()).not.toBeNull();
    expect(slashMenuElement()?.textContent).toContain("正在读取用户模板");
    expect(slashOption("letter")).toBeUndefined();

    snapshot.resolve({
      snippets: [
        { id: "snippet:letter.md", label: "letter", body: "Hi{{cursor}}!" },
      ],
      warnings: [],
    });
    await settle();

    expect(slashMenuElement()?.textContent).not.toContain("正在读取用户模板");
    const option = slashOption("letter");
    expect(option).not.toBeUndefined();
    option!.click();
    await settle();

    expect(editorView().state.doc.toString()).toBe("Hi!");
    expect(editorView().state.selection.main.head).toBe(2);
  });

  it("closes a loading slash menu only after an empty snapshot arrives", async () => {
    await openFile("a.md", "");
    const snapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValue(snapshot.promise);

    typeSlashAtEnd();
    await settle();
    typeIntoEditor("zzz");
    await settle();
    expect(slashMenuElement()?.textContent).toContain("正在读取用户模板");

    snapshot.resolve({ snippets: [], warnings: [] });
    await settle();

    expect(slashMenuElement()).toBeNull();
    expect(editorView().state.doc.toString()).toBe("/zzz");
  });

  it("lets Enter behave as normal input while the slash menu is loading", async () => {
    await openFile("a.md", "");
    const snapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValue(snapshot.promise);

    typeSlashAtEnd();
    await settle();
    typeIntoEditor("letter");
    await settle();
    expect(slashOption("letter")).toBeUndefined();

    editorView().contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();

    expect(slashMenuElement()).toBeNull();
    expect(editorView().state.doc.toString()).toBe("/letter\n");

    snapshot.resolve({
      snippets: [
        { id: "snippet:letter.md", label: "letter", body: "Hi" },
      ],
      warnings: [],
    });
    await settle();

    expect(slashMenuElement()).toBeNull();
    expect(editorView().state.doc.toString()).toBe("/letter\n");
  });

  it("keeps a template hidden while composition input continues", async () => {
    await openFile("a.md", "");
    const snapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValue(snapshot.promise);

    typeSlashAtEnd();
    await settle();
    const content = editorView().contentDOM;
    content.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    typeIntoEditor("letter", true);
    await settle();

    snapshot.resolve({
      snippets: [
        { id: "snippet:letters.md", label: "letters", body: "Hi" },
      ],
      warnings: [],
    });
    await settle();
    expect(slashOption("letters")).toBeUndefined();

    typeIntoEditor("s", true);
    await settle();
    expect(slashOption("letters")).toBeUndefined();

    content.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await settle();
    expect(slashOption("letters")).not.toBeUndefined();
  });

  it("invalidates a pending slash snapshot when the menu closes", async () => {
    await openFile("a.md", "");
    const snapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValue(snapshot.promise);

    typeSlashAtEnd();
    await settle();
    typeIntoEditor("letter");
    await settle();
    editorView().contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(slashMenuElement()).toBeNull();

    snapshot.resolve({
      snippets: [{ id: "snippet:letter.md", label: "letter", body: "Hi" }],
      warnings: ["用户模板“late-slash.md”超过 64 KiB，已跳过"],
    });
    await settle();

    expect(slashMenuElement()).toBeNull();
    expect(appState.host.textContent).not.toContain("late-slash.md");
  });

  it("invalidates a pending palette snapshot when the panel closes", async () => {
    await openFile("a.md", "");
    const snapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValue(snapshot.promise);

    pressPaletteShortcut("P");
    await settle();
    typePalette("letter");
    await settle();
    expect(dialog()?.textContent).toContain("正在读取用户模板");
    await closePalette();
    expect(dialog()).toBeNull();

    snapshot.resolve({
      snippets: [{ id: "snippet:letter.md", label: "letter", body: "Hi" }],
      warnings: ["用户模板“late-palette.md”超过 64 KiB，已跳过"],
    });
    await settle();

    expect(dialog()).toBeNull();
    expect(appState.host.textContent).not.toContain("late-palette.md");
  });

  it("rejects a same-root response from the preceding slash menu", async () => {
    await openFile("a.md", "");
    const oldSnapshot = deferred<WorkspaceSnippets>();
    const newSnapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets
      .mockReturnValueOnce(oldSnapshot.promise)
      .mockReturnValueOnce(newSnapshot.promise);

    typeSlashAtEnd();
    await settle();
    editorView().contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    typeIntoEditor(" ");
    typeSlashAtEnd();
    typeIntoEditor("letter");
    await settle();
    expect(slashMenuElement()?.textContent).toContain("正在读取用户模板");

    oldSnapshot.resolve({
      snippets: [{ id: "snippet:letter.md", label: "letter", body: "old" }],
      warnings: ["用户模板“old-menu.md”超过 64 KiB，已跳过"],
    });
    await settle();
    expect(slashOption("letter")).toBeUndefined();
    expect(appState.host.textContent).not.toContain("old-menu.md");

    newSnapshot.resolve({
      snippets: [{ id: "snippet:letter.md", label: "letter", body: "fresh" }],
      warnings: [],
    });
    await settle();
    const option = slashOption("letter");
    expect(option).not.toBeUndefined();
    option!.click();
    await settle();

    expect(editorView().state.doc.toString()).toBe("/ fresh");
  });

  it("does not leak a late same-name template into the next root's menu", async () => {
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    const oldSnapshot = deferred<WorkspaceSnippets>();
    const newSnapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets
      .mockReturnValueOnce(oldSnapshot.promise)
      .mockReturnValueOnce(newSnapshot.promise);

    typeSlashAtEnd();
    await settle();
    typeIntoEditor("same");
    await settle();
    expect(slashMenuElement()?.textContent).toContain("正在读取用户模板");

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/second", 2));
    sidebarButton("切换文件夹").click();
    await settle();
    dialogButton("切换").click();
    await settle();
    expect(mocks.openFolder).toHaveBeenLastCalledWith("/second");

    const row = appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]');
    expect(row).not.toBeNull();
    row!.click();
    await settle();
    typeSlashAtEnd();
    await settle();
    typeIntoEditor("same");
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledTimes(2);
    expect(mocks.listSnippets).toHaveBeenLastCalledWith(2);
    expect(slashMenuElement()?.textContent).toContain("正在读取用户模板");

    oldSnapshot.resolve({
      snippets: [{ id: "snippet:same.md", label: "same", body: "old-root" }],
      warnings: [],
    });
    await settle();
    expect(slashOption("same")).toBeUndefined();
    expect(editorView().state.doc.toString()).toBe("# A\n/same");

    newSnapshot.resolve({
      snippets: [{ id: "snippet:same.md", label: "same", body: "new-root" }],
      warnings: [],
    });
    await settle();
    const option = slashOption("same");
    expect(option).not.toBeUndefined();
    option!.click();
    await settle();

    expect(editorView().state.doc.toString()).toBe("# A\nnew-root");
  });

  it("ignores a late snapshot after the workspace closes", async () => {
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    const oldSnapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValueOnce(oldSnapshot.promise);

    typeSlashAtEnd();
    await settle();
    typeIntoEditor("same");
    await settle();
    expect(slashMenuElement()?.textContent).toContain("正在读取用户模板");

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    expect(mocks.closeWorkspace).toHaveBeenCalledOnce();
    expect(slashMenuElement()).toBeNull();
    expect(appSetupState().paletteMenuCommands).toHaveLength(0);

    oldSnapshot.resolve({
      snippets: [{ id: "snippet:same.md", label: "same", body: "old-root" }],
      warnings: [],
    });
    await settle();
    expect(slashMenuElement()).toBeNull();

    await openFile("a.md", "# A\n");
    typeSlashAtEnd();
    await settle();
    typeIntoEditor("same");
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledTimes(2);
    expect(slashOption("same")).toBeUndefined();
  });

  it("runs a template from the command palette against the pre-open selection", async () => {
    await openFile("a.md", "start\n");
    mocks.listSnippets.mockResolvedValue({
      snippets: [
        {
          id: "snippet:frame.md",
          label: "frame",
          body: "《{{cursor}}》",
        },
      ],
      warnings: [],
    });
    const view = editorView();
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    await settle();

    pressPaletteShortcut("P");
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledWith(1);

    typePalette("frame");
    await settle();
    await vi.waitFor(() => expect(paletteOffers("frame")).toBe(true));

    editorView().dispatch({ selection: { anchor: 0 } });
    paletteInput().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();

    expect(editorView().state.doc.toString()).toBe("《》\n");
    expect(editorView().state.selection.main.head).toBe(1);
    expect(localStorage.getItem("nicole:commands:recent")).toContain(
      "snippet:frame.md",
    );
    expect(appSetupState().paletteMenuCommands).toHaveLength(0);
    expect(appSetupState().workspaceSnippetCommands).toHaveLength(0);
  });

  it("releases the rendered palette snapshot on close and root switch", async () => {
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    mocks.listSnippets.mockResolvedValue({
      snippets: [{ id: "snippet:letter.md", label: "letter", body: "body" }],
      warnings: [],
    });

    pressPaletteShortcut("P");
    await settle();
    typePalette("letter");
    await settle();
    expect(paletteOffers("letter")).toBe(true);
    expect(
      appSetupState().paletteMenuCommands.some(
        (command: { id: string }) => command.id === "snippet:letter.md",
      ),
    ).toBe(true);

    await closePalette();
    expect(appSetupState().paletteMenuCommands).toHaveLength(0);
    expect(appSetupState().workspaceSnippetCommands).toHaveLength(0);

    pressPaletteShortcut("P");
    await settle();
    typePalette("letter");
    await settle();
    expect(paletteOffers("letter")).toBe(true);
    await closePalette();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/second", 2));
    sidebarButton("切换文件夹").click();
    await settle();
    dialogButton("切换").click();
    await settle();

    expect(appSetupState().paletteMenuCommands).toHaveLength(0);
    expect(appSetupState().workspaceSnippetCommands).toHaveLength(0);
  });

  it("refreshes on every open and ignores a snapshot from the previous root", async () => {
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    const oldSnapshot = deferred<WorkspaceSnippets>();
    const freshSnapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets
      .mockReturnValueOnce(oldSnapshot.promise)
      .mockReturnValueOnce(freshSnapshot.promise)
      .mockResolvedValue({ snippets: [], warnings: [] });

    pressPaletteShortcut("P");
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledWith(1);
    await closePalette();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/second", 2));
    sidebarButton("切换文件夹").click();
    await settle();
    dialogButton("切换").click();
    await settle();
    expect(mocks.openFolder).toHaveBeenLastCalledWith("/second");

    const row = appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]');
    expect(row).not.toBeNull();
    row!.click();
    await settle();

    pressPaletteShortcut("P");
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledTimes(2);
    expect(mocks.listSnippets).toHaveBeenLastCalledWith(2);

    oldSnapshot.resolve({
      snippets: [{ id: "snippet:old.md", label: "旧模板", body: "old" }],
      warnings: [],
    });
    await settle();
    expect(paletteOffers("旧模板")).toBe(false);

    freshSnapshot.resolve({
      snippets: [{ id: "snippet:fresh.md", label: "新模板", body: "fresh" }],
      warnings: [],
    });
    await settle();
    expect(paletteOffers("新模板")).toBe(true);

    await closePalette();
    pressPaletteShortcut("P");
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledTimes(3);
  });

  it("shows warnings and keeps built-in slash commands", async () => {
    await openFile("a.md", "");
    mocks.listSnippets.mockResolvedValue({
      snippets: [],
      warnings: ["用户模板“bad.md”超过 64 KiB，已跳过"],
    });

    typeSlashAtEnd();
    await settle();

    expect(appState.host.textContent).toContain("bad.md");
    expect(slashOption("标题 1")).not.toBeUndefined();
    expect(slashOption("bad")).toBeUndefined();
  });

  it("uses a template in a single-file tab while the root is open", async () => {
    await setupWorkspace({});
    await openPath("/tmp/single.md");
    dialogButton("只打开这个文件").click();
    await settle();

    mocks.listSnippets.mockResolvedValue({
      snippets: [
        { id: "snippet:sign.md", label: "sign", body: "-- {{cursor}}" },
      ],
      warnings: [],
    });

    typeSlashAtEnd();
    await settle();
    expect(mocks.listSnippets).toHaveBeenCalledWith(1);
    typeIntoEditor("sign");
    await settle();
    const option = slashOption("sign");
    expect(option).not.toBeUndefined();
    option!.click();
    await settle();

    expect(editorView().state.doc.toString()).toBe("# Single\n-- ");
    expect(editorView().state.selection.main.head).toBe(12);
  });

  it("does not interrupt palette IME input when templates arrive", async () => {
    await openFile("a.md", "");
    const snapshot = deferred<WorkspaceSnippets>();
    mocks.listSnippets.mockReturnValue(snapshot.promise);

    pressPaletteShortcut("P");
    await settle();
    const input = paletteInput();
    typePalette("letter");
    await settle();
    expect(dialog()?.textContent).toContain("正在读取用户模板");
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    snapshot.resolve({
      snippets: [{ id: "snippet:letter.md", label: "letter", body: "X" }],
      warnings: [],
    });
    await settle();

    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("letter");
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(editorView().state.doc.toString()).toBe("");
    expect(paletteOffers("letter")).toBe(true);

    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await settle();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(editorView().state.doc.toString()).toBe("X");
  });
});
