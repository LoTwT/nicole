import { describe, expect, it, vi } from "vitest";

import {
  appState,
  button,
  buttons,
  closePalette,
  defaultSettings,
  deferred,
  editorView,
  entry,
  mocks,
  mountApp,
  mountAppWithApi,
  mountWithSettings,
  openFile,
  openPath,
  outlinePanel,
  paletteInput,
  paletteOffers,
  paletteOptions,
  pointerClick,
  pressAppShortcut,
  pressMod,
  pressPaletteShortcut,
  replaceEditorText,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  tabNamed,
  typePalette,
  withViewportWidth,
} from "./test-app-harness";

setupAppTestHarness();

describe("editor mode settings", () => {
  const modeDoc = "# A\n\n[link](target)\n";

  for (const [stored, label] of [
    ["immersive", "沉浸"],
    ["source", "源码"],
  ] as const) {
    it(`restores ${stored} before the editor is created`, async () => {
      await mountWithSettings({ editorMode: stored });
      await openFile("a.md", modeDoc);

      expect(
        buttons(label)
          .find((item) => item.closest("header"))
          ?.getAttribute("aria-pressed"),
      ).toBe("true");
      const rendered = editorView().contentDOM.textContent ?? "";
      if (stored === "immersive") {
        expect(rendered).not.toContain("# A");
      } else {
        expect(rendered).toContain("# A");
        expect(rendered).toContain("target");
      }
      expect(mocks.setEditorMode).not.toHaveBeenCalled();
    });
  }

  for (const [name, overrides] of [
    ["missing", {}],
    ["invalid", { editorMode: "sepia" }],
  ] as const) {
    it(`starts live when the stored mode is ${name}`, async () => {
      await mountWithSettings(overrides);
      await openFile("a.md", modeDoc);

      expect(
        buttons("预览")
          .find((item) => item.closest("header"))
          ?.getAttribute("aria-pressed"),
      ).toBe("true");
      const rendered = editorView().contentDOM.textContent ?? "";
      expect(rendered).toContain("# A");
      expect(rendered).not.toContain("target");
      expect(mocks.setEditorMode).not.toHaveBeenCalled();
    });
  }

  it("applies the mode returned by legacy theme migration", async () => {
    localStorage.setItem("nicole-theme", "dark");
    mocks.migrateLegacyTheme.mockResolvedValue(
      defaultSettings({ theme: "dark", editorMode: "source" }),
    );
    await mountApp();

    await openFile("a.md", modeDoc);
    expect(
      buttons("源码")
        .find((item) => item.closest("header"))
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(editorView().contentDOM.textContent).toContain("target");
    expect(localStorage.getItem("nicole-theme")).toBeNull();
    expect(mocks.setEditorMode).not.toHaveBeenCalled();
  });

  it("applies a late saved mode without rebuilding the view or moving focus", async () => {
    const settings = deferred<Record<string, unknown>>();
    mocks.getSettings.mockImplementation(() => settings.promise);
    await mountAppWithApi();
    mocks.readSingleFile.mockResolvedValue(modeDoc);
    await appState.exposedApp!.value.openSingleFile("/tmp/late.md", "late.md");
    await settle();

    const view = editorView();
    expect(view.contentDOM.textContent).toContain("# A");
    const otherControl = buttons("源码").find((item) =>
      item.closest("header"),
    )!;
    otherControl.focus();
    expect(document.activeElement).toBe(otherControl);
    expect(document.activeElement).not.toBe(view.contentDOM);

    settings.resolve(defaultSettings({ editorMode: "immersive" }));
    await settle();

    expect(editorView()).toBe(view);
    expect(document.activeElement).toBe(otherControl);
    expect(view.contentDOM.textContent).not.toContain("# A");
    expect(
      buttons("沉浸")
        .find((item) => item.closest("header"))
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(mocks.setEditorMode).not.toHaveBeenCalled();
  });

  it("keeps a mode chosen while settings load and still applies other settings", async () => {
    const settings = deferred<Record<string, unknown>>();
    mocks.getSettings.mockImplementation(() => settings.promise);
    await mountAppWithApi();

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "2",
        ctrlKey: true,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(mocks.setEditorMode).toHaveBeenCalledOnce();
    expect(mocks.setEditorMode).toHaveBeenCalledWith("immersive");

    mocks.readSingleFile.mockResolvedValue(modeDoc);
    await appState.exposedApp!.value.openSingleFile("/tmp/chosen.md", "chosen.md");
    await settle();
    expect(editorView().contentDOM.textContent).not.toContain("# A");

    settings.resolve({
      theme: "dark",
      sidebarWidth: 300,
      recentFolders: [],
      expandedFolders: {},
      editorMode: "source",
    });
    await settle();

    expect(
      buttons("沉浸")
        .find((item) => item.closest("header"))
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(editorView().contentDOM.textContent).not.toContain("# A");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(
      (appState.host.firstElementChild as HTMLElement).style.getPropertyValue(
        "--sidebar-width",
      ),
    ).toBe("300px");
    expect(mocks.setEditorMode).toHaveBeenCalledOnce();
  });

  it("keeps the new mode when saving it fails", async () => {
    await mountApp();
    await openFile("a.md", modeDoc);
    mocks.setEditorMode.mockRejectedValue(new Error("disk full"));

    buttons("源码").find((item) => item.closest("header"))!.click();
    await settle();

    expect(
      buttons("源码")
        .find((item) => item.closest("header"))
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(editorView().contentDOM.textContent).toContain("target");
  });

  it("saves once from the compact mode menu", async () => {
    await mountApp();
    await openFile("a.md", modeDoc);
    await withViewportWidth(700, async () => {
      const toggle = appState.host.querySelector<HTMLButtonElement>(
        '[aria-label^="编辑模式："]',
      );
      expect(toggle).not.toBeNull();
      toggle!.click();
      await settle();

      const item = [
        ...appState.host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
      ].find((entry) => entry.textContent?.includes("源码"));
      expect(item).toBeDefined();
      item!.click();
      await settle();

      expect(mocks.setEditorMode).toHaveBeenCalledOnce();
      expect(mocks.setEditorMode).toHaveBeenCalledWith("source");
    });
  });

  it("saves once from the mode shortcut", async () => {
    await mountApp();
    await openFile("a.md", modeDoc);
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "3",
        ctrlKey: true,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();

    expect(mocks.setEditorMode).toHaveBeenCalledOnce();
    expect(mocks.setEditorMode).toHaveBeenCalledWith("source");
  });

  it("saves once from the command palette", async () => {
    await mountApp();
    await openFile("a.md", modeDoc);
    pressPaletteShortcut("P");
    await settle();
    typePalette("源码");
    await vi.waitFor(() =>
      expect(paletteOptions()[0]?.textContent ?? "").toContain("源码"),
    );
    paletteOptions()
      .find((option) => option.textContent?.includes("源码"))!
      .click();
    await settle();

    expect(mocks.setEditorMode).toHaveBeenCalledOnce();
    expect(mocks.setEditorMode).toHaveBeenCalledWith("source");
  });
});

describe("fixed format toolbar", () => {
  function toolbar(): HTMLElement | null {
    return appState.host.querySelector<HTMLElement>("[data-format-toolbar]");
  }

  function toolbarButton(id: string): HTMLButtonElement {
    const buttonElement = toolbar()?.querySelector<HTMLButtonElement>(
      `[data-format-command="${id}"]`,
    );
    if (!buttonElement) throw new Error(`toolbar command ${id} not found`);
    return buttonElement;
  }

  async function runPaletteCommand(label: string) {
    pressPaletteShortcut("P");
    await settle();
    typePalette(label);
    await vi.waitFor(() => expect(paletteOffers(label)).toBe(true));
    paletteOptions()
      .find((option) => option.textContent?.includes(label))!
      .click();
    await settle();
  }

  it("keeps the global choice while non-Markdown panes hide the toolbar", async () => {
    await mountWithSettings();
    expect(toolbar()).toBeNull();

    await runPaletteCommand("显示格式工具栏");
    expect(mocks.setFormatToolbarVisible).toHaveBeenCalledWith(true);
    expect(toolbar()).toBeNull();

    await openFile("a.md", "hello\n");
    expect(toolbar()).not.toBeNull();
    expect(toolbar()!.className).toContain("h-9");
    expect(toolbar()!.className).toContain("border-b");

    pressPaletteShortcut("P");
    await settle();
    expect(paletteOffers("隐藏格式工具栏")).toBe(true);
    expect(paletteOffers("显示格式工具栏")).toBe(false);
    await closePalette();

    await runPaletteCommand("隐藏格式工具栏");
    expect(mocks.setFormatToolbarVisible).toHaveBeenLastCalledWith(false);
    expect(toolbar()).toBeNull();
  });

  it("keeps a toolbar choice made while settings are still loading", async () => {
    const settings = deferred<Record<string, unknown>>();
    mocks.getSettings.mockImplementation(() => settings.promise);
    await mountAppWithApi();

    await runPaletteCommand("显示格式工具栏");
    await openFile("a.md", "hello\n");
    expect(toolbar()).not.toBeNull();
    expect(mocks.setFormatToolbarVisible).toHaveBeenCalledOnce();

    settings.resolve({
      theme: "dark",
      editorMode: "source",
      outlineVisible: false,
      formatToolbarVisible: false,
      sidebarWidth: 300,
      recentFolders: [],
      expandedFolders: {},
    });
    await settle();

    expect(toolbar()).not.toBeNull();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(mocks.setFormatToolbarVisible).toHaveBeenCalledOnce();
  });

  it("writes repeated toggles in order and keeps the last intent", async () => {
    await mountApp();
    await openFile("a.md", "hello\n");
    const first = deferred<void>();
    mocks.setFormatToolbarVisible
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(undefined);

    await runPaletteCommand("显示格式工具栏");
    expect(toolbar()).not.toBeNull();
    expect(mocks.setFormatToolbarVisible).toHaveBeenCalledOnce();

    await runPaletteCommand("隐藏格式工具栏");
    expect(toolbar()).toBeNull();
    expect(mocks.setFormatToolbarVisible).toHaveBeenCalledOnce();

    first.resolve();
    await vi.waitFor(() =>
      expect(mocks.setFormatToolbarVisible).toHaveBeenCalledTimes(2),
    );
    expect(mocks.setFormatToolbarVisible).toHaveBeenNthCalledWith(1, true);
    expect(mocks.setFormatToolbarVisible).toHaveBeenNthCalledWith(2, false);
    expect(toolbar()).toBeNull();
  });

  it("runs the live selection, keeps focus and refreshes highlights and undo", async () => {
    await mountWithSettings({ formatToolbarVisible: true });
    await openFile("a.md", "hello\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    await settle();

    toolbarButton("format.bold").click();
    await settle();

    expect(editorView()).toBe(view);
    expect(view.state.doc.toString()).toBe("**hello**\n");
    expect(view.state.selection.main.from).toBe(2);
    expect(view.state.selection.main.to).toBe(7);
    expect(document.activeElement).toBe(view.contentDOM);
    expect(toolbarButton("format.bold").dataset.active).toBe("");

    view.dispatch({ selection: { anchor: 9 } });
    await settle();
    expect(toolbarButton("format.bold").dataset.active).toBeUndefined();

    view.dispatch({ selection: { anchor: 2, head: 7 } });
    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(view.state.doc.toString()).toBe("hello\n");

    await runPaletteCommand("隐藏格式工具栏");
    expect(toolbar()).toBeNull();
    await runPaletteCommand("显示格式工具栏");
    expect(toolbar()).not.toBeNull();
    expect(editorView()).toBe(view);
  });

  it("disables every toolbar action during an IME composition", async () => {
    await mountWithSettings({ formatToolbarVisible: true });
    await openFile("a.md", "hello\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: 0, head: 5 } });

    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    await settle();
    expect(toolbarButton("format.bold").disabled).toBe(true);
    expect(
      toolbar()!.querySelector<HTMLButtonElement>(
        "[data-format-paragraph-trigger]",
      )!.disabled,
    ).toBe(true);
    toolbarButton("format.bold").click();
    await settle();
    expect(view.state.doc.toString()).toBe("hello\n");

    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true, data: "h" }),
    );
    await settle();
    expect(toolbarButton("format.bold").disabled).toBe(false);
    toolbarButton("format.bold").click();
    await settle();
    expect(view.state.doc.toString()).toBe("**hello**\n");
  });

  it("E3 R1: clears the bold highlight after a full pointer toggle-off", async () => {
    await mountWithSettings({ formatToolbarVisible: true });
    await openFile("a.md", "hello\n");
    const view = editorView();
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    await settle();

    expect(await pointerClick(toolbarButton("format.bold"))).toBe(true);
    expect(view.state.doc.toString()).toBe("**hello**\n");
    expect(toolbarButton("format.bold").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(view.contentDOM);

    expect(await pointerClick(toolbarButton("format.bold"))).toBe(true);
    expect(view.state.doc.toString()).toBe("hello\n");
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(5);
    expect(document.activeElement).toBe(view.contentDOM);
    expect(toolbarButton("format.bold").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("E3 R1: highlights an existing link from the live caret", async () => {
    await mountWithSettings({ formatToolbarVisible: true });
    await openFile("a.md", "[hello](https://example.com)\n");
    editorView().dispatch({ selection: { anchor: 3 } });
    await settle();

    expect(toolbarButton("format.link").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("E3 R1: lets the keyboard-opened floating outline replace the toolbar menu", async () => {
    await mountWithSettings({ formatToolbarVisible: true });
    await openFile("a.md", "# A\n\n## B\n");
    await withViewportWidth(800, async () => {
      const trigger = toolbar()!.querySelector<HTMLButtonElement>(
        "[data-format-paragraph-trigger]",
      )!;
      expect(await pointerClick(trigger)).toBe(true);
      const item = appState.host.querySelector<HTMLElement>(
        '[data-format-menu="paragraph"] [role="menuitemradio"]',
      )!;
      expect(document.activeElement).toBe(item);

      item.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "o",
          code: "KeyO",
          ctrlKey: true,
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();

      expect(outlinePanel()).not.toBeNull();
      expect(outlinePanel()?.dataset.placement).toBe("floating");
      expect(appState.host.querySelector('[data-format-menu="paragraph"]')).toBeNull();
      expect(outlinePanel()?.contains(document.activeElement)).toBe(true);
    });
  });

  it("closes toolbar menus on tab switches and when another popover opens", async () => {
    await mountWithSettings({ formatToolbarVisible: true });
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await settle();
    await openPath("/notes/b.md");
    await settle();
    tabNamed("a.md").click();
    await settle();

    const trigger = toolbar()!.querySelector<HTMLButtonElement>(
      "[data-format-paragraph-trigger]",
    )!;
    trigger.click();
    await settle();
    expect(appState.host.querySelector('[data-format-menu="paragraph"]')).not.toBeNull();

    tabNamed("b.md").click();
    await settle();
    expect(appState.host.querySelector('[data-format-menu="paragraph"]')).toBeNull();
    expect(editorView().state.doc.toString()).toBe("# B\n");
    expect(toolbar()).not.toBeNull();

    tabNamed("a.md").click();
    await settle();
    toolbar()!
      .querySelector<HTMLButtonElement>("[data-format-paragraph-trigger]")!
      .click();
    await settle();
    pressPaletteShortcut("P");
    await settle();
    expect(appState.host.querySelector('[data-format-menu="paragraph"]')).toBeNull();
    expect(document.activeElement).toBe(paletteInput());
    await closePalette();
  });

  it("executes a command moved into More in the narrow real DOM", async () => {
    await mountWithSettings({ formatToolbarVisible: true });
    await openFile("a.md", "hello\n");
    await settle();

    const rect = (width: number) =>
      ({
        x: 0,
        y: 0,
        width,
        height: 28,
        top: 0,
        right: width,
        bottom: 28,
        left: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function getBoundingClientRect(this: HTMLElement) {
        if (this.hasAttribute("data-format-toolbar")) return rect(200);
        const key = this.getAttribute("data-measure-key");
        if (key === "__more") return rect(28);
        if (key === "paragraph") return rect(88);
        if (key !== null) return rect(28);
        return rect(0);
      });
    try {
      window.dispatchEvent(new Event("resize"));
      await settle();

      const more = toolbar()!.querySelector<HTMLButtonElement>(
        "[data-format-more]",
      )!;
      expect(more).not.toBeNull();
      expect(
        toolbar()!.querySelector('[data-format-command="insert.table"]'),
      ).toBeNull();
      more.click();
      await settle();
      const moved = appState.host.querySelector<HTMLButtonElement>(
        '[data-format-menu="more"] [data-format-command="insert.table"]',
      );
      expect(moved).not.toBeNull();
      moved!.click();
      await settle();
      expect(editorView().state.doc.toString()).toContain(
        "| 列 1 | 列 2 |",
      );
      expect(document.activeElement).toBe(editorView().contentDOM);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("large-document mode and IME deferral", () => {
  it("shows a dismissible large-document warning banner and supports switching to source mode", async () => {
    await mountApp();
    const warnContent = `# 标题\n\n${"x".repeat(10_500)}\n`;
    await setupWorkspace({
      "warn-a.md": warnContent,
      "warn-b.md": warnContent,
    });
    await openPath("/notes/warn-a.md");

    const banner = appState.host.querySelector<HTMLElement>('[role="status"]');
    expect(banner?.textContent).toContain("超长单行");
    const dismissButton = [...appState.host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "忽略提示")!;
    expect(dismissButton).toBeDefined();
    dismissButton.click();
    await settle();
    expect(appState.host.textContent).not.toContain("切换到源码模式");

    await openPath("/notes/warn-b.md");
    const switchButton = [...appState.host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "切换到源码模式")!;
    expect(switchButton).toBeDefined();
    switchButton.click();
    await settle();
    expect(mocks.setEditorMode).toHaveBeenCalledWith("source");
    expect(appState.host.textContent).not.toContain("切换到源码模式");
  });

  it("forces source mode for oversized documents without mutating saved global mode", async () => {
    await mountApp();
    await setupWorkspace({
      "normal.md": "# 正常文档\n\n正文。\n",
      "huge.md": `${"a".repeat(50_500)}\n`,
    });
    await openPath("/notes/normal.md");
    mocks.setEditorMode.mockClear();

    const modeButtons = () =>
      [
        ...appState.host.querySelectorAll<HTMLButtonElement>(
          '[role="group"][aria-label="编辑模式"] button',
        ),
      ];
    expect(modeButtons()[0]!.getAttribute("aria-pressed")).toBe("true");

    await openPath("/notes/huge.md");
    expect(mocks.setEditorMode).not.toHaveBeenCalled();
    expect(appState.host.textContent).toContain("已自动使用源码模式编辑");
    expect(modeButtons()[0]!.disabled).toBe(true);
    expect(modeButtons()[1]!.disabled).toBe(true);
    expect(modeButtons()[2]!.getAttribute("aria-pressed")).toBe("true");

    pressAppShortcut("1");
    await settle();
    expect(mocks.setEditorMode).not.toHaveBeenCalled();
    modeButtons()[2]!.click();
    await settle();
    expect(mocks.setEditorMode).not.toHaveBeenCalled();
    expect(modeButtons()[2]!.getAttribute("aria-pressed")).toBe("true");

    const tabs = [...appState.host.querySelectorAll<HTMLElement>('[role="tab"]')];
    tabs[0]!.click();
    await settle();
    expect(modeButtons()[0]!.disabled).toBe(false);
    expect(modeButtons()[0]!.getAttribute("aria-pressed")).toBe("true");
  });

  it("orders mode switches safely around external replacements across the force-source boundary", async () => {
    await mountApp();
    const huge = `${"a".repeat(50_500)}\n`;
    const small = "# 小文档\n";
    await setupWorkspace({ "doc.md": huge });
    await openPath("/notes/doc.md");

    const view = editorView();
    const dispatchLog: { docLenBefore: number; hasChanges: boolean; hasEffects: boolean }[] = [];
    const origDispatch = view.dispatch.bind(view);
    vi.spyOn(view, "dispatch").mockImplementation((...args: Parameters<typeof view.dispatch>) => {
      const first = args[0] as { changes?: unknown; effects?: unknown } | undefined;
      dispatchLog.push({
        docLenBefore: view.state.doc.length,
        hasChanges: Boolean(first && "changes" in first && first.changes),
        hasEffects: Boolean(first && "effects" in first && first.effects),
      });
      return origDispatch(...args);
    });

    mocks.readFile.mockResolvedValueOnce(small);
    appState.watchEvents?.([{ op: "write", path: "doc.md", isDir: false }]);
    await settle();
    const replaceIdx = dispatchLog.findIndex((entry) => entry.hasChanges);
    const modeReconfigAfterShrink = dispatchLog.findIndex(
      (entry) => entry.hasEffects && !entry.hasChanges,
    );
    expect(replaceIdx).toBeGreaterThanOrEqual(0);
    expect(modeReconfigAfterShrink).toBeGreaterThan(replaceIdx);
    expect(dispatchLog[modeReconfigAfterShrink]!.docLenBefore).toBe(small.length);

    dispatchLog.length = 0;
    mocks.readFile.mockResolvedValueOnce(huge);
    appState.watchEvents?.([{ op: "write", path: "doc.md", isDir: false }]);
    await settle();
    const modeReconfigBeforeGrow = dispatchLog.findIndex(
      (entry) => entry.hasEffects && !entry.hasChanges,
    );
    const growReplaceIdx = dispatchLog.findIndex((entry) => entry.hasChanges);
    expect(modeReconfigBeforeGrow).toBeGreaterThanOrEqual(0);
    expect(growReplaceIdx).toBeGreaterThan(modeReconfigBeforeGrow);
    expect(dispatchLog[modeReconfigBeforeGrow]!.docLenBefore).toBe(small.length);
  });

  it("defers large-document mode reconfiguration during IME composition until compositionend", async () => {
    vi.useFakeTimers();
    try {
      await mountApp();
      const nearLimit = "a".repeat(50_000);
      await setupWorkspace({ "ime.md": nearLimit });
      await openPath("/notes/ime.md");

      const view = editorView();
      const modeButtons = () =>
        [
          ...appState.host.querySelectorAll<HTMLButtonElement>(
            '[role="group"][aria-label="编辑模式"] button',
          ),
        ];
      expect(modeButtons()[0]!.disabled).toBe(false);

      const dispatchSpy = vi.spyOn(view, "dispatch");
      view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      view.dispatch({ changes: { from: nearLimit.length, insert: "x" } });
      dispatchSpy.mockClear();

      await vi.advanceTimersByTimeAsync(200);
      await settle();
      expect(
        dispatchSpy.mock.calls.some(([spec]) => {
          const item = spec as { effects?: unknown; changes?: unknown } | undefined;
          return Boolean(item?.effects && !item?.changes);
        }),
      ).toBe(false);

      view.dispatch({ changes: { from: nearLimit.length, to: nearLimit.length + 1, insert: "" } });
      dispatchSpy.mockClear();
      view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(50);
      await settle();
      expect(modeButtons()[0]!.disabled).toBe(false);
      expect(modeButtons()[0]!.getAttribute("aria-pressed")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-shows large-document warning after shrinking back to normal and growing again", async () => {
    vi.useFakeTimers();
    try {
      await mountApp();
      const warnDoc = `# 标题\n\n${"x".repeat(10_500)}\n`;
      await setupWorkspace({ "grow.md": warnDoc });
      await openPath("/notes/grow.md");

      const dismiss = [...appState.host.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "忽略提示")!;
      expect(dismiss).toBeDefined();
      dismiss.click();
      await settle();
      expect(appState.host.textContent).not.toContain("切换到源码模式");

      replaceEditorText("# 标题\n\n短正文\n");
      await vi.advanceTimersByTimeAsync(150);
      await settle();

      replaceEditorText(warnDoc);
      await vi.advanceTimersByTimeAsync(150);
      await settle();
      expect(appState.host.textContent).toContain("切换到源码模式");
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves uncommitted IME trailing characters when crossing force-source on compositionend", async () => {
    vi.useFakeTimers();
    try {
      await mountApp();
      const nearLimit = "a".repeat(50_000);
      await setupWorkspace({ "ime-tail.md": nearLimit });
      await openPath("/notes/ime-tail.md");

      const view = editorView();
      const modeButtons = () =>
        [
          ...appState.host.querySelectorAll<HTMLButtonElement>(
            '[role="group"][aria-label="编辑模式"] button',
          ),
        ];
      expect(modeButtons()[0]!.disabled).toBe(false);

      view.focus();
      view.dispatch({ selection: { anchor: nearLimit.length } });
      const content = view.contentDOM;
      content.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      view.dispatch({ changes: { from: nearLimit.length, insert: "x" } });
      await vi.advanceTimersByTimeAsync(160);
      await settle();
      expect(modeButtons()[0]!.getAttribute("aria-pressed")).toBe("false");

      const line = content.querySelector(".cm-line")!;
      line.textContent = `${nearLimit}x尾`;
      const selection = window.getSelection()!;
      selection.collapse(line.firstChild!, line.textContent.length);
      content.dispatchEvent(
        new InputEvent("input", {
          data: "尾",
          inputType: "insertCompositionText",
          isComposing: true,
          bubbles: true,
        }),
      );
      content.dispatchEvent(
        new CompositionEvent("compositionend", { data: "尾", bubbles: true }),
      );

      for (let i = 0; i < 10; i += 1) {
        await vi.advanceTimersByTimeAsync(20);
        await settle();
        if (view.state.doc.toString().endsWith("x尾")) break;
      }

      expect(view.state.doc.toString()).toBe(`${nearLimit}x尾`);
      expect(modeButtons()[0]!.disabled).toBe(true);
      expect(modeButtons()[2]!.getAttribute("aria-pressed")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers late settings mode hydration during active IME composition and applies it afterward", async () => {
    vi.useFakeTimers();
    try {
      const lateSettings = deferred<Record<string, unknown>>();
      mocks.getSettings.mockImplementation(() => lateSettings.promise);
      await mountAppWithApi();
      mocks.readSingleFile.mockResolvedValue("# 标题\n\nhello");
      await appState.exposedApp!.value.openSingleFile("/tmp/hydrate.md", "hydrate.md");
      await settle();

      const view = editorView();
      const modeButtons = () =>
        [
          ...appState.host.querySelectorAll<HTMLButtonElement>(
            '[role="group"][aria-label="编辑模式"] button',
          ),
        ];
      view.focus();
      view.dispatch({ selection: { anchor: 0 } });
      expect(view.contentDOM.textContent).toContain("# 标题");
      const content = view.contentDOM;
      content.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

      lateSettings.resolve(defaultSettings({ editorMode: "immersive" }));
      await settle();

      expect(view.contentDOM.textContent).toContain("# 标题");

      content.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      for (let i = 0; i < 10; i += 1) {
        await vi.advanceTimersByTimeAsync(20);
        await settle();
        if (!view.contentDOM.textContent?.includes("# 标题")) break;
      }
      expect(view.contentDOM.textContent).not.toContain("# 标题");
      expect(modeButtons()[1]!.getAttribute("aria-pressed")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });
});
