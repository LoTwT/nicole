<script lang="ts">
import { defineAsyncComponent } from "vue";

const SettingsView = defineAsyncComponent(
  () => import("./components/SettingsView.vue"),
);
const ComparisonPane = defineAsyncComponent(
  () => import("./components/ComparisonPane.vue"),
);
const FormatToolbar = defineAsyncComponent(
  () => import("./components/FormatToolbar.vue"),
);
const Outline = defineAsyncComponent(
  () => import("./components/Outline.vue"),
);
</script>

<script setup lang="ts">
import { EditorSelection, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  computed,
  markRaw,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  watchEffect,
  type Component,
  type Ref,
  type ShallowRef,
} from "vue";

import {
  normalizeRecentFiles,
  rememberRecentFilePath,
  type CommandPaletteMode,
} from "./app/command-palette";
import { errorText } from "./app/format";
import { buildContextMenu } from "./app/context-menu";
import { classifyLinkDestination, findHeadingByFragment } from "./app/link-navigation";
import { OUTLINE_PANEL_WIDTH, outlinePlacement } from "./app/outline";
import {
  RenameCanceledError,
  hasExcludedWorkspaceEntrySegment,
  hasHiddenParentDirectory,
  hasIgnoredParentDirectory,
  hasNodeModulesParentDirectory,
  planLinkReferenceUpdates,
} from "./app/link-references";
import type { FrontmatterDraft, FrontmatterField } from "./app/frontmatter";
import { isolateHistory } from "@codemirror/commands";
import {
  absoluteBaseName,
  absoluteParent,
  containsRelativePath,
  displayPath,
  isInFolder,
  joinWorkspacePath,
  relativeParent,
  relativePath,
} from "./app/paths";
import { appPlatform, trashLabel, type AppPlatform } from "./app/platform";
import {
  setCommandKeybindings,
  validatedKeybindings,
} from "./commands/keybinding-settings";
import {
  writingDocumentStatistics,
  writingStatistics,
  writingStatisticsForSelection,
  type WritingDocumentStatistics,
} from "./app/writing-preferences";
import {
  EMPTY_FORMAT_TOOLBAR_STATE,
  formatToolbarStateFor,
  type FormatToolbarState,
} from "./commands/format";
import {
  commandRegistry,
  getCommand,
  nativeAccelerator,
  slashCommands as slashCommandList,
} from "./commands/registry";
import { createSnippetCommands } from "./commands/snippets";
import {
  readRecentCommandIds,
  rememberRecentCommandId,
} from "./commands/search";
import type { CommandContext, CommandDefinition } from "./commands/types";
import {
  RECOVERY_OPERATION_TIMEOUT_MS,
  useCrashRecovery,
} from "./app/use-crash-recovery";
import { useGlobalShortcuts } from "./app/use-global-shortcuts";
import {
  useOpeningGuard,
  type OpeningGuardHandle,
} from "./app/use-opening-guard";
import { usePopoversAndFocus } from "./app/use-popovers-and-focus";
import { useSettingsStore } from "./app/use-settings-store";
import { useTabSaving } from "./app/use-tab-saving";
import {
  useWorkspaceNavigation,
  type WorkspaceActivation,
  type WorkspaceOpenRequest,
  type WorkspaceState,
} from "./app/use-workspace-navigation";
import {
  detectLineEndings,
  normalizeLineEndings,
} from "./app/line-endings";
import {
  folderOpenFailureMessage,
  saveStatusPresentation,
  selectBanner,
  type Banner,
} from "./app/status";
import {
  distinguishingSuffixes,
  insertionIndex,
  isDirty,
  isDocumentTab,
  isEditableTab,
  mapSnapshotForReplacement,
  referenceUpdatedSnapshot,
  reorderTabs,
  tabBadge,
  tabCloseProblems,
  tabTooltip,
  type DocumentTabModel,
  type OpenPolicy,
  type PreviewKind,
  type SettingsTabModel,
  type TabModel,
} from "./app/tabs";
import { fileDisplayName } from "./app/settings-display";
import { classifyWatchEvents } from "./app/watch-events";
import {
  locateSearchMatch,
  type SearchOpenTarget,
} from "./app/workspace-search";
import type { TreeNode } from "./app/file-tree";
import AppBanner from "./components/AppBanner.vue";
import AppDialog from "./components/AppDialog.vue";
import RecoveryDialog from "./components/RecoveryDialog.vue";
import AppSidebar from "./components/AppSidebar.vue";
import CommandPalette from "./components/CommandPalette.vue";
import type { ComparisonDocument } from "./components/ComparisonPane.vue";
import EmptyState from "./components/EmptyState.vue";
import FindReplacePanel from "./components/FindReplacePanel.vue";
import LinkImageEditor from "./components/LinkImageEditor.vue";
import type { ImageBackdrop } from "./components/ImagePreview.vue";
import NoFilePlaceholder from "./components/NoFilePlaceholder.vue";
import type { SettingsCategoryId } from "./components/SettingsView.vue";
import SlashMenu from "./components/SlashMenu.vue";
import StatusBar from "./components/StatusBar.vue";
import TopBar, { type TopBarTab } from "./components/TopBar.vue";
import {
  createEditor,
  type EditorHandle,
  type EditorMode,
  type EditorRestoreState,
  type FindReplaceController,
  type FindReplaceOptions,
  type LinkImageEditorSession,
  type LinkImageFieldValues,
  type SavedSelection,
  type TableEditorSession,
} from "./editor";
import { EMPTY_FIND_OPTIONS } from "./editor/find";
import { isTaskCheckboxFocused } from "./editor/checkbox-focus";
import type { MarkdownTable } from "./editor/tables/model";
import {
  extractHeadingsWithStatus,
  pendingHeadingScanner,
  type DocumentHeading,
  type HeadingExtraction,
} from "./editor/headings";
import { assessDocumentSize } from "./editor/large-document";
import { flashJumpLine } from "./editor/jump-highlight";
import {
  createSlashMenu,
  type SlashMenuController,
  type SlashMenuSnapshot,
} from "./editor/slash";
import { createImageInsertion } from "./image-insertion";
import {
  resolveImageUrl,
  resolveLocalImagePath,
  workspaceImageUrl,
} from "./image-url";
import {
  acceptSingleFile,
  cancelDocumentExport,
  checkForUpdates as checkForUpdatesInGo,
  chooseDocumentExport,
  closeWorkspace as closeWorkspaceInGo,
  copyRichDocument,
  dismissOfferedFile,
  finishClose,
  getAppInfo,
  getWorkspaceTabs,
  inspectTreeFile,
  inspectVisibleFile,
  listDirectory,
  listFiles,
  listSnippets,
  onOpenFile,
  onSaveBeforeClose,
  onWindowFileDrop,
  openDroppedFolder as openDroppedFolderInGo,
  openExternalURL,
  openFolder as openFolderAtPath,
  openWithDefaultApp,
  pickFolder,
  popupNativeMenu,
  readClipboardText,
  readFile,
  readReferenceSnapshot,
  readSingleFile,
  releaseSingleFile,
  removeRecentFolder,
  renameEntryWithReferences,
  revealEntry,
  revealImage,
  revealSingleFile,
  saveHTMLExport,
  savePDFExport,
  saveWorkspaceTabs as saveTabsForRoot,
  scanUnusedImages,
  setEditAccelerators,
  setExpandedFolders,
  setPastePlainAccelerator,
  setSettingsAccelerator,
  setSidebarWidth,
  takeInterruptedOpening,
  takePendingOpenedEntries,
  trashEntry,
  trashUnusedImages,
  type AppInfo,
  type AssetDrop,
  type OpeningRecord,
  type StoredTab,
  type UnusedImagesReport,
} from "./services/backend";
import { copyText } from "./services/clipboard";
import {
  watchWorkspace,
  type WorkspaceFileEvent,
  type WorkspaceWatcher,
} from "./services/watch";

const NOTICE_DURATION_MS = 3000;
const NOTICE_DETAIL_DURATION_MS = 8000;
const PERSIST_TABS_DELAY_MS = 400;
const MISSING_FOLDER_ERROR = "workspace: folder does not exist";

interface Notice {
  text: string;
  tone: "success" | "danger" | "muted";
  detail?: string;
  kind?: "folder-open-failure";
}

interface ClosedTab {
  kind: "markdown" | "preview";
  path: string;
  name: string;
}

interface PaletteSession {
  id: number;
  mode: CommandPaletteMode;
  tabId: number | null;
  doc: Text | null;
  selection: SavedSelection | null;
  headings: DocumentHeading[];
  headingsLoaded: boolean;
  headingsTruncated: boolean;
  recentFiles: string[];
  recentCommandIds: string[];
}

interface LinkImageEditorState {
  id: number;
  session: LinkImageEditorSession;
  initialFields: readonly LinkImageFieldValues[];
  fieldRevision: number;
}

const editorHost = ref<HTMLElement | null>(null);
const sidebar = ref<InstanceType<typeof AppSidebar> | null>(null);
const emptyState = ref<InstanceType<typeof EmptyState> | null>(null);
const settingsView = ref<InstanceType<typeof SettingsView> | null>(null);
let pendingSettingsFocus = false;
const settingsCategory = ref<SettingsCategoryId>("appearance");
const topBar = ref<InstanceType<typeof TopBar> | null>(null);
const palette = ref<InstanceType<typeof CommandPalette> | null>(null);
const frontmatterDialogComponent: ShallowRef<Component | null> =
  shallowRef(null);
const tableDialogComponent: ShallowRef<Component | null> = shallowRef(null);
const unusedImagesDialogComponent: ShallowRef<Component | null> =
  shallowRef(null);
let loadingUnusedImagesDialog = false;
const appInfo = ref<AppInfo | null>(null);
const workspace = ref<WorkspaceState | null>(null);
const tabs = ref<TabModel[]>([]);
const activeTabId = ref<number | null>(null);
const closedTabs = ref<ClosedTab[]>([]);
const notice = ref<Notice | null>(null);
const comparisonOpen = ref(false);
const comparisonTabId = ref<number | null>(null);
let comparisonNavigationSequence = 0;
type ApplyFrontmatterFn = (
  draft: FrontmatterDraft,
  fields: readonly FrontmatterField[],
) => { from: number; to: number; insert: string } | null;

const frontmatterSession = shallowRef<{
  tabId: number;
  view: EditorView;
  doc: Text;
  draft: FrontmatterDraft;
  applyFrontmatter: ApplyFrontmatterFn;
} | null>(null);
const tableDialogState = shallowRef<{
  id: number;
  tabId: number;
  session: TableEditorSession;
} | null>(null);
let nextTableDialogId = 1;
let tableDialogOpenSequence = 0;
let pendingTableDialogTabId: number | null = null;
const exportJob = shallowRef<{ controller: AbortController; token: string; current: () => boolean } | null>(null);
const referenceRenamePhase = ref<"preparing" | "confirming" | "writing" | null>(null);
const referenceRenameEvents: WorkspaceFileEvent[] = [];
let referenceRenameBarrier: Promise<void> | null = null;

async function runAfterReferenceRename<T>(operation: () => Promise<T>): Promise<T> {
  while (referenceRenameBarrier !== null) await referenceRenameBarrier;
  return operation();
}
const linkCompletionFiles = shallowRef<readonly string[]>([]);
let linkCompletionSequence = 0;

async function refreshLinkCompletionFiles() {
  const owner = workspace.value;
  const sequence = ++linkCompletionSequence;
  if (!owner) { linkCompletionFiles.value = []; return; }
  try {
    const files = await listFiles();
    if (sequence === linkCompletionSequence && workspace.value?.root === owner.root && workspace.value?.generation === owner.generation) linkCompletionFiles.value = files;
  } catch { if (sequence === linkCompletionSequence) linkCompletionFiles.value = []; }
}
watch(() => [workspace.value?.root, workspace.value?.generation] as const, () => {
  linkCompletionFiles.value = [];
  void refreshLinkCompletionFiles();
});

const sidebarWidth = ref(252);
const recentFolders = ref<string[]>([]);
const missingRecent = ref<string[]>([]);
const missingLastFolder = ref<string | null>(null);
const workspaceClosed = ref(false);
const dropActive = ref(false);
let dragDepth = 0;
const expandedByRoot = ref<Record<string, string[]>>({});
const recentFilesByRoot = ref<Record<string, string[]>>({});
const paletteSession = shallowRef<PaletteSession | null>(null);

const viewportWidth = ref(window.innerWidth);
const isWide = computed(() => viewportWidth.value >= 960);
const isCompactTopBar = computed(() => viewportWidth.value < 760);

const outlinePanel = ref<InstanceType<typeof Outline> | null>(null);
let pendingOutlineFocus: { tabId: number } | null = null;
const outlineAside = ref<HTMLElement | null>(null);
const formatToolbarState = shallowRef<FormatToolbarState>(
  EMPTY_FORMAT_TOOLBAR_STATE,
);
const formatToolbar = ref<InstanceType<typeof FormatToolbar> | null>(null);
const editorComposing = ref(false);
const editorRevision = ref(0);
let lastActiveDocumentId: number | null = null;
let folderOperation: Promise<boolean> | null = null;

let editor: EditorHandle | null = null;
let mountedEditorTabId: number | null = null;
let mountedEditorForceSource = false;
let largeDocumentTimer: ReturnType<typeof setTimeout> | null = null;
let largeDocumentDirtyTabId: number | null = null;
let pendingPostCompositionModeSync = false;
const postCompositionModeSyncKey = {};
let slashMenu: SlashMenuController | null = null;

function clearLargeDocumentTimer() {
  if (largeDocumentTimer !== null) {
    clearTimeout(largeDocumentTimer);
    largeDocumentTimer = null;
  }
}

const settings = useSettingsStore({
  onStartupSettings(loaded) {
    sidebarWidth.value = Math.min(
      400,
      Math.max(200, loaded.sidebarWidth || 252),
    );
    recentFolders.value = [...loaded.recentFolders].slice(0, 10);
    expandedByRoot.value = { ...loaded.expandedFolders };
    workspaceClosed.value = loaded.workspaceClosed === true;
  },
  onModeApplied() {
    if (isEditorActivelyComposing()) {
      pendingPostCompositionModeSync = true;
      return;
    }
    applyActiveEditorMode(effectiveEditorMode.value);
  },
  onSlashDisabledForActiveMode() {
    slashMenu?.close();
  },
  onFormatToolbarShown() {
    refreshFormatToolbarState();
  },
  onError(message, detail) {
    showNotice(message, "danger", undefined, detail);
  },
});

const {
  theme,
  codeTheme,
  background,
  backgroundImageUrl,
  backgroundStyle,
  backgroundBusy,
  isDark,
  mode,
  outlineVisible,
  formatToolbarVisible,
  showAllFiles,
  hideMarkdownExtension,
  effectiveHideMarkdownExtension,
  uiFont,
  readingFont,
  codeFont,
  slashEnabled,
  writingPreference,
  loadSettings,
  retrySettingsBaseline,
  chooseTheme,
  chooseCodeTheme,
  toggleTheme,
  pickBackgroundImage,
  clearBackgroundImage,
  updateBackgroundDisplay,
  setOutlineVisiblePreference,
  setFormatToolbarVisible,
  setShowAllFilesPreference,
  setHideMarkdownExtensionPreference,
  setSlashEnabledPreference,
  setFontPreference,
  updateWritingPreference,
} = settings;

function setMode(next: EditorMode) {
  if (isForceSource.value) {
    if (next !== "source") {
      showNotice(
        "文档过大或包含超长单行，已强制使用源码模式",
        "muted",
        NOTICE_DURATION_MS,
      );
    }
    editor?.focus();
    return;
  }
  settings.setMode(next);
  editor?.focus();
}

const shortcutRevision = ref(0);
const shortcutRecording = ref(false);
setCommandKeybindings({}, () => { void shortcutRevision.value; });

let interruptedOpening: OpeningRecord | null = null;
const openingGuard = useOpeningGuard();
let pendingPreviewFocusTabId: number | null = null;

const FilePreview = defineAsyncComponent({
  loader: () => import("./components/FilePreview.vue"),
  onError(_error, _retry, fail) {
    openingGuard.cancelCurrent();
    fail();
  },
});
const filePreviewRef = ref<{ focusPreview: () => void } | null>(null);
const imageBackdrop = ref<ImageBackdrop>("checker");
const previewWordWrap = ref(false);

interface UnusedImagesState {
  generation: number;
  loading: boolean;
  trashing: boolean;
  error: string | null;
  report: UnusedImagesReport | null;
}

const unusedImagesDialog = ref<UnusedImagesState | null>(null);

function closeUnusedImagesDialog() {
  if (unusedImagesDialog.value?.trashing) return;
  unusedImagesDialog.value = null;
}

function workspaceRelativeOverridePath(
  root: string,
  filePath: string,
): string | null {
  if (root === "" || filePath === "") return null;
  const normalizeDrive = (value: string) =>
    /^[a-z]:(?=\/|$)/.test(value)
      ? `${value[0]!.toUpperCase()}${value.slice(1)}`
      : value;
  const cleanRoot = normalizeDrive(root.replace(/\\/g, "/")).replace(/\/+$/, "");
  const cleanPath = normalizeDrive(filePath.replace(/\\/g, "/"));
  const prefix = cleanRoot === "" ? "/" : `${cleanRoot}/`;
  if (!cleanPath.startsWith(prefix)) return null;
  const rawRel = cleanPath.slice(prefix.length);
  const parts: string[] = [];
  for (const segment of rawRel.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.length > 0 ? parts.join("/") : null;
}

async function cleanupUnusedImages() {
  const current = workspace.value;
  if (current === null || isAnyModalBlocking({ includeDocumentDialog: true })) {
    return;
  }
  if (unusedImagesDialogComponent.value === null) {
    if (loadingUnusedImagesDialog) return;
    loadingUnusedImagesDialog = true;
    try {
      const mod = await import("./components/UnusedImagesDialog.vue");
      unusedImagesDialogComponent.value = markRaw(mod.default);
    } catch (error) {
      showNotice(`无法打开清理未引用图片：${errorText(error)}`, "danger");
      return;
    } finally {
      loadingUnusedImagesDialog = false;
    }
    if (
      workspace.value?.generation !== current.generation ||
      isAnyModalBlocking({ includeDocumentDialog: true })
    ) {
      return;
    }
  }
  closePopovers({
    linkImage: true,
    slash: true,
    modeMenu: true,
    formatToolbar: true,
    outline: "focus-toggle",
    palette: true,
  });
  const generation = current.generation;
  unusedImagesDialog.value = {
    generation,
    loading: true,
    trashing: false,
    error: null,
    report: null,
  };
  const overrides: Record<string, string> = {};
  let collisionIndex = 0;
  const recordOverride = (relPath: string, text: string) => {
    if (!Object.prototype.hasOwnProperty.call(overrides, relPath)) {
      overrides[relPath] = text;
      return;
    }
    collisionIndex += 1;
    overrides[`single:${collisionIndex}:${relPath}`] = text;
  };
  for (const tab of tabs.value) {
    if (
      tab.kind === "workspace" &&
      tab.generation === generation &&
      (isDirty(tab) || tab.externalState !== "none")
    ) {
      recordOverride(tab.path.replace(/\\/g, "/").replace(/^\/+/, ""), tab.text);
    }
  }
  for (const tab of tabs.value) {
    if (
      tab.kind === "single" &&
      (isDirty(tab) || tab.externalState !== "none")
    ) {
      const relPath = workspaceRelativeOverridePath(current.root, tab.path);
      if (relPath !== null) {
        recordOverride(relPath, tab.text);
      }
    }
  }
  try {
    const report = await scanUnusedImages(generation, overrides);
    if (
      unusedImagesDialog.value === null ||
      unusedImagesDialog.value.generation !== generation ||
      workspace.value?.generation !== generation
    ) {
      return;
    }
    unusedImagesDialog.value = {
      generation,
      loading: false,
      trashing: false,
      error: null,
      report,
    };
  } catch (error) {
    if (
      unusedImagesDialog.value === null ||
      unusedImagesDialog.value.generation !== generation
    ) {
      return;
    }
    unusedImagesDialog.value = {
      generation,
      loading: false,
      trashing: false,
      error: `扫描未引用图片失败：${errorText(error)}`,
      report: null,
    };
  }
}

async function confirmTrashUnusedImages(paths: string[]) {
  const state = unusedImagesDialog.value;
  if (
    state === null ||
    state.trashing ||
    paths.length === 0 ||
    workspace.value?.generation !== state.generation
  ) {
    return;
  }
  unusedImagesDialog.value = { ...state, trashing: true, error: null };
  try {
    const result = await trashUnusedImages(paths, state.generation);
    for (const itemPath of result.trashed) {
      await sidebar.value?.removePath(itemPath);
    }
    if (result.trashed.length > 0) {
      const trashedSet = new Set(result.trashed);
      const previewIds = tabs.value
        .filter(
          (tab): tab is DocumentTabModel =>
            isDocumentTab(tab) &&
            tab.kind === "preview" &&
            trashedSet.has(tab.path),
        )
        .map((tab) => tab.id);
      if (previewIds.length > 0) {
        await closeTabsById(previewIds, { record: false });
        schedulePersistTabs();
      }
    }
    if (result.failed.length === 0) {
      unusedImagesDialog.value = null;
      if (result.trashed.length > 0) {
        showNotice(
          `已将 ${result.trashed.length} 张未引用图片${trashLabel(platform.value)}`,
          "muted",
        );
      }
      return;
    }
    const trashedSet = new Set(result.trashed);
    const remaining = (state.report?.unused ?? []).filter(
      (item) => !trashedSet.has(item.path),
    );
    const firstFailure = result.failed[0]!;
    const summary =
      result.trashed.length > 0
        ? `已移走 ${result.trashed.length} 张，另有 ${result.failed.length} 张失败（${firstFailure.path}：${firstFailure.error}）`
        : `${trashLabel(platform.value)}失败（${firstFailure.path}：${firstFailure.error}）`;
    if (unusedImagesDialog.value?.generation === state.generation) {
      unusedImagesDialog.value = {
        ...state,
        trashing: false,
        error: summary,
        report: state.report
          ? { ...state.report, unused: remaining }
          : state.report,
      };
    }
  } catch (error) {
    if (unusedImagesDialog.value?.generation === state.generation) {
      unusedImagesDialog.value = {
        ...state,
        trashing: false,
        error: `${trashLabel(platform.value)}失败：${errorText(error)}`,
      };
    }
  }
}

async function pastePlainTextIntoInput(
  field: HTMLInputElement | HTMLTextAreaElement,
) {
  if (field.readOnly || field.disabled) return;
  try {
    const text = await readClipboardText();
    if (!text || document.activeElement !== field) return;
    const normalized = text.replace(/\r\n?/g, "\n");
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    if (typeof field.setRangeText === "function") {
      field.setRangeText(normalized, start, end, "end");
    } else {
      field.value =
        field.value.slice(0, start) + normalized + field.value.slice(end);
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
  } catch {
    showNotice("无法读取剪贴板文字", "danger");
  }
}

async function pastePlainText() {
  const target = editor;
  if (
    target === null ||
    target.view.state.readOnly ||
    target.view.compositionStarted ||
    target.view.composing ||
    isAnyModalBlocking({ includeDocumentDialog: true })
  ) {
    return;
  }
  try {
    const text = await readClipboardText();
    if (
      editor !== target ||
      !text ||
      isAnyModalBlocking({ includeDocumentDialog: true })
    ) {
      return;
    }
    target.insertPlainText(text);
  } catch {
    showNotice("无法读取剪贴板文字", "danger");
  }
}
const statistics = ref<ReturnType<typeof writingStatistics> | null>(null);
let cachedDocumentStats: {
  text: string;
  base: WritingDocumentStatistics;
} | null = null;
let statisticsTimer: ReturnType<typeof setTimeout> | null = null;
let lastKeybindings = "";
function syncWritingEditorAndKeybindings() {
  const value = writingPreference.value;
  editor?.setWritingPreferences?.(value);
  const keys = validatedKeybindings(value.keybindings, commandRegistry, platform.value);
  const signature = JSON.stringify(keys);
  if (signature !== lastKeybindings) {
    lastKeybindings = signature;
    setCommandKeybindings(keys, () => { void shortcutRevision.value; });
    shortcutRevision.value++;
    editor?.refreshKeybindings?.();
    pushNativeSettingsShortcut();
  }
}
watch(writingPreference, syncWritingEditorAndKeybindings, { deep: true });
function refreshWritingStatistics() {
  if (statisticsTimer !== null) clearTimeout(statisticsTimer);
  statisticsTimer = setTimeout(() => {
    statisticsTimer = null;
    const tab = currentMarkdown.value;
    if (tab === null) {
      cachedDocumentStats = null;
      statistics.value = null;
      return;
    }
    const state = editor?.view.state;
    const selected = state?.selection.ranges.filter((range) => !range.empty)
      .map((range) => state.sliceDoc(range.from, range.to)).join(" ") ?? "";
    if (cachedDocumentStats === null || cachedDocumentStats.text !== tab.text) {
      cachedDocumentStats = {
        text: tab.text,
        base: writingDocumentStatistics(tab.text),
      };
    }
    statistics.value = writingStatisticsForSelection(
      cachedDocumentStats.base,
      selected,
    );
  }, 150);
}
function handleWritingSelectionChange() {
  refreshFormatToolbarState();
  refreshWritingStatistics();
}
const findController = shallowRef<FindReplaceController | null>(null);
let findOptions: FindReplaceOptions = { ...EMPTY_FIND_OPTIONS };
let mountSequence = 0;
let nextTabId = 1;
let lastWorkspaceActivePath: string | null = null;
const slashState = shallowRef<SlashMenuSnapshot>(null);
const linkImageEditor = shallowRef<LinkImageEditorState | null>(null);
const linkImageEditorPanel = ref<InstanceType<typeof LinkImageEditor> | null>(
  null,
);
let nextLinkImageEditorID = 1;
let linkImageEditorRevision = 0;
let linkImageComposingElement: HTMLInputElement | null = null;
const workspaceSnippetCommands = shallowRef<readonly CommandDefinition[]>([]);
const workspaceSnippetCommandsLoading = ref(false);
let snippetLoadSequence = 0;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let applyingExternal = false;
let restoringTabs = false;
const openingTabs = new Map<string, Promise<boolean>>();
const openingSingleRequests = new Map<string, number[]>();
const openingRequests = new Map<string, WorkspaceOpenRequest[]>();
let recentSelfRename:
  | { oldPath: string; newPath: string; at: number }
  | null = null;
const externalReadSequence = new Map<number, number>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

let watcher: WorkspaceWatcher | null = null;
let offSaveBeforeClose: (() => void) | null = null;
let offOpenFile: (() => void) | null = null;
let offFileDrop: (() => void) | null = null;
let openedFilesQueue: Promise<void> = Promise.resolve();
let appReady = false;
let pendingOpenSignal = false;

const imageInsertion = createImageInsertion({
  getEditor: () => editor,
  getFile: () => {
    const tab = currentMarkdown.value;
    const current = workspace.value;
    return tab?.kind === "workspace" &&
      current !== null &&
      tab.generation === current.generation
      ? tab.path
      : null;
  },
  getGeneration: () => workspace.value?.generation ?? 0,
  onError: () => showNotice("图片插入失败", "danger"),
});

const platform = computed<AppPlatform>(() => {
  const os = appInfo.value?.os;
  if (os) return appPlatform(os);
  const guess = navigator.platform.toLowerCase();
  if (guess.includes("mac")) return "macos";
  if (guess.includes("win")) return "windows";
  return "linux";
});
const homeDir = computed(() => appInfo.value?.homeDir ?? "");

const hasWorkspace = computed(() => workspace.value !== null);
const currentTab = computed<TabModel | null>(
  () => tabs.value.find((tab) => tab.id === activeTabId.value) ?? null,
);
const currentMarkdown = computed<DocumentTabModel | null>(() => {
  const tab = currentTab.value;
  return tab !== null && isEditableTab(tab) ? tab : null;
});
const currentPreview = computed<DocumentTabModel | null>(() => {
  const tab = currentTab.value;
  return tab?.kind === "preview" ? tab : null;
});
const currentPreviewKind = computed<PreviewKind>(() => {
  const tab = currentPreview.value;
  if (tab === null) {
    return "none";
  }
  return normalizePreviewKind(tab.previewKind, tab.path, tab.generation);
});
const currentPreviewImageSrc = computed<string | null>(() => {
  const tab = currentPreview.value;
  if (tab === null || currentPreviewKind.value !== "image") {
    return null;
  }
  const base = workspaceImageUrl(tab.path, tab.generation);
  if (base === null) {
    return null;
  }
  return tab.revision > 0 ? `${base}?v=${tab.revision}` : base;
});
const currentSettings = computed<SettingsTabModel | null>(() => {
  const tab = currentTab.value;
  return tab?.kind === "settings" ? tab : null;
});
const isMarkdownOpen = computed(() => currentMarkdown.value !== null);
const isForceSource = computed(
  () => currentMarkdown.value?.largeDocument?.tier === "force-source",
);
const effectiveEditorMode = computed<EditorMode>(() =>
  isForceSource.value ? "source" : mode.value,
);

const LARGE_DOCUMENT_EDIT_DEBOUNCE_MS = 120;

function isEditorActivelyComposing(): boolean {
  return (
    editorComposing.value ||
    Boolean(editor?.view.compositionStarted || editor?.view.composing)
  );
}

function applyActiveEditorMode(applied: EditorMode) {
  if (editor === null) return;
  editor.setMode(applied);
  mountedEditorForceSource = isForceSource.value;
  if (!slashEnabled.value[applied]) {
    slashMenu?.close();
  }
}

function updateTabLargeDocumentAssessment(tab: DocumentTabModel) {
  const next = assessDocumentSize(tab.text);
  tab.largeDocument = next;
  if (next.tier === "normal") {
    tab.largeWarningDismissed = false;
  }
  return next;
}

function syncTabLargeDocument(tab: DocumentTabModel) {
  const next = updateTabLargeDocumentAssessment(tab);
  const wantsForceSource = next.tier === "force-source";
  if (
    tab.id !== mountedEditorTabId ||
    editor === null ||
    mountedEditorForceSource === wantsForceSource
  ) {
    return;
  }
  if (isEditorActivelyComposing()) {
    pendingPostCompositionModeSync = true;
    return;
  }
  applyActiveEditorMode(effectiveEditorMode.value);
}

function schedulePostCompositionModeSync(tabId: number) {
  const targetEditor = editor;
  if (targetEditor === null || mountedEditorTabId !== tabId) {
    return;
  }
  const view = targetEditor.view;
  view.requestMeasure({
    key: postCompositionModeSyncKey,
    read: () => {
      queueMicrotask(() => {
        if (
          editor !== targetEditor ||
          mountedEditorTabId !== tabId ||
          isEditorActivelyComposing()
        ) {
          return;
        }
        const tab = findTab(tabId);
        if (tab === null || !isEditableTab(tab)) {
          return;
        }
        clearLargeDocumentTimer();
        if (largeDocumentDirtyTabId === tab.id) {
          largeDocumentDirtyTabId = null;
        }
        const needsModeReconcile = pendingPostCompositionModeSync;
        pendingPostCompositionModeSync = false;
        const next = updateTabLargeDocumentAssessment(tab);
        const wantsForceSource = next.tier === "force-source";
        if (
          needsModeReconcile ||
          mountedEditorForceSource !== wantsForceSource
        ) {
          applyActiveEditorMode(effectiveEditorMode.value);
        }
      });
    },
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
    if (tab !== null && isEditableTab(tab)) {
      syncTabLargeDocument(tab);
    }
  }, LARGE_DOCUMENT_EDIT_DEBOUNCE_MS);
}

const navigation = useWorkspaceNavigation({
  workspace,
  activeTabId,
  currentTab,
  findTab,
  getEditor: () => editor,
  getLinkImageEditor: () => linkImageEditor.value,
  getLinkImageEditorRevision: () => linkImageEditorRevision,
  onActiveTabChanged: () => {
    formatToolbar.value?.closeMenus();
  },
});

const {
  currentWorkspaceContext,
  isCurrentWorkspace,
  getTabNavigationRevision,
  getSettingsEntryRevision,
  noteExplicitSettingsEntry,
  getOrdinaryOpenActivationRevision,
  invalidateOlderOrdinaryOpens,
  latestCurrentSingleOpenRequest,
  beginWorkspaceNavigationIntent,
  nextSearchNavigationSequence,
  isSearchNavigationSequenceCurrent,
  nextLinkNavigationSequence,
  isLinkNavigationSequenceCurrent,
  captureWorkspaceActivation,
  workspaceActivationCurrent,
  captureNavigationSource,
  sourceDialogCurrent,
  navigationSourceCurrent,
  workspaceOpenRequestCurrent,
  latestCurrentWorkspaceOpenRequest,
  grantWorkspaceOpenHandoff,
} = navigation;

const tabSaving = useTabSaving({
  tabs,
  activeTabId,
  editorComposing,
  findTab,
  getEditorView: () => editor?.view ?? null,
  isBlockedByReferenceRename: () => referenceRenamePhase.value !== null,
  isTabFrozenByRecovery: (tab) =>
    recoveryDialog.value !== null && tabInRecoveryDialog(tab),
  markExternalState,
  writeRecoveryCopy: (tabId) => writeRecoveryCopy(tabId),
  startRecoveryTimer: (tabId) => startRecoveryTimer(tabId),
  forgetRecoveryForTab: (tab) => forgetRecoveryForTab(tab),
  onActiveCompositionEnd: () => {
    refreshFormatToolbarState();
    const tab = currentMarkdown.value;
    if (
      tab !== null &&
      (pendingPostCompositionModeSync || largeDocumentDirtyTabId === tab.id)
    ) {
      schedulePostCompositionModeSync(tab.id);
    }
  },
  onFlushAuxiliary: () => {
    void settings.flushWriting();
  },
  onBeforeExitSave: () => {
    settings.flushScheduledFonts();
    void settings.flushScheduledBackground();
    writeAllRecoveryCopies();
  },
  onAfterExitSave: () => {
    void persistTabsNow();
  },
});

const {
  clearTabSaveTimer,
  clearTabTimers,
  isWriteInFlight,
  waitForSaveQueue,
  rescheduleDirtyTabs,
  noteCompositionEndKey,
  handleEditorCompositionStart,
  handleEditorCompositionEnd,
  scheduleAutosave,
  applyAutosaveState,
  saveTab,
  saveAllTabs,
  saveWorkspaceTabs,
} = tabSaving;

const recovery = useCrashRecovery({
  tabs,
  activeTabId,
  currentMarkdown,
  workspace,
  findTab,
  findOpenTabForWorkspacePath: (root, path) =>
    findOpenTabForWorkspacePathIn(tabs.value, root, path),
  makeMarkdownTab,
  insertTab,
  activateTab,
  clearTabSaveTimers: clearTabTimers,
  scheduleAutosave,
  rescheduleDirtyTabs,
  saveTab,
  replaceActiveEditorDocument(text) {
    if (editor === null) return;
    applyingExternal = true;
    try {
      closeLinkImageEditor({ restoreFocus: false });
      const nextForced = isForceSource.value;
      if (nextForced && !mountedEditorForceSource) {
        applyActiveEditorMode("source");
      }
      editor.replaceDocument(text);
      if (!nextForced && mountedEditorForceSource) {
        applyActiveEditorMode(effectiveEditorMode.value);
      }
    } finally {
      applyingExternal = false;
    }
  },
  focusEditor() {
    editor?.focus();
  },
  onBeforeShowDialog() {
    closeCommandPalette();
    closePopoverMenus();
  },
  showNotice(text, tone) {
    showNotice(text, tone);
  },
});

const {
  recoveryDialog,
  recoveryChecking,
  needsRecoveryCopy,
  waitForRecoveryOperations,
  waitForDialogClosed,
  tabInRecoveryDialog,
  startRecoveryTimer,
  stopAllRecoveryTimers,
  forgetRecoveryForTab,
  pruneClosedTabRecovery,
  writeRecoveryCopy,
  writeAllRecoveryCopies,
  resumeRecoveryCopies,
  resumeRecoveryCopiesAfterPending,
  maybeShowRecoveryDialog,
  discardRecoveryCopies,
  finishRecovery,
  keepRestoredContent,
} = recovery;
const comparisonDisplayed = computed(() => comparisonOpen.value && isMarkdownOpen.value);
const comparisonDocuments = computed<ComparisonDocument[]>(() => {
  if (!comparisonDisplayed.value) return [];
  return tabs.value
    .filter((tab): tab is DocumentTabModel => isEditableTab(tab))
    .map((tab) => ({
      id: tab.id,
      name: tab.kind === "single" ? displayPath(tab.path, homeDir.value) : tab.path,
      text: tab.text,
      sourceKey: `${tab.id}:${tab.kind}:${tab.path}:${tab.generation}`,
      largeDocumentTier: tab.largeDocument?.tier,
    }));
});
const comparisonDocument = computed(() =>
  comparisonDocuments.value.find((doc) => doc.id === comparisonTabId.value) ??
  comparisonDocuments.value.find((doc) => doc.id === currentMarkdown.value?.id) ?? null,
);

let frontmatterOpenSequence = 0;
async function openFrontmatter() {
  const tab = currentMarkdown.value;
  const view = editor?.view;
  if (
    !tab ||
    !view ||
    view.compositionStarted ||
    view.composing ||
    isAnyModalBlocking({ includeDocumentDialog: true })
  ) {
    return;
  }
  const doc = view.state.doc;
  const request = ++frontmatterOpenSequence;
  try {
    const [{ readFrontmatter, applyFrontmatter }, dialogModule] =
      await Promise.all([
        import("./app/frontmatter"),
        frontmatterDialogComponent.value
          ? Promise.resolve(null)
          : import("./components/FrontmatterDialog.vue"),
      ]);
    if (dialogModule !== null) {
      frontmatterDialogComponent.value = markRaw(dialogModule.default);
    }
    if (
      request !== frontmatterOpenSequence ||
      currentMarkdown.value?.id !== tab.id ||
      editor?.view !== view ||
      view.state.doc !== doc ||
      view.compositionStarted ||
      view.composing ||
      isAnyModalBlocking({ includeDocumentDialog: true })
    ) {
      return;
    }
    const draft = readFrontmatter(doc.toString());
    closePopovers({
      linkImage: true,
      slash: true,
      modeMenu: true,
      formatToolbar: true,
      outline: "focus-toggle",
      find: "keep-focus",
      palette: true,
    });
    frontmatterSession.value = { tabId: tab.id, view, doc, draft, applyFrontmatter };
  } catch (cause) { showNotice(errorText(cause), "danger"); }
}

function applyFrontmatterChange(change: { from: number; to: number; insert: string } | null) {
  const session = frontmatterSession.value;
  frontmatterSession.value = null;
  if (!session || currentMarkdown.value?.id !== session.tabId || editor?.view !== session.view || session.view.state.doc !== session.doc) return;
  if (change) session.view.dispatch({ changes: change, annotations: isolateHistory.of("full"), userEvent: "input.frontmatter" });
  session.view.focus();
}

function abortDocumentExport() {
  const job = exportJob.value;
  if (!job) return;
  job.controller.abort();
  if (job.token) void cancelDocumentExport(job.token).catch(() => {});
  exportJob.value = null;
}

async function exportCurrentDocument(format: "html" | "pdf" | "rich") {
  const tab = currentMarkdown.value;
  const view = editor?.view;
  if (!tab || !view || exportJob.value || editorComposing.value) return;
  const doc = view.state.doc, path = tab.path, generation = tab.generation;
  const controller = new AbortController();
  const current = () => !controller.signal.aborted && editor?.view === view && view.state.doc === doc &&
    currentMarkdown.value?.id === tab.id && tab.path === path && tab.generation === generation;
  const job = { controller, token: "", current };
  exportJob.value = job;
  try {
    if (format !== "rich") {
      const destination = await chooseDocumentExport(format, tab.name.replace(/\.md$/i, ""));
      job.token = destination.token;
      if (!current() || destination.canceled) return;
    }
    showNotice("正在准备导出，按 Esc 可取消", "muted");
    const { prepareDocumentExport, captureExportReadingStyle } = await import("./app/document-export");
    if (!current()) return;
    const style = {
      ...captureExportReadingStyle(view.contentDOM),
      ...writingPreference.value,
      cjkTypography: format !== "rich" && writingPreference.value.cjkTypography,
      css: writingPreference.value.customCss,
    };
    const prepared = await prepareDocumentExport({
      source: doc.toString(), title: tab.name.replace(/\.md$/i, ""),
      resolveImage: (source) => tab.kind === "workspace" ? resolveImageUrl(source, path, generation) : null,
      signal: controller.signal, isCurrent: current, style, expandCallouts: format !== "html",
    });
    if (!current()) return;
    const saved = format === "html" ? await saveHTMLExport(job.token, prepared.html)
      : format === "pdf" ? await savePDFExport(job.token, prepared.html)
      : await copyRichDocument(prepared.html, prepared.plainText);
    if (current()) showNotice((format === "rich" ? "已复制为富文本" : `已导出：${saved}`) + (prepared.warnings.length ? `；${prepared.warnings.join("；")}` : ""), "muted");
  } catch (cause) {
    if (current()) showNotice(`导出失败：${errorText(cause)}`, "danger");
  } finally {
    if (job.token) void cancelDocumentExport(job.token).catch(() => {});
    if (exportJob.value === job) exportJob.value = null;
  }
}

watch(() => [currentMarkdown.value?.id, currentMarkdown.value?.path, currentMarkdown.value?.generation, currentMarkdown.value?.text, editorRevision.value] as const, () => {
  const session = frontmatterSession.value;
  if (session && (currentMarkdown.value?.id !== session.tabId || editor?.view !== session.view || editor.view.state.doc !== session.doc)) frontmatterSession.value = null;
  if (exportJob.value && !exportJob.value.current()) { abortDocumentExport(); showNotice("文档已变化，已取消导出", "muted"); }
});

function reorderOpenTab(sourceId: number, targetId: number, after: boolean) {
  if (isAppModalOpen()) return;
  const next = reorderTabs(tabs.value, sourceId, targetId, after);
  if (next === tabs.value) return;
  tabs.value = [...next];
  schedulePersistTabs();
}

function toggleComparison() {
  comparisonOpen.value = !comparisonOpen.value;
  comparisonNavigationSequence += 1;
  closeOutlineOverlay();
}

function closeComparison() {
  comparisonOpen.value = false;
  comparisonNavigationSequence += 1;
  void nextTick(() => topBar.value?.focusComparisonToggle());
}

function resolveComparisonImage(source: string, id: number): string | null {
  const tab = findTab(id);
  return tab?.kind === "workspace" ? resolveImageUrl(source, tab.path, tab.generation) : null;
}

async function openComparisonLink(href: string, id: number) {
  const source = findTab(id);
  if (!source || !isEditableTab(source) || editorComposing.value) return;
  const sequence = ++comparisonNavigationSequence;
  const revision = source.revision;
  const sourceKey = comparisonDocument.value?.sourceKey;
  await activateTab(id, false);
  if (
    sequence !== comparisonNavigationSequence || !comparisonOpen.value ||
    currentMarkdown.value?.id !== id || source.revision !== revision ||
    comparisonDocument.value?.sourceKey !== sourceKey
  ) return;
  await openLinkAddress(href.replace(/&/g, "&amp;").replace(/\\/g, "\\\\"));
}

const outlineContentWidth = computed(() => {
  if (!hasWorkspace.value || !isWide.value) {
    return viewportWidth.value;
  }
  return Math.max(0, viewportWidth.value - sidebarWidth.value);
});
const outlineWide = computed(
  () => !comparisonDisplayed.value && outlinePlacement(outlineContentWidth.value) === "fixed",
);

const popovers = usePopoversAndFocus({
  hasWorkspace,
  isWide,
  isMarkdownOpen,
  outlineWide,
  outlineVisible,
  isPaletteOpen: computed(() => paletteSession.value !== null),
  isSlashOpen: computed(() => slashState.value !== null),
  isRecoveryDialogOpen: () => recoveryDialog.value !== null,
  isRecoveryChecking: () => recoveryChecking.value,
  isUnusedImagesDialogOpen: () => unusedImagesDialog.value !== null,
  isDocumentDialogOpen: documentDialogOpen,
  setOutlineVisiblePreference,
  closeLinkImageEditor,
  closeSlashMenu: () => slashMenu?.close(),
  closeModeMenu: () => topBar.value?.closeModeMenu(),
  closeFormatToolbarMenus: () => formatToolbar.value?.closeMenus(),
  closeFind: (closeOptions) => editor?.search.close(closeOptions),
  closeCommandPalette,
  focusOutlineActiveHeading: () => {
    if (outlinePanel.value !== null) {
      pendingOutlineFocus = null;
      outlinePanel.value.focusActiveHeading();
    } else if (activeTabId.value !== null && !outlinePanelFixed.value) {
      pendingOutlineFocus = { tabId: activeTabId.value };
    }
  },
  focusSearchInput: () => {
    if (canAutoFocusWorkspaceSearch.value) {
      sidebar.value?.focusSearchInput();
    }
  },
  focusSearchButton: () => sidebar.value?.focusSearchButton(),
});

const {
  sidebarOpen,
  overlaySidebar,
  sidebarShown,
  showSidebarToggle,
  outlineOverlayOpen,
  searchOpen,
  dialog,
  paletteFocus,
  linkImageFocus,
  isAppModalOpen,
  isAnyModalBlocking,
  askDialog,
  resolveDialog,
  cancelOpenDialog,
  closePopovers,
  closePopoverMenus,
  closePalettePopovers,
  handleModeMenuWillOpen,
  handleFormatToolbarMenuWillOpen,
  handleFindOpened,
  toggleSidebar,
  closeOverlaySidebar,
  dismissOverlaySidebar,
  handleContentPointerDown,
  closeOutlineOverlay,
  toggleOutline,
  handleOutlineNavigate,
  openWorkspaceSearch,
  closeWorkspaceSearch,
} = popovers;

const shortcuts = useGlobalShortcuts({
  platform,
  isAppModalOpen,
  isDocumentDialogOpen: documentDialogOpen,
  isPaletteOpen: () => paletteSession.value !== null,
  isSlashOpen: () => slashState.value !== null,
  isFindOpen: () => editor?.search.snapshot().open === true,
  isOutlineOverlayOpen: () => outlineOverlayOpen.value,
  isOverlaySidebarOpen: () => overlaySidebar.value,
  isSearchOpen: () => searchOpen.value,
  isSettingsActive: () => currentSettings.value !== null,
  hasActiveExport: () => exportJob.value !== null,
  getLinkImageEditor: () =>
    linkImageEditor.value === null
      ? null
      : { preserveEditorFocus: linkImageEditor.value.session.preserveEditorFocus },
  getEditorDom: () => editor?.view.dom ?? null,
  getEditorContentDom: () => editor?.view.contentDOM ?? null,
  commandContextAllows,
  getCommandContext: () => commandContext(editor?.view ?? null),
  noteCompositionEndKey,
  abortDocumentExport: () => {
    abortDocumentExport();
    showNotice("已取消导出", "muted");
  },
  closeLinkImageEditor: () => closeLinkImageEditor(),
  focusLinkImageFirstField: () => linkImageEditorPanel.value?.focusFirstField(),
  closeCommandPalette,
  switchPaletteMode: (nextMode) => palette.value?.switchMode(nextMode),
  closeFind: () => editor?.search.close(),
  closeOutlineOverlay: () => closeOutlineOverlay(true),
  dismissOverlaySidebar,
  closeWorkspaceSearch: () => closeWorkspaceSearch(),
});

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function motionDurationMs(varName: string): number {
  if (prefersReducedMotion()) {
    return 0;
  }
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(varName)
    .trim();
  if (!raw) return 0;
  if (raw.endsWith("ms")) return Math.max(0, Number.parseFloat(raw) || 0);
  if (raw.endsWith("s")) {
    return Math.max(0, (Number.parseFloat(raw) || 0) * 1000);
  }
  return 0;
}

const outlineDisplayed = computed(
  () =>
    isMarkdownOpen.value &&
    (outlineWide.value ? outlineVisible.value : outlineOverlayOpen.value),
);

function createPanelMotion<
  EnterWide extends string,
  EnterNarrow extends string,
  LeaveNarrow extends string,
>(options: {
  open: Ref<boolean>;
  enabled: Ref<boolean>;
  wide: Ref<boolean>;
  enterWide: EnterWide;
  enterNarrow: EnterNarrow;
  leaveNarrow: LeaveNarrow;
  leaveDurationToken: string;
}) {
  const phase = ref<"idle" | EnterWide | EnterNarrow | LeaveNarrow>("idle");
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (leaveTimer !== null) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    phase.value = "idle";
  };
  const leaving = computed(() => phase.value === options.leaveNarrow);
  const entering = computed(
    () =>
      phase.value === options.enterWide ||
      phase.value === options.enterNarrow,
  );
  watch(
    [options.open, options.enabled, options.wide],
    ([open, enabled, wide], [prevOpen, prevEnabled, prevWide]) => {
      if (!enabled || enabled !== prevEnabled || wide !== prevWide) {
        clear();
        return;
      }
      if (open && !prevOpen) {
        clear();
        if (!prefersReducedMotion()) {
          phase.value = wide ? options.enterWide : options.enterNarrow;
        }
      } else if (!open && prevOpen) {
        clear();
        if (!wide) {
          const duration = motionDurationMs(options.leaveDurationToken);
          if (duration > 0) {
            phase.value = options.leaveNarrow;
            leaveTimer = setTimeout(clear, duration + 60);
          }
        }
      }
    },
    { flush: "sync" },
  );
  return { phase, clear, leaving, entering };
}

const {
  phase: outlinePhase,
  clear: clearOutlineMotion,
  leaving: outlineLeaving,
  entering: outlineEntering,
} = createPanelMotion({
  open: outlineDisplayed,
  enabled: isMarkdownOpen,
  wide: outlineWide,
  enterWide: "entering-fixed",
  enterNarrow: "entering-floating",
  leaveNarrow: "leaving-floating",
  leaveDurationToken: "--motion-duration-exit",
});
const outlinePanelFixed = computed(() =>
  outlineLeaving.value ? false : outlineWide.value,
);

watch(
  outlineLeaving,
  (leaving) => {
    if (
      leaving &&
      outlineAside.value?.contains(document.activeElement) &&
      document.activeElement instanceof HTMLElement
    ) {
      document.activeElement.blur();
    }
  },
  { flush: "post" },
);

const {
  phase: sidebarPhase,
  clear: clearSidebarMotion,
  leaving: sidebarLeaving,
  entering: sidebarEntering,
} = createPanelMotion({
  open: sidebarShown,
  enabled: hasWorkspace,
  wide: isWide,
  enterWide: "entering-pinned",
  enterNarrow: "entering-overlay",
  leaveNarrow: "leaving-overlay",
  leaveDurationToken: "--motion-duration-enter",
});
const sidebarRenderMode = computed<"pinned" | "overlay">(() =>
  sidebarLeaving.value ? "overlay" : isWide.value ? "pinned" : "overlay",
);
const comparisonEntering = ref(false);
watch(
  comparisonDisplayed,
  (open, prev) => {
    comparisonEntering.value = open && !prev && !prefersReducedMotion();
  },
  { flush: "sync" },
);
const formatToolbarEntering = ref(false);
watch(
  formatToolbarVisible,
  (open, prev) => {
    formatToolbarEntering.value =
      open && !prev && isMarkdownOpen.value && !prefersReducedMotion();
  },
  { flush: "sync" },
);
const activeEditorView = computed(() => {
  void editorRevision.value;
  return editor?.view ?? null;
});
const outlinePanelKey = computed(() => {
  const tab = currentMarkdown.value;
  return tab === null ? "" : `${tab.id}:${editorRevision.value}`;
});

function commandContextAllows(command: CommandDefinition): boolean {
  if (documentDialogOpen()) return false;
  return (
    (!command.requiresWorkspace || hasWorkspace.value) &&
    (!command.requiresOpenTab || tabs.value.length > 0) &&
    (!command.requiresActiveMarkdown || currentMarkdown.value !== null) &&
    (!command.requiresMultipleTabs || tabs.value.length > 1) &&
    (!command.requiresClosedTab || closedTabs.value.length > 0) &&
    (command.formatToolbarState === undefined ||
      command.formatToolbarState ===
        (formatToolbarVisible.value ? "visible" : "hidden"))
  );
}

function buildPaletteCommands(): readonly CommandDefinition[] {
  return [...commandRegistry, ...workspaceSnippetCommands.value].filter(
    (command) =>
      commandContextAllows(command) &&
      (command.scope === "app" ||
        (command.scope === "editor" && isMarkdownOpen.value && editor !== null)),
  );
}

const paletteMenuCommands = shallowRef<readonly CommandDefinition[]>([]);

watchEffect(() => {
  if (paletteSession.value === null) {
    paletteMenuCommands.value = [];
    return;
  }
  paletteMenuCommands.value = buildPaletteCommands();
});

const selectedTreePath = computed(() => {
  const tab = currentTab.value;
  return tab?.kind === "workspace" || tab?.kind === "preview"
    ? tab.path
    : null;
});

const rootName = computed(() =>
  workspace.value ? absoluteBaseName(workspace.value.root) : "",
);
const expandedForRoot = computed(() => {
  if (!workspace.value) return [];
  return expandedByRoot.value[workspace.value.root] ?? [];
});

const saveStatus = computed(() => {
  const tab = currentMarkdown.value;
  if (tab === null) {
    return null;
  }
  return saveStatusPresentation(tab.savePhase, tab.mixedLineEndings);
});

const banner = computed(() => {
  const tab = currentMarkdown.value;
  if (tab === null) {
    return null;
  }
  const large = tab.largeDocument;
  const largeDocumentForced =
    large && large.tier === "force-source" && large.reason !== null
      ? {
          reason: large.reason,
          utf8Bytes: large.utf8Bytes,
          maxLineLength: large.maxLineLength,
        }
      : null;
  const largeDocumentWarn =
    large &&
    large.tier === "warn" &&
    large.reason !== null &&
    !tab.largeWarningDismissed &&
    effectiveEditorMode.value !== "source"
      ? {
          reason: large.reason,
          utf8Bytes: large.utf8Bytes,
          maxLineLength: large.maxLineLength,
        }
      : null;
  return selectBanner({
    deleted: tab.externalState === "deleted",
    externallyModified: tab.externalState === "modified",
    saveError: tab.saveError,
    saveErrorDetail: tab.saveErrorDetail,
    mixedLineEndings: tab.mixedLineEndings,
    singleFile: tab.kind === "single",
    restored: tab.restored,
    largeDocumentForced,
    largeDocumentWarn,
  });
});

function syncEditorGeometryNow() {
  const view = activeEditorView.value;
  if (!view || !isMarkdownOpen.value || !view.dom.isConnected) {
    return;
  }
  view.requestMeasure();
  view.lineBlockAtHeight(0);
}

watch(
  [
    () => (isWide.value ? sidebarShown.value : false),
    () => (isWide.value && sidebarShown.value ? sidebarWidth.value : 0),
    () => (outlineWide.value ? outlineDisplayed.value : false),
    comparisonDisplayed,
    viewportWidth,
    isMarkdownOpen,
    formatToolbarVisible,
    () => banner.value !== null,
    () => writingPreference.value.fontSize,
    () => writingPreference.value.lineHeight,
    () => writingPreference.value.contentWidth,
  ],
  () => {
    syncEditorGeometryNow();
  },
  { flush: "post" },
);

const topBarTabs = computed<TopBarTab[]>(() => {
  const documents = tabs.value.filter(isDocumentTab);
  const suffixes = distinguishingSuffixes(documents, rootName.value);
  return tabs.value.map((tab) => {
    if (tab.kind === "settings") {
      return {
        id: tab.id,
        name: "设置",
        suffix: null,
        title: "设置",
        problem: null,
        problemLabel: "",
      };
    }
    const badge = tabBadge(tab);
    return {
      id: tab.id,
      name: fileDisplayName(
        { name: tab.name, isDir: false },
        effectiveHideMarkdownExtension.value,
      ),
      suffix: suffixes.get(tab.id) ?? null,
      title: tabTooltip(tab, rootName.value),
      problem: badge?.tone ?? null,
      problemLabel: badge?.label ?? "",
    };
  });
});

const startState = computed(
  () => workspace.value === null && tabs.value.length === 0,
);
const noFileState = computed(
  () => workspace.value !== null && tabs.value.length === 0,
);

function isMissingFolderError(error: unknown): boolean {
  return errorText(error) === MISSING_FOLDER_ERROR;
}

function showFolderOpenFailure(error: unknown) {
  showNotice(
    folderOpenFailureMessage(error),
    "danger",
    undefined,
    errorText(error),
    "folder-open-failure",
  );
}

function findTab(id: number | null): TabModel | null {
  if (id === null) return null;
  return tabs.value.find((tab) => tab.id === id) ?? null;
}

function openingKey(
  kind: "workspace" | "single",
  path: string,
  scope = "",
): string {
  return `${kind}\u0000${scope}\u0000${path}`;
}

function tabKey(tab: Pick<DocumentTabModel, "kind" | "path">): string {
  return `${tab.kind}\u0000${tab.path}`;
}

function workspaceAbsolutePath(root: string, path: string): string {
  return joinWorkspacePath(root, path);
}

function sameFilePath(left: string, right: string): boolean {
  const normalize = (value: string) => {
    const slashed = value.replace(/\\/g, "/");
    return /^[a-z]:(?=\/|$)/.test(slashed)
      ? `${slashed[0]!.toUpperCase()}${slashed.slice(1)}`
      : slashed;
  };
  return normalize(left) === normalize(right);
}

function isTabForWorkspacePath(
  tab: Pick<DocumentTabModel, "kind" | "path">,
  root: string,
  path: string,
): boolean {
  if (tab.kind === "workspace") return tab.path === path;
  return (
    tab.kind === "single" &&
    sameFilePath(tab.path, workspaceAbsolutePath(root, path))
  );
}

function findOpenTabForWorkspacePathIn(
  list: readonly TabModel[],
  root: string,
  path: string,
): DocumentTabModel | undefined {
  const workspaceTab = list.find(
    (tab): tab is DocumentTabModel =>
      isDocumentTab(tab) && tab.kind === "workspace" && tab.path === path,
  );
  if (workspaceTab !== undefined) {
    return workspaceTab;
  }
  return list.find(
    (tab): tab is DocumentTabModel =>
      isDocumentTab(tab) &&
      tab.kind === "single" &&
      isTabForWorkspacePath(tab, root, path),
  );
}

function findOpenTabForWorkspacePath(
  root: string,
  path: string,
): TabModel | undefined {
  return findOpenTabForWorkspacePathIn(tabs.value, root, path);
}

function showNotice(
  text: string,
  tone: Notice["tone"] = "success",
  duration?: number,
  detail?: string,
  kind?: Notice["kind"],
) {
  const visibleFor =
    duration ??
    (detail === undefined ? NOTICE_DURATION_MS : NOTICE_DETAIL_DURATION_MS);
  if (noticeTimer !== null) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  const next: Notice = { text, tone };
  if (detail !== undefined) next.detail = detail;
  if (kind !== undefined) next.kind = kind;
  notice.value = next;
  if (visibleFor > 0) {
    noticeTimer = setTimeout(() => {
      notice.value = null;
      noticeTimer = null;
    }, visibleFor);
  }
}

function clearNotice(kind: NonNullable<Notice["kind"]>) {
  if (notice.value?.kind !== kind) {
    return;
  }
  if (noticeTimer !== null) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  notice.value = null;
}

function rememberRecent(folder: string) {
  const next = [folder, ...recentFolders.value.filter((item) => item !== folder)]
    .slice(0, 10);
  recentFolders.value = next;
  missingRecent.value = missingRecent.value.filter((item) => item !== folder);
}

async function removeRecent(folder: string) {
  recentFolders.value = recentFolders.value.filter((item) => item !== folder);
  if (missingLastFolder.value === folder) {
    missingLastFolder.value = null;
  }
  try {
    await removeRecentFolder(folder);
  } catch {}
}

function recentFilesForRoot(root: string): string[] {
  return recentFilesByRoot.value[root] ?? [];
}

function rememberRecentWorkspaceFile(root: string, path: string) {
  if (!/\.md$/i.test(path)) {
    return;
  }
  const current = recentFilesForRoot(root);
  const next = rememberRecentFilePath(current, path);
  if (
    next.length === current.length &&
    next.every((item, index) => item === current[index])
  ) {
    return;
  }
  recentFilesByRoot.value = {
    ...recentFilesByRoot.value,
    [root]: next,
  };
  schedulePersistTabs();
}

function forgetRecentWorkspacePath(path: string, isDir: boolean) {
  const root = workspace.value?.root;
  if (root === undefined) return;
  const current = recentFilesForRoot(root);
  const next = current.filter((item) =>
    isDir ? item !== path && !item.startsWith(`${path}/`) : item !== path,
  );
  if (next.length === current.length) {
    return;
  }
  recentFilesByRoot.value = {
    ...recentFilesByRoot.value,
    [root]: next,
  };
  schedulePersistTabs();
}

function setRecentFilesForRoot(
  root: string,
  files: readonly string[] | undefined,
) {
  recentFilesByRoot.value = {
    ...recentFilesByRoot.value,
    [root]: normalizeRecentFiles(files),
  };
}

function markMissing(folder: string) {
  if (!missingRecent.value.includes(folder)) {
    missingRecent.value = [...missingRecent.value, folder];
  }
}

function handleResize() {
  viewportWidth.value = window.innerWidth;
  if (!isWide.value) {
    overlaySidebar.value = false;
  }
}

function updateSidebarWidth(width: number) {
  sidebarWidth.value = width;
}

function commitSidebarWidth(width: number) {
  sidebarWidth.value = width;
  void setSidebarWidth(width).catch(() => {});
}

function resetSidebarWidth() {
  commitSidebarWidth(252);
}

function handleExpandedChange(folders: string[]) {
  if (!workspace.value) {
    return;
  }
  const root = workspace.value.root;
  expandedByRoot.value = {
    ...expandedByRoot.value,
    [root]: [...folders],
  };
  void setExpandedFolders(root, [...folders]).catch(() => {});
}

function markExternalState(tab: TabModel, next: "none" | "modified" | "deleted") {
  if (!isDocumentTab(tab)) return;
  tab.externalState = next;
  tab.revision += 1;
  if (next !== "none") {
    writeRecoveryCopy(tab.id);
    if (next === "deleted") {
      startRecoveryTimer(tab.id);
    }
  }
}

function handleEditorChange(tabId: number, text: string) {
  const tab = findTab(tabId);
  if (tab === null || !isEditableTab(tab)) {
    return;
  }
  if (paletteSession.value !== null) {
    const sessionAtChange = paletteSession.value;
    queueMicrotask(() => {
      if (paletteSession.value === sessionAtChange) {
        closeCommandPalette();
      }
    });
  }
  tab.text = text;
  if (applyingExternal) {
    return;
  }
  scheduleLargeDocumentAssessment(tab.id);
  applyAutosaveState(tab);
}

function makeMarkdownTab(
  kind: "workspace" | "single",
  path: string,
  name: string,
  text: string,
  options: {
    generation?: number;
    snapshot?: EditorRestoreState | null;
  } = {},
): DocumentTabModel {
  const detected = detectLineEndings(text);
  const normalized = normalizeLineEndings(text);
  return {
    id: nextTabId++,
    kind,
    path,
    name,
    text: normalized,
    originalText: normalized,
    lineEnding: detected.ending,
    mixedLineEndings: detected.mixed,
    savePhase: detected.mixed ? "mixed" : "saved",
    saveError: null,
    saveErrorDetail: null,
    externalState: "none",
    revision: 0,
    restored: false,
    recoveryId: null,
    generation:
      kind === "workspace"
        ? options.generation ?? workspace.value?.generation ?? 0
        : 0,
    largeDocument: assessDocumentSize(normalized),
    largeWarningDismissed: false,
    snapshot: options.snapshot ?? null,
  };
}

function previewFolderFor(path: string): string {
  const root = workspace.value?.root ?? "";
  const parent = relativeParent(path);
  return parent === "."
    ? displayPath(root, homeDir.value)
    : displayPath(workspaceAbsolutePath(root, parent), homeDir.value);
}

function normalizePreviewKind(
  value: string | undefined,
  path: string,
  generation: number,
): PreviewKind {
  if (
    value === "image" ||
    value === "text" ||
    value === "table" ||
    value === "none"
  ) {
    return value;
  }
  return workspaceImageUrl(path, generation) !== null ? "image" : "none";
}

function normalizeOpenPolicy(value: string | undefined): OpenPolicy | undefined {
  if (value === "direct" || value === "confirm" || value === "blocked") {
    return value;
  }
  return undefined;
}

function makePreviewTab(
  path: string,
  name: string,
  size: number,
  options: {
    generation?: number;
    previewKind?: string;
    openPolicy?: string;
  } = {},
): DocumentTabModel {
  const generation = options.generation ?? workspace.value?.generation ?? 0;
  return {
    id: nextTabId++,
    kind: "preview",
    path,
    name,
    text: "",
    originalText: "",
    lineEnding: "\n",
    mixedLineEndings: false,
    savePhase: "idle",
    saveError: null,
    saveErrorDetail: null,
    externalState: "none",
    revision: 0,
    restored: false,
    recoveryId: null,
    generation,
    previewSize: size,
    previewFolder: previewFolderFor(path),
    previewKind: normalizePreviewKind(options.previewKind, path, generation),
    previewOpenPolicy: normalizeOpenPolicy(options.openPolicy),
    snapshot: null,
  };
}

function insertTab(tab: TabModel) {
  const index = insertionIndex(tabs.value, activeTabId.value);
  tabs.value.splice(index, 0, tab);
}

function snapshotActiveEditor() {
  const tab = findTab(activeTabId.value);
  if (tab === null || !isEditableTab(tab) || editor === null) {
    return;
  }
  if (largeDocumentDirtyTabId === tab.id) {
    clearLargeDocumentTimer();
    largeDocumentDirtyTabId = null;
    updateTabLargeDocumentAssessment(tab);
  }
  const state = editor.getRestoreState();
  tab.snapshot = markRaw({
    selection: state.selection ?? null,
    history: state.history ?? null,
    scrollTopLine: state.scrollTopLine ?? null,
    scrollTopOffset: state.scrollTopOffset ?? null,
  });
}

function clearEditor(options?: { preserveGuardId?: number }) {
  pendingPreviewFocusTabId = null;
  if (
    options?.preserveGuardId === undefined ||
    openingGuard.currentId() !== options.preserveGuardId
  ) {
    openingGuard.cancelCurrent();
  }
  tableDialogOpenSequence += 1;
  pendingTableDialogTabId = null;
  const openTable = tableDialogState.value;
  tableDialogState.value = null;
  openTable?.session.dispose();
  frontmatterSession.value = null;
  closeLinkImageEditor({ restoreFocus: false });
  slashMenu?.destroy();
  slashMenu = null;
  slashState.value = null;
  const search = editor?.search.snapshot();
  if (search !== undefined) {
    findOptions = {
      query: search.query,
      replacement: search.replacement,
      caseSensitive: search.caseSensitive,
      regexp: search.regexp,
    };
  }
  findController.value = null;
  editor?.destroy();
  editor = null;
  clearLargeDocumentTimer();
  mountedEditorTabId = null;
  mountedEditorForceSource = false;
  largeDocumentDirtyTabId = null;
  pendingPostCompositionModeSync = false;
  editorRevision.value += 1;
  editorComposing.value = false;
  formatToolbarState.value = EMPTY_FORMAT_TOOLBAR_STATE;
  editorHost.value?.replaceChildren();
}

async function mountActive(
  focus = true,
  navigationIntent?: number,
  preAcquiredGuard?: OpeningGuardHandle | null,
): Promise<WorkspaceActivation | null> {
  const sequence = ++mountSequence;
  clearEditor({ preserveGuardId: preAcquiredGuard?.id });
  const releasePreAcquired = () => {
    preAcquiredGuard?.cancel();
  };
  const target = findTab(activeTabId.value);
  if (target === null || !isEditableTab(target)) {
    releasePreAcquired();
    return null;
  }
  lastActiveDocumentId = target.id;
  await nextTick();
  if (sequence !== mountSequence) {
    releasePreAcquired();
    return null;
  }
  const tab = findTab(activeTabId.value);
  if (tab === null || tab.id !== target.id || !isEditableTab(tab)) {
    releasePreAcquired();
    return null;
  }
  const host = editorHost.value;
  if (!host) {
    releasePreAcquired();
    return null;
  }
  const restore = tab.snapshot;
  tab.snapshot = null;
  const guard =
    preAcquiredGuard ??
    (tab.kind === "workspace"
      ? openingGuard.begin({
          tabId: tab.id,
          kind: "workspace",
          root: workspace.value?.root ?? "",
          path: tab.path,
        })
      : null);
  try {
    host.replaceChildren();
    editor = createEditor({
      parent: host,
      doc: tab.text,
      mode: effectiveEditorMode.value,
      writingPreferences: writingPreference.value,
      platform: platform.value,
      restore: restore ?? undefined,
      find: findOptions,
      linkCompletion: {
        getSource: () => tab.kind === "workspace" && currentMarkdown.value?.id === tab.id && workspace.value?.generation === tab.generation ? tab.path : null,
        getFiles: () => linkCompletionFiles.value,
        getIdentity: () => `${workspace.value?.root}:${workspace.value?.generation}:${tab.id}:${tab.path}`,
      },
      resolveImage: (src) =>
        tab.kind === "workspace"
          ? resolveImageUrl(src, tab.path, tab.generation)
          : null,
      onPasteImage: (ticket) => imageInsertion.handlePaste(ticket),
      onChange: (text) => {
        handleEditorChange(tab.id, text);
        refreshWritingStatistics();
      },
      onCompositionStart: () => handleEditorCompositionStart(tab.id),
      onCompositionEnd: () => handleEditorCompositionEnd(tab.id),
      onSelectionChange: handleWritingSelectionChange,
      onEditLinkImage: handleEditLinkImage,
      onEditTable: handleEditTable,
      onOpenLink: (source) => {
        void openLinkAddress(source);
      },
    });
    mountedEditorTabId = tab.id;
    mountedEditorForceSource = isForceSource.value;
    if (referenceRenamePhase.value !== null) editor.setReadOnly(true);
    editorComposing.value = false;
    refreshFormatToolbarState();
    refreshWritingStatistics();
    const activation =
      navigationIntent === undefined
        ? null
        : captureWorkspaceActivation(tab, navigationIntent);
    editorRevision.value += 1;
    slashMenu = createSlashMenu({
      view: editor.view,
      platform: platform.value,
      commands: () => slashCommandList(workspaceSnippetCommands.value),
      enabled: () => slashEnabled.value[effectiveEditorMode.value],
      onOpen: () => {
        void refreshSnippetCommands();
      },
      onClose: () => {
        clearSnippetCommands();
      },
      onChange: (state) => {
        slashState.value = state;
      },
    });
    findController.value = editor.search;
    if (focus) {
      editor.focus();
    }
    guard?.scheduleAfterPaint(2000);
    return activation;
  } catch (error) {
    guard?.cancel();
    throw error;
  }
}

function executeSlashCommand(index: number) {
  slashMenu?.execute(index);
}

function highlightSlashCommand(index: number) {
  slashMenu?.highlight(index);
}

function canFocusPreviewCanvas(): boolean {
  if (
    isAnyModalBlocking({ includeDocumentDialog: true }) ||
    paletteSession.value !== null
  ) {
    return false;
  }
  const active = document.activeElement;
  if (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement
  ) {
    return false;
  }
  return true;
}

watch(filePreviewRef, (instance) => {
  if (
    instance !== null &&
    pendingPreviewFocusTabId !== null &&
    currentPreview.value?.id === pendingPreviewFocusTabId
  ) {
    pendingPreviewFocusTabId = null;
    if (canFocusPreviewCanvas()) {
      instance.focusPreview();
    }
  }
});

function requestPreviewFocus(tabId: number) {
  pendingPreviewFocusTabId = tabId;
  void nextTick(() => {
    if (
      pendingPreviewFocusTabId === tabId &&
      activeTabId.value === tabId &&
      filePreviewRef.value !== null
    ) {
      pendingPreviewFocusTabId = null;
      if (canFocusPreviewCanvas()) {
        filePreviewRef.value.focusPreview();
      }
    }
  });
}

function handlePreviewSettled(tabId: number) {
  openingGuard.settleTab(tabId);
}

function handlePreviewMetaUpdate(
  tabId: number,
  meta: { size: number; openPolicy: OpenPolicy },
) {
  const tab = findTab(tabId);
  if (tab === null || tab.kind !== "preview") {
    return;
  }
  let sizeChanged = false;
  if (tab.previewSize !== meta.size) {
    tab.previewSize = meta.size;
    sizeChanged = true;
  }
  tab.previewOpenPolicy = meta.openPolicy;
  if (sizeChanged) {
    schedulePersistTabs();
  }
}

function activatePreviewTab(
  tab: DocumentTabModel,
  focus: boolean,
  preAcquiredGuard?: OpeningGuardHandle | null,
) {
  if (focus) {
    requestPreviewFocus(tab.id);
  }
  const guard =
    preAcquiredGuard ??
    openingGuard.begin({
      tabId: tab.id,
      kind: "workspace",
      root: workspace.value?.root ?? "",
      path: tab.path,
    });
  guard.armFallback(4000);
}

function isMissingInspectError(error: unknown): boolean {
  const message = errorText(error).toLowerCase();
  return (
    message.includes("no such file") ||
    message.includes("does not exist") ||
    message.includes("not exist") ||
    message.includes("cannot find") ||
    message.includes("not a regular file")
  );
}

async function inspectPreviewMetadata(
  path: string,
  generation: number,
): Promise<{
  size: number;
  previewKind?: string;
  openPolicy?: string;
} | null> {
  try {
    const info = await inspectTreeFile(path, generation);
    return {
      size: info.size,
      previewKind: info.previewKind,
      openPolicy: info.openPolicy,
    };
  } catch (error) {
    if (isMissingInspectError(error)) {
      return null;
    }
    throw error;
  }
}

async function refreshPreviewTabFromDisk(
  tabId: number,
  owner: WorkspaceState,
  options: { reloadOnFound: boolean; markMissingIfAbsent?: boolean },
) {
  const tab = findTab(tabId);
  if (tab === null || tab.kind !== "preview") {
    return;
  }
  const sequence = (externalReadSequence.get(tabId) ?? 0) + 1;
  externalReadSequence.set(tabId, sequence);
  const path = tab.path;
  try {
    const info = await inspectPreviewMetadata(path, owner.generation);
    if (
      !isCurrentWorkspace(owner.root, owner.generation) ||
      externalReadSequence.get(tabId) !== sequence
    ) {
      return;
    }
    const current = findTab(tabId);
    if (
      current === null ||
      current.kind !== "preview" ||
      current.path !== path
    ) {
      return;
    }
    if (info === null) {
      if (options.markMissingIfAbsent) {
        current.previewMissing = true;
      }
      return;
    }
    let persist = false;
    if (current.previewSize !== info.size) {
      current.previewSize = info.size;
      persist = true;
    }
    current.previewKind = normalizePreviewKind(
      info.previewKind,
      path,
      current.generation,
    );
    const policy = normalizeOpenPolicy(info.openPolicy);
    if (policy !== undefined) {
      current.previewOpenPolicy = policy;
    }
    current.previewMissing = false;
    if (options.reloadOnFound) {
      current.revision += 1;
    }
    if (persist) {
      schedulePersistTabs();
    }
  } catch {
    if (
      !options.reloadOnFound ||
      !isCurrentWorkspace(owner.root, owner.generation) ||
      externalReadSequence.get(tabId) !== sequence
    ) {
      return;
    }
    const current = findTab(tabId);
    if (
      current === null ||
      current.kind !== "preview" ||
      current.path !== path
    ) {
      return;
    }
    current.previewMissing = false;
    current.revision += 1;
  }
}

async function promotePreviewTabToMarkdown(
  tabId: number,
  owner: WorkspaceState,
  focusIfActive: boolean,
) {
  const tab = findTab(tabId);
  if (tab === null || tab.kind !== "preview" || !/\.md$/i.test(tab.path)) {
    return;
  }
  const sequence = (externalReadSequence.get(tabId) ?? 0) + 1;
  externalReadSequence.set(tabId, sequence);
  const path = tab.path;
  try {
    const text = await readFile(path);
    if (
      !isCurrentWorkspace(owner.root, owner.generation) ||
      externalReadSequence.get(tabId) !== sequence
    ) {
      return;
    }
    const current = findTab(tabId);
    if (
      current === null ||
      current.kind !== "preview" ||
      current.path !== path
    ) {
      return;
    }
    const existingMarkdown = findOpenTabForWorkspacePathIn(
      tabs.value.filter((item) => item.id !== current.id),
      owner.root,
      path,
    );
    if (existingMarkdown !== undefined) {
      const wasActive = activeTabId.value === current.id;
      tabs.value = tabs.value.filter((item) => item.id !== current.id);
      externalReadSequence.delete(current.id);
      if (wasActive) {
        activeTabId.value = existingMarkdown.id;
        lastActiveDocumentId = existingMarkdown.id;
        await mountActive(focusIfActive);
      }
      if (existingMarkdown.kind === "workspace") {
        void handleExternalModification(existingMarkdown.id);
      }
      schedulePersistTabs();
      return;
    }
    const detected = detectLineEndings(text);
    const normalized = normalizeLineEndings(text);
    current.kind = "workspace";
    current.text = normalized;
    current.originalText = normalized;
    current.lineEnding = detected.ending;
    current.mixedLineEndings = detected.mixed;
    current.savePhase = detected.mixed ? "mixed" : "saved";
    current.saveError = null;
    current.saveErrorDetail = null;
    current.externalState = "none";
    current.previewSize = undefined;
    current.previewFolder = undefined;
    current.previewMissing = undefined;
    current.previewKind = undefined;
    current.previewOpenPolicy = undefined;
    current.largeDocument = assessDocumentSize(normalized);
    current.largeWarningDismissed = false;
    current.snapshot = null;
    rememberRecentWorkspaceFile(owner.root, path);
    if (activeTabId.value === current.id) {
      await mountActive(focusIfActive);
    }
    schedulePersistTabs();
  } catch (error) {
    if (
      !isCurrentWorkspace(owner.root, owner.generation) ||
      externalReadSequence.get(tabId) !== sequence
    ) {
      return;
    }
    const current = findTab(tabId);
    if (current !== null && current.kind === "preview" && current.path === path) {
      await closeTabsById([current.id], { record: false });
      showNotice(`无法打开文档：${errorText(error)}`, "danger");
    }
  }
}

async function activateTab(
  id: number,
  focus = true,
  navigationIntent?: number,
): Promise<WorkspaceActivation | null> {
  const target = findTab(id);
  if (target === null) {
    return null;
  }
  if (target.kind === "settings") {
    invalidateOlderOrdinaryOpens();
  }
  if (activeTabId.value === id) {
    if (target.kind === "settings") {
      noteExplicitSettingsEntry();
    }
    if (target.kind === "workspace" && workspace.value !== null) {
      rememberRecentWorkspaceFile(workspace.value.root, target.path);
    }
    if (isDocumentTab(target)) {
      lastActiveDocumentId = target.id;
    }
    closeOverlaySidebar();
    if (focus && isEditableTab(target)) {
      editor?.focus();
    } else if (focus && target.kind === "preview") {
      requestPreviewFocus(target.id);
    }
    return navigationIntent === undefined || !isEditableTab(target)
      ? null
      : captureWorkspaceActivation(target, navigationIntent);
  }
  snapshotActiveEditor();
  activeTabId.value = id;
  if (target.kind === "workspace" || target.kind === "preview") {
    lastWorkspaceActivePath = target.path;
  }
  if (isDocumentTab(target)) {
    lastActiveDocumentId = target.id;
  }
  if (target.kind === "workspace" && workspace.value !== null) {
    rememberRecentWorkspaceFile(workspace.value.root, target.path);
  }
  let activation: WorkspaceActivation | null = null;
  if (isEditableTab(target)) {
    activation = await mountActive(focus, navigationIntent);
  } else {
    clearEditor();
    if (target.kind === "preview") {
      activatePreviewTab(target, focus);
    }
  }
  closeOverlaySidebar();
  schedulePersistTabs();
  return activation;
}

function cycleTab(delta: number) {
  if (tabs.value.length === 0) {
    return;
  }
  const index = tabs.value.findIndex((tab) => tab.id === activeTabId.value);
  const next =
    (index === -1 ? 0 : index + delta + tabs.value.length) % tabs.value.length;
  return activateTab(tabs.value[next]!.id, true);
}

async function coalescePendingTask<Req>(
  tasks: Map<string, Promise<boolean>>,
  requestsMap: Map<string, Req[]>,
  key: string,
  request: Req,
  run: (requests: Req[]) => Promise<boolean>,
): Promise<boolean> {
  const existing = tasks.get(key);
  if (existing !== undefined) {
    requestsMap.get(key)?.push(request);
    return existing;
  }
  const requests: Req[] = [request];
  const task = run(requests);
  tasks.set(key, task);
  requestsMap.set(key, requests);
  try {
    return await task;
  } finally {
    if (tasks.get(key) === task) {
      tasks.delete(key);
      requestsMap.delete(key);
    }
  }
}

async function openWorkspaceFile(
  path: string,
  name?: string,
  options: {
    silent?: boolean;
    reveal?: boolean;
    isRequestCurrent?: () => boolean;
    onHandoff?: (activation: WorkspaceActivation) => void;
    navigationIntent?: number;
  } = {},
): Promise<boolean> {
  const context = currentWorkspaceContext();
  if (context === null) {
    return false;
  }
  const ordinaryActivationRevision = getOrdinaryOpenActivationRevision();
  const requestIsCurrent =
    options.isRequestCurrent ??
    (() => getOrdinaryOpenActivationRevision() === ordinaryActivationRevision);
  const request: WorkspaceOpenRequest = {
    isRequestCurrent: requestIsCurrent,
    onHandoff: options.onHandoff,
    handedOff: false,
    navigationIntent:
      options.navigationIntent ?? beginWorkspaceNavigationIntent(),
  };
  const activateAndReveal = async (
    tabId: number,
    owner: WorkspaceOpenRequest,
  ): Promise<boolean> => {
    const activation = await activateTab(tabId, true, owner.navigationIntent);
    if (activation !== null) grantWorkspaceOpenHandoff(owner, activation);
    if (options.reveal ?? true) void sidebar.value?.reveal(path);
    return true;
  };
  const existing = findOpenTabForWorkspacePath(context.root, path);
  if (existing !== undefined) {
    if (!requestIsCurrent()) return false;
    return activateAndReveal(existing.id, request);
  }
  const key = openingKey(
    "workspace",
    path,
    `${context.root}\u0000${context.generation}`,
  );
  return coalescePendingTask(openingTabs, openingRequests, key, request, async (requests) => {
    let text: string;
    try {
      text = await readFile(path);
    } catch (error) {
      if (
        isCurrentWorkspace(context.root, context.generation) &&
        requests.some(workspaceOpenRequestCurrent) &&
        !options.silent
      ) {
        showNotice(`读取失败：${errorText(error)}`, "danger");
      }
      return false;
    }
    if (!isCurrentWorkspace(context.root, context.generation)) return false;
    const owner = latestCurrentWorkspaceOpenRequest(requests);
    if (owner === undefined) return false;
    const current = findOpenTabForWorkspacePath(context.root, path);
    if (current !== undefined) return activateAndReveal(current.id, owner);
    const tab = makeMarkdownTab(
      "workspace",
      path,
      name ?? absoluteBaseName(path),
      text,
      { generation: context.generation },
    );
    insertTab(tab);
    return activateAndReveal(tab.id, owner);
  });
}

async function openPreviewEntry(
  entry: {
    path: string;
    name: string;
    size: number;
    previewKind?: string;
    openPolicy?: string;
  },
  options: { context?: WorkspaceState } = {},
): Promise<boolean> {
  const context = options.context ?? currentWorkspaceContext();
  if (
    context === null ||
    !isCurrentWorkspace(context.root, context.generation)
  ) {
    return false;
  }
  const existing = tabs.value.find(
    (tab): tab is DocumentTabModel =>
      isDocumentTab(tab) && tab.kind === "preview" && tab.path === entry.path,
  );
  if (existing) {
    if (entry.previewKind !== undefined) {
      existing.previewKind = normalizePreviewKind(
        entry.previewKind,
        existing.path,
        existing.generation,
      );
    }
    const policy = normalizeOpenPolicy(entry.openPolicy);
    if (policy !== undefined) {
      existing.previewOpenPolicy = policy;
    }
    await activateTab(existing.id);
    if (existing.previewMissing) {
      void refreshPreviewTabFromDisk(existing.id, context, {
        reloadOnFound: true,
        markMissingIfAbsent: true,
      });
    }
    return true;
  }
  const tab = makePreviewTab(entry.path, entry.name, entry.size, {
    generation: context.generation,
    previewKind: entry.previewKind,
    openPolicy: entry.openPolicy,
  });
  insertTab(tab);
  await activateTab(tab.id);
  return true;
}

async function openTreeEntry(entry: TreeNode) {
  if (entry.isDir) {
    return;
  }
  if (entry.isMarkdown) {
    await openWorkspaceFile(entry.path, entry.name);
  } else {
    await openPreviewEntry(entry);
  }
}

function clearSnippetCommands() {
  snippetLoadSequence += 1;
  workspaceSnippetCommands.value = [];
  paletteMenuCommands.value = [];
  workspaceSnippetCommandsLoading.value = false;
  slashMenu?.setCommandLoading(false);
  slashMenu?.refreshCommands();
}

async function refreshSnippetCommands() {
  const current = workspace.value;
  if (current === null) {
    clearSnippetCommands();
    return;
  }
  const { root, generation } = current;
  const sequence = ++snippetLoadSequence;
  workspaceSnippetCommands.value = [];
  workspaceSnippetCommandsLoading.value = true;
  slashMenu?.setCommandLoading(true);
  slashMenu?.refreshCommands();
  try {
    const snapshot = await listSnippets(generation);
    if (
      sequence !== snippetLoadSequence ||
      !isCurrentWorkspace(root, generation)
    ) {
      return;
    }
    workspaceSnippetCommands.value = createSnippetCommands(snapshot.snippets);
    workspaceSnippetCommandsLoading.value = false;
    slashMenu?.setCommandLoading(false);
    slashMenu?.refreshCommands();
    const firstWarning = snapshot.warnings[0];
    if (firstWarning !== undefined) {
      showNotice(
        firstWarning,
        "danger",
        undefined,
        snapshot.warnings.join("\n"),
      );
    }
  } catch (error) {
    if (
      sequence !== snippetLoadSequence ||
      !isCurrentWorkspace(root, generation)
    ) {
      return;
    }
    workspaceSnippetCommands.value = [];
    workspaceSnippetCommandsLoading.value = false;
    slashMenu?.setCommandLoading(false);
    slashMenu?.refreshCommands();
    showNotice(`无法读取用户模板：${errorText(error)}`, "danger");
  }
}

function applyWorkspaceState(folder: {
  root: string;
  generation: number;
}) {
  unusedImagesDialog.value = null;
  clearSnippetCommands();
  workspace.value = { root: folder.root, generation: folder.generation };
  missingLastFolder.value = null;
  workspaceClosed.value = false;
  dropActive.value = false;
  dragDepth = 0;
  rememberRecent(folder.root);
  startWatch(folder.generation);
}

async function restoreTabsForRoot(
  root: string,
  generation: number,
): Promise<{ tabs: DocumentTabModel[]; activePath: string | null } | null> {
  let stored;
  try {
    stored = await getWorkspaceTabs(root);
  } catch {
    return { tabs: [], activePath: null };
  }
  if (!isCurrentWorkspace(root, generation)) {
    return null;
  }
  setRecentFilesForRoot(root, stored.recentFiles);
  const restored: DocumentTabModel[] = [];
  const seen = new Set<string>();
  for (const item of stored.tabs) {
    if (item.kind !== "markdown" && item.kind !== "preview") {
      continue;
    }
    const key = `${item.kind}\u0000${item.path}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (item.kind === "preview") {
      let info: {
        size: number;
        previewKind?: string;
        openPolicy?: string;
      } | null;
      try {
        info = await inspectPreviewMetadata(item.path, generation);
        if (!isCurrentWorkspace(root, generation)) {
          return null;
        }
        if (info === null) {
          continue;
        }
      } catch {
        if (!isCurrentWorkspace(root, generation)) {
          return null;
        }
        continue;
      }
      const tab = makePreviewTab(
        item.path,
        absoluteBaseName(item.path),
        info.size,
        {
          generation,
          previewKind: info.previewKind,
          openPolicy: info.openPolicy,
        },
      );
      restored.push(tab);
      continue;
    }
    let text: string;
    try {
      text = await readFile(item.path);
    } catch {
      if (!isCurrentWorkspace(root, generation)) {
        return null;
      }
      continue;
    }
    if (!isCurrentWorkspace(root, generation)) {
      return null;
    }
    let snapshot: EditorRestoreState | null = null;
    if (item.selection !== undefined || item.scrollTopLine !== undefined) {
      snapshot = markRaw({
        selection: (item.selection as SavedSelection | null) ?? null,
        history: null,
        scrollTopLine: item.scrollTopLine ?? null,
        scrollTopOffset: item.scrollTopOffset ?? null,
      });
    }
    restored.push(
      makeMarkdownTab("workspace", item.path, absoluteBaseName(item.path), text, {
        generation,
        snapshot,
      }),
    );
  }
  if (!isCurrentWorkspace(root, generation)) {
    return null;
  }
  let active =
    restored.find((tab) => tab.path === stored.active) ?? restored[0] ?? null;
  if (
    active !== null &&
    interruptedOpening !== null &&
    interruptedOpening.kind === "workspace" &&
    interruptedOpening.root === root &&
    interruptedOpening.path === active.path
  ) {
    const skippedName = absoluteBaseName(active.path);
    const skippedPreview = active.kind === "preview";
    interruptedOpening = null;
    active = restored.find((tab) => tab.path !== active!.path) ?? null;
    showNotice(
      `上次打开“${skippedName}”时异常退出，已跳过自动载入`,
      "danger",
      NOTICE_DETAIL_DURATION_MS,
      skippedPreview
        ? "可先用外部应用检查该文件，再点击标签页手动打开"
        : "可以先切换到源码模式，再点击该标签页手动打开",
    );
  }
  return { tabs: restored, activePath: active?.path ?? null };
}

async function applyWorkspace(folder: {
  root: string;
  generation: number;
}): Promise<boolean> {
  const context = { root: folder.root, generation: folder.generation };
  closeWorkspaceSearch({ restoreFocus: false });
  const previous = findTab(activeTabId.value);
  const keepSingle = previous?.kind === "single";
  const settingsTab = findSettingsTab();
  const settingsActive =
    settingsTab !== null && activeTabId.value === settingsTab.id;
  const settingsIndex =
    settingsTab === null
      ? -1
      : tabs.value.findIndex((tab) => tab.id === settingsTab.id);
  const singles = tabs.value.filter((tab) => tab.kind === "single");
  if (!keepSingle) {
    clearEditor();
  }
  restoringTabs = true;
  try {
    applyWorkspaceState(folder);
    clearNotice("folder-open-failure");
    closedTabs.value = [];
    const retained: TabModel[] = [...singles];
    if (settingsTab !== null) {
      retained.splice(
        Math.min(Math.max(settingsIndex, 0), retained.length),
        0,
        settingsTab,
      );
    }
    const retainedIds = new Set(retained.map((tab) => tab.id));
    const droppedIds = tabs.value
      .filter((tab) => !retainedIds.has(tab.id))
      .map((tab) => tab.id);
    tabs.value = retained;
    for (const id of droppedIds) {
      externalReadSequence.delete(id);
      pruneClosedTabRecovery(id);
    }
    const restoreStartActiveId = keepSingle
      ? previous.id
      : settingsTab?.id ?? null;
    activeTabId.value = restoreStartActiveId;
    const restoreStartNavigationRevision = getTabNavigationRevision();
    const restoreStartSettingsEntryRevision = getSettingsEntryRevision();
    lastWorkspaceActivePath = null;
    const restored = await restoreTabsForRoot(
      context.root,
      context.generation,
    );
    if (
      restored === null ||
      !isCurrentWorkspace(context.root, context.generation)
    ) {
      return false;
    }
    const merged = [...tabs.value];
    const seen = new Set(
      merged.filter(isDocumentTab).map((tab) => tabKey(tab)),
    );
    for (const tab of restored.tabs) {
      if (
        tab.kind === "workspace" &&
        findOpenTabForWorkspacePathIn(merged, context.root, tab.path) !==
          undefined
      ) {
        continue;
      }
      const key = tabKey(tab);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(tab);
    }
    tabs.value = merged;
    const currentActive = findTab(activeTabId.value);
    const currentSettingsTab = findSettingsTab();
    const selectionChangedDuringRestore =
      getTabNavigationRevision() !== restoreStartNavigationRevision;
    const settingsEnteredDuringRestore =
      getSettingsEntryRevision() !== restoreStartSettingsEntryRevision;
    const keepSettings =
      currentActive?.kind === "settings" &&
      (settingsActive ||
        selectionChangedDuringRestore ||
        settingsEnteredDuringRestore ||
        currentActive.id !== restoreStartActiveId);
    if (keepSettings) {
      lastWorkspaceActivePath = restored.activePath;
    } else if (currentActive === null || currentActive.kind === "settings") {
      const currentSingles = merged.filter(
        (tab): tab is DocumentTabModel =>
          isDocumentTab(tab) && tab.kind === "single",
      );
      const active =
        restored.activePath === null
          ? currentSingles.at(-1) ?? null
          : (merged.find(
              (tab): tab is DocumentTabModel =>
                isDocumentTab(tab) && tab.path === restored.activePath,
            ) ??
            findOpenTabForWorkspacePathIn(
              merged,
              context.root,
              restored.activePath,
            ) ??
            null);
      activeTabId.value = active?.id ?? currentSettingsTab?.id ?? null;
      if (active !== null) {
        lastActiveDocumentId = active.id;
      }
      if (active !== null && active.kind !== "single") {
        lastWorkspaceActivePath = active.path;
      }
      if (active === null && currentSettingsTab !== null) {
        lastWorkspaceActivePath = restored.activePath;
      }
      if (active?.kind === "workspace") {
        rememberRecentWorkspaceFile(context.root, active.path);
      }
      let restoredGuard: OpeningGuardHandle | null = null;
      const shouldGuardRestored =
        active?.kind === "workspace" || active?.kind === "preview";
      if (active !== null && shouldGuardRestored) {
        restoredGuard = openingGuard.begin({
          tabId: active.id,
          kind: "workspace",
          root: context.root,
          path: active.path,
          fallbackMs: 4000,
        });
        await restoredGuard.waitReady();
        if (
          !isCurrentWorkspace(context.root, context.generation) ||
          activeTabId.value !== active.id
        ) {
          restoredGuard.cancel();
          return true;
        }
      }
      if (active?.kind === "preview") {
        clearEditor({ preserveGuardId: restoredGuard?.id });
        activatePreviewTab(active, true, restoredGuard);
      } else {
        await mountActive(true, undefined, restoredGuard);
      }
    } else if (keepSingle && lastWorkspaceActivePath === null) {
      lastWorkspaceActivePath = restored.activePath;
    }
    return true;
  } finally {
    restoringTabs = false;
    if (isCurrentWorkspace(context.root, context.generation)) {
      schedulePersistTabs();
    }
  }
}

async function switchToFolder(
  path: string,
  options: { markMissing?: boolean } = {},
): Promise<boolean> {
  if (workspace.value?.root === path) {
    closeOverlaySidebar();
    return true;
  }
  const targetName = absoluteBaseName(path);
  const currentWorkspace = workspace.value;
  const closingTabs = tabs.value.filter(
    (tab): tab is DocumentTabModel =>
      isDocumentTab(tab) &&
      (tab.kind === "workspace" || tab.kind === "preview"),
  );

  if (currentWorkspace !== null) {
    await saveWorkspaceTabs();
    if (closingTabs.length > 0) {
      const problems = closingTabs.flatMap(tabCloseProblems);
      const hadProblems = problems.length > 0;
      const choice = await askDialog({
        title: `切换到“${targetName}”`,
        message: `当前文件夹的 ${closingTabs.length} 个标签页会关闭，切回“${rootName.value}”时会恢复这些标签页`,
        details: problems,
        actions: [
          { label: "取消", value: "cancel", autofocus: true },
          {
            label: hadProblems ? "放弃更改并切换" : "切换",
            value: "switch",
            primary: true,
            danger: hadProblems,
          },
        ],
      });
      if (choice !== "switch") {
        return false;
      }
      for (const tab of closingTabs) {
        forgetRecoveryForTab(tab);
      }
    }
    if (!(await waitForRecoveryOperations(RECOVERY_OPERATION_TIMEOUT_MS))) {
      void resumeRecoveryCopiesAfterPending(closingTabs);
      showNotice("切换文件夹失败：恢复副本仍在写入", "danger");
      return false;
    }
    await persistTabsNow();
  }

  let folder;
  try {
    folder = await openFolderAtPath(path);
  } catch (error) {
    resumeRecoveryCopies(closingTabs);
    if (isMissingFolderError(error)) {
      if (options.markMissing === true) {
        markMissing(path);
      }
      showNotice("文件夹已不存在", "danger");
    } else {
      showFolderOpenFailure(error);
    }
    return false;
  }
  const applied = await applyWorkspace(folder);
  if (applied) {
    await maybeShowRecoveryDialog();
  }
  return applied;
}

async function startFolderOperation(
  operation: () => Promise<boolean>,
): Promise<boolean> {
  if (folderOperation !== null) {
    return folderOperation;
  }
  folderOperation = operation().finally(() => {
    folderOperation = null;
  });
  return folderOperation;
}

async function chooseFolder() {
  await startFolderOperation(async () => {
    let picked;
    try {
      picked = await pickFolder();
    } catch (error) {
      showFolderOpenFailure(error);
      return false;
    }
    if (picked.canceled) {
      return false;
    }
    return switchToFolder(picked.path);
  });
}

async function openRecentFolder(path: string) {
  const opened = await startFolderOperation(() =>
    switchToFolder(path, { markMissing: true }),
  );
  if (!opened && startState.value) {
    emptyState.value?.focusRecentItem(path);
  }
}

async function closeWorkspace() {
  const current = workspace.value;
  if (current === null) {
    return false;
  }
  unusedImagesDialog.value = null;
  return startFolderOperation(async () => {
    const closing = tabs.value.filter(isDocumentTab);
    await saveAllTabs();
    const problems = closing.flatMap(tabCloseProblems);
    if (problems.length > 0) {
      const workspaceTabCount = closing.filter(
        (tab) => tab.kind !== "single",
      ).length;
      const singleCount = closing.length - workspaceTabCount;
      const messageParts: string[] = [];
      if (workspaceTabCount > 0) {
        messageParts.push(
          `当前文件夹的 ${workspaceTabCount} 个标签页会关闭，下次打开“${rootName.value}”时会恢复这些标签页`,
        );
      }
      if (singleCount > 0) {
        messageParts.push(`${singleCount} 个单文件标签页会关闭且不会恢复`);
      }
      const message = messageParts.join("；");
      const choice = await askDialog({
        title: "关闭工作区？",
        message,
        details: [...new Set(problems)],
        actions: [
          { label: "取消", value: "cancel", autofocus: true },
          {
            label: "放弃更改并关闭工作区",
            value: "close",
            primary: true,
            danger: true,
          },
        ],
      });
      if (choice !== "close") {
        return false;
      }
    }

    await persistTabsNow();
    for (const tab of closing) {
      forgetRecoveryForTab(tab);
    }
    if (!(await waitForRecoveryOperations(RECOVERY_OPERATION_TIMEOUT_MS))) {
      void resumeRecoveryCopiesAfterPending(closing);
      showNotice("关闭工作区失败：恢复副本仍在写入", "danger");
      return false;
    }
    try {
      await closeWorkspaceInGo();
    } catch (error) {
      resumeRecoveryCopies(closing);
      showNotice(`关闭工作区失败：${errorText(error)}`, "danger");
      return false;
    }
    closeWorkspaceSearch({ restoreFocus: false });

    for (const tab of closing) {
      if (tab.kind === "single") {
        void releaseSingleFile(tab.path).catch(() => {});
      }
    }
    stopWatch();
    closeCommandPalette();
    closePopoverMenus();
    cancelPersistTimer();
    clearEditor();
    const currentSettingsTab = findSettingsTab();
    tabs.value = currentSettingsTab === null ? [] : [currentSettingsTab];
    for (const tab of closing) {
      externalReadSequence.delete(tab.id);
      pruneClosedTabRecovery(tab.id);
    }
    activeTabId.value = currentSettingsTab?.id ?? null;
    lastActiveDocumentId = null;
    lastWorkspaceActivePath = null;
    closedTabs.value = [];
    clearSnippetCommands();
    workspace.value = null;
    missingLastFolder.value = null;
    overlaySidebar.value = false;
    dropActive.value = false;
    dragDepth = 0;
    recentFolders.value = [
      current.root,
      ...recentFolders.value.filter((folder) => folder !== current.root),
    ].slice(0, 10);
    await nextTick();
    if (currentSettingsTab === null) {
      emptyState.value?.focusOpenFolder();
    }
    return true;
  });
}

async function restoreLastWorkspace() {
  if (workspaceClosed.value) {
    return;
  }
  const last = recentFolders.value[0];
  if (!last) {
    return;
  }
  await startFolderOperation(async () => {
    try {
      const folder = await openFolderAtPath(last);
      const applied = await applyWorkspace(folder);
      if (!applied) {
        return false;
      }
      recentFolders.value = [
        folder.root,
        ...recentFolders.value.filter((item) => item !== folder.root),
      ].slice(0, 10);
      return true;
    } catch (error) {
      if (isMissingFolderError(error)) {
        missingLastFolder.value = last;
        markMissing(last);
      } else {
        showFolderOpenFailure(error);
      }
      return false;
    }
  });
}

function startWatch(generation: number) {
  stopWatch();
  watcher = watchWorkspace(generation, (events) => {
    void handleWatchEvents(events);
  });
  watcher.ready.catch(() => {});
  watcher.closed.catch(() => {});
}

function stopWatch() {
  watcher?.close();
  watcher = null;
}

function remapTabPath(
  path: string,
  oldPath: string,
  newPath: string,
  isDir: boolean,
): string | null {
  if (!isDir && path === oldPath) {
    return newPath;
  }
  if (isDir && (path === oldPath || path.startsWith(`${oldPath}/`))) {
    return `${newPath}${path.slice(oldPath.length)}`;
  }
  return null;
}

function isVisibleMarkdownWorkspacePath(path: string): boolean {
  return (
    /\.md$/i.test(path) &&
    !hasIgnoredParentDirectory(path) &&
    !hasExcludedWorkspaceEntrySegment(path)
  );
}

interface RenameTabPathsResult {
  remappedPreviewIds: Set<number>;
  promotedMarkdownIds: Set<number>;
  demotedPreviewTargets: Array<{
    target: DocumentTabModel;
    wasActive: boolean;
  }>;
  closedTabIds: number[];
  mergedPreviewTargets: Array<{
    target: DocumentTabModel;
    replacedActive: boolean;
  }>;
  mergedMarkdownTargets: Array<{
    target: DocumentTabModel;
    replacedActive: boolean;
  }>;
}

function renameTabPaths(
  oldPath: string,
  newPath: string,
  isDir: boolean,
): RenameTabPathsResult {
  const mergedDuplicateIds = new Set<number>();
  const closedTabIdSet = new Set<number>();
  const closedTabIds: number[] = [];
  const remappedPreviewIds = new Set<number>();
  const promotedMarkdownIds = new Set<number>();
  const demotedPreviewTargets: Array<{
    target: DocumentTabModel;
    wasActive: boolean;
  }> = [];
  const mergedPreviewTargets: Array<{
    target: DocumentTabModel;
    replacedActive: boolean;
  }> = [];
  const mergedMarkdownTargets: Array<{
    target: DocumentTabModel;
    replacedActive: boolean;
  }> = [];
  const activeRoot = workspace.value?.root ?? null;
  for (const tab of tabs.value) {
    if (!isDocumentTab(tab) || tab.kind === "single") {
      continue;
    }
    const updated = remapTabPath(tab.path, oldPath, newPath, isDir);
    if (updated === null) {
      continue;
    }
    if (tab.kind === "workspace") {
      if (!isVisibleMarkdownWorkspacePath(updated)) {
        if (isDirty(tab)) {
          markExternalState(tab, "deleted");
          clearTabSaveTimer(tab.id);
          continue;
        }
        if (
          hasIgnoredParentDirectory(updated) ||
          hasExcludedWorkspaceEntrySegment(updated)
        ) {
          closedTabIdSet.add(tab.id);
          closedTabIds.push(tab.id);
          continue;
        }
        clearTabTimers(tab.id);
        forgetRecoveryForTab(tab);
        const existingPreview = tabs.value.find(
          (candidate): candidate is DocumentTabModel =>
            isDocumentTab(candidate) &&
            candidate.kind === "preview" &&
            candidate.id !== tab.id &&
            !mergedDuplicateIds.has(candidate.id) &&
            !closedTabIdSet.has(candidate.id) &&
            candidate.path === updated,
        );
        if (existingPreview) {
          const replacedActive = activeTabId.value === tab.id;
          existingPreview.previewMissing = false;
          if (replacedActive) {
            activeTabId.value = existingPreview.id;
            lastActiveDocumentId = existingPreview.id;
            lastWorkspaceActivePath = existingPreview.path;
          }
          mergedDuplicateIds.add(tab.id);
          mergedPreviewTargets.push({
            target: existingPreview,
            replacedActive,
          });
          continue;
        }
        const wasActive = activeTabId.value === tab.id;
        tab.kind = "preview";
        tab.path = updated;
        tab.name = absoluteBaseName(updated);
        tab.text = "";
        tab.originalText = "";
        tab.lineEnding = "\n";
        tab.mixedLineEndings = false;
        tab.savePhase = "idle";
        tab.saveError = null;
        tab.saveErrorDetail = null;
        tab.externalState = "none";
        tab.restored = false;
        tab.recoveryId = null;
        tab.largeDocument = undefined;
        tab.largeWarningDismissed = undefined;
        tab.snapshot = null;
        tab.previewSize = 0;
        tab.previewFolder = previewFolderFor(updated);
        tab.previewKind = normalizePreviewKind(
          undefined,
          updated,
          tab.generation,
        );
        tab.previewOpenPolicy = undefined;
        tab.previewMissing = false;
        demotedPreviewTargets.push({ target: tab, wasActive });
        continue;
      }
      forgetRecoveryForTab(tab);
      tab.path = updated;
      tab.name = absoluteBaseName(updated);
      if (needsRecoveryCopy(tab)) {
        writeRecoveryCopy(tab.id);
      }
      continue;
    }

    if (
      hasExcludedWorkspaceEntrySegment(updated) ||
      hasNodeModulesParentDirectory(updated) ||
      (!showAllFiles.value && hasHiddenParentDirectory(updated))
    ) {
      closedTabIdSet.add(tab.id);
      closedTabIds.push(tab.id);
      continue;
    }
    if (activeRoot !== null && isVisibleMarkdownWorkspacePath(updated)) {
      const existingMarkdown = findOpenTabForWorkspacePathIn(
        tabs.value.filter(
          (candidate) =>
            candidate.id !== tab.id &&
            !mergedDuplicateIds.has(candidate.id) &&
            !closedTabIdSet.has(candidate.id),
        ),
        activeRoot,
        updated,
      );
      if (existingMarkdown !== undefined) {
        const replacedActive = activeTabId.value === tab.id;
        if (replacedActive) {
          activeTabId.value = existingMarkdown.id;
          lastActiveDocumentId = existingMarkdown.id;
        }
        mergedDuplicateIds.add(tab.id);
        mergedMarkdownTargets.push({
          target: existingMarkdown,
          replacedActive,
        });
        continue;
      }
    }
    const existingTarget = tabs.value.find(
      (candidate): candidate is DocumentTabModel =>
        isDocumentTab(candidate) &&
        candidate.kind === "preview" &&
        candidate.id !== tab.id &&
        !mergedDuplicateIds.has(candidate.id) &&
        !closedTabIdSet.has(candidate.id) &&
        candidate.path === updated,
    );
    if (existingTarget) {
      const replacedActive = activeTabId.value === tab.id;
      existingTarget.previewSize = tab.previewSize;
      existingTarget.previewKind = tab.previewKind;
      existingTarget.previewOpenPolicy = tab.previewOpenPolicy;
      existingTarget.previewMissing = false;
      if (replacedActive) {
        activeTabId.value = existingTarget.id;
        lastActiveDocumentId = existingTarget.id;
      }
      mergedDuplicateIds.add(tab.id);
      mergedPreviewTargets.push({ target: existingTarget, replacedActive });
      continue;
    }
    tab.path = updated;
    tab.name = absoluteBaseName(updated);
    tab.previewFolder = previewFolderFor(updated);
    tab.previewMissing = false;
    remappedPreviewIds.add(tab.id);
    if (isVisibleMarkdownWorkspacePath(updated)) {
      promotedMarkdownIds.add(tab.id);
    }
  }
  if (mergedDuplicateIds.size > 0) {
    tabs.value = tabs.value.filter((tab) => !mergedDuplicateIds.has(tab.id));
    for (const id of mergedDuplicateIds) {
      externalReadSequence.delete(id);
      pruneClosedTabRecovery(id);
    }
  }
  if (lastWorkspaceActivePath !== null) {
    const updated = remapTabPath(
      lastWorkspaceActivePath,
      oldPath,
      newPath,
      isDir,
    );
    if (updated !== null) {
      const stillOpenAtUpdated = tabs.value.some(
        (tab) =>
          isDocumentTab(tab) &&
          tab.kind !== "single" &&
          !closedTabIdSet.has(tab.id) &&
          tab.path === updated,
      );
      if (stillOpenAtUpdated) {
        lastWorkspaceActivePath = updated;
      } else if (
        !tabs.value.some(
          (tab) =>
            isDocumentTab(tab) &&
            tab.kind !== "single" &&
            !closedTabIdSet.has(tab.id) &&
            tab.path === lastWorkspaceActivePath,
        )
      ) {
        lastWorkspaceActivePath = null;
      }
    }
  }
  const root = workspace.value?.root;
  if (root !== undefined) {
    const current = recentFilesForRoot(root);
    const next = normalizeRecentFiles(
      current.flatMap((path) => {
        const updated = remapTabPath(path, oldPath, newPath, isDir);
        if (updated === null) {
          return [path];
        }
        return isVisibleMarkdownWorkspacePath(updated) ? [updated] : [];
      }),
    );
    if (
      next.length !== current.length ||
      next.some((path, index) => path !== current[index])
    ) {
      recentFilesByRoot.value = {
        ...recentFilesByRoot.value,
        [root]: next,
      };
    }
  }
  return {
    remappedPreviewIds,
    promotedMarkdownIds,
    demotedPreviewTargets,
    closedTabIds,
    mergedPreviewTargets,
    mergedMarkdownTargets,
  };
}

async function handleWatchEvents(allEvents: readonly WorkspaceFileEvent[]) {
  if (referenceRenamePhase.value !== null) { referenceRenameEvents.push(...allEvents); return; }
  void refreshLinkCompletionFiles();
  const owner = currentWorkspaceContext();
  if (owner === null) {
    return;
  }
  const now = Date.now();
  const events = allEvents.filter((event) => {
    if (
      event.op === "rename" &&
      recentSelfRename !== null &&
      event.oldPath === recentSelfRename.oldPath &&
      event.path === recentSelfRename.newPath &&
      now - recentSelfRename.at < 3000
    ) {
      recentSelfRename = null;
      return false;
    }
    return true;
  });
  if (events.length === 0) {
    return;
  }
  await sidebar.value?.refreshFromEvents(events);
  if (!isCurrentWorkspace(owner.root, owner.generation)) return;
  if (referenceRenamePhase.value !== null) { referenceRenameEvents.push(...events); return; }

  const focusWasInDocumentView =
    document.activeElement?.closest(".cm-editor, [data-file-preview]") !== null;
  const selfRenamedPreviewEvents = new Map<number, Set<WorkspaceFileEvent>>();
  const closedTabIds = new Set<number>();
  const demotedPreviewTargets = new Map<
    number,
    { target: DocumentTabModel; wasActive: boolean }
  >();
  const promotedMarkdownIds = new Set<number>();
  const mergedPreviewTargets = new Map<
    number,
    { target: DocumentTabModel; replacedActive: boolean }
  >();
  const mergedMarkdownTargets = new Map<
    number,
    { target: DocumentTabModel; replacedActive: boolean }
  >();

  for (const event of events) {
    if (event.op === "rename" && event.oldPath && event.oldPath !== event.path) {
      const renamed = renameTabPaths(event.oldPath, event.path, event.isDir);
      for (const closedId of renamed.closedTabIds) {
        closedTabIds.add(closedId);
      }
      for (const tabId of renamed.remappedPreviewIds) {
        let ignored = selfRenamedPreviewEvents.get(tabId);
        if (!ignored) {
          ignored = new Set();
          selfRenamedPreviewEvents.set(tabId, ignored);
        }
        ignored.add(event);
      }
      for (const demoted of renamed.demotedPreviewTargets) {
        let ignored = selfRenamedPreviewEvents.get(demoted.target.id);
        if (!ignored) {
          ignored = new Set();
          selfRenamedPreviewEvents.set(demoted.target.id, ignored);
        }
        ignored.add(event);
        const existing = demotedPreviewTargets.get(demoted.target.id);
        demotedPreviewTargets.set(demoted.target.id, {
          target: demoted.target,
          wasActive: (existing?.wasActive ?? false) || demoted.wasActive,
        });
      }
      for (const tabId of renamed.promotedMarkdownIds) {
        promotedMarkdownIds.add(tabId);
      }
      for (const merged of renamed.mergedPreviewTargets) {
        const existing = mergedPreviewTargets.get(merged.target.id);
        mergedPreviewTargets.set(merged.target.id, {
          target: merged.target,
          replacedActive:
            (existing?.replacedActive ?? false) || merged.replacedActive,
        });
      }
      for (const merged of renamed.mergedMarkdownTargets) {
        const existing = mergedMarkdownTargets.get(merged.target.id);
        mergedMarkdownTargets.set(merged.target.id, {
          target: merged.target,
          replacedActive:
            (existing?.replacedActive ?? false) || merged.replacedActive,
        });
      }
    } else if (event.op === "remove" && event.path) {
      forgetRecentWorkspacePath(event.path, event.isDir);
    }
  }

  if (closedTabIds.size > 0) {
    await closeTabsById([...closedTabIds], { record: false });
    if (!isCurrentWorkspace(owner.root, owner.generation)) return;
    if (referenceRenamePhase.value !== null) return;
  }

  for (const { target, wasActive } of demotedPreviewTargets.values()) {
    if (
      closedTabIds.has(target.id) ||
      promotedMarkdownIds.has(target.id) ||
      mergedPreviewTargets.has(target.id)
    ) {
      continue;
    }
    if (wasActive && activeTabId.value === target.id) {
      clearEditor();
      activatePreviewTab(target, focusWasInDocumentView);
    }
    void refreshPreviewTabFromDisk(target.id, owner, {
      reloadOnFound: true,
      markMissingIfAbsent: true,
    });
  }

  for (const tabId of promotedMarkdownIds) {
    if (closedTabIds.has(tabId)) continue;
    void promotePreviewTabToMarkdown(tabId, owner, focusWasInDocumentView);
  }

  for (const { target, replacedActive } of mergedMarkdownTargets.values()) {
    if (closedTabIds.has(target.id)) continue;
    if (replacedActive && activeTabId.value === target.id) {
      void mountActive(focusWasInDocumentView);
    }
    if (target.kind === "workspace") {
      void handleExternalModification(target.id);
    }
  }

  for (const { target, replacedActive } of mergedPreviewTargets.values()) {
    if (closedTabIds.has(target.id)) continue;
    if (replacedActive && activeTabId.value === target.id) {
      clearEditor();
      activatePreviewTab(target, focusWasInDocumentView);
    }
    void refreshPreviewTabFromDisk(target.id, owner, {
      reloadOnFound: true,
      markMissingIfAbsent: true,
    });
  }

  const dirRecoveryEvents = events.filter(
    (event) =>
      event.isDir &&
      Boolean(event.path) &&
      (event.op === "create" || event.op === "rename"),
  );
  const previewBaseEvents = events.filter(
    (event) => !(event.isDir && event.op === "rename"),
  );

  for (const tab of tabs.value.filter(
    (item): item is DocumentTabModel => item.kind === "preview",
  )) {
    if (
      mergedPreviewTargets.has(tab.id) ||
      promotedMarkdownIds.has(tab.id) ||
      demotedPreviewTargets.has(tab.id)
    ) {
      continue;
    }
    const ignored = selfRenamedPreviewEvents.get(tab.id);
    const tabEvents = ignored
      ? previewBaseEvents.filter((event) => !ignored.has(event))
      : previewBaseEvents;
    const classification = classifyWatchEvents(tabEvents, tab.path, true);
    if (classification.document === "deleted") {
      tab.previewMissing = true;
      continue;
    }
    if (classification.document === "modified") {
      void refreshPreviewTabFromDisk(tab.id, owner, {
        reloadOnFound: true,
        markMissingIfAbsent: true,
      });
      continue;
    }
    if (ignored) {
      void refreshPreviewTabFromDisk(tab.id, owner, {
        reloadOnFound: false,
        markMissingIfAbsent: false,
      });
      continue;
    }
    if (
      tab.previewMissing === true &&
      dirRecoveryEvents.some((event) =>
        containsRelativePath(event.path, tab.path),
      )
    ) {
      void refreshPreviewTabFromDisk(tab.id, owner, {
        reloadOnFound: true,
        markMissingIfAbsent: true,
      });
    }
  }

  const contentEvents = events.filter((event) => event.op !== "rename");
  if (contentEvents.length === 0) {
    schedulePersistTabs();
    return;
  }

  for (const tab of tabs.value.filter(
    (item): item is DocumentTabModel => item.kind === "workspace",
  )) {
    if (referenceRenamePhase.value !== null) { referenceRenameEvents.push(...contentEvents); return; }
    const classification = classifyWatchEvents(contentEvents, tab.path, true);
    if (classification.document === "deleted") {
      markExternalState(tab, "deleted");
      clearTabSaveTimer(tab.id);
      continue;
    }
    if (classification.document === "modified") {
      if (tab.externalState === "deleted") {
        markExternalState(tab, "none");
      }
      await handleExternalModification(tab.id);
    }
  }
  schedulePersistTabs();
}

function handleLinkImageCompositionStart(event: CompositionEvent) {
  const target = event.target;
  if (
    target instanceof HTMLInputElement &&
    target.closest("[data-link-image-editor]") !== null
  ) {
    linkImageComposingElement = target;
  }
}

function handleLinkImageCompositionEnd(event: CompositionEvent) {
  if (linkImageComposingElement === null) {
    return;
  }
  if (
    event.target === linkImageComposingElement ||
    !linkImageComposingElement.isConnected ||
    linkImageComposingElement.closest("[data-link-image-editor]") === null
  ) {
    linkImageComposingElement = null;
  }
}

function isLinkImageEditorComposing(dialogEl: HTMLElement): boolean {
  if (linkImageComposingElement === null) {
    return false;
  }
  if (
    !linkImageComposingElement.isConnected ||
    !dialogEl.contains(linkImageComposingElement)
  ) {
    linkImageComposingElement = null;
    return false;
  }
  return true;
}

function hasUncommittedLinkImageDraft(tabId: number): boolean {
  const state = linkImageEditor.value;
  if (
    state === null ||
    !state.session.valid ||
    mountedEditorTabId !== tabId ||
    activeTabId.value !== tabId
  ) {
    return false;
  }
  const dialogEl = document.querySelector<HTMLElement>(
    "[data-link-image-editor]",
  );
  if (dialogEl === null) {
    return state.fieldRevision > 0;
  }
  if (isLinkImageEditorComposing(dialogEl)) {
    return true;
  }
  const inputs = dialogEl.querySelectorAll<HTMLInputElement>(
    "[data-link-image-fields] input",
  );
  if (inputs.length !== state.initialFields.length * 2) {
    return state.fieldRevision > 0;
  }
  for (let index = 0; index < state.initialFields.length; index += 1) {
    const initial = state.initialFields[index]!;
    const textInput = inputs[index * 2];
    const urlInput = inputs[index * 2 + 1];
    if (
      Boolean(
        (textInput as (HTMLInputElement & { composing?: boolean }) | undefined)
          ?.composing,
      ) ||
      Boolean(
        (urlInput as (HTMLInputElement & { composing?: boolean }) | undefined)
          ?.composing,
      ) ||
      textInput?.value !== initial.text ||
      urlInput?.value !== initial.url
    ) {
      return true;
    }
  }
  return false;
}

function hasOpenDocumentOverlayDraft(tabId: number): boolean {
  if (frontmatterSession.value?.tabId === tabId) {
    return true;
  }
  if (
    tableDialogState.value?.tabId === tabId ||
    pendingTableDialogTabId === tabId
  ) {
    return true;
  }
  return hasUncommittedLinkImageDraft(tabId);
}

async function handleExternalModification(tabId: number) {
  const tab = findTab(tabId);
  if (tab === null || tab.kind !== "workspace") {
    return;
  }
  if (tab.externalState === "deleted" || tab.externalState === "modified") {
    return;
  }
  if (
    isWriteInFlight(tabId) ||
    isDirty(tab) ||
    hasOpenDocumentOverlayDraft(tabId) ||
    tab.saveError !== null ||
    tab.mixedLineEndings
  ) {
    markExternalState(tab, "modified");
    clearTabSaveTimer(tabId);
    return;
  }
  const sequence = (externalReadSequence.get(tabId) ?? 0) + 1;
  externalReadSequence.set(tabId, sequence);
  const captured = {
    tab, path: tab.path, generation: tab.generation, revision: tab.revision,
    text: tab.text, originalText: tab.originalText,
  };
  const currentReadTarget = () => {
    const current = findTab(tabId);
    return referenceRenamePhase.value === null &&
      sequence === externalReadSequence.get(tabId) && current === captured.tab &&
      current.kind === "workspace" && current.path === captured.path &&
      current.generation === captured.generation && current.revision === captured.revision &&
      current.originalText === captured.originalText && current.externalState === "none" &&
      workspace.value?.generation === captured.generation ? current : null;
  };
  let text: string;
  try {
    text = await readFile(captured.path);
  } catch {
    const current = currentReadTarget();
    if (current !== null) {
      markExternalState(current, "deleted");
      clearTabSaveTimer(tabId);
    }
    return;
  }
  const current = currentReadTarget();
  if (current === null) return;
  if (
    current.text !== captured.text ||
    isDirty(current) ||
    hasOpenDocumentOverlayDraft(tabId) ||
    current.saveError !== null ||
    isWriteInFlight(tabId)
  ) {
    markExternalState(current, "modified");
    clearTabSaveTimer(tabId);
    return;
  }
  applyExternalText(current, text);
}

function applyExternalText(tab: TabModel, text: string) {
  if (!isEditableTab(tab)) return;
  const detected = detectLineEndings(text);
  const normalized = normalizeLineEndings(text);
  const active = tab.id === activeTabId.value;
  if (active) {
    applyingExternal = true;
  } else {
    const mapped = mapSnapshotForReplacement(
      tab.snapshot,
      tab.text,
      normalized,
    );
    tab.snapshot = mapped === null ? null : markRaw(mapped);
  }
  tab.lineEnding = detected.ending;
  tab.mixedLineEndings = detected.mixed;
  tab.originalText = normalized;
  tab.text = normalized;
  if (largeDocumentDirtyTabId === tab.id) {
    clearLargeDocumentTimer();
    largeDocumentDirtyTabId = null;
  }
  const nextAssessment = updateTabLargeDocumentAssessment(tab);
  const nextForced = nextAssessment.tier === "force-source";
  tab.saveError = null;
  tab.saveErrorDetail = null;
  tab.externalState = "none";
  tab.savePhase = detected.mixed ? "mixed" : "saved";
  tab.restored = false;
  forgetRecoveryForTab(tab);
  if (active && editor !== null) {
    closeLinkImageEditor({ restoreFocus: false });
    if (nextForced && !mountedEditorForceSource) {
      applyActiveEditorMode("source");
    }
    editor.replaceDocument(normalized);
    if (!nextForced && mountedEditorForceSource) {
      applyActiveEditorMode(effectiveEditorMode.value);
    }
  }
  applyingExternal = false;
  if (active) {
    showNotice("已载入磁盘上的新内容", "success", NOTICE_DURATION_MS);
  }
}

async function loadDiskVersion() {
  const tab = currentMarkdown.value;
  if (tab === null || (tab.kind !== "single" && tab.kind !== "workspace")) {
    return;
  }
  const isCurrentTarget = (): DocumentTabModel | null => {
    const current = findTab(tab.id);
    if (current === null || current.kind !== tab.kind || current.path !== tab.path) {
      return null;
    }
    if (
      tab.kind === "workspace" &&
      (current.generation !== tab.generation ||
        workspace.value?.generation !== current.generation)
    ) {
      return null;
    }
    return current;
  };
  try {
    const text =
      tab.kind === "single"
        ? await readSingleFile(tab.path)
        : await readFile(tab.path);
    const current = isCurrentTarget();
    if (current !== null) applyExternalText(current, text);
  } catch (error) {
    if (tab.kind === "single" || isCurrentTarget() !== null) {
      showNotice(`读取失败：${errorText(error)}`, "danger");
    }
  }
}

function keepMyVersion() {
  const tab = currentMarkdown.value;
  if (tab === null) {
    return;
  }
  const revision = tab.revision;
  tab.externalState = "none";
  tab.restored = false;
  void saveTab(tab.id, true, revision);
}

async function resaveDeleted() {
  const tab = currentMarkdown.value;
  if (tab === null) {
    return;
  }
  const revision = tab.revision;
  const saved = await saveTab(tab.id, true, revision);
  if (!saved || tab.kind !== "workspace") {
    return;
  }
  await sidebar.value?.refreshFolder(relativeParent(tab.path));
}

async function handleBannerAction(action: Banner["actions"][number]) {
  switch (action) {
    case "retry":
      if (currentMarkdown.value !== null) {
        await saveTab(currentMarkdown.value.id, true);
      }
      break;
    case "load-disk":
      await loadDiskVersion();
      break;
    case "use-disk":
      await loadDiskVersion();
      break;
    case "keep-mine":
      keepMyVersion();
      break;
    case "keep-restored":
      keepRestoredContent();
      break;
    case "resave":
      await resaveDeleted();
      break;
    case "close-tab":
      if (activeTabId.value !== null) {
        await closeTab(activeTabId.value);
      }
      break;
    case "switch-source":
      setMode("source");
      break;
    case "dismiss-large-warning":
      if (currentMarkdown.value !== null) {
        currentMarkdown.value.largeWarningDismissed = true;
      }
      break;
  }
}

async function confirmCloseTabs(models: readonly TabModel[]): Promise<boolean> {
  const documents = models.filter(isDocumentTab);
  if (documents.length === 0) {
    return true;
  }
  for (const model of documents) {
    if (
      isDirty(model) &&
      model.externalState === "none" &&
      !model.mixedLineEndings
    ) {
      await saveTab(model.id);
    }
  }
  const currentModels = models
    .map((model) => findTab(model.id))
    .filter(
      (model): model is DocumentTabModel =>
        model !== null && isDocumentTab(model),
    );
  const problems = currentModels.flatMap(tabCloseProblems);
  if (problems.length === 0) {
    return true;
  }
  const single = currentModels.length === 1 ? currentModels[0]! : null;
  const choice = await askDialog({
    title: single ? `关闭“${single.name}”？` : "关闭这些标签页？",
    message: single
      ? "关闭后，这个标签页中未保存的内容会丢失。"
      : "以下标签页中的未保存内容会丢失。",
    details: [...new Set(problems)],
    actions: [
      { label: "取消", value: "cancel", autofocus: true },
      {
        label: "放弃更改并关闭",
        value: "close",
        primary: true,
        danger: true,
      },
    ],
  });
  return choice === "close";
}

async function closeTabsById(
  ids: readonly number[],
  options: { record?: boolean } = {},
) {
  const closing = new Set(ids);
  if (closing.size === 0) {
    return;
  }
  const activeBefore = activeTabId.value;
  const activeIndex = tabs.value.findIndex((tab) => tab.id === activeBefore);
  const activeBeforeSettings =
    findTab(activeBefore)?.kind === "settings";
  const record = options.record ?? true;
  for (const tab of tabs.value) {
    if (!closing.has(tab.id)) continue;
    clearTabTimers(tab.id);
    forgetRecoveryForTab(tab);
    if (!isDocumentTab(tab)) {
      continue;
    }
    if (tab.kind === "single") {
      void releaseSingleFile(tab.path).catch(() => {});
    } else if (record) {
      const closed: ClosedTab = {
        kind: tab.kind === "preview" ? "preview" : "markdown",
        path: tab.path,
        name: tab.name,
      };
      closedTabs.value = [closed, ...closedTabs.value].slice(0, 20);
    }
  }
  tabs.value = tabs.value.filter((tab) => !closing.has(tab.id));
  for (const id of closing) {
    externalReadSequence.delete(id);
    pruneClosedTabRecovery(id);
  }
  if (activeBefore !== null && closing.has(activeBefore)) {
    if (tabs.value.length === 0) {
      activeTabId.value = null;
      clearEditor();
    } else {
      const previous =
        activeBeforeSettings && lastActiveDocumentId !== null
          ? tabs.value.find((tab) => tab.id === lastActiveDocumentId)
          : undefined;
      const nextIndex = Math.min(Math.max(activeIndex, 0), tabs.value.length - 1);
      const next = previous ?? tabs.value[nextIndex] ?? tabs.value[0]!;
      activeTabId.value = next.id;
      if (next.kind === "workspace" || next.kind === "preview") {
        lastWorkspaceActivePath = next.path;
      }
      if (isDocumentTab(next)) {
        lastActiveDocumentId = next.id;
      }
      if (next.kind === "workspace" && workspace.value !== null) {
        rememberRecentWorkspaceFile(workspace.value.root, next.path);
      }
      if (isEditableTab(next)) {
        await mountActive(true);
      } else {
        clearEditor();
        if (next.kind === "preview") {
          activatePreviewTab(next, true);
        }
      }
    }
  }
  schedulePersistTabs();
}

async function confirmAndCloseTabs(targets: TabModel[]) {
  if (targets.length === 0 || !(await confirmCloseTabs(targets))) return;
  await closeTabsById(targets.map((tab) => tab.id));
}

async function closeTab(id: number) {
  const tab = findTab(id);
  if (tab !== null) await confirmAndCloseTabs([tab]);
}

async function closeActiveTab() {
  if (activeTabId.value !== null) await closeTab(activeTabId.value);
}

async function closeOtherTabs(id: number) {
  await confirmAndCloseTabs(tabs.value.filter((tab) => tab.id !== id));
}

async function closeTabsRight(id: number) {
  const index = tabs.value.findIndex((tab) => tab.id === id);
  if (index !== -1) await confirmAndCloseTabs(tabs.value.slice(index + 1));
}

async function closeAllTabs() {
  await confirmAndCloseTabs([...tabs.value]);
}

async function reopenClosedTab() {
  const context = currentWorkspaceContext();
  if (context === null) {
    return;
  }
  const stillCurrent = () =>
    isCurrentWorkspace(context.root, context.generation);
  while (closedTabs.value.length > 0) {
    const closed = closedTabs.value.shift()!;
    const existing = tabs.value.find(
      (tab): tab is DocumentTabModel =>
        isDocumentTab(tab) && tab.kind !== "single" && tab.path === closed.path,
    );
    if (existing) {
      await activateTab(existing.id);
      return;
    }
    if (closed.kind === "preview") {
      let info: {
        size: number;
        previewKind?: string;
        openPolicy?: string;
      } | null = null;
      try {
        info = await inspectPreviewMetadata(closed.path, context.generation);
        if (!stillCurrent()) {
          return;
        }
      } catch {
        if (!stillCurrent()) {
          return;
        }
        info = null;
      }
      if (info !== null) {
        await openPreviewEntry(
          {
            path: closed.path,
            name: absoluteBaseName(closed.path),
            size: info.size,
            previewKind: info.previewKind,
            openPolicy: info.openPolicy,
          },
          { context },
        );
        return;
      }
      continue;
    }
    if (
      await openWorkspaceFile(closed.path, absoluteBaseName(closed.path), {
        silent: true,
        reveal: false,
      })
    ) {
      return;
    }
    if (!stillCurrent()) {
      return;
    }
  }
  if (stillCurrent()) {
    showNotice("没有可重新打开的标签页", "muted");
  }
}

async function openSingleFile(
  path: string,
  name: string,
  offerId = "",
): Promise<boolean> {
  const activationRevision = getOrdinaryOpenActivationRevision();
  const requestIsCurrent = () =>
    activationRevision === getOrdinaryOpenActivationRevision();
  const context = currentWorkspaceContext();
  if (context !== null && isInFolder(context.root, path)) {
    return openWorkspaceFile(relativePath(context.root, path), name);
  }
  const existing = tabs.value.find(
    (tab) => tab.kind === "single" && tab.path === path,
  );
  if (existing) {
    if (!requestIsCurrent()) return false;
    await activateTab(existing.id);
    return true;
  }
  const key = openingKey("single", path);
  const findOpenSingle = (targetPath: string) =>
    tabs.value.find((tab) => tab.kind === "single" && tab.path === targetPath);
  return coalescePendingTask(openingTabs, openingSingleRequests, key, activationRevision, async (requests) => {
    let file;
    try {
      file = await acceptSingleFile(path, offerId);
    } catch (error) {
      if (requests.some((revision) => revision === getOrdinaryOpenActivationRevision())) {
        showNotice(`无法打开文件：${errorText(error)}`, "danger");
      }
      return false;
    }
    const alreadyOpen = findOpenSingle(file.path);
    if (latestCurrentSingleOpenRequest(requests) === undefined) {
      if (alreadyOpen === undefined) await releaseSingleFile(file.path).catch(() => {});
      return false;
    }
    if (alreadyOpen) {
      await activateTab(alreadyOpen.id);
      return true;
    }
    let text: string;
    try {
      text = await readSingleFile(file.path);
    } catch (error) {
      if (findOpenSingle(file.path) === undefined) {
        await releaseSingleFile(file.path).catch(() => {});
        if (latestCurrentSingleOpenRequest(requests) !== undefined) {
          showNotice(`读取失败：${errorText(error)}`, "danger");
        }
      }
      return false;
    }
    const current = findOpenSingle(file.path);
    if (latestCurrentSingleOpenRequest(requests) === undefined) {
      if (current === undefined) await releaseSingleFile(file.path).catch(() => {});
      return false;
    }
    if (current) {
      await activateTab(current.id);
      return true;
    }
    const tab = makeMarkdownTab("single", file.path, file.name || name, text);
    insertTab(tab);
    await activateTab(tab.id);
    return true;
  });
}

async function openPreviewDefault() {
  const tab = currentPreview.value;
  if (!tab || !workspace.value) {
    return;
  }
  try {
    await openWithDefaultApp(tab.path, workspace.value.generation);
  } catch (error) {
    showNotice(`打开失败：${errorText(error)}`, "danger");
  }
}

async function revealPreview() {
  const tab = currentPreview.value;
  if (!tab || !workspace.value) {
    return;
  }
  try {
    await revealEntry(tab.path, workspace.value.generation);
  } catch (error) {
    showNotice(`无法显示：${errorText(error)}`, "danger");
  }
}

function collapseAllFolders() {
  const current = workspace.value;
  if (current === null) {
    return;
  }
  const mounted = sidebar.value;
  if (mounted !== null) {
    mounted.collapseAll();
    return;
  }
  expandedByRoot.value = {
    ...expandedByRoot.value,
    [current.root]: [],
  };
  void setExpandedFolders(current.root, []).catch(() => {});
}

async function revealWorkspace() {
  const current = workspace.value;
  if (current === null) {
    return;
  }
  try {
    await revealEntry(".", current.generation);
  } catch (error) {
    showNotice(`无法显示：${errorText(error)}`, "danger");
  }
}

function canOpenParentFolder(parent: string): boolean {
  if (parent === "" || parent === "/") {
    return false;
  }
  if (/^[a-zA-Z]:[\\/]?$/.test(parent)) {
    return false;
  }
  if (homeDir.value !== "" && parent === homeDir.value) {
    return false;
  }
  return true;
}

async function askOpenSingleFile(path: string, offerId: string) {
  const parent = absoluteParent(path);
  const name = absoluteBaseName(path);
  const canOpenFolder = canOpenParentFolder(parent);
  const choice = await askDialog({
    title: "这个文件不在已打开的文件夹中",
    message: "选择只打开这个文件，或把它所在的文件夹作为工作区打开。",
    details: [path],
    actions: [
      {
        label: "只打开这个文件",
        value: "single",
        autofocus: true,
      },
      {
        label: "打开所在文件夹",
        value: "folder",
        disabled: !canOpenFolder,
      },
      { label: "取消", value: "cancel" },
    ],
  });
  if (choice === "single") {
    await openSingleFile(path, name, offerId);
    return;
  }
  if (choice === "folder" && canOpenFolder) {
    const opened = await startFolderOperation(() => switchToFolder(parent));
    if (!opened) {
      return;
    }
    await openPathInWorkspace(path);
  }
}

async function openPathInWorkspace(path: string, offerId = "") {
  const context = currentWorkspaceContext();
  if (context === null || !isInFolder(context.root, path)) {
    await askOpenSingleFile(path, offerId);
    return;
  }
  const rel = relativePath(context.root, path);
  if (/\.md$/i.test(path)) {
    await openWorkspaceFile(rel, absoluteBaseName(path));
    return;
  }
  let info: {
    size: number;
    previewKind?: string;
    openPolicy?: string;
  } | null = null;
  try {
    info = await inspectPreviewMetadata(rel, context.generation);
    if (!isCurrentWorkspace(context.root, context.generation)) {
      return;
    }
  } catch {
    if (!isCurrentWorkspace(context.root, context.generation)) {
      return;
    }
  }
  await openPreviewEntry(
    {
      path: rel,
      name: absoluteBaseName(path),
      size: info?.size ?? 0,
      previewKind: info?.previewKind,
      openPolicy: info?.openPolicy,
    },
    { context },
  );
}

async function handleOpenedPath(path: string, offerId: string) {
  const root = workspace.value?.root;
  if (root && isInFolder(root, path)) {
    await openPathInWorkspace(path, offerId);
    return;
  }
  const parent = absoluteParent(path);
  if (recentFolders.value.includes(parent) && parent !== root) {
    const opened = await startFolderOperation(() => switchToFolder(parent));
    if (opened) {
      await openPathInWorkspace(path, offerId);
    }
    return;
  }
  await askOpenSingleFile(path, offerId);
}

async function receiveOpenedFiles() {
  if (referenceRenamePhase.value !== null) { pendingOpenSignal = true; return; }
  openedFilesQueue = openedFilesQueue
    .then(async () => {
      await waitForDialogClosed();
      const entries = await runAfterReferenceRename(takePendingOpenedEntries);
      for (const item of entries) {
        try {
          await waitForDialogClosed();
          await runAfterReferenceRename(() =>
            handleOpenedPath(item.path, item.offerId),
          );
        } catch {
        } finally {
          await dismissOfferedFile(item.path, item.offerId).catch(() => {});
        }
      }
    })
    .catch(() => {});
  await openedFilesQueue;
}

function isNativeTextField(
  element: Element | null,
): element is HTMLInputElement | HTMLTextAreaElement {
  if (element instanceof HTMLTextAreaElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  const type = element.type.toLowerCase();
  return (
    type !== "checkbox" &&
    type !== "radio" &&
    type !== "range" &&
    type !== "button" &&
    type !== "submit" &&
    type !== "reset" &&
    type !== "file"
  );
}

function handleEditCommand(event: Event) {
  const command = (event as CustomEvent<unknown>).detail;
  if (command !== "undo" && command !== "redo" && command !== "paste-plain") {
    return;
  }
  const activeElement = document.activeElement;
  const modalBlocking = isAnyModalBlocking({ includeDocumentDialog: true });
  const activeTextField =
    isNativeTextField(activeElement) &&
    (!modalBlocking ||
      activeElement.closest('[role="dialog"][aria-modal="true"]') !== null)
      ? activeElement
      : null;
  if (command === "paste-plain") {
    if (modalBlocking) {
      if (activeTextField !== null) {
        void pastePlainTextIntoInput(activeTextField);
      }
      return;
    }
    const target = editor;
    if (target !== null && isTaskCheckboxFocused(target.view)) {
      return;
    }
    if (target?.view.compositionStarted) {
      return;
    }
    const editorFocused =
      target !== null &&
      (target.view.hasFocus || target.view.dom.contains(activeElement));
    if (editorFocused) {
      void pastePlainText();
      return;
    }
    if (activeTextField !== null) {
      void pastePlainTextIntoInput(activeTextField);
    }
    return;
  }
  if (modalBlocking) {
    if (
      activeTextField !== null &&
      typeof document.execCommand === "function"
    ) {
      document.execCommand(command);
    }
    return;
  }
  const target = editor;
  if (target?.view.compositionStarted) {
    return;
  }
  const editorFocused =
    target !== null &&
    (target.view.hasFocus || target.view.dom.contains(activeElement));
  if (!editorFocused) {
    if (typeof document.execCommand === "function") {
      document.execCommand(command);
    }
    return;
  }
  if (command === "undo") {
    target.undo();
  } else {
    target.redo();
  }
}

function runAppCommand(id: string): boolean {
  const command = getCommand(id);
  if (command === undefined || command.scope !== "app") {
    return false;
  }
  if (!commandContextAllows(command)) {
    return false;
  }
  return command.run(commandContext(editor?.view ?? null));
}

function runChromeCommand(id: string) {
  if (isAnyModalBlocking({ includeDocumentDialog: true })) {
    return;
  }
  runAppCommand(id);
}

function runToolbarCommand(id: string) {
  if (editorComposing.value || isAnyModalBlocking({ includeDocumentDialog: true })) return;
  const command = getCommand(id);
  if (
    command === undefined ||
    command.scope !== "editor" ||
    !commandContextAllows(command) ||
    editor === null
  ) {
    return;
  }
  command.run(commandContext(editor.view));
  if (command.id !== "format.link") {
    editor.focus();
  }
}

function handleRunCommand(event: Event) {
  const id = (event as CustomEvent<unknown>).detail;
  if (typeof id !== "string") {
    return;
  }
  runChromeCommand(id);
}

function dragHasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function preventWindowDragNavigation(event: DragEvent) {
  event.preventDefault();
}

function handleDragEnter(event: DragEvent) {
  if (!appReady || !startState.value || !dragHasFiles(event)) {
    return;
  }
  event.preventDefault();
  dragDepth += 1;
  dropActive.value = true;
}

function handleDragOver(event: DragEvent) {
  event.preventDefault();
  if (!appReady || !startState.value || !dragHasFiles(event)) {
    return;
  }
  if (event.dataTransfer !== null) {
    event.dataTransfer.dropEffect = "copy";
  }
  dropActive.value = true;
}

function handleDragLeave() {
  if (!startState.value) {
    return;
  }
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropActive.value = false;
  }
}

function handleDomDrop(event: DragEvent) {
  event.preventDefault();
  dragDepth = 0;
  dropActive.value = false;
}

async function handleFolderDrop(drop: AssetDrop) {
  if (
    !appReady ||
    !startState.value ||
    isAnyModalBlocking({ includeRecoveryChecking: true })
  ) {
    return;
  }
  dropActive.value = false;
  if (drop.folderToken === undefined) {
    showNotice("只能拖入一个文件夹", "muted");
    return;
  }
  await startFolderOperation(async () => {
    let folder;
    try {
      folder = await openDroppedFolderInGo(drop.folderToken!);
    } catch (error) {
      showFolderOpenFailure(error);
      return false;
    }
    const applied = await applyWorkspace(folder);
    if (applied) {
      await maybeShowRecoveryDialog();
    }
    return applied;
  });
}

function refreshFormatToolbarState() {
  formatToolbarState.value =
    editor === null || !formatToolbarVisible.value
      ? EMPTY_FORMAT_TOOLBAR_STATE
      : formatToolbarStateFor(editor.view.state);
}

function findSettingsTab(): SettingsTabModel | null {
  return (
    tabs.value.find((tab): tab is SettingsTabModel => tab.kind === "settings") ??
    null
  );
}

function openSettings() {
  noteExplicitSettingsEntry();
  closeOverlaySidebar();
  void retrySettingsBaseline();
  const existing = findSettingsTab();
  if (existing !== null) {
    if (activeTabId.value === existing.id) {
      invalidateOlderOrdinaryOpens();
      pendingSettingsFocus = true;
      void nextTick(() => {
        if (settingsView.value !== null && canAutoFocusSettings.value) {
          pendingSettingsFocus = false;
          settingsView.value.focusEntry();
        }
      });
    } else {
      void activateTab(existing.id);
    }
    return;
  }
  const tab: SettingsTabModel = { id: nextTabId++, kind: "settings" };
  insertTab(tab);
  void activateTab(tab.id);
}

const pendingWorkspaceSearchFocus = ref(false);

const canAutoFocusSettings = computed(
  () =>
    currentSettings.value !== null &&
    !isAnyModalBlocking({ includeDocumentDialog: true }) &&
    paletteSession.value === null,
);

const canAutoFocusWorkspaceSearch = computed(
  () =>
    pendingWorkspaceSearchFocus.value &&
    searchOpen.value &&
    sidebarShown.value &&
    !isAnyModalBlocking({ includeDocumentDialog: true }) &&
    paletteSession.value === null,
);

function requestWorkspaceSearch() {
  if (
    workspace.value === null ||
    isAnyModalBlocking({ includeRecoveryChecking: true })
  ) {
    return;
  }
  pendingWorkspaceSearchFocus.value = true;
  openWorkspaceSearch();
}

function handleMainContentPointerDown(event: PointerEvent) {
  pendingWorkspaceSearchFocus.value = false;
  handleContentPointerDown(event);
}

watch(
  [
    searchOpen,
    sidebarShown,
    activeTabId,
    () => isAnyModalBlocking({ includeDocumentDialog: true }),
    () => paletteSession.value !== null,
  ] as const,
  ([open, shown, tabId, blocked, inPalette], previous) => {
    if (!open || !shown || blocked || inPalette) {
      pendingWorkspaceSearchFocus.value = false;
      return;
    }
    if (previous && previous[2] !== tabId) {
      pendingWorkspaceSearchFocus.value = false;
    }
  },
);

watch(
  [settingsView, canAutoFocusSettings] as const,
  ([instance, canFocus]) => {
    if (!canFocus) {
      pendingSettingsFocus = false;
      return;
    }
    if (instance !== null && pendingSettingsFocus) {
      pendingSettingsFocus = false;
      instance.focusEntry();
    }
  },
  { flush: "post" },
);

watch(
  [
    outlinePanel,
    outlineDisplayed,
    outlinePanelFixed,
    activeTabId,
    () => isAnyModalBlocking({ includeDocumentDialog: true }),
    () => paletteSession.value !== null,
  ] as const,
  ([instance, displayed, fixed, tabId, blocked, inPalette]) => {
    if (
      pendingOutlineFocus === null ||
      !displayed ||
      fixed ||
      blocked ||
      inPalette ||
      tabId !== pendingOutlineFocus.tabId
    ) {
      pendingOutlineFocus = null;
      return;
    }
    if (instance !== null) {
      pendingOutlineFocus = null;
      instance.focusActiveHeading();
    }
  },
  { flush: "post" },
);

async function runCheckForUpdates() {
  try {
    await checkForUpdatesInGo();
  } catch (error) {
    showNotice("检查更新失败", "danger", undefined, errorText(error));
  }
}

function pushNativeSettingsShortcut() {
  const command = getCommand("app.settings");
  if (command === undefined) return;
  const accelerator = nativeAccelerator(command, platform.value);
  if (accelerator === null) return;
  void setSettingsAccelerator(accelerator).catch(() => {});
}

function closeLinkImageEditor(options: { restoreFocus?: boolean } = {}) {
  const state = linkImageEditor.value;
  if (state === null) return;
  linkImageComposingElement = null;
  linkImageEditorRevision += 1;
  linkImageEditor.value = null;
  state.session.dispose();
  linkImageFocus.restoreOnNextTick({
    restoreFocus: options.restoreFocus,
    onlyIfUnfocused: true,
    fallback: () => {
      editor?.focus();
    },
  });
}

function handleEditLinkImage(session: LinkImageEditorSession | null) {
  if (session === null) {
    closeLinkImageEditor();
    return;
  }
  linkImageComposingElement = null;
  linkImageEditorRevision += 1;
  closePopoverMenus();
  linkImageFocus.capture(editor?.view.contentDOM ?? null);
  linkImageEditor.value = {
    id: nextLinkImageEditorID++,
    session,
    initialFields: session.fields,
    fieldRevision: 0,
  };
}

function handleLinkImageFieldsChange() {
  const state = linkImageEditor.value;
  if (state !== null) {
    state.fieldRevision += 1;
  }
}

function completeLinkImage(values: readonly LinkImageFieldValues[]) {
  const state = linkImageEditor.value;
  if (state === null) return;
  state.session.complete(values);
  closeLinkImageEditor();
}

function removeLinkImage() {
  const state = linkImageEditor.value;
  if (state === null) return;
  state.session.remove();
  closeLinkImageEditor();
}

function linkImageRevealPath(path: string): string | null {
  const tab = currentMarkdown.value;
  if (tab === null || tab.kind !== "workspace" || workspace.value === null) {
    return null;
  }
  return resolveLocalImagePath(path, tab.path);
}

function isLinkImageRevealable(path: string): boolean {
  return linkImageRevealPath(path) !== null;
}

async function revealLinkImage(path: string) {
  const tab = currentMarkdown.value;
  const current = workspace.value;
  if (tab === null || current === null || tab.kind !== "workspace") return;
  const local = resolveLocalImagePath(path, tab.path);
  if (local === null) return;
  try {
    await revealImage(local, current.generation);
  } catch (error) {
    showNotice(`显示图片失败：${errorText(error)}`, "danger");
  }
}

type HeadingJumpResult = "found" | "missing" | "pending" | "stale";

async function jumpToHeading(
  view: EditorView,
  fragment: string,
  current: () => boolean,
): Promise<HeadingJumpResult> {
  if (!current()) return "stale";
  if (fragment === "") {
    view.dispatch({
      selection: { anchor: 0 },
      effects: EditorView.scrollIntoView(0, { y: "start" }),
    });
    view.focus();
    return "found";
  }
  let extraction = extractHeadingsWithStatus(view.state);
  if (!extraction.complete) {
    const loading = pendingHeadingScanner();
    if (loading !== null) {
      await loading.catch(() => {});
      if (!current() || isEditorActivelyComposing()) return "stale";
      extraction = extractHeadingsWithStatus(view.state);
    }
  }
  if (!extraction.complete) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (!current() || isEditorActivelyComposing()) return "stale";
    extraction = extractHeadingsWithStatus(view.state);
  }
  if (!extraction.complete) {
    if (current()) showNotice("标题仍在解析，请稍后重试", "muted");
    return "pending";
  }
  const heading = findHeadingByFragment(extraction.headings, fragment);
  if (heading === null) {
    if (current()) showNotice("找不到标题", "danger");
    return "missing";
  }
  if (!current() || isEditorActivelyComposing()) return "stale";
  view.dispatch({
    selection: { anchor: heading.position },
    effects: EditorView.scrollIntoView(heading.position, { y: "start" }),
  });
  flashJumpLine(view, heading.position);
  view.focus();
  return "found";
}

async function openLinkAddress(
  sourceAddress: string,
  options: { fromDialog?: boolean } = {},
) {
  const sourceTab = currentMarkdown.value;
  const sourceEditor = editor;
  if (sourceTab === null || sourceEditor === null) return;
  const navigationIntent = beginWorkspaceNavigationIntent();
  const source = captureNavigationSource(navigationIntent);
  if (options.fromDialog && source.dialog.id === null) return;
  const sequence = nextLinkNavigationSequence();
  const sourceCurrent = () =>
    isLinkNavigationSequenceCurrent(sequence) && navigationSourceCurrent(source);
  const sourceKind: "workspace" | "single" =
    sourceTab.kind === "workspace" ? "workspace" : "single";
  const sourceRoot = source.workspaceRoot;
  const sourceGeneration = source.workspaceGeneration;
  const destination = classifyLinkDestination(sourceAddress, {
    kind: sourceKind,
    path: sourceTab.path,
    root: sourceRoot,
  });

  if (destination.kind === "empty") {
    showNotice("链接地址为空", "muted");
    return;
  }
  if (destination.kind === "unsupported") {
    showNotice(destination.message, "danger");
    return;
  }
  if (destination.kind === "external") {
    try {
      await openExternalURL(destination.url);
    } catch (error) {
      if (!sourceCurrent()) return;
      showNotice(`打开链接失败：${errorText(error)}`, "danger");
    }
    return;
  }
  if (destination.kind === "fragment") {
    if (!sourceCurrent()) return;
    const result = await jumpToHeading(
      sourceEditor.view,
      destination.fragment,
      sourceCurrent,
    );
    if (
      result === "found" &&
      options.fromDialog &&
      sourceDialogCurrent(source)
    ) {
      closeLinkImageEditor({ restoreFocus: false });
    }
    return;
  }

  if (sourceRoot === null || sourceGeneration === 0) return;

  if (destination.kind === "workspace-file") {
    const ordinaryRevision = getOrdinaryOpenActivationRevision();
    const previewStillCurrent = () =>
      sourceCurrent() &&
      isLinkNavigationSequenceCurrent(sequence) &&
      getOrdinaryOpenActivationRevision() === ordinaryRevision &&
      isCurrentWorkspace(sourceRoot, sourceGeneration);
    await openWorkspacePreviewFromLink(
      destination.path,
      { root: sourceRoot, generation: sourceGeneration },
      previewStillCurrent,
      options.fromDialog === true ? () => sourceDialogCurrent(source) : null,
    );
    return;
  }

  const handoff: { activation: WorkspaceActivation | null } = {
    activation: null,
  };
  const opened = await openWorkspaceFile(destination.path, undefined, {
    reveal: false,
    isRequestCurrent: sourceCurrent,
    navigationIntent,
    onHandoff: (granted) => {
      handoff.activation = granted;
    },
  });
  const activation = handoff.activation;
  if (
    !opened ||
    activation === null ||
    !workspaceActivationCurrent(activation) ||
    !isLinkNavigationSequenceCurrent(sequence) ||
    !isCurrentWorkspace(sourceRoot, sourceGeneration)
  ) {
    return;
  }
  if (
    !isTabForWorkspacePath(activation, sourceRoot, destination.path)
  ) {
    return;
  }
  if (destination.fragment === null) {
    if (
      options.fromDialog &&
      sourceDialogCurrent(source) &&
      workspaceActivationCurrent(activation)
    ) {
      closeLinkImageEditor({ restoreFocus: false });
    }
    return;
  }
  const result = await jumpToHeading(
    activation.view,
    destination.fragment,
    () => workspaceActivationCurrent(activation),
  );
  if (
    result === "found" &&
    options.fromDialog &&
    sourceDialogCurrent(source) &&
    workspaceActivationCurrent(activation)
  ) {
    closeLinkImageEditor({ restoreFocus: false });
  }
}

interface PreviewLinkRequest {
  isCurrent: () => boolean;
  dialogCurrent: (() => boolean) | null;
}

const pendingPreviewLinkRequests = new Map<string, PreviewLinkRequest[]>();
const pendingPreviewLinkTasks = new Map<string, Promise<boolean>>();

function previewLinkErrorNotice(error: unknown): string {
  const message = errorText(error).toLowerCase();
  if (message.includes("symbolic link")) {
    return "不支持打开符号链接";
  }
  if (message.includes("not a regular file") || message.includes("is a directory")) {
    return "无法打开文件夹链接";
  }
  if (message.includes("ignored") || message.includes("hidden system item")) {
    return "只支持工作区可见目录内的文件链接";
  }
  if (
    message.includes("no such file") ||
    message.includes("does not exist") ||
    message.includes("not exist") ||
    message.includes("cannot find")
  ) {
    return "文件不存在";
  }
  return "无法打开这个文件";
}

async function openWorkspacePreviewFromLink(
  path: string,
  context: WorkspaceState,
  isCurrent: () => boolean,
  dialogCurrent: (() => boolean) | null,
): Promise<boolean> {
  if (!isCurrent()) {
    return false;
  }
  const existing = tabs.value.find(
    (tab): tab is DocumentTabModel =>
      isDocumentTab(tab) && tab.kind === "preview" && tab.path === path,
  );
  if (existing) {
    if (dialogCurrent && dialogCurrent()) {
      closeLinkImageEditor({ restoreFocus: false });
    }
    await activateTab(existing.id);
    if (existing.previewMissing) {
      void refreshPreviewTabFromDisk(existing.id, context, {
        reloadOnFound: true,
        markMissingIfAbsent: true,
      });
    }
    return true;
  }

  const key = `preview\u0000${context.root}\u0000${context.generation}\u0000${path}`;
  return coalescePendingTask(
    pendingPreviewLinkTasks,
    pendingPreviewLinkRequests,
    key,
    { isCurrent, dialogCurrent },
    async (requests) => {
      let info;
      try {
        info = await inspectVisibleFile(path, context.generation);
      } catch (error) {
        const winner = [...requests].reverse().find((req) => req.isCurrent());
        if (winner) showNotice(previewLinkErrorNotice(error), "danger");
        return false;
      }
      const winner = [...requests].reverse().find((req) => req.isCurrent());
      if (!winner || !isCurrentWorkspace(context.root, context.generation)) {
        return false;
      }
      if (winner.dialogCurrent?.()) closeLinkImageEditor({ restoreFocus: false });
      return openPreviewEntry(
        {
          path: info.path,
          name: info.name,
          size: info.size,
          previewKind: info.previewKind,
          openPolicy: info.openPolicy,
        },
        { context },
      );
    },
  );
}

function openLinkImage(address: string) {
  void openLinkAddress(address, { fromDialog: true });
}

function extractPaletteHeadings(): HeadingExtraction {
  const tab = currentMarkdown.value;
  const activeEditor = tab !== null ? editor : null;
  if (activeEditor === null) {
    return { headings: [], complete: true };
  }
  return extractHeadingsWithStatus(activeEditor.view.state);
}

let nextPaletteSessionId = 0;

function hydratePendingPaletteHeadings(session: PaletteSession) {
  if (!session.headingsTruncated) return;
  const loading = pendingHeadingScanner();
  if (loading === null) return;
  void loading.then(
    () => {
      const live = paletteSession.value;
      const tab = currentMarkdown.value;
      if (
        live === null ||
        live.id !== session.id ||
        live.tabId !== session.tabId ||
        live.doc !== session.doc ||
        !live.headingsTruncated ||
        tab === null ||
        tab.id !== live.tabId ||
        editor === null ||
        editor.view.state.doc !== live.doc
      ) {
        return;
      }
      const result = extractPaletteHeadings();
      paletteSession.value = {
        ...live,
        headings: result.headings,
        headingsLoaded: true,
        headingsTruncated: !result.complete,
      };
    },
    () => {
      const live = paletteSession.value;
      const tab = currentMarkdown.value;
      if (
        live === null ||
        live.id !== session.id ||
        !live.headingsTruncated ||
        tab === null ||
        tab.id !== live.tabId ||
        editor === null ||
        editor.view.state.doc !== live.doc
      ) {
        return;
      }
      paletteSession.value = {
        ...live,
        headingsLoaded: false,
      };
    },
  );
}

function openCommandPalette(mode: CommandPaletteMode) {
  if (
    isAnyModalBlocking({
      includeRecoveryChecking: true,
      includeDomModal: true,
    }) ||
    paletteSession.value !== null
  ) {
    return;
  }
  paletteFocus.capture();
  closePalettePopovers();
  const tab = currentMarkdown.value;
  const activeEditor = tab !== null ? editor : null;
  const headingResult =
    mode === "heading" ? extractPaletteHeadings() : null;
  const nextSession: PaletteSession = {
    id: ++nextPaletteSessionId,
    mode,
    tabId: tab?.id ?? null,
    doc: activeEditor?.view.state.doc ?? null,
    selection:
      activeEditor === null
        ? null
        : (activeEditor.view.state.selection.toJSON() as SavedSelection),
    headings: headingResult?.headings ?? [],
    headingsLoaded: mode === "heading" || activeEditor === null,
    headingsTruncated:
      headingResult !== null && headingResult.complete === false,
    recentFiles: [...recentFilesForRoot(workspace.value?.root ?? "")],
    recentCommandIds: readRecentCommandIds(),
  };
  paletteSession.value = nextSession;
  hydratePendingPaletteHeadings(nextSession);
  void refreshSnippetCommands();
}

function handlePaletteModeChange(mode: CommandPaletteMode) {
  const session = paletteSession.value;
  if (session === null) return;
  const switched =
    session.mode === mode ? session : { ...session, mode };
  if (mode !== "heading" || session.headingsLoaded) {
    if (switched !== session) {
      paletteSession.value = switched;
    }
    return;
  }
  const result = extractPaletteHeadings();
  const nextSession: PaletteSession = {
    ...switched,
    headings: result.headings,
    headingsLoaded: true,
    headingsTruncated: !result.complete,
  };
  paletteSession.value = nextSession;
  hydratePendingPaletteHeadings(nextSession);
}

function closeCommandPalette() {
  if (paletteSession.value === null) return;
  paletteSession.value = null;
  clearSnippetCommands();
}

async function openSearchResult(target: SearchOpenTarget): Promise<boolean> {
  const current = workspace.value;
  if (current === null || current.generation !== target.generation) {
    showNotice("工作区已切换，请重新搜索", "danger");
    return false;
  }
  const root = current.root;
  const generation = current.generation;
  const navigationIntent = beginWorkspaceNavigationIntent();
  const source = captureNavigationSource(navigationIntent);
  const searchSequence = nextSearchNavigationSequence();
  const isRequestCurrent = () =>
    isSearchNavigationSequenceCurrent(searchSequence) &&
    navigationSourceCurrent(source);
  const handoff: { activation: WorkspaceActivation | null } = {
    activation: null,
  };
  const opened = await openWorkspaceFile(target.line.path, undefined, {
    reveal: false,
    isRequestCurrent,
    navigationIntent,
    onHandoff: (granted) => {
      handoff.activation = granted;
    },
  });
  const activation = handoff.activation;
  if (
    !opened ||
    activation === null ||
    !workspaceActivationCurrent(activation) ||
    !isSearchNavigationSequenceCurrent(searchSequence) ||
    !isCurrentWorkspace(root, generation)
  ) {
    return false;
  }

  if (
    activation.workspaceRoot !== root ||
    activation.workspaceGeneration !== generation ||
    !isTabForWorkspacePath(activation, root, target.line.path)
  ) {
    return false;
  }
  const located = locateSearchMatch(activation.text, target.line, target.match);
  if (located === null) {
    if (workspaceActivationCurrent(activation)) {
      showNotice("搜索结果已过期，请重新搜索", "danger");
    }
    return false;
  }
  if (!workspaceActivationCurrent(activation)) {
    return false;
  }
  activation.view.dispatch({
    selection: EditorSelection.single(located.from, located.to),
    effects: EditorView.scrollIntoView(located.from, { y: "center" }),
  });
  flashJumpLine(activation.view, located.from);
  activation.view.focus();
  return true;
}

function restorePaletteEditor(session: PaletteSession) {
  if (
    session.tabId === null ||
    activeTabId.value !== session.tabId ||
    editor === null
  ) {
    return null;
  }
  const view = editor.view;
  if (session.doc === null || view.state.doc !== session.doc) {
    return null;
  }
  view.focus();
  if (session.selection !== null) {
    const length = view.state.doc.length;
    const clamp = (position: number) =>
      Math.max(0, Math.min(length, Math.trunc(position)));
    const ranges = session.selection.ranges.map((range) =>
      EditorSelection.range(
        clamp(range.anchor),
        clamp(range.head ?? range.anchor),
      ),
    );
    if (ranges.length > 0) {
      const main = Math.max(
        0,
        Math.min(ranges.length - 1, session.selection.main),
      );
      view.dispatch({ selection: EditorSelection.create(ranges, main) });
    }
  }
  return view;
}

function commandContext(view: CommandContext["view"]): CommandContext {
  return {
    view,
    platform: platform.value,
    app: {
      chooseFolder: () => {
        void chooseFolder();
      },
      newFile: () => {
        void newFile();
      },
      saveCurrent: () => {
        const tab = currentMarkdown.value;
        if (tab !== null) {
          void saveTab(tab.id);
        }
      },
      toggleSidebar,
      toggleOutline,
      toggleComparison,
      toggleFocusMode: () => updateWritingPreference({ focusMode: !writingPreference.value.focusMode }),
      toggleTypewriterMode: () => updateWritingPreference({ typewriterMode: !writingPreference.value.typewriterMode }),
      editFrontmatter: openFrontmatter,
      exportHTML: () => exportCurrentDocument("html"),
      exportPDF: () => exportCurrentDocument("pdf"),
      copyRichText: () => exportCurrentDocument("rich"),
      pastePlainText,
      cleanupUnusedImages,
      setFormatToolbarVisible,
      setMode,
      toggleTheme,
      openSettings,
      checkForUpdates: runCheckForUpdates,
      closeActiveTab: () => {
        void closeActiveTab();
      },
      closeWorkspace: () => {
        void closeWorkspace();
      },
      collapseAllFolders,
      revealWorkspace: () => {
        void revealWorkspace();
      },
      reopenClosedTab: () => {
        void reopenClosedTab();
      },
      nextTab: () => {
        cycleTab(1);
      },
      previousTab: () => {
        cycleTab(-1);
      },
      openCommandPalette,
      openWorkspaceSearch: requestWorkspaceSearch,
    },
  };
}

async function runPaletteCommand(id: string) {
  const session = paletteSession.value;
  if (session === null) return;
  const command = getCommand(id, paletteMenuCommands.value);
  const isSnippetCommand =
    command !== undefined && command !== getCommand(id);
  const sourceWorkspace = workspace.value;
  closeCommandPalette();
  await nextTick();
  if (command === undefined) {
    return;
  }
  if (isSnippetCommand) {
    const current = workspace.value;
    if (
      current === null ||
      sourceWorkspace === null ||
      current.root !== sourceWorkspace.root ||
      current.generation !== sourceWorkspace.generation
    ) {
      return;
    }
  }
  if (!commandContextAllows(command)) {
    return;
  }
  if (command.scope === "file-tree") {
    return;
  }
  const view =
    command.scope === "editor" ? restorePaletteEditor(session) : null;
  if (command.scope === "editor" && view === null) {
    return;
  }
  const handled = command.run(commandContext(view));
  if (handled) {
    rememberRecentCommandId(command.id);
  }
}

async function openPaletteFile(path: string) {
  closeCommandPalette();
  await nextTick();
  if (workspace.value === null) return;
  await openWorkspaceFile(path, absoluteBaseName(path));
}

async function jumpToPaletteHeading(position: number) {
  const session = paletteSession.value;
  if (session === null) return;
  closeCommandPalette();
  await nextTick();
  if (
    session.tabId === null ||
    activeTabId.value !== session.tabId ||
    editor === null
  ) {
    return;
  }
  const view = editor.view;
  if (session.doc === null || view.state.doc !== session.doc) {
    return;
  }
  const at = Math.max(0, Math.min(view.state.doc.length, position));
  view.dispatch({
    selection: { anchor: at },
    effects: EditorView.scrollIntoView(at, { y: "start" }),
  });
  flashJumpLine(view, at);
  view.focus();
}

function documentDialogOpen(): boolean {
  return (
    referenceRenamePhase.value !== null ||
    frontmatterSession.value !== null ||
    tableDialogState.value !== null ||
    unusedImagesDialog.value !== null
  );
}

function handleEditTable(session: TableEditorSession | null) {
  if (session === null) {
    tableDialogOpenSequence += 1;
    pendingTableDialogTabId = null;
    tableDialogState.value = null;
    return;
  }
  const tab = currentMarkdown.value;
  if (
    tab === null ||
    editor?.view !== session.view ||
    isAppModalOpen() ||
    referenceRenamePhase.value !== null ||
    frontmatterSession.value !== null
  ) {
    session.dispose();
    return;
  }
  const request = ++tableDialogOpenSequence;
  const openResolved = () => {
    pendingTableDialogTabId = null;
    closePopovers({
      linkImage: true,
      slash: true,
      modeMenu: true,
      formatToolbar: true,
      outline: "focus-toggle",
      palette: true,
      find: "keep-focus",
    });
    tableDialogState.value = {
      id: nextTableDialogId++,
      tabId: tab.id,
      session,
    };
  };
  if (tableDialogComponent.value !== null) {
    openResolved();
    return;
  }
  pendingTableDialogTabId = tab.id;
  void import("./components/TableDialog.vue")
    .then((mod) => {
      tableDialogComponent.value = markRaw(mod.default);
      if (
        request !== tableDialogOpenSequence ||
        !session.valid ||
        currentMarkdown.value?.id !== tab.id ||
        editor?.view !== session.view ||
        isAnyModalBlocking({ includeDocumentDialog: true })
      ) {
        if (request === tableDialogOpenSequence) {
          pendingTableDialogTabId = null;
        }
        session.dispose();
        return;
      }
      openResolved();
    })
    .catch((cause) => {
      if (request === tableDialogOpenSequence) {
        pendingTableDialogTabId = null;
      }
      session.dispose();
      showNotice(`无法打开编辑表格：${errorText(cause)}`, "danger");
    });
}

function restoreTableEditorFocus(tabId: number, view: EditorView) {
  void nextTick(() => {
    if (
      currentMarkdown.value?.id === tabId &&
      editor?.view === view &&
      !isAnyModalBlocking({ includeDocumentDialog: true }) &&
      paletteSession.value === null
    ) {
      view.focus();
    }
  });
}

function cancelTableDialog() {
  const current = tableDialogState.value;
  if (current === null) return;
  tableDialogState.value = null;
  current.session.cancel();
  restoreTableEditorFocus(current.tabId, current.session.view);
}

function editTableSource() {
  const current = tableDialogState.value;
  if (current === null) return;
  tableDialogState.value = null;
  current.session.editSource();
  restoreTableEditorFocus(current.tabId, current.session.view);
}

function applyTableDialog(draft: MarkdownTable) {
  const current = tableDialogState.value;
  if (current === null) return;
  tableDialogState.value = null;
  current.session.apply(draft);
  restoreTableEditorFocus(current.tabId, current.session.view);
}

async function newFile() {
  if (!workspace.value) {
    return;
  }
  if (searchOpen.value) {
    closeWorkspaceSearch();
    await nextTick();
  }
  if (!sidebarShown.value) {
    if (isWide.value) {
      sidebarOpen.value = true;
    } else {
      overlaySidebar.value = true;
    }
  }
  await nextTick();
  const dir =
    currentMarkdown.value?.kind === "workspace"
      ? relativeParent(currentMarkdown.value.path)
      : ".";
  await sidebar.value?.startCreate("create-file", dir);
}

function handleEntryRenaming(
  oldPath: string,
  newPath: string,
  _isDir: boolean,
) {
  recentSelfRename = { oldPath, newPath, at: Date.now() };
}

function handleEntryRenameFailed(oldPath: string) {
  if (recentSelfRename?.oldPath === oldPath) {
    recentSelfRename = null;
  }
}

async function reconcileRenamedTabs(
  renamed: RenameTabPathsResult,
  owner: { root: string; generation: number },
) {
  const closedSet = new Set(renamed.closedTabIds);
  if (renamed.closedTabIds.length > 0) {
    await closeTabsById(renamed.closedTabIds, { record: false });
    if (!isCurrentWorkspace(owner.root, owner.generation)) {
      return;
    }
  }
  for (const { target, wasActive } of renamed.demotedPreviewTargets) {
    if (closedSet.has(target.id) || renamed.promotedMarkdownIds.has(target.id)) {
      continue;
    }
    if (wasActive && activeTabId.value === target.id) {
      clearEditor();
      activatePreviewTab(target, false);
    }
    void refreshPreviewTabFromDisk(target.id, owner, {
      reloadOnFound: true,
      markMissingIfAbsent: true,
    });
  }
  for (const { target, replacedActive } of renamed.mergedPreviewTargets) {
    if (closedSet.has(target.id)) {
      continue;
    }
    if (replacedActive && activeTabId.value === target.id) {
      clearEditor();
      activatePreviewTab(target, false);
    }
    void refreshPreviewTabFromDisk(target.id, owner, {
      reloadOnFound: true,
      markMissingIfAbsent: true,
    });
  }
  for (const tabId of renamed.promotedMarkdownIds) {
    if (!closedSet.has(tabId)) {
      void promotePreviewTabToMarkdown(tabId, owner, false);
    }
  }
  for (const { target, replacedActive } of renamed.mergedMarkdownTargets) {
    if (closedSet.has(target.id)) {
      continue;
    }
    if (replacedActive && activeTabId.value === target.id) {
      void mountActive(false);
    }
    if (target.kind === "workspace") {
      void handleExternalModification(target.id);
    }
  }
  for (const tabId of renamed.remappedPreviewIds) {
    if (!closedSet.has(tabId) && !renamed.promotedMarkdownIds.has(tabId)) {
      void refreshPreviewTabFromDisk(tabId, owner, {
        reloadOnFound: false,
        markMissingIfAbsent: false,
      });
    }
  }
}

async function handleEntryRenamed(
  oldPath: string,
  newPath: string,
  isDir: boolean,
) {
  if (recentSelfRename?.oldPath === oldPath) {
    recentSelfRename.newPath = newPath;
    recentSelfRename.at = Date.now();
  }
  const owner = currentWorkspaceContext();
  const renamed = renameTabPaths(oldPath, newPath, isDir);
  if (owner !== null) await reconcileRenamedTabs(renamed, owner);
  if (owner !== null && isCurrentWorkspace(owner.root, owner.generation)) {
    schedulePersistTabs();
  }
}

async function renameWithDocumentReferences(oldPath: string, name: string, isDir: boolean): Promise<string> {
  const owner = workspace.value;
  if (!owner || referenceRenamePhase.value !== null || isAppModalOpen() || editorComposing.value) throw new Error("请先结束当前操作后重试重命名。");
  const slash = oldPath.lastIndexOf("/");
  const newPath = oldPath.slice(0, slash + 1) + name;
  let releaseBarrier!: () => void;
  referenceRenameBarrier = new Promise<void>((resolve) => { releaseBarrier = resolve; });
  referenceRenamePhase.value = "preparing";
  editor?.setReadOnly(true);
  for (const tab of tabs.value) {
    clearTabSaveTimer(tab.id);
    if (tab.kind === "workspace") externalReadSequence.set(tab.id, (externalReadSequence.get(tab.id) ?? 0) + 1);
  }
  let executionStarted = false;
  let executionCompleted = false;
  const currentOwner = () => workspace.value?.root === owner.root && workspace.value?.generation === owner.generation;
  try {
    await waitForSaveQueue();
    if (!currentOwner()) throw new Error("工作区已变化，请重试。");
    const snapshot = await readReferenceSnapshot(owner.generation);
    if (!currentOwner()) throw new Error("工作区已变化，请重试。");
    const opened = tabs.value.filter((tab): tab is DocumentTabModel => tab.kind === "workspace");
    for (const tab of opened) {
      const disk = snapshot.files.find((file) => file.path === tab.path);
      if (!disk || normalizeLineEndings(disk.content) !== tab.originalText) {
        markExternalState(tab, disk ? "modified" : "deleted");
        clearTabSaveTimer(tab.id);
      }
      if (!disk || normalizeLineEndings(disk.content) !== tab.originalText || tab.externalState !== "none" || tab.saveError || tab.mixedLineEndings || tab.restored) {
        throw new Error(`请先处理“${tab.name}”的外部修改、恢复或保存问题后再重命名。`);
      }
    }
    const captured = opened.map((tab) => ({ tab, path: tab.path, text: tab.text, original: tab.originalText, revision: tab.revision }));
    const leavingMarkdownSet = new Set(
      opened.filter((tab) => {
        const mapped = remapTabPath(tab.path, oldPath, newPath, isDir);
        return mapped !== null && !isVisibleMarkdownWorkspacePath(mapped);
      }),
    );
    const dirtyLeavingMarkdown = [...leavingMarkdownSet].filter((tab) => isDirty(tab));
    if (dirtyLeavingMarkdown.length > 0) {
      referenceRenamePhase.value = "confirming";
      const choice = await askDialog({
        title: "放弃未保存的更改并重命名？",
        message: `将“${oldPath}”重命名为“${name}”后，以下未保存的更改将被丢弃。`,
        details: dirtyLeavingMarkdown.map((tab) => tab.path),
        actions: [
          { value: "cancel", label: "取消", autofocus: true },
          { value: "discard", label: "放弃更改并重命名", primary: true, danger: true },
        ],
      });
      if (choice !== "discard") throw new RenameCanceledError();
    }
    const plans = planLinkReferenceUpdates(snapshot.files, oldPath, newPath, isDir);
    const remainingOpened = opened.filter((tab) => !leavingMarkdownSet.has(tab));
    const overlays = planLinkReferenceUpdates(remainingOpened.map((tab) => ({ path: tab.path, content: tab.text })), oldPath, newPath, isDir);
    const changed = plans.filter((plan) => plan.edits.length);
    const changedFiles = new Set([...changed.map((plan) => plan.path), ...overlays.filter((plan) => plan.edits.length).map((plan) => plan.path)]);
    if (changedFiles.size) {
      referenceRenamePhase.value = "confirming";
      const answer = await askDialog({ title: "重命名并更新引用", message: `将“${oldPath}”重命名为“${name}”，并更新 ${changedFiles.size} 个 Markdown 文件中的引用。未保存的编辑会保留。`, details: [...changedFiles], actions: [{ value: "cancel", label: "取消", autofocus: true }, { value: "rename", label: "重命名并更新", primary: true }] });
      if (answer !== "rename") throw new RenameCanceledError();
    }
    if (!currentOwner() || captured.some(({ tab, path, text, original, revision }) => !tabs.value.includes(tab) || tab.path !== path || tab.text !== text || tab.originalText !== original || tab.revision !== revision)) throw new Error("文档已变化，请重试重命名。");
    referenceRenamePhase.value = "writing";
    recentSelfRename = { oldPath, newPath, at: Date.now() };
    executionStarted = true;
    const result = await renameEntryWithReferences({ source: oldPath, name, generation: owner.generation, documents: snapshot.files, updates: changed.map((plan) => ({ path: plan.path, content: plan.updatedContent })) });
    executionCompleted = true;
    if (!currentOwner()) throw new Error("重命名已完成，但工作区已变化；请重新打开文件夹。");
    const unexpected = new Set(tabs.value.filter((tab): tab is DocumentTabModel => tab.kind === "workspace").filter((tab) => {
      const before = captured.find((item) => item.tab === tab);
      return !before || tab.path !== before.path || tab.text !== before.text ||
        tab.originalText !== before.original || tab.revision !== before.revision ||
        (tab.id === activeTabId.value && editor !== null && editor.view.state.doc.toString() !== before.text);
    }));
    let renamed!: RenameTabPathsResult;
    applyingExternal = true;
    try {
      for (const tab of dirtyLeavingMarkdown) {
        if (!tabs.value.includes(tab) || tab.kind !== "workspace" || unexpected.has(tab)) continue;
        tab.text = tab.originalText;
        tab.savePhase = "saved";
        clearTabSaveTimer(tab.id);
        forgetRecoveryForTab(tab);
      }
      renamed = renameTabPaths(oldPath, result.path, isDir);
      for (const { tab, path } of captured) {
        if (!tabs.value.includes(tab) || tab.kind !== "workspace" || unexpected.has(tab) || renamed.closedTabIds.includes(tab.id)) continue;
        const overlay = overlays.find((plan) => plan.path === path);
        const baseline = plans.find((plan) => plan.path === path);
        if (baseline) tab.originalText = normalizeLineEndings(baseline.updatedContent);
        if (overlay?.edits.length) {
          tab.text = overlay.updatedContent;
          if (largeDocumentDirtyTabId === tab.id) {
            clearLargeDocumentTimer();
            largeDocumentDirtyTabId = null;
          }
          const nextAssessment = updateTabLargeDocumentAssessment(tab);
          const nextForced = nextAssessment.tier === "force-source";
          if (tab.id === activeTabId.value && editor) {
            if (nextForced && !mountedEditorForceSource) {
              applyActiveEditorMode("source");
            }
            editor.view.dispatch({ changes: overlay.edits.map((edit) => ({ from: edit.from, to: edit.to, insert: edit.after })), annotations: isolateHistory.of("full"), userEvent: "input.references" });
            if (!nextForced && mountedEditorForceSource) {
              applyActiveEditorMode(effectiveEditorMode.value);
            }
          } else {
            const next = referenceUpdatedSnapshot(tab.snapshot, overlay);
            tab.snapshot = next ? markRaw(next) : null;
          }
        }
        tab.savePhase = isDirty(tab) ? "editing" : "saved";
        if (!isDirty(tab)) forgetRecoveryForTab(tab);
      }
      for (const tab of unexpected) {
        if (tab.kind !== "workspace") continue;
        markExternalState(tab, tab.externalState === "deleted" ? "deleted" : "modified");
        clearTabSaveTimer(tab.id);
        tab.savePhase = "paused";
      }
    } finally { applyingExternal = false; }
    await reconcileRenamedTabs(renamed, owner);
    if (currentOwner()) schedulePersistTabs();
    if (unexpected.size) showNotice("已重命名。部分文档在操作期间发生变化，已保留当前编辑并暂停自动保存，请核对外部修改。", "danger");
    else showNotice(`已重命名并更新 ${changedFiles.size} 个文件的引用`, "success");
    return result.path;
  } catch (cause) {
    if (currentOwner() && (executionCompleted || executionStarted && errorText(cause).includes("重命名或引用更新失败："))) {
      for (const tab of tabs.value) if (tab.kind === "workspace") { markExternalState(tab, "modified"); clearTabSaveTimer(tab.id); tab.savePhase = "paused"; }
    }
    throw cause;
  } finally {
    referenceRenamePhase.value = null;
    editor?.setReadOnly(false);
    referenceRenameBarrier = null;
    releaseBarrier();
    rescheduleDirtyTabs();
    void refreshLinkCompletionFiles();
    const events = referenceRenameEvents.splice(0);
    if (currentOwner() && events.length) void handleWatchEvents(events);
    if (pendingOpenSignal) { pendingOpenSignal = false; void receiveOpenedFiles(); }
  }
}

const TRASH_COUNT_ENTRY_LIMIT = 1000;

async function requestTrash(entry: TreeNode) {
  if (!workspace.value) {
    return;
  }
  const { root, generation } = workspace.value;
  const isCurrent = () =>
    workspace.value?.root === root && workspace.value?.generation === generation;
  if (entry.isDir) {
    let count: number | null = null;
    try {
      count = await countFiles(entry.path, generation);
    } catch {
      count = null;
    }
    if (!isCurrent()) {
      return;
    }
    const choice = await askDialog({
      title: "移到废纸篓？",
      message:
        count === null
          ? `文件夹“${entry.name}”及其中的内容会被移到废纸篓。`
          : `文件夹“${entry.name}”及其中的 ${count} 个文件会被移到废纸篓。`,
      actions: [
        { label: "取消", value: "cancel", autofocus: true },
        {
          label: trashLabel(platform.value),
          value: "trash",
          primary: true,
          danger: true,
        },
      ],
    });
    if (choice !== "trash" || !isCurrent()) {
      return;
    }
  }
  if (!isCurrent()) {
    return;
  }
  try {
    await trashEntry(entry.path, generation);
  } catch (error) {
    if (isCurrent()) {
      showNotice(`移到废纸篓失败：${errorText(error)}`, "danger");
    }
    return;
  }
  if (!isCurrent()) {
    return;
  }
  await sidebar.value?.removePath(entry.path);
  if (!isCurrent()) {
    return;
  }
  const affected = tabs.value.filter(
    (tab): tab is DocumentTabModel =>
      isDocumentTab(tab) &&
      tab.kind !== "single" &&
      (tab.path === entry.path ||
        (entry.isDir && tab.path.startsWith(`${entry.path}/`))),
  );
  const previewIds = affected
    .filter((tab) => tab.kind === "preview")
    .map((tab) => tab.id);
  for (const tab of affected) {
    if (tab.kind === "workspace") {
      markExternalState(tab, "deleted");
      clearTabSaveTimer(tab.id);
    }
  }
  if (previewIds.length > 0) {
    await closeTabsById(previewIds, { record: false });
  }
  if (isCurrent()) {
    schedulePersistTabs();
  }
}

async function countFiles(
  rootDirPath: string,
  generation: number,
): Promise<number | null> {
  let fileCount = 0;
  let scannedEntries = 0;
  const pendingDirs = [rootDirPath];
  while (pendingDirs.length > 0) {
    if (workspace.value?.generation !== generation) {
      return null;
    }
    const currentDir = pendingDirs.pop()!;
    const listing = await listDirectory(currentDir);
    if (workspace.value?.generation !== generation) {
      return null;
    }
    scannedEntries += listing.entries.length;
    if (scannedEntries > TRASH_COUNT_ENTRY_LIMIT) {
      return null;
    }
    for (const item of listing.entries) {
      if (item.isDir) {
        pendingDirs.push(item.path);
      } else {
        fileCount += 1;
        if (fileCount > TRASH_COUNT_ENTRY_LIMIT) {
          return null;
        }
      }
    }
  }
  return fileCount;
}

async function handleEntryCreated(path: string, isDir: boolean) {
  if (isDir) {
    return;
  }
  await openWorkspaceFile(path, absoluteBaseName(path));
}

function storedTabsPayload(): {
  tabs: StoredTab[];
  active: string;
  recentFiles: string[];
} {
  const workspaceTabs = tabs.value.filter(
    (tab): tab is DocumentTabModel =>
      isDocumentTab(tab) &&
      (tab.kind === "workspace" || tab.kind === "preview"),
  );
  const activePath =
    lastWorkspaceActivePath !== null &&
    workspaceTabs.some((tab) => tab.path === lastWorkspaceActivePath)
      ? lastWorkspaceActivePath
      : workspaceTabs[0]?.path ?? "";
  const stored: StoredTab[] = workspaceTabs.map((tab) => {
    if (tab.kind === "preview") {
      return { kind: "preview", path: tab.path, size: tab.previewSize ?? 0 };
    }
    const snapshot =
      tab.id === activeTabId.value && editor !== null
        ? editor.getLayoutSnapshot()
        : tab.snapshot;
    const clean = tab.text === tab.originalText;
    return {
      kind: "markdown",
      path: tab.path,
      selection: clean ? snapshot?.selection ?? undefined : undefined,
      scrollTopLine: snapshot?.scrollTopLine ?? undefined,
      scrollTopOffset: snapshot?.scrollTopOffset ?? undefined,
    };
  });
  return {
    tabs: stored,
    active: activePath,
    recentFiles: recentFilesForRoot(workspace.value?.root ?? ""),
  };
}

function cancelPersistTimer() {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

async function persistTabsNow(): Promise<void> {
  cancelPersistTimer();
  if (restoringTabs) {
    return;
  }
  const current = workspace.value;
  if (current === null) {
    return;
  }
  const payload = storedTabsPayload();
  try {
    await saveTabsForRoot(
      current.root,
      payload.tabs,
      payload.active,
      payload.recentFiles,
    );
  } catch {}
}

function schedulePersistTabs() {
  if (restoringTabs) {
    return;
  }
  cancelPersistTimer();
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistTabsNow();
  }, PERSIST_TABS_DELAY_MS);
}

async function openTabMenu(id: number, x: number, y: number) {
  const tab = findTab(id);
  if (tab === null) {
    return;
  }
  const index = tabs.value.findIndex((item) => item.id === id);
  const items = buildContextMenu({
    target: "tab",
    platform: platform.value,
    isMarkdown: tab.kind !== "preview",
    isSettings: tab.kind === "settings",
    inWorkspace: tab.kind === "workspace" || tab.kind === "preview",
    hasOtherTabs: tabs.value.length > 1,
    hasTabsRight: index !== -1 && index < tabs.value.length - 1,
    canReopen: closedTabs.value.length > 0,
  });
  let choice = "";
  try {
    choice = await popupNativeMenu({
      x: Math.round(x),
      y: Math.round(y),
      items,
    });
  } catch (error) {
    showNotice(`菜单打开失败：${errorText(error)}`, "danger");
    return;
  }
  if (choice === "") {
    return;
  }
  const currentTab = findTab(id);
  if (currentTab === null) {
    return;
  }
  const documentTab = isDocumentTab(currentTab) ? currentTab : null;
  if (
    documentTab === null &&
    (choice === "reveal-in-tree" ||
      choice === "reveal" ||
      choice === "copy-path" ||
      choice === "copy-relative-path")
  ) {
    return;
  }
  switch (choice) {
    case "close-tab":
      await closeTab(id);
      break;
    case "close-other-tabs":
      await closeOtherTabs(id);
      break;
    case "close-tabs-right":
      await closeTabsRight(id);
      break;
    case "close-all-tabs":
      await closeAllTabs();
      break;
    case "reopen-tab":
      await reopenClosedTab();
      break;
    case "reveal-in-tree":
      await activateTab(id);
      if (!sidebarShown.value) {
        if (isWide.value) {
          sidebarOpen.value = true;
        } else {
          overlaySidebar.value = true;
        }
      }
      await nextTick();
      if (documentTab !== null && documentTab.kind !== "single") {
        await sidebar.value?.reveal(documentTab.path);
      }
      break;
    case "reveal":
      try {
        if (documentTab !== null && documentTab.kind === "single") {
          await revealSingleFile(documentTab.path);
        } else if (documentTab !== null && workspace.value !== null) {
          await revealEntry(documentTab.path, workspace.value.generation);
        }
      } catch (error) {
        showNotice(`无法显示：${errorText(error)}`, "danger");
      }
      break;
    case "copy-path": {
      const absolute =
        documentTab !== null && documentTab.kind === "single"
          ? documentTab.path
          : workspaceAbsolutePath(
              workspace.value?.root ?? "",
              documentTab?.path ?? "",
            );
      if (!(await copyText(absolute))) {
        showNotice("复制失败", "danger");
      }
      break;
    }
    case "copy-relative-path":
      if (documentTab !== null && documentTab.kind !== "single") {
        if (!(await copyText(documentTab.path))) {
          showNotice("复制失败", "danger");
        }
      }
      break;
  }
}

watch(platform, pushNativeSettingsShortcut, { immediate: true });
watch(platform, syncWritingEditorAndKeybindings);
watch([platform, shortcutRevision, shortcutRecording], () => {
  if (shortcutRecording.value) {
    void setEditAccelerators("", "").catch(() => {});
    void setPastePlainAccelerator("").catch(() => {});
    return;
  }
  const undo = getCommand("edit.undo")!;
  const redo = getCommand("edit.redo")!;
  const pastePlain = getCommand("edit.paste-plain")!;
  void setEditAccelerators(
    nativeAccelerator(undo, platform.value) ?? "",
    nativeAccelerator(redo, platform.value) ?? "",
  ).catch(() => {});
  void setPastePlainAccelerator(
    nativeAccelerator(pastePlain, platform.value) ?? "",
  ).catch(() => {});
});

onMounted(async () => {
  settings.mount();
  syncWritingEditorAndKeybindings();
  tabSaving.mount();
  window.addEventListener("resize", handleResize);
  window.addEventListener("dragover", preventWindowDragNavigation);
  window.addEventListener("drop", preventWindowDragNavigation);
  document.addEventListener(
    "compositionstart",
    handleLinkImageCompositionStart,
    true,
  );
  document.addEventListener(
    "compositionend",
    handleLinkImageCompositionEnd,
    true,
  );
  shortcuts.mount();
  popovers.mount();
  window.addEventListener("nicole:edit-command", handleEditCommand);
  window.addEventListener("nicole:run-command", handleRunCommand);
  offOpenFile = onOpenFile(() => {
    if (!appReady) {
      pendingOpenSignal = true;
      return;
    }
    void receiveOpenedFiles();
  });
  offFileDrop = onWindowFileDrop((drop) => {
    if (isAnyModalBlocking({ includeDocumentDialog: true })) return;
    imageInsertion.handleDrop(drop);
    void handleFolderDrop(drop);
  });
  offSaveBeforeClose = onSaveBeforeClose(async (token) => {
    openingGuard.dispose();
    const started = Date.now();
    cancelOpenDialog();
    writeAllRecoveryCopies();
    await nextTick();
    const saved = await saveAllTabs();
    await settings.flushWriting();
    await settings.flushPendingWrites();
    await persistTabsNow();
    const remaining = Math.max(
      0,
      Math.min(
        1000,
        RECOVERY_OPERATION_TIMEOUT_MS - (Date.now() - started) - 100,
      ),
    );
    await waitForRecoveryOperations(remaining);
    try {
      await finishClose(token, saved);
    } catch {}
  });

  void (async () => {
    try {
      appInfo.value = await getAppInfo();
    } catch {
      appInfo.value = null;
    }
    await loadSettings();
    try {
      interruptedOpening = await takeInterruptedOpening();
    } catch {
      interruptedOpening = null;
    }
    await restoreLastWorkspace();
    await maybeShowRecoveryDialog();
    appReady = true;
    if (pendingOpenSignal) {
      pendingOpenSignal = false;
    }
    await receiveOpenedFiles();
  })();
});

onBeforeUnmount(() => {
  openingGuard.dispose();
  abortDocumentExport();
  if (statisticsTimer !== null) clearTimeout(statisticsTimer);
  clearLargeDocumentTimer();
  settings.dispose();
  setCommandKeybindings({});
  shortcuts.dispose();
  popovers.dispose();
  navigation.dispose();
  window.removeEventListener("resize", handleResize);
  window.removeEventListener("dragover", preventWindowDragNavigation);
  window.removeEventListener("drop", preventWindowDragNavigation);
  document.removeEventListener(
    "compositionstart",
    handleLinkImageCompositionStart,
    true,
  );
  document.removeEventListener(
    "compositionend",
    handleLinkImageCompositionEnd,
    true,
  );
  linkImageComposingElement = null;
  window.removeEventListener("nicole:edit-command", handleEditCommand);
  window.removeEventListener("nicole:run-command", handleRunCommand);
  offOpenFile?.();
  offOpenFile = null;
  offFileDrop?.();
  offFileDrop = null;
  offSaveBeforeClose?.();
  offSaveBeforeClose = null;
  closeWorkspaceSearch({ restoreFocus: false });
  stopWatch();
  cancelPersistTimer();
  writeAllRecoveryCopies();
  tabSaving.dispose();
  stopAllRecoveryTimers();
  if (noticeTimer !== null) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  clearSidebarMotion();
  clearOutlineMotion();
  void saveAllTabs();
  void persistTabsNow();
  clearSnippetCommands();
  clearEditor();
});

defineExpose({
  chooseFolder,
  closeWorkspace,
  openWorkspaceFile,
  openSingleFile,
  openCommandPalette,
});
</script>

<template>
  <div
    class="relative flex h-full min-h-0 overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]"
    :data-has-background="backgroundImageUrl ? 'true' : undefined"
    :style="{ '--sidebar-width': `${sidebarWidth}px` }"
    @dragenter="handleDragEnter"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDomDrop"
  >
    <div
      v-if="backgroundStyle"
      class="pointer-events-none absolute inset-0"
      aria-hidden="true"
      data-app-background
      :style="backgroundStyle"
    ></div>
    <AppSidebar
      v-if="(sidebarShown || sidebarLeaving) && workspace"
      ref="sidebar"
      :width="sidebarWidth"
      :mode="sidebarRenderMode"
      :entering="sidebarEntering"
      :leaving="sidebarLeaving"
      :platform="platform"
      :root-name="rootName"
      :root-path="workspace.root"
      :generation="workspace.generation"
      :rename-with-references="renameWithDocumentReferences"
      :selected-path="selectedTreePath"
      :initial-expanded="expandedForRoot"
      :is-dark="isDark"
      :settings-active="currentSettings !== null"
      :search-active="searchOpen"
      :search-auto-focus="canAutoFocusWorkspaceSearch"
      :show-all-files="showAllFiles"
      :hide-markdown-extension="effectiveHideMarkdownExtension"
      @motion-done="clearSidebarMotion"
      @hide-sidebar="toggleSidebar"
      @open-folder="chooseFolder"
      @toggle-theme="toggleTheme"
      @search-all="requestWorkspaceSearch"
      @close-search="closeWorkspaceSearch"
      @open-search-result="openSearchResult"
      @width-change="updateSidebarWidth"
      @width-commit="commitSidebarWidth"
      @reset-width="resetSidebarWidth"
      @open-entry="openTreeEntry"
      @entry-created="handleEntryCreated"
      @entry-renaming="handleEntryRenaming"
      @entry-rename-failed="handleEntryRenameFailed"
      @entry-renamed="handleEntryRenamed"
      @trash-request="requestTrash"
      @expanded-change="handleExpandedChange"
      @run-command="runChromeCommand"
      @status="(message) => showNotice(message, 'danger')"
    />

    <div
      class="relative flex min-w-0 flex-1 flex-col"
      @pointerdown.capture="handleMainContentPointerDown"
    >
      <TopBar
        ref="topBar"
        :tabs="topBarTabs"
        :active-tab-id="activeTabId"
        :mode="effectiveEditorMode"
        :force-source="isForceSource"
        :platform="platform"
        :compact="isCompactTopBar"
        :sidebar-shown="sidebarShown"
        :show-sidebar-toggle="showSidebarToggle"
        :show-open-folder="!hasWorkspace && tabs.length > 0"
        :show-mode="tabs.length > 0 && currentSettings === null"
        :show-outline="!startState && currentSettings === null"
        :outline-enabled="isMarkdownOpen"
        :outline-on="outlineDisplayed"
        :comparison-available="isMarkdownOpen"
        :comparison-on="comparisonDisplayed"
        @close-tab="closeTab"
        @activate-tab="activateTab"
        @tab-menu="openTabMenu"
        @set-mode="setMode"
        @toggle-sidebar="toggleSidebar"
        @toggle-outline="toggleOutline"
        @open-folder="chooseFolder"
        @mode-menu-will-open="handleModeMenuWillOpen"
        @reorder-tab="reorderOpenTab"
        @toggle-comparison="runChromeCommand('nav.toggle-comparison')"
      />

      <div class="relative flex min-h-0 flex-1 max-[759px]:flex-col">
        <main class="flex min-h-0 min-w-0 flex-1 flex-col">
          <FormatToolbar
            v-if="formatToolbarVisible && isMarkdownOpen"
            ref="formatToolbar"
            :class="{ 'motion-enter-fade': formatToolbarEntering }"
            :data-entering="formatToolbarEntering ? '' : undefined"
            :platform="platform"
            :active="formatToolbarState"
            :disabled="editorComposing"
            @animationend.self="formatToolbarEntering = false"
            @run="runToolbarCommand"
            @menus-will-open="handleFormatToolbarMenuWillOpen"
            @focus-editor="editor?.focus()"
          />
          <AppBanner
            v-if="banner"
            :banner="banner"
            @action="handleBannerAction"
          />
          <div class="relative isolate min-h-0 flex-1" data-editor-host>
            <EmptyState
              v-if="startState"
              ref="emptyState"
              :recent-folders="recentFolders"
              :missing-folders="missingRecent"
              :missing-last-folder="missingLastFolder"
              :home-dir="homeDir"
              :platform="platform"
              :drop-active="dropActive"
              @open-folder="chooseFolder"
              @open-recent="openRecentFolder"
              @remove-recent="removeRecent"
            />
            <NoFilePlaceholder
              v-else-if="noFileState"
              :platform="platform"
              @new-file="newFile"
              @quick-open="openCommandPalette('file')"
            />
            <FilePreview
              v-else-if="currentPreview"
              :key="currentPreview.id"
              ref="filePreviewRef"
              :tab-id="currentPreview.id"
              :path="currentPreview.path"
              :name="currentPreview.name"
              :size="currentPreview.previewSize ?? 0"
              :folder="currentPreview.previewFolder ?? ''"
              :generation="currentPreview.generation"
              :revision="currentPreview.revision"
              :preview-kind="currentPreviewKind"
              :open-policy="currentPreview.previewOpenPolicy"
              :missing="currentPreview.previewMissing === true"
              :platform="platform"
              :image-src="currentPreviewImageSrc"
              :image-backdrop="imageBackdrop"
              :word-wrap="previewWordWrap"
              @update:image-backdrop="imageBackdrop = $event"
              @update:word-wrap="previewWordWrap = $event"
              @open-default="openPreviewDefault"
              @reveal="revealPreview"
              @notice="showNotice"
              @meta-update="handlePreviewMetaUpdate"
              @settled="handlePreviewSettled"
            />
            <SettingsView
              v-else-if="currentSettings"
              ref="settingsView"
              :auto-focus="canAutoFocusSettings"
              :platform="platform"
              :version="appInfo?.version ?? null"
              :theme="theme"
              :code-theme="codeTheme"
              :background="background"
              :background-busy="backgroundBusy"
              :active-category="settingsCategory"
              :ui-font="uiFont"
              :reading-font="readingFont"
              :code-font="codeFont"
              :show-all-files="showAllFiles"
              :hide-markdown-extension="hideMarkdownExtension"
              :format-toolbar-visible="formatToolbarVisible"
              :slash-enabled="slashEnabled"
              :writing-preferences="writingPreference"
              @update:writing-preferences="updateWritingPreference"
              @update:theme="chooseTheme"
              @update:code-theme="chooseCodeTheme"
              @update:active-category="settingsCategory = $event"
              @pick-background="pickBackgroundImage"
              @clear-background="clearBackgroundImage"
              @update:background="updateBackgroundDisplay"
              @update:font="setFontPreference"
              @update:show-all-files="setShowAllFilesPreference"
              @update:hide-markdown-extension="
                setHideMarkdownExtensionPreference
              "
              @update:format-toolbar-visible="setFormatToolbarVisible"
              @update:slash-enabled="setSlashEnabledPreference"
              @check-for-updates="runCheckForUpdates"
              @shortcut-recording-change="shortcutRecording = $event"
            />
            <div
              ref="editorHost"
              v-show="isMarkdownOpen"
              class="h-full"
              aria-label="Markdown 编辑器"
              data-nicole-reading
            ></div>
            <FindReplacePanel
              v-if="findController"
              :controller="findController"
              :platform="platform"
              @opened="handleFindOpened"
              @open-palette="openCommandPalette"
            />
          </div>
        </main>
        <ComparisonPane
          v-if="comparisonDisplayed && comparisonDocument"
          :class="{ 'motion-enter-fade': comparisonEntering }"
          :data-entering="comparisonEntering ? '' : undefined"
          :documents="comparisonDocuments"
          :selected-id="comparisonDocument.id"
          :resolve-image="resolveComparisonImage"
          :editor-view="activeEditorView"
          :active-document-id="currentMarkdown?.id"
          :cjk-typography="writingPreference.cjkTypography"
          @animationend.self="comparisonEntering = false"
          @select="comparisonTabId = $event"
          @close="closeComparison"
          @open-link="openComparisonLink"
        />
        <aside
          v-if="(outlineDisplayed || outlineLeaving) && activeEditorView && currentMarkdown"
          id="outline-panel"
          ref="outlineAside"
          :data-outline-panel="outlineLeaving ? undefined : ''"
          :data-placement="outlinePanelFixed ? 'fixed' : 'floating'"
          :data-entering="outlineEntering ? '' : undefined"
          :data-leaving="outlineLeaving ? '' : undefined"
          :inert="outlineLeaving"
          :aria-hidden="outlineLeaving ? 'true' : undefined"
          :style="{ width: `${OUTLINE_PANEL_WIDTH}px` }"
          tabindex="-1"
          role="navigation"
          aria-label="大纲"
          class="focus-ring flex min-h-0 flex-col overflow-hidden"
          :class="[
            outlineLeaving ? 'pointer-events-none' : '',
            outlinePanelFixed
              ? 'h-full shrink-0 border-l border-[var(--border-subtle)] bg-[var(--nicole-editor-bg)]'
              : [
                  'surface-popover absolute right-2 z-[var(--z-popover)]',
                  outlinePhase === 'entering-floating'
                    ? 'motion-enter-popover'
                    : outlinePhase === 'leaving-floating'
                      ? 'motion-leave-popover'
                      : '',
                  formatToolbarVisible
                    ? 'top-[44px] max-h-[calc(100%-3.25rem)]'
                    : 'top-2 max-h-[calc(100%-1rem)]',
                ],
          ]"
          @animationend.self="!outlinePanelFixed && clearOutlineMotion()"
        >
          <div
            data-outline-content
            class="flex min-h-0 flex-1 flex-col overflow-hidden"
            :class="
              outlinePanelFixed && outlinePhase === 'entering-fixed'
                ? 'motion-enter-outline-fixed'
                : ''
            "
            @animationend.self="
              outlinePanelFixed &&
                outlinePhase === 'entering-fixed' &&
                clearOutlineMotion()
            "
          >
            <h2
              class="m-0 shrink-0 px-4 pb-2 pt-3 text-[12px] font-semibold text-[var(--text-primary)]"
            >
              大纲
            </h2>
            <Outline
              :key="outlinePanelKey"
              ref="outlinePanel"
              :view="activeEditorView"
              :text="currentMarkdown.text"
              :fixed="outlineWide"
              embedded
              @navigate="handleOutlineNavigate"
            />
          </div>
        </aside>
      </div>

      <StatusBar
        :statistics="isMarkdownOpen ? statistics : null"
        :save-status="saveStatus"
        :notice="notice?.text ?? null"
        :notice-tone="notice?.tone"
        :notice-detail="notice?.detail"
        :show-theme-toggle="!sidebarShown"
        :is-dark="isDark"
        :platform="platform"
        :settings-active="currentSettings !== null"
        @toggle-theme="toggleTheme"
        @open-settings="openSettings"
      />
    </div>

    <SlashMenu
      v-if="slashState"
      :state="slashState"
      @select="executeSlashCommand"
      @highlight="highlightSlashCommand"
    />

    <CommandPalette
      v-if="paletteSession"
      ref="palette"
      :mode="paletteSession.mode"
      :platform="platform"
      :commands="paletteMenuCommands"
      :commands-loading="workspaceSnippetCommandsLoading"
      :workspace-open="hasWorkspace"
      :recent-files="paletteSession.recentFiles"
      :recent-command-ids="paletteSession.recentCommandIds"
      :headings="paletteSession.headings"
      :headings-truncated="paletteSession.headingsTruncated"
      :has-markdown="isMarkdownOpen"
      :load-files="listFiles"
      @close="closeCommandPalette"
      @mode-change="handlePaletteModeChange"
      @run-command="runPaletteCommand"
      @open-file="openPaletteFile"
      @jump-heading="jumpToPaletteHeading"
    />

    <LinkImageEditor
      v-if="linkImageEditor"
      ref="linkImageEditorPanel"
      :key="linkImageEditor.id"
      :session="linkImageEditor.session"
      :initial-fields="linkImageEditor.initialFields"
      :platform="platform"
      :is-revealable-path="isLinkImageRevealable"
      @cancel="closeLinkImageEditor()"
      @complete="completeLinkImage"
      @remove="removeLinkImage"
      @reveal="revealLinkImage"
      @open="openLinkImage"
      @fields-change="handleLinkImageFieldsChange"
    />

    <RecoveryDialog
      v-if="recoveryDialog !== null"
      :open="true"
      :items="recoveryDialog.items"
      :other-folders="recoveryDialog.otherFolders"
      @discard="discardRecoveryCopies"
      @review="finishRecovery('review')"
      @restore="finishRecovery('restore')"
    />

    <AppDialog :open="referenceRenamePhase === 'preparing' || referenceRenamePhase === 'writing'" title="正在重命名并更新引用">
      <p class="m-0" role="status">正在核对并更新文件，完成前请稍候。</p>
    </AppDialog>
    <component
      :is="frontmatterDialogComponent"
      v-if="frontmatterSession && frontmatterDialogComponent"
      :draft="frontmatterSession.draft"
      :apply-frontmatter="frontmatterSession.applyFrontmatter"
      @cancel="frontmatterSession = null"
      @apply="applyFrontmatterChange"
    />

    <component
      :is="tableDialogComponent"
      v-if="tableDialogState && tableDialogComponent"
      :key="tableDialogState.id"
      :table="tableDialogState.session.table"
      :start-row="tableDialogState.session.startRow"
      :start-column="tableDialogState.session.startColumn"
      @cancel="cancelTableDialog"
      @source="editTableSource"
      @apply="applyTableDialog"
    />

    <component
      :is="unusedImagesDialogComponent"
      v-if="unusedImagesDialog !== null && unusedImagesDialogComponent"
      :open="true"
      :loading="unusedImagesDialog.loading"
      :trashing="unusedImagesDialog.trashing"
      :error="unusedImagesDialog.error"
      :report="unusedImagesDialog.report"
      :generation="unusedImagesDialog.generation"
      :trash-label="trashLabel(platform)"
      @cancel="closeUnusedImagesDialog"
      @confirm="confirmTrashUnusedImages"
    />

    <AppDialog
      :open="dialog !== null"
      :title="dialog?.title ?? ''"
      @cancel="resolveDialog('cancel')"
    >
      <p v-if="dialog?.message" class="m-0">{{ dialog.message }}</p>
      <ul
        v-if="dialog?.details?.length"
        class="mt-2 mb-0 list-disc pl-5 text-[12px]"
      >
        <li v-for="detail in dialog.details" :key="detail">{{ detail }}</li>
      </ul>
      <template #actions>
        <button
          v-for="action in dialog?.actions ?? []"
          :key="action.value"
          type="button"
          :data-autofocus="action.autofocus ? '' : undefined"
          :disabled="action.disabled"
          class="focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:cursor-default disabled:opacity-50"
          :class="
            action.primary
              ? action.danger
                ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]'
                : 'button-primary'
              : 'button-secondary'
          "
          @click="resolveDialog(action.value)"
        >
          {{ action.label }}
        </button>
      </template>
    </AppDialog>
  </div>
</template>
