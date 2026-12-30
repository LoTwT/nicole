import type { AppPlatform } from "../app/platform";
import { commandBindings } from "./keybinding-settings";
import { formatKeyBinding } from "./registry";
import type { CommandDefinition } from "./types";

export const ESCAPE_HELP = { eventKey: "Escape", displayKey: "Esc", label: "关闭最上层浮层" } as const;

type ShortcutSectionID = "edit" | "file" | "navigation" | "file-tree" | "tab" | "mode" | "find" | "format" | "paragraph" | "insert";
export interface ShortcutEntry { id: string; label: string; keys: readonly string[] }

export const SHORTCUT_SECTION_LABELS: Record<ShortcutSectionID, string> = {
  edit: "编辑", file: "文件", navigation: "导航", "file-tree": "文件树", tab: "标签页",
  mode: "模式", find: "查找", format: "格式", paragraph: "段落", insert: "插入",
};

const SECTION_ORDER = Object.keys(SHORTCUT_SECTION_LABELS) as readonly ShortcutSectionID[];
const PREFIX_SECTIONS: readonly [string, ShortcutSectionID][] = [
  ["edit.find", "find"], ["insert.", "insert"], ["file-tree.", "file-tree"], ["tab.", "tab"], ["mode.", "mode"], ["nav.", "navigation"],
];

function sectionFor({ id, group }: CommandDefinition): ShortcutSectionID {
  if (id === "edit.undo" || id === "edit.redo" || id === "edit.paste-plain") return "edit";
  if (id.startsWith("format.")) return group === "paragraph" ? "paragraph" : "format";
  return PREFIX_SECTIONS.find(([prefix]) => id.startsWith(prefix))?.[1] ?? "file";
}

export function shortcutSections(
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
  options: { includeUnbound?: boolean } = {},
) {
  const grouped = new Map<ShortcutSectionID, ShortcutEntry[]>();
  for (const cmd of commands) {
    const keys = commandBindings(cmd).map((b) => formatKeyBinding(b, platform)).filter((k): k is string => k !== null);
    if (!keys.length && !options.includeUnbound) continue;
    const sec = sectionFor(cmd);
    const list = grouped.get(sec) ?? [];
    list.push({ id: cmd.id, label: cmd.label, keys });
    grouped.set(sec, list);
  }
  return SECTION_ORDER.flatMap((id) => {
    const entries = grouped.get(id);
    return entries ? [{ id, label: SHORTCUT_SECTION_LABELS[id], entries }] : [];
  });
}
