import { forceParsing, syntaxTreeAvailable } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";

import { defaultBackgroundSettings } from "./app/background";
import type { AppPlatform } from "./app/platform";
import { searchFingerprint, searchLineFromPart } from "./app/workspace-search";
import type { AssetDrop, RecoveryItem } from "./services/backend";
import type { SearchPart, SearchRequest } from "./services/search";
import type { WorkspaceFileEvent } from "./services/watch";
import { deferred, makeRecoveryItem as recoveryItem } from "./test-fixtures";

const { backendMocks, mocks, headingMocks } = vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  const backendNames = [
    "getAppInfo", "openExternalURL", "checkForUpdates", "pickFolder", "openFolder",
    "openDroppedFolder", "closeWorkspace", "listFiles", "listSnippets", "readFile",
    "writeFile", "onSaveBeforeClose", "finishClose", "listDirectory", "inspectTreeFile",
    "inspectVisibleFile", "readPreviewText", "createFile", "createFolder", "renameEntry",
    "readReferenceSnapshot", "renameEntryWithReferences", "chooseDocumentExport",
    "saveHTMLExport", "savePDFExport", "cancelDocumentExport", "copyRichDocument",
    "trashEntry", "openWithDefaultApp", "revealEntry", "revealImage", "popupNativeMenu",
    "getSettings", "migrateLegacyTheme", "setTheme", "setCodeTheme", "pickBackgroundImage",
    "clearBackgroundImage", "setBackground", "setEditorMode", "setOutlineVisible",
    "setFormatToolbarVisible", "setFonts", "setWritingPreferences", "setShowAllFiles",
    "setHideMarkdownExtension", "setSlashEnabled", "setSettingsAccelerator",
    "setEditAccelerators", "setPastePlainAccelerator", "setSidebarWidth",
    "setExpandedFolders", "removeRecentFolder", "acceptSingleFile", "dismissOfferedFile",
    "readSingleFile", "writeSingleFile", "releaseSingleFile", "revealSingleFile",
    "getWorkspaceTabs", "saveWorkspaceTabs", "saveRecovery", "deleteRecovery",
    "discardRecovery", "listRecovery", "restoreRecoverySingleFile", "onOpenFile",
    "takePendingOpenedEntries", "onWindowFileDrop", "pasteImage", "importImages",
    "readClipboardText", "scanUnusedImages", "trashUnusedImages", "beginOpeningGuard",
    "completeOpeningGuard", "takeInterruptedOpening",
  ] as const;
  type MockFn = ReturnType<typeof vi.fn<(...args: any[]) => any>>;
  const backendMocks = Object.fromEntries(
    backendNames.map((name) => [name, vi.fn()]),
  ) as Record<(typeof backendNames)[number], MockFn>;
  const mocks = {
    ...backendMocks,
    prepareDocumentExport: vi.fn(),
    copyText: vi.fn(),
    watchWorkspace: vi.fn(),
    searchWorkspace: vi.fn(),
  };
  const headingMocks = {
    extract: vi.fn(),
    pending: vi.fn<() => Promise<void> | null>(() => null),
    actualExtract: null as null | typeof import("./editor/headings").extractHeadingsWithStatus,
    actualPending: null as null | typeof import("./editor/headings").pendingHeadingScanner,
  };
  return { backendMocks, mocks, headingMocks };
});

vi.mock("./services/backend", () => backendMocks);
vi.mock("./services/clipboard", () => ({ copyText: mocks.copyText }));
vi.mock("./app/document-export", () => ({
  prepareDocumentExport: mocks.prepareDocumentExport,
  captureExportReadingStyle: () => ({ theme: "light" }),
}));
vi.mock("./services/watch", () => ({ watchWorkspace: mocks.watchWorkspace }));
vi.mock("./services/search", () => ({ searchWorkspace: mocks.searchWorkspace }));
vi.mock("./editor/headings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./editor/headings")>();
  headingMocks.actualExtract = actual.extractHeadingsWithStatus;
  headingMocks.actualPending = actual.pendingHeadingScanner;
  headingMocks.extract.mockImplementation(actual.extractHeadingsWithStatus);
  headingMocks.pending.mockImplementation(actual.pendingHeadingScanner);
  return {
    ...actual,
    extractHeadingsWithStatus: (
      ...args: Parameters<typeof actual.extractHeadingsWithStatus>
    ) => headingMocks.extract(...args),
    pendingHeadingScanner: () => headingMocks.pending(),
  };
});

import App from "./App.vue";

export { deferred, EditorView, headingMocks, mocks, recoveryItem, searchLineFromPart };

function required<T>(value: T | null | undefined, message: string): T {
  if (!value) throw new Error(message);
  return value;
}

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
  resolve: (summary: { files: number; matches: number; truncated: boolean }) => void;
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
    typeof item === "string" ? { path: item, offerId: nextTestOfferId() } : item,
  );
}

export const pendingOpenDrainCalls = (): number => mocks.takePendingOpenedEntries.mock.calls.length;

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

export const folder = (root: string, generation = 1) => ({
  root,
  files: [],
  canceled: false,
  generation,
});

export function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function dispatchKey(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

export function dispatchComposingKey(
  target: EventTarget,
  key: string,
  options: { isComposing?: boolean; keyCode?: number; metaKey?: boolean } = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    metaKey: options.metaKey ?? false,
    isComposing: options.isComposing ?? false,
    bubbles: true,
    cancelable: true,
  });
  if (options.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: options.keyCode });
  }
  target.dispatchEvent(event);
  return event;
}

export const dispatchAppCommand = (detail: string) =>
  window.dispatchEvent(new CustomEvent("nicole:run-command", { detail }));
export async function runAppCommand(detail: string) {
  dispatchAppCommand(detail);
  await settle();
}

export const dispatchEditCommand = (detail: string) =>
  window.dispatchEvent(new CustomEvent("nicole:edit-command", { detail }));
export async function runEditCommand(detail: string) {
  dispatchEditCommand(detail);
  await settle();
}

export const buttons = (label: string): HTMLButtonElement[] =>
  [...appState.host.querySelectorAll<HTMLButtonElement>("button")].filter((item) =>
    item.textContent?.replace(/\s+/g, "").includes(label),
  );
export const button = (label: string): HTMLButtonElement =>
  required(buttons(label)[0], `button ${label} not found`);
export const headerModeButton = (label: string): HTMLButtonElement =>
  required(
    buttons(label).find((item) => item.closest("header")),
    `header mode button ${label} not found`,
  );
export const modeGroupButtons = (): HTMLButtonElement[] => [
  ...appState.host.querySelectorAll<HTMLButtonElement>(
    '[role="group"][aria-label="编辑模式"] button',
  ),
];
export const sidebarButton = (label: string): HTMLButtonElement =>
  required(
    [...appState.host.querySelectorAll<HTMLButtonElement>("aside button")].find(
      (item) =>
        item.textContent?.replace(/\s+/g, "").includes(label) ||
        item.getAttribute("aria-label")?.replace(/\s+/g, "").includes(label),
    ),
    `sidebar button ${label} not found`,
  );

export const editorView = (): EditorView =>
  required(
    EditorView.findFromDOM(
      required(appState.host.querySelector<HTMLElement>(".cm-editor"), "editor not found"),
    ),
    "editor view not found",
  );

export function replaceEditorText(text: string) {
  const view = editorView();
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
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

export function startComposition(): EditorView;
export function startComposition(target: EventTarget): void;
export function startComposition(target?: EventTarget): EditorView | void {
  if (target) {
    target.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    return;
  }
  const view = editorView();
  view.focus();
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  return view;
}

export function endComposition(target?: EventTarget, data?: string) {
  (target ?? editorView().contentDOM).dispatchEvent(
    new CompositionEvent(
      "compositionend",
      data === undefined ? { bubbles: true } : { bubbles: true, data },
    ),
  );
}

export const pressMod = (
  key: string,
  code: string,
  platform: AppPlatform = "macos",
  shift = false,
) =>
  dispatchKey(editorView().contentDOM, key, {
    code,
    shiftKey: shift,
    ctrlKey: platform !== "macos",
    metaKey: platform === "macos",
  });

export function typeDirect(character: string) {
  const view = editorView();
  dispatchKey(view.contentDOM, character, {
    code: character === "[" ? "BracketLeft" : "Digit8",
  });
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

export const slashMenuElement = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="listbox"][aria-label="Slash 命令"]');
export const slashOption = (label: string): HTMLButtonElement | undefined =>
  [...(slashMenuElement()?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])].find(
    (item) => item.textContent?.includes(label),
  );

export const queryPaletteInput = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('[role="combobox"][aria-label^="命令面板"]');
export const paletteInput = (): HTMLInputElement =>
  required(queryPaletteInput(), "command palette input not found");
export const paletteOptions = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
];
export const paletteAnnouncement = (): HTMLParagraphElement =>
  required(
    document.querySelector<HTMLParagraphElement>(
      '[role="dialog"] [role="status"][aria-live="polite"]',
    ),
    "palette announcement region not found",
  );
export const typePalette = (value: string) => setInputValue(paletteInput(), value);
export const paletteOffers = (label: string): boolean =>
  paletteOptions().some((item) => item.textContent?.includes(label));

export async function selectPaletteOption(label: string) {
  required(
    paletteOptions().find((item) => item.textContent?.includes(label)),
    `palette option ${label} not found`,
  ).click();
  await settle();
}

export async function runPaletteCommand(label: string, query = label) {
  pressPaletteShortcut("P");
  await settle();
  typePalette(query);
  await settle();
  await vi.waitFor(() => {
    if (!paletteOffers(label)) throw new Error(`palette option ${label} not found`);
  });
  await selectPaletteOption(label);
}

export const linkImageDialog = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-link-image-editor]");
export const linkImageInput = (label: string): HTMLInputElement =>
  required(
    linkImageDialog()?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`),
    `link image input ${label} not found`,
  );
export const linkImageButton = (label: string): HTMLButtonElement =>
  required(
    [...(linkImageDialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (item) => item.textContent?.trim() === label,
    ),
    `link image button ${label} not found`,
  );
export const typeLinkImageField = (label: string, value: string) =>
  setInputValue(linkImageInput(label), value);

export const pressEnter = (target: EventTarget) => dispatchKey(target, "Enter", { code: "Enter" });
export const pressEscape = (target: EventTarget = window) =>
  dispatchKey(target, "Escape", { code: "Escape" });
export const pressWindowKey = (init: KeyboardEventInit) =>
  dispatchKey(window, init.key ?? "", init);
export const pressAppShortcut = (key: string, shift = false) =>
  dispatchKey(window, key, { metaKey: true, shiftKey: shift });
export const pressPaletteShortcut = (key: string) => pressAppShortcut(key, true);
export const pressSidebarShortcut = () =>
  dispatchKey(window, "s", { ctrlKey: true, metaKey: true });

export async function closePalette() {
  pressEscape();
  await settle();
}

export function clickElementAt(
  element: Element,
  position: number,
  modifiers: MouseEventInit = {},
) {
  vi.spyOn(editorView(), "posAtCoords").mockReturnValue(position);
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

export const clickEditorAt = (position: number, modifiers: MouseEventInit = {}) =>
  clickElementAt(editorView().contentDOM, position, modifiers);

export function clickEditorSequenceAt(position: number, modifiers: MouseEventInit = {}) {
  const view = editorView();
  vi.spyOn(view, "posAtCoords").mockReturnValue(position);
  vi.spyOn(view as any, "posAndSideAtCoords").mockReturnValue({ pos: position, assoc: 1 });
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
  let downPrevented = false;
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"] as const) {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
    element.dispatchEvent(ev);
    if (type === "mousedown") {
      downPrevented = ev.defaultPrevented;
      if (!downPrevented) element.focus();
    }
  }
  await settle();
  return downPrevented;
}

export async function rightClick(target: Element, menuAction?: string) {
  if (menuAction !== undefined) mocks.popupNativeMenu.mockResolvedValueOnce(menuAction);
  target.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
  );
  await settle();
}

export async function renameViaTree(path: string, newName: string) {
  await rightClick(treeRow(path), "rename");
  const input = required(
    appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]'),
    "rename input not found",
  );
  setInputValue(input, newName);
  pressEnter(input);
  await settle();
}

export const appSetupState = (): Record<string, any> =>
  required(
    (appState.app as unknown as { _instance?: { setupState: Record<string, any> } } | null)
      ?._instance,
    "app instance not mounted",
  ).setupState;

export const findPanel = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-find-replace]");
export const findInput = (): HTMLInputElement =>
  required(
    findPanel()?.querySelector<HTMLInputElement>('input[aria-label="查找"]'),
    "find input not found",
  );
export const findReplaceInput = (): HTMLInputElement =>
  required(
    findPanel()?.querySelector<HTMLInputElement>('input[aria-label="替换为"]'),
    "replace input not found",
  );
export const typeFind = (input: HTMLInputElement, value: string) => setInputValue(input, value);
export const findButton = (label: string): HTMLButtonElement =>
  required(
    [...(findPanel()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (item) =>
        item.textContent?.trim() === label || item.getAttribute("aria-label")?.startsWith(label),
    ),
    `find button ${label} not found`,
  );

export const searchInput = (): HTMLInputElement =>
  required(
    appState.host.querySelector<HTMLInputElement>('input[aria-label="搜索工作区"]'),
    "workspace search input not found",
  );
export const typeSearch = (value: string) => setInputValue(searchInput(), value);
export const lastSearch = (): FakeSearchSession =>
  required(appState.searchSessions.at(-1), "workspace search was not started");

export function searchLine(
  path: string,
  line: number,
  text: string,
  column: number,
  matchText: string,
  fullLine = text,
): SearchPart {
  const lineFp = searchFingerprint(fullLine);
  const endCol = column + matchText.length;
  return {
    type: "line",
    path,
    line,
    text,
    lineFingerprint: lineFp,
    matches: [
      {
        column,
        length: matchText.length,
        fingerprint: searchFingerprint(matchText),
        endLine: line,
        endLineFingerprint: lineFp,
        startsAtDocumentStart: false,
        startsAtLineStart: column === 0,
        endsAtDocumentEnd: false,
        endsAtLineEnd: endCol === fullLine.length,
        highlightStart: column,
        highlightEnd: endCol,
      },
    ],
  };
}

export const themeToggle = (where: "sidebar" | "status"): HTMLButtonElement =>
  required(
    appState.host.querySelector<HTMLButtonElement>(`[data-theme-toggle="${where}"]`),
    `${where} theme toggle not found`,
  );
export const outlineToggle = (): HTMLButtonElement | null =>
  appState.host.querySelector<HTMLButtonElement>('button[aria-label^="显示或隐藏大纲"]');
export const outlinePanel = (): HTMLElement | null =>
  appState.host.querySelector<HTMLElement>("[data-outline-panel]");
export const outlineHeadingButtons = (): HTMLButtonElement[] => [
  ...appState.host.querySelectorAll<HTMLButtonElement>("[data-outline-heading]"),
];
export const outlineHeadingTexts = (): string[] =>
  outlineHeadingButtons().map((item) => item.textContent?.trim() ?? "");

export function startDeadKeyComposition(view: EditorView) {
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  view.contentDOM.dispatchEvent(
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: "x",
    }),
  );
}

export const sidebarToggle = (which: "show" | "hide"): HTMLButtonElement =>
  required(
    appState.host.querySelector<HTMLButtonElement>(
      which === "show" ? "[data-sidebar-toggle]" : "[data-sidebar-hide]",
    ),
    `${which} sidebar toggle not found`,
  );
export const treeRow = (path: string): HTMLElement =>
  required(
    appState.host.querySelector<HTMLElement>(`[data-tree-path="${path}"]`),
    `tree row ${path} not found`,
  );
export const recentOpenButton = (): HTMLButtonElement =>
  required(
    appState.host.querySelector<HTMLButtonElement>('[data-recent-item] button[aria-label^="打开 "]'),
    "recent folder open button not found",
  );

export async function resizeTo(width: number) {
  window.innerWidth = width;
  window.dispatchEvent(new Event("resize"));
  await settle();
}

export async function withViewportWidth<T>(width: number, run: () => Promise<T>): Promise<T> {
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

export function prepareFolderSwitch(nextRoot = "/second", generation = 2) {
  mocks.pickFolder.mockResolvedValue({ path: nextRoot, canceled: false });
  mocks.openFolder.mockResolvedValue(folder(nextRoot, generation));
}

export async function triggerFolderSwitch(
  nextRoot = "/second",
  confirmLabel?: string,
  generation = 2,
) {
  prepareFolderSwitch(nextRoot, generation);
  sidebarButton("切换文件夹").click();
  await settle();
  if (confirmLabel) {
    dialogButton(confirmLabel).click();
    await settle();
  }
}

function installDefaultTreeMocks() {
  mocks.listDirectory.mockImplementation(async (path: string) => ({
    path,
    entries: path === "." ? appState.tree : [],
  }));
  mocks.inspectTreeFile.mockImplementation(async (path: string) => {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    const listing = await mocks.listDirectory(parent);
    const found = listing.entries.find(
      (candidate: { path: string; isDir: boolean }) => candidate.path === path && !candidate.isDir,
    );
    if (!found) throw new Error(`lstat ${path}: no such file or directory`);
    return {
      path: found.path,
      name: found.name,
      size: found.size,
      isMarkdown: found.isMarkdown,
      previewKind: found.previewKind ?? "",
      openPolicy: found.openPolicy ?? "direct",
    };
  });
  mocks.inspectVisibleFile.mockImplementation(async (path: string, gen: number) =>
    mocks.inspectTreeFile(path, gen),
  );
  mocks.readPreviewText.mockResolvedValue({
    status: "ok",
    size: 0,
    openPolicy: "direct",
    content: "",
  });
}

export function mockDirectoryTree(
  dirs: Record<string, ReturnType<typeof entry>[]>,
  files?: Record<string, string>,
) {
  appState.tree = dirs["."] ?? [];
  mocks.listDirectory.mockImplementation(async (path: string) => ({
    path,
    entries: path === "." ? appState.tree : (dirs[path] ?? []),
  }));
  if (files) {
    mocks.listFiles.mockResolvedValue(Object.keys(files));
    mocks.readFile.mockImplementation(async (path: string) => files[path] ?? "");
  }
}

export async function openFile(name = "a.md", text = "# A\n") {
  appState.tree = [entry(name, name)];
  installDefaultTreeMocks();
  appState.openFileText = text;
  mocks.readFile.mockResolvedValue(text);
  await openFolder();
  treeRow(name).click();
  await settle();
}

export const defaultSettings = (overrides: Record<string, unknown> = {}) => ({
  theme: "system",
  codeTheme: "default",
  sidebarWidth: 240,
  recentFolders: [] as string[],
  expandedFolders: {} as Record<string, string[]>,
  ...overrides,
});

async function resetMountedApp(settleFirst = false) {
  if (appState.app) {
    if (settleFirst) await settle();
    appState.app.unmount();
    appState.app = null;
  }
  appState.exposedApp = null;
}

export async function mountApp() {
  await resetMountedApp();
  appState.app = createApp(App);
  appState.app.mount(appState.host);
  await settle();
}

export async function mountAppWithApi() {
  await resetMountedApp(true);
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

export async function mountWithSettings(overrides: Record<string, unknown> = {}) {
  mocks.getSettings.mockResolvedValue(defaultSettings(overrides));
  await mountApp();
}

export async function mountWithRecovery(items: RecoveryItem[], otherFolders = 0) {
  mocks.getSettings.mockResolvedValue(defaultSettings({ recentFolders: ["/notes"] }));
  mocks.openFolder.mockResolvedValue(folder("/notes"));
  mocks.listRecovery.mockResolvedValue({ items, otherFolders });
  await mountApp();
}

export async function setupWorkspace(files: Record<string, string>, root = "/notes") {
  appState.tree = Object.keys(files).map((path) => entry(path.split("/").at(-1)!, path));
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

export async function openConfirmedSingleFile(path = "/tmp/single.md", offerId?: string) {
  await openPath(path, offerId);
  dialogButton("只打开这个文件").click();
  await settle();
}

export const tabElements = (): HTMLElement[] => [
  ...appState.host.querySelectorAll<HTMLElement>('[role="tab"]'),
];
export const tabNamed = (name: string): HTMLElement =>
  required(
    tabElements().find((tab) => tab.textContent?.replace(/\s+/g, "").includes(name)),
    `tab ${name} not found`,
  );
export const settingsTabs = (): HTMLElement[] =>
  tabElements().filter((tab) => (tab.textContent ?? "").replace(/\s+/g, "").startsWith("设置"));
export const settingsView = (): HTMLElement | null =>
  appState.host.querySelector<HTMLElement>("[data-settings-view]");

export async function openSettingsFromShortcut() {
  pressAppShortcut(",");
  await settle();
}

export async function closeSettingsTab() {
  settingsTabs()[0]!.querySelector<HTMLButtonElement>('button[aria-label^="关闭"]')!.click();
  await settle();
}

export const settingsCheckbox = (group: string, index: number): HTMLInputElement =>
  required(
    appState.host.querySelectorAll<HTMLInputElement>(
      `[data-settings-group="${group}"] input[type=checkbox]`,
    )[index],
    `settings checkbox ${group}[${index}] not found`,
  );
export const settingsFontInput = (name: "ui" | "reading" | "code"): HTMLInputElement =>
  required(
    appState.host.querySelector<HTMLInputElement>(`#settings-${name}-font`),
    `${name} font input not found`,
  );
export const typeSettingsFont = (name: "ui" | "reading" | "code", value: string) =>
  setInputValue(settingsFontInput(name), value);

export async function closeTabNamed(name: string): Promise<void> {
  const tab = tabNamed(name);
  const close = tab.querySelector<HTMLButtonElement>("button:not([role])");
  if (close) close.click();
  else tab.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
  await settle();
}

export const dialog = (): HTMLElement | null => document.querySelector('[role="dialog"]');
export const dialogButton = (label: string): HTMLButtonElement =>
  required(
    [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (item) => item.textContent?.trim() === label,
    ),
    `dialog button ${label} not found`,
  );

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
    Object.assign(appState, {
      tree: [],
      pendingFiles: [],
      openedOfferSequence: 0,
      openFileText: "",
      watchEvents: null,
      dropHandler: null,
      closeHandler: null,
      openHandler: null,
      searchSessions: [],
      exposedApp: null,
      host: document.querySelector<HTMLElement>("#app")!,
    });

    vi.clearAllMocks();
    if (headingMocks.actualExtract) {
      headingMocks.extract.mockReset().mockImplementation(headingMocks.actualExtract);
    }
    if (headingMocks.actualPending) {
      headingMocks.pending.mockReset().mockImplementation(headingMocks.actualPending);
    }
    for (const fn of Object.values(backendMocks)) fn.mockResolvedValue(undefined);
    mocks.getAppInfo.mockResolvedValue({
      version: "0.0.1",
      os: "darwin",
      arch: "arm64",
      goVersion: "go1.27",
      homeDir: "/Users/tester",
    });
    mocks.pickFolder.mockResolvedValue({ path: "/notes", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/notes"));
    mocks.openDroppedFolder.mockResolvedValue(folder("/dropped"));
    mocks.readFile.mockImplementation(async () => appState.openFileText);
    mocks.listFiles.mockResolvedValue([]);
    mocks.listSnippets.mockResolvedValue({ snippets: [], warnings: [] });
    mocks.readReferenceSnapshot.mockImplementation(async () => ({
      files: await Promise.all(
        (await mocks.listFiles()).map(async (path: string) => ({
          path,
          content: await mocks.readFile(path),
        })),
      ),
    }));
    mocks.renameEntryWithReferences.mockImplementation(async (request) => ({
      path: await mocks.renameEntry(request.source, request.name, request.generation),
      updatedFiles: request.updates.map((item: { path: string }) => item.path),
    }));
    mocks.chooseDocumentExport.mockResolvedValue({ token: "export-token", canceled: false });
    mocks.prepareDocumentExport.mockResolvedValue({
      html: "<html><body>导出</body></html>",
      plainText: "导出",
      warnings: [],
    });
    mocks.saveHTMLExport.mockResolvedValue("/tmp/export.html");
    mocks.savePDFExport.mockResolvedValue("/tmp/export.pdf");
    installDefaultTreeMocks();
    mocks.createFile.mockResolvedValue("new.md");
    mocks.createFolder.mockResolvedValue("folder");
    mocks.renameEntry.mockImplementation(async (path: string, name: string) => {
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      return parent ? `${parent}/${name}` : name;
    });
    mocks.popupNativeMenu.mockResolvedValue("");
    mocks.copyText.mockResolvedValue(true);
    mocks.getSettings.mockResolvedValue(defaultSettings());
    mocks.migrateLegacyTheme.mockResolvedValue(defaultSettings());
    mocks.pickBackgroundImage.mockResolvedValue({
      canceled: true,
      background: defaultBackgroundSettings(),
    });
    mocks.clearBackgroundImage.mockResolvedValue(defaultBackgroundSettings());
    mocks.acceptSingleFile.mockImplementation(async (path: string) => ({
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
    }));
    mocks.readSingleFile.mockResolvedValue("# Single\n");
    mocks.getWorkspaceTabs.mockResolvedValue({ tabs: [], active: "" });
    mocks.saveRecovery.mockResolvedValue("0123456789abcdef");
    mocks.listRecovery.mockResolvedValue({ items: [], otherFolders: 0 });
    mocks.restoreRecoverySingleFile.mockImplementation(async (id: string) => ({
      path: `/tmp/${id}.md`,
      name: `${id}.md`,
    }));
    mocks.takePendingOpenedEntries.mockImplementation(async () => takePendingOpenEntries());
    const bindListener = <K extends "openHandler" | "dropHandler" | "closeHandler">(key: K) =>
      (handler: (typeof appState)[K]) => {
        appState[key] = handler;
        return () => {
          appState[key] = null;
        };
      };
    mocks.onOpenFile.mockImplementation(bindListener("openHandler"));
    mocks.onWindowFileDrop.mockImplementation(bindListener("dropHandler"));
    mocks.onSaveBeforeClose.mockImplementation(bindListener("closeHandler"));
    mocks.pasteImage.mockResolvedValue([]);
    mocks.importImages.mockResolvedValue([]);
    mocks.readClipboardText.mockResolvedValue("");
    mocks.scanUnusedImages.mockResolvedValue({ unused: [], totalAssets: 0, scannedMarkdown: 0 });
    mocks.trashUnusedImages.mockResolvedValue({ trashed: [], failed: [] });
    mocks.beginOpeningGuard.mockResolvedValue(1);
    mocks.takeInterruptedOpening.mockResolvedValue(null);
    mocks.watchWorkspace.mockImplementation(
      (_generation: number, onEvents: typeof appState.watchEvents) => {
        appState.watchEvents = onEvents;
        return { ready: Promise.resolve(), closed: new Promise<void>(() => {}), close: vi.fn() };
      },
    );
    mocks.searchWorkspace.mockImplementation(
      (request: SearchRequest, onLine: (part: SearchPart) => void) => {
        const gate = deferred<{ files: number; matches: number; truncated: boolean }>();
        const close = vi.fn();
        appState.searchSessions.push({
          request,
          onLine,
          resolve: gate.resolve,
          reject: gate.reject,
          close,
        });
        return { result: gate.promise, close };
      },
    );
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
