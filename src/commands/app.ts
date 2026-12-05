import { historyKeymap, redo, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";

import { findControllerForTarget } from "../editor/find";
import type { CommandDefinition } from "./types";

function openFind(
  context: Parameters<CommandDefinition["run"]>[0],
  replaceVisible: boolean,
): boolean {
  const controller = findControllerForTarget(context.view);
  if (controller === null) return false;
  controller.open(replaceVisible);
  return true;
}

function findDirection(
  context: Parameters<CommandDefinition["run"]>[0],
  direction: 1 | -1,
): boolean {
  const controller = findControllerForTarget(context.view);
  if (controller === null) return false;
  if (direction === 1) controller.next();
  else controller.previous();
  return true;
}

/**
 * Find commands live in the editor scope so the task checkbox can forward
 * Mod-f/Mod-g through the same keymap as ordinary editor focus.
 */
export const findCommands: readonly CommandDefinition[] = [
  {
    id: "edit.find",
    label: "查找",
    pinyin: "find search chazhao",
    group: "app",
    scope: "editor",
    keys: [{ key: "Mod-f" }],
    run: (context) => openFind(context, false),
  },
  {
    id: "edit.find-replace",
    label: "查找并替换",
    pinyin: "find replace search chazhaobingti",
    group: "app",
    scope: "editor",
    keys: [{ mac: "Mod-Alt-f", win: "Ctrl-h", linux: "Ctrl-h" }],
    run: (context) => openFind(context, true),
  },
  {
    id: "edit.find-next",
    label: "下一个匹配",
    pinyin: "find next search xiayigepipei",
    group: "app",
    scope: "editor",
    keys: [{ mac: "Mod-g", win: "F3", linux: "F3" }],
    run: (context) => findDirection(context, 1),
  },
  {
    id: "edit.find-previous",
    label: "上一个匹配",
    pinyin: "find previous search shangyigepipei",
    group: "app",
    scope: "editor",
    keys: [{ mac: "Shift-Mod-g", win: "Shift-F3", linux: "Shift-F3" }],
    run: (context) => findDirection(context, -1),
  },
];

function composing(view: unknown) {
  const editor = view as EditorView;
  return editor.compositionStarted || editor.composing;
}

export const historyCommands: readonly CommandDefinition[] = [
  {
    id: "edit.undo",
    label: "撤销",
    scope: "editor",
    group: "app",
    keys: historyKeymap.filter((binding) => binding.run === undo),
    run: ({ view }) =>
      view === null || composing(view)
        ? false
        : undo(view as Parameters<typeof undo>[0]),
  },
  {
    id: "edit.redo",
    label: "重做",
    scope: "editor",
    group: "app",
    keys: historyKeymap.filter((binding) => binding.run === redo),
    run: ({ view }) =>
      view === null || composing(view)
        ? false
        : redo(view as Parameters<typeof redo>[0]),
  },
];

/**
 * Commands handled by the application shell. Actions arrive through the
 * command context so the registry stays static and testable.
 */
export const appCommands: readonly CommandDefinition[] = [
  ...([
    ["document.frontmatter", "编辑 Frontmatter", "editFrontmatter", "metadata yaml frontmatter"],
    ["document.export-html", "导出 HTML", "exportHTML", "export html daochu"],
    ["document.export-pdf", "导出 PDF", "exportPDF", "export pdf daochu"],
    ["document.copy-rich-text", "复制为富文本", "copyRichText", "copy rich text fuwenben"],
  ] as const).map(([id, label, action, pinyin]): CommandDefinition => ({
    id, label, pinyin, group: "app", scope: "app", requiresActiveMarkdown: true,
    run: ({ app }) => { if (!app?.[action]) return false; void app[action](); return true; },
  })),
  {
    id: "edit.paste-plain",
    label: "粘贴为纯文本",
    pinyin: "paste plain text match style zhantie chunwenben",
    group: "app",
    scope: "app",
    keys: [{ mac: "Alt-Shift-Mod-v", win: "Shift-Mod-v", linux: "Shift-Mod-v" }],
    requiresActiveMarkdown: true,
    run: ({ app }) => {
      if (!app?.pastePlainText) return false;
      void app.pastePlainText();
      return true;
    },
  },
  {
    id: "workspace.cleanup-unused-images",
    label: "清理未引用图片",
    pinyin: "cleanup unused images assets qingli weiyinyong tupian",
    group: "app",
    scope: "app",
    requiresWorkspace: true,
    run: ({ app }) => {
      if (!app?.cleanupUnusedImages) return false;
      void app.cleanupUnusedImages();
      return true;
    },
  },
  {
    id: "app.open-folder",
    label: "打开文件夹",
    group: "app",
    scope: "app",
    keys: [{ key: "Mod-o" }],
    run: ({ app }) => {
      void app?.chooseFolder();
      return app !== undefined;
    },
  },
  {
    id: "app.new-file",
    label: "新建文件",
    group: "app",
    scope: "app",
    keys: [{ key: "Mod-n" }],
    requiresWorkspace: true,
    run: ({ app }) => {
      void app?.newFile();
      return app !== undefined;
    },
  },
  {
    id: "app.save",
    label: "立即保存",
    group: "app",
    scope: "app",
    keys: [{ key: "Mod-s" }],
    requiresActiveMarkdown: true,
    run: ({ app }) => {
      void app?.saveCurrent();
      return app !== undefined;
    },
  },
  {
    id: "app.close-workspace",
    label: "关闭工作区",
    group: "app",
    scope: "app",
    requiresWorkspace: true,
    run: ({ app }) => {
      void app?.closeWorkspace();
      return app !== undefined;
    },
  },
  {
    id: "app.collapse-folders",
    label: "全部折叠",
    group: "app",
    scope: "app",
    requiresWorkspace: true,
    run: ({ app }) => {
      void app?.collapseAllFolders();
      return app !== undefined;
    },
  },
  {
    id: "app.reveal-workspace",
    label: "显示工作区文件夹",
    pinyin: "reveal workspace finder explorer",
    group: "app",
    scope: "app",
    requiresWorkspace: true,
    run: ({ app }) => {
      void app?.revealWorkspace();
      return app !== undefined;
    },
  },
  {
    id: "app.show-format-toolbar",
    label: "显示格式工具栏",
    pinyin: "xianshi geshi gongjulan format toolbar show",
    group: "app",
    scope: "app",
    formatToolbarState: "hidden",
    run: ({ app }) => {
      void app?.setFormatToolbarVisible(true);
      return app !== undefined;
    },
  },
  {
    id: "app.hide-format-toolbar",
    label: "隐藏格式工具栏",
    pinyin: "yincang geshi gongjulan format toolbar hide",
    group: "app",
    scope: "app",
    formatToolbarState: "visible",
    run: ({ app }) => {
      void app?.setFormatToolbarVisible(false);
      return app !== undefined;
    },
  },
  {
    id: "app.settings",
    label: "设置",
    group: "app",
    scope: "app",
    keys: [{ key: "Mod-," }],
    run: ({ app }) => {
      void app?.openSettings();
      return app !== undefined;
    },
  },
  {
    id: "app.check-for-updates",
    label: "检查更新",
    pinyin: "jianchagengxin jcgx check for updates update",
    group: "app",
    scope: "app",
    run: ({ app }) => {
      if (!app?.checkForUpdates) return false;
      void app.checkForUpdates();
      return true;
    },
  },
  {
    id: "app.toggle-theme",
    label: "切换主题",
    group: "app",
    scope: "app",
    run: ({ app }) => {
      void app?.toggleTheme();
      return app !== undefined;
    },
  },
  {
    id: "nav.quick-open",
    label: "快速打开文件",
    pinyin: "quick open file",
    group: "app",
    scope: "app",
    keys: [{ key: "Mod-p" }],
    run: ({ app }) => {
      void app?.openCommandPalette("file");
      return app !== undefined;
    },
  },
  {
    id: "nav.command-palette",
    label: "命令面板",
    pinyin: "command palette",
    group: "app",
    scope: "app",
    keys: [{ key: "Shift-Mod-p" }],
    run: ({ app }) => {
      void app?.openCommandPalette("command");
      return app !== undefined;
    },
  },
  {
    id: "nav.goto-heading",
    label: "转到标题",
    pinyin: "goto heading outline",
    group: "app",
    scope: "app",
    keys: [{ key: "Shift-Mod-o" }],
    run: ({ app }) => {
      void app?.openCommandPalette("heading");
      return app !== undefined;
    },
  },
  {
    id: "nav.search",
    label: "全文搜索",
    group: "app",
    scope: "app",
    keys: [{ key: "Shift-Mod-f" }],
    requiresWorkspace: true,
    run: ({ app }) => {
      void app?.openWorkspaceSearch();
      return app !== undefined;
    },
  },
  {
    id: "nav.toggle-sidebar",
    label: "显示或隐藏侧栏",
    group: "app",
    scope: "app",
    keys: [
      { mac: "Ctrl-Mod-s", win: "Ctrl-Shift-e", linux: "Ctrl-Shift-e" },
    ],
    requiresWorkspace: true,
    run: ({ app }) => {
      void app?.toggleSidebar();
      return app !== undefined;
    },
  },
  {
    id: "nav.toggle-outline",
    label: "显示或隐藏大纲",
    group: "app",
    scope: "app",
    keys: [
      { mac: "Ctrl-Mod-o", win: "Ctrl-Shift-l", linux: "Ctrl-Shift-l" },
    ],
    requiresActiveMarkdown: true,
    run: ({ app }) => {
      void app?.toggleOutline();
      return app !== undefined;
    },
  },
  {
    id: "app.toggle-backlinks",
    label: "反向链接",
    pinyin: "fanxianglianjie backlinks links yinyong",
    group: "app",
    scope: "app",
    requiresActiveMarkdown: true,
    run: ({ app }) => {
      if (!app?.toggleBacklinks) return false;
      void app.toggleBacklinks();
      return true;
    },
  },
  {
    id: "nav.toggle-comparison",
    label: "显示或隐藏只读对照",
    pinyin: "zhidu duizhao wendangduizhao compare split preview readonly",
    group: "app",
    scope: "app",
    requiresActiveMarkdown: true,
    run: ({ app }) => {
      if (!app?.toggleComparison) return false;
      void app.toggleComparison();
      return true;
    },
  },
  {
    id: "view.toggle-focus",
    label: "切换专注模式",
    pinyin: "zhuanzhu focus paragraph",
    group: "app",
    scope: "app",
    requiresActiveMarkdown: true,
    run: ({ app }) => {
      if (!app?.toggleFocusMode) return false;
      void app.toggleFocusMode();
      return true;
    },
  },
  {
    id: "view.toggle-typewriter",
    label: "切换打字机模式",
    pinyin: "daziji typewriter center",
    group: "app",
    scope: "app",
    requiresActiveMarkdown: true,
    run: ({ app }) => {
      if (!app?.toggleTypewriterMode) return false;
      void app.toggleTypewriterMode();
      return true;
    },
  },
  {
    id: "file-tree.open",
    label: "打开",
    group: "app",
    scope: "file-tree",
    keys: [{ mac: "Mod-ArrowDown", win: "Enter", linux: "Enter" }],
    run: ({ fileTree }) => {
      const node = fileTree?.focusedNode;
      if (!fileTree || !node) return false;
      void fileTree.open(node);
      return true;
    },
  },
  {
    id: "file-tree.rename",
    label: "重命名",
    group: "app",
    scope: "file-tree",
    keys: [{ mac: "Enter", win: "F2", linux: "F2" }],
    run: ({ fileTree }) => {
      const node = fileTree?.focusedNode;
      if (!fileTree || !node) return false;
      void fileTree.rename(node);
      return true;
    },
  },
  {
    id: "file-tree.trash",
    label: "移到废纸篓",
    group: "app",
    scope: "file-tree",
    keys: [{ mac: "Mod-Backspace", win: "Delete", linux: "Delete" }],
    run: ({ fileTree }) => {
      const node = fileTree?.focusedNode;
      if (!fileTree || !node) return false;
      void fileTree.trash(node);
      return true;
    },
  },
  {
    id: "file-tree.new-folder",
    label: "新建文件夹",
    group: "app",
    scope: "file-tree",
    keys: [{ key: "Shift-Mod-n" }],
    run: ({ fileTree }) => {
      if (!fileTree) return false;
      void fileTree.createFolder(fileTree.focusedNode);
      return true;
    },
  },
  {
    id: "tab.close",
    label: "关闭标签页",
    group: "app",
    scope: "app",
    keys: [{ key: "Mod-w" }],
    requiresOpenTab: true,
    run: ({ app }) => {
      void app?.closeActiveTab();
      return app !== undefined;
    },
  },
  {
    id: "tab.reopen",
    label: "重新打开关闭的标签页",
    group: "app",
    scope: "app",
    keys: [{ key: "Shift-Mod-t" }],
    requiresWorkspace: true,
    requiresClosedTab: true,
    run: ({ app }) => {
      void app?.reopenClosedTab();
      return app !== undefined;
    },
  },
  {
    id: "tab.next",
    label: "下一个标签页",
    group: "app",
    scope: "app",
    keys: [
      { key: "Ctrl-Tab" },
      { mac: "Shift-Mod-]", win: "Ctrl-PageDown", linux: "Ctrl-PageDown" },
    ],
    requiresMultipleTabs: true,
    run: ({ app }) => {
      void app?.nextTab();
      return app !== undefined;
    },
  },
  {
    id: "tab.previous",
    label: "上一个标签页",
    group: "app",
    scope: "app",
    keys: [
      { key: "Ctrl-Shift-Tab" },
      { mac: "Shift-Mod-[", win: "Ctrl-PageUp", linux: "Ctrl-PageUp" },
    ],
    requiresMultipleTabs: true,
    run: ({ app }) => {
      void app?.previousTab();
      return app !== undefined;
    },
  },
  {
    id: "mode.live",
    label: "实时预览",
    group: "app",
    scope: "app",
    keys: [
      { mac: "Ctrl-Mod-1", win: "Ctrl-Shift-1", linux: "Ctrl-Shift-1" },
    ],
    run: ({ app }) => {
      void app?.setMode("live");
      return app !== undefined;
    },
  },
  {
    id: "mode.immersive",
    label: "沉浸",
    group: "app",
    scope: "app",
    keys: [
      { mac: "Ctrl-Mod-2", win: "Ctrl-Shift-2", linux: "Ctrl-Shift-2" },
    ],
    run: ({ app }) => {
      void app?.setMode("immersive");
      return app !== undefined;
    },
  },
  {
    id: "mode.source",
    label: "源码",
    group: "app",
    scope: "app",
    keys: [
      { mac: "Ctrl-Mod-3", win: "Ctrl-Shift-3", linux: "Ctrl-Shift-3" },
    ],
    run: ({ app }) => {
      void app?.setMode("source");
      return app !== undefined;
    },
  },
];
