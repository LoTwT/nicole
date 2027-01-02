import {
  appSetupState,
  appState,
  button,
  closePalette,
  defaultSettings,
  deferred,
  dialog,
  dialogButton,
  editorView,
  entry,
  folder,
  headerModeButton,
  mocks,
  mountApp,
  mountAppWithApi,
  mountWithSettings,
  openConfirmedSingleFile,
  openFile,
  openFolder,
  openPath,
  outlineToggle,
  paletteInput,
  paletteOffers,
  paletteOptions,
  prepareFolderSwitch,
  pressAppShortcut,
  pressEnter,
  pressEscape,
  pressPaletteShortcut,
  recentOpenButton,
  replaceEditorText,
  runAppCommand,
  runPaletteCommand,
  setInputValue,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  sidebarButton,
  tabElements,
  tabNamed,
  treeRow,
  triggerFolderSwitch,
  typePalette,
  withViewportWidth,
} from "./test-app-harness";
import { beforeEach, describe, expect, it, vi } from "vitest";

setupAppTestHarness();

const footerTitle = () =>
  appState.host.querySelector<HTMLElement>("footer span[title]")?.getAttribute("title");

async function mountClosedRecent(recentFolders = ["/blocked"]) {
  await mountWithSettings({ recentFolders, workspaceClosed: true });
}

async function setupDirtyReadonlyWorkspace(text = "# A changed\n") {
  await mountApp();
  await setupWorkspace({ "a.md": "# A\n" });
  treeRow("a.md").click();
  await settle();
  replaceEditorText(text);
  mocks.writeFile.mockRejectedValue(new Error("read only"));
}

describe("application shell", () => {
  it("starts with the empty workspace and opens a folder", async () => {
    await mountApp();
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
    mocks.openFolder.mockRejectedValue(new Error("workspace: folder does not exist"));
    await mountWithSettings({ recentFolders: ["/gone"] });
    expect(mocks.openFolder).toHaveBeenCalledWith("/gone");
    expect(appState.host.textContent).toContain("上次打开的文件夹“gone”已不存在");
    expect(appState.host.textContent).not.toContain("workspace: folder does not exist");
  });

  it("does not mark the last folder missing for other startup failures", async () => {
    mocks.openFolder.mockRejectedValue(new Error("open /blocked: permission denied"));
    await mountWithSettings({ recentFolders: ["/blocked"] });

    const open = recentOpenButton();
    expect(open.disabled).toBe(false);
    expect(open.getAttribute("aria-label")).not.toContain("已不存在");
    expect(appState.host.textContent).not.toContain("上次打开的文件夹");
    expect(appState.host.textContent).toContain("没有权限打开这个文件夹");
    expect(appState.host.textContent).not.toContain("permission denied");
    expect(footerTitle()).toBe("open /blocked: permission denied");
  });

  it("keeps a folder-open detail notice visible for eight seconds", async () => {
    vi.useFakeTimers();
    mocks.openFolder.mockRejectedValue(new Error("permission denied"));
    await mountClosedRecent();

    recentOpenButton().click();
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
    mocks.openFolder.mockRejectedValueOnce(new Error("permission denied"));
    await mountClosedRecent();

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
    mocks.openFolder.mockRejectedValueOnce(new Error("permission denied"));
    await mountClosedRecent();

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
    mocks.openFolder.mockRejectedValueOnce(new Error("permission denied"));
    await mountClosedRecent();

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

    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    mocks.revealEntry.mockRejectedValueOnce(new Error("no such folder"));
    await runAppCommand("app.reveal-workspace");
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
    mocks.pickFolder.mockRejectedValueOnce(new Error("dialog: native picker failed"));
    sidebarButton("切换文件夹").click();
    await settle();
    expect(appState.host.textContent).toContain("打开文件夹失败，请稍后重试");

    await triggerFolderSwitch("/second");
    expect(dialog()?.textContent).toContain("切换到“second”");
    dialogButton("取消").click();
    await settle();

    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).toContain("打开文件夹失败，请稍后重试");
  });

  it("clears a drag-open failure when a later drag succeeds", async () => {
    await mountApp();
    mocks.openDroppedFolder.mockRejectedValueOnce(
      new Error('workspace: folder cannot be opened as a workspace: "/"'),
    );
    appState.dropHandler?.({ token: "image", folderToken: "folder-drop", x: 10, y: 10 });
    await settle();
    expect(appState.host.textContent).toContain("不能把这个文件夹作为工作区");
    expect(appState.host.textContent).not.toContain("folder cannot be opened");
    expect(footerTitle()).toBe('workspace: folder cannot be opened as a workspace: "/"');

    mocks.openDroppedFolder.mockResolvedValueOnce(folder("/dropped"));
    appState.dropHandler?.({ token: "image", folderToken: "folder-drop", x: 10, y: 10 });
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).not.toContain("不能把这个文件夹作为工作区");
  });

  it("clears a picker failure when the picker later succeeds", async () => {
    await mountApp();
    mocks.pickFolder.mockRejectedValueOnce(new Error("dialog: native picker failed"));
    button("打开文件夹").click();
    await settle();
    expect(appState.host.textContent).toContain("打开文件夹失败，请稍后重试");
    expect(appState.host.textContent).not.toContain("native picker failed");
    expect(footerTitle()).toBe("dialog: native picker failed");

    await openFolder("/notes");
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
    expect(dialogButton("切换").className).not.toContain("border-[var(--accent-primary)]");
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
    await triggerFolderSwitch("/second");

    expect(dialog()).toBeNull();
    expect(mocks.openFolder).toHaveBeenLastCalledWith("/second");
    expect(appState.host.querySelector("aside")).not.toBeNull();
  });

  it("switches folders without confirmation when only a single-file tab is open", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openConfirmedSingleFile();
    await triggerFolderSwitch("/second");

    expect(dialog()).toBeNull();
    expect(mocks.openFolder).toHaveBeenLastCalledWith("/second");
    expect(tabElements()).toHaveLength(1);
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

    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# Typed during picker\n", 1);
    expect(dialog()?.textContent).toContain("切换到“second”");
    dialogButton("切换").click();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledWith("/second");
  });

  it("uses a single document tab and switches modes", async () => {
    await mountApp();
    await openFile();
    expect(appState.host.querySelector('[role="tablist"]')?.textContent).toContain("a.md");
    expect(tabElements()).toHaveLength(1);

    const source = headerModeButton("源码");
    source.click();
    await settle();
    expect(source.getAttribute("aria-pressed")).toBe("true");
    expect(mocks.setEditorMode).toHaveBeenCalledOnce();
    expect(mocks.setEditorMode).toHaveBeenCalledWith("source");
  });
});

describe("single files and dialogs", () => {
  it("opens a single file as a tab without discarding the workspace tab", async () => {
    await mountApp();
    await openFile();
    replaceEditorText("# Edited\n");
    await openConfirmedSingleFile("/tmp/other.md");

    expect(dialog()).toBeNull();
    const tabNames = tabElements().map((tab) => tab.textContent ?? "");
    expect(tabNames.some((name) => name.includes("a.md"))).toBe(true);
    expect(tabNames.some((name) => name.includes("other.md"))).toBe(true);
    expect(appState.host.querySelectorAll(".cm-editor")).toHaveLength(1);
  });

  it("dismisses a system-opened file when the dialog is canceled", async () => {
    await mountApp();
    await openPath("/tmp/single.md");
    dialogButton("取消").click();
    await settle();

    expect(mocks.dismissOfferedFile.mock.calls.at(-1)?.[0]).toBe("/tmp/single.md");
    expect(mocks.acceptSingleFile).not.toHaveBeenCalled();
  });

  it("opens a file outside the workspace after confirmation and saves it", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openPath("/tmp/single.md");
    expect(dialog()?.textContent).toContain("这个文件不在已打开的文件夹中");
    dialogButton("只打开这个文件").click();
    await settle();

    expect(mocks.acceptSingleFile.mock.calls.at(-1)?.[0]).toBe("/tmp/single.md");
    expect(mocks.readSingleFile).toHaveBeenCalledWith("/tmp/single.md");
    expect(appState.host.textContent).toContain("这个文件不在已打开的文件夹中");
    expect(appState.host.querySelector('[role="tab"]')?.textContent).toContain("single.md");

    replaceEditorText("# Single edited\n");
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeSingleFile).toHaveBeenCalledWith("/tmp/single.md", "# Single edited\n");
  });

  it("keeps the outline toggle and close-tab command for a single-file tab", async () => {
    await mountApp();
    expect(outlineToggle()).toBeNull();

    await openConfirmedSingleFile();
    expect(appState.host.textContent).not.toContain("开始写作");
    expect(outlineToggle()).not.toBeNull();
    expect(outlineToggle()!.disabled).toBe(false);

    pressPaletteShortcut("P");
    await settle();
    typePalette("标签页");
    await settle();
    expect(paletteOffers("关闭标签页")).toBe(true);
    expect(paletteOffers("重新打开关闭的标签页")).toBe(false);
    await closePalette();

    const close = pressAppShortcut("w");
    await settle();
    expect(close.defaultPrevented).toBe(true);
    expect(tabElements()).toHaveLength(0);
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/tmp/single.md");
    expect(appState.host.textContent).toContain("开始写作");
    expect(outlineToggle()).toBeNull();
  });

  it("opens a single-file tab even when another tab has a save failure", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockRejectedValue(new Error("read-only"));
    replaceEditorText("# Unsaved\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    await openConfirmedSingleFile();
    expect(dialog()).toBeNull();
    expect(mocks.acceptSingleFile.mock.calls.at(-1)?.[0]).toBe("/tmp/single.md");
    expect(editorView().state.doc.toString()).toBe("# Single\n");
    expect(tabElements()).toHaveLength(2);
  });

  it("keeps a single-file tab when another folder opens", async () => {
    await mountApp();
    await openConfirmedSingleFile();
    await openFolder("/notes");
    expect(dialog()).toBeNull();
    expect(mocks.openFolder).toHaveBeenCalledWith("/notes");
    expect(editorView().state.doc.toString()).toBe("# Single\n");
  });

  it("closes a mixed-ending tab only after confirmation", async () => {
    await mountApp();
    await openFile("mixed.md", "a\r\nb\n");
    pressAppShortcut("w");
    await settle();
    expect(dialog()?.textContent).toContain("换行风格混合");
    dialogButton("取消").click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("a\nb\n");

    pressAppShortcut("w");
    await settle();
    dialogButton("放弃更改并关闭").click();
    await settle();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
  });

  it("closes an open page dialog before a window close request", async () => {
    await mountApp();
    await openFile();
    await triggerFolderSwitch("/second");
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
    expect(tabElements()).toHaveLength(1);
    expect(editorView().state.doc.toString()).toBe("# Single\n");
  });

  it("releases a single-file grant when the read fails", async () => {
    await mountAppWithApi();
    mocks.readSingleFile.mockRejectedValue(new Error("gone"));

    const opened = await appState.exposedApp!.value.openSingleFile("/tmp/single.md", "single.md");
    await settle();

    expect(opened).toBe(false);
    expect(appState.host.textContent).toContain("读取失败：gone");
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/tmp/single.md");
    expect(tabElements()).toHaveLength(0);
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
    treeRow("a.md").click();
    await settle();
    replaceEditorText("# A changed\n");

    await runAppCommand("app.close-workspace");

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
    expect(tabElements()).toHaveLength(0);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("打开文件夹 ⌘O");
  });

  it("waits for recovery deletes before closing the workspace", async () => {
    await setupDirtyReadonlyWorkspace();
    await runAppCommand("app.close-workspace");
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
    await setupDirtyReadonlyWorkspace();
    await triggerFolderSwitch("/second");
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
    await openConfirmedSingleFile();
    expect(tabElements()).toHaveLength(1);

    mocks.closeWorkspace.mockRejectedValueOnce(new Error("backend down"));
    await runAppCommand("app.close-workspace");
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(mocks.releaseSingleFile).not.toHaveBeenCalled();

    await runAppCommand("app.close-workspace");
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/tmp/single.md");
  });

  it("restarts recovery copies when the workspace close fails", async () => {
    await setupDirtyReadonlyWorkspace();
    mocks.closeWorkspace.mockRejectedValue(new Error("backend down"));

    await runAppCommand("app.close-workspace");
    dialogButton("放弃更改并关闭工作区").click();
    await settle();

    expect(mocks.saveRecovery.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(editorView().state.doc.toString()).toBe("# A changed\n");
  });

  it("cancels a workspace close when recovery operations exceed the timeout", async () => {
    await setupDirtyReadonlyWorkspace();
    await runAppCommand("app.close-workspace");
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
    await setupDirtyReadonlyWorkspace();
    prepareFolderSwitch("/second", 2);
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
    await setupDirtyReadonlyWorkspace();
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
    expect(footerTitle()).toBe("permission denied");
  });

  it("marks a recent folder missing for Go's fixed missing-folder error", async () => {
    mocks.openFolder.mockRejectedValue(new Error("workspace: folder does not exist"));
    await mountClosedRecent(["/gone"]);

    recentOpenButton().click();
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
    mocks.openFolder
      .mockRejectedValueOnce(new Error("workspace: folder does not exist"))
      .mockResolvedValueOnce(folder("/gone"));
    await mountClosedRecent(["/gone"]);

    recentOpenButton().click();
    await settle();
    expect(
      appState.host.querySelector(
        '[data-recent-item] button[aria-label="打开 gone（/gone），已不存在，点击重试"]',
      ),
    ).not.toBeNull();

    recentOpenButton().click();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();

    await runAppCommand("app.close-workspace");
    expect(recentOpenButton().getAttribute("aria-label")).not.toContain("已不存在");
  });

  it("keeps the missing marker and focus when retry still finds no folder", async () => {
    mocks.openFolder.mockRejectedValue(new Error("workspace: folder does not exist"));
    await mountClosedRecent(["/gone"]);

    recentOpenButton().click();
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
    expect(missingButton.getAttribute("aria-label")).toContain("已不存在，点击重试");
    expect(document.activeElement).toBe(missingButton);
  });

  it("keeps an existing missing marker for other retry errors", async () => {
    mocks.openFolder
      .mockRejectedValueOnce(new Error("workspace: folder does not exist"))
      .mockRejectedValueOnce(new Error("permission denied"));
    await mountClosedRecent(["/gone"]);

    recentOpenButton().click();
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
    expect(footerTitle()).toBe("permission denied");
  });

  it("does not mark a localized not-found message or other open failures", async () => {
    mocks.openFolder.mockRejectedValue(new Error("系统找不到指定的文件。"));
    await mountClosedRecent();

    const open = recentOpenButton();
    open.click();
    await settle();
    expect(mocks.openFolder).toHaveBeenCalledWith("/blocked");
    expect(open.disabled).toBe(false);
    expect(open.getAttribute("aria-label")).not.toContain("已不存在");
    expect(appState.host.textContent).not.toContain("已不存在");
  });

  it("keeps the workspace when the close confirmation is cancelled", async () => {
    await setupDirtyReadonlyWorkspace();
    await runAppCommand("app.close-workspace");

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
    await openConfirmedSingleFile();
    replaceEditorText("# Single changed\n");
    mocks.writeSingleFile.mockRejectedValue(new Error("read only"));

    await runAppCommand("app.close-workspace");

    expect(dialog()?.textContent).toContain("关闭工作区？");
    expect(dialog()?.textContent).toContain("1 个单文件标签页会关闭且不会恢复");
    expect(dialog()?.textContent).not.toContain("0 个标签页");
    expect(dialog()?.textContent).not.toContain("当前文件夹的");
  });

  it("closes after the user gives up a failed save", async () => {
    await setupDirtyReadonlyWorkspace();
    await runAppCommand("app.close-workspace");
    dialogButton("放弃更改并关闭工作区").click();
    await settle();

    expect(mocks.closeWorkspace).toHaveBeenCalledOnce();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(appState.host.textContent).toContain("开始写作");
  });

  it("offers close workspace only while a folder is open", async () => {
    await mountApp();
    await runAppCommand("app.close-workspace");
    expect(mocks.closeWorkspace).not.toHaveBeenCalled();

    pressPaletteShortcut("P");
    await settle();
    typePalette("关闭工作区");
    await settle();
    expect(paletteOptions()).toHaveLength(0);
    await closePalette();

    await openFile();
    await runPaletteCommand("关闭工作区");
    expect(mocks.closeWorkspace).toHaveBeenCalledOnce();
    expect(appState.host.textContent).toContain("开始写作");
  });

  it("starts on the start page when the workspace was closed before exit", async () => {
    await mountClosedRecent(["/notes"]);

    expect(mocks.openFolder).not.toHaveBeenCalled();
    expect(appState.host.textContent).toContain("开始写作");
    expect(appState.host.querySelector("aside")).toBeNull();
  });

  it("still restores the last folder when the workspace was not closed", async () => {
    await mountWithSettings({ recentFolders: ["/notes"], workspaceClosed: false });

    expect(mocks.openFolder).toHaveBeenCalledWith("/notes");
    expect(appState.host.querySelector("aside")).not.toBeNull();
  });

  it("shows five recent folders on the start page while storing ten", async () => {
    await mountClosedRecent(["/a", "/b", "/c", "/d", "/e", "/f", "/g", "/h", "/i", "/j"]);

    expect(appState.host.querySelectorAll("[data-recent-item]")).toHaveLength(5);
    expect(appState.host.textContent).toContain("a");
    expect(appState.host.textContent).toContain("e");
    expect(appState.host.textContent).not.toContain("f");
  });

  it("reveals the workspace root from the palette", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await runPaletteCommand("显示工作区文件夹");
    expect(mocks.revealEntry).toHaveBeenCalledWith(".", 1);
  });

  it("runs the collapse-all command from the palette with sidebar visible and hidden", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    pressPaletteShortcut("P");
    await settle();
    typePalette("全部折叠");
    await settle();
    const visibleOption = paletteOptions().find((item) => item.textContent?.includes("全部折叠"));
    expect(visibleOption).not.toBeUndefined();
    expect(visibleOption!.querySelector("kbd")).toBeNull();
    visibleOption!.click();
    await settle();
    expect(mocks.setExpandedFolders).toHaveBeenCalledWith("/notes", []);

    mocks.setExpandedFolders.mockClear();
    await withViewportWidth(700, async () => {
      expect(appState.host.querySelector("aside")).toBeNull();
      await runPaletteCommand("全部折叠");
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
    expect(paletteInput().getAttribute("aria-label")).toBe("命令面板，输入文件名");
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain("关闭工作区");
  });

  it("toggles the theme from the start page", async () => {
    await mountApp();
    const theme = appState.host.querySelector<HTMLButtonElement>('button[aria-label="切换到暗色主题"]');
    expect(theme).not.toBeNull();
    theme!.click();
    await settle();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(mocks.setTheme).toHaveBeenCalledWith("dark");
    expect(appState.host.querySelector('button[aria-label="切换到亮色主题"]')).not.toBeNull();
  });

  it("opens a single dropped folder and rejects other drops", async () => {
    await mountApp();
    appState.dropHandler?.({ token: "image", x: 10, y: 10 });
    await settle();
    expect(appState.host.textContent).toContain("只能拖入一个文件夹");
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();

    appState.dropHandler?.({ token: "image", folderToken: "folder-drop", x: 10, y: 10 });
    await settle();

    expect(mocks.openDroppedFolder).toHaveBeenCalledWith("folder-drop");
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
  });

  it("ignores a dropped folder while a workspace is open", async () => {
    await mountApp();
    await openFile();
    appState.dropHandler?.({ token: "image", folderToken: "folder-drop", x: 10, y: 10 });
    await settle();
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();
  });

  it("ignores a dropped folder while a page dialog is open", async () => {
    await mountApp();
    await openPath("/tmp/note.md");
    expect(dialog()).not.toBeNull();
    appState.dropHandler?.({ token: "image", folderToken: "folder-drop", x: 10, y: 10 });
    await settle();
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();
  });

  it("shows the folder drop hint while dragging files", async () => {
    await mountApp();
    const root = appState.host.firstElementChild as HTMLElement;
    const dispatchDrag = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: { types: ["Files"], dropEffect: "none" },
      });
      root.dispatchEvent(event);
    };
    dispatchDrag("dragenter");
    await settle();
    expect(appState.host.textContent).toContain("松开以打开文件夹");

    dispatchDrag("dragleave");
    await settle();
    expect(appState.host.textContent).not.toContain("松开以打开文件夹");
  });

  it("serializes startup restore with a folder operation", async () => {
    const opening = deferred<ReturnType<typeof folder>>();
    mocks.openFolder.mockReturnValue(opening.promise);
    await mountWithSettings({ recentFolders: ["/notes"] });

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
    mocks.getSettings.mockResolvedValueOnce(defaultSettings({ recentFolders: ["/notes"] }));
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

    expect(editorView().state.doc.toString()).toContain("safe.md");
    expect(appState.host.querySelector("footer")?.textContent).toContain("crash.md");
    expect(mocks.beginOpeningGuard).toHaveBeenCalledWith("workspace", "/notes", "safe.md");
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
    appState.tree = [entry("huge", "huge", { isDir: true }), entry("notes", "notes", { isDir: true })];
    let untouchedDirReads = 0;
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") return { path: ".", entries: appState.tree };
      if (path === "huge") {
        return {
          path: "huge",
          entries: Array.from({ length: 1001 }, (_, index) =>
            entry(`sub-${index}`, `huge/sub-${index}`, { isDir: true }),
          ),
        };
      }
      if (path.startsWith("huge/sub-")) {
        untouchedDirReads += 1;
        return { path, entries: [entry("leaf.md", `${path}/leaf.md`)] };
      }
      if (path === "notes") return { path: "notes", entries: [entry("a.md", "notes/a.md")] };
      return { path, entries: [] };
    });
    await openFolder();

    const makeDirNode = (name: string) => ({
      name,
      path: name,
      isDir: true,
      isMarkdown: false,
      size: 0,
      expanded: false,
      loading: false,
      children: null,
    });
    const state = appSetupState();
    const hugeTrashTask = state.requestTrash(makeDirNode("huge"));
    await settle();

    expect(untouchedDirReads).toBe(0);
    expect(dialog()?.textContent).toContain("文件夹“huge”及其中的内容会被移到废纸篓。");
    dialogButton("取消").click();
    await hugeTrashTask;
    await settle();

    const pendingTrashDialogTask = state.requestTrash(makeDirNode("notes"));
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

    dialogButton("移到废纸篓").click();
    await pendingTrashDialogTask;
    await settle();

    expect(mocks.trashEntry).not.toHaveBeenCalled();
    expect(treeRow("notes")).not.toBeNull();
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

    expect(mocks.dismissOfferedFile).toHaveBeenCalledWith("/notes/a.md", "offer-ws-a");
    expect(mocks.dismissOfferedFile).toHaveBeenCalledWith("/outside/fail.md", "offer-fail");
    expect(mocks.dismissOfferedFile).toHaveBeenCalledWith("/notes/b.md", "offer-ws-b");
    expect(editorView().state.doc.toString()).toBe("# B\n");
    expect(tabElements().map((el) => el.textContent?.trim())).toEqual(["a.md", "b.md"]);
  });

  it("unconditionally prevents default WebView navigation on dragover and drop before startup and outside startState", async () => {
    const settingsGate = deferred<ReturnType<typeof defaultSettings>>();
    mocks.getSettings.mockReturnValueOnce(settingsGate.promise);
    await mountApp();

    const assertDragPrevented = (target: EventTarget) => {
      for (const type of ["dragover", "drop"] as const) {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        target.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
    };

    assertDragPrevented(window);
    settingsGate.resolve(defaultSettings());
    await settle();

    await openFile("a.md", "# Open\n");
    assertDragPrevented(appState.host.firstElementChild as HTMLElement);
  });

  it("defaults sidebar width to 240px and resets back to 240px on resizer double-click", async () => {
    await mountWithSettings({ sidebarWidth: 0 });
    await setupWorkspace({ "a.md": "# A\n" });
    const rootEl = appState.host.firstElementChild as HTMLElement;
    expect(rootEl.style.getPropertyValue("--sidebar-width")).toBe("240px");

    const resizer = appState.host.querySelector<HTMLElement>('.sidebar-resizer[role="separator"]')!;
    resizer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 240, button: 0 }));
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 310 }));
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    await settle();
    expect(rootEl.style.getPropertyValue("--sidebar-width")).toBe("310px");
    expect(mocks.setSidebarWidth).toHaveBeenLastCalledWith(310);

    resizer.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await settle();
    expect(rootEl.style.getPropertyValue("--sidebar-width")).toBe("240px");
    expect(mocks.setSidebarWidth).toHaveBeenLastCalledWith(240);
  });

  it("links folder selection, global Shift+Cmd+N / Cmd+N creation, blank-area deselection, tab re-sync, and Esc focus restore", async () => {
    await mountApp();
    const listing: Record<string, ReturnType<typeof entry>[]> = {
      ".": [entry("notes", "notes", { isDir: true }), entry("a.md", "a.md")],
      notes: [],
    };
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: listing[path] ?? [],
    }));
    mocks.readFile.mockImplementation(async (path: string) => `# ${path}\n`);
    mocks.createFolder.mockImplementation(async (dir: string, name: string) => {
      const created = dir === "." ? name : `${dir}/${name}`;
      listing[dir] = [...(listing[dir] ?? []), entry(name, created, { isDir: true, isMarkdown: false })];
      listing[created] = [];
      return created;
    });
    mocks.createFile.mockImplementation(async (dir: string, name: string) => {
      const fileName = name.endsWith(".md") ? name : `${name}.md`;
      const created = dir === "." ? fileName : `${dir}/${fileName}`;
      listing[dir] = [...(listing[dir] ?? []), entry(fileName, created)];
      return created;
    });
    await openFolder();

    treeRow("notes").click();
    await settle();
    expect(treeRow("notes").getAttribute("aria-selected")).toBe("true");
    button("新建文件").click();
    await settle();
    const placeholderInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    pressEscape(placeholderInput);
    await settle();
    expect(document.activeElement).toBe(button("新建文件"));

    treeRow("a.md").click();
    await settle();
    expect(treeRow("a.md").getAttribute("aria-selected")).toBe("true");
    expect(treeRow("notes").getAttribute("aria-selected")).toBe("false");

    treeRow("notes").click();
    await settle();
    expect(treeRow("notes").getAttribute("aria-selected")).toBe("true");
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");

    editorView().focus();
    pressAppShortcut("N", true);
    await settle();
    const folderInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件夹"]')!;
    setInputValue(folderInput, "2026");
    pressEnter(folderInput);
    await settle();
    expect(mocks.createFolder).toHaveBeenCalledWith("notes", "2026", 1);
    expect(treeRow("notes/2026").getAttribute("aria-selected")).toBe("true");
    expect(treeRow("notes/2026").getAttribute("aria-expanded")).toBe("true");

    editorView().focus();
    pressAppShortcut("n");
    await settle();
    const cancelFromEditor = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    pressEscape(cancelFromEditor);
    await settle();
    expect(editorView().hasFocus).toBe(true);

    pressAppShortcut("n");
    await settle();
    const nestedFileInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    setInputValue(nestedFileInput, "hello");
    pressEnter(nestedFileInput);
    await settle();
    expect(mocks.createFile).toHaveBeenCalledWith("notes/2026", "hello", 1);
    expect(tabNamed("hello.md").getAttribute("aria-selected")).toBe("true");

    treeRow("notes").click();
    await settle();
    expect(treeRow("notes").getAttribute("aria-selected")).toBe("true");
    tabNamed("hello.md").click();
    await settle();
    expect(treeRow("notes").getAttribute("aria-selected")).toBe("false");
    tabNamed("a.md").click();
    await settle();
    expect(treeRow("a.md").getAttribute("aria-selected")).toBe("true");

    appState.host.querySelector<HTMLElement>('[role="tree"]')!.click();
    await settle();
    expect(appState.host.querySelector('[role="treeitem"][aria-selected="true"]')).toBeNull();

    await runPaletteCommand("新建文件夹");
    const rootFolderInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件夹"]')!;
    setInputValue(rootFolderInput, "archive");
    pressEnter(rootFolderInput);
    await settle();
    expect(mocks.createFolder).toHaveBeenLastCalledWith(".", "archive", 1);
  });

  it("targets preview tab parent directories and awaits root load when leaving search to create or reveal in nested folders", async () => {
    await mountApp();
    const rootRead = deferred<{ path: string; entries: ReturnType<typeof entry>[] }>();
    const rootEntries = [entry("assets", "assets", { isDir: true }), entry("notes", "notes", { isDir: true })];
    let delayNextRootRead = false;
    mocks.listDirectory.mockImplementation((path: string) => {
      if (path === ".") {
        if (delayNextRootRead) {
          delayNextRootRead = false;
          return rootRead.promise;
        }
        return Promise.resolve({ path: ".", entries: rootEntries });
      }
      if (path === "assets") return Promise.resolve({ path: "assets", entries: [entry("cover.png", "assets/cover.png", { isMarkdown: false })] });
      if (path === "notes") return Promise.resolve({ path: "notes", entries: [entry("deep.md", "notes/deep.md")] });
      return Promise.resolve({ path, entries: [] });
    });
    mocks.readFile.mockResolvedValue("# Deep\n");
    mocks.createFile.mockResolvedValue("assets/caption.md");
    mocks.createFolder.mockResolvedValue("notes/sub");
    await openFolder();

    treeRow("assets").click();
    await settle();
    treeRow("assets/cover.png").click();
    await settle();
    expect(tabNamed("cover.png").getAttribute("aria-selected")).toBe("true");

    pressAppShortcut("n");
    await settle();
    const previewCreateInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    setInputValue(previewCreateInput, "caption");
    pressEnter(previewCreateInput);
    await settle();
    expect(mocks.createFile).toHaveBeenCalledWith("assets", "caption", 1);

    await openPath("/notes/notes/deep.md");
    pressAppShortcut("f", true);
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();

    delayNextRootRead = true;
    editorView().focus();
    pressAppShortcut("N", true);
    await settle();
    rootRead.resolve({ path: ".", entries: rootEntries });
    await settle();

    const searchFolderInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件夹"]')!;
    setInputValue(searchFolderInput, "sub");
    pressEnter(searchFolderInput);
    await settle();
    expect(mocks.createFolder).toHaveBeenCalledWith("notes", "sub", 1);

    pressAppShortcut("f", true);
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).not.toBeNull();
    mocks.popupNativeMenu.mockResolvedValueOnce("reveal-in-tree");
    tabNamed("deep.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 10 }));
    await settle();
    expect(appState.host.querySelector("[data-search-panel]")).toBeNull();
    expect(treeRow("notes/deep.md").getAttribute("aria-selected")).toBe("true");
  });

  it("restores pre-palette focus on Esc, collapses folders and selection from search view, and converges selection across renames, deletions, and tab transitions", async () => {
    await mountWithSettings({ showAllFiles: false });
    const listing: Record<string, ReturnType<typeof entry>[]> = {
      ".": [
        entry("notes", "notes", { isDir: true }),
        entry("docs", "docs", { isDir: true }),
        entry("drafts", "drafts", { isDir: true }),
        entry("assets", "assets", { isDir: true }),
      ],
      notes: [entry("b.md", "notes/b.md")],
      docs: [entry("a.md", "docs/a.md")],
      drafts: [],
      assets: [
        entry("unused.png", "assets/unused.png", { isMarkdown: false }),
        entry("cover.png", "assets/cover.png", { isMarkdown: false }),
      ],
    };
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: listing[path] ?? [],
    }));
    mocks.readFile.mockImplementation(async (path: string) => `# ${path}\n`);
    mocks.readReferenceSnapshot.mockResolvedValue({
      files: [
        { path: "notes/b.md", content: "# notes/b.md\n" },
        { path: "docs/a.md", content: "# docs/a.md\n" },
      ],
    });
    mocks.renameEntryWithReferences.mockImplementation(async ({ source, name }: { source: string; name: string }) => {
      const dir = source.includes("/") ? source.slice(0, source.lastIndexOf("/")) : ".";
      const nextPath = dir === "." ? name : `${dir}/${name}`;
      listing[dir] = (listing[dir] ?? []).map((item) =>
        item.path === source ? entry(name, nextPath, { isDir: item.isDir, isMarkdown: name.endsWith(".md") }) : item,
      );
      return { path: nextPath };
    });
    mocks.createFile.mockImplementation(async (dir: string, name: string) => {
      const fileName = name.endsWith(".md") ? name : `${name}.md`;
      const created = dir === "." ? fileName : `${dir}/${fileName}`;
      listing[dir] = [...(listing[dir] ?? []), entry(fileName, created)];
      return created;
    });
    await openFolder();

    await openPath("/notes/notes/b.md");
    expect(treeRow("notes/b.md").getAttribute("aria-selected")).toBe("true");

    editorView().focus();
    await runPaletteCommand("新建文件");
    const paletteCreateInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    pressEscape(paletteCreateInput);
    await settle();
    expect(editorView().hasFocus).toBe(true);

    treeRow("docs").click();
    await settle();
    mocks.popupNativeMenu.mockResolvedValueOnce("rename");
    treeRow("docs/a.md").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 12, clientY: 12 }));
    await settle();
    const renameInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]')!;
    setInputValue(renameInput, "a.txt");
    pressEnter(renameInput);
    await settle();
    expect(appState.host.querySelector('[data-tree-path="docs/a.txt"]')).toBeNull();
    expect(treeRow("notes/b.md").getAttribute("aria-selected")).toBe("true");

    pressAppShortcut("n");
    await settle();
    const afterHiddenRenameInput = appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    setInputValue(afterHiddenRenameInput, "in-notes");
    pressEnter(afterHiddenRenameInput);
    await settle();
    expect(mocks.createFile).toHaveBeenLastCalledWith("notes", "in-notes", 1);

    treeRow("drafts").click();
    await settle();
    expect(treeRow("drafts").getAttribute("aria-selected")).toBe("true");
    listing["."] = listing["."]!.map((item) => (item.path === "drafts" ? entry("archive", "archive", { isDir: true }) : item));
    listing.archive = [];
    delete listing.drafts;
    appState.watchEvents?.([{ op: "rename", oldPath: "drafts", path: "archive", isDir: true }]);
    await settle();
    expect(treeRow("archive").getAttribute("aria-selected")).toBe("true");

    listing["."] = listing["."]!.filter((item) => item.path !== "archive");
    delete listing.archive;
    appState.watchEvents?.([{ op: "remove", path: "archive", isDir: true }]);
    await settle();
    expect(treeRow("notes/in-notes.md").getAttribute("aria-selected")).toBe("true");

    await runAppCommand("app.settings");
    expect(appState.host.querySelector('[role="treeitem"][aria-selected="true"]')).toBeNull();
    tabNamed("设置").querySelector("button")!.click();
    await settle();

    appSetupState().setShowAllFilesPreference(true);
    await settle();
    treeRow("assets").click();
    await settle();
    mocks.popupNativeMenu.mockResolvedValueOnce("");
    treeRow("assets/unused.png").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    await settle();
    expect(treeRow("assets/unused.png").getAttribute("aria-selected")).toBe("true");

    pressAppShortcut("f", true);
    await settle();
    mocks.scanUnusedImages.mockResolvedValueOnce({
      unused: [{ path: "assets/unused.png", size: 10 }],
      totalBytes: 10,
      truncated: false,
    });
    mocks.trashUnusedImages.mockResolvedValueOnce({ trashed: ["assets/unused.png"], failed: [] });
    await runAppCommand("workspace.cleanup-unused-images");
    await appSetupState().confirmTrashUnusedImages(["assets/unused.png"]);
    await settle();
    expect(appSetupState().treeSelection).toEqual({ path: "notes/in-notes.md", isDir: false });

    await runPaletteCommand("全部折叠");
    expect(mocks.setExpandedFolders).toHaveBeenLastCalledWith("/notes", []);
    expect(appSetupState().treeSelection).toBeNull();

    pressEscape();
    await settle();
    await runAppCommand("app.settings");
    treeRow("assets").click();
    await settle();
    mocks.popupNativeMenu.mockResolvedValueOnce("");
    treeRow("assets/cover.png").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    await settle();
    expect(treeRow("assets/cover.png").getAttribute("aria-selected")).toBe("true");
    appSetupState().setShowAllFilesPreference(false);
    await settle();
    expect(appState.host.querySelector('[data-tree-path="assets/cover.png"]')).toBeNull();
    expect(appSetupState().treeSelection).toBeNull();
    tabNamed("设置").querySelector("button")!.click();
    await settle();

    listing.notes = listing.notes!.filter((item) => item.path !== "notes/in-notes.md");
    appState.watchEvents?.([{ op: "remove", path: "notes/in-notes.md", isDir: false }]);
    await settle();
    expect(appSetupState().treeSelection).toBeNull();
    treeRow("docs").click();
    await settle();
    expect(treeRow("docs").getAttribute("aria-selected")).toBe("true");
    listing["."] = listing["."]!.filter((item) => item.path !== "docs");
    delete listing.docs;
    appState.watchEvents?.([{ op: "remove", path: "docs", isDir: true }]);
    await settle();
    expect(appSetupState().treeSelection).toBeNull();

    treeRow("notes").click();
    await settle();
    expect(treeRow("notes").getAttribute("aria-selected")).toBe("true");
    await openConfirmedSingleFile();
    expect(appState.host.querySelector('[role="treeitem"][aria-selected="true"]')).toBeNull();

    for (const tab of [...tabElements()]) {
      tab.querySelector("button")!.click();
      await settle();
    }
    expect(appState.host.querySelector('[role="treeitem"][aria-selected="true"]')).toBeNull();
  });
});
