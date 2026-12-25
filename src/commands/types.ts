import type { EditorState, TransactionSpec } from "@codemirror/state";

import type { CommandPaletteMode } from "../app/command-palette";
import type { TreeNode } from "../app/file-tree";
import type { AppPlatform } from "../app/platform";

export type CommandScope = "editor" | "app" | "file-tree";

export type CommandGroup = "inline" | "paragraph" | "block" | "insert" | "app";

export interface CommandKeyBinding {
  key?: string;
  mac?: string;
  win?: string;
  linux?: string;
}

export interface CommandTarget {
  readonly state: EditorState;
  dispatch(...specs: TransactionSpec[]): void;
}

export type CommandEditorMode = "live" | "immersive" | "source";

export interface AppCommandActions {
  chooseFolder(): void | Promise<void>;
  newFile(): void | Promise<void>;
  saveCurrent(): void | Promise<void>;
  toggleSidebar(): void | Promise<void>;
  toggleOutline(): void | Promise<void>;
  toggleBacklinks?(): void | Promise<void>;
  toggleComparison?(): void | Promise<void>;
  toggleFocusMode?(): void | Promise<void>;
  toggleTypewriterMode?(): void | Promise<void>;
  editFrontmatter?(): void | Promise<void>;
  exportHTML?(): void | Promise<void>;
  exportPDF?(): void | Promise<void>;
  copyRichText?(): void | Promise<void>;
  pastePlainText?(): void | Promise<void>;
  cleanupUnusedImages?(): void | Promise<void>;
  setFormatToolbarVisible(visible: boolean): void | Promise<void>;
  setMode(mode: CommandEditorMode): void | Promise<void>;
  toggleTheme(): void | Promise<void>;
  openSettings(): void | Promise<void>;
  checkForUpdates?(): void | Promise<void>;
  closeActiveTab(): void | Promise<void>;
  closeWorkspace(): void | Promise<void>;
  collapseAllFolders(): void | Promise<void>;
  revealWorkspace(): void | Promise<void>;
  reopenClosedTab(): void | Promise<void>;
  nextTab(): void | Promise<void>;
  previousTab(): void | Promise<void>;
  openCommandPalette(mode: CommandPaletteMode): void | Promise<void>;
  openWorkspaceSearch(): void | Promise<void>;
}

export interface FileTreeCommandContext {
  focusedNode: TreeNode | null;
  open(node: TreeNode): void | Promise<void>;
  rename(node: TreeNode): void | Promise<void>;
  trash(node: TreeNode): void | Promise<void>;
  createFolder(node: TreeNode | null): void | Promise<void>;
}

export interface CommandContext {
  view: CommandTarget | null;
  platform: AppPlatform;
  app?: AppCommandActions;
  fileTree?: FileTreeCommandContext;
}

export interface CommandDefinition {
  id: string;
  label: string;
  pinyin?: string;
  icon?: string;
  group: CommandGroup;
  scope: CommandScope;
  glyph?: string;
  keys?: readonly CommandKeyBinding[];
  inSlashMenu?: boolean;
  requiresWorkspace?: boolean;
  requiresOpenTab?: boolean;
  requiresActiveMarkdown?: boolean;
  requiresMultipleTabs?: boolean;
  requiresClosedTab?: boolean;
  formatToolbarState?: "visible" | "hidden";
  run: (context: CommandContext) => boolean;
}
