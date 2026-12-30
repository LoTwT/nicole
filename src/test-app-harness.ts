import { forceParsing, syntaxTreeAvailable } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";

import type { AppPlatform } from "./app/platform";
import { searchFingerprint } from "./app/workspace-search";
import type { AssetDrop } from "./services/backend";
import type { SearchPart, SearchRequest } from "./services/search";
import type { WorkspaceFileEvent } from "./services/watch";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", {
    value: "MacIntel",
    configurable: true,
  });
});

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

vi.mock("./services/backend", () => ({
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
vi.mock("./services/clipboard", () => ({ copyText: mocks.copyText }));
vi.mock("./app/document-export", () => ({
  prepareDocumentExport: mocks.prepareDocumentExport,
  captureExportReadingStyle: () => ({ theme: "light" }),
}));
vi.mock("./services/watch", () => ({
  watchWorkspace: mocks.watchWorkspace,
}));
vi.mock("./services/search", () => ({
  searchWorkspace: mocks.searchWorkspace,
}));

import App from "./App.vue";

export { EditorView, mocks };

export const entry = (
  name: string,
  path: string,
  options: { isDir?: boolean; isMarkdown?: boolean; size?: number } = {},
) => ({
  name,
  path,
  isDir: options.isDir ?? false,
  isMarkdown: options.isMarkdown ?? name.endsWith(".md"),
  size: options.size ?? 10,
});

export interface TestOpenedEntry {
  path: string;
  offerId: string;
}

export interface FakeSearchSession {
  request: SearchRequest;
  onLine: (part: SearchPart) => void;
  resolve: (summary: {
    files: number;
    matches: number;
    truncated: boolean;
  }) => void;
  reject: (error: unknown) => void;
  close: ReturnType<typeof vi.fn>;
}

export const appState = {
  host: null as unknown as HTMLElement,
  app: null as ReturnType<typeof createApp> | null,
  exposedApp: null as { value: any } | null,
  tree: [] as ReturnType<typeof entry>[],
  openFileText: "",
  watchEvents: null as ((events: WorkspaceFileEvent[]) => void) | null,
  dropHandler: null as ((drop: AssetDrop) => void) | null,
  closeHandler: null as ((token: number) => Promise<void>) | null,
  openHandler: null as (() => void) | null,
  pendingFiles: [] as Array<string | TestOpenedEntry>,
  openedOfferSequence: 0,
  searchSessions: [] as FakeSearchSession[],
};

export function nextTestOfferId(): string {
  appState.openedOfferSequence += 1;
  return `test-offer-${appState.openedOfferSequence}`;
}

export function takePendingOpenEntries(): TestOpenedEntry[] {
  const items = appState.pendingFiles;
  appState.pendingFiles = [];
  return items.map((item) =>
    typeof item === "string"
      ? { path: item, offerId: nextTestOfferId() }
      : item,
  );
}

export function pendingOpenDrainCalls(): number {
  return mocks.takePendingOpenedEntries.mock.calls.length;
}

export async function settle() {
  for (let index = 0; index < 20; index++) {
    await Promise.resolve();
    await nextTick();
  }
  const element = appState.host?.querySelector<HTMLElement>(".cm-editor");
  const view = element ? EditorView.findFromDOM(element) : null;
  if (view) {
    const vpTo = Math.min(3000, view.state.doc.length);
    if (!syntaxTreeAvailable(view.state, vpTo)) {
      forceParsing(view, vpTo, 500);
      await nextTick();
    }
  }
}

export async function nextTask() {
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  await settle();
}

export async function settlePaletteAnnouncement() {
  await settle();
  await vi.advanceTimersByTimeAsync(50);
  await settle();
}

export function folder(root: string, generation = 1) {
  return { root, files: [], canceled: false, generation };
}

export function buttons(label: string): HTMLButtonElement[] {
  return [...appState.host.querySelectorAll<HTMLButtonElement>("button")].filter(
    (item) => item.textContent?.replace(/\s+/g, "").includes(label),
  );
}

export function button(label: string): HTMLButtonElement {
  const found = buttons(label)[0];
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

export function sidebarButton(label: string): HTMLButtonElement {
  const found = [
    ...appState.host.querySelectorAll<HTMLButtonElement>("aside button"),
  ].find(
    (item) =>
      item.textContent?.replace(/\s+/g, "").includes(label) ||
      item.getAttribute("aria-label")?.replace(/\s+/g, "").includes(label),
  );
  if (!found) throw new Error(`sidebar button ${label} not found`);
  return found;
}

export function editorView(): EditorView {
  const element = appState.host.querySelector<HTMLElement>(".cm-editor");
  if (!element) throw new Error("editor not found");
  const view = EditorView.findFromDOM(element);
  if (!view) throw new Error("editor view not found");
  return view;
}

export function replaceEditorText(text: string) {
  const view = editorView();
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
  });
}

export function typeSlashAtEnd() {
  const view = editorView();
  const at = view.state.doc.length;
  view.dispatch({
    changes: { from: at, insert: "/" },
    selection: { anchor: at + 1 },
    userEvent: "input.type",
  });
}

export function typeIntoEditor(text: string, compose = false) {
  const view = editorView();
  const at = view.state.selection.main.to;
  view.dispatch({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: compose ? "input.type.compose" : "input.type",
  });
}

export function pressMod(
  key: string,
  code: string,
  platform: AppPlatform,
  shift = false,
) {
  editorView().contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code,
      shiftKey: shift,
      ctrlKey: platform !== "macos",
      metaKey: platform === "macos",
      bubbles: true,
      cancelable: true,
    }),
  );
}

export function typeDirect(character: string) {
  const view = editorView();
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: character,
      code: character === "[" ? "BracketLeft" : "Digit8",
      bubbles: true,
      cancelable: true,
    }),
  );
  const range = view.state.selection.main;
  return view.state.facet(EditorView.inputHandler).some((handler) =>
    handler(view, range.from, range.to, character, () =>
      view.state.update({
        changes: { from: range.from, to: range.to, insert: character },
        selection: { anchor: range.from + character.length },
      }),
    ),
  );
}

export function slashMenuElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[role="listbox"][aria-label="Slash 命令"]',
  );
}

export function slashOption(label: string): HTMLButtonElement | undefined {
  return [
    ...(slashMenuElement()?.querySelectorAll<HTMLButtonElement>(
      '[role="option"]',
    ) ?? []),
  ].find((item) => item.textContent?.includes(label));
}

export function paletteInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(
    '[role="combobox"][aria-label^="命令面板"]',
  );
  if (!input) throw new Error("command palette input not found");
  return input;
}

export function paletteOptions(): HTMLButtonElement[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="listbox"] [role="option"]',
    ),
  ];
}

export function paletteAnnouncement(): HTMLParagraphElement {
  const region = document.querySelector<HTMLParagraphElement>(
    '[role="dialog"] [role="status"][aria-live="polite"]',
  );
  if (!region) throw new Error("palette announcement region not found");
  return region;
}

export function typePalette(value: string) {
  const input = paletteInput();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function paletteOffers(label: string): boolean {
  return paletteOptions().some((item) => item.textContent?.includes(label));
}

export function linkImageDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-link-image-editor]");
}

export function linkImageInput(label: string): HTMLInputElement {
  const input = linkImageDialog()?.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  );
  if (!input) throw new Error(`link image input ${label} not found`);
  return input;
}

export function typeLinkImageField(label: string, value: string) {
  const input = linkImageInput(label);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function pressEnter(input: HTMLElement) {
  input.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
}

export function pressEscape(target: EventTarget) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
}

export function clickElementAt(
  element: Element,
  position: number,
  modifiers: MouseEventInit = {},
) {
  const view = editorView();
  vi.spyOn(view, "posAtCoords").mockReturnValue(position);
  element.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      clientX: 10,
      clientY: 10,
      ...modifiers,
    }),
  );
}

export function clickEditorAt(position: number, modifiers: MouseEventInit = {}) {
  clickElementAt(editorView().contentDOM, position, modifiers);
}

export function clickEditorSequenceAt(
  position: number,
  modifiers: MouseEventInit = {},
) {
  const view = editorView();
  vi.spyOn(view, "posAtCoords").mockReturnValue(position);
  vi.spyOn(view as any, "posAndSideAtCoords").mockReturnValue({
    pos: position,
    assoc: 1,
  });
  for (const type of ["mousedown", "mouseup", "click"] as const) {
    view.contentDOM.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
        button: 0,
        buttons: type === "mousedown" ? 1 : 0,
        detail: 1,
        ...modifiers,
      }),
    );
  }
}

export async function pointerClick(element: HTMLElement) {
  element.dispatchEvent(
    new MouseEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
    }),
  );
  const down = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    button: 0,
  });
  element.dispatchEvent(down);
  if (!down.defaultPrevented) element.focus();
  element.dispatchEvent(
    new MouseEvent("pointerup", {
      bubbles: true,
      cancelable: true,
      button: 0,
    }),
  );
  element.dispatchEvent(
    new MouseEvent("mouseup", {
      bubbles: true,
      cancelable: true,
      button: 0,
    }),
  );
  element.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    }),
  );
  await settle();
  return down.defaultPrevented;
}

export function appSetupState(): Record<string, any> {
  const instance = (
    appState.app as unknown as {
      _instance?: { setupState: Record<string, any> };
    } | null
  )?._instance;
  if (!instance) throw new Error("app instance not mounted");
  return instance.setupState;
}

export function findPanel(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-find-replace]");
}

export function findInput(): HTMLInputElement {
  const input = findPanel()?.querySelector<HTMLInputElement>(
    'input[aria-label="查找"]',
  );
  if (!input) throw new Error("find input not found");
  return input;
}

export function findReplaceInput(): HTMLInputElement {
  const input = findPanel()?.querySelector<HTMLInputElement>(
    'input[aria-label="替换为"]',
  );
  if (!input) throw new Error("replace input not found");
  return input;
}

export function typeFind(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function findButton(label: string): HTMLButtonElement {
  const found = [
    ...(findPanel()?.querySelectorAll<HTMLButtonElement>("button") ?? []),
  ].find(
    (item) =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label")?.startsWith(label),
  );
  if (!found) throw new Error(`find button ${label} not found`);
  return found;
}

export async function closePalette() {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
}

export function pressAppShortcut(key: string, shift = false) {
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

export function searchInput(): HTMLInputElement {
  const field = appState.host.querySelector<HTMLInputElement>(
    'input[aria-label="搜索工作区"]',
  );
  if (!field) throw new Error("workspace search input not found");
  return field;
}

export function typeSearch(value: string) {
  const field = searchInput();
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

export function lastSearch(): FakeSearchSession {
  const session = appState.searchSessions.at(-1);
  if (!session) throw new Error("workspace search was not started");
  return session;
}

export function searchLine(
  path: string,
  line: number,
  text: string,
  column: number,
  matchText: string,
  fullLine = text,
): SearchPart {
  return {
    type: "line",
    path,
    line,
    text,
    lineFingerprint: searchFingerprint(fullLine),
    matches: [
      {
        column,
        length: matchText.length,
        fingerprint: searchFingerprint(matchText),
        endLine: line,
        endLineFingerprint: searchFingerprint(fullLine),
        startsAtDocumentStart: false,
        startsAtLineStart: column === 0,
        endsAtDocumentEnd: false,
        endsAtLineEnd: column + matchText.length === fullLine.length,
        highlightStart: column,
        highlightEnd: column + matchText.length,
      },
    ],
  };
}

export function pressPaletteShortcut(key: string) {
  return pressAppShortcut(key, true);
}

export function pressSidebarShortcut() {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
}

export function themeToggle(where: "sidebar" | "status"): HTMLButtonElement {
  const toggle = appState.host.querySelector<HTMLButtonElement>(
    `[data-theme-toggle="${where}"]`,
  );
  if (!toggle) throw new Error(`${where} theme toggle not found`);
  return toggle;
}

export function outlineToggle(): HTMLButtonElement | null {
  return appState.host.querySelector<HTMLButtonElement>(
    'button[aria-label^="显示或隐藏大纲"]',
  );
}

export function outlinePanel(): HTMLElement | null {
  return appState.host.querySelector<HTMLElement>("[data-outline-panel]");
}

export function outlineHeadingButtons(): HTMLButtonElement[] {
  return [
    ...appState.host.querySelectorAll<HTMLButtonElement>("[data-outline-heading]"),
  ];
}

export function outlineHeadingTexts(): string[] {
  return [
    ...appState.host.querySelectorAll<HTMLElement>("[data-outline-heading]"),
  ].map((item) => item.textContent?.trim() ?? "");
}

export function startDeadKeyComposition(view: EditorView) {
  view.contentDOM.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  view.contentDOM.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    }),
  );
}

export function sidebarToggle(which: "show" | "hide"): HTMLButtonElement {
  const selector =
    which === "show" ? "[data-sidebar-toggle]" : "[data-sidebar-hide]";
  const toggle = appState.host.querySelector<HTMLButtonElement>(selector);
  if (!toggle) throw new Error(`${which} sidebar toggle not found`);
  return toggle;
}

export function treeRow(path: string): HTMLElement {
  const row = appState.host.querySelector<HTMLElement>(
    `[data-tree-path="${path}"]`,
  );
  if (!row) throw new Error(`tree row ${path} not found`);
  return row;
}

export async function resizeTo(width: number) {
  window.innerWidth = width;
  window.dispatchEvent(new Event("resize"));
  await settle();
}

export async function withViewportWidth<T>(
  width: number,
  run: () => Promise<T>,
): Promise<T> {
  const original = window.innerWidth;
  try {
    await resizeTo(width);
    return await run();
  } finally {
    await resizeTo(original);
  }
}

export async function openFolder(root = "/notes", generation = 1) {
  mocks.pickFolder.mockResolvedValue({ path: root, canceled: false });
  mocks.openFolder.mockResolvedValue(folder(root, generation));
  button("打开文件夹").click();
  await settle();
}

function installDefaultTreeMocks() {
  mocks.listDirectory.mockImplementation(async (path: string) => ({
    path,
    entries: path === "." ? appState.tree : [],
  }));
  mocks.inspectTreeFile.mockImplementation(async (path: string) => {
    const parent = path.includes("/")
      ? path.slice(0, path.lastIndexOf("/"))
      : ".";
    const listing = await mocks.listDirectory(parent);
    const found = listing.entries.find(
      (candidate: { path: string; isDir: boolean }) =>
        candidate.path === path && !candidate.isDir,
    );
    if (!found) {
      throw new Error(`lstat ${path}: no such file or directory`);
    }
    return {
      path: found.path,
      name: found.name,
      size: found.size,
      isMarkdown: found.isMarkdown,
      previewKind: found.previewKind ?? "",
      openPolicy: found.openPolicy ?? "direct",
    };
  });
  mocks.inspectVisibleFile.mockImplementation(
    async (path: string, gen: number) => mocks.inspectTreeFile(path, gen),
  );
  mocks.readPreviewText.mockResolvedValue({
    status: "ok",
    size: 0,
    openPolicy: "direct",
    content: "",
  });
}

export async function openFile(name = "a.md", text = "# A\n") {
  appState.tree = [entry(name, name)];
  installDefaultTreeMocks();
  appState.openFileText = text;
  mocks.readFile.mockResolvedValue(text);
  await openFolder();
  const row = appState.host.querySelector<HTMLElement>(
    `[data-tree-path="${name}"]`,
  );
  if (!row) throw new Error(`tree row ${name} not found`);
  row.click();
  await settle();
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export function defaultSettings(overrides: Record<string, unknown> = {}) {
  return {
    theme: "system",
    codeTheme: "default",
    sidebarWidth: 252,
    recentFolders: [] as string[],
    expandedFolders: {} as Record<string, string[]>,
    ...overrides,
  };
}

export function pressWindowKey(init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(event);
  return event;
}

export function recentOpenButton(): HTMLButtonElement {
  const found = appState.host.querySelector<HTMLButtonElement>(
    '[data-recent-item] button[aria-label^="打开 "]',
  );
  if (!found) throw new Error("recent folder open button not found");
  return found;
}

export async function closeSettingsTab() {
  settingsTabs()[0]!
    .querySelector<HTMLButtonElement>('button[aria-label^="关闭"]')!
    .click();
  await settle();
}

export async function mountApp() {
  if (appState.app) {
    appState.app.unmount();
    appState.app = null;
  }
  appState.exposedApp = null;
  appState.app = createApp(App);
  appState.app.mount(appState.host);
  await settle();
}

export async function mountAppWithApi() {
  if (appState.app) {
    await settle();
    appState.app.unmount();
    appState.app = null;
  }
  appState.exposedApp = null;
  const Wrapper = defineComponent({
    setup() {
      const inner = ref<any>(null);
      appState.exposedApp = inner;
      return () => h(App, { ref: inner });
    },
  });
  appState.app = createApp(Wrapper);
  appState.app.mount(appState.host);
  await settle();
}

export async function mountWithSettings(
  overrides: Record<string, unknown> = {},
) {
  mocks.getSettings.mockResolvedValue(defaultSettings(overrides));
  await mountApp();
}

export async function setupWorkspace(
  files: Record<string, string>,
  root = "/notes",
): Promise<void> {
  appState.tree = Object.keys(files).map((path) =>
    entry(path.split("/").at(-1)!, path),
  );
  mocks.listFiles.mockResolvedValue(Object.keys(files));
  mocks.readFile.mockImplementation(async (path: string) => files[path] ?? "");
  installDefaultTreeMocks();
  await openFolder(root);
}

export async function openPath(path: string, offerId?: string): Promise<void> {
  appState.pendingFiles = [offerId === undefined ? path : { path, offerId }];
  appState.openHandler?.();
  await settle();
}

export function tabElements(): HTMLElement[] {
  return [...appState.host.querySelectorAll<HTMLElement>('[role="tab"]')];
}

export function tabNamed(name: string): HTMLElement {
  const found = tabElements().find((tab) =>
    tab.textContent?.replace(/\s+/g, "").includes(name),
  );
  if (!found) throw new Error(`tab ${name} not found`);
  return found;
}

export function settingsTabs(): HTMLElement[] {
  return tabElements().filter((tab) =>
    (tab.textContent ?? "").replace(/\s+/g, "").startsWith("设置"),
  );
}

export function settingsView(): HTMLElement | null {
  return appState.host.querySelector<HTMLElement>("[data-settings-view]");
}

export async function openSettingsFromShortcut() {
  pressAppShortcut(",");
  await settle();
}

export function settingsCheckbox(
  group: string,
  index: number,
): HTMLInputElement {
  const boxes = appState.host.querySelectorAll<HTMLInputElement>(
    `[data-settings-group="${group}"] input[type=checkbox]`,
  );
  const box = boxes[index];
  if (!box) throw new Error(`settings checkbox ${group}[${index}] not found`);
  return box;
}

export function settingsFontInput(
  name: "ui" | "reading" | "code",
): HTMLInputElement {
  const input = appState.host.querySelector<HTMLInputElement>(
    `#settings-${name}-font`,
  );
  if (!input) throw new Error(`${name} font input not found`);
  return input;
}

export function typeSettingsFont(
  name: "ui" | "reading" | "code",
  value: string,
): void {
  const input = settingsFontInput(name);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export async function closeTabNamed(name: string): Promise<void> {
  const tab = tabNamed(name);
  const close = tab.querySelector<HTMLButtonElement>("button:not([role])");
  if (close) {
    close.click();
  } else {
    tab.dispatchEvent(
      new MouseEvent("auxclick", {
        button: 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  await settle();
}

export function dialog(): HTMLElement | null {
  return document.querySelector('[role="dialog"]');
}

export function dialogButton(label: string): HTMLButtonElement {
  const found = [
    ...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? []),
  ].find((item) => item.textContent?.trim() === label);
  if (!found) throw new Error(`dialog button ${label} not found`);
  return found;
}

export function setupAppTestHarness(options?: { preloadLazy?: boolean }) {
  if (options?.preloadLazy !== false) {
    beforeAll(async () => {
      await Promise.all([
        import("./components/SettingsView.vue"),
        import("./components/ComparisonPane.vue"),
        import("./components/FormatToolbar.vue"),
        import("./components/Outline.vue"),
        import("./components/WorkspaceSearch.vue"),
        import("./app/frontmatter"),
        import("./app/link-references"),
        import("./components/FrontmatterDialog.vue"),
        import("./components/TableDialog.vue"),
        import("./components/UnusedImagesDialog.vue"),
        import("./components/FilePreview.vue"),
        import("./editor/headings").then((mod) => mod.loadHeadingScanner()),
      ]);
    });
  }

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    appState.tree = [];
    appState.pendingFiles = [];
    appState.openedOfferSequence = 0;
    appState.openFileText = "";
    appState.watchEvents = null;
    appState.dropHandler = null;
    appState.closeHandler = null;
    appState.openHandler = null;
    appState.searchSessions = [];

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
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    mocks.openDroppedFolder.mockResolvedValue(folder("/dropped"));
    mocks.closeWorkspace.mockResolvedValue(undefined);
    mocks.readFile.mockImplementation(async () => appState.openFileText);
    mocks.listFiles.mockResolvedValue([]);
    mocks.listSnippets.mockResolvedValue({ snippets: [], warnings: [] });
    mocks.writeFile.mockResolvedValue(undefined);
    mocks.readReferenceSnapshot.mockImplementation(async () => ({
      files: await Promise.all(
        (await mocks.listFiles()).map(async (path: string) => ({
          path,
          content: await mocks.readFile(path),
        })),
      ),
    }));
    mocks.renameEntryWithReferences.mockImplementation(async (request) => ({
      path: await mocks.renameEntry(
        request.source,
        request.name,
        request.generation,
      ),
      updatedFiles: request.updates.map((item: { path: string }) => item.path),
    }));
    mocks.chooseDocumentExport.mockResolvedValue({
      token: "export-token",
      canceled: false,
    });
    mocks.prepareDocumentExport.mockResolvedValue({
      html: "<html><body>导出</body></html>",
      plainText: "导出",
      warnings: [],
    });
    mocks.saveHTMLExport.mockResolvedValue("/tmp/export.html");
    mocks.savePDFExport.mockResolvedValue("/tmp/export.pdf");
    mocks.cancelDocumentExport.mockResolvedValue(undefined);
    mocks.copyRichDocument.mockResolvedValue(undefined);
    installDefaultTreeMocks();
    mocks.createFile.mockResolvedValue("new.md");
    mocks.createFolder.mockResolvedValue("folder");
    mocks.renameEntry.mockImplementation(async (path: string, name: string) => {
      const parent = path.includes("/")
        ? path.slice(0, path.lastIndexOf("/"))
        : "";
      return parent ? `${parent}/${name}` : name;
    });
    mocks.trashEntry.mockResolvedValue(undefined);
    mocks.openWithDefaultApp.mockResolvedValue(undefined);
    mocks.revealEntry.mockResolvedValue(undefined);
    mocks.revealImage.mockResolvedValue(undefined);
    mocks.popupNativeMenu.mockResolvedValue("");
    mocks.copyText.mockResolvedValue(true);
    mocks.getSettings.mockResolvedValue(defaultSettings());
    mocks.migrateLegacyTheme.mockResolvedValue(defaultSettings());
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
    mocks.acceptSingleFile.mockImplementation(async (path: string) => ({
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
    }));
    mocks.dismissOfferedFile.mockResolvedValue(undefined);
    mocks.readSingleFile.mockResolvedValue("# Single\n");
    mocks.writeSingleFile.mockResolvedValue(undefined);
    mocks.releaseSingleFile.mockResolvedValue(undefined);
    mocks.revealSingleFile.mockResolvedValue(undefined);
    mocks.getWorkspaceTabs.mockResolvedValue({ tabs: [], active: "" });
    mocks.saveWorkspaceTabs.mockResolvedValue(undefined);
    mocks.saveRecovery.mockResolvedValue("0123456789abcdef");
    mocks.deleteRecovery.mockResolvedValue(undefined);
    mocks.discardRecovery.mockResolvedValue(undefined);
    mocks.listRecovery.mockResolvedValue({ items: [], otherFolders: 0 });
    mocks.restoreRecoverySingleFile.mockImplementation(async (id: string) => ({
      path: `/tmp/${id}.md`,
      name: `${id}.md`,
    }));
    mocks.takePendingOpenedEntries.mockImplementation(async () =>
      takePendingOpenEntries(),
    );
    mocks.onOpenFile.mockImplementation((handler: () => void) => {
      appState.openHandler = handler;
      return () => {
        appState.openHandler = null;
      };
    });
    mocks.onWindowFileDrop.mockImplementation(
      (handler: (drop: AssetDrop) => void) => {
        appState.dropHandler = handler;
        return () => {
          appState.dropHandler = null;
        };
      },
    );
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
    mocks.onSaveBeforeClose.mockImplementation(
      (handler: (token: number) => Promise<void>) => {
        appState.closeHandler = handler;
        return () => {
          appState.closeHandler = null;
        };
      },
    );
    mocks.finishClose.mockResolvedValue(undefined);
    mocks.watchWorkspace.mockImplementation(
      (_generation: number, onEvents: typeof appState.watchEvents) => {
        appState.watchEvents = onEvents;
        return {
          ready: Promise.resolve(),
          closed: new Promise<void>(() => {}),
          close: vi.fn(),
        };
      },
    );
    mocks.searchWorkspace.mockImplementation(
      (request: SearchRequest, onLine: (part: SearchPart) => void) => {
        let resolve!: FakeSearchSession["resolve"];
        let reject!: FakeSearchSession["reject"];
        const result = new Promise<{
          files: number;
          matches: number;
          truncated: boolean;
        }>((done, fail) => {
          resolve = done;
          reject = fail;
        });
        appState.searchSessions.push({
          request,
          onLine,
          resolve,
          reject,
          close: vi.fn(),
        });
        return { result, close: appState.searchSessions.at(-1)!.close };
      },
    );

    appState.exposedApp = null;
    appState.host = document.querySelector<HTMLElement>("#app")!;
  });

  afterEach(() => {
    appState.app?.unmount();
    appState.app = null;
    appState.exposedApp = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = "";
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });
}
