import { EditorView } from "@codemirror/view";
import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", {
    value: "MacIntel",
    configurable: true,
  });
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const mocks = vi.hoisted(() => ({
  getAppInfo: vi.fn(),
  openExternalURL: vi.fn(),
  checkForUpdates: vi.fn(),
  pickFolder: vi.fn(),
  openFolder: vi.fn(),
  openDroppedFolder: vi.fn(),
  closeWorkspace: vi.fn(),
  listFiles: vi.fn(),
  listSnippets: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  onSaveBeforeClose: vi.fn(),
  finishClose: vi.fn(),
  listDirectory: vi.fn(),
  inspectTreeFile: vi.fn(),
  inspectVisibleFile: vi.fn(),
  readPreviewText: vi.fn(),
  createFile: vi.fn(),
  createFolder: vi.fn(),
  renameEntry: vi.fn(),
  readReferenceSnapshot: vi.fn(),
  renameEntryWithReferences: vi.fn(),
  chooseDocumentExport: vi.fn(),
  saveHTMLExport: vi.fn(),
  savePDFExport: vi.fn(),
  cancelDocumentExport: vi.fn(),
  copyRichDocument: vi.fn(),
  prepareDocumentExport: vi.fn(),
  trashEntry: vi.fn(),
  openWithDefaultApp: vi.fn(),
  revealEntry: vi.fn(),
  revealImage: vi.fn(),
  popupNativeMenu: vi.fn(),
  copyText: vi.fn(),
  getSettings: vi.fn(),
  migrateLegacyTheme: vi.fn(),
  setTheme: vi.fn(),
  setCodeTheme: vi.fn(),
  pickBackgroundImage: vi.fn(),
  clearBackgroundImage: vi.fn(),
  setBackground: vi.fn(),
  setEditorMode: vi.fn(),
  setOutlineVisible: vi.fn(),
  setFormatToolbarVisible: vi.fn(),
  setFonts: vi.fn(),
  setWritingPreferences: vi.fn(),
  setShowAllFiles: vi.fn(),
  setHideMarkdownExtension: vi.fn(),
  setSlashEnabled: vi.fn(),
  setSettingsAccelerator: vi.fn(),
  setEditAccelerators: vi.fn(),
  setPastePlainAccelerator: vi.fn(),
  setSidebarWidth: vi.fn(),
  setExpandedFolders: vi.fn(),
  removeRecentFolder: vi.fn(),
  acceptSingleFile: vi.fn(),
  dismissOfferedFile: vi.fn(),
  readSingleFile: vi.fn(),
  writeSingleFile: vi.fn(),
  releaseSingleFile: vi.fn(),
  revealSingleFile: vi.fn(),
  getWorkspaceTabs: vi.fn(),
  saveWorkspaceTabs: vi.fn(),
  saveRecovery: vi.fn(),
  deleteRecovery: vi.fn(),
  discardRecovery: vi.fn(),
  listRecovery: vi.fn(),
  restoreRecoverySingleFile: vi.fn(),
  onOpenFile: vi.fn(),
  takePendingOpenedEntries: vi.fn(),
  onWindowFileDrop: vi.fn(),
  pasteImage: vi.fn(),
  importImages: vi.fn(),
  readClipboardText: vi.fn(),
  scanUnusedImages: vi.fn(),
  trashUnusedImages: vi.fn(),
  beginOpeningGuard: vi.fn(),
  completeOpeningGuard: vi.fn(),
  takeInterruptedOpening: vi.fn(),
  watchWorkspace: vi.fn(),
  searchWorkspace: vi.fn(),
}));

vi.mock("../services/backend", () => ({
  getAppInfo: mocks.getAppInfo,
  openExternalURL: mocks.openExternalURL,
  checkForUpdates: mocks.checkForUpdates,
  pickFolder: mocks.pickFolder,
  openFolder: mocks.openFolder,
  openDroppedFolder: mocks.openDroppedFolder,
  closeWorkspace: mocks.closeWorkspace,
  listFiles: mocks.listFiles,
  listSnippets: mocks.listSnippets,
  readFile: mocks.readFile,
  writeFile: mocks.writeFile,
  onSaveBeforeClose: mocks.onSaveBeforeClose,
  finishClose: mocks.finishClose,
  listDirectory: mocks.listDirectory,
  inspectTreeFile: mocks.inspectTreeFile,
  inspectVisibleFile: mocks.inspectVisibleFile,
  readPreviewText: mocks.readPreviewText,
  createFile: mocks.createFile,
  createFolder: mocks.createFolder,
  renameEntry: mocks.renameEntry,
  trashEntry: mocks.trashEntry,
  openWithDefaultApp: mocks.openWithDefaultApp,
  revealEntry: mocks.revealEntry,
  revealImage: mocks.revealImage,
  popupNativeMenu: mocks.popupNativeMenu,
  setSettingsAccelerator: mocks.setSettingsAccelerator,
  setEditAccelerators: mocks.setEditAccelerators,
  setPastePlainAccelerator: mocks.setPastePlainAccelerator,
  readReferenceSnapshot: mocks.readReferenceSnapshot,
  renameEntryWithReferences: mocks.renameEntryWithReferences,
  chooseDocumentExport: mocks.chooseDocumentExport,
  saveHTMLExport: mocks.saveHTMLExport,
  savePDFExport: mocks.savePDFExport,
  cancelDocumentExport: mocks.cancelDocumentExport,
  copyRichDocument: mocks.copyRichDocument,
  getSettings: mocks.getSettings,
  migrateLegacyTheme: mocks.migrateLegacyTheme,
  setTheme: mocks.setTheme,
  setCodeTheme: mocks.setCodeTheme,
  pickBackgroundImage: mocks.pickBackgroundImage,
  clearBackgroundImage: mocks.clearBackgroundImage,
  setBackground: mocks.setBackground,
  setEditorMode: mocks.setEditorMode,
  setOutlineVisible: mocks.setOutlineVisible,
  setFormatToolbarVisible: mocks.setFormatToolbarVisible,
  setFonts: mocks.setFonts,
  setWritingPreferences: mocks.setWritingPreferences,
  setShowAllFiles: mocks.setShowAllFiles,
  setHideMarkdownExtension: mocks.setHideMarkdownExtension,
  setSlashEnabled: mocks.setSlashEnabled,
  setSidebarWidth: mocks.setSidebarWidth,
  setExpandedFolders: mocks.setExpandedFolders,
  removeRecentFolder: mocks.removeRecentFolder,
  acceptSingleFile: mocks.acceptSingleFile,
  dismissOfferedFile: mocks.dismissOfferedFile,
  readSingleFile: mocks.readSingleFile,
  writeSingleFile: mocks.writeSingleFile,
  releaseSingleFile: mocks.releaseSingleFile,
  revealSingleFile: mocks.revealSingleFile,
  getWorkspaceTabs: mocks.getWorkspaceTabs,
  saveWorkspaceTabs: mocks.saveWorkspaceTabs,
  saveRecovery: mocks.saveRecovery,
  deleteRecovery: mocks.deleteRecovery,
  discardRecovery: mocks.discardRecovery,
  listRecovery: mocks.listRecovery,
  restoreRecoverySingleFile: mocks.restoreRecoverySingleFile,
  onOpenFile: mocks.onOpenFile,
  takePendingOpenedEntries: mocks.takePendingOpenedEntries,
  onWindowFileDrop: mocks.onWindowFileDrop,
  pasteImage: mocks.pasteImage,
  importImages: mocks.importImages,
  readClipboardText: mocks.readClipboardText,
  scanUnusedImages: mocks.scanUnusedImages,
  trashUnusedImages: mocks.trashUnusedImages,
  beginOpeningGuard: mocks.beginOpeningGuard,
  completeOpeningGuard: mocks.completeOpeningGuard,
  takeInterruptedOpening: mocks.takeInterruptedOpening,
}));
vi.mock("../services/clipboard", () => ({ copyText: mocks.copyText }));
vi.mock("./document-export", () => ({
  prepareDocumentExport: mocks.prepareDocumentExport,
  captureExportReadingStyle: () => ({ theme: "light" }),
}));
vi.mock("../services/watch", () => ({
  watchWorkspace: mocks.watchWorkspace,
}));
vi.mock("../services/search", () => ({
  searchWorkspace: mocks.searchWorkspace,
}));

interface ColdGate {
  started: Deferred<void>;
  release: Deferred<void>;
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
  unusedImagesDialog?: ColdGate;
}

let host: HTMLElement;
let app: ReturnType<typeof createApp> | null = null;
let filesByPath: Record<string, string> = {};

async function settle() {
  for (let index = 0; index < 20; index++) {
    await Promise.resolve();
    await nextTick();
  }
}

function pressShortcut(key: string, shift = false) {
  const event = new KeyboardEvent("keydown", {
    key,
    metaKey: true,
    shiftKey: shift,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event;
}

function buttonByLabel(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.replace(/\s+/g, "").includes(label),
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

function editorView(): EditorView {
  const element = host.querySelector<HTMLElement>(".cm-editor");
  if (!element) throw new Error("editor not found");
  const view = EditorView.findFromDOM(element);
  if (!view) throw new Error("editor view not found");
  return view;
}

function paletteInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(
    '[role="combobox"][aria-label^="命令面板"]',
  );
  if (!input) throw new Error("command palette input not found");
  return input;
}

function paletteOptions(): HTMLButtonElement[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="listbox"] [role="option"]',
    ),
  ];
}

async function runPaletteCommand(query: string, label: string) {
  pressShortcut("p", true);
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
  app = createApp(App);
  app.mount(host);
  await settle();
}

async function openWorkspaceFiles(files: Record<string, string>) {
  filesByPath = files;
  const entries = Object.keys(files).map((path) => ({
    name: path.split("/").at(-1)!,
    path,
    isDir: false,
    isMarkdown: path.endsWith(".md"),
    size: files[path]!.length,
  }));
  mocks.listFiles.mockResolvedValue(Object.keys(files));
  mocks.listDirectory.mockImplementation(async (path: string) => ({
    path,
    entries: path === "." ? entries : [],
  }));
  mocks.readFile.mockImplementation(async (path: string) => filesByPath[path] ?? "");
  mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
  mocks.openFolder.mockResolvedValue({
    root: "/notes",
    files: [],
    canceled: false,
    generation: 1,
  });
  buttonByLabel("打开文件夹").click();
  await settle();
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  host = document.getElementById("app")!;
  document.documentElement.classList.remove("dark");
  localStorage.clear();
  filesByPath = {};
  window.innerWidth = 1280;

  vi.clearAllMocks();
  mocks.getAppInfo.mockResolvedValue({
    version: "0.0.1",
    os: "darwin",
    arch: "arm64",
    goVersion: "go1.27",
    homeDir: "/Users/tester",
  });
  mocks.openExternalURL.mockResolvedValue(undefined);
  mocks.checkForUpdates.mockResolvedValue(undefined);
  mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
  mocks.openFolder.mockResolvedValue({
    root: "/notes",
    files: [],
    canceled: false,
    generation: 1,
  });
  mocks.openDroppedFolder.mockResolvedValue({
    root: "/dropped",
    files: [],
    canceled: false,
    generation: 1,
  });
  mocks.closeWorkspace.mockResolvedValue(undefined);
  mocks.readFile.mockResolvedValue("");
  mocks.listFiles.mockResolvedValue([]);
  mocks.listSnippets.mockResolvedValue({ snippets: [], warnings: [] });
  mocks.writeFile.mockResolvedValue(undefined);
  mocks.readReferenceSnapshot.mockResolvedValue({ files: [] });
  mocks.renameEntryWithReferences.mockResolvedValue({ path: "", updatedFiles: [] });
  mocks.chooseDocumentExport.mockResolvedValue({ token: "t", canceled: false });
  mocks.prepareDocumentExport.mockResolvedValue({ html: "", plainText: "", warnings: [] });
  mocks.saveHTMLExport.mockResolvedValue("/tmp/out.html");
  mocks.savePDFExport.mockResolvedValue("/tmp/out.pdf");
  mocks.cancelDocumentExport.mockResolvedValue(undefined);
  mocks.copyRichDocument.mockResolvedValue(undefined);
  mocks.listDirectory.mockResolvedValue({ path: ".", entries: [] });
  mocks.inspectTreeFile.mockRejectedValue(new Error("not found"));
  mocks.inspectVisibleFile.mockRejectedValue(new Error("not found"));
  mocks.readPreviewText.mockResolvedValue({
    status: "ok",
    size: 0,
    openPolicy: "direct",
    content: "",
  });
  mocks.createFile.mockResolvedValue("new.md");
  mocks.createFolder.mockResolvedValue("folder");
  mocks.renameEntry.mockResolvedValue("renamed.md");
  mocks.trashEntry.mockResolvedValue(undefined);
  mocks.openWithDefaultApp.mockResolvedValue(undefined);
  mocks.revealEntry.mockResolvedValue(undefined);
  mocks.revealImage.mockResolvedValue(undefined);
  mocks.popupNativeMenu.mockResolvedValue("");
  mocks.copyText.mockResolvedValue(true);
  mocks.getSettings.mockResolvedValue({
    theme: "system",
    codeTheme: "default",
    sidebarWidth: 252,
    recentFolders: [],
    expandedFolders: {},
  });
  mocks.migrateLegacyTheme.mockResolvedValue({
    theme: "system",
    codeTheme: "default",
    sidebarWidth: 252,
    recentFolders: [],
    expandedFolders: {},
  });
  mocks.setTheme.mockResolvedValue(undefined);
  mocks.setCodeTheme.mockResolvedValue(undefined);
  mocks.pickBackgroundImage.mockResolvedValue({
    canceled: true,
    background: {
      imageFile: "",
      detectedTheme: "",
      opacity: 0.18,
      fit: "cover",
      position: "center",
    },
  });
  mocks.clearBackgroundImage.mockResolvedValue({
    imageFile: "",
    detectedTheme: "",
    opacity: 0.18,
    fit: "cover",
    position: "center",
  });
  mocks.setBackground.mockResolvedValue(undefined);
  mocks.setEditorMode.mockResolvedValue(undefined);
  mocks.setOutlineVisible.mockResolvedValue(undefined);
  mocks.setFormatToolbarVisible.mockResolvedValue(undefined);
  mocks.setFonts.mockResolvedValue(undefined);
  mocks.setWritingPreferences.mockResolvedValue(undefined);
  mocks.setShowAllFiles.mockResolvedValue(undefined);
  mocks.setHideMarkdownExtension.mockResolvedValue(undefined);
  mocks.setSlashEnabled.mockResolvedValue(undefined);
  mocks.setSettingsAccelerator.mockResolvedValue(undefined);
  mocks.setEditAccelerators.mockResolvedValue(undefined);
  mocks.setPastePlainAccelerator.mockResolvedValue(undefined);
  mocks.setSidebarWidth.mockResolvedValue(undefined);
  mocks.setExpandedFolders.mockResolvedValue(undefined);
  mocks.removeRecentFolder.mockResolvedValue(undefined);
  mocks.acceptSingleFile.mockResolvedValue({ path: "", name: "" });
  mocks.dismissOfferedFile.mockResolvedValue(undefined);
  mocks.readSingleFile.mockResolvedValue("");
  mocks.writeSingleFile.mockResolvedValue(undefined);
  mocks.releaseSingleFile.mockResolvedValue(undefined);
  mocks.revealSingleFile.mockResolvedValue(undefined);
  mocks.getWorkspaceTabs.mockResolvedValue({ tabs: [], active: "" });
  mocks.saveWorkspaceTabs.mockResolvedValue(undefined);
  mocks.saveRecovery.mockResolvedValue("0123456789abcdef");
  mocks.deleteRecovery.mockResolvedValue(undefined);
  mocks.discardRecovery.mockResolvedValue(undefined);
  mocks.listRecovery.mockResolvedValue({ items: [], otherFolders: 0 });
  mocks.restoreRecoverySingleFile.mockResolvedValue({ path: "", name: "" });
  mocks.takePendingOpenedEntries.mockResolvedValue([]);
  mocks.onOpenFile.mockReturnValue(() => {});
  mocks.onWindowFileDrop.mockReturnValue(() => {});
  mocks.pasteImage.mockResolvedValue([]);
  mocks.importImages.mockResolvedValue([]);
  mocks.readClipboardText.mockResolvedValue("");
  mocks.scanUnusedImages.mockResolvedValue({
    unused: [],
    totalAssets: 0,
    scannedMarkdown: 0,
  });
  mocks.trashUnusedImages.mockResolvedValue({ trashed: [], failed: [] });
  mocks.beginOpeningGuard.mockResolvedValue(1);
  mocks.completeOpeningGuard.mockResolvedValue(undefined);
  mocks.takeInterruptedOpening.mockResolvedValue(null);
  mocks.onSaveBeforeClose.mockReturnValue(() => {});
  mocks.finishClose.mockResolvedValue(undefined);
  mocks.watchWorkspace.mockImplementation(() => ({
    ready: Promise.resolve(),
    closed: Promise.resolve(),
    close: vi.fn(),
  }));
  mocks.searchWorkspace.mockImplementation(() => ({
    result: Promise.resolve({ files: 0, matches: 0, truncated: false }),
    close: vi.fn(),
  }));
});

afterEach(() => {
  if (app) {
    app.unmount();
    app = null;
  }
  vi.doUnmock("../components/SettingsView.vue");
  vi.doUnmock("../components/Outline.vue");
  vi.doUnmock("../components/WorkspaceSearch.vue");
  vi.doUnmock("../components/FrontmatterDialog.vue");
  vi.doUnmock("../components/UnusedImagesDialog.vue");
});

describe("lazy views cold-load boundaries", () => {
  it("focuses SettingsView after cold load when user stays on Settings", async () => {
    const settingsGate = createColdGate();
    await mountColdApp({ settings: settingsGate });
    await openWorkspaceFiles({ "a.md": "# A\n" });

    pressShortcut(",");
    await settingsGate.started.promise;
    expect(host.querySelector("[data-settings-view]")).toBeNull();

    settingsGate.release.resolve();
    await vi.waitFor(() => {
      const view = host.querySelector("[data-settings-view]");
      expect(view).not.toBeNull();
      expect(view?.contains(document.activeElement)).toBe(true);
    });
  });

  it("does not steal focus from CommandPalette when SettingsView resolves after repeated Cmd+,", async () => {
    const settingsGate = createColdGate();
    await mountColdApp({ settings: settingsGate });
    await openWorkspaceFiles({ "a.md": "# A\n" });

    pressShortcut(",");
    await settingsGate.started.promise;
    pressShortcut(",");
    await settle();

    pressShortcut("p");
    await settle();
    const input = paletteInput();
    expect(document.activeElement).toBe(input);

    settingsGate.release.resolve();
    await vi.waitFor(() => {
      expect(host.querySelector("[data-settings-view]")).not.toBeNull();
    });
    await settle();
    expect(document.activeElement).toBe(input);
  });

  it("focuses floating Outline active heading after cold load on same tab", async () => {
    const outlineGate = createColdGate();
    await mountColdApp({ outline: outlineGate });
    await openWorkspaceFiles({ "a.md": "# Title\n\nBody\n" });

    host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    window.innerWidth = 760;
    window.dispatchEvent(new Event("resize"));
    await settle();

    host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
    await outlineGate.started.promise;
    const loadingPanel = host.querySelector<HTMLElement>("[data-outline-panel]");
    expect(loadingPanel?.dataset.placement).toBe("floating");
    expect(host.querySelector('[data-outline-panel] [tabindex="-1"]')).toBeNull();

    outlineGate.release.resolve();
    await vi.waitFor(() => {
      const panel = host.querySelector<HTMLElement>("[data-outline-panel]");
      expect(panel).not.toBeNull();
      expect(panel?.contains(document.activeElement)).toBe(true);
    });
  });

  it("does not steal focus when Outline resolves after switching tabs", async () => {
    const outlineGate = createColdGate();
    await mountColdApp({ outline: outlineGate });
    await openWorkspaceFiles({
      "a.md": "# Alpha\n\nBody\n",
      "b.md": "# Beta\n\nBody\n",
    });

    host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    host.querySelector<HTMLElement>('[data-tree-path="b.md"]')!.click();
    await settle();

    const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    tabs.find((item) => item.textContent?.includes("a.md"))!.click();
    await settle();

    window.innerWidth = 760;
    window.dispatchEvent(new Event("resize"));
    await settle();

    host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
    await outlineGate.started.promise;
    expect(
      host.querySelector<HTMLElement>("[data-outline-panel]")?.dataset.placement,
    ).toBe("floating");

    const tabsAfter = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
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
    await openWorkspaceFiles({ "a.md": "# Alpha\n\nBody\n" });

    host.querySelector<HTMLButtonElement>("[data-sidebar-toggle]")!.click();
    await settle();
    host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    const view = editorView();
    view.focus();

    host.querySelector<HTMLButtonElement>("[data-outline-toggle]")!.click();
    await outlineGate.started.promise;
    expect(
      host.querySelector<HTMLElement>("[data-outline-panel]")?.dataset.placement,
    ).toBe("floating");

    window.innerWidth = 1440;
    window.dispatchEvent(new Event("resize"));
    await settle();
    expect(
      host.querySelector<HTMLElement>("[data-outline-panel]")?.dataset.placement,
    ).toBe("fixed");
    view.focus();
    await settle();

    outlineGate.release.resolve();
    await vi.waitFor(() => {
      expect(
        host.querySelector('[data-outline-panel] [tabindex="-1"]'),
      ).not.toBeNull();
    });
    await settle();

    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("focuses WorkspaceSearch after cold load when user stays idle", async () => {
    const searchGate = createColdGate();
    await mountColdApp({ workspaceSearch: searchGate });
    await openWorkspaceFiles({ "a.md": "# Alpha\n" });

    pressShortcut("f", true);
    await searchGate.started.promise;
    expect(host.querySelector('input[aria-label="搜索工作区"]')).toBeNull();

    searchGate.release.resolve();
    await vi.waitFor(() => {
      const searchInput = host.querySelector<HTMLInputElement>(
        'input[aria-label="搜索工作区"]',
      );
      expect(searchInput).not.toBeNull();
      expect(document.activeElement).toBe(searchInput);
    });
  });

  it("does not steal focus when WorkspaceSearch resolves after clicking main content", async () => {
    const searchGate = createColdGate();
    await mountColdApp({ workspaceSearch: searchGate });
    await openWorkspaceFiles({ "a.md": "# Alpha\n" });

    host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();
    const view = editorView();

    pressShortcut("f", true);
    await searchGate.started.promise;

    view.contentDOM.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    view.focus();
    await settle();

    searchGate.release.resolve();
    await vi.waitFor(() => {
      expect(host.querySelector('input[aria-label="搜索工作区"]')).not.toBeNull();
    });
    await settle();

    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });

  it("does not steal focus when WorkspaceSearch resolves after opening CommandPalette", async () => {
    const searchGate = createColdGate();
    await mountColdApp({ workspaceSearch: searchGate });
    await openWorkspaceFiles({ "a.md": "# Alpha\n" });

    pressShortcut("f", true);
    await searchGate.started.promise;

    pressShortcut("p");
    await settle();
    const input = paletteInput();
    expect(document.activeElement).toBe(input);

    searchGate.release.resolve();
    await vi.waitFor(() => {
      expect(host.querySelector('input[aria-label="搜索工作区"]')).not.toBeNull();
    });
    await settle();

    expect(document.activeElement).toBe(input);
  });

  it("recovers cleanly when FrontmatterDialog chunk fails to load", async () => {
    const frontmatterGate = createColdGate();
    await mountColdApp({ frontmatterDialog: frontmatterGate });
    await openWorkspaceFiles({ "a.md": "# Alpha\n" });

    host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!.click();
    await settle();

    await runPaletteCommand("Frontmatter", "编辑 Frontmatter");
    await frontmatterGate.started.promise;
    frontmatterGate.release.reject(new Error("chunk failed"));

    await vi.waitFor(() => {
      const dangerNotice = host.querySelector(
        'span[class*="text-[var(--status-danger-fg)]"]',
      );
      expect(dangerNotice?.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    pressShortcut("p");
    await settle();
    expect(document.activeElement).toBe(paletteInput());
  });

  it("recovers cleanly when UnusedImagesDialog chunk fails to load", async () => {
    const unusedImagesGate = createColdGate();
    await mountColdApp({ unusedImagesDialog: unusedImagesGate });
    await openWorkspaceFiles({ "a.md": "# Alpha\n" });

    await runPaletteCommand("清理未引用图片", "清理未引用图片");
    await unusedImagesGate.started.promise;
    unusedImagesGate.release.reject(new Error("chunk failed"));

    await vi.waitFor(() => {
      expect(host.textContent).toContain("无法打开清理未引用图片");
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.scanUnusedImages).not.toHaveBeenCalled();

    pressShortcut("p");
    await settle();
    expect(document.activeElement).toBe(paletteInput());
  });
});
