<script lang="ts">
import { defineAsyncComponent } from "vue";

const SettingsView = defineAsyncComponent(() => import("./components/SettingsView.vue"));
const ComparisonPane = defineAsyncComponent(() => import("./components/ComparisonPane.vue"));
const FormatToolbar = defineAsyncComponent(() => import("./components/FormatToolbar.vue"));
const Outline = defineAsyncComponent(() => import("./components/Outline.vue"));
</script>

<script setup lang="ts">
import { isolateHistory } from "@codemirror/commands";
import { EditorSelection, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, watchEffect, type Component, type Ref, type ShallowRef } from "vue";
import { normalizeRecentFiles, rememberRecentFilePath, type CommandPaletteMode } from "./app/command-palette";
import { buildContextMenu } from "./app/context-menu";
import { targetDirectoryForSelection, type TreeNode, type TreeSelection } from "./app/file-tree";
import { errorText } from "./app/format";
import type { FrontmatterDraft } from "./app/frontmatter";
import { normalizeLineEndings } from "./app/line-endings";
import { classifyLinkDestination, findHeadingByFragment } from "./app/link-navigation";
import { OUTLINE_PANEL_WIDTH, outlinePlacement } from "./app/outline";
import {
  RenameCanceledError, absoluteBaseName, absoluteParent, containsRelativePath, displayPath, hasExcludedWorkspaceEntrySegment,
  hasHiddenParentDirectory, hasIgnoredParentDirectory, hasNodeModulesParentDirectory, isInFolder, isVisibleMarkdownWorkspacePath,
  joinWorkspacePath, relativeParent, relativePath, remapNestedPath, sameFilePath,
} from "./app/paths";
import { appPlatform, trashLabel, type AppPlatform } from "./app/platform";
import { fileDisplayName } from "./app/settings-display";
import { BANNER_ACTION_LABELS, folderOpenFailureMessage, saveStatusPresentation, selectBanner, type Banner } from "./app/status";
import {
  applyMarkdownContent, applyPreviewMeta, distinguishingSuffixes, insertionIndex, isDirty, isDocumentTab, isEditableTab,
  mapSnapshotForReplacement, normalizeOpenPolicy, normalizeSnapshotSelection, referenceUpdatedSnapshot, reorderTabs,
  tabBadge, tabCloseProblems, tabTooltip, type DocumentTabModel, type PreviewKind, type SettingsTabModel, type TabModel,
} from "./app/tabs";
import { RECOVERY_OPERATION_TIMEOUT_MS, useCrashRecovery } from "./app/use-crash-recovery";
import { useGlobalShortcuts } from "./app/use-global-shortcuts";
import { useOpeningGuard, type OpeningGuardHandle } from "./app/use-opening-guard";
import { usePopoversAndFocus } from "./app/use-popovers-and-focus";
import { useSettingsStore } from "./app/use-settings-store";
import { useTabSaving } from "./app/use-tab-saving";
import { useWorkspaceNavigation, type WorkspaceActivation, type WorkspaceOpenRequest, type WorkspaceState } from "./app/use-workspace-navigation";
import { classifyWatchEvents } from "./app/watch-events";
import { locateSearchMatch, type SearchOpenTarget } from "./app/workspace-search";
import { compileReadingCSS, writingDocumentStatistics, writingStatistics, writingStatisticsForSelection, type WritingDocumentStatistics } from "./app/writing-preferences";
import { EMPTY_FORMAT_TOOLBAR_STATE, formatToolbarStateFor, type FormatToolbarState } from "./commands/format";
import { setCommandKeybindings, validatedKeybindings } from "./commands/keybinding-settings";
import { commandRegistry, getCommand, nativeAccelerator, slashCommands as slashCommandList } from "./commands/registry";
import { readRecentCommandIds, rememberRecentCommandId } from "./commands/search";
import { createSnippetCommands } from "./commands/snippets";
import type { CommandContext, CommandDefinition } from "./commands/types";
import AppDialog from "./components/AppDialog.vue";
import AppSidebar, { DEFAULT_SIDEBAR_WIDTH, clampSidebarWidth } from "./components/AppSidebar.vue";
import CommandPalette from "./components/CommandPalette.vue";
import type { ComparisonDocument } from "./components/ComparisonPane.vue";
import EmptyState from "./components/EmptyState.vue";
import FindReplacePanel from "./components/FindReplacePanel.vue";
import type { ImageBackdrop } from "./components/ImagePreview.vue";
import LinkImageEditor from "./components/LinkImageEditor.vue";
import NoFilePlaceholder from "./components/NoFilePlaceholder.vue";
import RecoveryDialog from "./components/RecoveryDialog.vue";
import type { SettingsCategoryId } from "./components/SettingsView.vue";
import SlashMenu from "./components/SlashMenu.vue";
import StatusBar from "./components/StatusBar.vue";
import TopBar, { type TopBarTab } from "./components/TopBar.vue";
import {
  createEditor, type EditorHandle, type EditorMode, type EditorRestoreState, type FindReplaceController,
  type FindReplaceOptions, type LinkImageEditorSession, type LinkImageFieldValues, type SavedSelection, type TableEditorSession,
} from "./editor";
import { isTaskCheckboxFocused } from "./editor/checkbox-focus";
import { EMPTY_FIND_OPTIONS } from "./editor/find";
import { extractHeadingsWithStatus, pendingHeadingScanner, type DocumentHeading, type HeadingExtraction } from "./editor/headings";
import { flashJumpLine } from "./editor/jump-highlight";
import { assessDocumentSize } from "./editor/large-document";
import { createSlashMenu, type SlashMenuController, type SlashMenuSnapshot } from "./editor/slash";
import { createImageInsertion } from "./image-insertion";
import { resolveImageUrl, resolveLocalImagePath, workspaceImageUrl } from "./image-url";
import {
  acceptSingleFile, cancelDocumentExport, checkForUpdates as checkForUpdatesInGo, chooseDocumentExport, closeWorkspace as closeWorkspaceInGo,
  copyRichDocument, dismissOfferedFile, finishClose, getAppInfo, getWorkspaceTabs, inspectTreeFile, inspectVisibleFile, listDirectory,
  listFiles, listSnippets, onOpenFile, onSaveBeforeClose, onWindowFileDrop, openDroppedFolder as openDroppedFolderInGo, openExternalURL,
  openFolder as openFolderAtPath, openWithDefaultApp, pickFolder, popupNativeMenu, readClipboardText, readFile, readReferenceSnapshot,
  readSingleFile, releaseSingleFile, removeRecentFolder, renameEntryWithReferences, revealEntry, revealImage, revealSingleFile,
  saveHTMLExport, savePDFExport, saveWorkspaceTabs as saveTabsForRoot, scanUnusedImages, setEditAccelerators, setExpandedFolders,
  setPastePlainAccelerator, setSettingsAccelerator, setSidebarWidth, takeInterruptedOpening, takePendingOpenedEntries, trashEntry,
  trashUnusedImages, type AppInfo, type AssetDrop, type OpeningRecord, type StoredTab, type UnusedImagesReport,
} from "./services/backend";
import { copyText } from "./services/clipboard";
import { watchWorkspace, type WorkspaceFileEvent, type WorkspaceWatcher } from "./services/watch";

const NOTICE_DURATION_MS = 3000, NOTICE_DETAIL_DURATION_MS = 8000, PERSIST_TABS_DELAY_MS = 400;
const LARGE_DOCUMENT_EDIT_DEBOUNCE_MS = 120, TRASH_COUNT_ENTRY_LIMIT = 1000;
const MISSING_FOLDER_ERROR = "workspace: folder does not exist";
const CANCEL_DIALOG_ACTION = { label: "取消", value: "cancel", autofocus: true } as const;
const NON_TEXT_INPUT_TYPES = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "file"]);
const BANNER_TONE_CLASSES: Record<Banner["tone"], string> = {
  danger: "border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]",
  warning: "border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]",
  info: "border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info-fg)]",
};

interface Notice { text: string; tone: "success" | "danger" | "muted"; detail?: string; kind?: "folder-open-failure" }
interface ClosedTab { kind: "markdown" | "preview"; path: string; name: string }
interface PaletteSession {
  id: number; mode: CommandPaletteMode; tabId: number | null; doc: Text | null; selection: SavedSelection | null;
  headings: DocumentHeading[]; headingsLoaded: boolean; headingsTruncated: boolean; recentFiles: string[]; recentCommandIds: string[];
}
interface LinkImageEditorState {
  id: number; session: LinkImageEditorSession; initialFields: readonly LinkImageFieldValues[]; fieldRevision: number;
}
interface UnusedImagesState {
  generation: number; loading: boolean; trashing: boolean; error: string | null; report: UnusedImagesReport | null;
}
interface RenameAccumulator {
  remappedPreviewIds: Set<number>; promotedMarkdownIds: Set<number>; closedTabIds: Set<number>;
  selfRenamedPreviewEvents: Map<number, Set<WorkspaceFileEvent>>;
  demotedPreviewTargets: Map<number, { target: DocumentTabModel; wasActive: boolean }>;
  mergedPreviewTargets: Map<number, { target: DocumentTabModel; replacedActive: boolean }>;
  mergedMarkdownTargets: Map<number, { target: DocumentTabModel; replacedActive: boolean }>;
}

const editorHost = ref<HTMLElement | null>(null), outlineAside = ref<HTMLElement | null>(null);
const sidebar = ref<InstanceType<typeof AppSidebar> | null>(null), emptyState = ref<InstanceType<typeof EmptyState> | null>(null);
const settingsView = ref<InstanceType<typeof SettingsView> | null>(null), topBar = ref<InstanceType<typeof TopBar> | null>(null);
const palette = ref<InstanceType<typeof CommandPalette> | null>(null), outlinePanel = ref<InstanceType<typeof Outline> | null>(null);
const formatToolbar = ref<InstanceType<typeof FormatToolbar> | null>(null), linkImageEditorPanel = ref<InstanceType<typeof LinkImageEditor> | null>(null);
const filePreviewRef = ref<{ focusPreview: () => void } | null>(null);
const frontmatterDialogComponent: ShallowRef<Component | null> = shallowRef(null);
const tableDialogComponent: ShallowRef<Component | null> = shallowRef(null);
const unusedImagesDialogComponent: ShallowRef<Component | null> = shallowRef(null);
const settingsCategory = ref<SettingsCategoryId>("appearance"), appInfo = ref<AppInfo | null>(null);
const workspace = ref<WorkspaceState | null>(null), activeTabId = ref<number | null>(null);
const tabs = ref<TabModel[]>([]);
const closedTabs = ref<ClosedTab[]>([]);
const notice = ref<Notice | null>(null), comparisonOpen = ref(false), comparisonTabId = ref<number | null>(null);
const frontmatterSession = shallowRef<{ tabId: number; view: EditorView; doc: Text; draft: FrontmatterDraft } | null>(null);
const tableDialogState = shallowRef<{ id: number; tabId: number; session: TableEditorSession } | null>(null);
const exportJob = shallowRef<{ controller: AbortController; token: string; current: () => boolean } | null>(null);
const referenceRenamePhase = ref<"preparing" | "confirming" | "writing" | null>(null);
const referenceRenameEvents: WorkspaceFileEvent[] = [];
const linkCompletionFiles = shallowRef<readonly string[]>([]);
const sidebarWidth = ref(DEFAULT_SIDEBAR_WIDTH), recentFolders = ref<string[]>([]), missingRecent = ref<string[]>([]);
const missingLastFolder = ref<string | null>(null), workspaceClosed = ref(false), dropActive = ref(false);
const expandedByRoot = ref<Record<string, string[]>>({}), recentFilesByRoot = ref<Record<string, string[]>>({});
const paletteSession = shallowRef<PaletteSession | null>(null), viewportWidth = ref(window.innerWidth);
const isWide = computed(() => viewportWidth.value >= 960), isCompactTopBar = computed(() => viewportWidth.value < 760);
const formatToolbarState = shallowRef<FormatToolbarState>(EMPTY_FORMAT_TOOLBAR_STATE);
const editorComposing = ref(false), editorRevision = ref(0), shortcutRevision = ref(0), shortcutRecording = ref(false);
const openingGuard = useOpeningGuard(), imageBackdrop = ref<ImageBackdrop>("checker"), previewWordWrap = ref(false);
const unusedImagesDialog = ref<UnusedImagesState | null>(null);
const statistics = ref<ReturnType<typeof writingStatistics> | null>(null);
const findController = shallowRef<FindReplaceController | null>(null), slashState = shallowRef<SlashMenuSnapshot>(null);
const linkImageEditor = shallowRef<LinkImageEditorState | null>(null);
const workspaceSnippetCommands = shallowRef<readonly CommandDefinition[]>([]);
const workspaceSnippetCommandsLoading = ref(false), pendingWorkspaceSearchFocus = ref(false);

let pendingSettingsFocus = false, loadingUnusedImagesDialog = false, comparisonNavigationSequence = 0;
let nextTableDialogId = 1, tableDialogOpenSequence = 0, pendingTableDialogTabId: number | null = null;
let referenceRenameBarrier: Promise<void> | null = null, linkCompletionSequence = 0, dragDepth = 0;
let pendingOutlineFocus: { tabId: number } | null = null, lastActiveDocumentId: number | null = null;
let folderOperation: Promise<boolean> | null = null, editor: EditorHandle | null = null;
let slashMenu: SlashMenuController | null = null, mountedEditorTabId: number | null = null;
let mountedEditorForceSource = false, pendingPostCompositionModeSync = false;
let largeDocumentTimer: ReturnType<typeof setTimeout> | null = null, largeDocumentDirtyTabId: number | null = null;
const postCompositionModeSyncKey = {};
let interruptedOpening: OpeningRecord | null = null, pendingPreviewFocusTabId: number | null = null;
let cachedDocumentStats: { text: string; base: WritingDocumentStatistics } | null = null;
let statisticsTimer: ReturnType<typeof setTimeout> | null = null, noticeTimer: ReturnType<typeof setTimeout> | null = null;
let lastKeybindings = "", frontmatterOpenSequence = 0, nextPaletteSessionId = 0;
let findOptions: FindReplaceOptions = { ...EMPTY_FIND_OPTIONS }, mountSequence = 0, nextTabId = 1;
let lastWorkspaceActivePath: string | null = null, nextLinkImageEditorID = 1, linkImageEditorRevision = 0;
let snippetLoadSequence = 0, linkImageComposingElement: HTMLInputElement | null = null;
let applyingExternal = false, restoringTabs = false, appReady = false, pendingOpenSignal = false;
const openingTabs = new Map<string, Promise<boolean>>(), openingSingleRequests = new Map<string, number[]>();
const openingRequests = new Map<string, WorkspaceOpenRequest[]>(), externalReadSequence = new Map<number, number>();
const pendingPreviewLinkRequests = new Map<string, { isCurrent: () => boolean; dialogCurrent: (() => boolean) | null }[]>();
const pendingPreviewLinkTasks = new Map<string, Promise<boolean>>();
let recentSelfRename: { oldPath: string; newPath: string; at: number } | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null, watcher: WorkspaceWatcher | null = null;
let offSaveBeforeClose: (() => void) | null = null, offOpenFile: (() => void) | null = null, offFileDrop: (() => void) | null = null;
let openedFilesQueue: Promise<void> = Promise.resolve();

setCommandKeybindings({}, () => { void shortcutRevision.value; });
const ensureDialogComponent = async (slot: ShallowRef<Component | null>, loader: () => Promise<{ default: Component }>): Promise<Component> =>
  (slot.value ??= markRaw((await loader()).default));
async function runAfterReferenceRename<T>(op: () => Promise<T>): Promise<T> {
  while (referenceRenameBarrier !== null) await referenceRenameBarrier;
  return op();
}
async function refreshLinkCompletionFiles() {
  const owner = workspace.value, seq = ++linkCompletionSequence;
  if (!owner) { linkCompletionFiles.value = []; return; }
  try {
    const files = await listFiles();
    if (seq === linkCompletionSequence && workspace.value?.root === owner.root && workspace.value?.generation === owner.generation) linkCompletionFiles.value = files;
  } catch { if (seq === linkCompletionSequence) linkCompletionFiles.value = []; }
}
watch(() => [workspace.value?.root, workspace.value?.generation] as const, () => { linkCompletionFiles.value = []; void refreshLinkCompletionFiles(); });
const clearLargeDocumentTimer = () => { if (largeDocumentTimer !== null) { clearTimeout(largeDocumentTimer); largeDocumentTimer = null; } };

const settings = useSettingsStore({
  onStartupSettings(loaded) {
    sidebarWidth.value = clampSidebarWidth(loaded.sidebarWidth || DEFAULT_SIDEBAR_WIDTH);
    recentFolders.value = [...loaded.recentFolders].slice(0, 10);
    expandedByRoot.value = { ...loaded.expandedFolders };
    workspaceClosed.value = loaded.workspaceClosed === true;
  },
  onModeApplied() {
    if (isEditorActivelyComposing()) pendingPostCompositionModeSync = true;
    else applyActiveEditorMode(effectiveEditorMode.value);
  },
  onSlashDisabledForActiveMode: () => slashMenu?.close(),
  onFormatToolbarShown: () => refreshFormatToolbarState(),
  onError: (message, detail) => showNotice(message, "danger", undefined, detail),
});
const {
  theme, codeTheme, background, backgroundImageUrl, backgroundStyle, backgroundBusy, isDark, mode,
  outlineVisible, formatToolbarVisible, showAllFiles, hideMarkdownExtension, effectiveHideMarkdownExtension,
  uiFont, readingFont, codeFont, slashEnabled, writingPreference, chooseTheme, chooseCodeTheme, toggleTheme,
  pickBackgroundImage, clearBackgroundImage, updateBackgroundDisplay, setOutlineVisiblePreference,
  setFormatToolbarVisible, setShowAllFilesPreference, setHideMarkdownExtensionPreference,
  setSlashEnabledPreference, setFontPreference, updateWritingPreference,
} = settings;

function setMode(next: EditorMode) {
  if (isForceSource.value) {
    if (next !== "source") showNotice("文档过大或包含超长单行，已强制使用源码模式", "muted", NOTICE_DURATION_MS);
  } else settings.setMode(next);
  editor?.focus();
}

const FilePreview = defineAsyncComponent({
  loader: () => import("./components/FilePreview.vue"),
  onError(_error, _retry, fail) { openingGuard.cancelCurrent(); fail(); },
});
const closeUnusedImagesDialog = () => { if (!unusedImagesDialog.value?.trashing) unusedImagesDialog.value = null; };

async function cleanupUnusedImages() {
  const current = workspace.value;
  if (!current || isAnyModalBlocking({ includeDocumentDialog: true })) return;
  if (unusedImagesDialogComponent.value === null) {
    if (loadingUnusedImagesDialog) return;
    loadingUnusedImagesDialog = true;
    try { await ensureDialogComponent(unusedImagesDialogComponent, () => import("./components/UnusedImagesDialog.vue")); }
    catch (error) { showNotice(`无法打开清理未引用图片：${errorText(error)}`, "danger"); return; }
    finally { loadingUnusedImagesDialog = false; }
    if (workspace.value?.generation !== current.generation || isAnyModalBlocking({ includeDocumentDialog: true })) return;
  }
  closePopovers({ linkImage: true, slash: true, modeMenu: true, formatToolbar: true, outline: "focus-toggle", palette: true });
  const { generation, root } = current;
  unusedImagesDialog.value = { generation, loading: true, trashing: false, error: null, report: null };
  const overrides: Record<string, string> = {};
  let collisionIndex = 0;
  const recordOverride = (relPath: string, text: string) => {
    overrides[Object.hasOwn(overrides, relPath) ? `single:${++collisionIndex}:${relPath}` : relPath] = text;
  };
  for (const tab of tabs.value) {
    if (!isEditableTab(tab) || (!isDirty(tab) && tab.externalState === "none")) continue;
    if (tab.kind === "workspace" && tab.generation === generation) {
      recordOverride(tab.path.replace(/\\/g, "/").replace(/^\/+/, ""), tab.text);
    } else if (tab.kind === "single" && tab.path && isInFolder(root, tab.path)) {
      const parts: string[] = [];
      let escaped = false;
      for (const seg of relativePath(root, tab.path).split("/")) {
        if (!seg || seg === ".") continue;
        if (seg === "..") { if (!parts.length) { escaped = true; break; } parts.pop(); } else parts.push(seg);
      }
      if (!escaped && parts.length) recordOverride(parts.join("/"), tab.text);
    }
  }
  try {
    const report = await scanUnusedImages(generation, overrides);
    if (unusedImagesDialog.value?.generation === generation && workspace.value?.generation === generation) {
      unusedImagesDialog.value = { generation, loading: false, trashing: false, error: null, report };
    }
  } catch (error) {
    if (unusedImagesDialog.value?.generation === generation) {
      unusedImagesDialog.value = { generation, loading: false, trashing: false, error: `扫描未引用图片失败：${errorText(error)}`, report: null };
    }
  }
}

async function confirmTrashUnusedImages(paths: string[]) {
  const state = unusedImagesDialog.value;
  if (!state || state.trashing || !paths.length || workspace.value?.generation !== state.generation) return;
  unusedImagesDialog.value = { ...state, trashing: true, error: null };
  try {
    const result = await trashUnusedImages(paths, state.generation);
    for (const itemPath of result.trashed) await sidebar.value?.removePath(itemPath);
    const trashedSet = new Set(result.trashed);
    if (trashedSet.size) {
      const previewIds = tabs.value.filter((t): t is DocumentTabModel => t.kind === "preview" && trashedSet.has(t.path)).map((t) => t.id);
      if (previewIds.length) { await closeTabsById(previewIds, { record: false }); schedulePersistTabs(); }
      if (treeSelection.value && !treeSelection.value.isDir && trashedSet.has(treeSelection.value.path)) treeSelection.value = null;
      if (treeSelection.value === null) {
        const fallback = activeWorkspaceTabSelection();
        if (fallback && !trashedSet.has(fallback.path)) treeSelection.value = fallback;
      }
    }
    if (!result.failed.length) {
      unusedImagesDialog.value = null;
      if (result.trashed.length) showNotice(`已将 ${result.trashed.length} 张未引用图片${trashLabel(platform.value)}`, "muted");
      return;
    }
    const first = result.failed[0]!;
    const error = result.trashed.length
      ? `已移走 ${result.trashed.length} 张，另有 ${result.failed.length} 张失败（${first.path}：${first.error}）`
      : `${trashLabel(platform.value)}失败（${first.path}：${first.error}）`;
    if (unusedImagesDialog.value?.generation === state.generation) {
      unusedImagesDialog.value = {
        ...state, trashing: false, error,
        report: state.report ? { ...state.report, unused: state.report.unused.filter((i) => !trashedSet.has(i.path)) } : null,
      };
    }
  } catch (error) {
    if (unusedImagesDialog.value?.generation === state.generation) {
      unusedImagesDialog.value = { ...state, trashing: false, error: `${trashLabel(platform.value)}失败：${errorText(error)}` };
    }
  }
}

async function pastePlainTextIntoInput(field: HTMLInputElement | HTMLTextAreaElement) {
  if (field.readOnly || field.disabled) return;
  try {
    const text = await readClipboardText();
    if (!text || document.activeElement !== field) return;
    const norm = text.replace(/\r\n?/g, "\n"), start = field.selectionStart ?? field.value.length, end = field.selectionEnd ?? start;
    if (typeof field.setRangeText === "function") field.setRangeText(norm, start, end, "end");
    else field.value = field.value.slice(0, start) + norm + field.value.slice(end);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  } catch { showNotice("无法读取剪贴板文字", "danger"); }
}
async function pastePlainText() {
  const target = editor;
  if (!target || target.view.state.readOnly || target.view.compositionStarted || target.view.composing || isAnyModalBlocking({ includeDocumentDialog: true })) return;
  try {
    const text = await readClipboardText();
    if (editor === target && text && !isAnyModalBlocking({ includeDocumentDialog: true })) target.insertPlainText(text);
  } catch { showNotice("无法读取剪贴板文字", "danger"); }
}
function pushNativeSettingsShortcut() {
  const cmd = getCommand("app.settings"), accel = cmd ? nativeAccelerator(cmd, platform.value) : null;
  if (accel !== null) void setSettingsAccelerator(accel).catch(() => {});
}
function syncWritingEditorAndKeybindings() {
  const value = writingPreference.value;
  editor?.setWritingPreferences?.(value);
  const keys = validatedKeybindings(value.keybindings, commandRegistry, platform.value), sig = JSON.stringify(keys);
  if (sig !== lastKeybindings) {
    lastKeybindings = sig;
    setCommandKeybindings(keys, () => { void shortcutRevision.value; });
    shortcutRevision.value++; editor?.refreshKeybindings?.(); pushNativeSettingsShortcut();
  }
}
watch(() => [writingPreference.value.focusMode, writingPreference.value.typewriterMode, writingPreference.value.keybindings] as const, syncWritingEditorAndKeybindings);
function refreshWritingStatistics() {
  if (statisticsTimer !== null) clearTimeout(statisticsTimer);
  statisticsTimer = setTimeout(() => {
    statisticsTimer = null;
    const tab = currentMarkdown.value;
    if (!tab) { cachedDocumentStats = null; statistics.value = null; return; }
    const st = editor?.view.state, sel = st?.selection.ranges.filter((r) => !r.empty).map((r) => st.sliceDoc(r.from, r.to)).join(" ") ?? "";
    if (cachedDocumentStats?.text !== tab.text) cachedDocumentStats = { text: tab.text, base: writingDocumentStatistics(tab.text) };
    statistics.value = writingStatisticsForSelection(cachedDocumentStats.base, sel);
  }, 150);
}
const imageInsertion = createImageInsertion({
  getEditor: () => editor,
  getFile: () => (currentMarkdown.value?.kind === "workspace" && workspace.value && currentMarkdown.value.generation === workspace.value.generation ? currentMarkdown.value.path : null),
  getGeneration: () => workspace.value?.generation ?? 0,
  onError: () => showNotice("图片插入失败", "danger"),
});
const platform = computed<AppPlatform>(() => {
  if (appInfo.value?.os) return appPlatform(appInfo.value.os);
  const g = navigator.platform.toLowerCase();
  return g.includes("mac") ? "macos" : g.includes("win") ? "windows" : "linux";
});
const homeDir = computed(() => appInfo.value?.homeDir ?? ""), hasWorkspace = computed(() => workspace.value !== null);
const currentTab = computed<TabModel | null>(() => tabs.value.find((t) => t.id === activeTabId.value) ?? null);
const currentMarkdown = computed<DocumentTabModel | null>(() => (currentTab.value && isEditableTab(currentTab.value) ? currentTab.value : null));
const currentPreview = computed<DocumentTabModel | null>(() => (currentTab.value?.kind === "preview" ? currentTab.value : null));
const currentPreviewKind = computed<PreviewKind>(() => (currentPreview.value ? normalizePreviewKind(currentPreview.value.previewKind, currentPreview.value.path, currentPreview.value.generation) : "none"));
const currentPreviewImageSrc = computed<string | null>(() => {
  const tab = currentPreview.value;
  if (!tab || currentPreviewKind.value !== "image") return null;
  const base = workspaceImageUrl(tab.path, tab.generation);
  return base === null ? null : tab.revision > 0 ? `${base}?v=${tab.revision}` : base;
});
const currentSettings = computed<SettingsTabModel | null>(() => (currentTab.value?.kind === "settings" ? currentTab.value : null));
const isMarkdownOpen = computed(() => currentMarkdown.value !== null);
const isForceSource = computed(() => currentMarkdown.value?.largeDocument?.tier === "force-source");
const effectiveEditorMode = computed<EditorMode>(() => (isForceSource.value ? "source" : mode.value));
const isEditorActivelyComposing = (): boolean => editorComposing.value || Boolean(editor?.view.compositionStarted || editor?.view.composing);
function focusEditorRange(view: EditorView, from: number, to = from, align: "start" | "center" = "start", flash = true) {
  view.dispatch({ selection: EditorSelection.single(from, to), effects: EditorView.scrollIntoView(from, { y: align }) });
  if (flash) flashJumpLine(view, from);
  view.focus();
}
function applyActiveEditorMode(applied: EditorMode) {
  if (editor) { editor.setMode(applied); mountedEditorForceSource = isForceSource.value; if (!slashEnabled.value[applied]) slashMenu?.close(); }
}
function replaceEditorDocumentWithMode(text: string, nextForced: boolean) {
  if (!editor) return;
  closeLinkImageEditor({ restoreFocus: false });
  if (nextForced && !mountedEditorForceSource) applyActiveEditorMode("source");
  editor.replaceDocument(text);
  if (!nextForced && mountedEditorForceSource) applyActiveEditorMode(effectiveEditorMode.value);
}
function updateTabLargeDocumentAssessment(tab: DocumentTabModel) {
  const next = assessDocumentSize(tab.text);
  tab.largeDocument = next;
  if (next.tier === "normal") tab.largeWarningDismissed = false;
  return next;
}
function schedulePostCompositionModeSync(tabId: number) {
  const targetEditor = editor;
  if (!targetEditor || mountedEditorTabId !== tabId) return;
  targetEditor.view.requestMeasure({
    key: postCompositionModeSyncKey,
    read: () => queueMicrotask(() => {
      if (editor !== targetEditor || mountedEditorTabId !== tabId || isEditorActivelyComposing()) return;
      const tab = findTab(tabId);
      if (!tab || !isEditableTab(tab)) return;
      clearLargeDocumentTimer();
      if (largeDocumentDirtyTabId === tab.id) largeDocumentDirtyTabId = null;
      const wantsForceSource = updateTabLargeDocumentAssessment(tab).tier === "force-source";
      const needsReconcile = pendingPostCompositionModeSync;
      pendingPostCompositionModeSync = false;
      if (needsReconcile || mountedEditorForceSource !== wantsForceSource) applyActiveEditorMode(effectiveEditorMode.value);
    }),
  });
}
function scheduleLargeDocumentAssessment(tabId: number) {
  largeDocumentDirtyTabId = tabId;
  clearLargeDocumentTimer();
  largeDocumentTimer = setTimeout(() => {
    largeDocumentTimer = null;
    if (largeDocumentDirtyTabId !== tabId) return;
    largeDocumentDirtyTabId = null;
    const tab = findTab(tabId);
    if (!tab || !isEditableTab(tab)) return;
    const wantsForce = updateTabLargeDocumentAssessment(tab).tier === "force-source";
    if (tab.id !== mountedEditorTabId || !editor || mountedEditorForceSource === wantsForce) return;
    if (isEditorActivelyComposing()) pendingPostCompositionModeSync = true;
    else applyActiveEditorMode(effectiveEditorMode.value);
  }, LARGE_DOCUMENT_EDIT_DEBOUNCE_MS);
}

const nav = useWorkspaceNavigation({
  workspace, activeTabId, currentTab, findTab,
  getEditor: () => editor,
  getLinkImageEditor: () => linkImageEditor.value,
  getLinkImageEditorRevision: () => linkImageEditorRevision,
  onActiveTabChanged: () => formatToolbar.value?.closeMenus(),
});

const tabSaving = useTabSaving({
  tabs, activeTabId, editorComposing, findTab,
  getEditorView: () => editor?.view ?? null,
  isBlockedByReferenceRename: () => referenceRenamePhase.value !== null,
  isTabFrozenByRecovery: (tab) => recoveryDialog.value !== null && recovery.tabInRecoveryDialog(tab),
  markExternalState,
  writeRecoveryCopy: (id) => recovery.writeRecoveryCopy(id),
  startRecoveryTimer: (id) => recovery.startRecoveryTimer(id),
  forgetRecoveryForTab: (tab) => recovery.forgetRecoveryForTab(tab),
  onActiveCompositionEnd: () => {
    refreshFormatToolbarState();
    const tab = currentMarkdown.value;
    if (tab && (pendingPostCompositionModeSync || largeDocumentDirtyTabId === tab.id)) schedulePostCompositionModeSync(tab.id);
  },
  onFlushAuxiliary: () => void settings.flushPendingWrites(),
  onBeforeExitSave: () => recovery.writeAllRecoveryCopies(),
  onAfterExitSave: () => void persistTabsNow(),
});

const recovery = useCrashRecovery({
  tabs, activeTabId, currentMarkdown, workspace, findTab,
  findOpenTabForWorkspacePath: (root, path) => findOpenWorkspaceTab(root, path),
  makeMarkdownTab, insertTab, activateTab,
  clearTabSaveTimers: tabSaving.clearTabTimers,
  scheduleAutosave: tabSaving.scheduleAutosave,
  rescheduleDirtyTabs: tabSaving.rescheduleDirtyTabs,
  saveTab: tabSaving.saveTab,
  replaceActiveEditorDocument(text) {
    if (!editor) return;
    applyingExternal = true;
    try { replaceEditorDocumentWithMode(text, isForceSource.value); } finally { applyingExternal = false; }
  },
  focusEditor: () => editor?.focus(),
  onBeforeShowDialog() { closeCommandPalette(); closePopoverMenus(); },
  showNotice: (text, tone) => showNotice(text, tone),
});
const { recoveryDialog, discardRecoveryCopies, finishRecovery } = recovery;

const comparisonDisplayed = computed(() => comparisonOpen.value && isMarkdownOpen.value);
const comparisonDocuments = computed<ComparisonDocument[]>(() =>
  comparisonDisplayed.value
    ? tabs.value.filter(isEditableTab).map((tab) => ({
        id: tab.id, name: tab.kind === "single" ? displayPath(tab.path, homeDir.value) : tab.path,
        text: tab.text, sourceKey: `${tab.id}:${tab.kind}:${tab.path}:${tab.generation}`, largeDocumentTier: tab.largeDocument?.tier,
      }))
    : [],
);
const comparisonDocument = computed(() =>
  comparisonDocuments.value.find((d) => d.id === comparisonTabId.value) ??
  comparisonDocuments.value.find((d) => d.id === currentMarkdown.value?.id) ?? null,
);

async function openFrontmatter() {
  const tab = currentMarkdown.value, view = editor?.view;
  if (!tab || !view || view.compositionStarted || view.composing || isAnyModalBlocking({ includeDocumentDialog: true })) return;
  const doc = view.state.doc, req = ++frontmatterOpenSequence;
  try {
    const [{ readFrontmatter }] = await Promise.all([
      import("./app/frontmatter"),
      ensureDialogComponent(frontmatterDialogComponent, () => import("./components/FrontmatterDialog.vue")),
    ]);
    if (
      req !== frontmatterOpenSequence || currentMarkdown.value?.id !== tab.id || editor?.view !== view ||
      view.state.doc !== doc || view.compositionStarted || view.composing || isAnyModalBlocking({ includeDocumentDialog: true })
    ) return;
    const draft = readFrontmatter(doc.toString());
    closePopovers({ linkImage: true, slash: true, modeMenu: true, formatToolbar: true, outline: "focus-toggle", find: "keep-focus", palette: true });
    frontmatterSession.value = { tabId: tab.id, view, doc, draft };
  } catch (cause) { showNotice(errorText(cause), "danger"); }
}

function applyFrontmatterChange(change: { from: number; to: number; insert: string } | null) {
  const s = frontmatterSession.value;
  frontmatterSession.value = null;
  if (!s || currentMarkdown.value?.id !== s.tabId || editor?.view !== s.view || s.view.state.doc !== s.doc) return;
  if (change) s.view.dispatch({ changes: change, annotations: isolateHistory.of("full"), userEvent: "input.frontmatter" });
  s.view.focus();
}
function abortDocumentExport() {
  const job = exportJob.value;
  if (job) { job.controller.abort(); if (job.token) void cancelDocumentExport(job.token).catch(() => {}); exportJob.value = null; }
}

async function exportCurrentDocument(format: "html" | "pdf" | "rich") {
  const tab = currentMarkdown.value, view = editor?.view;
  if (!tab || !view || exportJob.value || editorComposing.value) return;
  const doc = view.state.doc, { path, generation } = tab, controller = new AbortController();
  const current = () =>
    !controller.signal.aborted && editor?.view === view && view.state.doc === doc &&
    currentMarkdown.value?.id === tab.id && tab.path === path && tab.generation === generation;
  const job = { controller, token: "", current };
  exportJob.value = job;
  try {
    const title = tab.name.replace(/\.md$/i, "");
    if (format !== "rich") {
      const dest = await chooseDocumentExport(format, title);
      job.token = dest.token;
      if (!current() || dest.canceled) return;
    }
    showNotice("正在准备导出，按 Esc 可取消", "muted");
    const { prepareDocumentExport, captureExportReadingStyle } = await import("./app/document-export");
    if (!current()) return;
    const pref = writingPreference.value;
    const prepared = await prepareDocumentExport({
      source: doc.toString(), title, signal: controller.signal, isCurrent: current, expandCallouts: format !== "html",
      resolveImage: (src) => (tab.kind === "workspace" ? resolveImageUrl(src, path, generation, { decoded: true }) : null),
      style: {
        ...captureExportReadingStyle(view.contentDOM), ...pref,
        cjkTypography: format !== "rich" && pref.cjkTypography,
        css: compileReadingCSS(pref.customCss).error ? "" : pref.customCss,
      },
    });
    if (!current()) return;
    const saved = format === "html" ? await saveHTMLExport(job.token, prepared.html)
      : format === "pdf" ? await savePDFExport(job.token, prepared.html)
      : await copyRichDocument(prepared.html, prepared.plainText);
    if (current()) {
      const warn = prepared.warnings.length ? `；${prepared.warnings.join("；")}` : "";
      showNotice((format === "rich" ? "已复制为富文本" : `已导出：${saved}`) + warn, "muted");
    }
  } catch (cause) { if (current()) showNotice(`导出失败：${errorText(cause)}`, "danger"); }
  finally {
    if (job.token) void cancelDocumentExport(job.token).catch(() => {});
    if (exportJob.value === job) exportJob.value = null;
  }
}

watch(
  () => [currentMarkdown.value?.id, currentMarkdown.value?.path, currentMarkdown.value?.generation, currentMarkdown.value?.text, editorRevision.value] as const,
  () => {
    const s = frontmatterSession.value;
    if (s && (currentMarkdown.value?.id !== s.tabId || editor?.view !== s.view || editor.view.state.doc !== s.doc)) frontmatterSession.value = null;
    if (exportJob.value && !exportJob.value.current()) { abortDocumentExport(); showNotice("文档已变化，已取消导出", "muted"); }
  },
);

const toggleComparison = () => { comparisonOpen.value = !comparisonOpen.value; comparisonNavigationSequence += 1; closeOutlineOverlay(); };
async function openComparisonLink(href: string, id: number) {
  const source = findTab(id);
  if (!source || !isEditableTab(source) || editorComposing.value) return;
  const seq = ++comparisonNavigationSequence, rev = source.revision, sourceKey = comparisonDocument.value?.sourceKey;
  await activateTab(id, false);
  if (seq === comparisonNavigationSequence && comparisonOpen.value && currentMarkdown.value?.id === id && source.revision === rev && comparisonDocument.value?.sourceKey === sourceKey) {
    await openLinkAddress(href.replace(/&/g, "&amp;").replace(/\\/g, "\\\\"));
  }
}
const outlineWide = computed(() =>
  !comparisonDisplayed.value &&
  outlinePlacement(!hasWorkspace.value || !isWide.value ? viewportWidth.value : Math.max(0, viewportWidth.value - sidebarWidth.value)) === "fixed",
);

const popovers = usePopoversAndFocus({
  hasWorkspace, isWide, isMarkdownOpen, outlineWide, outlineVisible,
  isPaletteOpen: computed(() => paletteSession.value !== null),
  isSlashOpen: computed(() => slashState.value !== null),
  isRecoveryDialogOpen: () => recoveryDialog.value !== null,
  isRecoveryChecking: () => recovery.recoveryChecking.value,
  isUnusedImagesDialogOpen: () => unusedImagesDialog.value !== null,
  isDocumentDialogOpen: documentDialogOpen,
  setOutlineVisiblePreference, closeLinkImageEditor,
  closeSlashMenu: () => slashMenu?.close(),
  closeModeMenu: () => topBar.value?.closeModeMenu(),
  closeFormatToolbarMenus: () => formatToolbar.value?.closeMenus(),
  closeFind: (opts) => editor?.search.close(opts),
  closeCommandPalette,
  focusOutlineActiveHeading: () => {
    if (outlinePanel.value) { pendingOutlineFocus = null; outlinePanel.value.focusActiveHeading(); }
    else if (activeTabId.value !== null && !outlinePanelFixed.value) pendingOutlineFocus = { tabId: activeTabId.value };
  },
  focusSearchInput: () => { if (canAutoFocusWorkspaceSearch.value) sidebar.value?.focusSearchInput(); },
  focusSearchButton: () => sidebar.value?.focusSearchButton(),
});
const {
  sidebarOpen, overlaySidebar, sidebarShown, showSidebarToggle, outlineOverlayOpen, searchOpen,
  dialog, paletteFocus, linkImageFocus, isAppModalOpen, isAnyModalBlocking, askDialog,
  resolveDialog, cancelOpenDialog, closePopovers, closePopoverMenus, closePalettePopovers,
  handleModeMenuWillOpen, handleFormatToolbarMenuWillOpen, handleFindOpened, toggleSidebar,
  closeOverlaySidebar, dismissOverlaySidebar, handleContentPointerDown, closeOutlineOverlay,
  toggleOutline, handleOutlineNavigate, openWorkspaceSearch, closeWorkspaceSearch,
} = popovers;

const shortcuts = useGlobalShortcuts({
  platform, isAppModalOpen, isDocumentDialogOpen: documentDialogOpen,
  isPaletteOpen: () => paletteSession.value !== null,
  isSlashOpen: () => slashState.value !== null,
  isFindOpen: () => editor?.search.snapshot().open === true,
  isOutlineOverlayOpen: () => outlineOverlayOpen.value,
  isOverlaySidebarOpen: () => overlaySidebar.value,
  isSearchOpen: () => searchOpen.value,
  isSettingsActive: () => currentSettings.value !== null,
  hasActiveExport: () => exportJob.value !== null,
  getLinkImageEditor: () => (linkImageEditor.value ? { preserveEditorFocus: linkImageEditor.value.session.preserveEditorFocus } : null),
  getEditorDom: () => editor?.view.dom ?? null,
  getEditorContentDom: () => editor?.view.contentDOM ?? null,
  commandContextAllows,
  getCommandContext: () => commandContext(editor?.view ?? null),
  noteCompositionEndKey: tabSaving.noteCompositionEndKey,
  abortDocumentExport: () => { abortDocumentExport(); showNotice("已取消导出", "muted"); },
  closeLinkImageEditor: () => closeLinkImageEditor(),
  focusLinkImageFirstField: () => linkImageEditorPanel.value?.focusFirstField(),
  closeCommandPalette,
  switchPaletteMode: (nextMode) => palette.value?.switchMode(nextMode),
  closeFind: () => editor?.search.close(),
  closeOutlineOverlay: () => closeOutlineOverlay(true),
  dismissOverlaySidebar,
  closeWorkspaceSearch: () => closeWorkspaceSearch(),
});

const prefersReducedMotion = (): boolean => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
const outlineDisplayed = computed(() => isMarkdownOpen.value && (outlineWide.value ? outlineVisible.value : outlineOverlayOpen.value));

function createPanelMotion<EW extends string, EN extends string, LN extends string>(opts: {
  open: Ref<boolean>; enabled: Ref<boolean>; wide: Ref<boolean>;
  enterWide: EW; enterNarrow: EN; leaveNarrow: LN; leaveDurationToken: string;
}) {
  const phase = ref<"idle" | EW | EN | LN>("idle");
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => { if (leaveTimer !== null) { clearTimeout(leaveTimer); leaveTimer = null; } phase.value = "idle"; };
  watch([opts.open, opts.enabled, opts.wide], ([open, enabled, wide], [prevOpen, prevEnabled, prevWide]) => {
    clear();
    if (!enabled || enabled !== prevEnabled || wide !== prevWide) return;
    if (open && !prevOpen && !prefersReducedMotion()) phase.value = wide ? opts.enterWide : opts.enterNarrow;
    else if (!open && prevOpen && !wide && !prefersReducedMotion()) {
      const raw = getComputedStyle(document.documentElement).getPropertyValue(opts.leaveDurationToken).trim();
      const ms = raw.endsWith("ms") ? Math.max(0, Number.parseFloat(raw) || 0) : raw.endsWith("s") ? Math.max(0, (Number.parseFloat(raw) || 0) * 1000) : 0;
      if (ms > 0) { phase.value = opts.leaveNarrow; leaveTimer = setTimeout(clear, ms + 60); }
    }
  }, { flush: "sync" });
  return {
    phase, clear,
    leaving: computed(() => phase.value === opts.leaveNarrow),
    entering: computed(() => phase.value === opts.enterWide || phase.value === opts.enterNarrow),
  };
}

const { phase: outlinePhase, clear: clearOutlineMotion, leaving: outlineLeaving, entering: outlineEntering } = createPanelMotion({
  open: outlineDisplayed, enabled: isMarkdownOpen, wide: outlineWide,
  enterWide: "entering-fixed", enterNarrow: "entering-floating", leaveNarrow: "leaving-floating", leaveDurationToken: "--motion-duration-exit",
});
const outlinePanelFixed = computed(() => (outlineLeaving.value ? false : outlineWide.value));
watch(outlineLeaving, (leaving) => {
  if (leaving && outlineAside.value?.contains(document.activeElement) && document.activeElement instanceof HTMLElement) document.activeElement.blur();
}, { flush: "post" });

const { clear: clearSidebarMotion, leaving: sidebarLeaving, entering: sidebarEntering } = createPanelMotion({
  open: sidebarShown, enabled: hasWorkspace, wide: isWide,
  enterWide: "entering-pinned", enterNarrow: "entering-overlay", leaveNarrow: "leaving-overlay", leaveDurationToken: "--motion-duration-enter",
});
const sidebarRenderMode = computed<"pinned" | "overlay">(() => (sidebarLeaving.value || !isWide.value ? "overlay" : "pinned"));
const comparisonEntering = ref(false), formatToolbarEntering = ref(false);
watch(comparisonDisplayed, (open, prev) => { comparisonEntering.value = open && !prev && !prefersReducedMotion(); }, { flush: "sync" });
watch(formatToolbarVisible, (open, prev) => { formatToolbarEntering.value = open && !prev && isMarkdownOpen.value && !prefersReducedMotion(); }, { flush: "sync" });

const activeEditorView = computed(() => { void editorRevision.value; return editor?.view ?? null; });
const outlinePanelKey = computed(() => (currentMarkdown.value === null ? "" : `${currentMarkdown.value.id}:${editorRevision.value}`));

function commandContextAllows(cmd: CommandDefinition): boolean {
  return !documentDialogOpen() && (!cmd.requiresWorkspace || hasWorkspace.value) && (!cmd.requiresOpenTab || tabs.value.length > 0) &&
    (!cmd.requiresActiveMarkdown || currentMarkdown.value !== null) && (!cmd.requiresMultipleTabs || tabs.value.length > 1) &&
    (!cmd.requiresClosedTab || closedTabs.value.length > 0) &&
    (cmd.formatToolbarState === undefined || cmd.formatToolbarState === (formatToolbarVisible.value ? "visible" : "hidden"));
}
const paletteMenuCommands = shallowRef<readonly CommandDefinition[]>([]);
watchEffect(() => {
  paletteMenuCommands.value = paletteSession.value === null ? []
    : [...commandRegistry, ...workspaceSnippetCommands.value].filter(
        (cmd) => commandContextAllows(cmd) && (cmd.scope === "app" || (cmd.scope === "editor" && isMarkdownOpen.value && editor !== null)),
      );
});
const treeSelection = ref<TreeSelection | null>(null);
const selectedTreePath = computed(() => treeSelection.value?.path ?? null);
const selectedTreeIsDir = computed(() => treeSelection.value?.isDir);
const activeWorkspaceTabSelection = (): TreeSelection | null =>
  (currentTab.value?.kind === "workspace" || currentTab.value?.kind === "preview") &&
  currentTab.value.externalState !== "deleted" && !currentTab.value.previewMissing
    ? { path: currentTab.value.path, isDir: false }
    : null;
watch(showAllFiles, (visible) => {
  if (!visible && treeSelection.value && !treeSelection.value.isDir && !/\.md$/i.test(treeSelection.value.path)) {
    treeSelection.value = activeWorkspaceTabSelection();
  }
});
const rootName = computed(() => (workspace.value ? absoluteBaseName(workspace.value.root) : ""));
const expandedForRoot = computed(() => (workspace.value ? (expandedByRoot.value[workspace.value.root] ?? []) : []));
const saveStatus = computed(() => (currentMarkdown.value ? saveStatusPresentation(currentMarkdown.value.savePhase, currentMarkdown.value.mixedLineEndings) : null));
const banner = computed(() => {
  const tab = currentMarkdown.value;
  if (!tab) return null;
  const large = tab.largeDocument;
  const info = large && large.reason !== null ? { reason: large.reason, utf8Bytes: large.utf8Bytes, maxLineLength: large.maxLineLength } : null;
  return selectBanner({
    deleted: tab.externalState === "deleted", externallyModified: tab.externalState === "modified",
    saveError: tab.saveError, saveErrorDetail: tab.saveErrorDetail, mixedLineEndings: tab.mixedLineEndings,
    singleFile: tab.kind === "single", restored: tab.restored, largeDocumentForced: large?.tier === "force-source" ? info : null,
    largeDocumentWarn: large?.tier === "warn" && !tab.largeWarningDismissed && effectiveEditorMode.value !== "source" ? info : null,
  });
});
watch(
  [
    () => (isWide.value ? sidebarShown.value : false), () => (isWide.value && sidebarShown.value ? sidebarWidth.value : 0),
    () => (outlineWide.value ? outlineDisplayed.value : false), comparisonDisplayed, viewportWidth, isMarkdownOpen, formatToolbarVisible,
    () => banner.value !== null, () => writingPreference.value.fontSize, () => writingPreference.value.lineHeight, () => writingPreference.value.contentWidth,
  ],
  () => {
    const view = activeEditorView.value;
    if (view && isMarkdownOpen.value && view.dom.isConnected) { view.requestMeasure(); view.lineBlockAtHeight(0); }
  },
  { flush: "post" },
);
const topBarTabs = computed<TopBarTab[]>(() => {
  const suffixes = distinguishingSuffixes(tabs.value.filter(isDocumentTab), rootName.value);
  return tabs.value.map((tab) => {
    if (tab.kind === "settings") return { id: tab.id, name: "设置", suffix: null, title: "设置", problem: null, problemLabel: "" };
    const badge = tabBadge(tab);
    return {
      id: tab.id, name: fileDisplayName({ name: tab.name, isDir: false }, effectiveHideMarkdownExtension.value),
      suffix: suffixes.get(tab.id) ?? null, title: tabTooltip(tab, rootName.value), problem: badge?.tone ?? null, problemLabel: badge?.label ?? "",
    };
  });
});
const startState = computed(() => workspace.value === null && tabs.value.length === 0);
const noFileState = computed(() => workspace.value !== null && tabs.value.length === 0);
const showFolderOpenFailure = (error: unknown) => showNotice(folderOpenFailureMessage(error), "danger", undefined, errorText(error), "folder-open-failure");
function findTab(id: number | null): TabModel | null { return id === null ? null : (tabs.value.find((tab) => tab.id === id) ?? null); }
const isTabForWorkspacePath = (tab: Pick<DocumentTabModel, "kind" | "path">, root: string, path: string): boolean =>
  tab.kind === "workspace" ? tab.path === path : tab.kind === "single" && sameFilePath(tab.path, joinWorkspacePath(root, path));
function findOpenWorkspaceTab(root: string, path: string, list: readonly TabModel[] = tabs.value): DocumentTabModel | undefined {
  return list.find((t): t is DocumentTabModel => isDocumentTab(t) && t.kind === "workspace" && t.path === path) ??
    list.find((t): t is DocumentTabModel => isDocumentTab(t) && t.kind === "single" && isTabForWorkspacePath(t, root, path));
}
function pruneTabIds(ids: Iterable<number>) { for (const id of ids) { externalReadSequence.delete(id); recovery.pruneClosedTabRecovery(id); } }
function showNotice(text: string, tone: Notice["tone"] = "success", duration?: number, detail?: string, kind?: Notice["kind"]) {
  const visibleFor = duration ?? (detail === undefined ? NOTICE_DURATION_MS : NOTICE_DETAIL_DURATION_MS);
  if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
  notice.value = { text, tone, ...(detail !== undefined ? { detail } : {}), ...(kind !== undefined ? { kind } : {}) };
  if (visibleFor > 0) noticeTimer = setTimeout(() => { notice.value = null; noticeTimer = null; }, visibleFor);
}
const rememberRecent = (folder: string) => {
  recentFolders.value = [folder, ...recentFolders.value.filter((i) => i !== folder)].slice(0, 10);
  missingRecent.value = missingRecent.value.filter((i) => i !== folder);
};
const recentFilesForRoot = (root: string): string[] => recentFilesByRoot.value[root] ?? [];
function rememberRecentWorkspaceFile(root: string, path: string) {
  if (!/\.md$/i.test(path)) return;
  const cur = recentFilesForRoot(root), next = rememberRecentFilePath(cur, path);
  if (next.length !== cur.length || next.some((item, i) => item !== cur[i])) {
    recentFilesByRoot.value = { ...recentFilesByRoot.value, [root]: next }; schedulePersistTabs();
  }
}
const markMissing = (folder: string) => { if (!missingRecent.value.includes(folder)) missingRecent.value = [...missingRecent.value, folder]; };
const commitSidebarWidth = (width: number) => { sidebarWidth.value = width; void setSidebarWidth(width).catch(() => {}); };
function markExternalState(tab: TabModel, next: "none" | "modified" | "deleted") {
  if (!isDocumentTab(tab)) return;
  tab.externalState = next; tab.revision += 1;
  if (next !== "none") { recovery.writeRecoveryCopy(tab.id); if (next === "deleted") recovery.startRecoveryTimer(tab.id); }
}
const makeBaseDocTab = (kind: DocumentTabModel["kind"], path: string, name: string, generation: number): DocumentTabModel => ({
  id: nextTabId++, kind, path, name, text: "", originalText: "", lineEnding: "\n", mixedLineEndings: false,
  savePhase: kind === "preview" ? "idle" : "saved", saveError: null, saveErrorDetail: null, externalState: "none",
  revision: 0, restored: false, recoveryId: null, generation, snapshot: null,
});
function makeMarkdownTab(kind: "workspace" | "single", path: string, name: string, text: string, opts: { generation?: number; snapshot?: EditorRestoreState | null } = {}): DocumentTabModel {
  const tab = makeBaseDocTab(kind, path, name, kind === "workspace" ? (opts.generation ?? workspace.value?.generation ?? 0) : 0);
  tab.snapshot = opts.snapshot ?? null; applyMarkdownContent(tab, text); return tab;
}
const previewFolderFor = (path: string): string => {
  const root = workspace.value?.root ?? "", parent = relativeParent(path);
  return displayPath(parent === "." ? root : joinWorkspacePath(root, parent), homeDir.value);
};
const normalizePreviewKind = (v: string | undefined, path: string, gen: number): PreviewKind =>
  v === "image" || v === "text" || v === "table" || v === "none" ? v : workspaceImageUrl(path, gen) !== null ? "image" : "none";
function makePreviewTab(path: string, name: string, size: number, opts: { generation?: number; previewKind?: string; openPolicy?: string } = {}): DocumentTabModel {
  const gen = opts.generation ?? workspace.value?.generation ?? 0, tab = makeBaseDocTab("preview", path, name, gen);
  applyPreviewMeta(tab, { size, folder: previewFolderFor(path), kind: normalizePreviewKind(opts.previewKind, path, gen), openPolicy: normalizeOpenPolicy(opts.openPolicy) });
  return tab;
}
function insertTab(tab: TabModel) { tabs.value.splice(insertionIndex(tabs.value, activeTabId.value), 0, tab); }

function clearEditor(options?: { preserveGuardId?: number }) {
  pendingPreviewFocusTabId = null;
  if (options?.preserveGuardId === undefined || openingGuard.currentId() !== options.preserveGuardId) openingGuard.cancelCurrent();
  tableDialogOpenSequence += 1; pendingTableDialogTabId = null;
  const openTable = tableDialogState.value;
  tableDialogState.value = null; openTable?.session.dispose();
  frontmatterSession.value = null;
  closeLinkImageEditor({ restoreFocus: false });
  slashMenu?.destroy(); slashMenu = null; slashState.value = null;
  const s = editor?.search.snapshot();
  if (s) findOptions = { query: s.query, replacement: s.replacement, caseSensitive: s.caseSensitive, regexp: s.regexp };
  findController.value = null;
  editor?.destroy(); editor = null;
  clearLargeDocumentTimer();
  mountedEditorTabId = null; mountedEditorForceSource = false;
  largeDocumentDirtyTabId = null; pendingPostCompositionModeSync = false;
  editorRevision.value += 1; editorComposing.value = false;
  formatToolbarState.value = EMPTY_FORMAT_TOOLBAR_STATE;
  editorHost.value?.replaceChildren();
}

async function mountActive(focus = true, navigationIntent?: number, preAcquiredGuard?: OpeningGuardHandle | null): Promise<WorkspaceActivation | null> {
  const sequence = ++mountSequence;
  clearEditor({ preserveGuardId: preAcquiredGuard?.id });
  const target = findTab(activeTabId.value);
  if (!target || !isEditableTab(target)) { preAcquiredGuard?.cancel(); return null; }
  lastActiveDocumentId = target.id;
  await nextTick();
  const tab = findTab(activeTabId.value), host = editorHost.value;
  if (sequence !== mountSequence || !tab || tab.id !== target.id || !isEditableTab(tab) || !host) { preAcquiredGuard?.cancel(); return null; }
  const restore = tab.snapshot;
  tab.snapshot = null;
  const guard = preAcquiredGuard ?? (tab.kind === "workspace" ? openingGuard.begin({ tabId: tab.id, kind: "workspace", root: workspace.value?.root ?? "", path: tab.path }) : null);
  try {
    host.replaceChildren();
    editor = createEditor({
      parent: host, doc: tab.text, mode: effectiveEditorMode.value, writingPreferences: writingPreference.value,
      platform: platform.value, restore: restore ?? undefined, find: findOptions,
      linkCompletion: {
        getSource: () => (tab.kind === "workspace" && currentMarkdown.value?.id === tab.id && workspace.value?.generation === tab.generation ? tab.path : null),
        getFiles: () => linkCompletionFiles.value,
        getIdentity: () => `${workspace.value?.root}:${workspace.value?.generation}:${tab.id}:${tab.path}`,
      },
      resolveImage: (src) => (tab.kind === "workspace" ? resolveImageUrl(src, tab.path, tab.generation, { decoded: true }) : null),
      onPasteImage: (ticket) => imageInsertion.handlePaste(ticket),
      onChange: (text) => {
        const cur = findTab(tab.id);
        if (cur && isEditableTab(cur)) {
          if (paletteSession.value) {
            const s = paletteSession.value;
            queueMicrotask(() => { if (paletteSession.value === s) closeCommandPalette(); });
          }
          cur.text = text;
          if (!applyingExternal) { scheduleLargeDocumentAssessment(cur.id); tabSaving.applyAutosaveState(cur); }
        }
        refreshWritingStatistics();
      },
      onCompositionStart: () => tabSaving.handleEditorCompositionStart(tab.id),
      onCompositionEnd: () => tabSaving.handleEditorCompositionEnd(tab.id),
      onSelectionChange: () => { refreshFormatToolbarState(); refreshWritingStatistics(); },
      onEditLinkImage: handleEditLinkImage,
      onEditTable: handleEditTable,
      onOpenLink: (source) => void openLinkAddress(source),
    });
    mountedEditorTabId = tab.id; mountedEditorForceSource = isForceSource.value;
    if (referenceRenamePhase.value !== null) editor.setReadOnly(true);
    editorComposing.value = false;
    refreshFormatToolbarState(); refreshWritingStatistics();
    const activation = navigationIntent === undefined ? null : nav.captureWorkspaceActivation(tab, navigationIntent);
    editorRevision.value += 1;
    slashMenu = createSlashMenu({
      view: editor.view, platform: platform.value,
      commands: () => slashCommandList(workspaceSnippetCommands.value),
      enabled: () => slashEnabled.value[effectiveEditorMode.value],
      onOpen: () => void refreshSnippetCommands(),
      onClose: () => clearSnippetCommands(),
      onChange: (state) => { slashState.value = state; },
    });
    findController.value = editor.search;
    if (focus) editor.focus();
    guard?.scheduleAfterPaint(2000);
    return activation;
  } catch (error) { guard?.cancel(); throw error; }
}

const canFocusPreviewCanvas = (): boolean => {
  if (isAnyModalBlocking({ includeDocumentDialog: true }) || paletteSession.value !== null) return false;
  const a = document.activeElement;
  return !(a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement);
};
watch(filePreviewRef, (inst) => {
  if (inst && pendingPreviewFocusTabId !== null && currentPreview.value?.id === pendingPreviewFocusTabId) {
    pendingPreviewFocusTabId = null; if (canFocusPreviewCanvas()) inst.focusPreview();
  }
});
function requestPreviewFocus(tabId: number) {
  pendingPreviewFocusTabId = tabId;
  void nextTick(() => {
    if (pendingPreviewFocusTabId === tabId && activeTabId.value === tabId && filePreviewRef.value) {
      pendingPreviewFocusTabId = null; if (canFocusPreviewCanvas()) filePreviewRef.value.focusPreview();
    }
  });
}
function activatePreviewTab(tab: DocumentTabModel, focus: boolean, guard?: OpeningGuardHandle | null) {
  if (focus) requestPreviewFocus(tab.id);
  (guard ?? openingGuard.begin({ tabId: tab.id, kind: "workspace", root: workspace.value?.root ?? "", path: tab.path })).armFallback(4000);
}
function recordActivatedTab(target: TabModel) {
  if (target.kind === "workspace" || target.kind === "preview") {
    lastWorkspaceActivePath = target.path;
    treeSelection.value = { path: target.path, isDir: false };
  } else {
    treeSelection.value = null;
  }
  if (isDocumentTab(target)) lastActiveDocumentId = target.id;
  if (target.kind === "workspace" && workspace.value) rememberRecentWorkspaceFile(workspace.value.root, target.path);
}
async function mountTabContent(target: TabModel | null, focus: boolean, navigationIntent?: number, guard?: OpeningGuardHandle | null): Promise<WorkspaceActivation | null> {
  if (target && isEditableTab(target)) return mountActive(focus, navigationIntent, guard);
  clearEditor({ preserveGuardId: guard?.id });
  if (target?.kind === "preview") activatePreviewTab(target, focus, guard);
  return null;
}
async function inspectPreviewMetadata(path: string, generation: number): Promise<{ size: number; previewKind?: string; openPolicy?: string } | null> {
  try {
    const info = await inspectTreeFile(path, generation);
    return { size: info.size, previewKind: info.previewKind, openPolicy: info.openPolicy };
  } catch (error) {
    if (/no such file|does not exist|not exist|cannot find|not a regular file/i.test(errorText(error))) return null;
    throw error;
  }
}
const nextExternalSeq = (tabId: number) => { const seq = (externalReadSequence.get(tabId) ?? 0) + 1; externalReadSequence.set(tabId, seq); return seq; };
const livePreviewTarget = (tabId: number, seq: number, path: string, owner: WorkspaceState) => {
  if (!nav.isCurrentWorkspace(owner.root, owner.generation) || externalReadSequence.get(tabId) !== seq) return null;
  const cur = findTab(tabId);
  return cur?.kind === "preview" && cur.path === path ? cur : null;
};

async function refreshPreviewTabFromDisk(tabId: number, owner: WorkspaceState, opts: { reloadOnFound: boolean; markMissingIfAbsent?: boolean }) {
  const tab = findTab(tabId);
  if (tab?.kind !== "preview") return;
  const seq = nextExternalSeq(tabId), { path } = tab;
  try {
    const info = await inspectPreviewMetadata(path, owner.generation);
    const cur = livePreviewTarget(tabId, seq, path, owner);
    if (!cur) return;
    if (!info) { if (opts.markMissingIfAbsent) cur.previewMissing = true; return; }
    const persist = cur.previewSize !== info.size;
    cur.previewSize = info.size;
    cur.previewKind = normalizePreviewKind(info.previewKind, path, cur.generation);
    const policy = normalizeOpenPolicy(info.openPolicy);
    if (policy !== undefined) cur.previewOpenPolicy = policy;
    cur.previewMissing = false;
    if (opts.reloadOnFound) cur.revision += 1;
    if (persist) schedulePersistTabs();
  } catch {
    const cur = opts.reloadOnFound ? livePreviewTarget(tabId, seq, path, owner) : null;
    if (cur) { cur.previewMissing = false; cur.revision += 1; }
  }
}

async function promotePreviewTabToMarkdown(tabId: number, owner: WorkspaceState, focusIfActive: boolean) {
  const tab = findTab(tabId);
  if (tab?.kind !== "preview" || !/\.md$/i.test(tab.path)) return;
  const seq = nextExternalSeq(tabId), { path } = tab;
  try {
    const text = await readFile(path), cur = livePreviewTarget(tabId, seq, path, owner);
    if (!cur) return;
    const existing = findOpenWorkspaceTab(owner.root, path, tabs.value.filter((i) => i.id !== cur.id));
    if (existing) {
      const wasActive = activeTabId.value === cur.id;
      tabs.value = tabs.value.filter((i) => i.id !== cur.id);
      externalReadSequence.delete(cur.id);
      if (wasActive) { activeTabId.value = existing.id; lastActiveDocumentId = existing.id; await mountActive(focusIfActive); }
      if (existing.kind === "workspace") void handleExternalModification(existing.id);
    } else {
      cur.kind = "workspace"; cur.snapshot = null;
      applyMarkdownContent(cur, text);
      rememberRecentWorkspaceFile(owner.root, path);
      if (activeTabId.value === cur.id) await mountActive(focusIfActive);
    }
    schedulePersistTabs();
  } catch (error) {
    const cur = livePreviewTarget(tabId, seq, path, owner);
    if (cur) { await closeTabsById([cur.id], { record: false }); showNotice(`无法打开文档：${errorText(error)}`, "danger"); }
  }
}

async function activateTab(id: number, focus = true, navigationIntent?: number): Promise<WorkspaceActivation | null> {
  const target = findTab(id);
  if (!target) return null;
  if (target.kind === "settings") nav.invalidateOlderOrdinaryOpens();
  if (activeTabId.value === id) {
    if (target.kind === "settings") nav.noteExplicitSettingsEntry();
    recordActivatedTab(target);
    closeOverlaySidebar();
    if (focus && isEditableTab(target)) editor?.focus();
    else if (focus && target.kind === "preview") requestPreviewFocus(target.id);
    return navigationIntent === undefined || !isEditableTab(target) ? null : nav.captureWorkspaceActivation(target, navigationIntent);
  }
  const prev = findTab(activeTabId.value);
  if (prev && isEditableTab(prev) && editor) {
    if (largeDocumentDirtyTabId === prev.id) { clearLargeDocumentTimer(); largeDocumentDirtyTabId = null; updateTabLargeDocumentAssessment(prev); }
    const s = editor.getRestoreState();
    prev.snapshot = markRaw({ selection: s.selection ?? null, history: s.history ?? null, scrollTopLine: s.scrollTopLine ?? null, scrollTopOffset: s.scrollTopOffset ?? null });
  }
  activeTabId.value = id;
  recordActivatedTab(target);
  const activation = await mountTabContent(target, focus, navigationIntent);
  closeOverlaySidebar();
  schedulePersistTabs();
  return activation;
}

const cycleTab = (delta: number) => {
  if (!tabs.value.length) return;
  const i = tabs.value.findIndex((t) => t.id === activeTabId.value);
  return activateTab(tabs.value[(i === -1 ? 0 : i + delta + tabs.value.length) % tabs.value.length]!.id, true);
};

async function coalescePendingTask<Req>(
  tasks: Map<string, Promise<boolean>>, requestsMap: Map<string, Req[]>, key: string, request: Req, run: (reqs: Req[]) => Promise<boolean>,
): Promise<boolean> {
  const existing = tasks.get(key);
  if (existing !== undefined) { requestsMap.get(key)?.push(request); return existing; }
  const reqs: Req[] = [request], task = run(reqs);
  tasks.set(key, task); requestsMap.set(key, reqs);
  try { return await task; }
  finally { if (tasks.get(key) === task) { tasks.delete(key); requestsMap.delete(key); } }
}

async function openWorkspaceFile(
  path: string, name?: string,
  opts: { silent?: boolean; reveal?: boolean; isRequestCurrent?: () => boolean; onHandoff?: (a: WorkspaceActivation) => void; navigationIntent?: number } = {},
): Promise<boolean> {
  const ctx = nav.currentWorkspaceContext();
  if (!ctx) return false;
  const ordinaryRev = nav.getOrdinaryOpenActivationRevision();
  const isRequestCurrent = opts.isRequestCurrent ?? (() => nav.getOrdinaryOpenActivationRevision() === ordinaryRev);
  const request: WorkspaceOpenRequest = {
    isRequestCurrent, onHandoff: opts.onHandoff, handedOff: false,
    navigationIntent: opts.navigationIntent ?? nav.beginWorkspaceNavigationIntent(),
  };
  const activateAndReveal = async (tabId: number, owner: WorkspaceOpenRequest): Promise<boolean> => {
    const activation = await activateTab(tabId, true, owner.navigationIntent);
    if (activation) nav.grantWorkspaceOpenHandoff(owner, activation);
    if (opts.reveal ?? true) void sidebar.value?.reveal(path);
    return true;
  };
  const existing = findOpenWorkspaceTab(ctx.root, path);
  if (existing) return isRequestCurrent() ? activateAndReveal(existing.id, request) : false;

  return coalescePendingTask(openingTabs, openingRequests, `workspace\u0000${ctx.root}\u0000${ctx.generation}\u0000${path}`, request, async (reqs) => {
    let text: string;
    try { text = await readFile(path); }
    catch (error) {
      if (nav.isCurrentWorkspace(ctx.root, ctx.generation) && reqs.some(nav.workspaceOpenRequestCurrent) && !opts.silent) {
        showNotice(`读取失败：${errorText(error)}`, "danger");
      }
      return false;
    }
    if (!nav.isCurrentWorkspace(ctx.root, ctx.generation)) return false;
    const owner = nav.latestCurrentWorkspaceOpenRequest(reqs);
    if (!owner) return false;
    const cur = findOpenWorkspaceTab(ctx.root, path);
    if (cur) return activateAndReveal(cur.id, owner);
    const tab = makeMarkdownTab("workspace", path, name ?? absoluteBaseName(path), text, { generation: ctx.generation });
    insertTab(tab);
    return activateAndReveal(tab.id, owner);
  });
}

async function openPreviewEntry(
  entry: { path: string; name: string; size: number; previewKind?: string; openPolicy?: string },
  opts: { context?: WorkspaceState } = {},
): Promise<boolean> {
  const ctx = opts.context ?? nav.currentWorkspaceContext();
  if (!ctx || !nav.isCurrentWorkspace(ctx.root, ctx.generation)) return false;
  const existing = tabs.value.find((t): t is DocumentTabModel => isDocumentTab(t) && t.kind === "preview" && t.path === entry.path);
  if (existing) {
    if (entry.previewKind !== undefined) existing.previewKind = normalizePreviewKind(entry.previewKind, existing.path, existing.generation);
    const policy = normalizeOpenPolicy(entry.openPolicy);
    if (policy !== undefined) existing.previewOpenPolicy = policy;
    await activateTab(existing.id);
    if (existing.previewMissing) void refreshPreviewTabFromDisk(existing.id, ctx, { reloadOnFound: true, markMissingIfAbsent: true });
    return true;
  }
  const tab = makePreviewTab(entry.path, entry.name, entry.size, { generation: ctx.generation, previewKind: entry.previewKind, openPolicy: entry.openPolicy });
  insertTab(tab);
  await activateTab(tab.id);
  return true;
}

function setSnippetLoadingState(loading: boolean, commands: readonly CommandDefinition[] = []) {
  workspaceSnippetCommands.value = commands;
  if (!commands.length && !loading) paletteMenuCommands.value = [];
  workspaceSnippetCommandsLoading.value = loading;
  slashMenu?.setCommandLoading(loading); slashMenu?.refreshCommands();
}
const clearSnippetCommands = () => { snippetLoadSequence += 1; setSnippetLoadingState(false); };

async function refreshSnippetCommands() {
  const cur = workspace.value;
  if (!cur) { clearSnippetCommands(); return; }
  const { root, generation } = cur, seq = ++snippetLoadSequence;
  setSnippetLoadingState(true);
  try {
    const snap = await listSnippets(generation);
    if (seq !== snippetLoadSequence || !nav.isCurrentWorkspace(root, generation)) return;
    setSnippetLoadingState(false, createSnippetCommands(snap.snippets));
    if (snap.warnings[0] !== undefined) showNotice(snap.warnings[0], "danger", undefined, snap.warnings.join("\n"));
  } catch (error) {
    if (seq === snippetLoadSequence && nav.isCurrentWorkspace(root, generation)) {
      setSnippetLoadingState(false);
      showNotice(`无法读取用户模板：${errorText(error)}`, "danger");
    }
  }
}

const stopWatch = () => { watcher?.close(); watcher = null; };
function applyWorkspaceState(folder: { root: string; generation: number }) {
  unusedImagesDialog.value = null; clearSnippetCommands();
  workspace.value = { root: folder.root, generation: folder.generation };
  missingLastFolder.value = null; workspaceClosed.value = false; dropActive.value = false; dragDepth = 0;
  rememberRecent(folder.root);
  stopWatch();
  watcher = watchWorkspace(folder.generation, (events) => void handleWatchEvents(events));
  watcher.ready.catch(() => {}); watcher.closed.catch(() => {});
}

async function applyWorkspace(folder: { root: string; generation: number }): Promise<boolean> {
  const { root, generation } = folder;
  closeWorkspaceSearch({ restoreFocus: false });
  const prev = findTab(activeTabId.value), keepSingle = prev?.kind === "single";
  const settingsTab = findSettingsTab(), settingsActive = settingsTab !== null && activeTabId.value === settingsTab.id;
  const settingsIdx = settingsTab === null ? -1 : tabs.value.findIndex((t) => t.id === settingsTab.id);
  const singles = tabs.value.filter((t) => t.kind === "single");
  if (!keepSingle) clearEditor();
  restoringTabs = true;
  try {
    applyWorkspaceState(folder);
    if (notice.value?.kind === "folder-open-failure") {
      if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
      notice.value = null;
    }
    closedTabs.value = [];
    const retained: TabModel[] = [...singles];
    if (settingsTab) retained.splice(Math.min(Math.max(settingsIdx, 0), retained.length), 0, settingsTab);
    const retainedIds = new Set(retained.map((t) => t.id));
    pruneTabIds(tabs.value.filter((t) => !retainedIds.has(t.id)).map((t) => t.id));
    tabs.value = retained;
    const startActiveId = keepSingle ? prev.id : (settingsTab?.id ?? null);
    activeTabId.value = startActiveId;
    const startNavRev = nav.getTabNavigationRevision(), startSettingsRev = nav.getSettingsEntryRevision();
    lastWorkspaceActivePath = null; treeSelection.value = null;

    let stored: Awaited<ReturnType<typeof getWorkspaceTabs>> | null = null;
    try { stored = await getWorkspaceTabs(root); } catch {}
    if (!nav.isCurrentWorkspace(root, generation)) return false;
    const restored: DocumentTabModel[] = [];
    let activePath: string | null = null;
    if (stored) {
      recentFilesByRoot.value = { ...recentFilesByRoot.value, [root]: normalizeRecentFiles(stored.recentFiles) };
      const seenStored = new Set<string>();
      for (const item of stored.tabs) {
        if ((item.kind !== "markdown" && item.kind !== "preview") || seenStored.has(`${item.kind}\u0000${item.path}`)) continue;
        seenStored.add(`${item.kind}\u0000${item.path}`);
        if (item.kind === "preview") {
          let info: { size: number; previewKind?: string; openPolicy?: string } | null = null;
          try { info = await inspectPreviewMetadata(item.path, generation); } catch {}
          if (!nav.isCurrentWorkspace(root, generation)) return false;
          if (info) restored.push(makePreviewTab(item.path, absoluteBaseName(item.path), info.size, { generation, previewKind: info.previewKind, openPolicy: info.openPolicy }));
          continue;
        }
        let text: string;
        try { text = await readFile(item.path); } catch { if (!nav.isCurrentWorkspace(root, generation)) return false; continue; }
        if (!nav.isCurrentWorkspace(root, generation)) return false;
        const snapshot = item.selection !== undefined || item.scrollTopLine !== undefined
          ? markRaw({ selection: (item.selection as SavedSelection | null) ?? null, history: null, scrollTopLine: item.scrollTopLine ?? null, scrollTopOffset: item.scrollTopOffset ?? null })
          : null;
        restored.push(makeMarkdownTab("workspace", item.path, absoluteBaseName(item.path), text, { generation, snapshot }));
      }
      if (!nav.isCurrentWorkspace(root, generation)) return false;
      let active = restored.find((t) => t.path === stored.active) ?? restored[0] ?? null;
      if (active && interruptedOpening?.kind === "workspace" && interruptedOpening.root === root && interruptedOpening.path === active.path) {
        const skippedName = absoluteBaseName(active.path), skippedPreview = active.kind === "preview";
        interruptedOpening = null;
        active = restored.find((t) => t.path !== active!.path) ?? null;
        showNotice(
          `上次打开“${skippedName}”时异常退出，已跳过自动载入`, "danger", NOTICE_DETAIL_DURATION_MS,
          skippedPreview ? "可先用外部应用检查该文件，再点击标签页手动打开" : "可以先切换到源码模式，再点击该标签页手动打开",
        );
      }
      activePath = active?.path ?? null;
    }

    const merged = [...tabs.value], seen = new Set(merged.filter(isDocumentTab).map((t) => `${t.kind}\u0000${t.path}`));
    for (const tab of restored) {
      if (tab.kind === "workspace" && findOpenWorkspaceTab(root, tab.path, merged)) continue;
      const key = `${tab.kind}\u0000${tab.path}`;
      if (!seen.has(key)) { seen.add(key); merged.push(tab); }
    }
    tabs.value = merged;

    const curActive = findTab(activeTabId.value), curSettings = findSettingsTab();
    const keepSettings = curActive?.kind === "settings" && (
      settingsActive || nav.getTabNavigationRevision() !== startNavRev ||
      nav.getSettingsEntryRevision() !== startSettingsRev || curActive.id !== startActiveId
    );
    if (keepSettings || (curActive && curActive.kind !== "settings" && keepSingle && lastWorkspaceActivePath === null)) {
      if (keepSettings || lastWorkspaceActivePath === null) lastWorkspaceActivePath = activePath;
    } else if (!curActive || curActive.kind === "settings") {
      const active = activePath === null
        ? (merged.filter((t): t is DocumentTabModel => t.kind === "single").at(-1) ?? null)
        : (merged.find((t): t is DocumentTabModel => isDocumentTab(t) && t.path === activePath) ?? findOpenWorkspaceTab(root, activePath, merged) ?? null);
      activeTabId.value = active?.id ?? curSettings?.id ?? null;
      if (active) recordActivatedTab(active);
      else if (curSettings) lastWorkspaceActivePath = activePath;
      let guard: OpeningGuardHandle | null = null;
      if (active?.kind === "workspace" || active?.kind === "preview") {
        guard = openingGuard.begin({ tabId: active.id, kind: "workspace", root, path: active.path, fallbackMs: 4000 });
        await guard.waitReady();
        if (!nav.isCurrentWorkspace(root, generation) || activeTabId.value !== active.id) { guard.cancel(); return true; }
      }
      await mountTabContent(active, true, undefined, guard);
    }
    return true;
  } finally {
    restoringTabs = false;
    if (nav.isCurrentWorkspace(root, generation)) schedulePersistTabs();
  }
}

async function flushClosingRecovery(closing: readonly DocumentTabModel[], failPrefix: string): Promise<boolean> {
  for (const tab of closing) recovery.forgetRecoveryForTab(tab);
  if (await recovery.waitForRecoveryOperations(RECOVERY_OPERATION_TIMEOUT_MS)) return true;
  void recovery.resumeRecoveryCopiesAfterPending(closing);
  showNotice(`${failPrefix}：恢复副本仍在写入`, "danger");
  return false;
}
async function switchToFolder(path: string, markMissingOnAbsent = false): Promise<boolean> {
  if (workspace.value?.root === path) { closeOverlaySidebar(); return true; }
  const closingTabs = tabs.value.filter((t): t is DocumentTabModel => t.kind === "workspace" || t.kind === "preview");
  if (workspace.value !== null) {
    await tabSaving.saveWorkspaceTabs();
    if (closingTabs.length) {
      const problems = closingTabs.flatMap(tabCloseProblems), hadProblems = problems.length > 0;
      const choice = await askDialog({
        title: `切换到“${absoluteBaseName(path)}”`,
        message: `当前文件夹的 ${closingTabs.length} 个标签页会关闭，切回“${rootName.value}”时会恢复这些标签页`,
        details: problems,
        actions: [CANCEL_DIALOG_ACTION, { label: hadProblems ? "放弃更改并切换" : "切换", value: "switch", primary: true, danger: hadProblems }],
      });
      if (choice !== "switch") return false;
    }
    if (!(await flushClosingRecovery(closingTabs, "切换文件夹失败"))) return false;
    await persistTabsNow();
  }
  try {
    const applied = await applyWorkspace(await openFolderAtPath(path));
    if (applied) await recovery.maybeShowRecoveryDialog();
    return applied;
  } catch (error) {
    recovery.resumeRecoveryCopies(closingTabs);
    if (errorText(error) === MISSING_FOLDER_ERROR) { if (markMissingOnAbsent) markMissing(path); showNotice("文件夹已不存在", "danger"); }
    else showFolderOpenFailure(error);
    return false;
  }
}
const startFolderOperation = (op: () => Promise<boolean>): Promise<boolean> =>
  folderOperation ?? (folderOperation = op().finally(() => { folderOperation = null; }));
const chooseFolder = async () => {
  await startFolderOperation(async () => {
    try { const picked = await pickFolder(); return picked.canceled ? false : switchToFolder(picked.path); }
    catch (error) { showFolderOpenFailure(error); return false; }
  });
};
async function closeWorkspace() {
  const cur = workspace.value;
  if (!cur) return false;
  unusedImagesDialog.value = null;
  return startFolderOperation(async () => {
    const closing = tabs.value.filter(isDocumentTab);
    await tabSaving.saveAllTabs();
    const problems = closing.flatMap(tabCloseProblems);
    if (problems.length) {
      const wsCount = closing.filter((t) => t.kind !== "single").length, singleCount = closing.length - wsCount;
      const parts = [
        ...(wsCount ? [`当前文件夹的 ${wsCount} 个标签页会关闭，下次打开“${rootName.value}”时会恢复这些标签页`] : []),
        ...(singleCount ? [`${singleCount} 个单文件标签页会关闭且不会恢复`] : []),
      ];
      const choice = await askDialog({
        title: "关闭工作区？", message: parts.join("；"), details: [...new Set(problems)],
        actions: [CANCEL_DIALOG_ACTION, { label: "放弃更改并关闭工作区", value: "close", primary: true, danger: true }],
      });
      if (choice !== "close") return false;
    }
    await persistTabsNow();
    if (!(await flushClosingRecovery(closing, "关闭工作区失败"))) return false;
    try { await closeWorkspaceInGo(); }
    catch (error) { recovery.resumeRecoveryCopies(closing); showNotice(`关闭工作区失败：${errorText(error)}`, "danger"); return false; }
    closeWorkspaceSearch({ restoreFocus: false });
    for (const tab of closing) if (tab.kind === "single") void releaseSingleFile(tab.path).catch(() => {});
    pruneTabIds(closing.map((t) => t.id));
    stopWatch(); closeCommandPalette(); closePopoverMenus(); cancelPersistTimer(); clearEditor();
    const settingsTab = findSettingsTab();
    tabs.value = settingsTab ? [settingsTab] : []; activeTabId.value = settingsTab?.id ?? null;
    lastActiveDocumentId = null; lastWorkspaceActivePath = null; treeSelection.value = null; closedTabs.value = [];
    clearSnippetCommands();
    workspace.value = null; missingLastFolder.value = null; overlaySidebar.value = false; dropActive.value = false; dragDepth = 0;
    rememberRecent(cur.root);
    await nextTick();
    if (!settingsTab) emptyState.value?.focusOpenFolder();
    return true;
  });
}
const createRenameAccumulator = (): RenameAccumulator => ({
  remappedPreviewIds: new Set(), promotedMarkdownIds: new Set(), closedTabIds: new Set(),
  selfRenamedPreviewEvents: new Map(), demotedPreviewTargets: new Map(), mergedPreviewTargets: new Map(), mergedMarkdownTargets: new Map(),
});

function renameTabPaths(oldPath: string, newPath: string, isDir: boolean, acc = createRenameAccumulator(), sourceEvent?: WorkspaceFileEvent): RenameAccumulator {
  const mergedDuplicateIds = new Set<number>(), activeRoot = workspace.value?.root ?? null;
  const noteSelfEvent = (tabId: number) => {
    if (!sourceEvent) return;
    const set = acc.selfRenamedPreviewEvents.get(tabId) ?? new Set<WorkspaceFileEvent>();
    acc.selfRenamedPreviewEvents.set(tabId, set);
    set.add(sourceEvent);
  };
  const replaceActiveWith = (from: DocumentTabModel, existing: DocumentTabModel, updateLastWsPath = false) => {
    const replaced = activeTabId.value === from.id;
    if (replaced) {
      activeTabId.value = existing.id; lastActiveDocumentId = existing.id;
      if (updateLastWsPath) lastWorkspaceActivePath = existing.path;
    }
    mergedDuplicateIds.add(from.id);
    return replaced;
  };
  const mergeIntoExistingPreview = (tab: DocumentTabModel, updated: string, copyMeta: boolean): boolean => {
    const existing = tabs.value.find(
      (c): c is DocumentTabModel =>
        isDocumentTab(c) && c.kind === "preview" && c.id !== tab.id &&
        !mergedDuplicateIds.has(c.id) && !acc.closedTabIds.has(c.id) && c.path === updated,
    );
    if (!existing) return false;
    if (copyMeta) {
      existing.previewSize = tab.previewSize; existing.previewKind = tab.previewKind; existing.previewOpenPolicy = tab.previewOpenPolicy;
    }
    existing.previewMissing = false;
    const replaced = replaceActiveWith(tab, existing, !copyMeta);
    acc.mergedPreviewTargets.set(existing.id, { target: existing, replacedActive: (acc.mergedPreviewTargets.get(existing.id)?.replacedActive ?? false) || replaced });
    return true;
  };

  for (const tab of tabs.value) {
    if (!isDocumentTab(tab) || tab.kind === "single") continue;
    const updated = remapNestedPath(tab.path, oldPath, newPath, isDir);
    if (updated === null) continue;
    if (tab.kind === "workspace") {
      if (!isVisibleMarkdownWorkspacePath(updated)) {
        if (isDirty(tab)) { markExternalState(tab, "deleted"); tabSaving.clearTabSaveTimer(tab.id); continue; }
        if (hasIgnoredParentDirectory(updated) || hasExcludedWorkspaceEntrySegment(updated)) { acc.closedTabIds.add(tab.id); continue; }
        tabSaving.clearTabTimers(tab.id); recovery.forgetRecoveryForTab(tab);
        if (mergeIntoExistingPreview(tab, updated, false)) continue;
        const wasActive = activeTabId.value === tab.id;
        tab.path = updated; tab.name = absoluteBaseName(updated);
        applyPreviewMeta(tab, { size: 0, folder: previewFolderFor(updated), kind: normalizePreviewKind(undefined, updated, tab.generation), missing: false });
        noteSelfEvent(tab.id);
        acc.demotedPreviewTargets.set(tab.id, { target: tab, wasActive: (acc.demotedPreviewTargets.get(tab.id)?.wasActive ?? false) || wasActive });
        continue;
      }
      recovery.forgetRecoveryForTab(tab);
      tab.path = updated; tab.name = absoluteBaseName(updated);
      if (recovery.needsRecoveryCopy(tab)) recovery.writeRecoveryCopy(tab.id);
      continue;
    }
    if (hasExcludedWorkspaceEntrySegment(updated) || hasNodeModulesParentDirectory(updated) || (!showAllFiles.value && hasHiddenParentDirectory(updated))) {
      acc.closedTabIds.add(tab.id); continue;
    }
    if (activeRoot !== null && isVisibleMarkdownWorkspacePath(updated)) {
      const existingMd = findOpenWorkspaceTab(activeRoot, updated, tabs.value.filter((c) => c.id !== tab.id && !mergedDuplicateIds.has(c.id) && !acc.closedTabIds.has(c.id)));
      if (existingMd) {
        const replaced = replaceActiveWith(tab, existingMd);
        acc.mergedMarkdownTargets.set(existingMd.id, { target: existingMd, replacedActive: (acc.mergedMarkdownTargets.get(existingMd.id)?.replacedActive ?? false) || replaced });
        continue;
      }
    }
    if (mergeIntoExistingPreview(tab, updated, true)) continue;
    tab.path = updated; tab.name = absoluteBaseName(updated);
    tab.previewFolder = previewFolderFor(updated); tab.previewMissing = false;
    acc.remappedPreviewIds.add(tab.id); noteSelfEvent(tab.id);
    if (isVisibleMarkdownWorkspacePath(updated)) acc.promotedMarkdownIds.add(tab.id);
  }

  if (mergedDuplicateIds.size) {
    tabs.value = tabs.value.filter((t) => !mergedDuplicateIds.has(t.id));
    pruneTabIds(mergedDuplicateIds);
  }
  if (lastWorkspaceActivePath !== null) {
    const updated = remapNestedPath(lastWorkspaceActivePath, oldPath, newPath, isDir);
    if (updated !== null) {
      const openAt = (p: string) => tabs.value.some((t) => isDocumentTab(t) && t.kind !== "single" && !acc.closedTabIds.has(t.id) && t.path === p);
      if (openAt(updated)) lastWorkspaceActivePath = updated;
      else if (!openAt(lastWorkspaceActivePath)) lastWorkspaceActivePath = null;
    }
  }
  if (treeSelection.value !== null) {
    const mapped = remapNestedPath(treeSelection.value.path, oldPath, newPath, isDir);
    if (mapped !== null) {
      treeSelection.value = hasExcludedWorkspaceEntrySegment(mapped) || (!showAllFiles.value && !treeSelection.value.isDir && !/\.md$/i.test(mapped))
        ? activeWorkspaceTabSelection()
        : { path: mapped, isDir: treeSelection.value.isDir };
    }
  }
  const root = workspace.value?.root;
  if (root !== undefined) {
    const cur = recentFilesForRoot(root);
    const next = normalizeRecentFiles(cur.flatMap((p) => {
      const u = remapNestedPath(p, oldPath, newPath, isDir);
      return u === null ? [p] : isVisibleMarkdownWorkspacePath(u) ? [u] : [];
    }));
    if (next.length !== cur.length || next.some((p, i) => p !== cur[i])) recentFilesByRoot.value = { ...recentFilesByRoot.value, [root]: next };
  }
  return acc;
}

async function handleWatchEvents(allEvents: readonly WorkspaceFileEvent[]) {
  if (referenceRenamePhase.value !== null) { referenceRenameEvents.push(...allEvents); return; }
  void refreshLinkCompletionFiles();
  const owner = nav.currentWorkspaceContext();
  if (!owner) return;
  const now = Date.now();
  const events = allEvents.filter((e) => {
    if (e.op === "rename" && recentSelfRename && e.oldPath === recentSelfRename.oldPath && e.path === recentSelfRename.newPath && now - recentSelfRename.at < 3000) {
      recentSelfRename = null; return false;
    }
    return true;
  });
  if (!events.length) return;
  await sidebar.value?.refreshFromEvents(events);
  if (!nav.isCurrentWorkspace(owner.root, owner.generation)) return;
  if (referenceRenamePhase.value !== null) { referenceRenameEvents.push(...events); return; }

  const focusWasInDoc = document.activeElement?.closest(".cm-editor, [data-file-preview]") !== null;
  const acc = createRenameAccumulator();
  for (const e of events) {
    if (e.op === "rename" && e.oldPath && e.oldPath !== e.path) renameTabPaths(e.oldPath, e.path, e.isDir, acc, e);
    else if (e.op === "remove" && e.path && workspace.value?.root) {
      const root = workspace.value.root, cur = recentFilesForRoot(root);
      const next = cur.filter((item) => (e.isDir ? !containsRelativePath(e.path, item) : item !== e.path));
      if (next.length !== cur.length) { recentFilesByRoot.value = { ...recentFilesByRoot.value, [root]: next }; schedulePersistTabs(); }
      if (treeSelection.value !== null && (e.isDir ? containsRelativePath(e.path, treeSelection.value.path) : treeSelection.value.path === e.path)) {
        const fallback = activeWorkspaceTabSelection();
        const fallbackRemoved = fallback !== null && events.some((ev) => ev.op === "remove" && Boolean(ev.path) && (ev.isDir ? containsRelativePath(ev.path, fallback.path) : fallback.path === ev.path));
        treeSelection.value = fallback && !fallbackRemoved ? fallback : null;
      }
    }
  }
  if (!(await reconcileRenamedTabs(acc, owner, { focusActive: focusWasInDoc, abortOnReferenceRename: true, refreshRemapped: false }))) return;

  const dirRecovery = events.filter((e) => e.isDir && Boolean(e.path) && (e.op === "create" || e.op === "rename"));
  const previewBase = events.filter((e) => !(e.isDir && e.op === "rename"));
  for (const tab of tabs.value.filter((i): i is DocumentTabModel => i.kind === "preview")) {
    if (acc.mergedPreviewTargets.has(tab.id) || acc.promotedMarkdownIds.has(tab.id) || acc.demotedPreviewTargets.has(tab.id)) continue;
    const ignored = acc.selfRenamedPreviewEvents.get(tab.id);
    const { document: chg } = classifyWatchEvents(ignored ? previewBase.filter((e) => !ignored.has(e)) : previewBase, tab.path, true);
    if (chg === "deleted") tab.previewMissing = true;
    else if (chg === "modified" || (tab.previewMissing === true && !ignored && dirRecovery.some((e) => containsRelativePath(e.path, tab.path)))) {
      void refreshPreviewTabFromDisk(tab.id, owner, { reloadOnFound: true, markMissingIfAbsent: true });
    } else if (ignored) void refreshPreviewTabFromDisk(tab.id, owner, { reloadOnFound: false, markMissingIfAbsent: false });
  }

  const contentEvents = events.filter((e) => e.op !== "rename");
  if (!contentEvents.length) { schedulePersistTabs(); return; }
  for (const tab of tabs.value.filter((i): i is DocumentTabModel => i.kind === "workspace")) {
    if (referenceRenamePhase.value !== null) { referenceRenameEvents.push(...contentEvents); return; }
    const { document: chg } = classifyWatchEvents(contentEvents, tab.path, true);
    if (chg === "deleted") { markExternalState(tab, "deleted"); tabSaving.clearTabSaveTimer(tab.id); }
    else if (chg === "modified") {
      if (tab.externalState === "deleted") markExternalState(tab, "none");
      await handleExternalModification(tab.id);
    }
  }
  schedulePersistTabs();
}

function hasOpenDocumentOverlayDraft(tabId: number): boolean {
  if (frontmatterSession.value?.tabId === tabId || tableDialogState.value?.tabId === tabId || pendingTableDialogTabId === tabId) return true;
  const state = linkImageEditor.value;
  if (!state || !state.session.valid || mountedEditorTabId !== tabId || activeTabId.value !== tabId) return false;
  const dialogEl = document.querySelector<HTMLElement>("[data-link-image-editor]");
  if (!dialogEl) return state.fieldRevision > 0;
  if (linkImageComposingElement) {
    if (linkImageComposingElement.isConnected && dialogEl.contains(linkImageComposingElement)) return true;
    linkImageComposingElement = null;
  }
  const inputs = dialogEl.querySelectorAll<HTMLInputElement>("[data-link-image-fields] input");
  if (inputs.length !== state.initialFields.length * 2) return state.fieldRevision > 0;
  return state.initialFields.some((init, i) => {
    const t = inputs[i * 2] as (HTMLInputElement & { composing?: boolean }) | undefined;
    const u = inputs[i * 2 + 1] as (HTMLInputElement & { composing?: boolean }) | undefined;
    return Boolean(t?.composing || u?.composing) || t?.value !== init.text || u?.value !== init.url;
  });
}

async function handleExternalModification(tabId: number) {
  const tab = findTab(tabId);
  if (!tab || tab.kind !== "workspace" || tab.externalState !== "none") return;
  if (tabSaving.isWriteInFlight(tabId) || isDirty(tab) || hasOpenDocumentOverlayDraft(tabId) || tab.saveError !== null || tab.mixedLineEndings) {
    markExternalState(tab, "modified"); tabSaving.clearTabSaveTimer(tabId); return;
  }
  const seq = nextExternalSeq(tabId);
  const cap = { tab, path: tab.path, gen: tab.generation, rev: tab.revision, text: tab.text, orig: tab.originalText };
  const liveTarget = () => {
    const cur = findTab(tabId);
    return referenceRenamePhase.value === null && seq === externalReadSequence.get(tabId) && cur === cap.tab &&
      cur.kind === "workspace" && cur.path === cap.path && cur.generation === cap.gen && cur.revision === cap.rev &&
      cur.originalText === cap.orig && cur.externalState === "none" && workspace.value?.generation === cap.gen ? cur : null;
  };
  let text: string;
  try { text = await readFile(cap.path); }
  catch { const cur = liveTarget(); if (cur) { markExternalState(cur, "deleted"); tabSaving.clearTabSaveTimer(tabId); } return; }
  const cur = liveTarget();
  if (!cur) return;
  if (cur.text !== cap.text || isDirty(cur) || hasOpenDocumentOverlayDraft(tabId) || cur.saveError !== null || tabSaving.isWriteInFlight(tabId)) {
    markExternalState(cur, "modified"); tabSaving.clearTabSaveTimer(tabId); return;
  }
  applyExternalText(cur, text);
}

function applyExternalText(tab: TabModel, text: string) {
  if (!isEditableTab(tab)) return;
  const active = tab.id === activeTabId.value, oldText = tab.text, normalized = normalizeLineEndings(text);
  if (active) applyingExternal = true;
  else { const mapped = mapSnapshotForReplacement(tab.snapshot, oldText, normalized); tab.snapshot = mapped ? markRaw(mapped) : null; }
  if (largeDocumentDirtyTabId === tab.id) { clearLargeDocumentTimer(); largeDocumentDirtyTabId = null; }
  applyMarkdownContent(tab, text);
  tab.restored = false;
  recovery.forgetRecoveryForTab(tab);
  if (active && editor) replaceEditorDocumentWithMode(tab.text, tab.largeDocument?.tier === "force-source");
  applyingExternal = false;
  if (active) showNotice("已载入磁盘上的新内容", "success", NOTICE_DURATION_MS);
}

async function handleBannerAction(action: Banner["actions"][number]) {
  const tab = currentMarkdown.value;
  if (action === "retry") { if (tab) await tabSaving.saveTab(tab.id, true); }
  else if (action === "load-disk" || action === "use-disk") {
    if (!tab) return;
    const live = () => {
      const c = findTab(tab.id);
      return !c || c.kind !== tab.kind || c.path !== tab.path || (tab.kind === "workspace" && (c.generation !== tab.generation || workspace.value?.generation !== c.generation)) ? null : c;
    };
    try {
      const text = tab.kind === "single" ? await readSingleFile(tab.path) : await readFile(tab.path);
      const cur = live();
      if (cur) applyExternalText(cur, text);
    } catch (error) { if (tab.kind === "single" || live()) showNotice(`读取失败：${errorText(error)}`, "danger"); }
  } else if (action === "keep-mine" && tab) {
    const { revision } = tab;
    tab.externalState = "none"; tab.restored = false;
    void tabSaving.saveTab(tab.id, true, revision);
  } else if (action === "keep-restored") await recovery.keepRestoredContent();
  else if (action === "resave" && tab) {
    if ((await tabSaving.saveTab(tab.id, true, tab.revision)) && tab.kind === "workspace") await sidebar.value?.refreshFolder(relativeParent(tab.path));
  } else if (action === "close-tab") { if (activeTabId.value !== null) await closeTab(activeTabId.value); }
  else if (action === "switch-source") setMode("source");
  else if (action === "dismiss-large-warning" && tab) tab.largeWarningDismissed = true;
}

async function closeTabsById(ids: readonly number[], opts: { record?: boolean } = {}) {
  const closing = new Set(ids);
  if (!closing.size) return;
  const activeBefore = activeTabId.value, activeIndex = tabs.value.findIndex((t) => t.id === activeBefore);
  const activeBeforeSettings = findTab(activeBefore)?.kind === "settings", record = opts.record ?? true;
  for (const tab of tabs.value) {
    if (!closing.has(tab.id)) continue;
    tabSaving.clearTabTimers(tab.id); recovery.forgetRecoveryForTab(tab);
    if (!isDocumentTab(tab)) continue;
    if (tab.kind === "single") void releaseSingleFile(tab.path).catch(() => {});
    else if (record) {
      const closed: ClosedTab = { kind: tab.kind === "preview" ? "preview" : "markdown", path: tab.path, name: tab.name };
      closedTabs.value = [closed, ...closedTabs.value].slice(0, 20);
    }
  }
  tabs.value = tabs.value.filter((t) => !closing.has(t.id));
  pruneTabIds(closing);
  if (activeBefore !== null && closing.has(activeBefore)) {
    if (!tabs.value.length) { activeTabId.value = null; treeSelection.value = null; clearEditor(); }
    else {
      const prev = activeBeforeSettings && lastActiveDocumentId !== null ? tabs.value.find((t) => t.id === lastActiveDocumentId) : undefined;
      const next = prev ?? tabs.value[Math.min(Math.max(activeIndex, 0), tabs.value.length - 1)] ?? tabs.value[0]!;
      activeTabId.value = next.id; recordActivatedTab(next);
      await mountTabContent(next, true);
    }
  }
  schedulePersistTabs();
}

async function confirmAndCloseTabs(targets: TabModel[]) {
  if (!targets.length) return;
  for (const m of targets.filter(isDocumentTab)) {
    if (isDirty(m) && m.externalState === "none" && !m.mixedLineEndings) await tabSaving.saveTab(m.id);
  }
  const curModels = targets.map((m) => findTab(m.id)).filter((m): m is DocumentTabModel => m !== null && isDocumentTab(m));
  const problems = curModels.flatMap(tabCloseProblems);
  if (problems.length) {
    const single = curModels.length === 1 ? curModels[0]! : null;
    const choice = await askDialog({
      title: single ? `关闭“${single.name}”？` : "关闭这些标签页？",
      message: single ? "关闭后，这个标签页中未保存的内容会丢失。" : "以下标签页中的未保存内容会丢失。",
      details: [...new Set(problems)],
      actions: [CANCEL_DIALOG_ACTION, { label: "放弃更改并关闭", value: "close", primary: true, danger: true }],
    });
    if (choice !== "close") return;
  }
  await closeTabsById(targets.map((t) => t.id));
}
const closeTab = async (id: number) => { const t = findTab(id); if (t) await confirmAndCloseTabs([t]); };

async function reopenClosedTab() {
  const ctx = nav.currentWorkspaceContext();
  if (!ctx) return;
  const stillCurrent = () => nav.isCurrentWorkspace(ctx.root, ctx.generation);
  while (closedTabs.value.length) {
    const closed = closedTabs.value.shift()!;
    const existing = tabs.value.find((t): t is DocumentTabModel => isDocumentTab(t) && t.kind !== "single" && t.path === closed.path);
    if (existing) { await activateTab(existing.id); return; }
    if (closed.kind === "preview") {
      let info: { size: number; previewKind?: string; openPolicy?: string } | null = null;
      try { info = await inspectPreviewMetadata(closed.path, ctx.generation); } catch {}
      if (!stillCurrent()) return;
      if (info) { await openPreviewEntry({ path: closed.path, name: absoluteBaseName(closed.path), ...info }, { context: ctx }); return; }
      continue;
    }
    if (await openWorkspaceFile(closed.path, absoluteBaseName(closed.path), { silent: true, reveal: false })) return;
    if (!stillCurrent()) return;
  }
  if (stillCurrent()) showNotice("没有可重新打开的标签页", "muted");
}

async function openSingleFile(path: string, name: string, offerId = ""): Promise<boolean> {
  const activationRev = nav.getOrdinaryOpenActivationRevision(), ctx = nav.currentWorkspaceContext();
  if (ctx && isInFolder(ctx.root, path)) return openWorkspaceFile(relativePath(ctx.root, path), name);
  const findOpenSingle = (p: string) => tabs.value.find((t) => t.kind === "single" && t.path === p);
  const existing = findOpenSingle(path);
  if (existing) return activationRev === nav.getOrdinaryOpenActivationRevision() ? (await activateTab(existing.id), true) : false;

  return coalescePendingTask(openingTabs, openingSingleRequests, `single\u0000\u0000${path}`, activationRev, async (reqs) => {
    const abortIfStale = async (p: string): Promise<boolean> => {
      if (nav.latestCurrentSingleOpenRequest(reqs) !== undefined) return false;
      if (!findOpenSingle(p)) await releaseSingleFile(p).catch(() => {});
      return true;
    };
    let file;
    try { file = await acceptSingleFile(path, offerId); }
    catch (error) {
      if (reqs.some((rev) => rev === nav.getOrdinaryOpenActivationRevision())) showNotice(`无法打开文件：${errorText(error)}`, "danger");
      return false;
    }
    if (await abortIfStale(file.path)) return false;
    const alreadyOpen = findOpenSingle(file.path);
    if (alreadyOpen) { await activateTab(alreadyOpen.id); return true; }
    let text: string;
    try { text = await readSingleFile(file.path); }
    catch (error) {
      if (!findOpenSingle(file.path)) {
        await releaseSingleFile(file.path).catch(() => {});
        if (nav.latestCurrentSingleOpenRequest(reqs) !== undefined) showNotice(`读取失败：${errorText(error)}`, "danger");
      }
      return false;
    }
    if (await abortIfStale(file.path)) return false;
    const cur = findOpenSingle(file.path);
    if (cur) { await activateTab(cur.id); return true; }
    const tab = makeMarkdownTab("single", file.path, file.name || name, text);
    insertTab(tab);
    await activateTab(tab.id);
    return true;
  });
}

async function runWorkspaceShellAction(label: string, action: (generation: number) => Promise<void>) {
  const cur = workspace.value;
  if (cur) { try { await action(cur.generation); } catch (error) { showNotice(`${label}：${errorText(error)}`, "danger"); } }
}

async function askOpenSingleFile(path: string, offerId: string) {
  const parent = absoluteParent(path);
  const canOpenFolder = Boolean(parent && parent !== "/" && !/^[a-zA-Z]:[\\/]?$/.test(parent) && (!homeDir.value || !sameFilePath(parent, homeDir.value)));
  const choice = await askDialog({
    title: "这个文件不在已打开的文件夹中",
    message: "选择只打开这个文件，或把它所在的文件夹作为工作区打开。",
    details: [path],
    actions: [
      { label: "只打开这个文件", value: "single", autofocus: true },
      { label: "打开所在文件夹", value: "folder", disabled: !canOpenFolder },
      { label: "取消", value: "cancel" },
    ],
  });
  if (choice === "single") await openSingleFile(path, absoluteBaseName(path), offerId);
  else if (choice === "folder" && canOpenFolder && (await startFolderOperation(() => switchToFolder(parent)))) await openPathInWorkspace(path);
}

async function openPathInWorkspace(path: string, offerId = "") {
  const ctx = nav.currentWorkspaceContext();
  if (!ctx || !isInFolder(ctx.root, path)) { await askOpenSingleFile(path, offerId); return; }
  const rel = relativePath(ctx.root, path);
  if (/\.md$/i.test(path)) { await openWorkspaceFile(rel, absoluteBaseName(path)); return; }
  let info: { size: number; previewKind?: string; openPolicy?: string } | null = null;
  try { info = await inspectPreviewMetadata(rel, ctx.generation); } catch {}
  if (nav.isCurrentWorkspace(ctx.root, ctx.generation)) {
    await openPreviewEntry({ path: rel, name: absoluteBaseName(path), size: info?.size ?? 0, previewKind: info?.previewKind, openPolicy: info?.openPolicy }, { context: ctx });
  }
}

async function receiveOpenedFiles() {
  if (referenceRenamePhase.value !== null) { pendingOpenSignal = true; return; }
  openedFilesQueue = openedFilesQueue.then(async () => {
    await recovery.waitForDialogClosed();
    for (const item of await runAfterReferenceRename(takePendingOpenedEntries)) {
      try {
        await recovery.waitForDialogClosed();
        await runAfterReferenceRename(async () => {
          const root = workspace.value?.root;
          if (root && isInFolder(root, item.path)) { await openPathInWorkspace(item.path, item.offerId); return; }
          const parent = absoluteParent(item.path);
          if (recentFolders.value.some((i) => sameFilePath(i, parent)) && (!root || !sameFilePath(parent, root))) {
            if (await startFolderOperation(() => switchToFolder(parent))) await openPathInWorkspace(item.path, item.offerId);
            return;
          }
          await askOpenSingleFile(item.path, item.offerId);
        });
      } catch {}
      finally { await dismissOfferedFile(item.path, item.offerId).catch(() => {}); }
    }
  }).catch(() => {});
  await openedFilesQueue;
}

function handleEditCommand(event: Event) {
  const cmd = (event as CustomEvent<unknown>).detail;
  if (cmd !== "undo" && cmd !== "redo" && cmd !== "paste-plain") return;
  const activeEl = document.activeElement, modalBlocking = isAnyModalBlocking({ includeDocumentDialog: true });
  const isTextField = activeEl instanceof HTMLTextAreaElement || (activeEl instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(activeEl.type.toLowerCase()));
  const textField = isTextField && (!modalBlocking || activeEl.closest('[role="dialog"][aria-modal="true"]') !== null) ? activeEl : null;
  if (modalBlocking) {
    if (textField) {
      if (cmd === "paste-plain") void pastePlainTextIntoInput(textField);
      else if (typeof document.execCommand === "function") document.execCommand(cmd);
    }
    return;
  }
  const target = editor;
  if ((cmd === "paste-plain" && target && isTaskCheckboxFocused(target.view)) || target?.view.compositionStarted) return;
  const editorFocused = target !== null && (target.view.hasFocus || target.view.dom.contains(activeEl));
  if (cmd === "paste-plain") {
    if (editorFocused) void pastePlainText(); else if (textField) void pastePlainTextIntoInput(textField);
  } else if (!editorFocused) {
    if (typeof document.execCommand === "function") document.execCommand(cmd);
  } else if (cmd === "undo") target.undo();
  else target.redo();
}

const runChromeCommand = (id: string) => {
  if (isAnyModalBlocking({ includeDocumentDialog: true })) return;
  const cmd = getCommand(id);
  if (cmd && cmd.scope === "app" && commandContextAllows(cmd)) cmd.run(commandContext(editor?.view ?? null));
};
function runToolbarCommand(id: string) {
  if (editorComposing.value || isAnyModalBlocking({ includeDocumentDialog: true }) || !editor) return;
  const cmd = getCommand(id);
  if (!cmd || cmd.scope !== "editor" || !commandContextAllows(cmd)) return;
  cmd.run(commandContext(editor.view));
  if (cmd.id !== "format.link") editor.focus();
}
const dragHasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");
const preventWindowDragNavigation = (e: DragEvent) => e.preventDefault();
function handleDragEnter(e: DragEvent) {
  if (appReady && startState.value && dragHasFiles(e)) { e.preventDefault(); dragDepth += 1; dropActive.value = true; }
}
function handleDragOver(e: DragEvent) {
  e.preventDefault();
  if (appReady && startState.value && dragHasFiles(e)) { if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; dropActive.value = true; }
}
const handleDragLeave = () => { if (startState.value && (dragDepth = Math.max(0, dragDepth - 1)) === 0) dropActive.value = false; };
const handleDomDrop = (e: DragEvent) => { e.preventDefault(); dragDepth = 0; dropActive.value = false; };
async function handleFolderDrop(drop: AssetDrop) {
  if (!appReady || !startState.value || isAnyModalBlocking({ includeRecoveryChecking: true })) return;
  dropActive.value = false;
  if (drop.folderToken === undefined) { showNotice("只能拖入一个文件夹", "muted"); return; }
  await startFolderOperation(async () => {
    try {
      const applied = await applyWorkspace(await openDroppedFolderInGo(drop.folderToken!));
      if (applied) await recovery.maybeShowRecoveryDialog();
      return applied;
    } catch (error) { showFolderOpenFailure(error); return false; }
  });
}
function refreshFormatToolbarState() {
  formatToolbarState.value = !editor || !formatToolbarVisible.value ? EMPTY_FORMAT_TOOLBAR_STATE : formatToolbarStateFor(editor.view.state);
}
const findSettingsTab = (): SettingsTabModel | null => tabs.value.find((t): t is SettingsTabModel => t.kind === "settings") ?? null;
function openSettings() {
  nav.noteExplicitSettingsEntry(); closeOverlaySidebar(); void settings.retrySettingsBaseline();
  const existing = findSettingsTab();
  if (existing) {
    if (activeTabId.value === existing.id) {
      treeSelection.value = null; nav.invalidateOlderOrdinaryOpens(); pendingSettingsFocus = true;
      void nextTick(() => { if (settingsView.value && canAutoFocusSettings.value) { pendingSettingsFocus = false; settingsView.value.focusEntry(); } });
    } else void activateTab(existing.id);
    return;
  }
  const tab: SettingsTabModel = { id: nextTabId++, kind: "settings" };
  insertTab(tab); void activateTab(tab.id);
}
const canAutoFocusSettings = computed(() => currentSettings.value !== null && !isAnyModalBlocking({ includeDocumentDialog: true }) && paletteSession.value === null);
const canAutoFocusWorkspaceSearch = computed(() =>
  pendingWorkspaceSearchFocus.value && searchOpen.value && sidebarShown.value && !isAnyModalBlocking({ includeDocumentDialog: true }) && paletteSession.value === null,
);
function requestWorkspaceSearch() {
  if (workspace.value && !isAnyModalBlocking({ includeRecoveryChecking: true })) { pendingWorkspaceSearchFocus.value = true; openWorkspaceSearch(); }
}
watch([searchOpen, sidebarShown, activeTabId, () => isAnyModalBlocking({ includeDocumentDialog: true }), () => paletteSession.value !== null] as const, ([open, shown, tabId, blocked, inPalette], prev) => {
  if (!open || !shown || blocked || inPalette || (prev && prev[2] !== tabId)) pendingWorkspaceSearchFocus.value = false;
});
watch([settingsView, canAutoFocusSettings] as const, ([inst, canFocus]) => {
  if (!canFocus) pendingSettingsFocus = false;
  else if (inst && pendingSettingsFocus) { pendingSettingsFocus = false; inst.focusEntry(); }
}, { flush: "post" });
watch([outlinePanel, outlineDisplayed, outlinePanelFixed, activeTabId, () => isAnyModalBlocking({ includeDocumentDialog: true }), () => paletteSession.value !== null] as const, ([inst, displayed, fixed, tabId, blocked, inPalette]) => {
  if (!pendingOutlineFocus || !displayed || fixed || blocked || inPalette || tabId !== pendingOutlineFocus.tabId) pendingOutlineFocus = null;
  else if (inst) { pendingOutlineFocus = null; inst.focusActiveHeading(); }
}, { flush: "post" });
async function runCheckForUpdates() {
  try { await checkForUpdatesInGo(); } catch (error) { showNotice("检查更新失败", "danger", undefined, errorText(error)); }
}
function closeLinkImageEditor(opts: { restoreFocus?: boolean } = {}) {
  const state = linkImageEditor.value;
  if (!state) return;
  linkImageComposingElement = null; linkImageEditorRevision += 1; linkImageEditor.value = null; state.session.dispose();
  linkImageFocus.restoreOnNextTick({ restoreFocus: opts.restoreFocus, onlyIfUnfocused: true, fallback: () => editor?.focus() });
}
function handleEditLinkImage(session: LinkImageEditorSession | null) {
  if (!session) { closeLinkImageEditor(); return; }
  linkImageComposingElement = null; linkImageEditorRevision += 1; closePopoverMenus();
  linkImageFocus.capture(editor?.view.contentDOM ?? null);
  linkImageEditor.value = { id: nextLinkImageEditorID++, session, initialFields: session.fields, fieldRevision: 0 };
}
const linkImageRevealPath = (path: string): string | null =>
  currentMarkdown.value?.kind === "workspace" && workspace.value ? resolveLocalImagePath(path, currentMarkdown.value.path) : null;
async function revealLinkImage(path: string) {
  const local = linkImageRevealPath(path), cur = workspace.value;
  if (local && cur) { try { await revealImage(local, cur.generation); } catch (error) { showNotice(`显示图片失败：${errorText(error)}`, "danger"); } }
}

async function jumpToHeading(view: EditorView, fragment: string, current: () => boolean): Promise<"found" | "missing" | "pending" | "stale"> {
  if (!current()) return "stale";
  if (fragment === "") { focusEditorRange(view, 0, 0, "start", false); return "found"; }
  let extraction = extractHeadingsWithStatus(view.state);
  if (!extraction.complete) {
    const loading = pendingHeadingScanner();
    if (loading) {
      await loading.catch(() => {});
      if (!current() || isEditorActivelyComposing()) return "stale";
      extraction = extractHeadingsWithStatus(view.state);
    }
  }
  if (!extraction.complete) {
    await new Promise<void>((r) => setTimeout(r, 0));
    if (!current() || isEditorActivelyComposing()) return "stale";
    extraction = extractHeadingsWithStatus(view.state);
  }
  if (!extraction.complete) { if (current()) showNotice("标题仍在解析，请稍后重试", "muted"); return "pending"; }
  const heading = findHeadingByFragment(extraction.headings, fragment);
  if (!heading) { if (current()) showNotice("找不到标题", "danger"); return "missing"; }
  if (!current() || isEditorActivelyComposing()) return "stale";
  focusEditorRange(view, heading.position);
  return "found";
}

function previewLinkErrorNotice(error: unknown): string {
  const msg = errorText(error).toLowerCase();
  if (msg.includes("symbolic link")) return "不支持打开符号链接";
  if (msg.includes("not a regular file") || msg.includes("is a directory")) return "无法打开文件夹链接";
  if (msg.includes("ignored") || msg.includes("hidden system item")) return "只支持工作区可见目录内的文件链接";
  return /no such file|does not exist|not exist|cannot find/.test(msg) ? "文件不存在" : "无法打开这个文件";
}

async function openLinkAddress(sourceAddress: string, opts: { fromDialog?: boolean } = {}) {
  const sourceTab = currentMarkdown.value, sourceEditor = editor;
  if (!sourceTab || !sourceEditor) return;
  const navigationIntent = nav.beginWorkspaceNavigationIntent(), source = nav.captureNavigationSource(navigationIntent);
  if (opts.fromDialog && source.dialog.id === null) return;
  const seq = nav.nextLinkNavigationSequence();
  const sourceCurrent = () => nav.isLinkNavigationSequenceCurrent(seq) && nav.navigationSourceCurrent(source);
  const { workspaceRoot: sourceRoot, workspaceGeneration: sourceGen } = source;
  const dest = classifyLinkDestination(sourceAddress, { kind: sourceTab.kind === "workspace" ? "workspace" : "single", path: sourceTab.path, root: sourceRoot });
  const closeIfDialog = (extra = true) => { if (extra && opts.fromDialog && nav.sourceDialogCurrent(source)) closeLinkImageEditor({ restoreFocus: false }); };

  if (dest.kind === "empty") { showNotice("链接地址为空", "muted"); return; }
  if (dest.kind === "unsupported") { showNotice(dest.message, "danger"); return; }
  if (dest.kind === "external") {
    try { await openExternalURL(dest.url); } catch (error) { if (sourceCurrent()) showNotice(`打开链接失败：${errorText(error)}`, "danger"); }
    return;
  }
  if (dest.kind === "fragment") {
    if (sourceCurrent()) closeIfDialog((await jumpToHeading(sourceEditor.view, dest.fragment, sourceCurrent)) === "found");
    return;
  }
  if (sourceRoot === null || sourceGen === 0) return;
  if (dest.kind === "workspace-file") {
    const ordinaryRev = nav.getOrdinaryOpenActivationRevision(), ctx = { root: sourceRoot, generation: sourceGen };
    const isCurrent = () => sourceCurrent() && nav.isLinkNavigationSequenceCurrent(seq) && nav.getOrdinaryOpenActivationRevision() === ordinaryRev && nav.isCurrentWorkspace(sourceRoot, sourceGen);
    const dialogCurrent = opts.fromDialog === true ? () => nav.sourceDialogCurrent(source) : null;
    if (!isCurrent()) return;
    const existing = tabs.value.find((t): t is DocumentTabModel => isDocumentTab(t) && t.kind === "preview" && t.path === dest.path);
    if (existing) {
      if (dialogCurrent?.()) closeLinkImageEditor({ restoreFocus: false });
      await openPreviewEntry({ path: dest.path, name: existing.name, size: existing.previewSize ?? 0 }, { context: ctx });
      return;
    }
    await coalescePendingTask(pendingPreviewLinkTasks, pendingPreviewLinkRequests, `preview\u0000${ctx.root}\u0000${ctx.generation}\u0000${dest.path}`, { isCurrent, dialogCurrent }, async (reqs) => {
      let info;
      try { info = await inspectVisibleFile(dest.path, ctx.generation); }
      catch (error) { if ([...reqs].reverse().some((r) => r.isCurrent())) showNotice(previewLinkErrorNotice(error), "danger"); return false; }
      const winner = [...reqs].reverse().find((r) => r.isCurrent());
      if (!winner || !nav.isCurrentWorkspace(ctx.root, ctx.generation)) return false;
      if (winner.dialogCurrent?.()) closeLinkImageEditor({ restoreFocus: false });
      return openPreviewEntry({ path: info.path, name: info.name, size: info.size, previewKind: info.previewKind, openPolicy: info.openPolicy }, { context: ctx });
    });
    return;
  }
  let activation: WorkspaceActivation | null = null;
  const opened = await openWorkspaceFile(dest.path, undefined, {
    reveal: false, isRequestCurrent: sourceCurrent, navigationIntent, onHandoff: (g) => { activation = g; },
  });
  if (!opened || !activation || !nav.workspaceActivationCurrent(activation) || !nav.isLinkNavigationSequenceCurrent(seq) || !nav.isCurrentWorkspace(sourceRoot, sourceGen) || !isTabForWorkspacePath(activation, sourceRoot, dest.path)) return;
  const granted: WorkspaceActivation = activation;
  if (dest.fragment === null) { closeIfDialog(nav.workspaceActivationCurrent(granted)); return; }
  const found = (await jumpToHeading(granted.view, dest.fragment, () => nav.workspaceActivationCurrent(granted))) === "found";
  closeIfDialog(found && nav.workspaceActivationCurrent(granted));
}

const extractPaletteHeadings = (): HeadingExtraction =>
  currentMarkdown.value && editor ? extractHeadingsWithStatus(editor.view.state) : { headings: [], complete: true };

function hydratePendingPaletteHeadings(session: PaletteSession) {
  const loading = session.headingsTruncated ? pendingHeadingScanner() : null;
  if (!loading) return;
  const liveSession = () => {
    const l = paletteSession.value, t = currentMarkdown.value;
    return l && l.id === session.id && l.tabId === session.tabId && l.doc === session.doc && l.headingsTruncated && t?.id === l.tabId && editor?.view.state.doc === l.doc ? l : null;
  };
  void loading.then(
    () => {
      const live = liveSession();
      if (!live) return;
      const res = extractPaletteHeadings();
      paletteSession.value = { ...live, headings: res.headings, headingsLoaded: true, headingsTruncated: !res.complete };
    },
    () => { const live = liveSession(); if (live) paletteSession.value = { ...live, headingsLoaded: false }; },
  );
}

function openCommandPalette(mode: CommandPaletteMode) {
  if (isAnyModalBlocking({ includeRecoveryChecking: true, includeDomModal: true }) || paletteSession.value) return;
  paletteFocus.capture();
  closePalettePopovers();
  const tab = currentMarkdown.value, activeEd = tab ? editor : null;
  const headingRes = mode === "heading" ? extractPaletteHeadings() : null;
  const nextSession: PaletteSession = {
    id: ++nextPaletteSessionId, mode, tabId: tab?.id ?? null, doc: activeEd?.view.state.doc ?? null,
    selection: activeEd ? (activeEd.view.state.selection.toJSON() as SavedSelection) : null,
    headings: headingRes?.headings ?? [], headingsLoaded: mode === "heading" || !activeEd,
    headingsTruncated: headingRes !== null && !headingRes.complete,
    recentFiles: [...recentFilesForRoot(workspace.value?.root ?? "")], recentCommandIds: readRecentCommandIds(),
  };
  paletteSession.value = nextSession;
  hydratePendingPaletteHeadings(nextSession);
  void refreshSnippetCommands();
}

function handlePaletteModeChange(mode: CommandPaletteMode) {
  const s = paletteSession.value;
  if (!s) return;
  const switched = s.mode === mode ? s : { ...s, mode };
  if (mode !== "heading" || s.headingsLoaded) { if (switched !== s) paletteSession.value = switched; return; }
  const res = extractPaletteHeadings();
  const nextSession: PaletteSession = { ...switched, headings: res.headings, headingsLoaded: true, headingsTruncated: !res.complete };
  paletteSession.value = nextSession;
  hydratePendingPaletteHeadings(nextSession);
}
function closeCommandPalette() { if (paletteSession.value) { paletteSession.value = null; clearSnippetCommands(); } }

async function openSearchResult(target: SearchOpenTarget): Promise<boolean> {
  const cur = workspace.value;
  if (!cur || cur.generation !== target.generation) { showNotice("工作区已切换，请重新搜索", "danger"); return false; }
  const { root, generation } = cur, navigationIntent = nav.beginWorkspaceNavigationIntent();
  const source = nav.captureNavigationSource(navigationIntent), searchSeq = nav.nextSearchNavigationSequence();
  let activation: WorkspaceActivation | null = null;
  const opened = await openWorkspaceFile(target.line.path, undefined, {
    reveal: false, navigationIntent, onHandoff: (g) => { activation = g; },
    isRequestCurrent: () => nav.isSearchNavigationSequenceCurrent(searchSeq) && nav.navigationSourceCurrent(source),
  });
  if (!opened || !activation || !nav.workspaceActivationCurrent(activation) || !nav.isSearchNavigationSequenceCurrent(searchSeq) || !nav.isCurrentWorkspace(root, generation)) return false;
  const granted: WorkspaceActivation = activation;
  if (granted.workspaceRoot !== root || granted.workspaceGeneration !== generation || !isTabForWorkspacePath(granted, root, target.line.path)) return false;
  const located = locateSearchMatch(granted.text, target.line, target.match);
  if (!located) { if (nav.workspaceActivationCurrent(granted)) showNotice("搜索结果已过期，请重新搜索", "danger"); return false; }
  if (!nav.workspaceActivationCurrent(granted)) return false;
  focusEditorRange(granted.view, located.from, located.to, "center");
  return true;
}

function commandContext(view: CommandContext["view"]): CommandContext {
  return {
    view, platform: platform.value,
    app: {
      chooseFolder: () => void chooseFolder(), newFile: () => void newFile(), newFolder: () => void newFolder(),
      saveCurrent: () => { if (currentMarkdown.value) void tabSaving.saveTab(currentMarkdown.value.id); },
      toggleSidebar, toggleOutline, toggleComparison,
      toggleFocusMode: () => updateWritingPreference({ focusMode: !writingPreference.value.focusMode }),
      toggleTypewriterMode: () => updateWritingPreference({ typewriterMode: !writingPreference.value.typewriterMode }),
      editFrontmatter: openFrontmatter,
      exportHTML: () => exportCurrentDocument("html"), exportPDF: () => exportCurrentDocument("pdf"), copyRichText: () => exportCurrentDocument("rich"),
      pastePlainText, cleanupUnusedImages, setFormatToolbarVisible, setMode, toggleTheme,
      openSettings, checkForUpdates: runCheckForUpdates,
      closeActiveTab: () => { if (activeTabId.value !== null) void closeTab(activeTabId.value); },
      closeWorkspace: () => void closeWorkspace(),
      collapseAllFolders: () => {
        const cur = workspace.value;
        if (!cur) return;
        if (!sidebar.value?.collapseAll()) {
          if (treeSelection.value && (treeSelection.value.isDir || relativeParent(treeSelection.value.path) !== ".")) treeSelection.value = null;
          expandedByRoot.value = { ...expandedByRoot.value, [cur.root]: [] };
          void setExpandedFolders(cur.root, []).catch(() => {});
        }
      },
      revealWorkspace: () => void runWorkspaceShellAction("无法显示", (gen) => revealEntry(".", gen)),
      reopenClosedTab: () => void reopenClosedTab(),
      nextTab: () => { void cycleTab(1); }, previousTab: () => { void cycleTab(-1); },
      openCommandPalette, openWorkspaceSearch: requestWorkspaceSearch,
    },
  };
}

let paletteCommandReturnFocus: HTMLElement | null = null;

async function runPaletteCommand(id: string) {
  const session = paletteSession.value;
  if (!session) return;
  const cmd = getCommand(id, paletteMenuCommands.value);
  const isSnippet = cmd !== undefined && cmd !== getCommand(id), sourceWs = workspace.value;
  const origin = paletteFocus.peek();
  closeCommandPalette();
  await nextTick();
  if (!cmd || cmd.scope === "file-tree" || !commandContextAllows(cmd)) return;
  if (isSnippet && (!workspace.value || !sourceWs || workspace.value.root !== sourceWs.root || workspace.value.generation !== sourceWs.generation)) return;
  let view: EditorView | null = null;
  if (cmd.scope === "editor") {
    if (session.tabId === null || activeTabId.value !== session.tabId || !editor || !session.doc || editor.view.state.doc !== session.doc) return;
    view = editor.view;
    view.focus();
    if (session.selection?.ranges.length) {
      const norm = normalizeSnapshotSelection(session.selection, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.create(norm.ranges.map((r) => EditorSelection.range(r.anchor, r.head)), norm.main) });
    }
  }
  paletteCommandReturnFocus = origin;
  try {
    if (cmd.run(commandContext(view))) rememberRecentCommandId(cmd.id);
  } finally {
    paletteCommandReturnFocus = null;
  }
}

function documentDialogOpen(): boolean {
  return referenceRenamePhase.value !== null || frontmatterSession.value !== null || tableDialogState.value !== null || unusedImagesDialog.value !== null;
}
function handleEditTable(session: TableEditorSession | null) {
  if (!session) { tableDialogOpenSequence += 1; pendingTableDialogTabId = null; tableDialogState.value = null; return; }
  const tab = currentMarkdown.value;
  if (!tab || editor?.view !== session.view || isAppModalOpen() || referenceRenamePhase.value !== null || frontmatterSession.value !== null) {
    session.dispose(); return;
  }
  const req = ++tableDialogOpenSequence;
  const openResolved = () => {
    pendingTableDialogTabId = null;
    closePopovers({ linkImage: true, slash: true, modeMenu: true, formatToolbar: true, outline: "focus-toggle", palette: true, find: "keep-focus" });
    tableDialogState.value = { id: nextTableDialogId++, tabId: tab.id, session };
  };
  if (tableDialogComponent.value) { openResolved(); return; }
  pendingTableDialogTabId = tab.id;
  void ensureDialogComponent(tableDialogComponent, () => import("./components/TableDialog.vue")).then(
    () => {
      if (req !== tableDialogOpenSequence || !session.valid || currentMarkdown.value?.id !== tab.id || editor?.view !== session.view || isAnyModalBlocking({ includeDocumentDialog: true })) {
        if (req === tableDialogOpenSequence) pendingTableDialogTabId = null;
        session.dispose();
      } else openResolved();
    },
    (cause) => {
      if (req === tableDialogOpenSequence) pendingTableDialogTabId = null;
      session.dispose(); showNotice(`无法打开编辑表格：${errorText(cause)}`, "danger");
    },
  );
}
function finishTableDialog(action: (session: TableEditorSession) => void) {
  const cur = tableDialogState.value;
  if (!cur) return;
  tableDialogState.value = null; action(cur.session);
  void nextTick(() => {
    if (currentMarkdown.value?.id === cur.tabId && editor?.view === cur.session.view && !isAnyModalBlocking({ includeDocumentDialog: true }) && !paletteSession.value) cur.session.view.focus();
  });
}
const ensureSidebarOpen = () => { if (!sidebarShown.value) { if (isWide.value) sidebarOpen.value = true; else overlaySidebar.value = true; } };
async function startWorkspaceCreate(kind: "create-file" | "create-folder", triggerEl?: HTMLElement | null) {
  if (!workspace.value) return;
  const active = document.activeElement;
  const activeControl = active instanceof HTMLElement && active !== document.body && active !== document.documentElement ? active : null;
  const returnFocus = triggerEl ?? paletteCommandReturnFocus ?? activeControl;
  const targetDir = (searchOpen.value ? undefined : sidebar.value?.resolveCreateTargetDir()) ?? targetDirectoryForSelection(treeSelection.value);
  if (searchOpen.value) { closeWorkspaceSearch({ restoreFocus: false }); await nextTick(); }
  ensureSidebarOpen(); await nextTick();
  await sidebar.value?.startCreate(kind, targetDir, returnFocus);
}
const newFile = (triggerEl?: HTMLElement | null) => startWorkspaceCreate("create-file", triggerEl);
const newFolder = (triggerEl?: HTMLElement | null) => startWorkspaceCreate("create-folder", triggerEl);

async function reconcileRenamedTabs(
  acc: RenameAccumulator, owner: WorkspaceState,
  opts: { focusActive?: boolean; abortOnReferenceRename?: boolean; refreshRemapped?: boolean } = {},
): Promise<boolean> {
  const focusActive = opts.focusActive ?? false;
  if (acc.closedTabIds.size) {
    await closeTabsById([...acc.closedTabIds], { record: false });
    if (!nav.isCurrentWorkspace(owner.root, owner.generation) || (opts.abortOnReferenceRename && referenceRenamePhase.value !== null)) return false;
  }
  const activateAndRefreshPreview = (target: DocumentTabModel, shouldActivate: boolean) => {
    if (shouldActivate && activeTabId.value === target.id) { clearEditor(); activatePreviewTab(target, focusActive); }
    void refreshPreviewTabFromDisk(target.id, owner, { reloadOnFound: true, markMissingIfAbsent: true });
  };
  for (const { target, wasActive } of acc.demotedPreviewTargets.values()) {
    if (!acc.closedTabIds.has(target.id) && !acc.promotedMarkdownIds.has(target.id) && !acc.mergedPreviewTargets.has(target.id)) activateAndRefreshPreview(target, wasActive);
  }
  for (const tabId of acc.promotedMarkdownIds) if (!acc.closedTabIds.has(tabId)) void promotePreviewTabToMarkdown(tabId, owner, focusActive);
  for (const { target, replacedActive } of acc.mergedMarkdownTargets.values()) {
    if (acc.closedTabIds.has(target.id)) continue;
    if (replacedActive && activeTabId.value === target.id) void mountActive(focusActive);
    if (target.kind === "workspace") void handleExternalModification(target.id);
  }
  for (const { target, replacedActive } of acc.mergedPreviewTargets.values()) {
    if (!acc.closedTabIds.has(target.id)) activateAndRefreshPreview(target, replacedActive);
  }
  if (opts.refreshRemapped !== false) {
    for (const tabId of acc.remappedPreviewIds) {
      if (!acc.closedTabIds.has(tabId) && !acc.promotedMarkdownIds.has(tabId)) void refreshPreviewTabFromDisk(tabId, owner, { reloadOnFound: false, markMissingIfAbsent: false });
    }
  }
  return true;
}

async function renameWithDocumentReferences(oldPath: string, name: string, isDir: boolean): Promise<string> {
  const owner = workspace.value;
  if (!owner || referenceRenamePhase.value !== null || isAppModalOpen() || editorComposing.value) throw new Error("请先结束当前操作后重试重命名。");
  const newPath = oldPath.slice(0, oldPath.lastIndexOf("/") + 1) + name;
  let releaseBarrier!: () => void;
  referenceRenameBarrier = new Promise<void>((resolve) => { releaseBarrier = resolve; });
  referenceRenamePhase.value = "preparing";
  editor?.setReadOnly(true);
  for (const tab of tabs.value) {
    tabSaving.clearTabSaveTimer(tab.id);
    if (tab.kind === "workspace") nextExternalSeq(tab.id);
  }
  let executionStarted = false, executionCompleted = false;
  const currentOwner = () => workspace.value?.root === owner.root && workspace.value?.generation === owner.generation;
  const assertOwner = () => { if (!currentOwner()) throw new Error("工作区已变化，请重试。"); };
  const pauseTab = (tab: DocumentTabModel, state: "modified" | "deleted" = "modified") => {
    markExternalState(tab, state); tabSaving.clearTabSaveTimer(tab.id); tab.savePhase = "paused";
  };
  try {
    await tabSaving.waitForSaveQueue();
    assertOwner();
    const snapshot = await readReferenceSnapshot(owner.generation);
    assertOwner();
    const opened = tabs.value.filter((t): t is DocumentTabModel => t.kind === "workspace");
    for (const tab of opened) {
      const disk = snapshot.files.find((f) => f.path === tab.path);
      if (!disk || normalizeLineEndings(disk.content) !== tab.originalText) { markExternalState(tab, disk ? "modified" : "deleted"); tabSaving.clearTabSaveTimer(tab.id); }
      if (!disk || normalizeLineEndings(disk.content) !== tab.originalText || tab.externalState !== "none" || tab.saveError || tab.mixedLineEndings || tab.restored) {
        throw new Error(`请先处理“${tab.name}”的外部修改、恢复或保存问题后再重命名。`);
      }
    }
    const captured = opened.map((tab) => ({ tab, path: tab.path, text: tab.text, original: tab.originalText, revision: tab.revision }));
    const leavingSet = new Set(opened.filter((t) => { const m = remapNestedPath(t.path, oldPath, newPath, isDir); return m !== null && !isVisibleMarkdownWorkspacePath(m); }));
    const dirtyLeaving = [...leavingSet].filter(isDirty);
    if (dirtyLeaving.length) {
      referenceRenamePhase.value = "confirming";
      const choice = await askDialog({
        title: "放弃未保存的更改并重命名？",
        message: `将“${oldPath}”重命名为“${name}”后，以下未保存的更改将被丢弃。`,
        details: dirtyLeaving.map((t) => t.path),
        actions: [CANCEL_DIALOG_ACTION, { value: "discard", label: "放弃更改并重命名", primary: true, danger: true }],
      });
      if (choice !== "discard") throw new RenameCanceledError();
    }
    const { planLinkReferenceUpdates } = await import("./app/link-references");
    assertOwner();
    const plans = planLinkReferenceUpdates(snapshot.files, oldPath, newPath, isDir);
    const overlays = planLinkReferenceUpdates(opened.filter((t) => !leavingSet.has(t)).map((t) => ({ path: t.path, content: t.text })), oldPath, newPath, isDir);
    const changed = plans.filter((p) => p.edits.length);
    const changedFiles = new Set([...changed.map((p) => p.path), ...overlays.filter((p) => p.edits.length).map((p) => p.path)]);
    if (changedFiles.size) {
      referenceRenamePhase.value = "confirming";
      const answer = await askDialog({
        title: "重命名并更新引用",
        message: `将“${oldPath}”重命名为“${name}”，并更新 ${changedFiles.size} 个 Markdown 文件中的引用。未保存的编辑会保留。`,
        details: [...changedFiles],
        actions: [CANCEL_DIALOG_ACTION, { value: "rename", label: "重命名并更新", primary: true }],
      });
      if (answer !== "rename") throw new RenameCanceledError();
    }
    if (!currentOwner() || captured.some(({ tab, path, text, original, revision }) =>
      !tabs.value.includes(tab) || tab.path !== path || tab.text !== text || tab.originalText !== original || tab.revision !== revision,
    )) throw new Error("文档已变化，请重试重命名。");

    referenceRenamePhase.value = "writing";
    recentSelfRename = { oldPath, newPath, at: Date.now() };
    executionStarted = true;
    const result = await renameEntryWithReferences({
      source: oldPath, name, generation: owner.generation, documents: snapshot.files,
      updates: changed.map((p) => ({ path: p.path, content: p.updatedContent })),
    });
    executionCompleted = true;
    if (!currentOwner()) throw new Error("重命名已完成，但工作区已变化；请重新打开文件夹。");
    const unexpected = new Set(tabs.value.filter((t): t is DocumentTabModel => t.kind === "workspace").filter((tab) => {
      const b = captured.find((i) => i.tab === tab);
      return !b || tab.path !== b.path || tab.text !== b.text || tab.originalText !== b.original || tab.revision !== b.revision ||
        (tab.id === activeTabId.value && editor !== null && editor.view.state.doc.toString() !== b.text);
    }));
    let renamed!: RenameAccumulator;
    applyingExternal = true;
    try {
      for (const tab of dirtyLeaving) {
        if (!tabs.value.includes(tab) || tab.kind !== "workspace" || unexpected.has(tab)) continue;
        tab.text = tab.originalText; tab.savePhase = "saved";
        tabSaving.clearTabSaveTimer(tab.id); recovery.forgetRecoveryForTab(tab);
      }
      renamed = renameTabPaths(oldPath, result.path, isDir);
      for (const { tab, path } of captured) {
        if (!tabs.value.includes(tab) || tab.kind !== "workspace" || unexpected.has(tab) || renamed.closedTabIds.has(tab.id)) continue;
        const overlay = overlays.find((p) => p.path === path), baseline = plans.find((p) => p.path === path);
        if (baseline) tab.originalText = normalizeLineEndings(baseline.updatedContent);
        if (overlay?.edits.length) {
          tab.text = overlay.updatedContent;
          if (largeDocumentDirtyTabId === tab.id) { clearLargeDocumentTimer(); largeDocumentDirtyTabId = null; }
          const nextForced = updateTabLargeDocumentAssessment(tab).tier === "force-source";
          if (tab.id === activeTabId.value && editor) {
            if (nextForced && !mountedEditorForceSource) applyActiveEditorMode("source");
            editor.view.dispatch({
              changes: overlay.edits.map((e) => ({ from: e.from, to: e.to, insert: e.after })),
              annotations: isolateHistory.of("full"), userEvent: "input.references",
            });
            if (!nextForced && mountedEditorForceSource) applyActiveEditorMode(effectiveEditorMode.value);
          } else {
            const next = referenceUpdatedSnapshot(tab.snapshot, overlay);
            tab.snapshot = next ? markRaw(next) : null;
          }
        }
        tab.savePhase = isDirty(tab) ? "editing" : "saved";
        if (!isDirty(tab)) recovery.forgetRecoveryForTab(tab);
      }
      for (const tab of unexpected) if (tab.kind === "workspace") pauseTab(tab, tab.externalState === "deleted" ? "deleted" : "modified");
    } finally { applyingExternal = false; }
    await reconcileRenamedTabs(renamed, owner);
    if (currentOwner()) schedulePersistTabs();
    showNotice(
      unexpected.size
        ? "已重命名。部分文档在操作期间发生变化，已保留当前编辑并暂停自动保存，请核对外部修改。"
        : `已重命名并更新 ${changedFiles.size} 个文件的引用`,
      unexpected.size ? "danger" : "success",
    );
    return result.path;
  } catch (cause) {
    if (currentOwner() && (executionCompleted || (executionStarted && errorText(cause).includes("重命名或引用更新失败：")))) {
      for (const tab of tabs.value) if (tab.kind === "workspace") pauseTab(tab);
    }
    throw cause;
  } finally {
    referenceRenamePhase.value = null; editor?.setReadOnly(false);
    referenceRenameBarrier = null; releaseBarrier();
    tabSaving.rescheduleDirtyTabs();
    void refreshLinkCompletionFiles();
    const events = referenceRenameEvents.splice(0);
    if (currentOwner() && events.length) void handleWatchEvents(events);
    if (pendingOpenSignal) { pendingOpenSignal = false; void receiveOpenedFiles(); }
  }
}

async function requestTrash(entry: TreeNode) {
  if (!workspace.value) return;
  const { root, generation } = workspace.value;
  const isCurrent = () => workspace.value?.root === root && workspace.value?.generation === generation;
  if (entry.isDir) {
    let count: number | null = null;
    try {
      let files = 0, scanned = 0, aborted = false;
      const pending = [entry.path];
      while (pending.length && !aborted) {
        if (workspace.value?.generation !== generation) { aborted = true; break; }
        const listing = await listDirectory(pending.pop()!);
        if (workspace.value?.generation !== generation || (scanned += listing.entries.length) > TRASH_COUNT_ENTRY_LIMIT) { aborted = true; break; }
        for (const item of listing.entries) {
          if (item.isDir) pending.push(item.path);
          else if (++files > TRASH_COUNT_ENTRY_LIMIT) { aborted = true; break; }
        }
      }
      if (!aborted) count = files;
    } catch {}
    if (!isCurrent()) return;
    const choice = await askDialog({
      title: "移到废纸篓？",
      message: count === null ? `文件夹“${entry.name}”及其中的内容会被移到废纸篓。` : `文件夹“${entry.name}”及其中的 ${count} 个文件会被移到废纸篓。`,
      actions: [CANCEL_DIALOG_ACTION, { label: trashLabel(platform.value), value: "trash", primary: true, danger: true }],
    });
    if (choice !== "trash" || !isCurrent()) return;
  }
  if (!isCurrent()) return;
  try { await trashEntry(entry.path, generation); }
  catch (error) { if (isCurrent()) showNotice(`移到废纸篓失败：${errorText(error)}`, "danger"); return; }
  if (!isCurrent()) return;
  await sidebar.value?.removePath(entry.path);
  if (!isCurrent()) return;
  const previewIds: number[] = [];
  for (const tab of tabs.value) {
    if (!isDocumentTab(tab) || tab.kind === "single") continue;
    if (tab.path !== entry.path && !(entry.isDir && containsRelativePath(entry.path, tab.path))) continue;
    if (tab.kind === "preview") previewIds.push(tab.id);
    else { markExternalState(tab, "deleted"); tabSaving.clearTabSaveTimer(tab.id); }
  }
  if (previewIds.length) await closeTabsById(previewIds, { record: false });
  if (treeSelection.value && (treeSelection.value.path === entry.path || (entry.isDir && containsRelativePath(entry.path, treeSelection.value.path)))) {
    treeSelection.value = null;
  }
  if (treeSelection.value === null) {
    const fallback = activeWorkspaceTabSelection();
    if (fallback && fallback.path !== entry.path && !(entry.isDir && containsRelativePath(entry.path, fallback.path))) treeSelection.value = fallback;
  }
  if (isCurrent()) schedulePersistTabs();
}

const cancelPersistTimer = () => { if (persistTimer !== null) { clearTimeout(persistTimer); persistTimer = null; } };
async function persistTabsNow(): Promise<void> {
  cancelPersistTimer();
  if (restoringTabs || !workspace.value) return;
  const wsTabs = tabs.value.filter((t): t is DocumentTabModel => t.kind === "workspace" || t.kind === "preview");
  const active = lastWorkspaceActivePath !== null && wsTabs.some((t) => t.path === lastWorkspaceActivePath) ? lastWorkspaceActivePath : (wsTabs[0]?.path ?? "");
  const stored: StoredTab[] = wsTabs.map((tab) => {
    if (tab.kind === "preview") return { kind: "preview", path: tab.path, size: tab.previewSize ?? 0 };
    const snap = tab.id === activeTabId.value && editor ? editor.getLayoutSnapshot() : tab.snapshot;
    return {
      kind: "markdown", path: tab.path,
      selection: tab.text === tab.originalText ? (snap?.selection ?? undefined) : undefined,
      scrollTopLine: snap?.scrollTopLine ?? undefined, scrollTopOffset: snap?.scrollTopOffset ?? undefined,
    };
  });
  try { await saveTabsForRoot(workspace.value.root, stored, active, recentFilesForRoot(workspace.value.root)); } catch {}
}
const schedulePersistTabs = () => {
  if (!restoringTabs) { cancelPersistTimer(); persistTimer = setTimeout(() => { persistTimer = null; void persistTabsNow(); }, PERSIST_TABS_DELAY_MS); }
};
async function openTabMenu(id: number, x: number, y: number) {
  const tab = findTab(id);
  if (!tab) return;
  const idx = tabs.value.findIndex((item) => item.id === id);
  let choice = "";
  try {
    choice = await popupNativeMenu({
      x: Math.round(x), y: Math.round(y),
      items: buildContextMenu({
        target: "tab", platform: platform.value, isMarkdown: tab.kind !== "preview", isSettings: tab.kind === "settings",
        inWorkspace: tab.kind === "workspace" || tab.kind === "preview", hasOtherTabs: tabs.value.length > 1,
        hasTabsRight: idx !== -1 && idx < tabs.value.length - 1, canReopen: closedTabs.value.length > 0,
      }),
    });
  } catch (error) { showNotice(`菜单打开失败：${errorText(error)}`, "danger"); return; }
  const cur = choice ? findTab(id) : null, docTab = cur && isDocumentTab(cur) ? cur : null;
  if (!cur) return;
  if (choice === "close-tab") await closeTab(id);
  else if (choice === "close-other-tabs") await confirmAndCloseTabs(tabs.value.filter((t) => t.id !== id));
  else if (choice === "close-tabs-right") { const i = tabs.value.findIndex((t) => t.id === id); if (i !== -1) await confirmAndCloseTabs(tabs.value.slice(i + 1)); }
  else if (choice === "close-all-tabs") await confirmAndCloseTabs([...tabs.value]);
  else if (choice === "reopen-tab") await reopenClosedTab();
  else if (choice === "reveal-in-tree" && docTab) {
    await activateTab(id);
    if (searchOpen.value) { closeWorkspaceSearch({ restoreFocus: false }); await nextTick(); }
    ensureSidebarOpen(); await nextTick();
    if (docTab.kind !== "single") await sidebar.value?.reveal(docTab.path);
  } else if (choice === "reveal" && docTab) {
    try {
      if (docTab.kind === "single") await revealSingleFile(docTab.path);
      else if (workspace.value) await revealEntry(docTab.path, workspace.value.generation);
    } catch (error) { showNotice(`无法显示：${errorText(error)}`, "danger"); }
  } else if (choice === "copy-path" && docTab) {
    if (!(await copyText(docTab.kind === "single" ? docTab.path : joinWorkspacePath(workspace.value?.root ?? "", docTab.path)))) showNotice("复制失败", "danger");
  } else if (choice === "copy-relative-path" && docTab && docTab.kind !== "single") {
    if (!(await copyText(docTab.path))) showNotice("复制失败", "danger");
  }
}
watch(platform, pushNativeSettingsShortcut, { immediate: true });
watch(platform, syncWritingEditorAndKeybindings);
watch([platform, shortcutRevision, shortcutRecording], () => {
  const accel = (id: string) => (shortcutRecording.value ? "" : (nativeAccelerator(getCommand(id)!, platform.value) ?? ""));
  void setEditAccelerators(accel("edit.undo"), accel("edit.redo")).catch(() => {});
  void setPastePlainAccelerator(accel("edit.paste-plain")).catch(() => {});
});
const windowListeners: readonly [string, EventListener][] = [
  ["resize", () => { viewportWidth.value = window.innerWidth; if (!isWide.value) overlaySidebar.value = false; }],
  ["dragover", preventWindowDragNavigation as EventListener], ["drop", preventWindowDragNavigation as EventListener],
  ["nicole:edit-command", handleEditCommand],
  ["nicole:run-command", (e: Event) => { const id = (e as CustomEvent<unknown>).detail; if (typeof id === "string") runChromeCommand(id); }],
];
const docCompositionListeners: readonly [string, EventListener][] = [
  ["compositionstart", ((e: CompositionEvent) => { if (e.target instanceof HTMLInputElement && e.target.closest("[data-link-image-editor]")) linkImageComposingElement = e.target; }) as EventListener],
  ["compositionend", ((e: CompositionEvent) => {
    if (linkImageComposingElement && (e.target === linkImageComposingElement || !linkImageComposingElement.isConnected || !linkImageComposingElement.closest("[data-link-image-editor]"))) linkImageComposingElement = null;
  }) as EventListener],
];
onMounted(() => {
  settings.mount(); syncWritingEditorAndKeybindings(); tabSaving.mount();
  for (const [evt, fn] of windowListeners) window.addEventListener(evt, fn);
  for (const [evt, fn] of docCompositionListeners) document.addEventListener(evt, fn, true);
  shortcuts.mount(); popovers.mount();
  offOpenFile = onOpenFile(() => { if (!appReady) pendingOpenSignal = true; else void receiveOpenedFiles(); });
  offFileDrop = onWindowFileDrop((drop) => { if (!isAnyModalBlocking({ includeDocumentDialog: true })) { imageInsertion.handleDrop(drop); void handleFolderDrop(drop); } });
  offSaveBeforeClose = onSaveBeforeClose(async (token) => {
    openingGuard.dispose();
    const started = Date.now();
    cancelOpenDialog(); recovery.writeAllRecoveryCopies(); await nextTick();
    const saved = await tabSaving.saveAllTabs();
    await settings.flushPendingWrites(); await persistTabsNow();
    await recovery.waitForRecoveryOperations(Math.max(0, Math.min(1000, RECOVERY_OPERATION_TIMEOUT_MS - (Date.now() - started) - 100)));
    try { await finishClose(token, saved); } catch {}
  });
  void (async () => {
    try { appInfo.value = await getAppInfo(); } catch { appInfo.value = null; }
    await settings.loadSettings();
    try { interruptedOpening = await takeInterruptedOpening(); } catch { interruptedOpening = null; }
    const last = workspaceClosed.value ? undefined : recentFolders.value[0];
    if (last) {
      await startFolderOperation(async () => {
        try { const f = await openFolderAtPath(last); if (!(await applyWorkspace(f))) return false; rememberRecent(f.root); return true; }
        catch (error) { if (errorText(error) === MISSING_FOLDER_ERROR) { missingLastFolder.value = last; markMissing(last); } else showFolderOpenFailure(error); return false; }
      });
    }
    await recovery.maybeShowRecoveryDialog();
    appReady = true; pendingOpenSignal = false;
    await receiveOpenedFiles();
  })();
});
onBeforeUnmount(() => {
  openingGuard.dispose(); abortDocumentExport();
  if (statisticsTimer !== null) clearTimeout(statisticsTimer);
  clearLargeDocumentTimer(); settings.dispose(); setCommandKeybindings({});
  shortcuts.dispose(); popovers.dispose(); nav.dispose();
  for (const [evt, fn] of windowListeners) window.removeEventListener(evt, fn);
  for (const [evt, fn] of docCompositionListeners) document.removeEventListener(evt, fn, true);
  linkImageComposingElement = null;
  offOpenFile?.(); offOpenFile = null; offFileDrop?.(); offFileDrop = null; offSaveBeforeClose?.(); offSaveBeforeClose = null;
  closeWorkspaceSearch({ restoreFocus: false }); stopWatch(); cancelPersistTimer(); recovery.writeAllRecoveryCopies();
  tabSaving.dispose(); recovery.stopAllRecoveryTimers();
  if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
  clearSidebarMotion(); clearOutlineMotion(); void tabSaving.saveAllTabs(); void persistTabsNow();
  clearSnippetCommands(); clearEditor();
});

defineExpose({ chooseFolder, closeWorkspace, openWorkspaceFile, openSingleFile, openCommandPalette });
</script>

<template>
  <div class="relative flex h-full min-h-0 overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]"
    :data-has-background="backgroundImageUrl ? 'true' : undefined" :style="{ '--sidebar-width': `${sidebarWidth}px` }"
    @dragenter="handleDragEnter" @dragover="handleDragOver" @dragleave="handleDragLeave" @drop="handleDomDrop">
    <div v-if="backgroundStyle" class="pointer-events-none absolute inset-0" aria-hidden="true" data-app-background :style="backgroundStyle"></div>
    <AppSidebar v-if="(sidebarShown || sidebarLeaving) && workspace" ref="sidebar"
      :width="sidebarWidth" :mode="sidebarRenderMode" :entering="sidebarEntering" :leaving="sidebarLeaving"
      :platform="platform" :root-name="rootName" :root-path="workspace.root" :generation="workspace.generation"
      :rename-with-references="renameWithDocumentReferences" :selected-path="selectedTreePath" :selected-is-dir="selectedTreeIsDir" :initial-expanded="expandedForRoot"
      :is-dark="isDark" :settings-active="currentSettings !== null" :search-active="searchOpen"
      :search-auto-focus="canAutoFocusWorkspaceSearch" :show-all-files="showAllFiles" :hide-markdown-extension="effectiveHideMarkdownExtension"
      @motion-done="clearSidebarMotion" @hide-sidebar="toggleSidebar" @open-folder="chooseFolder" @toggle-theme="toggleTheme"
      @search-all="requestWorkspaceSearch" @close-search="closeWorkspaceSearch" @open-search-result="openSearchResult"
      @width-change="sidebarWidth = $event" @width-commit="commitSidebarWidth" @reset-width="commitSidebarWidth(DEFAULT_SIDEBAR_WIDTH)"
      @select-entry="treeSelection = $event"
      @open-entry="(e) => { if (!e.isDir) void (e.isMarkdown ? openWorkspaceFile(e.path, e.name) : openPreviewEntry(e)); }"
      @entry-created="(p, isDir) => { if (!isDir) void openWorkspaceFile(p, absoluteBaseName(p)); }"
      @entry-renaming="(oldPath, newPath) => { recentSelfRename = { oldPath, newPath, at: Date.now() }; }"
      @entry-rename-failed="(oldPath) => { if (recentSelfRename?.oldPath === oldPath) recentSelfRename = null; }"
      @entry-renamed="async (oldPath, newPath, isDir) => {
        if (recentSelfRename?.oldPath === oldPath) { recentSelfRename.newPath = newPath; recentSelfRename.at = Date.now(); }
        const owner = nav.currentWorkspaceContext(), renamed = renameTabPaths(oldPath, newPath, isDir);
        if (owner) { await reconcileRenamedTabs(renamed, owner); if (nav.isCurrentWorkspace(owner.root, owner.generation)) schedulePersistTabs(); }
      }"
      @trash-request="requestTrash"
      @expanded-change="(f) => { if (workspace) { expandedByRoot = { ...expandedByRoot, [workspace.root]: [...f] }; void setExpandedFolders(workspace.root, [...f]).catch(() => {}); } }"
      @run-command="runChromeCommand" @status="(msg) => showNotice(msg, 'danger')" />

    <div class="relative flex min-w-0 flex-1 flex-col" @pointerdown.capture="(e) => { pendingWorkspaceSearchFocus = false; handleContentPointerDown(e); }">
      <TopBar ref="topBar" :tabs="topBarTabs" :active-tab-id="activeTabId" :mode="effectiveEditorMode"
        :force-source="isForceSource" :platform="platform" :compact="isCompactTopBar" :sidebar-shown="sidebarShown"
        :show-sidebar-toggle="showSidebarToggle" :show-open-folder="!hasWorkspace && tabs.length > 0"
        :show-mode="tabs.length > 0 && currentSettings === null" :show-outline="!startState && currentSettings === null"
        :outline-enabled="isMarkdownOpen" :outline-on="outlineDisplayed" :comparison-available="isMarkdownOpen" :comparison-on="comparisonDisplayed"
        @close-tab="closeTab" @activate-tab="activateTab" @tab-menu="openTabMenu" @set-mode="setMode"
        @toggle-sidebar="toggleSidebar" @toggle-outline="toggleOutline" @open-folder="chooseFolder"
        @mode-menu-will-open="handleModeMenuWillOpen"
        @reorder-tab="(src, dst, after) => { if (!isAppModalOpen()) { const next = reorderTabs(tabs, src, dst, after); if (next !== tabs) { tabs = [...next]; schedulePersistTabs(); } } }"
        @toggle-comparison="runChromeCommand('nav.toggle-comparison')" />

      <div class="relative flex min-h-0 flex-1 max-[759px]:flex-col">
        <main class="flex min-h-0 min-w-0 flex-1 flex-col">
          <FormatToolbar v-if="formatToolbarVisible && isMarkdownOpen" ref="formatToolbar"
            :class="{ 'motion-enter-fade': formatToolbarEntering }" :data-entering="formatToolbarEntering ? '' : undefined"
            :platform="platform" :active="formatToolbarState" :disabled="editorComposing"
            @animationend.self="formatToolbarEntering = false" @run="runToolbarCommand"
            @menus-will-open="handleFormatToolbarMenuWillOpen" @focus-editor="editor?.focus()" />
          <div v-if="banner" role="status" :class="BANNER_TONE_CLASSES[banner.tone]"
            class="motion-enter-fade flex min-h-8 shrink-0 flex-wrap items-center gap-3 border-b px-4 py-1.5 text-[12px]">
            <span class="min-w-0 flex-1" :title="banner.detail">{{ banner.message }}</span>
            <button v-for="action in banner.actions" :key="action" type="button"
              class="focus-ring rounded-[var(--radius-control)] border border-current px-2.5 py-1 text-[12px] hover:bg-[var(--surface-elevated)]"
              @click="handleBannerAction(action)">{{ BANNER_ACTION_LABELS[action] }}</button>
          </div>

          <div class="relative isolate min-h-0 flex-1" data-editor-host>
            <EmptyState v-if="startState" ref="emptyState" :recent-folders="recentFolders" :missing-folders="missingRecent"
              :missing-last-folder="missingLastFolder" :home-dir="homeDir" :platform="platform" :drop-active="dropActive"
              @open-folder="chooseFolder"
              @open-recent="async (p) => { if (!(await startFolderOperation(() => switchToFolder(p, true))) && startState) emptyState?.focusRecentItem(p); }"
              @remove-recent="async (f) => { recentFolders = recentFolders.filter((i) => i !== f); if (missingLastFolder === f) missingLastFolder = null; try { await removeRecentFolder(f); } catch {} }" />
            <NoFilePlaceholder v-else-if="noFileState" :platform="platform" @new-file="newFile" @quick-open="openCommandPalette('file')" />
            <FilePreview v-else-if="currentPreview" :key="currentPreview.id" ref="filePreviewRef"
              :tab-id="currentPreview.id" :path="currentPreview.path" :name="currentPreview.name"
              :size="currentPreview.previewSize ?? 0" :folder="currentPreview.previewFolder ?? ''"
              :generation="currentPreview.generation" :revision="currentPreview.revision" :preview-kind="currentPreviewKind"
              :open-policy="currentPreview.previewOpenPolicy" :missing="currentPreview.previewMissing === true"
              :platform="platform" :image-src="currentPreviewImageSrc" :image-backdrop="imageBackdrop" :word-wrap="previewWordWrap"
              @update:image-backdrop="imageBackdrop = $event" @update:word-wrap="previewWordWrap = $event"
              @open-default="() => { if (currentPreview) void runWorkspaceShellAction('打开失败', (g) => openWithDefaultApp(currentPreview!.path, g)); }"
              @reveal="() => { if (currentPreview) void runWorkspaceShellAction('无法显示', (g) => revealEntry(currentPreview!.path, g)); }"
              @notice="showNotice"
              @meta-update="(id, meta) => { const t = findTab(id); if (t?.kind === 'preview') { const chg = t.previewSize !== meta.size; t.previewSize = meta.size; t.previewOpenPolicy = meta.openPolicy; if (chg) schedulePersistTabs(); } }"
              @settled="openingGuard.settleTab($event)" />
            <SettingsView v-else-if="currentSettings" ref="settingsView" :auto-focus="canAutoFocusSettings"
              :platform="platform" :version="appInfo?.version ?? null" :theme="theme" :code-theme="codeTheme"
              :background="background" :background-busy="backgroundBusy" :active-category="settingsCategory"
              :ui-font="uiFont" :reading-font="readingFont" :code-font="codeFont"
              :show-all-files="showAllFiles" :hide-markdown-extension="hideMarkdownExtension"
              :format-toolbar-visible="formatToolbarVisible" :slash-enabled="slashEnabled" :writing-preferences="writingPreference"
              @update:writing-preferences="updateWritingPreference" @update:theme="chooseTheme" @update:code-theme="chooseCodeTheme"
              @update:active-category="settingsCategory = $event" @pick-background="pickBackgroundImage"
              @clear-background="clearBackgroundImage" @update:background="updateBackgroundDisplay" @update:font="setFontPreference"
              @update:show-all-files="setShowAllFilesPreference" @update:hide-markdown-extension="setHideMarkdownExtensionPreference"
              @update:format-toolbar-visible="setFormatToolbarVisible" @update:slash-enabled="setSlashEnabledPreference"
              @check-for-updates="runCheckForUpdates" @shortcut-recording-change="shortcutRecording = $event" />
            <div ref="editorHost" v-show="isMarkdownOpen" class="h-full" aria-label="Markdown 编辑器" data-nicole-reading></div>
            <FindReplacePanel v-if="findController" :controller="findController" :platform="platform"
              @opened="handleFindOpened" @open-palette="openCommandPalette" />
          </div>
        </main>

        <ComparisonPane v-if="comparisonDisplayed && comparisonDocument"
          :class="{ 'motion-enter-fade': comparisonEntering }" :data-entering="comparisonEntering ? '' : undefined"
          :documents="comparisonDocuments" :selected-id="comparisonDocument.id"
          :resolve-image="(src, id) => { const t = findTab(id); return t?.kind === 'workspace' ? resolveImageUrl(src, t.path, t.generation, { decoded: true }) : null; }"
          :editor-view="activeEditorView" :active-document-id="currentMarkdown?.id" :cjk-typography="writingPreference.cjkTypography"
          @animationend.self="comparisonEntering = false" @select="comparisonTabId = $event"
          @close="() => { comparisonOpen = false; comparisonNavigationSequence += 1; void nextTick(() => topBar?.focusComparisonToggle()); }"
          @open-link="openComparisonLink" />

        <aside v-if="(outlineDisplayed || outlineLeaving) && activeEditorView && currentMarkdown"
          id="outline-panel" ref="outlineAside" tabindex="-1" role="navigation" aria-label="大纲"
          :data-outline-panel="outlineLeaving ? undefined : ''" :data-placement="outlinePanelFixed ? 'fixed' : 'floating'"
          :data-entering="outlineEntering ? '' : undefined" :data-leaving="outlineLeaving ? '' : undefined"
          :inert="outlineLeaving" :aria-hidden="outlineLeaving ? 'true' : undefined" :style="{ width: `${OUTLINE_PANEL_WIDTH}px` }"
          class="focus-ring flex min-h-0 flex-col overflow-hidden"
          :class="[
            outlineLeaving ? 'pointer-events-none' : '',
            outlinePanelFixed
              ? 'h-full shrink-0 border-l border-[var(--border-subtle)] bg-[var(--nicole-editor-bg)]'
              : [
                  'surface-popover absolute right-2 z-[var(--z-popover)]',
                  outlinePhase === 'entering-floating' ? 'motion-enter-popover' : outlinePhase === 'leaving-floating' ? 'motion-leave-popover' : '',
                  formatToolbarVisible ? 'top-[44px] max-h-[calc(100%-3.25rem)]' : 'top-2 max-h-[calc(100%-1rem)]',
                ],
          ]"
          @animationend.self="!outlinePanelFixed && clearOutlineMotion()">
          <div data-outline-content class="flex min-h-0 flex-1 flex-col overflow-hidden"
            :class="outlinePanelFixed && outlinePhase === 'entering-fixed' ? 'motion-enter-outline-fixed' : ''"
            @animationend.self="outlinePanelFixed && outlinePhase === 'entering-fixed' && clearOutlineMotion()">
            <h2 class="m-0 shrink-0 px-4 pb-2 pt-3 text-[12px] font-semibold text-[var(--text-primary)]">大纲</h2>
            <Outline :key="outlinePanelKey" ref="outlinePanel" :view="activeEditorView" :text="currentMarkdown.text" @navigate="handleOutlineNavigate" />
          </div>
        </aside>
      </div>

      <StatusBar :statistics="isMarkdownOpen ? statistics : null" :save-status="saveStatus"
        :notice="notice?.text ?? null" :notice-tone="notice?.tone" :notice-detail="notice?.detail"
        :show-theme-toggle="!sidebarShown" :is-dark="isDark" :platform="platform" :settings-active="currentSettings !== null"
        @toggle-theme="toggleTheme" @open-settings="openSettings" />
    </div>

    <SlashMenu v-if="slashState" :state="slashState" @select="slashMenu?.execute($event)" @highlight="slashMenu?.highlight($event)" />
    <CommandPalette v-if="paletteSession" ref="palette" :mode="paletteSession.mode" :platform="platform"
      :commands="paletteMenuCommands" :commands-loading="workspaceSnippetCommandsLoading" :workspace-open="hasWorkspace"
      :recent-files="paletteSession.recentFiles" :recent-command-ids="paletteSession.recentCommandIds"
      :headings="paletteSession.headings" :headings-truncated="paletteSession.headingsTruncated"
      :has-markdown="isMarkdownOpen" :load-files="listFiles"
      @close="closeCommandPalette" @mode-change="handlePaletteModeChange" @run-command="runPaletteCommand"
      @open-file="async (p) => { closeCommandPalette(); await nextTick(); if (workspace) await openWorkspaceFile(p, absoluteBaseName(p)); }"
      @jump-heading="async (pos) => { const s = paletteSession; if (!s) return; closeCommandPalette(); await nextTick(); if (s.tabId !== null && activeTabId === s.tabId && editor && s.doc && editor.view.state.doc === s.doc) focusEditorRange(editor.view, Math.max(0, Math.min(editor.view.state.doc.length, pos))); }" />
    <LinkImageEditor v-if="linkImageEditor" ref="linkImageEditorPanel" :key="linkImageEditor.id"
      :session="linkImageEditor.session" :initial-fields="linkImageEditor.initialFields"
      :platform="platform" :is-revealable-path="(p) => linkImageRevealPath(p) !== null"
      @cancel="closeLinkImageEditor()"
      @complete="(vals) => { if (linkImageEditor) { linkImageEditor.session.complete(vals); closeLinkImageEditor(); } }"
      @remove="() => { if (linkImageEditor) { linkImageEditor.session.remove(); closeLinkImageEditor(); } }"
      @reveal="revealLinkImage" @open="(addr) => void openLinkAddress(addr, { fromDialog: true })"
      @fields-change="() => { if (linkImageEditor) linkImageEditor.fieldRevision += 1; }" />
    <RecoveryDialog v-if="recoveryDialog !== null" :items="recoveryDialog.items" :other-folders="recoveryDialog.otherFolders"
      @discard="discardRecoveryCopies" @review="finishRecovery('review')" @restore="finishRecovery('restore')" />
    <AppDialog :open="referenceRenamePhase === 'preparing' || referenceRenamePhase === 'writing'" title="正在重命名并更新引用">
      <p class="m-0" role="status">正在核对并更新文件，完成前请稍候。</p>
    </AppDialog>
    <component :is="frontmatterDialogComponent" v-if="frontmatterSession && frontmatterDialogComponent"
      :draft="frontmatterSession.draft" @cancel="frontmatterSession = null" @apply="applyFrontmatterChange" />
    <component :is="tableDialogComponent" v-if="tableDialogState && tableDialogComponent" :key="tableDialogState.id"
      :table="tableDialogState.session.table" :start-row="tableDialogState.session.startRow" :start-column="tableDialogState.session.startColumn"
      @cancel="finishTableDialog((s) => s.cancel())" @source="finishTableDialog((s) => s.editSource())" @apply="(d: any) => finishTableDialog((s) => s.apply(d))" />
    <component :is="unusedImagesDialogComponent" v-if="unusedImagesDialog !== null && unusedImagesDialogComponent"
      :loading="unusedImagesDialog.loading" :trashing="unusedImagesDialog.trashing" :error="unusedImagesDialog.error"
      :report="unusedImagesDialog.report" :generation="unusedImagesDialog.generation" :trash-label="trashLabel(platform)"
      @cancel="closeUnusedImagesDialog" @confirm="confirmTrashUnusedImages" />
    <AppDialog :open="dialog !== null" :title="dialog?.title ?? ''" @cancel="resolveDialog('cancel')">
      <p v-if="dialog?.message" class="m-0">{{ dialog.message }}</p>
      <ul v-if="dialog?.details?.length" class="mt-2 mb-0 list-disc pl-5 text-[12px]">
        <li v-for="detail in dialog.details" :key="detail">{{ detail }}</li>
      </ul>
      <template #actions>
        <button v-for="action in dialog?.actions ?? []" :key="action.value" type="button"
          :data-autofocus="action.autofocus ? '' : undefined" :disabled="action.disabled"
          class="focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:cursor-default disabled:opacity-50"
          :class="action.primary ? (action.danger ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]' : 'button-primary') : 'button-secondary'"
          @click="resolveDialog(action.value)">{{ action.label }}</button>
      </template>
    </AppDialog>
  </div>
</template>
