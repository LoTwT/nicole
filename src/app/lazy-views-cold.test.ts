import { createApp } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appState,
  deferred,
  editorView,
  mocks,
  paletteInput,
  paletteOptions,
  pressAppShortcut,
  settle,
  setupAppTestHarness,
  setupWorkspace,
} from "../test-app-harness";

setupAppTestHarness({ preloadLazy: false });

interface ColdGate {
  started: ReturnType<typeof deferred<void>>;
  release: ReturnType<typeof deferred<void>>;
}

function createColdGate(): ColdGate {
  return {
    started: deferred<void>(),
    release: deferred<void>(),
  };
}

interface ColdGates {
  settings?: ColdGate;
  outline?: ColdGate;
  workspaceSearch?: ColdGate;
  frontmatterDialog?: ColdGate;
  tableDialog?: ColdGate;
  unusedImagesDialog?: ColdGate;
}

async function runPaletteCommand(query: string, label: string) {
  pressAppShortcut("p", true);
  await settle();
  const input = paletteInput();
  input.value = query;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  const option = paletteOptions().find((item) =>
    item.textContent?.includes(label),
  );
  if (!option) throw new Error(`palette option ${label} not found`);
  option.click();
  await settle();
}

async function mountColdApp(gates: ColdGates = {}) {
  vi.resetModules();

  if (gates.settings) {
    const gate = gates.settings;
    vi.doMock("../components/SettingsView.vue", async () => {
      gate.started.resolve();
      await gate.release.promise;
      return vi.importActual<typeof import("../components/SettingsView.vue")>(
        "../components/SettingsView.vue",
      );
    });
  }
  if (gates.outline) {
    const gate = gates.outline;
    vi.doMock("../components/Outline.vue", async () => {
      gate.started.resolve();
      await gate.release.promise;
      return vi.importActual<typeof import("../components/Outline.vue")>(
        "../components/Outline.vue",
      );
    });
  }
  if (gates.workspaceSearch) {
    const gate = gates.workspaceSearch;
    vi.doMock("../components/WorkspaceSearch.vue", async () => {
      gate.started.resolve();
      await gate.release.promise;
      return vi.importActual<typeof import("../components/WorkspaceSearch.vue")>(
        "../components/WorkspaceSearch.vue",
      );
    });
  }
  if (gates.frontmatterDialog) {
    const gate = gates.frontmatterDialog;
    vi.doMock("../components/FrontmatterDialog.vue", async () => {
      gate.started.resolve();
      await gate.release.promise;
      return vi.importActual<
        typeof import("../components/FrontmatterDialog.vue")
      >("../components/FrontmatterDialog.vue");
    });
  }
  if (gates.tableDialog) {
    const gate = gates.tableDialog;
    vi.doMock("../components/TableDialog.vue", async () => {
      gate.started.resolve();
      await gate.release.promise;
      return vi.importActual<typeof import("../components/TableDialog.vue")>(
        "../components/TableDialog.vue",
      );
    });
  }
  if (gates.unusedImagesDialog) {
    const gate = gates.unusedImagesDialog;
    vi.doMock("../components/UnusedImagesDialog.vue", async () => {
      gate.started.resolve();
      await gate.release.promise;
      return vi.importActual<
        typeof import("../components/UnusedImagesDialog.vue")
      >("../components/UnusedImagesDialog.vue");
    });
  }

  const { default: App } = await import("../App.vue");
  appState.app = createApp(App);
  appState.app.mount(appState.host);
  await settle();
}

beforeEach(() => {
  window.innerWidth = 1280;
});

afterEach(() => {
  vi.doUnmock("../components/SettingsView.vue");
  vi.doUnmock("../components/Outline.vue");
  vi.doUnmock("../components/WorkspaceSearch.vue");
  vi.doUnmock("../components/FrontmatterDialog.vue");
  vi.doUnmock("../components/TableDialog.vue");
  vi.doUnmock("../components/UnusedImagesDialog.vue");
});

describe("lazy views cold-load boundaries", () => {
  it("focuses SettingsView after cold load when user stays on Settings", async () => {
    const settingsGate = createColdGate();
    await mountColdApp({ settings: settingsGate });
    await setupWorkspace({ "a.md": "# A\n" });

    pressAppShortcut(",");
    await settingsGate.started.promise;
    expect(appState.host.querySelector("[data-settings-view]")).toBeNull();

    settingsGate.release.resolve();
    await vi.waitFor(() => {
      const view = appState.host.querySelector("[data-settings-view]");
      expect(view).not.toBeNull();
      expect(view?.contains(document.activeElement)).toBe(true);
    });
  });

  it("does not steal focus from CommandPalette when SettingsView resolves after repeated Cmd+,", async () => {
    const settingsGate = createColdGate();
    await mountColdApp({ settings: settingsGate });
    await setupWorkspace({ "a.md": "# A\n" });

    pressAppShortcut(",");
    await settingsGate.started.promise;
    pressAppShortcut(",");
    await settle();

    pressAppShortcut("p");
    await settle();
    const input = paletteInput();
    expect(document.activeElement).toBe(input);

    settingsGate.release.resolve();
    await vi.waitFor(() => {
      expect(appState.host.querySelector("[data-settings-view]")).not.toBeNull();
    });
    await settle();
    expect(document.activeElement).toBe(input);
  });

  it("focuses floating Outline active heading after cold load on same tab", async () => {
    const outlineGate = createColdGate();
    await mountColdApp({ outline: outlineGate });
    await setupWorkspace({ "a.md": "# Title\n\nBody\n" });

    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    window.innerWidth = 760;
    window.dispatchEvent(new Event("resize"));
    await settle();

    appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
    await outlineGate.started.promise;
    const loadingPanel = appState.host.querySelector<HTMLElement>("[data-outline-panel]");
    expect(loadingPanel?.dataset.placement).toBe("floating");
    expect(appState.host.querySelector('[data-outline-panel] [tabindex="-1"]')).toBeNull();

    outlineGate.release.resolve();
    await vi.waitFor(() => {
      const panel = appState.host.querySelector<HTMLElement>("[data-outline-panel]");
      expect(panel).not.toBeNull();
      expect(panel?.contains(document.activeElement)).toBe(true);
    });
  });

  it("does not steal focus when Outline resolves after switching tabs", async () => {
    const outlineGate = createColdGate();
    await mountColdApp({ outline: outlineGate });
    await setupWorkspace({
      "a.md": "# Alpha\n\nBody\n",
      "b.md": "# Beta\n\nBody\n",
    });

    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="b.md"]')!.click();
    await settle();

    const tabs = [...appState.host.querySelectorAll<HTMLElement>('[role="tab"]')];
    tabs.find((item) => item.textContent?.includes("a.md"))!.click();
    await settle();

    window.innerWidth = 760;
    window.dispatchEvent(new Event("resize"));
    await settle();

    appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
    await outlineGate.started.promise;
    expect(
      appState.host.querySelector<HTMLElement>("[data-outline-panel]")?.dataset.placement,
    ).toBe("floating");

    const tabsAfter = [...appState.host.querySelectorAll<HTMLElement>('[role="tab"]')];
    tabsAfter.find((item) => item.textContent?.includes("b.md"))!.click();
    await settle();
    const view = editorView();
    view.focus();
    await settle();

    outlineGate.release.resolve();
    await settle();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    await settle();

    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("does not steal focus when Outline resolves after widening to fixed mode", async () => {
    const outlineGate = createColdGate();
    mocks.getSettings.mockResolvedValue({
      theme: "system",
      codeTheme: "default",
      sidebarWidth: 252,
      outlineVisible: true,
      recentFolders: [],
      expandedFolders: {},
    });
    window.innerWidth = 760;
    await mountColdApp({ outline: outlineGate });
    await setupWorkspace({ "a.md": "# Alpha\n\nBody\n" });

    appState.host.querySelector<HTMLButtonElement>("[data-sidebar-toggle]")!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    const view = editorView();
    view.focus();

    appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
    await outlineGate.started.promise;
    expect(
      appState.host.querySelector<HTMLElement>("[data-outline-panel]")?.dataset.placement,
    ).toBe("floating");

    window.innerWidth = 1440;
    window.dispatchEvent(new Event("resize"));
    await settle();
    expect(
      appState.host.querySelector<HTMLElement>("[data-outline-panel]")?.dataset.placement,
    ).toBe("fixed");
    view.focus();
    await settle();

    outlineGate.release.resolve();
    await vi.waitFor(() => {
      expect(
        appState.host.querySelector('[data-outline-panel] [tabindex="-1"]'),
      ).not.toBeNull();
    });
    await settle();

    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("focuses WorkspaceSearch after cold load when user stays idle", async () => {
    const searchGate = createColdGate();
    await mountColdApp({ workspaceSearch: searchGate });
    await setupWorkspace({ "a.md": "# Alpha\n" });

    pressAppShortcut("f", true);
    await searchGate.started.promise;
    expect(appState.host.querySelector('input[aria-label="搜索工作区"]')).toBeNull();

    searchGate.release.resolve();
    await vi.waitFor(() => {
      const searchInput = appState.host.querySelector<HTMLInputElement>(
        'input[aria-label="搜索工作区"]',
      );
      expect(searchInput).not.toBeNull();
      expect(document.activeElement).toBe(searchInput);
    });
  });

  it("does not steal focus when WorkspaceSearch resolves after clicking main content", async () => {
    const searchGate = createColdGate();
    await mountColdApp({ workspaceSearch: searchGate });
    await setupWorkspace({ "a.md": "# Alpha\n" });

    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    const view = editorView();

    pressAppShortcut("f", true);
    await searchGate.started.promise;

    view.contentDOM.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    view.focus();
    await settle();

    searchGate.release.resolve();
    await vi.waitFor(() => {
      expect(appState.host.querySelector('input[aria-label="搜索工作区"]')).not.toBeNull();
    });
    await settle();

    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("does not steal focus when WorkspaceSearch resolves after opening CommandPalette", async () => {
    const searchGate = createColdGate();
    await mountColdApp({ workspaceSearch: searchGate });
    await setupWorkspace({ "a.md": "# Alpha\n" });

    pressAppShortcut("f", true);
    await searchGate.started.promise;

    pressAppShortcut("p");
    await settle();
    const input = paletteInput();
    expect(document.activeElement).toBe(input);

    searchGate.release.resolve();
    await vi.waitFor(() => {
      expect(appState.host.querySelector('input[aria-label="搜索工作区"]')).not.toBeNull();
    });
    await settle();

    expect(document.activeElement).toBe(input);
  });

  it("recovers cleanly when FrontmatterDialog chunk fails to load", async () => {
    const frontmatterGate = createColdGate();
    await mountColdApp({ frontmatterDialog: frontmatterGate });
    await setupWorkspace({ "a.md": "# Alpha\n" });

    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    await runPaletteCommand("Frontmatter", "编辑 Frontmatter");
    await frontmatterGate.started.promise;
    frontmatterGate.release.reject(new Error("chunk failed"));

    await vi.waitFor(() => {
      const dangerNotice = appState.host.querySelector(
        'span[class*="text-[var(--status-danger-fg)]"]',
      );
      expect(dangerNotice?.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    pressAppShortcut("p");
    await settle();
    expect(document.activeElement).toBe(paletteInput());
  });

  it("recovers cleanly when UnusedImagesDialog chunk fails to load", async () => {
    const unusedImagesGate = createColdGate();
    await mountColdApp({ unusedImagesDialog: unusedImagesGate });
    await setupWorkspace({ "a.md": "# Alpha\n" });

    await runPaletteCommand("清理未引用图片", "清理未引用图片");
    await unusedImagesGate.started.promise;
    unusedImagesGate.release.reject(new Error("chunk failed"));

    await vi.waitFor(() => {
      expect(appState.host.textContent).toContain("无法打开清理未引用图片");
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.scanUnusedImages).not.toHaveBeenCalled();

    pressAppShortcut("p");
    await settle();
    expect(document.activeElement).toBe(paletteInput());
  });

  it("focuses the requested TableDialog cell after cold load and recovers cleanly when chunk load fails", async () => {
    const failGate = createColdGate();
    await mountColdApp({ tableDialog: failGate });
    await setupWorkspace({
      "a.md": "前文\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n",
    });

    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    const editBtn = [
      ...appState.host.querySelectorAll<HTMLButtonElement>(".cm-nicole-table button"),
    ].find((btn) => btn.textContent === "编辑表格")!;
    editBtn.click();
    await failGate.started.promise;
    failGate.release.reject(new Error("table chunk failed"));

    await vi.waitFor(() => {
      expect(appState.host.textContent).toContain("无法打开编辑表格");
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    pressAppShortcut("p");
    await settle();
    expect(document.activeElement).toBe(paletteInput());

    appState.app?.unmount();
    appState.app = null;
    vi.doUnmock("../components/TableDialog.vue");

    const okGate = createColdGate();
    await mountColdApp({ tableDialog: okGate });
    await setupWorkspace({
      "a.md": "前文\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n",
    });
    appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    const secondCell = appState.host.querySelectorAll<HTMLTableCellElement>(
      ".cm-nicole-table td",
    )[1]!;
    secondCell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await okGate.started.promise;
    expect(document.querySelector("[data-nicole-table-dialog]")).toBeNull();

    okGate.release.resolve();
    await vi.waitFor(() => {
      const target = document.querySelector<HTMLInputElement>(
        '[data-nicole-table-dialog] input[data-table-row="1"][data-table-column="1"]',
      );
      expect(target).not.toBeNull();
      expect(document.activeElement).toBe(target);
    });
  });
});
