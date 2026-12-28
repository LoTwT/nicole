import { historyKeymap, redo, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";

import { findControllerForTarget } from "../editor/find";
import type {
  AppCommandActions,
  CommandDefinition,
  CommandKeyBinding,
  FileTreeCommandContext,
} from "./types";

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

export const historyCommands: readonly CommandDefinition[] = (
  [
    ["edit.undo", "撤销", undo],
    ["edit.redo", "重做", redo],
  ] as const
).map(([id, label, command]): CommandDefinition => ({
  id,
  label,
  scope: "editor",
  group: "app",
  keys: historyKeymap.filter((binding) => binding.run === command),
  run: ({ view }) =>
    view === null || composing(view)
      ? false
      : command(view as Parameters<typeof command>[0]),
}));

type ZeroArgAppMethod = {
  [K in keyof AppCommandActions]-?: NonNullable<AppCommandActions[K]> extends () => unknown
    ? K
    : never;
}[keyof AppCommandActions];

type AppCommandMeta = Omit<CommandDefinition, "id" | "label" | "group" | "scope" | "run">;

function appCmd(
  id: string,
  label: string,
  run: (app: AppCommandActions) => boolean | void,
  meta: AppCommandMeta = {},
): CommandDefinition {
  return {
    id,
    label,
    group: "app",
    scope: "app",
    ...meta,
    run: ({ app }) => {
      if (!app) return false;
      const result = run(app);
      return result !== false;
    },
  };
}

function appMethodCmd(
  id: string,
  label: string,
  method: ZeroArgAppMethod,
  meta: AppCommandMeta = {},
): CommandDefinition {
  return appCmd(
    id,
    label,
    (app) => {
      const fn = app[method];
      if (!fn) return false;
      void fn();
      return true;
    },
    meta,
  );
}

function treeCmd(
  id: string,
  label: string,
  keys: readonly CommandKeyBinding[],
  action: "open" | "rename" | "trash",
): CommandDefinition {
  return {
    id,
    label,
    group: "app",
    scope: "file-tree",
    keys,
    run: ({ fileTree }) => {
      const node = fileTree?.focusedNode;
      if (!fileTree || !node) return false;
      void fileTree[action](node);
      return true;
    },
  };
}

export const appCommands: readonly CommandDefinition[] = [
  appMethodCmd("document.frontmatter", "编辑 Frontmatter", "editFrontmatter", {
    pinyin: "metadata yaml frontmatter",
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("document.export-html", "导出 HTML", "exportHTML", {
    pinyin: "export html daochu",
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("document.export-pdf", "导出 PDF", "exportPDF", {
    pinyin: "export pdf daochu",
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("document.copy-rich-text", "复制为富文本", "copyRichText", {
    pinyin: "copy rich text fuwenben",
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("edit.paste-plain", "粘贴为纯文本", "pastePlainText", {
    pinyin: "paste plain text match style zhantie chunwenben",
    keys: [{ mac: "Alt-Shift-Mod-v", win: "Shift-Mod-v", linux: "Shift-Mod-v" }],
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("workspace.cleanup-unused-images", "清理未引用图片", "cleanupUnusedImages", {
    pinyin: "cleanup unused images assets qingli weiyinyong tupian",
    requiresWorkspace: true,
  }),
  appMethodCmd("app.open-folder", "打开文件夹", "chooseFolder", {
    keys: [{ key: "Mod-o" }],
  }),
  appMethodCmd("app.new-file", "新建文件", "newFile", {
    keys: [{ key: "Mod-n" }],
    requiresWorkspace: true,
  }),
  appMethodCmd("app.save", "立即保存", "saveCurrent", {
    keys: [{ key: "Mod-s" }],
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("app.close-workspace", "关闭工作区", "closeWorkspace", {
    requiresWorkspace: true,
  }),
  appMethodCmd("app.collapse-folders", "全部折叠", "collapseAllFolders", {
    requiresWorkspace: true,
  }),
  appMethodCmd("app.reveal-workspace", "显示工作区文件夹", "revealWorkspace", {
    pinyin: "reveal workspace finder explorer",
    requiresWorkspace: true,
  }),
  appCmd("app.show-format-toolbar", "显示格式工具栏", (app) => {
    void app.setFormatToolbarVisible(true);
  }, {
    pinyin: "xianshi geshi gongjulan format toolbar show",
    formatToolbarState: "hidden",
  }),
  appCmd("app.hide-format-toolbar", "隐藏格式工具栏", (app) => {
    void app.setFormatToolbarVisible(false);
  }, {
    pinyin: "yincang geshi gongjulan format toolbar hide",
    formatToolbarState: "visible",
  }),
  appMethodCmd("app.settings", "设置", "openSettings", {
    keys: [{ key: "Mod-," }],
  }),
  appMethodCmd("app.check-for-updates", "检查更新", "checkForUpdates", {
    pinyin: "jianchagengxin jcgx check for updates update",
  }),
  appMethodCmd("app.toggle-theme", "切换主题", "toggleTheme"),
  appCmd("nav.quick-open", "快速打开文件", (app) => {
    void app.openCommandPalette("file");
  }, { pinyin: "quick open file", keys: [{ key: "Mod-p" }] }),
  appCmd("nav.command-palette", "命令面板", (app) => {
    void app.openCommandPalette("command");
  }, { pinyin: "command palette", keys: [{ key: "Shift-Mod-p" }] }),
  appCmd("nav.goto-heading", "转到标题", (app) => {
    void app.openCommandPalette("heading");
  }, { pinyin: "goto heading outline", keys: [{ key: "Shift-Mod-o" }] }),
  appMethodCmd("nav.search", "全文搜索", "openWorkspaceSearch", {
    keys: [{ key: "Shift-Mod-f" }],
    requiresWorkspace: true,
  }),
  appMethodCmd("nav.toggle-sidebar", "显示或隐藏侧栏", "toggleSidebar", {
    keys: [{ mac: "Ctrl-Mod-s", win: "Ctrl-Shift-e", linux: "Ctrl-Shift-e" }],
    requiresWorkspace: true,
  }),
  appMethodCmd("nav.toggle-outline", "显示或隐藏大纲", "toggleOutline", {
    keys: [{ mac: "Ctrl-Mod-o", win: "Ctrl-Shift-l", linux: "Ctrl-Shift-l" }],
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("nav.toggle-comparison", "显示或隐藏只读对照", "toggleComparison", {
    pinyin: "zhidu duizhao wendangduizhao compare split preview readonly",
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("view.toggle-focus", "切换专注模式", "toggleFocusMode", {
    pinyin: "zhuanzhu focus paragraph",
    requiresActiveMarkdown: true,
  }),
  appMethodCmd("view.toggle-typewriter", "切换打字机模式", "toggleTypewriterMode", {
    pinyin: "daziji typewriter center",
    requiresActiveMarkdown: true,
  }),
  treeCmd("file-tree.open", "打开", [{ mac: "Mod-ArrowDown", win: "Enter", linux: "Enter" }], "open"),
  treeCmd("file-tree.rename", "重命名", [{ mac: "Enter", win: "F2", linux: "F2" }], "rename"),
  treeCmd("file-tree.trash", "移到废纸篓", [{ mac: "Mod-Backspace", win: "Delete", linux: "Delete" }], "trash"),
  {
    id: "file-tree.new-folder",
    label: "新建文件夹",
    group: "app",
    scope: "file-tree",
    keys: [{ key: "Shift-Mod-n" }],
    run: ({ fileTree }: { fileTree?: FileTreeCommandContext }) => {
      if (!fileTree) return false;
      void fileTree.createFolder(fileTree.focusedNode);
      return true;
    },
  },
  appMethodCmd("tab.close", "关闭标签页", "closeActiveTab", {
    keys: [{ key: "Mod-w" }],
    requiresOpenTab: true,
  }),
  appMethodCmd("tab.reopen", "重新打开关闭的标签页", "reopenClosedTab", {
    keys: [{ key: "Shift-Mod-t" }],
    requiresWorkspace: true,
    requiresClosedTab: true,
  }),
  appMethodCmd("tab.next", "下一个标签页", "nextTab", {
    keys: [
      { key: "Ctrl-Tab" },
      { mac: "Shift-Mod-]", win: "Ctrl-PageDown", linux: "Ctrl-PageDown" },
    ],
    requiresMultipleTabs: true,
  }),
  appMethodCmd("tab.previous", "上一个标签页", "previousTab", {
    keys: [
      { key: "Ctrl-Shift-Tab" },
      { mac: "Shift-Mod-[", win: "Ctrl-PageUp", linux: "Ctrl-PageUp" },
    ],
    requiresMultipleTabs: true,
  }),
  ...(
    [
      ["mode.live", "实时预览", "live", "1"],
      ["mode.immersive", "沉浸", "immersive", "2"],
      ["mode.source", "源码", "source", "3"],
    ] as const
  ).map(([id, label, mode, digit]) =>
    appCmd(id, label, (app) => {
      void app.setMode(mode);
    }, {
      keys: [{ mac: `Ctrl-Mod-${digit}`, win: `Ctrl-Shift-${digit}`, linux: `Ctrl-Shift-${digit}` }],
    }),
  ),
];
