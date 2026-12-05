import type { AppPlatform } from "../app/platform";
import { commandBindings } from "./keybinding-settings";
import { formatKeyBinding } from "./registry";
import type { CommandDefinition } from "./types";

/**
 * Escape is not a registered application command: the window handler and the
 * open overlays each compare the browser event key directly. Keeping the
 * handler key and its read-only settings help entry together avoids a second
 * shortcut table.
 */
export const ESCAPE_HELP = {
  eventKey: "Escape",
  displayKey: "Esc",
  label: "关闭最上层浮层",
} as const;

export type ShortcutSectionID =
  | "edit"
  | "file"
  | "navigation"
  | "file-tree"
  | "tab"
  | "mode"
  | "find"
  | "format"
  | "paragraph"
  | "insert";

export interface ShortcutEntry {
  id: string;
  label: string;
  /** Every binding that resolves on the current platform, in registry order. */
  keys: readonly string[];
}

export interface ShortcutSection {
  id: ShortcutSectionID;
  label: string;
  entries: readonly ShortcutEntry[];
}

export const SHORTCUT_SECTION_LABELS: Record<ShortcutSectionID, string> = {
  edit: "编辑",
  file: "文件",
  navigation: "导航",
  "file-tree": "文件树",
  tab: "标签页",
  mode: "模式",
  find: "查找",
  format: "格式",
  paragraph: "段落",
  insert: "插入",
};

const SECTION_ORDER: readonly ShortcutSectionID[] = [
  "edit",
  "file",
  "navigation",
  "file-tree",
  "tab",
  "mode",
  "find",
  "format",
  "paragraph",
  "insert",
];

/**
 * Presentation grouping only. Labels and keys stay in the registry; a command
 * with no default key never creates a row.
 */
export function shortcutSectionFor(
  command: CommandDefinition,
): ShortcutSectionID {
  if (
    command.id === "edit.undo" ||
    command.id === "edit.redo" ||
    command.id === "edit.paste-plain"
  )
    return "edit";
  if (command.id.startsWith("edit.find")) return "find";
  if (command.id.startsWith("format.")) {
    return command.group === "paragraph" ? "paragraph" : "format";
  }
  if (command.id.startsWith("insert.")) return "insert";
  if (command.id.startsWith("file-tree.")) return "file-tree";
  if (command.id.startsWith("tab.")) return "tab";
  if (command.id.startsWith("mode.")) return "mode";
  if (command.id.startsWith("nav.")) return "navigation";
  return "file";
}

/** Lists every current-platform binding, including second bindings. */
export function shortcutSections(
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
  options: { includeUnbound?: boolean } = {},
): ShortcutSection[] {
  const grouped = new Map<ShortcutSectionID, ShortcutEntry[]>();
  for (const command of commands) {
    const keys = commandBindings(command)
      .map((binding) => formatKeyBinding(binding, platform))
      .filter((key): key is string => key !== null);
    if (keys.length === 0 && !options.includeUnbound) continue;
    const section = shortcutSectionFor(command);
    const entries = grouped.get(section) ?? [];
    entries.push({ id: command.id, label: command.label, keys });
    grouped.set(section, entries);
  }
  return SECTION_ORDER.flatMap((id) => {
    const entries = grouped.get(id);
    return entries === undefined
      ? []
      : [{ id, label: SHORTCUT_SECTION_LABELS[id], entries }];
  });
}
