import type { Cancellable } from "mygo-runtime";
import type { CodeThemeSetting } from "../app/code-themes";
import type { WritingPreferences } from "../app/writing-preferences";
import {
  Application, Assets, DocumentExports, NativeMenu, OpenedFiles, OpeningGuard, Recovery, Settings,
  SingleFileService, Workspace, WorkspaceTabs, events, type AssetDrop, type ExportDestination,
} from "./mygo";

export type { CodeThemeSetting };
export type {
  AppInfo, AppSettings, AssetDrop, BackgroundPickResult, BackgroundSettings, DirectoryListing, FileEntry,
  FolderPick, NativeMenuItem, NativeMenuRequest, OpeningRecord, PendingOpenedFile, PreviewFileInfo,
  PreviewTextResult, RecoveryCopy, RecoveryItem, RecoveryListing, SavedImage, SingleFile, StoredTab,
  StoredTabs, TrashUnusedFailure, TrashUnusedResult, UnusedImageEntry, UnusedImagesReport, WorkspaceFolder,
  WorkspaceReferenceRenameRequest, WorkspaceSnippet, WorkspaceSnippets,
} from "./mygo";
export type ThemeSetting = "system" | "light" | "dark" | "background";
export type EditorModeSetting = "live" | "immersive" | "source";
type Call<A extends unknown[], R = void> = Cancellable<A, R>;

export const { info: getAppInfo, openExternalURL, checkForUpdates } = Application;
export const { pasteImage, importImages, scanUnusedImages, trashUnusedImages } = Assets;
export async function readClipboardText(): Promise<string> {
  try { return await Assets.readClipboardText(); }
  catch { return navigator.clipboard?.readText ? await navigator.clipboard.readText() : ""; }
}
export const beginOpeningGuard: Call<[kind: "workspace", root: string, docPath: string], number> = OpeningGuard.begin;
export const { complete: completeOpeningGuard, takeInterrupted: takeInterruptedOpening } = OpeningGuard;
export function onWindowFileDrop(handler: (drop: AssetDrop) => void): () => void {
  try { return events.assetsFileDrop.on(handler); } catch { return () => {}; }
}
export const chooseDocumentExport: Call<[format: "html" | "pdf", title: string], ExportDestination> = DocumentExports.pick;
export const { saveHTML: saveHTMLExport, savePDF: savePDFExport, cancel: cancelDocumentExport, copyRichText: copyRichDocument } = DocumentExports;
export const {
  pickFolder, openDroppedFolder, closeWorkspace, openFolder, listFiles, listSnippets, readFile,
  writeFile, finishClose, listDirectory, inspectVisibleFile, inspectTreeFile, readPreviewText,
  createFile, createFolder, renameEntry, trashEntry, openWithDefaultApp, revealEntry, revealImage,
  readReferenceSnapshot, renameEntryWithReferences,
} = Workspace;
export const onSaveBeforeClose = (handler: (token: number) => Promise<void>): (() => void) =>
  events.workspaceSaveBeforeClose.on((token) => void handler(token));
export const onOpenFile = (handler: () => void): (() => void) => events.appOpenFile.on(() => handler());
export const { setEditAccelerators, setPastePlainAccelerator, popupNativeMenu, setSettingsAccelerator } = NativeMenu;
export const takePendingOpenedEntries = OpenedFiles.takePendingOpenedFilesWithOffers;
export const { save: saveRecovery, delete: deleteRecovery, discard: discardRecovery, list: listRecovery, restoreSingleFile: restoreRecoverySingleFile } = Recovery;
export const setWritingPreferences: Call<[value: WritingPreferences]> = Settings.setWritingPreferences;
export const setTheme: Call<[theme: ThemeSetting]> = Settings.setTheme;
export const setCodeTheme: Call<[theme: CodeThemeSetting]> = Settings.setCodeTheme;
export const setEditorMode: Call<[mode: EditorModeSetting]> = Settings.setEditorMode;
export const setSlashEnabled: Call<[mode: EditorModeSetting, enabled: boolean]> = Settings.setSlashEnabled;
export const {
  get: getSettings, migrateLegacyTheme, pickBackgroundImage, clearBackgroundImage, setBackground,
  setOutlineVisible, setFormatToolbarVisible, setFonts, setShowAllFiles, setHideMarkdownExtension,
  setSidebarWidth, setExpandedFolders, removeRecentFolder,
} = Settings;
export const { acceptSingleFile, dismissOfferedFile, readSingleFile, writeSingleFile, revealSingleFile, releaseSingleFile } = SingleFileService;
export const { get: getWorkspaceTabs, save: saveWorkspaceTabs } = WorkspaceTabs;
