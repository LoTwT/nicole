import {
  appState,
  defaultSettings,
  deferred,
  dialog,
  editorView,
  mocks,
  outlinePanel,
  paletteInput,
  pressAppShortcut,
  resizeTo,
  runPaletteCommand,
  settle,
  settingsView,
  setupAppTestHarness,
  setupWorkspace,
  sidebarToggle,
  tabNamed,
  treeRow,
} from "../test-app-harness";
import { createApp } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

setupAppTestHarness({ preloadLazy: false });

const COLD_COMPONENTS = {
  settings: "../components/SettingsView.vue",
  outline: "../components/Outline.vue",
  workspaceSearch: "../components/WorkspaceSearch.vue",
  frontmatterDialog: "../components/FrontmatterDialog.vue",
  tableDialog: "../components/TableDialog.vue",
  unusedImagesDialog: "../components/UnusedImagesDialog.vue",
} as const;

type ColdComponentKey = keyof typeof COLD_COMPONENTS;

interface ColdGate {
  started: ReturnType<typeof deferred<void>>;
  release: ReturnType<typeof deferred<void>>;
}

const createColdGate = (): ColdGate => ({
  started: deferred<void>(),
  release: deferred<void>(),
});

async function mountColdWorkspace(
  gates: Partial<Record<ColdComponentKey, ColdGate>> = {},
  files: Record<string, string> = { "a.md": "# Alpha\n" },
) {
  vi.resetModules();
  for (const [key, specifier] of Object.entries(COLD_COMPONENTS) as [ColdComponentKey, string][]) {
    const gate = gates[key];
    if (!gate) continue;
    vi.doMock(specifier, async () => {
      gate.started.resolve();
      await gate.release.promise;
      return vi.importActual(specifier);
    });
  }
  const { default: App } = await import("../App.vue");
  appState.app = createApp(App);
  appState.app.mount(appState.host);
  await settle();
  await setupWorkspace(files);
}

const triggerOutlineToggle = () =>
  appState.host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();

const querySearchField = () =>
  appState.host.querySelector<HTMLInputElement>('input[aria-label="搜索工作区"]');

async function assertPaletteRecoversAfterFailure() {
  expect(dialog()).toBeNull();
  pressAppShortcut("p");
  await settle();
  expect(document.activeElement).toBe(paletteInput());
}

beforeEach(() => {
  window.innerWidth = 1280;
});

afterEach(() => {
  for (const specifier of Object.values(COLD_COMPONENTS)) vi.doUnmock(specifier);
});

describe("lazy views cold-load boundaries", () => {
  it("focuses SettingsView after cold load when user stays on Settings", async () => {
    const settingsGate = createColdGate();
    await mountColdWorkspace({ settings: settingsGate }, { "a.md": "# A\n" });

    pressAppShortcut(",");
    await settingsGate.started.promise;
    expect(settingsView()).toBeNull();

    settingsGate.release.resolve();
    await vi.waitFor(() => {
      const view = settingsView();
      expect(view).not.toBeNull();
      expect(view?.contains(document.activeElement)).toBe(true);
    });
  });

  it("does not steal focus from CommandPalette when SettingsView resolves after repeated Cmd+,", async () => {
    const settingsGate = createColdGate();
    await mountColdWorkspace({ settings: settingsGate }, { "a.md": "# A\n" });

    pressAppShortcut(",");
    await settingsGate.started.promise;
    pressAppShortcut(",");
    await settle();

    pressAppShortcut("p");
    await settle();
    const input = paletteInput();
    expect(document.activeElement).toBe(input);

    settingsGate.release.resolve();
    await vi.waitFor(() => expect(settingsView()).not.toBeNull());
    await settle();
    expect(document.activeElement).toBe(input);
  });

  it("focuses floating Outline active heading after cold load on same tab", async () => {
    const outlineGate = createColdGate();
    await mountColdWorkspace({ outline: outlineGate }, { "a.md": "# Title\n\nBody\n" });
    treeRow("a.md").click();
    await resizeTo(760);

    triggerOutlineToggle();
    await outlineGate.started.promise;
    expect(outlinePanel()?.dataset.placement).toBe("floating");
    expect(appState.host.querySelector('[data-outline-panel] [tabindex="-1"]')).toBeNull();

    outlineGate.release.resolve();
    await vi.waitFor(() => {
      const panel = outlinePanel();
      expect(panel).not.toBeNull();
      expect(panel?.contains(document.activeElement)).toBe(true);
    });
  });

  it("does not steal focus when Outline resolves after switching tabs", async () => {
    const outlineGate = createColdGate();
    await mountColdWorkspace(
      { outline: outlineGate },
      { "a.md": "# Alpha\n\nBody\n", "b.md": "# Beta\n\nBody\n" },
    );

    treeRow("a.md").click();
    await settle();
    treeRow("b.md").click();
    await settle();
    tabNamed("a.md").click();
    await resizeTo(760);

    triggerOutlineToggle();
    await outlineGate.started.promise;
    expect(outlinePanel()?.dataset.placement).toBe("floating");

    tabNamed("b.md").click();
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
    mocks.getSettings.mockResolvedValue(defaultSettings({ outlineVisible: true }));
    window.innerWidth = 760;
    await mountColdWorkspace({ outline: outlineGate }, { "a.md": "# Alpha\n\nBody\n" });

    sidebarToggle("show").click();
    await settle();
    treeRow("a.md").click();
    await settle();
    const view = editorView();
    view.focus();

    triggerOutlineToggle();
    await settle();
    await outlineGate.started.promise;
    expect(outlinePanel()?.dataset.placement).toBe("floating");

    await resizeTo(1440);
    expect(outlinePanel()?.dataset.placement).toBe("fixed");
    view.focus();
    await settle();

    outlineGate.release.resolve();
    await vi.waitFor(() => {
      expect(appState.host.querySelector('[data-outline-panel] [tabindex="-1"]')).not.toBeNull();
    });
    await settle();
    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("focuses WorkspaceSearch after cold load when user stays idle", async () => {
    const searchGate = createColdGate();
    await mountColdWorkspace({ workspaceSearch: searchGate });

    pressAppShortcut("f", true);
    await searchGate.started.promise;
    expect(querySearchField()).toBeNull();

    searchGate.release.resolve();
    await vi.waitFor(() => {
      const field = querySearchField();
      expect(field).not.toBeNull();
      expect(document.activeElement).toBe(field);
    });
  });

  it("does not steal focus when WorkspaceSearch resolves after clicking main content", async () => {
    const searchGate = createColdGate();
    await mountColdWorkspace({ workspaceSearch: searchGate });
    treeRow("a.md").click();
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
    await vi.waitFor(() => expect(querySearchField()).not.toBeNull());
    await settle();
    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("does not steal focus when WorkspaceSearch resolves after opening CommandPalette", async () => {
    const searchGate = createColdGate();
    await mountColdWorkspace({ workspaceSearch: searchGate });

    pressAppShortcut("f", true);
    await searchGate.started.promise;

    pressAppShortcut("p");
    await settle();
    const input = paletteInput();
    expect(document.activeElement).toBe(input);

    searchGate.release.resolve();
    await vi.waitFor(() => expect(querySearchField()).not.toBeNull());
    await settle();
    expect(document.activeElement).toBe(input);
  });

  it("recovers cleanly when FrontmatterDialog chunk fails to load", async () => {
    const frontmatterGate = createColdGate();
    await mountColdWorkspace({ frontmatterDialog: frontmatterGate });
    treeRow("a.md").click();
    await settle();

    await runPaletteCommand("编辑 Frontmatter", "Frontmatter");
    await frontmatterGate.started.promise;
    frontmatterGate.release.reject(new Error("chunk failed"));

    await vi.waitFor(() => {
      const dangerNotice = appState.host.querySelector(
        'span[class*="text-[var(--status-danger-fg)]"]',
      );
      expect(dangerNotice?.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    });
    await assertPaletteRecoversAfterFailure();
  });

  it("recovers cleanly when UnusedImagesDialog chunk fails to load", async () => {
    const unusedImagesGate = createColdGate();
    await mountColdWorkspace({ unusedImagesDialog: unusedImagesGate });

    await runPaletteCommand("清理未引用图片");
    await unusedImagesGate.started.promise;
    unusedImagesGate.release.reject(new Error("chunk failed"));

    await vi.waitFor(() => {
      expect(appState.host.textContent).toContain("无法打开清理未引用图片");
    });
    expect(mocks.scanUnusedImages).not.toHaveBeenCalled();
    await assertPaletteRecoversAfterFailure();
  });

  it("focuses the requested TableDialog cell after cold load and recovers cleanly when chunk load fails", async () => {
    const tableDoc = "前文\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    const failGate = createColdGate();
    await mountColdWorkspace({ tableDialog: failGate }, { "a.md": tableDoc });
    treeRow("a.md").click();
    await settle();

    [...appState.host.querySelectorAll<HTMLButtonElement>(".cm-nicole-table button")]
      .find((btn) => btn.textContent === "编辑表格")!
      .click();
    await failGate.started.promise;
    failGate.release.reject(new Error("table chunk failed"));

    await vi.waitFor(() => {
      expect(appState.host.textContent).toContain("无法打开编辑表格");
    });
    await assertPaletteRecoversAfterFailure();

    appState.app?.unmount();
    appState.app = null;
    vi.doUnmock(COLD_COMPONENTS.tableDialog);

    const okGate = createColdGate();
    await mountColdWorkspace({ tableDialog: okGate }, { "a.md": tableDoc });
    treeRow("a.md").click();
    await settle();

    appState.host
      .querySelectorAll<HTMLTableCellElement>(".cm-nicole-table td")[1]!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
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
