import { isMac, type AppPlatform } from "../app/platform";
import { appCommands, findCommands, historyCommands } from "./app";
import { formatCommands } from "./format";
import {
  commandBindings,
  parseKeyBinding,
  resolveKeyBinding,
} from "./keybinding-settings";
import type { CommandDefinition, CommandKeyBinding } from "./types";

export { resolveKeyBinding };

export const commandRegistry: readonly CommandDefinition[] = [
  ...formatCommands,
  ...findCommands,
  ...appCommands,
  ...historyCommands,
];

const byId = new Map(commandRegistry.map((command) => [command.id, command]));

export function getCommand(
  id: string,
  extra: readonly CommandDefinition[] = [],
): CommandDefinition | undefined {
  return byId.get(id) ?? extra.find((command) => command.id === id);
}

export function slashCommands(
  extra: readonly CommandDefinition[] = [],
): readonly CommandDefinition[] {
  return [...commandRegistry, ...extra].filter(
    (command) => command.scope === "editor" && command.inSlashMenu,
  );
}

const KEY_LABELS: Record<string, string> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  enter: "Enter",
  escape: "Esc",
  backspace: "Backspace",
  delete: "Delete",
  tab: "Tab",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  space: "Space",
};

function displayKeyName(part: string, platform: AppPlatform): string {
  const known = KEY_LABELS[part.toLowerCase()];
  if (known) {
    if (part.toLowerCase() === "backspace" && isMac(platform)) return "⌫";
    return known;
  }
  if (part.length === 1) return part.toUpperCase();
  return part;
}

export function formatKeyBinding(
  binding: CommandKeyBinding,
  platform: AppPlatform,
): string | null {
  const parsed = parseKeyBinding(binding, platform);
  if (parsed === null) return null;

  const mac = isMac(platform);
  const parts: string[] = [];
  if (mac) {
    if (parsed.ctrl) parts.push("⌃");
    if (parsed.alt) parts.push("⌥");
    if (parsed.shift) parts.push("⇧");
    if (parsed.meta) parts.push("⌘");
  } else {
    if (parsed.ctrl || parsed.meta) parts.push("Ctrl");
    if (parsed.alt) parts.push("Alt");
    if (parsed.shift) parts.push("Shift");
  }
  parts.push(displayKeyName(parsed.rawKey, platform));
  return mac ? parts.join("") : parts.join("+");
}

export function formatCommandShortcut(
  command: CommandDefinition,
  platform: AppPlatform,
): string | null {
  for (const binding of commandBindings(command)) {
    const text = formatKeyBinding(binding, platform);
    if (text) return text;
  }
  return null;
}

const NATIVE_KEY_LABELS: Record<string, string> = {
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  enter: "Enter",
  escape: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  tab: "Tab",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  space: "Space",
};

export function nativeAccelerator(
  command: CommandDefinition,
  platform: AppPlatform,
): string | null {
  for (const binding of commandBindings(command)) {
    const parsed = parseKeyBinding(binding, platform);
    if (parsed === null) continue;
    const parts: string[] = [];
    if (parsed.ctrl && !(parsed.mod && !isMac(platform))) parts.push("Ctrl");
    if (parsed.alt) parts.push("Alt");
    if (parsed.shift) parts.push("Shift");
    if (parsed.mod) {
      parts.push(isMac(platform) ? "Cmd" : "CmdOrCtrl");
    } else if (parsed.meta) {
      parts.push("Cmd");
    }
    const label = NATIVE_KEY_LABELS[parsed.rawKey.toLowerCase()] ?? parsed.rawKey;
    parts.push(label);
    return parts.join("+");
  }
  return null;
}

export function commandShortcut(id: string, platform: AppPlatform): string {
  const command = byId.get(id);
  return command ? (formatCommandShortcut(command, platform) ?? "") : "";
}
