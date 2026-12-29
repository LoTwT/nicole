import type { Cancellable } from "mygo-runtime";

import type { CodeThemeSetting } from "../app/code-themes";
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
  type AssetDrop,
  type ExportDestination,
} from "./mygo";

export type { CodeThemeSetting };
export type {
  AppInfo,
  AppSettings,
  AssetDrop,
  BackgroundPickResult,
  BackgroundSettings,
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
  WorkspaceReferenceRenameRequest,
  WorkspaceSnippet,
  WorkspaceSnippets,
} from "./mygo";

export type ThemeSetting = "system" | "light" | "dark" | "background";
export type EditorModeSetting = "live" | "immersive" | "source";

export const getAppInfo = Application.info;
export const openExternalURL = Application.openExternalURL;
export const checkForUpdates = Application.checkForUpdates;

export const pasteImage = Assets.pasteImage;
export const importImages = Assets.importImages;
export const scanUnusedImages = Assets.scanUnusedImages;
export const trashUnusedImages = Assets.trashUnusedImages;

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

export const beginOpeningGuard: Cancellable<
  [kind: "workspace", root: string, docPath: string],
  number
> = OpeningGuard.begin;
export const completeOpeningGuard = OpeningGuard.complete;
export const takeInterruptedOpening = OpeningGuard.takeInterrupted;

export function onWindowFileDrop(
  handler: (drop: AssetDrop) => void,
): () => void {
  try {
    return events.assetsFileDrop.on(handler);
  } catch {
    return () => {};
  }
}

export const chooseDocumentExport: Cancellable<
  [format: "html" | "pdf", title: string],
  ExportDestination
> = DocumentExports.pick;
export const saveHTMLExport = DocumentExports.saveHTML;
export const savePDFExport = DocumentExports.savePDF;
export const cancelDocumentExport = DocumentExports.cancel;
export const copyRichDocument = DocumentExports.copyRichText;

export const pickFolder = Workspace.pickFolder;
export const openDroppedFolder = Workspace.openDroppedFolder;
export const closeWorkspace = Workspace.closeWorkspace;
export const openFolder = Workspace.openFolder;
export const listFiles = Workspace.listFiles;
export const listSnippets = Workspace.listSnippets;
export const readFile = Workspace.readFile;
export const writeFile = Workspace.writeFile;
export const finishClose = Workspace.finishClose;
export const listDirectory = Workspace.listDirectory;
export const inspectVisibleFile = Workspace.inspectVisibleFile;
export const inspectTreeFile = Workspace.inspectTreeFile;
export const readPreviewText = Workspace.readPreviewText;
export const createFile = Workspace.createFile;
export const createFolder = Workspace.createFolder;
export const renameEntry = Workspace.renameEntry;
export const trashEntry = Workspace.trashEntry;
export const openWithDefaultApp = Workspace.openWithDefaultApp;
export const revealEntry = Workspace.revealEntry;
export const revealImage = Workspace.revealImage;
export const readReferenceSnapshot = Workspace.readReferenceSnapshot;
export const renameEntryWithReferences = Workspace.renameEntryWithReferences;

export function onSaveBeforeClose(
  handler: (token: number) => Promise<void>,
): () => void {
  return events.workspaceSaveBeforeClose.on((token) => {
    void handler(token);
  });
}

export const setEditAccelerators = NativeMenu.setEditAccelerators;
export const setPastePlainAccelerator = NativeMenu.setPastePlainAccelerator;
export const popupNativeMenu = NativeMenu.popupNativeMenu;
export const setSettingsAccelerator = NativeMenu.setSettingsAccelerator;

export function onOpenFile(handler: () => void): () => void {
  return events.appOpenFile.on(() => handler());
}

export const takePendingOpenedEntries =
  OpenedFiles.takePendingOpenedFilesWithOffers;

export const saveRecovery = Recovery.save;
export const deleteRecovery = Recovery.delete;
export const discardRecovery = Recovery.discard;
export const listRecovery = Recovery.list;
export const restoreRecoverySingleFile = Recovery.restoreSingleFile;

export const setWritingPreferences: Cancellable<
  [value: WritingPreferences],
  void
> = Settings.setWritingPreferences;
export const getSettings = Settings.get;
export const migrateLegacyTheme = Settings.migrateLegacyTheme;
export const setTheme: Cancellable<[theme: ThemeSetting], void> =
  Settings.setTheme;
export const setCodeTheme: Cancellable<[theme: CodeThemeSetting], void> =
  Settings.setCodeTheme;
export const pickBackgroundImage = Settings.pickBackgroundImage;
export const clearBackgroundImage = Settings.clearBackgroundImage;
export const setBackground = Settings.setBackground;
export const setEditorMode: Cancellable<[mode: EditorModeSetting], void> =
  Settings.setEditorMode;
export const setOutlineVisible = Settings.setOutlineVisible;
export const setFormatToolbarVisible = Settings.setFormatToolbarVisible;
export const setFonts = Settings.setFonts;
export const setShowAllFiles = Settings.setShowAllFiles;
export const setHideMarkdownExtension = Settings.setHideMarkdownExtension;
export const setSlashEnabled: Cancellable<
  [mode: EditorModeSetting, enabled: boolean],
  void
> = Settings.setSlashEnabled;
export const setSidebarWidth = Settings.setSidebarWidth;
export const setExpandedFolders = Settings.setExpandedFolders;
export const removeRecentFolder = Settings.removeRecentFolder;

export const acceptSingleFile = SingleFileService.acceptSingleFile;
export const dismissOfferedFile = SingleFileService.dismissOfferedFile;
export const readSingleFile = SingleFileService.readSingleFile;
export const writeSingleFile = SingleFileService.writeSingleFile;
export const revealSingleFile = SingleFileService.revealSingleFile;
export const releaseSingleFile = SingleFileService.releaseSingleFile;

export const getWorkspaceTabs = WorkspaceTabs.get;
export const saveWorkspaceTabs = WorkspaceTabs.save;
