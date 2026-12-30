import {
  appSetupState,
  appState,
  button,
  buttons,
  closeSettingsTab,
  defaultSettings,
  deferred,
  dialog,
  dialogButton,
  dispatchAppCommand,
  dispatchKey,
  editorView,
  headerModeButton,
  lastSearch,
  mocks,
  mountApp,
  mountAppWithApi,
  openConfirmedSingleFile,
  openFile,
  openFolder,
  openPath,
  openSettingsFromShortcut,
  outlineToggle,
  paletteOffers,
  prepareFolderSwitch,
  pressAppShortcut,
  pressMod,
  pressWindowKey,
  rightClick,
  runAppCommand,
  searchLine,
  searchLineFromPart,
  selectPaletteOption,
  settingsCheckbox,
  settingsFontInput,
  settingsTabs,
  settingsView,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  sidebarButton,
  sidebarToggle,
  slashMenuElement,
  tabElements,
  tabNamed,
  themeToggle,
  treeRow,
  typeIntoEditor,
  typePalette,
  typeSearch,
  typeSettingsFont,
  typeSlashAtEnd,
} from "./test-app-harness";
import type { StoredTab } from "./services/backend";
import { describe, expect, it, vi } from "vitest";

setupAppTestHarness();

function setChecked(input: HTMLInputElement, checked: boolean) {
  input.checked = checked;
  input.dispatchEvent(new Event("change"));
}

describe("settings tab", () => {
  type RestoredLayout = {
    tabs: StoredTab[];
    active: string;
    recentFiles: string[];
  };

  async function recordShortcut(commandId: string, init: KeyboardEventInit) {
    const target = appState.host.querySelector<HTMLButtonElement>(
      `[data-shortcut-command="${commandId}"]`,
    )!;
    target.click();
    await settle();
    dispatchKey(target, init.key ?? "", init);
    await settle();
  }

  function beginRestore() {
    const stored = deferred<RestoredLayout>();
    mocks.getWorkspaceTabs.mockImplementationOnce(() => stored.promise);
    prepareFolderSwitch("/other", 2);
    pressAppShortcut("o");
    return stored;
  }

  function finishRestore(
    stored: ReturnType<typeof deferred<RestoredLayout>>,
    tabs: StoredTab[] = [{ kind: "markdown", path: "b.md" }],
    active = "b.md",
  ) {
    stored.resolve({ tabs, active, recentFiles: [] });
  }

  async function switchFromOpenDocument() {
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# Restored\n" });
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    tabNamed("a.md").click();
    await settle();
    const stored = beginRestore();
    await settle();
    dialogButton("切换").click();
    await settle();
    expect(mocks.getWorkspaceTabs).toHaveBeenLastCalledWith("/other");
    expect(settingsView()).not.toBeNull();
    return stored;
  }

  it("writing preferences allow an editor command to reuse a replaced application key", async () => {
    await mountApp();
    await openFile("a.md", "hello\n");
    await openSettingsFromShortcut();
    await recordShortcut("app.save", { key: "s", code: "KeyS", metaKey: true, altKey: true });
    await recordShortcut("format.bold", { key: "s", code: "KeyS", metaKey: true });
    pressAppShortcut("w");
    await settle();
    editorView().dispatch({ selection: { anchor: 0, head: 5 } });
    pressMod("s", "KeyS", "macos");
    await settle();
    expect(editorView().state.doc.toString()).toBe("**hello**\n");
  });

  it("writing preferences update existing shortcut hints and retain Settings access", async () => {
    await mountApp();
    await openFile();
    expect(sidebarToggle("hide").title).not.toContain("⌥⌘S");
    await openSettingsFromShortcut();
    await recordShortcut("nav.toggle-sidebar", {
      key: "s",
      code: "KeyS",
      metaKey: true,
      altKey: true,
    });
    expect(sidebarToggle("hide").title).toContain("⌥⌘S");
    await recordShortcut("edit.undo", { key: "z", code: "KeyZ", metaKey: true, altKey: true });
    expect(mocks.setEditAccelerators.mock.calls.at(-1)?.[0]).toBe("Alt+Cmd+z");
    expect(appState.host.querySelector('[data-shortcut-command="app.settings"]')).toBeNull();
    expect(settingsView()).not.toBeNull();
  });

  it("writing preferences preserve the saved baseline and apply after returning to the document", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "你好 hello world\n" });
    await openPath("/notes/a.md");
    typeIntoEditor("新增");
    await openSettingsFromShortcut();

    const section = appState.host.querySelector<HTMLElement>("[data-writing-settings]")!;
    setChecked(section.querySelector<HTMLInputElement>('input[type="checkbox"]')!, true);
    const size = section.querySelector<HTMLInputElement>('input[type="number"]')!;
    size.value = "24";
    size.dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.setWritingPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        focusMode: true,
        fontSize: 24,
        lineHeight: 1.7,
        contentWidth: 65,
      }),
    );

    pressAppShortcut("w");
    await settle();
    expect(editorView().dom.classList.contains("cm-nicole-focus")).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--reading-font-size")).toBe("24px");
    expect(editorView().state.doc.toString()).toContain("新增");
    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(editorView().state.doc.toString()).toBe("你好 hello world\n");
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(appState.host.querySelector("[data-writing-statistics]")?.textContent).toContain("4 字");
  });

  it("writing preferences wait for initial settings without issuing a competing read", async () => {
    vi.useFakeTimers();
    const loaded = deferred<any>();
    mocks.getSettings.mockReturnValue(loaded.promise);
    await mountAppWithApi();
    await openSettingsFromShortcut();

    const reads = mocks.getSettings.mock.calls.length;
    setChecked(
      appState.host.querySelector<HTMLInputElement>(
        '[data-writing-settings] input[type="checkbox"]',
      )!,
      true,
    );
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(mocks.getSettings).toHaveBeenCalledTimes(reads);
    expect(mocks.setWritingPreferences).not.toHaveBeenCalled();

    loaded.resolve(
      defaultSettings({
        writingPreferences: {
          fontSize: 26,
          lineHeight: 2,
          contentWidth: 80,
          keybindings: {},
          customCss: "",
          focusMode: false,
          typewriterMode: false,
        },
      }),
    );
    await settle();
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.setWritingPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ focusMode: true, fontSize: 26, lineHeight: 2, contentWidth: 80 }),
    );
  });

  it("toggles CJK visual typography for read-only comparison preview without mutating source or editor, and rolls back on failure", async () => {
    await import("./editor/rendering/preview");
    await mountApp();
    vi.useFakeTimers();
    const originalSource = "中文English「标点」\n";
    await setupWorkspace({ "a.md": originalSource });
    await openPath("/notes/a.md");
    appState.host.querySelector<HTMLButtonElement>("[data-comparison-toggle]")!.click();
    await vi.advanceTimersByTimeAsync(200);
    await settle();

    const comparisonPreview = () =>
      appState.host.querySelector("#comparison-pane .nicole-reading-preview");
    const cjkToggle = () =>
      appState.host.querySelector<HTMLInputElement>(
        "[data-writing-settings] input[data-cjk-typography]",
      )!;
    expect(comparisonPreview()?.getAttribute("data-nicole-cjk-typography")).toBe("true");
    expect(editorView().contentDOM.hasAttribute("data-nicole-cjk-typography")).toBe(false);

    await openSettingsFromShortcut();
    expect(cjkToggle().checked).toBe(true);
    setChecked(cjkToggle(), false);
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.setWritingPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ cjkTypography: false }),
    );
    pressAppShortcut("w");
    await vi.advanceTimersByTimeAsync(200);
    await settle();
    expect(comparisonPreview()?.hasAttribute("data-nicole-cjk-typography")).toBe(false);
    expect(editorView().state.doc.toString()).toBe(originalSource);

    mocks.setWritingPreferences.mockRejectedValueOnce(new Error("disk full"));
    await openSettingsFromShortcut();
    expect(cjkToggle().checked).toBe(false);
    setChecked(cjkToggle(), true);
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(cjkToggle().checked).toBe(false);
  });

  it("opens one global settings tab from every entry without a workspace", async () => {
    await mountAppWithApi();
    await openSettingsFromShortcut();
    expect(settingsTabs()).toHaveLength(1);
    expect(settingsTabs()[0]!.getAttribute("title")).toBe("设置");
    expect(settingsView()).not.toBeNull();
    expect(mocks.setSettingsAccelerator).toHaveBeenCalledWith("Cmd+,");

    await openSettingsFromShortcut();
    await runAppCommand("app.settings");
    expect(settingsTabs()).toHaveLength(1);

    pressAppShortcut("P", true);
    await settle();
    expect(paletteOffers("设置")).toBe(true);
    await selectPaletteOption("设置");
    expect(settingsTabs()).toHaveLength(1);

    pressAppShortcut("w");
    await settle();
    expect(settingsTabs()).toHaveLength(0);
    await openFolder();
    sidebarButton("设置").click();
    await settle();
    expect(settingsTabs()).toHaveLength(1);
    expect(settingsView()).not.toBeNull();
  });

  it("orders settings with Ctrl+Tab and includes it in close-other tabs", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    expect(settingsTabs()[0]!.getAttribute("aria-selected")).toBe("true");

    pressWindowKey({ key: "Tab", ctrlKey: true });
    await settle();
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");

    await rightClick(tabNamed("a.md"), "close-other-tabs");
    expect(settingsTabs()).toHaveLength(0);
    expect(tabNamed("a.md")).toBeTruthy();
  });

  it("keeps settings across root switches and closing the workspace while filtering saved layouts", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    expect(settingsTabs()).toHaveLength(1);

    prepareFolderSwitch("/other", 2);
    pressAppShortcut("o");
    await settle();
    dialogButton("切换").click();
    await settle();
    expect(settingsTabs()).toHaveLength(1);
    expect(settingsView()).not.toBeNull();
    expect(tabElements().map((tab) => tab.textContent?.trim())).toContain("设置");

    const savedTabs = mocks.saveWorkspaceTabs.mock.calls.flatMap(
      (call) => call[1] as { kind: string }[],
    );
    expect(savedTabs.every((tab) => tab.kind !== "settings")).toBe(true);

    await runAppCommand("app.close-workspace");
    expect(settingsTabs()).toHaveLength(1);
    expect(settingsView()).not.toBeNull();

    pressAppShortcut("w");
    await settle();
    expect(settingsTabs()).toHaveLength(0);
    expect(button("打开文件夹")).toBeTruthy();
  });

  it("hides editor chrome and leaves the background document untouched", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    const view = editorView();
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "typed\n" },
      userEvent: "input.type",
    });
    view.dispatch({ selection: { anchor: 3, head: 6 } });
    await openSettingsFromShortcut();

    expect(appState.host.querySelector(".cm-editor")).toBeNull();
    expect(buttons("源码").filter((item) => item.closest("header"))).toHaveLength(0);
    expect(outlineToggle()).toBeNull();
    expect(appState.host.querySelector("footer")?.textContent?.trim()).toBe("");
    const saved = pressAppShortcut("s");
    await settle();
    expect(saved.defaultPrevented).toBe(true);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    pressAppShortcut("w");
    await settle();
    const restored = editorView();
    expect(restored.state.doc.toString()).toBe("# A\ntyped\n");
    expect(restored.state.selection.main.from).toBe(3);
    expect(restored.state.selection.main.to).toBe(6);
  });

  it("applies font text immediately and keeps selection and undo history", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "hello\n" });
    await openPath("/notes/a.md");
    typeIntoEditor("X");
    await settle();
    editorView().dispatch({ selection: { anchor: 1, head: 4 } });
    await openSettingsFromShortcut();
    typeSettingsFont("reading", "Songti SC");
    expect(document.documentElement.style.getPropertyValue("--app-font-reading")).toContain(
      '"Songti SC"',
    );
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(mocks.setFonts).toHaveBeenCalledWith("", "Songti SC", "");

    pressAppShortcut("w");
    await settle();
    const restored = editorView();
    expect(restored.state.selection.main.from).toBe(1);
    expect(restored.state.selection.main.to).toBe(4);
    expect(restored.state.doc.toString()).toContain("X");
    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(restored.state.doc.toString()).not.toContain("X");
  });

  it("closes the slash menu for a disabled mode without affecting another mode", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "\n" });
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    settingsCheckbox("editing", 1).click();
    await settle();
    expect(mocks.setSlashEnabled).toHaveBeenCalledWith("live", false);
    pressAppShortcut("w");
    await settle();

    editorView().dispatch({ selection: { anchor: 0 } });
    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).toBeNull();

    const immersive = headerModeButton("沉浸");
    immersive.click();
    await settle();
    expect(immersive.getAttribute("aria-pressed")).toBe("true");
    const ready = editorView();
    ready.dispatch({
      changes: { from: 0, to: ready.state.doc.length, insert: "\n" },
      selection: { anchor: 0 },
    });
    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();
  });

  it("keeps late init from replacing user choices and writes the last font intent", async () => {
    vi.useFakeTimers();
    const loaded = deferred<Record<string, unknown>>();
    mocks.getSettings.mockImplementation(() => loaded.promise);
    await mountAppWithApi();
    await openSettingsFromShortcut();

    const darkThemeRadio = () =>
      appState.host.querySelector<HTMLInputElement>(
        '[data-theme-option="dark"] input[type="radio"]',
      )!;
    setChecked(darkThemeRadio(), true);
    const showAll = settingsCheckbox("file-tree", 0);
    setChecked(showAll, false);
    typeSettingsFont("reading", "First");
    typeSettingsFont("reading", "Second");

    loaded.resolve(
      defaultSettings({
        editorMode: "source",
        showAllFiles: true,
        hideMarkdownExtension: true,
        readingFont: "Stale",
        slashEnabled: { live: false, immersive: true, source: true },
      }),
    );
    await settle();
    expect(darkThemeRadio().checked).toBe(true);
    expect(showAll.checked).toBe(false);
    expect(settingsFontInput("reading").value).toBe("Second");
    expect(settingsCheckbox("file-tree", 1).checked).toBe(true);
    expect(
      appState.host.querySelector<HTMLInputElement>('[data-slash-mode="live"]')!.checked,
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(mocks.setFonts).toHaveBeenCalledWith("", "Second", "");
    const fontCalls = mocks.setFonts.mock.calls.length;
    typeSettingsFont("reading", "Third");
    typeSettingsFont("reading", "Fourth");
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(mocks.setFonts).toHaveBeenCalledTimes(fontCalls + 1);
    expect(mocks.setFonts).toHaveBeenLastCalledWith("", "Fourth", "");
  });

  it("does not let an older failed write undo a newer preference intent", async () => {
    await mountApp();
    await openSettingsFromShortcut();
    const showAll = settingsCheckbox("file-tree", 0);
    mocks.setShowAllFiles
      .mockRejectedValueOnce(new Error("readonly"))
      .mockResolvedValueOnce(undefined);
    setChecked(showAll, false);
    setChecked(showAll, true);
    await settle();
    expect(mocks.setShowAllFiles).toHaveBeenNthCalledWith(1, false);
    expect(mocks.setShowAllFiles).toHaveBeenNthCalledWith(2, true);
    expect(settingsCheckbox("file-tree", 0).checked).toBe(true);
  });

  it("reverts a failed settings write and reports it once", async () => {
    await mountApp();
    await openSettingsFromShortcut();
    mocks.setShowAllFiles.mockRejectedValueOnce(new Error("readonly"));
    setChecked(settingsCheckbox("file-tree", 0), false);
    await settle();
    await vi.waitFor(() => expect(appState.host.textContent).toContain("保存设置失败"));
    expect(settingsCheckbox("file-tree", 0).checked).toBe(true);
    expect(mocks.setShowAllFiles).toHaveBeenCalledTimes(1);
  });

  it("cancels a batch close atomically with settings and dirty documents", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    typeIntoEditor("dirty");
    await openSettingsFromShortcut();
    tabNamed("a.md").click();
    await settle();
    mocks.writeFile.mockRejectedValue(new Error("readonly"));
    await rightClick(tabNamed("a.md"), "close-all-tabs");
    expect(dialog()).not.toBeNull();
    dialogButton("取消").click();
    await settle();
    expect(tabNamed("a.md")).toBeTruthy();
    expect(tabNamed("设置")).toBeTruthy();
    expect(editorView().state.doc.toString()).toContain("dirty");
  });

  it("E4 R1 fix: keeps cross-control writes and the toolbar command in queue order", async () => {
    await mountApp();
    await openSettingsFromShortcut();
    const gate = deferred<void>();
    const effects: string[] = [];
    mocks.setTheme.mockImplementation(async () => {
      await gate.promise;
      effects.push("theme");
    });
    mocks.setShowAllFiles.mockImplementation(async () => void effects.push("tree"));
    mocks.setFonts.mockImplementation(async () => void effects.push("fonts"));
    mocks.setFormatToolbarVisible.mockImplementation(async () => void effects.push("toolbar"));
    vi.useFakeTimers();
    setChecked(
      appState.host.querySelector<HTMLInputElement>(
        '[data-theme-option="dark"] input[type="radio"]',
      )!,
      true,
    );
    settingsCheckbox("file-tree", 0).click();
    typeSettingsFont("reading", "New Reading");
    await vi.advanceTimersByTimeAsync(350);
    dispatchAppCommand("app.show-format-toolbar");
    await settle();
    expect(effects).toEqual([]);
    expect(mocks.setFonts).not.toHaveBeenCalled();
    expect(mocks.setFormatToolbarVisible).not.toHaveBeenCalled();

    gate.resolve();
    await settle();
    expect(effects).toEqual(["theme", "tree", "fonts", "toolbar"]);
    expect(mocks.setFonts).toHaveBeenLastCalledWith("", "New Reading", "");
    expect(mocks.setFormatToolbarVisible).toHaveBeenLastCalledWith(true);
  });

  it("E4 R1 fix: keeps a background external read behind settings", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# Before\n" });
    await openPath("/notes/a.md");
    const read = deferred<string>();
    mocks.readFile.mockImplementation(() => read.promise);
    appState.watchEvents!([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(mocks.readFile).toHaveBeenCalledWith("a.md");
    await openSettingsFromShortcut();
    read.resolve("# After\n");
    await settle();

    expect(settingsView()).not.toBeNull();
    expect(appState.host.querySelector(".cm-editor")).toBeNull();
    expect(appState.host.textContent).not.toContain("已载入磁盘上的新内容");
    tabNamed("a.md").click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("# After\n");
  });

  it("E4 R1 fix: restores the saved font baseline after an early write fails", async () => {
    const loaded = deferred<Record<string, unknown>>();
    const write = deferred<void>();
    mocks.getSettings.mockImplementation(() => loaded.promise);
    mocks.setFonts.mockImplementation(() => write.promise);
    await mountAppWithApi();
    await openSettingsFromShortcut();

    typeSettingsFont("ui", "New UI");
    loaded.resolve(
      defaultSettings({
        uiFont: "Old UI",
        readingFont: "Old Reading",
        codeFont: "Old Code",
      }),
    );
    await settle();
    await vi.waitFor(() => expect(mocks.setFonts).toHaveBeenCalled());
    write.reject(new Error("readonly"));
    await settle();
    await vi.waitFor(() => expect(appState.host.textContent).toContain("保存设置失败"));
    expect(settingsFontInput("ui").value).toBe("Old UI");
    expect(settingsFontInput("reading").value).toBe("Old Reading");
    expect(settingsFontInput("code").value).toBe("Old Code");
  });

  it("E4 R1 fix: keeps settings when an earlier ordinary file read returns", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    const read = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "b.md" ? read.promise : Promise.resolve("# A\n"),
    );
    treeRow("b.md").click();
    await settle();
    expect(mocks.readFile).toHaveBeenCalledWith("b.md");

    await openSettingsFromShortcut();
    expect(settingsView()).not.toBeNull();
    read.resolve("# B\n");
    await settle();
    expect(settingsView()).not.toBeNull();
    expect(tabElements().some((tab) => tab.textContent?.includes("b.md"))).toBe(false);
  });

  it("E4 R1 fix: lets a new ordinary open join the read started before settings", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    const read = deferred<string>();
    mocks.readFile.mockImplementation((path: string) =>
      path === "b.md" ? read.promise : Promise.resolve("# A\n"),
    );
    treeRow("b.md").click();
    await settle();
    await openSettingsFromShortcut();
    treeRow("b.md").click();
    await settle();

    read.resolve("# B\n");
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# B\n");
  });

  it("E4 R1 fix: opens a workspace search result from settings", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "foo\nnext\n" });
    await openSettingsFromShortcut();
    sidebarButton("搜索工作区").click();
    await settle();
    typeSearch("foo");
    await vi.waitFor(() => expect(appState.searchSessions).toHaveLength(1));
    lastSearch().onLine(searchLine("a.md", 1, "foo", 0, "foo"));
    await settle();
    const result = appState.host.querySelector<HTMLButtonElement>("[data-search-result]");
    expect(result).not.toBeNull();
    result!.click();
    await settle();

    const view = editorView();
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      "foo",
    );
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
  });

  it("E4 R1 fix: revokes a settings-source search after the tab changes", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "foo\n" });
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    const line = searchLineFromPart(searchLine("b.md", 1, "foo", 0, "foo"))!;
    const opening = appSetupState().openSearchResult({
      generation: 1,
      line,
      match: line.matches[0],
    });
    expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
    tabNamed("a.md").click();
    await settle();
    read.resolve("foo\n");
    await expect(opening).resolves.toBe(false);
    await settle();

    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(tabElements().some((tab) => tab.textContent?.includes("b.md"))).toBe(false);
  });

  it("E4 R1 fix: cycles tabs from a focused settings control", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    const activeSettingsTab =
      appState.host.querySelector<HTMLButtonElement>("#settings-tab-appearance")!;
    expect(document.activeElement).toBe(activeSettingsTab);

    const event = dispatchKey(activeSettingsTab, "Tab", { ctrlKey: true });
    await settle();
    expect(event.defaultPrevented).toBe(true);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
  });

  it("E4 R1 fix: closes settings with ModW from a focused font input", async () => {
    await mountApp();
    await openSettingsFromShortcut();
    const input = settingsFontInput("ui");
    input.focus();
    expect(document.activeElement).toBe(input);

    const event = dispatchKey(input, "w", { metaKey: true });
    await settle();
    expect(event.defaultPrevented).toBe(true);
    expect(settingsView()).toBeNull();
  });

  it("E4 R1 fix: hides mode controls on start, settings and empty-workspace states", async () => {
    await mountAppWithApi();
    const modeGroup = () => appState.host.querySelector('[role="group"][aria-label="编辑模式"]');
    expect(modeGroup()).toBeNull();

    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    expect(modeGroup()).not.toBeNull();
    await openSettingsFromShortcut();
    expect(modeGroup()).toBeNull();
    pressAppShortcut("w");
    await settle();
    expect(modeGroup()).not.toBeNull();

    pressAppShortcut("w");
    await settle();
    expect(tabElements()).toHaveLength(0);
    expect(modeGroup()).toBeNull();
    sidebarButton("设置").click();
    await settle();
    expect(settingsView()).not.toBeNull();
    expect(modeGroup()).toBeNull();
  });

  it("E4 R2 fix: retries a failed settings baseline once and preserves newer font intent", async () => {
    mocks.getSettings.mockClear();
    const retry = deferred<Record<string, unknown>>();
    mocks.getSettings
      .mockRejectedValueOnce(new Error("initial read failure"))
      .mockImplementationOnce(() => retry.promise);
    await mountAppWithApi();
    await openSettingsFromShortcut();
    try {
      await vi.waitFor(() => expect(mocks.getSettings).toHaveBeenCalledTimes(2));
    } catch (error) {
      retry.resolve({});
      throw error;
    }

    vi.useFakeTimers();
    typeSettingsFont("ui", "First UI");
    typeSettingsFont("reading", "New Reading");
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(mocks.getSettings).toHaveBeenCalledTimes(2);
    expect(mocks.setFonts).not.toHaveBeenCalled();

    retry.resolve(
      defaultSettings({
        recentFolders: ["/should-not-open"],
        uiFont: "Saved UI",
        readingFont: "Saved Reading",
        codeFont: "Saved Code",
      }),
    );
    await settle();
    expect(mocks.setFonts).toHaveBeenLastCalledWith("First UI", "New Reading", "Saved Code");
    expect(mocks.openFolder).not.toHaveBeenCalled();
  });

  it("E4 R2 fix: keeps settings when a confirmed external single-file read returns", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    const read = deferred<string>();
    mocks.readSingleFile.mockImplementation(() => read.promise);
    await openPath("/elsewhere/b.md");
    expect(dialog()?.textContent).toContain("这个文件不在已打开的文件夹中");
    dialogButton("只打开这个文件").click();
    await settle();
    expect(mocks.acceptSingleFile.mock.calls.at(-1)?.[0]).toBe("/elsewhere/b.md");
    expect(mocks.readSingleFile).toHaveBeenCalledWith("/elsewhere/b.md");

    await openSettingsFromShortcut();
    const appearanceTab = () => appState.host.querySelector("#settings-tab-appearance");
    expect(settingsView()).not.toBeNull();
    expect(document.activeElement).toBe(appearanceTab());
    read.resolve("# B\n");
    await settle();

    expect(settingsView()).not.toBeNull();
    expect(document.activeElement).toBe(appearanceTab());
    expect(tabElements().some((tab) => tab.textContent?.includes("b.md"))).toBe(false);
    expect(appState.host.querySelector(".cm-editor")).toBeNull();
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/elsewhere/b.md");
  });

  it("E4 R2 fix: releases a confirmed single-file authorization when accept returns after settings", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    const accept = deferred<{ path: string; name: string }>();
    mocks.acceptSingleFile.mockImplementation(() => accept.promise);
    mocks.readSingleFile.mockResolvedValue("# B\n");
    await openConfirmedSingleFile("/elsewhere/b.md");
    expect(mocks.acceptSingleFile.mock.calls.at(-1)?.[0]).toBe("/elsewhere/b.md");
    expect(mocks.readSingleFile).not.toHaveBeenCalled();

    await openSettingsFromShortcut();
    accept.resolve({ path: "/elsewhere/b.md", name: "b.md" });
    await settle();

    expect(settingsView()).not.toBeNull();
    expect(document.activeElement).toBe(appState.host.querySelector("#settings-tab-appearance"));
    expect(mocks.readSingleFile).not.toHaveBeenCalled();
    expect(mocks.releaseSingleFile).toHaveBeenCalledWith("/elsewhere/b.md");
    expect(tabElements().some((tab) => tab.textContent?.includes("b.md"))).toBe(false);
  });

  it("E4 R2 fix: opens a new single file normally after settings", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    mocks.readSingleFile.mockResolvedValue("# B\n");

    await appSetupState().openSingleFile("/elsewhere/b.md", "b.md");
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# B\n");
  });

  it("E4 R2 fix: lets a newer single-file open join the pending read", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    const read = deferred<string>();
    mocks.readSingleFile.mockImplementation(() => read.promise);
    await openConfirmedSingleFile("/elsewhere/b.md");
    await openSettingsFromShortcut();

    const joining = appSetupState().openSingleFile("/elsewhere/b.md", "b.md");
    await settle();
    read.resolve("# B\n");
    await expect(joining).resolves.toBe(true);
    await settle();

    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# B\n");
    expect(mocks.releaseSingleFile).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "E4 R3 fix: preserves a newer same-path system offer after stale cleanup (during release: %s)",
    async (duringRelease) => {
      await mountApp();
      await setupWorkspace({ "a.md": "# A\n" });
      await openPath("/notes/a.md");
      const path = "/elsewhere/b.md";
      const offered = new Map<string, string>();
      const effects: string[] = [];
      let granted = false;
      const read = deferred<string>();
      const release = deferred<void>();

      mocks.acceptSingleFile.mockImplementation(async (requested: string, offerId?: string) => {
        const current = offered.get(requested);
        effects.push(`accept:${current ?? "none"}:${offerId ?? "legacy"}`);
        if (current === undefined) throw new Error("offer missing");
        if (offerId !== undefined && current !== offerId) throw new Error("offer superseded");
        offered.delete(requested);
        granted = true;
        return { path: requested, name: "b.md" };
      });
      mocks.readSingleFile
        .mockImplementationOnce(() => read.promise)
        .mockImplementation(async () => {
          if (!granted) throw new Error("not granted");
          return "# B\n";
        });
      mocks.releaseSingleFile.mockImplementation(async () => {
        effects.push("release");
        granted = false;
        await release.promise;
      });
      mocks.dismissOfferedFile.mockImplementation(async (requested: string, offerId?: string) => {
        const current = offered.get(requested);
        effects.push(`dismiss:${current ?? "none"}:${offerId ?? "legacy"}`);
        if (offerId === undefined || current === offerId) offered.delete(requested);
      });

      offered.set(path, "offer-1");
      await openPath(path, "offer-1");
      expect(dialog()?.textContent).toContain("这个文件不在已打开的文件夹中");
      dialogButton("只打开这个文件").click();
      await settle();
      expect(mocks.readSingleFile).toHaveBeenCalledTimes(1);

      await openSettingsFromShortcut();
      read.resolve("# B\n");
      await settle();
      expect(mocks.releaseSingleFile).toHaveBeenCalledWith(path);

      if (duringRelease) {
        offered.set(path, "offer-2");
        await openPath(path, "offer-2");
        expect(dialog()).toBeNull();
        release.resolve();
        await settle();
      } else {
        release.resolve();
        await settle();
        expect(dialog()).toBeNull();
        offered.set(path, "offer-2");
        await openPath(path, "offer-2");
      }

      await vi.waitFor(() => expect(dialog()).not.toBeNull());
      dialogButton("只打开这个文件").click();
      await settle();
      expect(appState.host.textContent).not.toContain("无法打开文件");
      expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
      expect(editorView().state.doc.toString()).toBe("# B\n");
      expect(effects).toContain("release");
    },
  );

  it.each([false, true])(
    "E4 R4 fix: settles restored tabs when Settings is retained or closed during restore (closed: %s)",
    async (closeSettings) => {
      await mountApp();
      await setupWorkspace({ "a.md": "# A\n", "b.md": "# Restored\n" });
      await openSettingsFromShortcut();
      const stored = beginRestore();
      await settle();
      expect(mocks.getWorkspaceTabs).toHaveBeenLastCalledWith("/other");
      expect(settingsView()).not.toBeNull();

      if (closeSettings) {
        await closeSettingsTab();
        expect(settingsTabs()).toHaveLength(0);
      }

      finishRestore(stored);
      await settle();

      if (closeSettings) {
        expect(settingsView()).toBeNull();
        expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
        expect(editorView().state.doc.toString()).toBe("# Restored\n");
      } else {
        expect(settingsView()).not.toBeNull();
        expect(settingsTabs()[0]!.getAttribute("aria-selected")).toBe("true");
        await closeSettingsTab();
        expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
        expect(editorView().state.doc.toString()).toBe("# Restored\n");
      }
    },
  );

  it("E4 R4 fix: keeps a tab selected during restore in front", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openConfirmedSingleFile();
    await openSettingsFromShortcut();
    const stored = beginRestore();
    await settle();
    expect(settingsView()).not.toBeNull();

    tabNamed("single.md").click();
    await settle();
    expect(tabNamed("single.md").getAttribute("aria-selected")).toBe("true");

    finishRestore(stored);
    await settle();

    expect(tabNamed("single.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# Single\n");
    expect(tabNamed("b.md").getAttribute("aria-selected")).not.toBe("true");
  });

  it("E4 R4 fix: shows the empty workspace after an empty restore", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openSettingsFromShortcut();
    const stored = beginRestore();
    await settle();
    await closeSettingsTab();

    finishRestore(stored, [], "");
    await settle();

    expect(settingsTabs()).toHaveLength(0);
    expect(tabElements()).toHaveLength(0);
    expect(appState.host.querySelector(".cm-editor")).toBeNull();
    expect(appState.host.textContent).toContain("选择一个文件开始写作");
  });

  it("E4 R4 fix: does not revive Settings closed while closing the workspace", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n" });
    await openSettingsFromShortcut();
    const closing = deferred<void>();
    mocks.closeWorkspace.mockImplementationOnce(() => closing.promise);
    dispatchAppCommand("app.close-workspace");
    await vi.waitFor(() => expect(mocks.closeWorkspace).toHaveBeenCalled());

    await closeSettingsTab();
    expect(settingsTabs()).toHaveLength(0);

    closing.resolve();
    await settle();

    expect(settingsTabs()).toHaveLength(0);
    expect(settingsView()).toBeNull();
    expect(tabElements()).toHaveLength(0);
    expect(appState.host.textContent).toContain("打开文件夹");
  });

  it.each(["none", "shortcut", "tab-click"] as const)(
    "keeps only an explicit Settings intent in front (entry: %s)",
    async (entryKind) => {
      await mountApp();
      const stored = await switchFromOpenDocument();
      if (entryKind === "shortcut") {
        await openSettingsFromShortcut();
      } else if (entryKind === "tab-click") {
        settingsTabs()[0]!.click();
        await settle();
      }

      finishRestore(stored);
      await settle();

      if (entryKind === "none") {
        expect(settingsView()).toBeNull();
        expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
        expect(editorView().state.doc.toString()).toBe("# Restored\n");
      } else {
        expect(settingsView()).not.toBeNull();
        expect(settingsTabs()[0]!.getAttribute("aria-selected")).toBe("true");
        expect(appState.host.querySelector(".cm-editor")).toBeNull();
        expect(tabNamed("b.md").getAttribute("aria-selected")).not.toBe("true");
        if (entryKind === "shortcut") {
          expect(document.activeElement).toBe(
            appState.host.querySelector("#settings-tab-appearance"),
          );
        }
      }
    },
  );

  it("keeps a document selected after the explicit Settings entry", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# Restored\n" });
    await openConfirmedSingleFile();
    await openPath("/notes/a.md");
    await openSettingsFromShortcut();
    tabNamed("a.md").click();
    await settle();
    const stored = beginRestore();
    await settle();
    dialogButton("切换").click();
    await settle();
    expect(settingsView()).not.toBeNull();

    await openSettingsFromShortcut();
    tabNamed("single.md").click();
    await settle();
    expect(tabNamed("single.md").getAttribute("aria-selected")).toBe("true");

    finishRestore(stored);
    await settle();

    expect(tabNamed("single.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# Single\n");
    expect(editorView().hasFocus).toBe(true);
    expect(tabNamed("b.md").getAttribute("aria-selected")).not.toBe("true");
    expect(settingsView()).toBeNull();
  });

  it("does not revive Settings closed after the explicit entry", async () => {
    await mountApp();
    const stored = await switchFromOpenDocument();
    await openSettingsFromShortcut();
    await closeSettingsTab();
    expect(settingsTabs()).toHaveLength(0);

    finishRestore(stored);
    await settle();

    expect(settingsTabs()).toHaveLength(0);
    expect(settingsView()).toBeNull();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# Restored\n");
  });

  it("filters the tree and hides labels without changing paths or open previews", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n", "cover.png": "png" });
    await openPath("/notes/a.md");
    await openPath("/notes/cover.png");
    expect(tabNamed("cover.png")).toBeTruthy();
    await openSettingsFromShortcut();
    const showAll = settingsCheckbox("file-tree", 0);
    setChecked(showAll, false);
    await settle();
    expect(appState.host.querySelector('[data-tree-path="cover.png"]')).toBeNull();
    expect(tabNamed("cover.png")).toBeTruthy();
    expect(treeRow("a.md").textContent?.trim()).toBe("a.md");

    setChecked(settingsCheckbox("file-tree", 1), true);
    await settle();
    expect(treeRow("a.md").textContent?.trim()).toBe("a");
    expect(tabNamed("a")).toBeTruthy();
    expect(tabNamed("a").getAttribute("title")).toBe("notes/a.md");

    setChecked(showAll, true);
    await settle();
    expect(treeRow("a.md").textContent?.trim()).toBe("a.md");
  });
});

describe("about, background, and code theme settings", () => {
  it("displays the running version in Settings and triggers manual update check from both Settings and command palette", async () => {
    mocks.getAppInfo.mockResolvedValue({
      version: "0.0.3",
      os: "windows",
      arch: "amd64",
      goVersion: "go1.27",
      homeDir: "C:\\Users\\tester",
    });
    await mountAppWithApi();
    pressWindowKey({ key: ",", ctrlKey: true });
    await settle();

    expect(appState.host.querySelector("[data-settings-version]")?.textContent?.trim()).toBe(
      "0.0.3",
    );
    const checkBtn = appState.host.querySelector<HTMLButtonElement>("[data-check-for-updates]")!;
    expect(checkBtn).not.toBeNull();
    checkBtn.click();
    await settle();
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(1);

    appState.exposedApp!.value.openCommandPalette("command");
    await settle();
    typePalette("检查更新");
    await settle();
    await selectPaletteOption("检查更新");
    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it("falls back to 未知 when AppInfo fails and reports check-for-updates failures in the status bar", async () => {
    mocks.getAppInfo.mockRejectedValue(new Error("info unavailable"));
    mocks.checkForUpdates.mockRejectedValueOnce(new Error("rpc disconnected"));
    await mountAppWithApi();
    await openSettingsFromShortcut();

    expect(appState.host.querySelector("[data-settings-version]")?.textContent?.trim()).toBe(
      "未知",
    );
    const checkBtn = appState.host.querySelector<HTMLButtonElement>("[data-check-for-updates]")!;
    expect(checkBtn.disabled).toBe(false);
    checkBtn.click();
    await settle();

    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(1);
    const footer = appState.host.querySelector("footer")!;
    expect(footer.textContent).toContain("检查更新失败");
    expect(footer.querySelector('[title*="rpc disconnected"]')).not.toBeNull();
  });

  it("renders full-window background image with auto polarity without rebuilding EditorView", async () => {
    mocks.getSettings.mockResolvedValue(
      defaultSettings({
        theme: "background",
        background: {
          imageFile: "background-0123456789abcdef.png",
          detectedTheme: "dark",
          opacity: 0.25,
          fit: "cover",
          position: "center",
        },
      }),
    );
    await mountAppWithApi();
    mocks.readSingleFile.mockResolvedValue("hello world");
    await appState.exposedApp!.value.openSingleFile("/tmp/bg-doc.md", "bg-doc.md");
    await settle();

    const root = appState.host.querySelector<HTMLElement>("[data-has-background]")!;
    expect(root).not.toBeNull();
    expect(root.dataset.hasBackground).toBe("true");
    const layer = appState.host.querySelector<HTMLElement>("[data-app-background]")!;
    expect(layer).not.toBeNull();
    expect(layer.style.opacity).toBe("0.25");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    const viewBefore = editorView();
    viewBefore.dispatch({ changes: { from: 11, insert: "!" }, selection: { anchor: 12 } });
    await settle();

    themeToggle("status").click();
    await settle();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(editorView()).toBe(viewBefore);
    expect(viewBefore.state.selection.main.head).toBe(12);
    expect(appState.host.querySelector("[data-has-background]")).not.toBeNull();

    mocks.pickBackgroundImage.mockResolvedValue({
      canceled: false,
      background: {
        imageFile: "background-fedcba9876543210.png",
        detectedTheme: "light",
        opacity: 0.25,
        fit: "cover",
        position: "center",
      },
    });
    const settingsBtn = appState.host.querySelector<HTMLButtonElement>("[data-open-settings]");
    if (settingsBtn) {
      settingsBtn.click();
      await settle();
    } else {
      await openSettingsFromShortcut();
    }

    setChecked(
      appState.host.querySelector<HTMLInputElement>(
        '[data-theme-option="background"] input[type="radio"]',
      )!,
      true,
    );
    await settle();
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    appState.host.querySelector<HTMLButtonElement>("[data-background-pick]")!.click();
    await settle();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(
      appState.host.querySelector<HTMLElement>("[data-app-background]")!.style.backgroundImage,
    ).toContain("background-fedcba9876543210.png");

    appState.host.querySelector<HTMLButtonElement>("[data-background-clear]")!.click();
    await settle();
    expect(appState.host.querySelector("[data-has-background]")).toBeNull();
    expect(appState.host.querySelector("[data-app-background]")).toBeNull();

    tabNamed("bg-doc.md").click();
    await settle();
    const viewAfter = editorView();
    expect(viewAfter.state.doc.toString()).toBe("hello world!");
    expect(viewAfter.state.selection.main.head).toBe(12);
  });

  it("opens settings from the start-page status bar and remembers the active settings category in session", async () => {
    await mountAppWithApi();
    const statusSettingsBtn = appState.host.querySelector<HTMLButtonElement>(
      '[data-settings-button="status"]',
    )!;
    expect(statusSettingsBtn).not.toBeNull();
    statusSettingsBtn.click();
    await settle();

    expect(settingsView()).not.toBeNull();
    expect(statusSettingsBtn.getAttribute("aria-current")).toBe("page");

    const shortcutsTab = () =>
      appState.host.querySelector<HTMLButtonElement>("#settings-tab-shortcuts")!;
    shortcutsTab().click();
    await settle();
    expect(shortcutsTab().getAttribute("aria-selected")).toBe("true");

    mocks.readSingleFile.mockResolvedValue("# Doc");
    await appState.exposedApp!.value.openSingleFile("/tmp/session-cat.md", "session-cat.md");
    await settle();
    expect(settingsView()).toBeNull();

    await openSettingsFromShortcut();
    expect(settingsView()).not.toBeNull();
    expect(shortcutsTab().getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(shortcutsTab());
  });

  it("switches code highlight theme from Settings, updates root attribute, and persists without losing editor state", async () => {
    await mountAppWithApi();
    mocks.readSingleFile.mockResolvedValue("```ts\nconst n = 1;\n```\n");
    await appState.exposedApp!.value.openSingleFile("/tmp/code-theme.md", "code-theme.md");
    await settle();
    editorView().dispatch({ selection: { anchor: 10 } });

    await openSettingsFromShortcut();
    const select = appState.host.querySelector<HTMLSelectElement>("[data-settings-code-theme]")!;
    expect(select).not.toBeNull();
    expect(select.value).toBe("default");
    expect(document.documentElement.hasAttribute("data-code-theme")).toBe(false);

    select.value = "catppuccin";
    select.dispatchEvent(new Event("change"));
    await settle();
    expect(document.documentElement.getAttribute("data-code-theme")).toBe("catppuccin");
    expect(mocks.setCodeTheme).toHaveBeenCalledWith("catppuccin");

    tabNamed("code-theme.md").click();
    await settle();
    const viewAfter = editorView();
    expect(viewAfter.state.doc.toString()).toBe("```ts\nconst n = 1;\n```\n");
    expect(viewAfter.state.selection.main.head).toBe(10);
    expect(document.documentElement.getAttribute("data-code-theme")).toBe("catppuccin");
  });
});
