import { describe, expect, it, vi } from "vitest";

import {
  appState,
  button,
  defaultSettings,
  deferred,
  dialog,
  dialogButton,
  editorView,
  folder,
  mocks,
  mountApp,
  mountAppWithApi,
  openFile,
  pendingOpenDrainCalls,
  pressPaletteShortcut,
  pressWindowKey,
  replaceEditorText,
  settle,
  setupAppTestHarness,
  sidebarButton,
  tabElements,
  tabNamed,
} from "./test-app-harness";

setupAppTestHarness();

describe("crash recovery", () => {
  function recoveryItem(
    overrides: Partial<import("./services/backend").RecoveryItem> = {},
  ): import("./services/backend").RecoveryItem {
    return {
      id: "0123456789abcdef",
      kind: "workspace",
      root: "/notes",
      path: "a.md",
      name: "a.md",
      savedAt: new Date().toISOString(),
      lineEnding: "\n",
      text: "# A\nmore\n",
      diskText: "# A\n",
      diskState: "same",
      restorable: true,
      ...overrides,
    };
  }

  async function mountWithRecovery(
    items: import("./services/backend").RecoveryItem[],
    otherFolders = 0,
  ) {
    mocks.getSettings.mockResolvedValue(
      defaultSettings({ recentFolders: ["/notes"] }),
    );
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    mocks.listRecovery.mockResolvedValue({ items, otherFolders });
    await mountApp();
  }

  it("shows copies at startup without writing the files", async () => {
    await mountWithRecovery([recoveryItem()], 1);

    expect(dialog()?.textContent).toContain("发现未保存的内容");
    expect(dialog()?.textContent).toContain("a.md");
    expect(dialog()?.textContent).toContain("多 1 字");
    expect(dialog()?.textContent).toContain("另外 1 个文件夹");
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.listRecovery).toHaveBeenCalledWith(1);
  });

  it("ignores the native close-workspace command behind the recovery dialog", async () => {
    await mountWithRecovery([recoveryItem()]);
    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "app.close-workspace",
      }),
    );
    await settle();
    expect(mocks.closeWorkspace).not.toHaveBeenCalled();
  });

  it("ignores a folder drop while startup recovery is still checking", async () => {
    const listing = deferred<{ items: unknown[]; otherFolders: number }>();
    mocks.getSettings.mockResolvedValue(defaultSettings({ workspaceClosed: true }));
    mocks.listRecovery.mockReturnValue(listing.promise);
    await mountApp();

    appState.dropHandler?.({
      token: "image",
      folderToken: "folder-drop",
      x: 10,
      y: 10,
    });
    await settle();
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();

    listing.resolve({ items: [], otherFolders: 0 });
    await settle();
  });

  it("ignores a folder drop while the recovery dialog is open", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ workspaceClosed: true }));
    mocks.listRecovery.mockResolvedValue({ items: [recoveryItem()], otherFolders: 0 });
    await mountApp();
    expect(dialog()?.textContent).toContain("发现未保存的内容");
    appState.dropHandler?.({
      token: "image",
      folderToken: "folder-drop",
      x: 10,
      y: 10,
    });
    await settle();
    expect(mocks.openDroppedFolder).not.toHaveBeenCalled();
  });

  it("does not dispatch app shortcuts behind the recovery dialog", async () => {
    mocks.getWorkspaceTabs.mockResolvedValue({
      tabs: [
        { kind: "markdown", path: "a.md" },
        { kind: "markdown", path: "b.md" },
      ],
      active: "a.md",
    });
    await mountWithRecovery([recoveryItem()]);
    expect(dialog()?.textContent).toContain("发现未保存的内容");
    expect(tabElements()).toHaveLength(2);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");

    const close = pressWindowKey({ key: "w", metaKey: true });
    const open = pressWindowKey({ key: "o", metaKey: true });
    const create = pressWindowKey({ key: "n", metaKey: true });
    const save = pressWindowKey({ key: "s", metaKey: true });
    const next = pressWindowKey({ key: "Tab", ctrlKey: true });
    await settle();

    expect(close.defaultPrevented).toBe(false);
    expect(open.defaultPrevented).toBe(false);
    expect(create.defaultPrevented).toBe(false);
    expect(save.defaultPrevented).toBe(false);
    expect(next.defaultPrevented).toBe(false);
    expect(mocks.pickFolder).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(
      appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]'),
    ).toBeNull();
    expect(tabElements()).toHaveLength(2);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(dialog()).not.toBeNull();
  });

  it("does not open the palette behind the recovery dialog", async () => {
    await mountWithRecovery([recoveryItem()]);
    expect(dialog()?.textContent).toContain("发现未保存的内容");

    const quickOpen = pressWindowKey({ key: "p", metaKey: true });
    const command = pressWindowKey({ key: "P", metaKey: true, shiftKey: true });
    const heading = pressWindowKey({ key: "O", metaKey: true, shiftKey: true });
    await settle();

    expect(quickOpen.defaultPrevented).toBe(false);
    expect(command.defaultPrevented).toBe(false);
    expect(heading.defaultPrevented).toBe(false);
    expect(dialog()?.textContent).toContain("发现未保存的内容");
    expect(
      document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
    ).toBeNull();
  });

  it("closes the palette when the recovery dialog appears", async () => {
    await mountAppWithApi();
    pressPaletteShortcut("P");
    await settle();
    expect(
      document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
    ).not.toBeNull();

    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    mocks.listRecovery.mockResolvedValue({
      items: [recoveryItem()],
      otherFolders: 0,
    });
    await appState.exposedApp!.value.chooseFolder();
    await settle();

    expect(dialog()?.textContent).toContain("发现未保存的内容");
    expect(
      document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
    ).toBeNull();
  });

  it("does not open the palette while recovery is being listed", async () => {
    mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    const pending = deferred<{
      items: import("./services/backend").RecoveryItem[];
      otherFolders: number;
    }>();
    mocks.listRecovery.mockReturnValue(pending.promise);

    await mountAppWithApi();
    appState.exposedApp!.value.openCommandPalette("command");
    await settle();
    expect(
      document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
    ).toBeNull();

    pending.resolve({ items: [], otherFolders: 0 });
    await settle();
  });

  it("does not open the palette directly while the recovery dialog is shown", async () => {
    await mountAppWithApi();
    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    mocks.listRecovery.mockResolvedValue({
      items: [recoveryItem()],
      otherFolders: 0,
    });
    await appState.exposedApp!.value.chooseFolder();
    await settle();
    expect(dialog()).not.toBeNull();

    const querySelector = vi
      .spyOn(document, "querySelector")
      .mockReturnValue(null);
    appState.exposedApp!.value.openCommandPalette("command");
    querySelector.mockRestore();
    await settle();

    expect(dialog()).not.toBeNull();
    expect(
      document.querySelector('[role="combobox"][aria-label^="命令面板"]'),
    ).toBeNull();
  });

  it("marks changed and missing copies instead of a word difference", async () => {
    await mountWithRecovery([
      recoveryItem({
        id: "1111111111111111",
        path: "b.md",
        name: "b.md",
        diskState: "changed",
      }),
      recoveryItem({
        id: "2222222222222222",
        path: "c.md",
        name: "c.md",
        diskState: "missing",
        diskText: "",
      }),
    ]);
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("磁盘上的文件已更改");
    expect(text).toContain("文件已不存在");
    expect(text).not.toContain("多 1 字");
  });

  it("restores unchanged copies and writes them back after the dialog closes", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([recoveryItem()]);

    expect(dialogButton("全部恢复").className).toContain("button-primary");
    expect(dialogButton("全部恢复").className).not.toContain(
      "border-[var(--accent-primary)]",
    );
    expect(dialogButton("逐个查看").className).toContain("button-secondary");
    dialogButton("全部恢复").click();
    await settle();
    expect(dialog()).toBeNull();
    expect(editorView().state.doc.toString()).toBe("# A\nmore\n");
    expect(mocks.writeFile).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A\nmore\n", 1);
    expect(mocks.deleteRecovery).toHaveBeenCalledWith(
      "0123456789abcdef",
      1,
    );
  });

  it("keeps changed copies from being saved automatically", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([
      recoveryItem({ diskState: "changed", diskText: "# Disk\n" }),
    ]);

    dialogButton("全部恢复").click();
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    replaceEditorText("# A\nmore\nedited\n");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.saveRecovery).toHaveBeenCalledWith(
      expect.objectContaining({ baselineUnconfirmed: true }),
      1,
    );

    mocks.readFile.mockResolvedValue("# Disk\n");
    button("载入磁盘版本").click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("# Disk\n");
    expect(mocks.deleteRecovery).toHaveBeenCalledWith(
      "0123456789abcdef",
      1,
    );
  });

  it("restores a deleted file and reaches the delete banner", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([
      recoveryItem({ diskState: "missing", diskText: "" }),
    ]);

    dialogButton("全部恢复").click();
    await settle();
    expect(appState.host.textContent).toContain(
      "此文件已在磁盘上被删除或移走",
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    button("重新保存").click();
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A\nmore\n", 1);
  });

  it("reviews copies behind the restored banner and keeps them on request", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([recoveryItem()]);

    dialogButton("逐个查看").click();
    await settle();
    expect(dialog()).toBeNull();
    expect(appState.host.textContent).toContain("这是恢复的内容");
    expect(appState.host.textContent).toContain("保留恢复内容");
    expect(appState.host.textContent).toContain("使用磁盘版本");
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    button("保留恢复内容").click();
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A\nmore\n", 1);
    expect(mocks.deleteRecovery).toHaveBeenCalledWith(
      "0123456789abcdef",
      1,
    );
  });

  it("treats Esc as review without writing", async () => {
    await mountWithRecovery([recoveryItem()]);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await settle();
    expect(dialog()).toBeNull();
    expect(appState.host.textContent).toContain("这是恢复的内容");
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.discardRecovery).not.toHaveBeenCalled();
    expect(mocks.restoreRecoverySingleFile).not.toHaveBeenCalled();
  });

  it("discards only the listed copies", async () => {
    await mountWithRecovery([
      recoveryItem({ id: "1111111111111111", path: "b.md", name: "b.md" }),
      recoveryItem({ id: "2222222222222222", path: "c.md", name: "c.md" }),
    ]);
    dialogButton("全部丢弃").click();
    await settle();
    expect(mocks.discardRecovery).toHaveBeenCalledWith(
      ["1111111111111111", "2222222222222222"],
      1,
    );
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("re-authorizes a single file through its copy", async () => {
    vi.useFakeTimers();
    const item = recoveryItem({
      id: "3333333333333333",
      kind: "single",
      root: "",
      path: "/tmp/note.md",
      name: "note.md",
      diskText: "old\n",
      text: "new\n",
    });
    await mountWithRecovery([item]);

    dialogButton("全部恢复").click();
    await settle();
    expect(mocks.restoreRecoverySingleFile).toHaveBeenCalledWith(
      "3333333333333333",
    );
    expect(appState.host.querySelector('[role="tab"]')?.textContent).toContain(
      "note.md",
    );
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeSingleFile).toHaveBeenCalledWith("/tmp/note.md", "new\n");
  });

  it("writes a copy two seconds after becoming dirty, then every five seconds", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockImplementation(() => new Promise<void>(() => {}));
    replaceEditorText("# A\n0\n");
    await settle();
    for (let step = 1; step <= 3; step++) {
      await vi.advanceTimersByTimeAsync(500);
      replaceEditorText(`# A\n${step}\n`);
      await settle();
    }
    await vi.advanceTimersByTimeAsync(499);
    expect(mocks.saveRecovery).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.saveRecovery).toHaveBeenCalledTimes(1);

    for (let step = 4; step <= 12; step++) {
      await vi.advanceTimersByTimeAsync(500);
      replaceEditorText(`# A\n${step}\n`);
      await settle();
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.saveRecovery).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.saveRecovery).toHaveBeenCalledTimes(2);
  });

  it("writes a copy immediately when a save fails", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockRejectedValueOnce(new Error("read-only"));
    replaceEditorText("# Changed\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(appState.host.textContent).toContain("保存失败");
    expect(mocks.saveRecovery).toHaveBeenCalled();
  });

  it("removes the copy after the user discards changes on close", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockRejectedValue(new Error("read-only"));
    replaceEditorText("# Changed\n");
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalled();

    tabNamed("a.md")
      .querySelector<HTMLButtonElement>('button[aria-label^="关闭"]')
      ?.click();
    await settle();
    expect(dialog()?.textContent).toContain("放弃更改并关闭");
    dialogButton("放弃更改并关闭").click();
    await settle();
    expect(mocks.deleteRecovery).toHaveBeenCalled();
  });

  it("shows the dialog again after opening a folder that has copies", async () => {
    await mountApp();
    await openFile();
    mocks.listRecovery.mockImplementation(async (generation: number) =>
      generation === 2
        ? {
            items: [
              recoveryItem({
                root: "/second",
                path: "b.md",
                name: "b.md",
              }),
            ],
            otherFolders: 0,
          }
        : { items: [], otherFolders: 0 },
    );
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/second", 2));
    sidebarButton("切换文件夹").click();
    await settle();
    dialogButton("切换").click();
    await settle();
    expect(dialog()?.textContent).toContain("发现未保存的内容");
    expect(dialog()?.textContent).toContain("b.md");
  });

  it("keeps the copy when the close save fails and the user still closes", async () => {
    await mountApp();
    await openFile();
    mocks.writeFile.mockRejectedValue(new Error("read-only"));
    replaceEditorText("# Changed\n");
    await appState.closeHandler?.(42);
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalled();
    expect(mocks.finishClose).toHaveBeenCalledWith(42, false);
    expect(mocks.deleteRecovery).not.toHaveBeenCalled();
  });

  it("does not rewrite an untouched restored copy when the window closes", async () => {
    await mountWithRecovery([recoveryItem()]);
    dialogButton("逐个查看").click();
    await settle();
    mocks.saveRecovery.mockClear();

    await appState.closeHandler?.(9);
    await settle();
    expect(mocks.saveRecovery).not.toHaveBeenCalled();
    expect(mocks.finishClose).toHaveBeenCalledWith(9, false);
  });

  it("rechecks disk state when restoring after the dialog opened", async () => {
    await mountWithRecovery([recoveryItem()]);
    mocks.listRecovery.mockResolvedValue({
      items: [recoveryItem({ diskState: "changed", diskText: "# New\n" })],
      otherFolders: 0,
    });
    vi.useFakeTimers();
    dialogButton("全部恢复").click();
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    expect(editorView().state.doc.toString()).toBe("# A\nmore\n");
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("does not replace a newer baseline while the dialog is open", async () => {
    mocks.getWorkspaceTabs.mockResolvedValue({
      tabs: [{ kind: "markdown", path: "a.md" }],
      active: "a.md",
    });
    appState.openFileText = "# Disk\n";
    await mountWithRecovery([
      recoveryItem({ diskText: "# Disk\n", text: "# Disk\nrecovered\n" }),
    ]);
    appState.openFileText = "# Pulled\n";
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(editorView().state.doc.toString()).toBe("# Pulled\n");

    vi.useFakeTimers();
    dialogButton("全部恢复").click();
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("rechecks before keeping restored content", async () => {
    await mountWithRecovery([recoveryItem()]);
    dialogButton("逐个查看").click();
    await settle();
    mocks.listRecovery.mockResolvedValue({
      items: [recoveryItem({ diskState: "changed", diskText: "# New\n" })],
      otherFolders: 0,
    });

    button("保留恢复内容").click();
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("writes reviewed edits when List only reports a lost baseline hash", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([recoveryItem()]);
    dialogButton("逐个查看").click();
    await settle();
    replaceEditorText("# A\nmore!\n");
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "# A\nmore!\n",
        baselineUnconfirmed: true,
      }),
      1,
    );

    mocks.listRecovery.mockResolvedValue({
      items: [
        recoveryItem({
          text: "# A\nmore!\n",
          diskText: "# A\n",
          diskState: "changed",
        }),
      ],
      otherFolders: 0,
    });
    button("保留恢复内容").click();
    await settle();
    expect(appState.host.textContent).not.toContain(
      "此文件已在 Nicole 之外被修改",
    );
    expect(mocks.writeFile).toHaveBeenCalledWith(
      "a.md",
      "# A\nmore!\n",
      1,
    );
  });

  it("reports a real disk change after editing a reviewed copy", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([recoveryItem()]);
    dialogButton("逐个查看").click();
    await settle();
    replaceEditorText("# A\nmore!\n");
    await vi.advanceTimersByTimeAsync(2000);
    await settle();

    mocks.listRecovery.mockResolvedValue({
      items: [
        recoveryItem({
          text: "# A\nmore!\n",
          diskText: "# Disk\n",
          diskState: "changed",
        }),
      ],
      otherFolders: 0,
    });
    button("保留恢复内容").click();
    await settle();
    expect(appState.host.textContent).toContain(
      "此文件已在 Nicole 之外被修改",
    );
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("does not save over a watcher update while rechecking restored content", async () => {
    await mountWithRecovery([recoveryItem()]);
    dialogButton("逐个查看").click();
    await settle();

    const pending = deferred<{
      items: import("./services/backend").RecoveryItem[];
      otherFolders: number;
    }>();
    mocks.listRecovery.mockReturnValueOnce(pending.promise);
    button("保留恢复内容").click();
    await settle();

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    pending.resolve({
      items: [recoveryItem({ diskState: "changed" })],
      otherFolders: 0,
    });
    await settle();

    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(appState.host.textContent).toContain(
      "此文件已在 Nicole 之外被修改",
    );
  });

  it("does not write when rechecking makes the copy unrestorable", async () => {
    await mountWithRecovery([
      recoveryItem({ text: "# A\nmore\n", diskText: "" }),
    ]);
    dialogButton("逐个查看").click();
    await settle();

    mocks.listRecovery.mockResolvedValue({
      items: [
        recoveryItem({
          text: "# A\nmore\n",
          diskText: "",
          diskState: "changed",
          restorable: false,
          reason: "无法读取文件",
        }),
      ],
      otherFolders: 0,
    });
    button("保留恢复内容").click();
    await settle();
    expect(appState.host.textContent).toContain(
      "此文件已在 Nicole 之外被修改",
    );
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("does not restore from the old list when rechecking fails", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([recoveryItem()]);
    mocks.listRecovery.mockRejectedValueOnce(new Error("unavailable"));

    dialogButton("全部恢复").click();
    await settle();
    expect(appState.host.textContent).toContain("无法确认恢复内容");
    expect(dialog()).not.toBeNull();

    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("rewrites a copy when only the baseline flag changes", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockImplementation(() => new Promise<void>(() => {}));
    replaceEditorText("# A\nchanged\n");
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalledWith(
      expect.objectContaining({ baselineUnconfirmed: false }),
      1,
    );

    mocks.saveRecovery.mockClear();
    appState.watchEvents?.([{ op: "remove", path: "a.md", isDir: false }]);
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "# A\nchanged\n",
        baselineUnconfirmed: true,
      }),
      1,
    );
  });

  it("moves a dirty tab's copy when its path changes", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockImplementation(() => new Promise<void>(() => {}));
    replaceEditorText("# A\nchanged\n");
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalled();

    mocks.deleteRecovery.mockClear();
    mocks.saveRecovery.mockClear();
    appState.watchEvents?.([{ op: "rename", oldPath: "a.md", path: "b.md", isDir: false }]);
    await settle();
    expect(mocks.deleteRecovery).toHaveBeenCalledWith(
      "0123456789abcdef",
      1,
    );
    expect(mocks.saveRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "b.md",
        text: "# A\nchanged\n",
      }),
      1,
    );
    expect(appState.host.querySelector('[role="tab"]')?.textContent).toContain("b.md");
  });

  it("keeps autosaving other tabs while the recovery dialog is open", async () => {
    vi.useFakeTimers();
    await mountAppWithApi();
    await appState.exposedApp!.value.openSingleFile("/tmp/single.md", "single.md");
    await settle();
    replaceEditorText("# Single changed\n");
    await settle();

    mocks.listRecovery.mockResolvedValue({
      items: [recoveryItem()],
      otherFolders: 0,
    });
    mocks.openFolder.mockResolvedValue(folder("/notes", 1));
    button("打开文件夹").click();
    await settle();
    expect(dialog()).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeSingleFile).toHaveBeenCalledWith(
      "/tmp/single.md",
      "# Single changed\n",
    );
  });

  it("does not save a listed file while the dialog is open", async () => {
    vi.useFakeTimers();
    await mountAppWithApi();
    await appState.exposedApp!.value.openSingleFile("/tmp/single.md", "single.md");
    await settle();
    replaceEditorText("# Single changed\n");
    await settle();

    mocks.listRecovery.mockResolvedValue({
      items: [
        recoveryItem({
          kind: "single",
          root: "",
          path: "/tmp/single.md",
          name: "single.md",
          text: "# Copy\n",
          diskText: "# Single\n",
        }),
      ],
      otherFolders: 0,
    });
    mocks.openFolder.mockResolvedValue(folder("/notes", 1));
    button("打开文件夹").click();
    await settle();
    expect(dialog()).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeSingleFile).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(mocks.writeSingleFile).not.toHaveBeenCalled();
  });

  it("waits for recovery writes before completing the close", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    replaceEditorText("# Changed\n");
    const copy = deferred<string>();
    mocks.saveRecovery.mockReturnValue(copy.promise);

    const closing = appState.closeHandler?.(12);
    await settle();
    expect(mocks.finishClose).not.toHaveBeenCalled();

    copy.resolve("0123456789abcdef");
    await closing;
    await settle();
    expect(mocks.finishClose).toHaveBeenCalledWith(12, true);
  });

  it("bounds the wait for a stuck recovery write", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    replaceEditorText("# Changed\n");
    mocks.saveRecovery.mockImplementation(() => new Promise<string>(() => {}));

    const closing = appState.closeHandler?.(13);
    await settle();
    expect(mocks.finishClose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await closing;
    expect(mocks.finishClose).toHaveBeenCalledWith(13, true);
  });

  it("waits for the recovery decision before handling an opened file", async () => {
    await mountWithRecovery([recoveryItem()]);
    mocks.takePendingOpenedEntries.mockClear();
    appState.pendingFiles = ["/notes/b.md"];
    appState.openHandler?.();
    await settle();
    expect(pendingOpenDrainCalls()).toBe(0);

    dialogButton("逐个查看").click();
    await settle();
    expect(pendingOpenDrainCalls()).toBeGreaterThan(0);
  });

  it("does not delete a copy when new input follows a successful save", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    const first = deferred<void>();
    const second = deferred<void>();
    mocks.writeFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValue(second.promise);
    replaceEditorText("# First\n");
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    expect(mocks.saveRecovery).toHaveBeenCalled();

    replaceEditorText("# Second\n");
    first.resolve();
    await settle();
    expect(mocks.deleteRecovery).not.toHaveBeenCalled();

    second.resolve();
    await settle();
    expect(mocks.deleteRecovery).toHaveBeenCalledWith(
      "0123456789abcdef",
      1,
    );
  });
});
