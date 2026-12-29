import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  appSetupState,
  appState,
  button,
  buttons,
  defaultSettings,
  deferred,
  dialog,
  dialogButton,
  editorView,
  entry,
  folder,
  mocks,
  mountApp,
  mountAppWithApi,
  openFile,
  openFolder,
  openPath,
  paletteInput,
  paletteOptions,
  pressAppShortcut,
  pressPaletteShortcut,
  recentOpenButton,
  replaceEditorText,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  sidebarButton,
  tabElements,
  tabNamed,
  typePalette,
  withViewportWidth,
} from "./test-app-harness";

setupAppTestHarness();

describe("application shell", () => {
  it("starts with the empty workspace and opens a folder", async () => {
    await mountApp();
    await settle();
    expect(appState.host.textContent).toContain("开始写作");
    expect(appState.host.textContent).toContain("打开一个文件夹作为工作区");
    expect(appState.host.querySelector("aside")).toBeNull();

    appState.tree = [entry("a.md", "a.md")];
    await openFolder();
    expect(mocks.pickFolder).toHaveBeenCalledOnce();
    expect(mocks.openFolder).toHaveBeenCalledWith("/notes");
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
    expect(appState.host.textContent).toContain("a.md");
  });

  it("shows the last folder as missing only for the fixed missing-folder error", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/gone"] }));
    mocks.openFolder.mockRejectedValue(
      new Error("workspace: folder does not exist"),
    );
    await mountApp();
    expect(mocks.openFolder).toHaveBeenCalledWith("/gone");
    expect(appState.host.textContent).toContain("上次打开的文件夹“gone”已不存在");
    expect(appState.host.textContent).not.toContain("workspace: folder does not exist");
  });

  it("does not mark the last folder missing for other startup failures", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/blocked"] }));
    mocks.openFolder.mockRejectedValue(new Error("open /blocked: permission denied"));
    await mountApp();

    const open = appState.host.querySelector<HTMLButtonElement>(
      '[data-recent-item] button[aria-label^="打开 "]',
    )!;
    expect(open.disabled).toBe(false);
    expect(open.getAttribute("aria-label")).not.toContain("已不存在");
    expect(appState.host.textContent).not.toContain("上次打开的文件夹");
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");
    expect(appState.host.textContent).not.toContain("permission denied");
    expect(
      appState.host
        .querySelector<HTMLElement>("footer span[title]")
        ?.getAttribute("title"),
    ).toBe("open /blocked: permission denied");
  });

  it("keeps a folder-open detail notice visible for eight seconds", async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/blocked"],
      workspaceClosed: true,
    }));
    mocks.openFolder.mockRejectedValue(new Error("permission denied"));
    await mountApp();

    appState.host
      .querySelector<HTMLButtonElement>(
        '[data-recent-item] button[aria-label^="打开 "]',
      )!
      .click();
    await settle();
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");

    await vi.advanceTimersByTimeAsync(7999);
    await settle();
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");

    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(appState.host.textContent).not.toContain("没有权限打开这个文件夹");
  });

  it("does not show a notice when there is nothing to reopen", async () => {
    await mountApp();
    await openFolder();
    const reopen = pressAppShortcut("T", true);
    await settle();
    expect(reopen.defaultPrevented).toBe(true);
    expect(appState.host.textContent).not.toContain("没有可重新打开的标签页");
  });

  it("clears an open-failure notice when the retry succeeds", async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/blocked"],
      workspaceClosed: true,
    }));
    mocks.openFolder.mockRejectedValueOnce(new Error("permission denied"));
    await mountApp();

    recentOpenButton().click();
    await settle();
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    mocks.openFolder.mockResolvedValueOnce(folder("/blocked"));
    recentOpenButton().click();
    await settle();

    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).not.toContain("没有权限打开这个文件夹");
    expect(appState.host.querySelector("footer span[title]")).toBeNull();

    await vi.advanceTimersByTimeAsync(7000);
    await settle();
    expect(appState.host.textContent).not.toContain("没有权限打开这个文件夹");
  });

  it("keeps an unrelated notice that replaces an open failure", async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/blocked"],
      workspaceClosed: true,
    }));
    mocks.openFolder.mockRejectedValueOnce(new Error("permission denied"));
    await mountApp();

    recentOpenButton().click();
    await settle();
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");

    appState.dropHandler?.({ token: "image", x: 10, y: 10 });
    await settle();
    expect(appState.host.textContent).toContain("只能拖入一个文件夹");
    expect(appState.host.textContent).not.toContain("没有权限打开这个文件夹");

    mocks.openFolder.mockResolvedValueOnce(folder("/blocked"));
    recentOpenButton().click();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).toContain("只能拖入一个文件夹");

    await vi.advanceTimersByTimeAsync(2999);
    await settle();
    expect(appState.host.textContent).toContain("只能拖入一个文件夹");
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(appState.host.textContent).not.toContain("只能拖入一个文件夹");
  });

  it("clears the old notice timer when a later notice is shown", async () => {
    vi.useFakeTimers();
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/blocked"],
      workspaceClosed: true,
    }));
    mocks.openFolder.mockRejectedValueOnce(new Error("permission denied"));
    await mountApp();

    appState.host
      .querySelector<HTMLButtonElement>(
        '[data-recent-item] button[aria-label^="打开 "]',
      )!
      .click();
    await settle();
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    mocks.openFolder.mockResolvedValueOnce(folder("/blocked"));
    appState.host
      .querySelector<HTMLButtonElement>(
        '[data-recent-item] button[aria-label^="打开 "]',
      )!
      .click();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).not.toContain("没有权限打开这个文件夹");

    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    mocks.revealEntry.mockRejectedValueOnce(new Error("no such folder"));
    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.reveal-workspace",
      }),
    );
    await settle();
    expect(appState.host.textContent).toContain("无法显示：no such folder");

    await vi.advanceTimersByTimeAsync(2999);
    await settle();
    expect(appState.host.textContent).toContain("无法显示：no such folder");
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(appState.host.textContent).not.toContain("无法显示：no such folder");
  });

  it("keeps an open-failure notice when the switch dialog is cancelled", async () => {
    await mountApp();
    await openFile();
    mocks.pickFolder.mockRejectedValueOnce(
      new Error("dialog: native picker failed"),
    );
    sidebarButton("切换文件夹").click();
    await settle();
    expect(appState.host.textContent).toContain("打开文件夹失败，请稍后重试");

    mocks.pickFolder.mockResolvedValueOnce({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()?.textContent).toContain("切换到“second”");
    dialogButton("取消").click();
    await settle();

    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).toContain("打开文件夹失败，请稍后重试");
  });

  it("clears a drag-open failure when a later drag succeeds", async () => {
    await mountApp();
    await settle();
    mocks.openDroppedFolder.mockRejectedValueOnce(
      new Error('workspace: folder cannot be opened as a workspace: "/"'),
    );
    appState.dropHandler?.({
      token: "image",
      folderToken: "folder-drop",
      x: 10,
      y: 10,
    });
    await settle();
    expect(appState.host.textContent).toContain("不能把这个文件夹作为工作区");
    expect(appState.host.textContent).not.toContain("folder cannot be opened");
    expect(
      appState.host.querySelector<HTMLElement>("footer span[title]")?.getAttribute("title"),
    ).toBe('workspace: folder cannot be opened as a workspace: "/"');

    mocks.openDroppedFolder.mockResolvedValueOnce(folder("/dropped"));
    appState.dropHandler?.({
      token: "image",
      folderToken: "folder-drop",
      x: 10,
      y: 10,
    });
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).not.toContain("不能把这个文件夹作为工作区");
  });

  it("clears a picker failure when the picker later succeeds", async () => {
    await mountApp();
    await settle();
    mocks.pickFolder.mockRejectedValueOnce(
      new Error("dialog: native picker failed"),
    );
    button("打开文件夹").click();
    await settle();
    expect(appState.host.textContent).toContain("打开文件夹失败，请稍后重试");
    expect(appState.host.textContent).not.toContain("native picker failed");
    expect(
      appState.host.querySelector<HTMLElement>("footer span[title]")?.getAttribute("title"),
    ).toBe("dialog: native picker failed");

    mocks.pickFolder.mockResolvedValueOnce({ path: "/notes", canceled: false });
    mocks.openFolder.mockResolvedValueOnce(folder("/notes"));
    button("打开文件夹").click();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).not.toContain("打开文件夹失败，请稍后重试");
  });

  it("confirms a folder switch and keeps the current file on cancel", async () => {
    await mountApp();
    await openFile();
    expect(appState.host.textContent).toContain("a.md");

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()?.textContent).toContain("切换到“second”");
    expect(dialogButton("切换").className).toContain("button-primary");
    expect(dialogButton("切换").className).not.toContain(
      "border-[var(--accent-primary)]",
    );
    expect(dialogButton("取消").className).toContain("button-secondary");
    dialogButton("取消").click();
    await settle();

    expect(mocks.openFolder).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("a.md");
    expect(editorView().state.doc.toString()).toBe("# A\n");
  });

  it("switches folders without confirmation when no tabs will close", async () => {
    await mountApp();
    await openFolder();
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/second", 2));

    sidebarButton("切换文件夹").click();
    await settle();

    expect(dialog()).toBeNull();
    expect(mocks.openFolder).toHaveBeenLastCalledWith("/second");
    expect(appState.host.querySelector("aside")).not.toBeNull();
  });

  it("switches folders without confirmation when only a single-file tab is open", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/tmp/single.md");
    dialogButton("只打开这个文件").click();
    await settle();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/second", 2));
    sidebarButton("切换文件夹").click();
    await settle();

    expect(dialog()).toBeNull();
    expect(mocks.openFolder).toHaveBeenLastCalledWith("/second");
    expect(appState.host.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(tabNamed("single.md")).toBeDefined();
    expect(editorView().state.doc.toString()).toBe("# Single\n");
  });

  it("does not open two folder pickers at once", async () => {
    await mountApp();
    const pick = deferred<{ path: string; canceled: boolean }>();
    mocks.pickFolder.mockImplementation(() => pick.promise);
    button("打开文件夹").click();
    button("打开文件夹").click();
    await settle();
    expect(mocks.pickFolder).toHaveBeenCalledOnce();
    pick.resolve({ path: "/notes", canceled: true });
    await settle();
    expect(mocks.openFolder).not.toHaveBeenCalled();
  });

  it("keeps edits when the folder picker is canceled after a failed save", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockRejectedValue(new Error("read-only"));
    replaceEditorText("# Changed\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(appState.host.textContent).toContain("保存失败");

    mocks.pickFolder.mockResolvedValue({ path: "", canceled: true });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()).toBeNull();
    expect(editorView().state.doc.toString()).toBe("# Changed\n");
    expect(mocks.openFolder).toHaveBeenCalledTimes(1);
  });

  it("saves edits typed while the folder picker is open", async () => {
    await mountApp();
    await openFile();
    const pick = deferred<{ path: string; canceled: boolean }>();
    mocks.pickFolder.mockImplementation(() => pick.promise);
    mocks.openFolder.mockResolvedValue(folder("/second", 2));
    sidebarButton("切换文件夹").click();
    await settle();

    replaceEditorText("# Typed during picker\n");
    pick.resolve({ path: "/second", canceled: false });
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledWith(
      "a.md",
      "# Typed during picker\n",
      1,
    );
    expect(dialog()?.textContent).toContain("切换到“second”");
    dialogButton("切换").click();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledWith("/second");
  });

  it("uses a single document tab and switches modes", async () => {
    await mountApp();
    await openFile();
    expect(appState.host.querySelector('[role="tablist"]')?.textContent).toContain("a.md");
    expect(appState.host.querySelectorAll('[role="tab"]').length).toBe(1);

    const source = buttons("源码").find((item) => item.closest("header"));
    source!.click();
    await settle();
    expect(source?.getAttribute("aria-pressed")).toBe("true");
    expect(mocks.setEditorMode).toHaveBeenCalledOnce();
    expect(mocks.setEditorMode).toHaveBeenCalledWith("source");
  });
});

describe("single files and dialogs", () => {
  it("opens a single file as a tab without discarding the workspace tab", async () => {
    await mountApp();
    await openFile();
    replaceEditorText("# Edited\n");

    appState.pendingFiles = ["/tmp/other.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();

    expect(dialog()).toBeNull();
    const tabNames = [...appState.host.querySelectorAll('[role="tab"]')].map(
      (tab) => tab.textContent ?? "",
    );
    expect(tabNames.some((name) => name.includes("a.md"))).toBe(true);
    expect(tabNames.some((name) => name.includes("other.md"))).toBe(true);
    expect(appState.host.querySelectorAll(".cm-editor").length).toBe(1);
  });

  it("dismisses a system-opened file when the dialog is canceled", async () => {
    await mountApp();
    await settle();
    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("取消").click();
    await settle();

    expect(mocks.dismissOfferedFile.mock.calls.at(-1)?.[0]).toBe("/tmp/single.md");
    expect(mocks.acceptSingleFile).not.toHaveBeenCalled();
  });

  it("opens a file outside the workspace after confirmation and saves it", async () => {
    await mountApp();
    vi.useFakeTimers();
    await settle();
    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    expect(dialog()?.textContent).toContain("这个文件不在已打开的文件夹中");
    dialogButton("只打开这个文件").click();
    await settle();

    expect(mocks.acceptSingleFile.mock.calls.at(-1)?.[0]).toBe("/tmp/single.md");
    expect(mocks.readSingleFile).toHaveBeenCalledWith("/tmp/single.md");
    expect(appState.host.textContent).toContain("这个文件不在已打开的文件夹中");
    expect(appState.host.querySelector('[role="tab"]')?.textContent).toContain("single.md");

    replaceEditorText("# Single edited\n");
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeSingleFile).toHaveBeenCalledWith(
      "/tmp/single.md",
      "# Single edited\n",
    );
  });


  it("keeps the outline toggle and close-tab command for a single-file tab", async () => {
    await mountApp();
    await settle();
    expect(
      appState.host.querySelector('button[aria-label^="显示或隐藏大纲"]'),
    ).toBeNull();

    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();

    expect(appState.host.textContent).not.toContain("开始写作");
    const outline = appState.host.querySelector<HTMLButtonElement>(
      'button[aria-label^="显示或隐藏大纲"]',
    );
    expect(outline).not.toBeNull();
    expect(outline!.disabled).toBe(false);

    pressPaletteShortcut("P");
    await settle();
    typePalette("标签页");
    await settle();
    expect(
      paletteOptions().some((item) => item.textContent?.includes("关闭标签页")),
    ).toBe(true);
    expect(
      paletteOptions().some((item) =>
        item.textContent?.includes("重新打开关闭的标签页"),
      ),
    ).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await settle();

    const close = pressAppShortcut("w");
    await settle();
    expect(close.defaultPrevented).toBe(true);
    expect(appState.host.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/tmp/single.md");
    expect(appState.host.textContent).toContain("开始写作");
    expect(
      appState.host.querySelector('button[aria-label^="显示或隐藏大纲"]'),
    ).toBeNull();
  });

  it("opens a single-file tab even when another tab has a save failure", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockRejectedValue(new Error("read-only"));
    replaceEditorText("# Unsaved\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();

    expect(dialog()).toBeNull();
    expect(mocks.acceptSingleFile.mock.calls.at(-1)?.[0]).toBe("/tmp/single.md");
    expect(editorView().state.doc.toString()).toBe("# Single\n");
    expect(appState.host.querySelectorAll('[role="tab"]').length).toBe(2);
  });

  it("keeps a single-file tab when another folder opens", async () => {
    await mountApp();
    await settle();
    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();

    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    await settle();
    button("打开文件夹").click();
    await settle();
    expect(dialog()).toBeNull();
    expect(mocks.openFolder).toHaveBeenCalledWith("/notes");
    expect(editorView().state.doc.toString()).toBe("# Single\n");
  });

  it("closes a mixed-ending tab only after confirmation", async () => {
    await mountApp();
    await openFile("mixed.md", "a\r\nb\n");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true }),
    );
    await settle();
    expect(dialog()?.textContent).toContain("换行风格混合");
    dialogButton("取消").click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("a\nb\n");

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true }),
    );
    await settle();
    dialogButton("放弃更改并关闭").click();
    await settle();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
  });

  it("closes an open page dialog before a window close request", async () => {
    await mountApp();
    await openFile();
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()).not.toBeNull();

    await appState.closeHandler?.(7);
    await settle();
    expect(dialog()).toBeNull();
    expect(mocks.finishClose).toHaveBeenCalledWith(7, true);
  });

  it("opens one single-file tab for concurrent requests", async () => {
    await mountAppWithApi();
    const read = deferred<string>();
    mocks.readSingleFile.mockImplementation(() => read.promise);

    const first = appState.exposedApp!.value.openSingleFile("/tmp/single.md", "single.md");
    const second = appState.exposedApp!.value.openSingleFile("/tmp/single.md", "single.md");
    await settle();
    expect(mocks.acceptSingleFile).toHaveBeenCalledTimes(1);
    expect(mocks.readSingleFile).toHaveBeenCalledTimes(1);

    read.resolve("# Single\n");
    await Promise.all([first, second]);
    await settle();
    expect(tabElements().length).toBe(1);
    expect(editorView().state.doc.toString()).toBe("# Single\n");
  });

  it("releases a single-file grant when the read fails", async () => {
    await mountAppWithApi();
    mocks.readSingleFile.mockRejectedValue(new Error("gone"));

    const opened = await appState.exposedApp!.value.openSingleFile(
      "/tmp/single.md",
      "single.md",
    );
    await settle();

    expect(opened).toBe(false);
    expect(appState.host.textContent).toContain("读取失败：gone");
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/tmp/single.md");
    expect(tabElements().length).toBe(0);
  });
});

describe("folder switch with problem tabs", () => {
  beforeEach(mountApp);

  it("lists save failures and uses the discard label", async () => {
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    mocks.writeFile.mockRejectedValue(new Error("read-only"));
    replaceEditorText("# Unsaved\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()?.textContent).toContain("放弃更改并切换");
    expect(dialog()?.textContent).toContain("a.md：保存失败");
    dialogButton("取消").click();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledTimes(1);
    expect(editorView().state.doc.toString()).toBe("# Unsaved\n");
  });
});

describe("start page and workspace lifecycle", () => {
  it("saves, closes the workspace and returns to the start page", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();

    expect(dialog()).toBeNull();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A changed\n", 1);
    expect(mocks.saveWorkspaceTabs).toHaveBeenCalledWith(
      "/notes",
      [expect.objectContaining({ kind: "markdown", path: "a.md" })],
      "a.md",
      expect.any(Array),
    );
    expect(mocks.closeWorkspace).toHaveBeenCalledOnce();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(appState.host.textContent).toContain("开始写作");
    expect(appState.host.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(
      document.activeElement?.getAttribute("aria-label"),
    ).toBe("打开文件夹 ⌘O");
  });

  it("waits for recovery deletes before closing the workspace", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalled();

    const deletion = deferred<void>();
    mocks.deleteRecovery.mockReturnValue(deletion.promise);
    dialogButton("放弃更改并关闭工作区").click();
    await settle();
    expect(mocks.closeWorkspace).not.toHaveBeenCalled();

    deletion.resolve();
    await settle();
    expect(mocks.closeWorkspace).toHaveBeenCalledOnce();
    expect(mocks.deleteRecovery.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.closeWorkspace.mock.invocationCallOrder[0]!,
    );
  });

  it("waits for recovery deletes before switching folders", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/second", 2));

    sidebarButton("切换文件夹").click();
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalled();
    const deletion = deferred<void>();
    mocks.deleteRecovery.mockReturnValue(deletion.promise);
    dialogButton("放弃更改并切换").click();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledTimes(1);

    deletion.resolve();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledTimes(2);
    expect(mocks.deleteRecovery.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.openFolder.mock.invocationCallOrder[1]!,
    );
  });

  it("keeps single-file grants until the workspace close succeeds", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();
    expect(appState.host.querySelectorAll('[role="tab"]')).toHaveLength(1);

    mocks.closeWorkspace.mockRejectedValueOnce(new Error("backend down"));
    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(mocks.releaseSingleFile).not.toHaveBeenCalled();

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/tmp/single.md");
  });

  it("restarts recovery copies when the workspace close fails", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));
    mocks.closeWorkspace.mockRejectedValue(new Error("backend down"));

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    dialogButton("放弃更改并关闭工作区").click();
    await settle();

    expect(mocks.saveRecovery.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(editorView().state.doc.toString()).toBe("# A changed\n");
  });

  it("cancels a workspace close when recovery operations exceed the timeout", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalled();
    const deletion = deferred<void>();
    mocks.deleteRecovery.mockReturnValue(deletion.promise);

    vi.useFakeTimers();
    dialogButton("放弃更改并关闭工作区").click();
    await settle();
    expect(mocks.closeWorkspace).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(mocks.closeWorkspace).not.toHaveBeenCalled();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).toContain("关闭工作区失败：恢复副本仍在写入");
    expect(mocks.saveRecovery.mock.calls.length).toBe(1);

    deletion.resolve();
    await settle();
    expect(mocks.saveRecovery.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mocks.deleteRecovery.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.saveRecovery.mock.invocationCallOrder[1]!,
    );
  });

  it("cancels a folder switch when recovery operations exceed the timeout", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockClear();
    const deletion = deferred<void>();
    mocks.deleteRecovery.mockReturnValue(deletion.promise);

    sidebarButton("切换文件夹").click();
    await settle();
    vi.useFakeTimers();
    dialogButton("放弃更改并切换").click();
    await settle();
    expect(mocks.openFolder).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(mocks.openFolder).not.toHaveBeenCalled();
    expect(appState.host.textContent).toContain("切换文件夹失败：恢复副本仍在写入");
    expect(mocks.saveRecovery.mock.calls.length).toBe(1);

    deletion.resolve();
    await settle();
    expect(mocks.saveRecovery.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mocks.deleteRecovery.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.saveRecovery.mock.invocationCallOrder[1]!,
    );
  });

  it("restores dirty recovery copies when opening the next folder fails", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockRejectedValueOnce(new Error("permission denied"));

    sidebarButton("切换文件夹").click();
    await settle();
    dialogButton("放弃更改并切换").click();
    await settle();

    expect(mocks.saveRecovery.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(editorView().state.doc.toString()).toBe("# A changed\n");
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");
    expect(appState.host.textContent).not.toContain("permission denied");
    expect(
      appState.host
        .querySelector<HTMLElement>("footer span[title]")
        ?.getAttribute("title"),
    ).toBe("permission denied");
  });

  it("marks a recent folder missing for Go's fixed missing-folder error", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/gone"],
      workspaceClosed: true,
    }));
    mocks.openFolder.mockRejectedValue(
      new Error("workspace: folder does not exist"),
    );
    await mountApp();

    appState.host.querySelector<HTMLButtonElement>("[data-recent-item] button")!.click();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledWith("/gone");
    const missingButton = appState.host.querySelector<HTMLButtonElement>(
      '[data-recent-item] button[aria-label="打开 gone（/gone），已不存在，点击重试"]',
    )!;
    expect(missingButton.disabled).toBe(false);
    expect(appState.host.textContent).toContain("文件夹已不存在");
    expect(appState.host.textContent).not.toContain("workspace: folder does not exist");
  });

  it("clears the missing marker after a successful retry", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/gone"],
      workspaceClosed: true,
    }));
    mocks.openFolder
      .mockRejectedValueOnce(new Error("workspace: folder does not exist"))
      .mockResolvedValueOnce(folder("/gone"));
    await mountApp();

    const open = appState.host.querySelector<HTMLButtonElement>(
      "[data-recent-item] button",
    )!;
    open.click();
    await settle();
    expect(
      appState.host.querySelector(
        '[data-recent-item] button[aria-label="打开 gone（/gone），已不存在，点击重试"]',
      ),
    ).not.toBeNull();

    appState.host.querySelector<HTMLButtonElement>("[data-recent-item] button")!.click();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    const retried = appState.host.querySelector<HTMLButtonElement>(
      '[data-recent-item] button[aria-label^="打开 gone"]',
    )!;
    expect(retried.getAttribute("aria-label")).not.toContain("已不存在");
  });

  it("keeps the missing marker and focus when retry still finds no folder", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/gone"],
      workspaceClosed: true,
    }));
    mocks.openFolder.mockRejectedValue(
      new Error("workspace: folder does not exist"),
    );
    await mountApp();

    appState.host.querySelector<HTMLButtonElement>("[data-recent-item] button")!.click();
    await settle();
    const missingButton = appState.host.querySelector<HTMLButtonElement>(
      '[data-recent-item] button[aria-label="打开 gone（/gone），已不存在，点击重试"]',
    )!;
    missingButton.blur();
    expect(document.activeElement).not.toBe(missingButton);
    missingButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();

    expect(mocks.openFolder).toHaveBeenCalledTimes(2);
    expect(missingButton.isConnected).toBe(true);
    expect(missingButton.getAttribute("aria-label")).toContain(
      "已不存在，点击重试",
    );
    expect(document.activeElement).toBe(missingButton);
  });

  it("keeps an existing missing marker for other retry errors", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/gone"],
      workspaceClosed: true,
    }));
    mocks.openFolder
      .mockRejectedValueOnce(new Error("workspace: folder does not exist"))
      .mockRejectedValueOnce(new Error("permission denied"));
    await mountApp();

    appState.host.querySelector<HTMLButtonElement>("[data-recent-item] button")!.click();
    await settle();
    const missingButton = appState.host.querySelector<HTMLButtonElement>(
      '[data-recent-item] button[aria-label="打开 gone（/gone），已不存在，点击重试"]',
    )!;
    missingButton.blur();
    missingButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();

    expect(missingButton.getAttribute("aria-label")).toContain("已不存在");
    expect(document.activeElement).toBe(missingButton);
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");
    expect(appState.host.textContent).not.toContain("permission denied");
    expect(
      appState.host
        .querySelector<HTMLElement>("footer span[title]")
        ?.getAttribute("title"),
    ).toBe("permission denied");
  });

  it("does not mark a localized not-found message or other open failures", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/blocked"],
      workspaceClosed: true,
    }));
    mocks.openFolder.mockRejectedValue(new Error("系统找不到指定的文件。"));
    await mountApp();

    const open = appState.host.querySelector<HTMLButtonElement>(
      '[data-recent-item] button[aria-label^="打开 "]',
    )!;
    open.click();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledWith("/blocked");
    expect(open.disabled).toBe(false);
    expect(open.getAttribute("aria-label")).not.toContain("已不存在");
    expect(appState.host.textContent).not.toContain("已不存在");
  });

  it("keeps the workspace when the close confirmation is cancelled", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();

    expect(dialog()?.textContent).toContain("关闭工作区？");
    expect(dialog()?.textContent).toContain("a.md：保存失败");
    expect(dialog()?.textContent).toContain(
      "当前文件夹的 1 个标签页会关闭，下次打开“notes”时会恢复这些标签页",
    );
    dialogButton("取消").click();
    await settle();

    expect(mocks.closeWorkspace).not.toHaveBeenCalled();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(editorView().state.doc.toString()).toBe("# A changed\n");
    expect(tabElements()).toHaveLength(1);
  });

  it("omits the workspace tab count when only a single-file tab needs confirmation", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/tmp/single.md");
    dialogButton("只打开这个文件").click();
    await settle();
    replaceEditorText("# Single changed\n");
    mocks.writeSingleFile.mockRejectedValue(new Error("read only"));

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();

    expect(dialog()?.textContent).toContain("关闭工作区？");
    expect(dialog()?.textContent).toContain(
      "1 个单文件标签页会关闭且不会恢复",
    );
    expect(dialog()?.textContent).not.toContain("0 个标签页");
    expect(dialog()?.textContent).not.toContain("当前文件夹的");
  });

  it("closes after the user gives up a failed save", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    replaceEditorText("# A changed\n");
    mocks.writeFile.mockRejectedValue(new Error("read only"));

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    dialogButton("放弃更改并关闭工作区").click();
    await settle();

    expect(mocks.closeWorkspace).toHaveBeenCalledOnce();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(appState.host.textContent).toContain("开始写作");
  });

  it("offers close workspace only while a folder is open", async () => {
    await mountApp();
    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    expect(mocks.closeWorkspace).not.toHaveBeenCalled();

    pressPaletteShortcut("P");
    await settle();
    typePalette("关闭工作区");
    await settle();
    expect(paletteOptions()).toHaveLength(0);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await settle();
    await openFile();

    pressPaletteShortcut("P");
    await settle();
    typePalette("关闭工作区");
    await settle();
    const option = paletteOptions().find((item) =>
      item.textContent?.includes("关闭工作区"),
    );
    expect(option).not.toBeUndefined();
    option!.click();
    await settle();
    expect(mocks.closeWorkspace).toHaveBeenCalledOnce();
    expect(appState.host.textContent).toContain("开始写作");
  });

  it("starts on the start page when the workspace was closed before exit", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/notes"],
      workspaceClosed: true,
    }));
    await mountApp();

    expect(mocks.openFolder).not.toHaveBeenCalled();
    expect(appState.host.textContent).toContain("开始写作");
    expect(appState.host.querySelector("aside")).toBeNull();
  });

  it("still restores the last folder when the workspace was not closed", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({
      recentFolders: ["/notes"],
      workspaceClosed: false,
    }));
    await mountApp();

    expect(mocks.openFolder).toHaveBeenCalledWith("/notes");
    expect(appState.host.querySelector("aside")).not.toBeNull();
  });

  it("shows five recent folders on the start page while storing ten", async () => {
    mocks.getSettings.mockResolvedValue({
      theme: "system",
      sidebarWidth: 252,
      recentFolders: [
        "/a",
        "/b",
        "/c",
        "/d",
        "/e",
        "/f",
        "/g",
        "/h",
        "/i",
        "/j",
      ],
      expandedFolders: {},
      workspaceClosed: true,
    });
    await mountApp();

    expect(appState.host.querySelectorAll("[data-recent-item]")).toHaveLength(5);
    expect(appState.host.textContent).toContain("a");
    expect(appState.host.textContent).toContain("e");
    expect(appState.host.textContent).not.toContain("f");
  });

  it("reveals the workspace root from the palette", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    pressPaletteShortcut("P");
    await settle();
    typePalette("显示工作区文件夹");
    await settle();
    const option = paletteOptions().find((item) =>
      item.textContent?.includes("显示工作区文件夹"),
    );
    expect(option).not.toBeUndefined();
    option!.click();
    await settle();
    expect(mocks.revealEntry).toHaveBeenCalledWith(".", 1);
  });

  it("runs the collapse-all command from the palette with sidebar visible and hidden", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    pressPaletteShortcut("P");
    await settle();
    typePalette("全部折叠");
    await settle();
    const visibleOption = paletteOptions().find((item) =>
      item.textContent?.includes("全部折叠"),
    );
    expect(visibleOption).not.toBeUndefined();
    expect(visibleOption!.querySelector("kbd")).toBeNull();
    visibleOption!.click();
    await settle();
    expect(mocks.setExpandedFolders).toHaveBeenCalledWith("/notes", []);

    mocks.setExpandedFolders.mockClear();
    await withViewportWidth(700, async () => {
      expect(appState.host.querySelector("aside")).toBeNull();
      pressPaletteShortcut("P");
      await settle();
      typePalette("全部折叠");
      await settle();
      const hiddenOption = paletteOptions().find((item) =>
        item.textContent?.includes("全部折叠"),
      );
      expect(hiddenOption).not.toBeUndefined();
      hiddenOption!.click();
      await settle();
      expect(mocks.setExpandedFolders).toHaveBeenCalledWith("/notes", []);
    });
  });

  it("opens the file palette from the empty folder state", async () => {
    await mountApp();
    await openFolder();
    const quick = button("快速打开");
    expect(quick.querySelector("kbd")).toBeNull();
    expect(quick.getAttribute("aria-label")).toBe("快速打开 ⌘P");
    quick.click();
    await settle();
    expect(paletteInput().getAttribute("aria-label")).toBe(
      "命令面板，输入文件名",
    );
    expect(
      document.querySelector('[role="listbox"]')?.textContent,
    ).not.toContain("关闭工作区");
  });

  it("toggles the theme from the start page", async () => {
    await mountApp();
    await settle();
    const theme = appState.host.querySelector<HTMLButtonElement>(
      'button[aria-label="切换到暗色主题"]',
    );
    expect(theme).not.toBeNull();
    theme!.click();
    await settle();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(mocks.setTheme).toHaveBeenCalledWith("dark");
    expect(
      appState.host.querySelector('button[aria-label="切换到亮色主题"]'),
    ).not.toBeNull();
  });

  it("opens a single dropped folder and rejects other drops", async () => {
    await mountApp();
    await settle();
    appState.dropHandler?.({ token: "image", x: 10, y: 10 });
    await settle();
    expect(appState.host.textContent).toContain("只能拖入一个文件夹");
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();

    appState.dropHandler?.({
      token: "image",
      folderToken: "folder-drop",
      x: 10,
      y: 10,
    });
    await settle();

    expect(mocks.openDroppedFolder).toHaveBeenCalledWith("folder-drop");
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
  });

  it("ignores a dropped folder while a workspace is open", async () => {
    await mountApp();
    await openFile();
    appState.dropHandler?.({
      token: "image",
      folderToken: "folder-drop",
      x: 10,
      y: 10,
    });
    await settle();
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();
  });

  it("ignores a dropped folder while a page dialog is open", async () => {
    await mountApp();
    appState.pendingFiles = ["/tmp/note.md"];
    appState.openHandler?.();
    await settle();
    expect(dialog()).not.toBeNull();
    appState.dropHandler?.({
      token: "image",
      folderToken: "folder-drop",
      x: 10,
      y: 10,
    });
    await settle();
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();
  });

  it("shows the folder drop hint while dragging files", async () => {
    await mountApp();
    await settle();
    const root = appState.host.firstElementChild as HTMLElement;
    const dragEvent = new Event("dragenter", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(dragEvent, "dataTransfer", {
      value: { types: ["Files"], dropEffect: "none" },
    });
    root.dispatchEvent(dragEvent);
    await settle();
    expect(appState.host.textContent).toContain("松开以打开文件夹");

    const leave = new Event("dragleave", { bubbles: true });
    Object.defineProperty(leave, "dataTransfer", {
      value: { types: ["Files"], dropEffect: "none" },
    });
    root.dispatchEvent(leave);
    await settle();
    expect(appState.host.textContent).not.toContain("松开以打开文件夹");
  });

  it("serializes startup restore with a folder operation", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
    const opening = deferred<ReturnType<typeof folder>>();
    mocks.openFolder.mockReturnValue(opening.promise);

    await mountApp();
    button("打开文件夹").click();
    await settle();
    expect(mocks.pickFolder).not.toHaveBeenCalled();

    opening.resolve(folder("/notes"));
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
  });
});

describe("opening guard lifecycle", () => {
  it("skips auto-activating a document flagged by an interrupted opening marker on startup", async () => {
    mocks.takeInterruptedOpening.mockResolvedValueOnce({
      kind: "workspace",
      root: "/notes",
      path: "crash.md",
    });
    mocks.getSettings.mockResolvedValueOnce(
      defaultSettings({ recentFolders: ["/notes"] }),
    );
    mocks.openFolder.mockResolvedValueOnce(folder("/notes", 1));
    mocks.listDirectory.mockResolvedValue({
      entries: [entry("crash.md", "crash.md"), entry("safe.md", "safe.md")],
    });
    mocks.getWorkspaceTabs.mockResolvedValueOnce({
      tabs: [
        { kind: "markdown", path: "crash.md" },
        { kind: "markdown", path: "safe.md" },
      ],
      active: "crash.md",
    });
    mocks.readFile.mockImplementation(async (rel: string) => `# ${rel}\n`);

    await mountAppWithApi();
    await settle();

    expect(editorView().state.doc.toString()).toContain("safe.md");
    expect(appState.host.querySelector("footer")?.textContent).toContain("crash.md");
    expect(mocks.beginOpeningGuard).toHaveBeenCalledWith(
      "workspace",
      "/notes",
      "safe.md",
    );
  });

  it("completes the opening guard token when closing the active tab", async () => {
    await mountApp();
    mocks.beginOpeningGuard.mockResolvedValueOnce(42);
    await setupWorkspace({ "a.md": "hello\n" });
    await openPath("/notes/a.md");
    mocks.completeOpeningGuard.mockClear();

    pressAppShortcut("w");
    await settle();

    expect(mocks.completeOpeningGuard).toHaveBeenCalledWith(42);
  });

  it("caps folder file counting before trash confirmation and aborts stale trash requests across workspace generation switches", async () => {
    await mountApp();
    appState.tree = [
      entry("huge", "huge", { isDir: true }),
      entry("notes", "notes", { isDir: true }),
    ];
    let untouchedDirReads = 0;
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") return { path: ".", entries: appState.tree };
      if (path === "huge") {
        const items = Array.from({ length: 1001 }, (_, index) =>
          entry(`sub-${index}`, `huge/sub-${index}`, { isDir: true }),
        );
        return { path: "huge", entries: items };
      }
      if (path.startsWith("huge/sub-")) {
        untouchedDirReads += 1;
        return { path, entries: [entry("leaf.md", `${path}/leaf.md`)] };
      }
      if (path === "notes") {
        return { path: "notes", entries: [entry("a.md", "notes/a.md")] };
      }
      return { path, entries: [] };
    });
    await openFolder();

    const state = appSetupState();
    const hugeTrashTask = state.requestTrash({
      name: "huge",
      path: "huge",
      isDir: true,
      isMarkdown: false,
      size: 0,
      expanded: false,
      loading: false,
      children: null,
    });
    await settle();

    expect(untouchedDirReads).toBe(0);
    expect(dialog()?.textContent).toContain(
      "文件夹“huge”及其中的内容会被移到废纸篓。",
    );
    dialogButton("取消").click();
    await hugeTrashTask;
    await settle();

    const pendingTrashDialogTask = state.requestTrash({
      name: "notes",
      path: "notes",
      isDir: true,
      isMarkdown: false,
      size: 0,
      expanded: false,
      loading: false,
      children: null,
    });
    await settle();
    expect(dialog()?.textContent).toContain("1 个文件会被移到废纸篓");

    mocks.listDirectory.mockResolvedValue({
      path: ".",
      entries: [entry("notes", "notes", { isDir: true }), entry("keep.md", "keep.md")],
    });
    mocks.listFiles.mockResolvedValue(["keep.md"]);
    mocks.readFile.mockResolvedValue("# Keep\n");
    state.applyWorkspaceState({ root: "/other", generation: 2 });
    await openPath("/other/keep.md");
    await settle();

    dialogButton("移到废纸篓").click();
    await pendingTrashDialogTask;
    await settle();

    expect(mocks.trashEntry).not.toHaveBeenCalled();
    expect(appState.host.querySelector('[data-tree-path="notes"]')).not.toBeNull();
    expect(state.tabs.map((tab: { path: string }) => tab.path)).toEqual(["keep.md"]);
  });

  it("processes all pending opened files sequentially and dismisses every offer ID in finally", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });

    mocks.acceptSingleFile.mockRejectedValueOnce(new Error("offer denied"));
    appState.pendingFiles = [
      { path: "/notes/a.md", offerId: "offer-ws-a" },
      { path: "/outside/fail.md", offerId: "offer-fail" },
      { path: "/notes/b.md", offerId: "offer-ws-b" },
    ];
    appState.openHandler?.();
    await settle();

    expect(dialog()?.textContent).toContain("这个文件不在已打开的文件夹中");
    dialogButton("只打开这个文件").click();
    await settle();

    expect(mocks.dismissOfferedFile).toHaveBeenCalledWith(
      "/notes/a.md",
      "offer-ws-a",
    );
    expect(mocks.dismissOfferedFile).toHaveBeenCalledWith(
      "/outside/fail.md",
      "offer-fail",
    );
    expect(mocks.dismissOfferedFile).toHaveBeenCalledWith(
      "/notes/b.md",
      "offer-ws-b",
    );
    expect(editorView().state.doc.toString()).toBe("# B\n");
    expect(
      [...appState.host.querySelectorAll('[role="tab"]')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(["a.md", "b.md"]);
  });

  it("unconditionally prevents default WebView navigation on dragover and drop before startup and outside startState", async () => {
    const settingsGate = deferred<ReturnType<typeof defaultSettings>>();
    mocks.getSettings.mockReturnValueOnce(settingsGate.promise);
    await mountApp();

    const preReadyOver = new Event("dragover", { bubbles: true, cancelable: true });
    const preReadyDrop = new Event("drop", { bubbles: true, cancelable: true });
    window.dispatchEvent(preReadyOver);
    window.dispatchEvent(preReadyDrop);
    expect(preReadyOver.defaultPrevented).toBe(true);
    expect(preReadyDrop.defaultPrevented).toBe(true);

    settingsGate.resolve(defaultSettings());
    await settle();

    await openFile("a.md", "# Open\n");
    const root = appState.host.firstElementChild as HTMLElement;
    const activeOver = new Event("dragover", { bubbles: true, cancelable: true });
    const activeDrop = new Event("drop", { bubbles: true, cancelable: true });
    root.dispatchEvent(activeOver);
    root.dispatchEvent(activeDrop);
    expect(activeOver.defaultPrevented).toBe(true);
    expect(activeDrop.defaultPrevented).toBe(true);
  });
});
