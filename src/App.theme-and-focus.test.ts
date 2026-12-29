import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  appState,
  button,
  buttons,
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
  paletteInput,
  paletteOptions,
  pressAppShortcut,
  pressPaletteShortcut,
  pressSidebarShortcut,
  replaceEditorText,
  resizeTo,
  settle,
  setupAppTestHarness,
  sidebarButton,
  sidebarToggle,
  tabElements,
  tabNamed,
  themeToggle,
  treeRow,
  typePalette,
  withViewportWidth,
} from "./test-app-harness";

setupAppTestHarness();

describe("theme and accessibility", () => {
  it("keeps exactly one theme toggle as the sidebar shows and hides", async () => {
    await mountApp();
    const themeToggles = () =>
      [
        ...appState.host.querySelectorAll<HTMLButtonElement>(
          'button[aria-label^="切换到"]',
        ),
      ];
    const statusToggle = () =>
      appState.host.querySelector<HTMLButtonElement>('footer button[aria-label^="切换到"]');

    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(statusToggle()).not.toBeNull();
    expect(themeToggles()).toHaveLength(1);

    await openFile();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(statusToggle()).toBeNull();
    expect(themeToggles()).toHaveLength(1);

    sidebarButton("隐藏侧栏").click();
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(statusToggle()).not.toBeNull();
    expect(themeToggles()).toHaveLength(1);

    const originalWidth = window.innerWidth;
    try {
      window.innerWidth = 800;
      window.dispatchEvent(new Event("resize"));
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(statusToggle()).not.toBeNull();
      expect(themeToggles()).toHaveLength(1);

      appState.host.querySelector<HTMLButtonElement>("[data-sidebar-toggle]")!.click();
      await settle();
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(statusToggle()).toBeNull();
      expect(themeToggles()).toHaveLength(1);
      expect(themeToggles()[0]!.closest("aside")).not.toBeNull();

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(statusToggle()).not.toBeNull();
      expect(themeToggles()).toHaveLength(1);
    } finally {
      window.innerWidth = originalWidth;
      window.dispatchEvent(new Event("resize"));
      await settle();
    }

    statusToggle()!.click();
    await settle();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(mocks.setTheme).toHaveBeenCalledWith("dark");
    expect(
      statusToggle()!.getAttribute("aria-label"),
    ).toBe("切换到亮色主题");
  });

  it("puts the only theme toggle in the status bar for a single-file tab", async () => {
    await mountApp();
    await settle();
    appState.pendingFiles = ["/tmp/single.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();

    expect(appState.host.querySelector("aside")).toBeNull();
    const toggles = [
      ...appState.host.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="切换到暗色主题"]',
      ),
    ];
    expect(toggles).toHaveLength(1);
    expect(toggles[0]!.closest("footer")).not.toBeNull();
    expect(toggles[0]!.className).toContain("size-6");
  });

  it("keeps the sidebar theme toggle on a non-Markdown placeholder", async () => {
    await mountApp();
    appState.tree = [
      entry("manual.pdf", "manual.pdf", { isMarkdown: false, size: 2048 }),
    ];
    await openFolder();
    appState.host.querySelector<HTMLElement>('[data-tree-path="manual.pdf"]')!.click();
    await settle();
    expect(appState.host.textContent).toContain("无法预览此类型的文件");
    expect(
      appState.host.querySelector('aside button[aria-label="切换到暗色主题"]'),
    ).not.toBeNull();
  });

  it("follows the system appearance while the theme stays system", async () => {
    const listeners: ((event: MediaQueryListEvent) => void)[] = [];
    const state = { matches: false };
    const media = {
      get matches() {
        return state.matches;
      },
      media: "(prefers-color-scheme: dark)",
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.push(listener);
      },
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
    vi.spyOn(window, "matchMedia").mockReturnValue(media);
    await mountApp();

    state.matches = true;
    listeners[0]?.({ matches: true } as MediaQueryListEvent);
    await settle();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(mocks.setTheme).not.toHaveBeenCalled();
  });

  it("toggles the sidebar with Ctrl+Cmd+S instead of saving", async () => {
    await mountApp();
    await openFile();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "s",
        ctrlKey: true,
        metaKey: true,
        bubbles: true,
      }),
    );
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("dispatches open-folder and new-file from the registry", async () => {
    await mountApp();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "o",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(mocks.pickFolder).toHaveBeenCalledOnce();
    expect(mocks.openFolder).toHaveBeenCalledWith("/notes");

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "n",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(
      appState.host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]'),
    ).not.toBeNull();
  });

  it("saves immediately with the registry shortcut", async () => {
    await mountApp();
    await openFile();
    replaceEditorText("# Saved now\n");
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "s",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# Saved now\n", 1);
  });

  it("switches modes with registry shortcuts", async () => {
    await mountApp();
    await openFile();
    const press = (key: string) =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          ctrlKey: true,
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

    press("2");
    await settle();
    expect(
      buttons("沉浸").find((item) => item.closest("header"))?.getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");

    press("3");
    await settle();
    expect(
      buttons("源码").find((item) => item.closest("header"))?.getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
  });

  it("does not run editor shortcuts while the file tree has focus", async () => {
    await mountApp();
    await openFile();
    const row = appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]');
    expect(row).not.toBeNull();
    row!.focus();
    row!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        code: "KeyB",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(editorView().state.doc.toString()).toBe("# A\n");
  });

  it("opens the settings tab from Mod-, without an editor command", async () => {
    await mountApp();
    await openFile();
    const settings = new KeyboardEvent("keydown", {
      key: ",",
      code: "Comma",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(settings);
    await settle();
    expect(settings.defaultPrevented).toBe(true);
    expect(tabNamed("设置")).toBeTruthy();
    expect(document.querySelector("[data-settings-view]")).not.toBeNull();
  });

  it("swallows tab shortcuts when their commands cannot run", async () => {
    await mountApp();
    await settle();
    const startClose = pressAppShortcut("w");
    const startReopen = pressAppShortcut("T", true);
    await settle();
    expect(startClose.defaultPrevented).toBe(true);
    expect(startReopen.defaultPrevented).toBe(true);
    expect(appState.host.textContent).not.toContain("没有可重新打开的标签页");

    await openFolder();
    const emptyClose = pressAppShortcut("w");
    await settle();
    expect(emptyClose.defaultPrevented).toBe(true);
    expect(appState.host.querySelectorAll('[role="tab"]')).toHaveLength(0);
  });

  it("ignores Escape during composition when the sidebar is an overlay", async () => {
    await mountApp();
    await openFile();
    const originalWidth = window.innerWidth;
    try {
      window.innerWidth = 800;
      window.dispatchEvent(new Event("resize"));
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();

      appState.host.querySelector<HTMLButtonElement>("[data-sidebar-toggle]")!.click();
      await settle();
      expect(appState.host.querySelector("aside")).not.toBeNull();

      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(escape);
      await settle();
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(escape.defaultPrevented).toBe(false);
    } finally {
      window.innerWidth = originalWidth;
      window.dispatchEvent(new Event("resize"));
      await settle();
    }
  });

  it("keeps the overlay sidebar beneath a dialog and restores focus after cancel", async () => {
    await mountApp();
    await openFile();
    const originalWidth = window.innerWidth;
    try {
      window.innerWidth = 800;
      window.dispatchEvent(new Event("resize"));
      await settle();
      appState.host.querySelector<HTMLButtonElement>("[data-sidebar-toggle]")!.click();
      await settle();
      const switchFolder = sidebarButton("切换文件夹");
      switchFolder.focus();

      mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
      switchFolder.click();
      await settle();
      const aside = appState.host.querySelector<HTMLElement>("aside");
      expect(aside).not.toBeNull();
      expect(aside?.classList.contains("sidebar--overlay")).toBe(true);
      expect(dialog()).not.toBeNull();
      expect(document.activeElement).toBe(dialogButton("取消"));

      dialogButton("取消").click();
      await settle();
      expect(appState.host.querySelector("aside")).toBe(aside);
      expect(document.activeElement).toBe(switchFolder);
    } finally {
      window.innerWidth = originalWidth;
      window.dispatchEvent(new Event("resize"));
      await settle();
    }
  });

  it("restores focus to the file tree after cancelling folder deletion", async () => {
    await mountApp();
    appState.tree = [entry("old", "old", { isDir: true })];
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: path === "." ? appState.tree : [],
    }));
    await openFolder();
    const originalWidth = window.innerWidth;
    try {
      window.innerWidth = 800;
      window.dispatchEvent(new Event("resize"));
      await settle();
      appState.host.querySelector<HTMLButtonElement>("[data-sidebar-toggle]")!.click();
      await settle();
      const row = appState.host.querySelector<HTMLElement>('[data-tree-path="old"]');
      expect(row).not.toBeNull();
      row!.focus();
      row!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Backspace",
          code: "Backspace",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(dialog()).not.toBeNull();
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(document.activeElement).toBe(dialogButton("取消"));

      dialogButton("取消").click();
      await settle();
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(document.activeElement).toBe(row);
    } finally {
      window.innerWidth = originalWidth;
      window.dispatchEvent(new Event("resize"));
      await settle();
    }
  });

  it("ignores app shortcuts while a dialog is open", async () => {
    await mountApp();
    await openFile();
    mocks.pickFolder.mockResolvedValue({ path: "/second", canceled: false });
    sidebarButton("切换文件夹").click();
    await settle();
    expect(dialog()).not.toBeNull();
    expect(appState.host.querySelectorAll('[role="tab"]').length).toBe(1);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "w",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(dialog()).not.toBeNull();
    expect(appState.host.querySelectorAll('[role="tab"]').length).toBe(1);
    expect(editorView().state.doc.toString()).toBe("# A\n");
  });

  it("closes only the tab with Ctrl+W on Windows", async () => {
    mocks.getAppInfo.mockResolvedValue({
      version: "0.0.1",
      os: "windows",
      arch: "x64",
      goVersion: "go1.27",
      homeDir: "C:\\Users\\tester",
    });
    await mountApp();
    await openFile();

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "w",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(tabElements().length).toBe(0);
    expect(appState.host.querySelector("aside")).not.toBeNull();
  });

  it("runs native Undo through CodeMirror and ignores it during composition", async () => {
    await mountApp();
    await openFile();
    const view = editorView();
    view.focus();
    view.dispatch({ changes: { from: view.state.doc.length, insert: "!" } });
    window.dispatchEvent(
      new CustomEvent("nicole:edit-command", { detail: "undo" }),
    );
    await settle();
    expect(view.state.doc.toString()).toBe("# A\n");

    view.dispatch({ changes: { from: view.state.doc.length, insert: "!" } });
    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    window.dispatchEvent(
      new CustomEvent("nicole:edit-command", { detail: "undo" }),
    );
    await settle();
    expect(view.state.doc.toString()).toBe("# A\n!");
    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    window.dispatchEvent(
      new CustomEvent("nicole:edit-command", { detail: "undo" }),
    );
    await settle();
    expect(view.state.doc.toString()).toBe("# A\n");
  });

  it("has named icon-only buttons and a tree", async () => {
    await mountApp();
    await openFile();
    const tree = appState.host.querySelector('[role="tree"]');
    expect(tree).not.toBeNull();
    expect(tree?.querySelectorAll('[role="treeitem"]').length).toBe(1);
    const sidebarButton = appState.host.querySelector<HTMLButtonElement>(
      'button[aria-label^="隐藏侧栏"]',
    );
    expect(sidebarButton).not.toBeNull();
    expect(sidebarButton?.getAttribute("aria-label")).toContain("⌃⌘S");
    const themeButton = appState.host.querySelector<HTMLButtonElement>(
      'button[aria-label^="切换到"]',
    );
    expect(themeButton).not.toBeNull();
  });
});

describe("sidebar focus", () => {
  beforeEach(mountApp);

  it("swaps focus between the theme toggles as the sidebar shows and hides", async () => {
    await openFile();
    themeToggle("sidebar").focus();
    pressSidebarShortcut();
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(themeToggle("status"));

    themeToggle("status").focus();
    pressSidebarShortcut();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(document.activeElement).toBe(themeToggle("sidebar"));
  });

  it("moves focus to the show button when a shortcut hides the sidebar", async () => {
    await openFile();
    treeRow("a.md").focus();
    pressSidebarShortcut();
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(sidebarToggle("show"));
  });

  it("moves focus to the show button when the sidebar hide button is used", async () => {
    await openFile();
    const hide = sidebarToggle("hide");
    hide.focus();
    hide.click();
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(sidebarToggle("show"));
  });

  it("moves focus to the hide button when the show button opens the sidebar", async () => {
    await openFile();
    pressSidebarShortcut();
    await settle();
    const show = sidebarToggle("show");
    show.focus();
    show.click();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(document.activeElement).toBe(sidebarToggle("hide"));
  });

  it("moves focus to the show button when the palette hides the sidebar", async () => {
    await openFile();
    treeRow("a.md").focus();
    pressPaletteShortcut("p");
    await settle();
    expect(document.activeElement).toBe(paletteInput());
    typePalette("显示或隐藏侧栏");
    await settle();
    paletteOptions()
      .find((option) => option.textContent?.includes("显示或隐藏侧栏"))!
      .click();
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(sidebarToggle("show"));
  });

  it("restores the pre-overlay focus when Escape closes the overlay sidebar", async () => {
    await openFile();
    const view = editorView();
    view.focus();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      expect(
        appState.host.querySelector("aside")?.classList.contains("sidebar--overlay"),
      ).toBe(true);

      treeRow("a.md").focus();
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(view.contentDOM);
    });
  });

  it("restores the pre-overlay focus when a click outside closes the overlay", async () => {
    await openFile();
    const view = editorView();
    view.focus();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      treeRow("a.md").focus();

      appState.host
        .querySelector("[data-editor-host]")!
        .dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(view.contentDOM);
    });
  });

  it("falls back to the show button when the pre-overlay focus is gone", async () => {
    await openFile();
    await withViewportWidth(800, async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      pressSidebarShortcut();
      await settle();
      treeRow("a.md").focus();

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(document.activeElement).toBe(sidebarToggle("show"));
    });
  });

  it("falls back to the show button when an outside click loses the pre-overlay focus", async () => {
    await openFile();
    await withViewportWidth(800, async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      pressSidebarShortcut();
      await settle();
      treeRow("a.md").focus();

      appState.host
        .querySelector("[data-editor-host]")!
        .dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(sidebarToggle("show"));
    });
  });

  it("moves focus from the status toggle when a wider window shows the sidebar", async () => {
    await openFile();
    await withViewportWidth(800, async () => {
      expect(appState.host.querySelector("aside")).toBeNull();
      themeToggle("status").focus();
      await resizeTo(1024);
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(document.activeElement).toBe(themeToggle("sidebar"));
    });
  });

  it("moves focus to the show button when a narrower window hides the sidebar", async () => {
    await openFile();
    treeRow("a.md").focus();
    await withViewportWidth(800, async () => {
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(sidebarToggle("show"));
    });
  });

  it("leaves focus, selection and scroll alone when the sidebar hides", async () => {
    await openFile();
    const view = editorView();
    view.dispatch({ selection: { anchor: 2, head: 4 } });
    view.focus();
    view.scrollDOM.scrollTop = 24;
    const selection = view.state.selection;

    pressSidebarShortcut();
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.scrollDOM.scrollTop).toBe(24);
  });

  it("leaves focus, selection and scroll alone when the sidebar shows", async () => {
    await openFile();
    const view = editorView();
    pressSidebarShortcut();
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();

    view.dispatch({ selection: { anchor: 2, head: 4 } });
    view.focus();
    view.scrollDOM.scrollTop = 24;
    const selection = view.state.selection;

    pressSidebarShortcut();
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.scrollDOM.scrollTop).toBe(24);
  });

  it("does not reuse a dismissal origin after the window widens", async () => {
    await openFile();
    const view = editorView();
    view.focus();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      await resizeTo(1024);
      expect(appState.host.querySelector("aside")).not.toBeNull();

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(document.activeElement).toBe(view.contentDOM);

      treeRow("a.md").focus();
      pressSidebarShortcut();
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(sidebarToggle("show"));
    });
  });

  it("leaves focus alone when Escape clears a leftover overlay flag in a wide window", async () => {
    await openFile();
    const view = editorView();
    view.focus();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      expect(
        appState.host.querySelector("aside")?.classList.contains("sidebar--overlay"),
      ).toBe(true);

      await resizeTo(1024);
      expect(appState.host.querySelector("aside")).not.toBeNull();
      (document.activeElement as HTMLElement | null)?.blur();
      expect(document.activeElement).toBe(document.body);

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(document.activeElement).toBe(document.body);

      await resizeTo(800);
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(document.body);
    });
  });

  it("does not keep a dismissal target when the overlay reopens in the same tick", async () => {
    await openFile();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      const row = treeRow("a.md");
      row.focus();

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      pressSidebarShortcut();
      await settle();
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(document.activeElement).toBe(row);

      pressSidebarShortcut();
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(sidebarToggle("show"));
    });
  });

  it("keeps editor focus and selection when the sidebar switches are clicked", async () => {
    await openFile();
    const view = editorView();
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    view.focus();
    const selection = view.state.selection;

    const clickSwitch = (element: HTMLElement) => {
      const down = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      element.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      element.click();
    };

    clickSwitch(sidebarToggle("hide"));
    await settle();
    expect(appState.host.querySelector("aside")).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.selection.eq(selection)).toBe(true);

    clickSwitch(sidebarToggle("show"));
    await settle();
    expect(appState.host.querySelector("aside")).not.toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.selection.eq(selection)).toBe(true);
  });

  it("does not pass focus through the show button when the palette opens", async () => {
    await openFile();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      treeRow("a.md").focus();

      const seen: Element[] = [];
      const record = (event: FocusEvent) => {
        if (event.target instanceof Element) {
          seen.push(event.target);
        }
      };
      document.addEventListener("focusin", record);
      try {
        pressPaletteShortcut("p");
        await settle();
      } finally {
        document.removeEventListener("focusin", record);
      }
      expect(
        seen.some((element) => element.matches("[data-sidebar-toggle]")),
      ).toBe(false);
      expect(seen.at(-1)).toBe(paletteInput());
    });
  });

  it("returns focus to the overlay fallback after the palette closes", async () => {
    await openFile();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      treeRow("a.md").focus();
      pressPaletteShortcut("p");
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();
      expect(document.activeElement).toBe(paletteInput());

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(document.activeElement).toBe(sidebarToggle("show"));
    });
  });

  it("returns focus to the status theme toggle after the palette closes", async () => {
    await openFile();
    await withViewportWidth(800, async () => {
      pressSidebarShortcut();
      await settle();
      themeToggle("sidebar").focus();
      pressPaletteShortcut("p");
      await settle();
      expect(appState.host.querySelector("aside")).toBeNull();

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(document.activeElement).toBe(themeToggle("status"));
    });
  });
});

describe("sidebar and outline motion", () => {
  it("animates sidebars cleanly while preserving L-5, A-4, rapid re-open, and V-3", async () => {
    document.documentElement.style.setProperty("--motion-duration-enter", "180ms");
    document.documentElement.style.setProperty("--motion-duration-exit", "120ms");
    try {
      await mountAppWithApi();
      await openFile();
      await settle();

      const initialAside = appState.host.querySelector<HTMLElement>('aside[aria-label="侧栏"]')!;
      expect(initialAside.hasAttribute("data-entering")).toBe(false);

      const view = editorView();
      const measureSpy = vi.spyOn(view, "requestMeasure");
      const readSpy = vi.spyOn(view, "lineBlockAtHeight");

      themeToggle("sidebar").focus();
      pressSidebarShortcut();
      await settle();
      expect(appState.host.querySelector('aside[aria-label="侧栏"]')).toBeNull();
      expect(measureSpy).toHaveBeenCalled();
      expect(readSpy).toHaveBeenCalledWith(0);
      measureSpy.mockClear();
      readSpy.mockClear();

      await withViewportWidth(1160, async () => {
        expect(measureSpy).toHaveBeenCalled();
        expect(readSpy).toHaveBeenCalledWith(0);
      });
      measureSpy.mockRestore();
      readSpy.mockRestore();
      expect(appState.host.querySelectorAll("[data-theme-toggle]")).toHaveLength(1);
      expect(appState.host.querySelectorAll("[data-settings-button]")).toHaveLength(1);
      expect(document.activeElement).toBe(themeToggle("status"));

      pressSidebarShortcut();
      await settle();
      const reopenedAside = appState.host.querySelector<HTMLElement>('aside[aria-label="侧栏"]')!;
      expect(reopenedAside.hasAttribute("data-entering")).toBe(true);
      const animatedBody = reopenedAside.querySelector<HTMLElement>(".motion-enter-sidebar-content")!;
      expect(animatedBody).not.toBeNull();
      const contentBody = reopenedAside.querySelector<HTMLElement>("div.motion-enter-sidebar-content")!;
      contentBody.dispatchEvent(new Event("animationend"));
      await settle();
      expect(reopenedAside.hasAttribute("data-entering")).toBe(false);

      await withViewportWidth(800, async () => {
        pressSidebarShortcut();
        await settle();
        const overlayAside = appState.host.querySelector<HTMLElement>('aside[aria-label="侧栏"]')!;
        expect(overlayAside.classList.contains("motion-enter-drawer")).toBe(true);
        overlayAside.dispatchEvent(new Event("animationend"));
        await settle();

        themeToggle("sidebar").focus();
        pressSidebarShortcut();
        await settle();
        const leavingOverlay = appState.host.querySelector<HTMLElement>('aside[aria-label="侧栏"]')!;
        expect(leavingOverlay.hasAttribute("data-leaving")).toBe(true);
        expect(leavingOverlay.classList.contains("motion-leave-drawer")).toBe(true);
        expect(leavingOverlay.getAttribute("aria-hidden")).toBe("true");
        expect(appState.host.querySelectorAll("[data-theme-toggle]")).toHaveLength(1);
        expect(appState.host.querySelectorAll("[data-settings-button]")).toHaveLength(1);
        expect(document.activeElement).toBe(themeToggle("status"));

        pressSidebarShortcut();
        await settle();
        expect(leavingOverlay.hasAttribute("data-entering")).toBe(true);
        expect(leavingOverlay.hasAttribute("data-leaving")).toBe(false);

        pressSidebarShortcut();
        await settle();
        leavingOverlay.dispatchEvent(new Event("animationend"));
        await settle();
        expect(appState.host.querySelector('aside[aria-label="侧栏"]')).toBeNull();
      });

      appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
      await settle();
      const floatingOutline = appState.host.querySelector<HTMLElement>("#outline-panel")!;
      expect(floatingOutline).not.toBeNull();
      expect(floatingOutline.hasAttribute("data-entering")).toBe(true);
      expect(floatingOutline.classList.contains("motion-enter-popover")).toBe(true);
      floatingOutline.dispatchEvent(new Event("animationend"));
      await settle();

      appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
      await settle();
      const leavingFloating = appState.host.querySelector<HTMLElement>("#outline-panel")!;
      expect(leavingFloating.hasAttribute("data-leaving")).toBe(true);
      expect(leavingFloating.classList.contains("motion-leave-popover")).toBe(true);
      leavingFloating.dispatchEvent(new Event("animationend"));
      await settle();
      expect(appState.host.querySelector("#outline-panel")).toBeNull();

      await withViewportWidth(1200, async () => {
        appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
        await settle();
        const enteringOutline = appState.host.querySelector<HTMLElement>("#outline-panel")!;
        const enteringContent = enteringOutline.querySelector<HTMLElement>(
          "[data-outline-content]",
        )!;
        expect(enteringOutline).not.toBeNull();
        expect(enteringOutline.classList.contains("border-l")).toBe(true);
        expect(enteringOutline.hasAttribute("data-entering")).toBe(true);
        expect(enteringContent.classList.contains("motion-enter-outline-fixed")).toBe(true);
        enteringContent.dispatchEvent(new Event("animationend"));
        await settle();
        expect(enteringOutline.hasAttribute("data-entering")).toBe(false);

        enteringOutline.focus();
        appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
        await settle();
        expect(appState.host.querySelector("#outline-panel")).toBeNull();
        expect(document.activeElement).toBe(
          appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]"),
        );
      });
    } finally {
      document.documentElement.style.removeProperty("--motion-duration-enter");
      document.documentElement.style.removeProperty("--motion-duration-exit");
    }
  });

});
