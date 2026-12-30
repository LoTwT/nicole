import { historyKeymap, redo, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { findControllerForTarget, type FindReplaceController } from "../editor/find";
import type { AppCommandActions, CommandDefinition, CommandKeyBinding, FileTreeCommandContext } from "./types";

export const findCommands: readonly CommandDefinition[] = (
  [
    ["edit.find", "查找", "find search chazhao", [{ key: "Mod-f" }], (c: FindReplaceController) => c.open(false)],
    ["edit.find-replace", "查找并替换", "find replace search chazhaobingti", [{ mac: "Mod-Alt-f", win: "Ctrl-h", linux: "Ctrl-h" }], (c: FindReplaceController) => c.open(true)],
    ["edit.find-next", "下一个匹配", "find next search xiayigepipei", [{ mac: "Mod-g", win: "F3", linux: "F3" }], (c: FindReplaceController) => c.next()],
    ["edit.find-previous", "上一个匹配", "find previous search shangyigepipei", [{ mac: "Shift-Mod-g", win: "Shift-F3", linux: "Shift-F3" }], (c: FindReplaceController) => c.previous()],
  ] as const
).map(([id, label, pinyin, keys, act]): CommandDefinition => ({
  id, label, pinyin, group: "app", scope: "editor", keys,
  run: ({ view }) => {
    const c = findControllerForTarget(view);
    if (!c) return false;
    act(c);
    return true;
  },
}));

export const historyCommands: readonly CommandDefinition[] = ([["edit.undo", "撤销", undo], ["edit.redo", "重做", redo]] as const).map(
  ([id, label, cmd]): CommandDefinition => ({
    id, label, scope: "editor", group: "app",
    keys: historyKeymap.filter((b) => b.run === cmd),
    run: ({ view }) => {
      const editor = view as EditorView | null;
      return !editor || editor.compositionStarted || editor.composing ? false : cmd(view as Parameters<typeof cmd>[0]);
    },
  }),
);

type ZeroArgAppMethod = {
  [K in keyof AppCommandActions]-?: NonNullable<AppCommandActions[K]> extends () => unknown ? K : never;
}[keyof AppCommandActions];
type AppCommandMeta = Omit<CommandDefinition, "id" | "label" | "group" | "scope" | "run">;
type AppAction = ZeroArgAppMethod | ((app: AppCommandActions) => boolean | void);

const appEntry = (id: string, label: string, action: AppAction, meta: AppCommandMeta = {}): CommandDefinition => ({
  id, label, group: "app", scope: "app", ...meta,
  run: ({ app }) => {
    if (!app) return false;
    if (typeof action === "function") return action(app) !== false;
    const fn = app[action];
    if (!fn) return false;
    void fn();
    return true;
  },
});

const treeCmd = (id: string, label: string, keys: readonly CommandKeyBinding[], action: "open" | "rename" | "trash"): CommandDefinition => ({
  id, label, group: "app", scope: "file-tree", keys,
  run: ({ fileTree }) => {
    const node = fileTree?.focusedNode;
    if (!fileTree || !node) return false;
    void fileTree[action](node);
    return true;
  },
});

const specs = (list: readonly [string, string, AppAction, AppCommandMeta?][]) => list.map(([id, label, act, meta]) => appEntry(id, label, act, meta));

export const appCommands: readonly CommandDefinition[] = [
  ...specs([
    ["document.frontmatter", "编辑 Frontmatter", "editFrontmatter", { pinyin: "metadata yaml frontmatter", requiresActiveMarkdown: true }],
    ["document.export-html", "导出 HTML", "exportHTML", { pinyin: "export html daochu", requiresActiveMarkdown: true }],
    ["document.export-pdf", "导出 PDF", "exportPDF", { pinyin: "export pdf daochu", requiresActiveMarkdown: true }],
    ["document.copy-rich-text", "复制为富文本", "copyRichText", { pinyin: "copy rich text fuwenben", requiresActiveMarkdown: true }],
    ["edit.paste-plain", "粘贴为纯文本", "pastePlainText", { pinyin: "paste plain text match style zhantie chunwenben", keys: [{ mac: "Alt-Shift-Mod-v", win: "Shift-Mod-v", linux: "Shift-Mod-v" }], requiresActiveMarkdown: true }],
    ["workspace.cleanup-unused-images", "清理未引用图片", "cleanupUnusedImages", { pinyin: "cleanup unused images assets qingli weiyinyong tupian", requiresWorkspace: true }],
    ["app.open-folder", "打开文件夹", "chooseFolder", { keys: [{ key: "Mod-o" }] }],
    ["app.new-file", "新建文件", "newFile", { keys: [{ key: "Mod-n" }], requiresWorkspace: true }],
    ["app.save", "立即保存", "saveCurrent", { keys: [{ key: "Mod-s" }], requiresActiveMarkdown: true }],
    ["app.close-workspace", "关闭工作区", "closeWorkspace", { requiresWorkspace: true }],
    ["app.collapse-folders", "全部折叠", "collapseAllFolders", { requiresWorkspace: true }],
    ["app.reveal-workspace", "显示工作区文件夹", "revealWorkspace", { pinyin: "reveal workspace finder explorer", requiresWorkspace: true }],
    ["app.show-format-toolbar", "显示格式工具栏", (app) => void app.setFormatToolbarVisible(true), { pinyin: "xianshi geshi gongjulan format toolbar show", formatToolbarState: "hidden" }],
    ["app.hide-format-toolbar", "隐藏格式工具栏", (app) => void app.setFormatToolbarVisible(false), { pinyin: "yincang geshi gongjulan format toolbar hide", formatToolbarState: "visible" }],
    ["app.settings", "设置", "openSettings", { keys: [{ key: "Mod-," }] }],
    ["app.check-for-updates", "检查更新", "checkForUpdates", { pinyin: "jianchagengxin jcgx check for updates update" }],
    ["app.toggle-theme", "切换主题", "toggleTheme"],
    ["nav.quick-open", "快速打开文件", (app) => void app.openCommandPalette("file"), { pinyin: "quick open file", keys: [{ key: "Mod-p" }] }],
    ["nav.command-palette", "命令面板", (app) => void app.openCommandPalette("command"), { pinyin: "command palette", keys: [{ key: "Shift-Mod-p" }] }],
    ["nav.goto-heading", "转到标题", (app) => void app.openCommandPalette("heading"), { pinyin: "goto heading outline", keys: [{ key: "Shift-Mod-o" }] }],
    ["nav.search", "全文搜索", "openWorkspaceSearch", { keys: [{ key: "Shift-Mod-f" }], requiresWorkspace: true }],
    ["nav.toggle-sidebar", "显示或隐藏侧栏", "toggleSidebar", { keys: [{ mac: "Ctrl-Mod-s", win: "Ctrl-Shift-e", linux: "Ctrl-Shift-e" }], requiresWorkspace: true }],
    ["nav.toggle-outline", "显示或隐藏大纲", "toggleOutline", { keys: [{ mac: "Ctrl-Mod-o", win: "Ctrl-Shift-l", linux: "Ctrl-Shift-l" }], requiresActiveMarkdown: true }],
    ["nav.toggle-comparison", "显示或隐藏只读对照", "toggleComparison", { pinyin: "zhidu duizhao wendangduizhao compare split preview readonly", requiresActiveMarkdown: true }],
    ["view.toggle-focus", "切换专注模式", "toggleFocusMode", { pinyin: "zhuanzhu focus paragraph", requiresActiveMarkdown: true }],
    ["view.toggle-typewriter", "切换打字机模式", "toggleTypewriterMode", { pinyin: "daziji typewriter center", requiresActiveMarkdown: true }],
  ]),
  treeCmd("file-tree.open", "打开", [{ mac: "Mod-ArrowDown", win: "Enter", linux: "Enter" }], "open"),
  treeCmd("file-tree.rename", "重命名", [{ mac: "Enter", win: "F2", linux: "F2" }], "rename"),
  treeCmd("file-tree.trash", "移到废纸篓", [{ mac: "Mod-Backspace", win: "Delete", linux: "Delete" }], "trash"),
  {
    id: "file-tree.new-folder", label: "新建文件夹", group: "app", scope: "file-tree", keys: [{ key: "Shift-Mod-n" }],
    run: ({ fileTree }: { fileTree?: FileTreeCommandContext }) => (fileTree ? (void fileTree.createFolder(fileTree.focusedNode), true) : false),
  },
  ...specs([
    ["tab.close", "关闭标签页", "closeActiveTab", { keys: [{ key: "Mod-w" }], requiresOpenTab: true }],
    ["tab.reopen", "重新打开关闭的标签页", "reopenClosedTab", { keys: [{ key: "Shift-Mod-t" }], requiresWorkspace: true, requiresClosedTab: true }],
    ["tab.next", "下一个标签页", "nextTab", { keys: [{ key: "Ctrl-Tab" }, { mac: "Shift-Mod-]", win: "Ctrl-PageDown", linux: "Ctrl-PageDown" }], requiresMultipleTabs: true }],
    ["tab.previous", "上一个标签页", "previousTab", { keys: [{ key: "Ctrl-Shift-Tab" }, { mac: "Shift-Mod-[", win: "Ctrl-PageUp", linux: "Ctrl-PageUp" }], requiresMultipleTabs: true }],
    ["mode.live", "实时预览", (app) => void app.setMode("live"), { keys: [{ mac: "Ctrl-Mod-1", win: "Ctrl-Shift-1", linux: "Ctrl-Shift-1" }] }],
    ["mode.immersive", "沉浸", (app) => void app.setMode("immersive"), { keys: [{ mac: "Ctrl-Mod-2", win: "Ctrl-Shift-2", linux: "Ctrl-Shift-2" }] }],
    ["mode.source", "源码", (app) => void app.setMode("source"), { keys: [{ mac: "Ctrl-Mod-3", win: "Ctrl-Shift-3", linux: "Ctrl-Shift-3" }] }],
  ]),
];
