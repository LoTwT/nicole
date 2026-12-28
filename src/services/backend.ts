import type { CodeThemeSetting } from "../app/code-themes";
import type { ReferenceDocument } from "../app/link-references";
import type { WritingPreferences } from "../app/writing-preferences";
import {
  Application,
  Assets,
  DocumentExports,
  NativeMenu,
  OpenedFiles,
  OpeningGuard,
  Recovery,
  Settings,
  SingleFileService,
  Workspace,
  WorkspaceTabs,
  events,
  type AppInfo,
  type AppSettings,
  type AssetDrop,
  type BackgroundPickResult,
  type BackgroundSettings,
  type DirectoryListing,
  type FileEntry,
  type FolderPick,
  type NativeMenuItem,
  type NativeMenuRequest,
  type OpeningRecord,
  type PendingOpenedFile,
  type PreviewFileInfo,
  type PreviewTextResult,
  type RecoveryCopy,
  type RecoveryItem,
  type RecoveryListing,
  type SavedImage,
  type SingleFile,
  type StoredTab,
  type StoredTabs,
  type TrashUnusedFailure,
  type TrashUnusedResult,
  type UnusedImageEntry,
  type UnusedImagesReport,
  type WorkspaceFolder,
  type WorkspaceSnippet,
  type WorkspaceSnippets,
} from "./mygo";

export type {
  AppInfo,
  AppSettings,
  AssetDrop,
  BackgroundPickResult,
  BackgroundSettings,
  CodeThemeSetting,
  DirectoryListing,
  FileEntry,
  FolderPick,
  NativeMenuItem,
  NativeMenuRequest,
  OpeningRecord,
  PendingOpenedFile,
  PreviewFileInfo,
  PreviewTextResult,
  RecoveryCopy,
  RecoveryItem,
  RecoveryListing,
  SavedImage,
  SingleFile,
  StoredTab,
  StoredTabs,
  TrashUnusedFailure,
  TrashUnusedResult,
  UnusedImageEntry,
  UnusedImagesReport,
  WorkspaceFolder,
  WorkspaceSnippet,
  WorkspaceSnippets,
};

export type ThemeSetting = "system" | "light" | "dark" | "background";
export type EditorModeSetting = "live" | "immersive" | "source";

export interface ReferenceRenameRequest {
  source: string;
  name: string;
  generation: number;
  documents: ReferenceDocument[];
  updates: ReferenceDocument[];
}

function forward<
  S extends Record<string, (...args: never[]) => unknown>,
  K extends keyof S,
>(get: () => S, key: K): S[K] {
  return ((...args: Parameters<S[K]>) => get()[key]!(...args)) as S[K];
}

export const getAppInfo = forward(() => Application, "info");
export const openExternalURL = forward(() => Application, "openExternalURL");
export const checkForUpdates = forward(() => Application, "checkForUpdates");

export const pasteImage = forward(() => Assets, "pasteImage");
export const importImages = forward(() => Assets, "importImages");
export const scanUnusedImages = forward(() => Assets, "scanUnusedImages");
export const trashUnusedImages = forward(() => Assets, "trashUnusedImages");

export async function readClipboardText(): Promise<string> {
  try {
    return await Assets.readClipboardText();
  } catch {
    if (navigator.clipboard?.readText) {
      return await navigator.clipboard.readText();
    }
    return "";
  }
}

export const beginOpeningGuard: (
  kind: "workspace",
  root: string,
  docPath: string,
) => Promise<number> = forward(() => OpeningGuard, "begin");
export const completeOpeningGuard = forward(() => OpeningGuard, "complete");
export const takeInterruptedOpening = forward(
  () => OpeningGuard,
  "takeInterrupted",
);

export function onWindowFileDrop(
  handler: (drop: AssetDrop) => void,
): () => void {
  try {
    return events.assetsFileDrop.on(handler);
  } catch {
    return () => {};
  }
}

export const chooseDocumentExport: (
  format: "html" | "pdf",
  title: string,
) => ReturnType<typeof DocumentExports.pick> = forward(
  () => DocumentExports,
  "pick",
);
export const saveHTMLExport = forward(() => DocumentExports, "saveHTML");
export const savePDFExport = forward(() => DocumentExports, "savePDF");
export const cancelDocumentExport = forward(() => DocumentExports, "cancel");
export const copyRichDocument = forward(() => DocumentExports, "copyRichText");

export const pickFolder = forward(() => Workspace, "pickFolder");
export const openDroppedFolder = forward(() => Workspace, "openDroppedFolder");
export const closeWorkspace = forward(() => Workspace, "closeWorkspace");
export const openFolder = forward(() => Workspace, "openFolder");
export const listFiles = forward(() => Workspace, "listFiles");
export const listSnippets = forward(() => Workspace, "listSnippets");
export const readFile = forward(() => Workspace, "readFile");
export const writeFile = forward(() => Workspace, "writeFile");
export const finishClose = forward(() => Workspace, "finishClose");
export const listDirectory = forward(() => Workspace, "listDirectory");
export const inspectVisibleFile = forward(() => Workspace, "inspectVisibleFile");
export const inspectTreeFile = forward(() => Workspace, "inspectTreeFile");
export const readPreviewText = forward(() => Workspace, "readPreviewText");
export const createFile = forward(() => Workspace, "createFile");
export const createFolder = forward(() => Workspace, "createFolder");
export const renameEntry = forward(() => Workspace, "renameEntry");
export const trashEntry = forward(() => Workspace, "trashEntry");
export const openWithDefaultApp = forward(() => Workspace, "openWithDefaultApp");
export const revealEntry = forward(() => Workspace, "revealEntry");
export const revealImage = forward(() => Workspace, "revealImage");
export const readReferenceSnapshot = forward(
  () => Workspace,
  "readReferenceSnapshot",
);
export const renameEntryWithReferences: (
  request: ReferenceRenameRequest,
) => Promise<{ path: string; updatedFiles: string[] }> = forward(
  () => Workspace,
  "renameEntryWithReferences",
);

export function onSaveBeforeClose(
  handler: (token: number) => Promise<void>,
): () => void {
  return events.workspaceSaveBeforeClose.on((token) => {
    void handler(token);
  });
}

export const setEditAccelerators = forward(
  () => NativeMenu,
  "setEditAccelerators",
);
export const setPastePlainAccelerator = forward(
  () => NativeMenu,
  "setPastePlainAccelerator",
);
export const popupNativeMenu = forward(() => NativeMenu, "popupNativeMenu");
export const setSettingsAccelerator = forward(
  () => NativeMenu,
  "setSettingsAccelerator",
);

export function onOpenFile(handler: () => void): () => void {
  return events.appOpenFile.on(() => handler());
}

export const takePendingOpenedEntries = forward(
  () => OpenedFiles,
  "takePendingOpenedFilesWithOffers",
);

export const saveRecovery = forward(() => Recovery, "save");
export const deleteRecovery = forward(() => Recovery, "delete");
export const discardRecovery = forward(() => Recovery, "discard");
export const listRecovery = forward(() => Recovery, "list");
export const restoreRecoverySingleFile = forward(
  () => Recovery,
  "restoreSingleFile",
);

export const setWritingPreferences: (
  value: WritingPreferences,
) => Promise<void> = forward(() => Settings, "setWritingPreferences");
export const getSettings = forward(() => Settings, "get");
export const migrateLegacyTheme = forward(() => Settings, "migrateLegacyTheme");
export const setTheme: (theme: ThemeSetting) => Promise<void> = forward(
  () => Settings,
  "setTheme",
);
export const setCodeTheme: (theme: CodeThemeSetting) => Promise<void> = forward(
  () => Settings,
  "setCodeTheme",
);
export const pickBackgroundImage = forward(
  () => Settings,
  "pickBackgroundImage",
);
export const clearBackgroundImage = forward(
  () => Settings,
  "clearBackgroundImage",
);
export const setBackground = forward(() => Settings, "setBackground");
export const setEditorMode: (mode: EditorModeSetting) => Promise<void> =
  forward(() => Settings, "setEditorMode");
export const setOutlineVisible = forward(() => Settings, "setOutlineVisible");
export const setFormatToolbarVisible = forward(
  () => Settings,
  "setFormatToolbarVisible",
);
export const setFonts = forward(() => Settings, "setFonts");
export const setShowAllFiles = forward(() => Settings, "setShowAllFiles");
export const setHideMarkdownExtension = forward(
  () => Settings,
  "setHideMarkdownExtension",
);
export const setSlashEnabled: (
  mode: EditorModeSetting,
  enabled: boolean,
) => Promise<void> = forward(() => Settings, "setSlashEnabled");
export const setSidebarWidth = forward(() => Settings, "setSidebarWidth");
export const setExpandedFolders = forward(() => Settings, "setExpandedFolders");
export const removeRecentFolder = forward(() => Settings, "removeRecentFolder");

export const acceptSingleFile = forward(
  () => SingleFileService,
  "acceptSingleFile",
);
export const dismissOfferedFile = forward(
  () => SingleFileService,
  "dismissOfferedFile",
);
export const readSingleFile = forward(
  () => SingleFileService,
  "readSingleFile",
);
export const writeSingleFile = forward(
  () => SingleFileService,
  "writeSingleFile",
);
export const revealSingleFile = forward(
  () => SingleFileService,
  "revealSingleFile",
);
export const releaseSingleFile = forward(
  () => SingleFileService,
  "releaseSingleFile",
);

export const getWorkspaceTabs = forward(() => WorkspaceTabs, "get");
export const saveWorkspaceTabs = forward(() => WorkspaceTabs, "save");
