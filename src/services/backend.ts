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
  type DirectoryListing,
  type FileEntry,
  type FolderPick,
  type NativeMenuItem,
  type NativeMenuRequest,
  type OpeningRecord,
  type PendingOpenedFile,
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
  type WorkspaceBacklinkCandidate,
  type WorkspaceBacklinkSnapshot,
  type WorkspaceFolder,
  type WorkspaceSnippet,
  type WorkspaceSnippets,
} from "./mygo";

export type {
  AppInfo,
  AppSettings,
  AssetDrop,
  DirectoryListing,
  FileEntry,
  FolderPick,
  NativeMenuItem,
  NativeMenuRequest,
  OpeningRecord,
  PendingOpenedFile,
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
  WorkspaceBacklinkCandidate,
  WorkspaceBacklinkSnapshot,
  WorkspaceFolder,
  WorkspaceSnippet,
  WorkspaceSnippets,
};

export type ThemeSetting = "system" | "light" | "dark";
export type EditorModeSetting = "live" | "immersive" | "source";

export interface ReferenceRenameRequest {
  source: string;
  name: string;
  generation: number;
  documents: ReferenceDocument[];
  updates: ReferenceDocument[];
}

// --- Application ---

/** Reads the app metadata from the Go backend. */
export function getAppInfo(): Promise<AppInfo> {
  return Application.info();
}

/** Opens a validated HTTP(S) URL in the system browser. */
export function openExternalURL(target: string): Promise<void> {
  return Application.openExternalURL(target);
}

/** Opens the updater plugin's window for a manual update check. */
export function checkForUpdates(): Promise<void> {
  return Application.checkForUpdates();
}

// --- Assets ---

/** Saves clipboard images below the workspace's assets folder. */
export function pasteImage(
  docPath: string,
  generation: number,
): Promise<SavedImage[]> {
  return Assets.pasteImage(docPath, generation);
}

/** Copies the images of a native drop selected by dropToken into assets/. */
export function importImages(
  docPath: string,
  generation: number,
  dropToken: string,
): Promise<SavedImage[]> {
  return Assets.importImages(docPath, generation, dropToken);
}

/** Reads plain text from the system clipboard for "Paste as Plain Text". */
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

/** Scans workspace assets/ for images unreferenced by any Markdown file. */
export function scanUnusedImages(
  generation: number,
  unsavedOverrides: Record<string, string>,
): Promise<UnusedImagesReport> {
  return Assets.scanUnusedImages(generation, unsavedOverrides);
}

/** Moves selected unreferenced assets/ images to the system trash. */
export function trashUnusedImages(
  paths: string[],
  generation: number,
): Promise<TrashUnusedResult> {
  return Assets.trashUnusedImages(paths, generation);
}

// --- Opening guard ---

/** Marks a workspace Markdown document as currently mounting so crashes do not loop. */
export function beginOpeningGuard(
  kind: "workspace",
  root: string,
  docPath: string,
): Promise<number> {
  return OpeningGuard.begin(kind, root, docPath);
}

/** Clears the active opening marker once the editor rendered cleanly. */
export function completeOpeningGuard(token: number): Promise<void> {
  return OpeningGuard.complete(token);
}

/** Consumes any leftover opening marker left by an interrupted startup. */
export function takeInterruptedOpening(): Promise<OpeningRecord | null> {
  return OpeningGuard.takeInterrupted();
}

/**
 * Subscribes to native file drops. The event carries a one-time token and the
 * drop position; the paths stay in Go. Returns a no-op outside a MyGo window,
 * where there is no native drop bridge.
 */
export function onWindowFileDrop(
  handler: (drop: AssetDrop) => void,
): () => void {
  try {
    return events.assetsFileDrop.on(handler);
  } catch {
    return () => {};
  }
}

// --- Document exports ---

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

// --- Workspace & files ---

/** Picks a folder without switching; the page confirms before opening it. */
export function pickFolder(): Promise<FolderPick> {
  return Workspace.pickFolder();
}

/** Opens the single folder of a native drop named by its one-time Go token. */
export function openDroppedFolder(token: string): Promise<WorkspaceFolder> {
  return Workspace.openDroppedFolder(token);
}

/** Closes the workspace and returns the app to the start page. */
export function closeWorkspace(): Promise<void> {
  return Workspace.closeWorkspace();
}

/**
 * Switches to a folder the user just picked, a recent folder, or the folder
 * of a system-provided file. Go refuses any other path.
 */
export function openFolder(path: string): Promise<WorkspaceFolder> {
  return Workspace.openFolder(path);
}

/** Lists the Markdown files of the open folder, as slash-separated relative paths. */
export function listFiles(): Promise<string[]> {
  return Workspace.listFiles();
}

/**
 * Reads the fixed `.nicole/snippets/` snapshot for the open root. Only the
 * generation is sent; Go chooses the folder and returns bounded templates.
 */
export function listSnippets(generation: number): Promise<WorkspaceSnippets> {
  return Workspace.listSnippets(generation);
}

/** Reads a file of the open folder byte for byte. */
export function readFile(path: string): Promise<string> {
  return Workspace.readFile(path);
}

/** Replaces a file of the open folder atomically. */
export function writeFile(
  path: string,
  content: string,
  generation: number,
): Promise<void> {
  return Workspace.writeFile(path, content, generation);
}

/** Runs a handler with the close token when Go asks the page to save before closing. */
export function onSaveBeforeClose(
  handler: (token: number) => Promise<void>,
): () => void {
  return events.workspaceSaveBeforeClose.on((token) => {
    void handler(token);
  });
}

/** Tells Go that the page finished its pre-close save for one close attempt. */
export function finishClose(token: number, saved: boolean): Promise<void> {
  return Workspace.finishClose(token, saved);
}

/** Reads one level of the workspace tree. */
export function listDirectory(path: string): Promise<DirectoryListing> {
  return Workspace.listDirectory(path);
}

/**
 * Creates an empty Markdown file in dir and returns its slash-separated
 * relative path. A name without an extension gets ".md".
 */
export function createFile(
  dir: string,
  name: string,
  generation: number,
): Promise<string> {
  return Workspace.createFile(dir, name, generation);
}

/** Creates a folder in dir and returns its relative path. */
export function createFolder(
  dir: string,
  name: string,
  generation: number,
): Promise<string> {
  return Workspace.createFolder(dir, name, generation);
}

/** Renames a file or folder and returns the new relative path. */
export function renameEntry(
  path: string,
  name: string,
  generation: number,
): Promise<string> {
  return Workspace.renameEntry(path, name, generation);
}

/** Moves a file or folder to the platform's trash. */
export function trashEntry(path: string, generation: number): Promise<void> {
  return Workspace.trashEntry(path, generation);
}

/** Opens a file with the desktop's default application. */
export function openWithDefaultApp(
  path: string,
  generation: number,
): Promise<void> {
  return Workspace.openWithDefaultApp(path, generation);
}

/** Reveals a file or folder in Finder, Explorer or the desktop's file manager. */
export function revealEntry(path: string, generation: number): Promise<void> {
  return Workspace.revealEntry(path, generation);
}

/** Reveals an image after Go rechecks its workspace, type and image rules. */
export function revealImage(path: string, generation: number): Promise<void> {
  return Workspace.revealImage(path, generation);
}

export function readBacklinkCandidates(
  generation: number,
): Promise<WorkspaceBacklinkSnapshot> {
  return Workspace.readBacklinkCandidates(generation);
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

// --- Native menus ---

export function setEditAccelerators(
  undo: string,
  redo: string,
): Promise<void> {
  return NativeMenu.setEditAccelerators(undo, redo);
}

/** Keeps macOS's native "Paste and Match Style" accelerator synced with the page. */
export function setPastePlainAccelerator(accelerator: string): Promise<void> {
  return NativeMenu.setPastePlainAccelerator(accelerator);
}

/**
 * Shows a native context menu at (x, y) in CSS pixels from the page's top-left
 * corner. Resolves to the chosen item's ID, or "" when the menu is dismissed.
 */
export function popupNativeMenu(request: NativeMenuRequest): Promise<string> {
  return NativeMenu.popupNativeMenu(request);
}

/**
 * Copies the registry-formatted shortcut onto the native Settings item. Go
 * owns no key table; the page is the only source.
 */
export function setSettingsAccelerator(accelerator: string): Promise<void> {
  return NativeMenu.setSettingsAccelerator(accelerator);
}

// --- System open-file queue ---

/** Runs a handler when the system opened one or more files. */
export function onOpenFile(handler: () => void): () => void {
  return events.appOpenFile.on(() => handler());
}

/** Takes pending files together with the exact offer occurrence for cleanup. */
export function takePendingOpenedEntries(): Promise<PendingOpenedFile[]> {
  return OpenedFiles.takePendingOpenedFilesWithOffers();
}

// --- Recovery ---

/**
 * Writes or replaces the copy of one dirty document. Go records the disk hash
 * and returns the copy id. Workspace copies are refused after a folder switch;
 * single-file copies require a current grant.
 */
export function saveRecovery(
  copy: RecoveryCopy,
  generation: number,
): Promise<string> {
  return Recovery.save(copy, generation);
}

/** Removes one copy by id, such as after its document is saved or closed. */
export function deleteRecovery(id: string, generation: number): Promise<void> {
  return Recovery.delete(id, generation);
}

/** Removes exactly the copies the user chose to throw away. */
export function discardRecovery(
  ids: string[],
  generation: number,
): Promise<void> {
  return Recovery.discard(ids, generation);
}

/** Lists the current root's and single-file copies with their disk states. */
export function listRecovery(generation: number): Promise<RecoveryListing> {
  return Recovery.list(generation);
}

/**
 * Re-checks a single-file copy and grants its exact path again. This is the
 * only path authorization that survives a restart.
 */
export function restoreRecoverySingleFile(id: string) {
  return Recovery.restoreSingleFile(id);
}

// --- Settings ---

export function setWritingPreferences(
  value: WritingPreferences,
): Promise<void> {
  return Settings.setWritingPreferences(value);
}

/** Reads the global settings; defaults are "system", "live", 252 px and no recent folders. */
export function getSettings(): Promise<AppSettings> {
  return Settings.get();
}

/**
 * Moves the theme saved in localStorage before settings existed into the
 * settings file. Callers remove the legacy value after this succeeds.
 */
export function migrateLegacyTheme(legacy: string): Promise<AppSettings> {
  return Settings.migrateLegacyTheme(legacy);
}

/** Saves the theme and makes native menus and dialogs follow it. */
export function setTheme(theme: ThemeSetting): Promise<void> {
  return Settings.setTheme(theme);
}

/** Saves the global editor mode; Go rejects unknown values. */
export function setEditorMode(mode: EditorModeSetting): Promise<void> {
  return Settings.setEditorMode(mode);
}

/** Remembers whether the wide-layout outline is open. */
export function setOutlineVisible(visible: boolean): Promise<void> {
  return Settings.setOutlineVisible(visible);
}

/** Remembers the global fixed formatting toolbar switch. */
export function setFormatToolbarVisible(visible: boolean): Promise<void> {
  return Settings.setFormatToolbarVisible(visible);
}

/** Saves the interface, reading and code font names; empty keeps the defaults. */
export function setFonts(
  uiFont: string,
  readingFont: string,
  codeFont: string,
): Promise<void> {
  return Settings.setFonts(uiFont, readingFont, codeFont);
}

/** Remembers whether the file tree includes non-Markdown files. */
export function setShowAllFiles(visible: boolean): Promise<void> {
  return Settings.setShowAllFiles(visible);
}

/** Remembers the tree and tab label .md suffix preference. */
export function setHideMarkdownExtension(hidden: boolean): Promise<void> {
  return Settings.setHideMarkdownExtension(hidden);
}

/** Switches the slash menu for one editor mode. */
export function setSlashEnabled(
  mode: EditorModeSetting,
  enabled: boolean,
): Promise<void> {
  return Settings.setSlashEnabled(mode, enabled);
}

/** Saves the sidebar width; Go clamps it to 200–400 px. */
export function setSidebarWidth(width: number): Promise<void> {
  return Settings.setSidebarWidth(width);
}

/** Saves which folders are expanded under a workspace root. */
export function setExpandedFolders(
  root: string,
  folders: string[],
): Promise<void> {
  return Settings.setExpandedFolders(root, folders);
}

/** Removes a folder from the recent folders. */
export function removeRecentFolder(folder: string): Promise<void> {
  return Settings.removeRecentFolder(folder);
}

// --- Single-file tabs ---

/** Grants a file the system opened with Nicole after the user confirms it. */
export function acceptSingleFile(
  path: string,
  offerId: string,
): Promise<SingleFile> {
  return SingleFileService.acceptSingleFile(path, offerId);
}

/** Forgets a system-opened file the user chose not to open. */
export function dismissOfferedFile(
  path: string,
  offerId: string,
): Promise<void> {
  return SingleFileService.dismissOfferedFile(path, offerId);
}

/** Reads a granted single file byte for byte. */
export function readSingleFile(path: string): Promise<string> {
  return SingleFileService.readSingleFile(path);
}

/** Replaces a granted single file atomically. */
export function writeSingleFile(path: string, content: string): Promise<void> {
  return SingleFileService.writeSingleFile(path, content);
}

/** Reveals a granted single file in Finder, Explorer or the file manager. */
export function revealSingleFile(path: string): Promise<void> {
  return SingleFileService.revealSingleFile(path);
}

/** Forgets a single-file grant, for example when its tab closes. */
export function releaseSingleFile(path: string): Promise<void> {
  return SingleFileService.releaseSingleFile(path);
}

// --- Workspace tabs ---

/** Reads the remembered tab layout for the open workspace root. */
export function getWorkspaceTabs(root: string): Promise<StoredTabs> {
  return WorkspaceTabs.get(root);
}

/**
 * Replaces the remembered tab layout for the open workspace root. Go rejects
 * any root that is not the one currently open.
 */
export function saveWorkspaceTabs(
  root: string,
  tabs: StoredTab[],
  active: string,
  recentFiles: string[],
): Promise<void> {
  return WorkspaceTabs.save(root, tabs, active, recentFiles);
}
