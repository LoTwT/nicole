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

export type { CodeThemeSetting };
export type ThemeSetting = "system" | "light" | "dark" | "background";
export type EditorModeSetting = "live" | "immersive" | "source";

export interface ReferenceRenameRequest {
  source: string;
  name: string;
  generation: number;
  documents: ReferenceDocument[];
  updates: ReferenceDocument[];
}

export function getAppInfo(): Promise<AppInfo> {
  return Application.info();
}

export function openExternalURL(target: string): Promise<void> {
  return Application.openExternalURL(target);
}

export function checkForUpdates(): Promise<void> {
  return Application.checkForUpdates();
}

export function pasteImage(
  docPath: string,
  generation: number,
): Promise<SavedImage[]> {
  return Assets.pasteImage(docPath, generation);
}

export function importImages(
  docPath: string,
  generation: number,
  dropToken: string,
): Promise<SavedImage[]> {
  return Assets.importImages(docPath, generation, dropToken);
}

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

export function scanUnusedImages(
  generation: number,
  unsavedOverrides: Record<string, string>,
): Promise<UnusedImagesReport> {
  return Assets.scanUnusedImages(generation, unsavedOverrides);
}

export function trashUnusedImages(
  paths: string[],
  generation: number,
): Promise<TrashUnusedResult> {
  return Assets.trashUnusedImages(paths, generation);
}

export function beginOpeningGuard(
  kind: "workspace",
  root: string,
  docPath: string,
): Promise<number> {
  return OpeningGuard.begin(kind, root, docPath);
}

export function completeOpeningGuard(token: number): Promise<void> {
  return OpeningGuard.complete(token);
}

export function takeInterruptedOpening(): Promise<OpeningRecord | null> {
  return OpeningGuard.takeInterrupted();
}

export function onWindowFileDrop(
  handler: (drop: AssetDrop) => void,
): () => void {
  try {
    return events.assetsFileDrop.on(handler);
  } catch {
    return () => {};
  }
}

export function chooseDocumentExport(format: "html" | "pdf", title: string) {
  return DocumentExports.pick(format, title);
}

export function saveHTMLExport(token: string, html: string): Promise<string> {
  return DocumentExports.saveHTML(token, html);
}

export function savePDFExport(token: string, html: string): Promise<string> {
  return DocumentExports.savePDF(token, html);
}

export function cancelDocumentExport(token: string): Promise<void> {
  return DocumentExports.cancel(token);
}

export function copyRichDocument(
  html: string,
  plainText: string,
): Promise<void> {
  return DocumentExports.copyRichText(html, plainText);
}

export function pickFolder(): Promise<FolderPick> {
  return Workspace.pickFolder();
}

export function openDroppedFolder(token: string): Promise<WorkspaceFolder> {
  return Workspace.openDroppedFolder(token);
}

export function closeWorkspace(): Promise<void> {
  return Workspace.closeWorkspace();
}

export function openFolder(path: string): Promise<WorkspaceFolder> {
  return Workspace.openFolder(path);
}

export function listFiles(): Promise<string[]> {
  return Workspace.listFiles();
}

export function listSnippets(generation: number): Promise<WorkspaceSnippets> {
  return Workspace.listSnippets(generation);
}

export function readFile(path: string): Promise<string> {
  return Workspace.readFile(path);
}

export function writeFile(
  path: string,
  content: string,
  generation: number,
): Promise<void> {
  return Workspace.writeFile(path, content, generation);
}

export function onSaveBeforeClose(
  handler: (token: number) => Promise<void>,
): () => void {
  return events.workspaceSaveBeforeClose.on((token) => {
    void handler(token);
  });
}

export function finishClose(token: number, saved: boolean): Promise<void> {
  return Workspace.finishClose(token, saved);
}

export function listDirectory(path: string): Promise<DirectoryListing> {
  return Workspace.listDirectory(path);
}

export function inspectVisibleFile(
  path: string,
  generation: number,
): Promise<PreviewFileInfo> {
  return Workspace.inspectVisibleFile(path, generation);
}

export function inspectTreeFile(
  path: string,
  generation: number,
): Promise<PreviewFileInfo> {
  return Workspace.inspectTreeFile(path, generation);
}

export function readPreviewText(
  path: string,
  generation: number,
): Promise<PreviewTextResult> {
  return Workspace.readPreviewText(path, generation);
}

export function createFile(
  dir: string,
  name: string,
  generation: number,
): Promise<string> {
  return Workspace.createFile(dir, name, generation);
}

export function createFolder(
  dir: string,
  name: string,
  generation: number,
): Promise<string> {
  return Workspace.createFolder(dir, name, generation);
}

export function renameEntry(
  path: string,
  name: string,
  generation: number,
): Promise<string> {
  return Workspace.renameEntry(path, name, generation);
}

export function trashEntry(path: string, generation: number): Promise<void> {
  return Workspace.trashEntry(path, generation);
}

export function openWithDefaultApp(
  path: string,
  generation: number,
): Promise<void> {
  return Workspace.openWithDefaultApp(path, generation);
}

export function revealEntry(path: string, generation: number): Promise<void> {
  return Workspace.revealEntry(path, generation);
}

export function revealImage(path: string, generation: number): Promise<void> {
  return Workspace.revealImage(path, generation);
}

export function readReferenceSnapshot(
  generation: number,
): Promise<{ files: ReferenceDocument[] }> {
  return Workspace.readReferenceSnapshot(generation);
}

export function renameEntryWithReferences(
  request: ReferenceRenameRequest,
): Promise<{ path: string; updatedFiles: string[] }> {
  return Workspace.renameEntryWithReferences(request);
}

export function setEditAccelerators(
  undo: string,
  redo: string,
): Promise<void> {
  return NativeMenu.setEditAccelerators(undo, redo);
}

export function setPastePlainAccelerator(accelerator: string): Promise<void> {
  return NativeMenu.setPastePlainAccelerator(accelerator);
}

export function popupNativeMenu(request: NativeMenuRequest): Promise<string> {
  return NativeMenu.popupNativeMenu(request);
}

export function setSettingsAccelerator(accelerator: string): Promise<void> {
  return NativeMenu.setSettingsAccelerator(accelerator);
}

export function onOpenFile(handler: () => void): () => void {
  return events.appOpenFile.on(() => handler());
}

export function takePendingOpenedEntries(): Promise<PendingOpenedFile[]> {
  return OpenedFiles.takePendingOpenedFilesWithOffers();
}

export function saveRecovery(
  copy: RecoveryCopy,
  generation: number,
): Promise<string> {
  return Recovery.save(copy, generation);
}

export function deleteRecovery(id: string, generation: number): Promise<void> {
  return Recovery.delete(id, generation);
}

export function discardRecovery(
  ids: string[],
  generation: number,
): Promise<void> {
  return Recovery.discard(ids, generation);
}

export function listRecovery(generation: number): Promise<RecoveryListing> {
  return Recovery.list(generation);
}

export function restoreRecoverySingleFile(id: string) {
  return Recovery.restoreSingleFile(id);
}

export function setWritingPreferences(
  value: WritingPreferences,
): Promise<void> {
  return Settings.setWritingPreferences(value);
}

export function getSettings(): Promise<AppSettings> {
  return Settings.get();
}

export function migrateLegacyTheme(legacy: string): Promise<AppSettings> {
  return Settings.migrateLegacyTheme(legacy);
}

export function setTheme(theme: ThemeSetting): Promise<void> {
  return Settings.setTheme(theme);
}

export function setCodeTheme(theme: CodeThemeSetting): Promise<void> {
  return Settings.setCodeTheme(theme);
}

export function pickBackgroundImage(): Promise<BackgroundPickResult> {
  return Settings.pickBackgroundImage();
}

export function clearBackgroundImage(): Promise<BackgroundSettings> {
  return Settings.clearBackgroundImage();
}

export function setBackground(
  opacity: number,
  fit: string,
  position: string,
): Promise<void> {
  return Settings.setBackground(opacity, fit, position);
}

export function setEditorMode(mode: EditorModeSetting): Promise<void> {
  return Settings.setEditorMode(mode);
}

export function setOutlineVisible(visible: boolean): Promise<void> {
  return Settings.setOutlineVisible(visible);
}

export function setFormatToolbarVisible(visible: boolean): Promise<void> {
  return Settings.setFormatToolbarVisible(visible);
}

export function setFonts(
  uiFont: string,
  readingFont: string,
  codeFont: string,
): Promise<void> {
  return Settings.setFonts(uiFont, readingFont, codeFont);
}

export function setShowAllFiles(visible: boolean): Promise<void> {
  return Settings.setShowAllFiles(visible);
}

export function setHideMarkdownExtension(hidden: boolean): Promise<void> {
  return Settings.setHideMarkdownExtension(hidden);
}

export function setSlashEnabled(
  mode: EditorModeSetting,
  enabled: boolean,
): Promise<void> {
  return Settings.setSlashEnabled(mode, enabled);
}

export function setSidebarWidth(width: number): Promise<void> {
  return Settings.setSidebarWidth(width);
}

export function setExpandedFolders(
  root: string,
  folders: string[],
): Promise<void> {
  return Settings.setExpandedFolders(root, folders);
}

export function removeRecentFolder(folder: string): Promise<void> {
  return Settings.removeRecentFolder(folder);
}

export function acceptSingleFile(
  path: string,
  offerId: string,
): Promise<SingleFile> {
  return SingleFileService.acceptSingleFile(path, offerId);
}

export function dismissOfferedFile(
  path: string,
  offerId: string,
): Promise<void> {
  return SingleFileService.dismissOfferedFile(path, offerId);
}

export function readSingleFile(path: string): Promise<string> {
  return SingleFileService.readSingleFile(path);
}

export function writeSingleFile(path: string, content: string): Promise<void> {
  return SingleFileService.writeSingleFile(path, content);
}

export function revealSingleFile(path: string): Promise<void> {
  return SingleFileService.revealSingleFile(path);
}

export function releaseSingleFile(path: string): Promise<void> {
  return SingleFileService.releaseSingleFile(path);
}

export function getWorkspaceTabs(root: string): Promise<StoredTabs> {
  return WorkspaceTabs.get(root);
}

export function saveWorkspaceTabs(
  root: string,
  tabs: StoredTab[],
  active: string,
  recentFiles: string[],
): Promise<void> {
  return WorkspaceTabs.save(root, tabs, active, recentFiles);
}
