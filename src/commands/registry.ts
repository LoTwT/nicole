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

/**
 * The only command registry. Slash commands, keymaps, context menus, hints and
 * the future command palette and formatting toolbar read from this list.
 */
export const commandRegistry: readonly CommandDefinition[] = [
  ...formatCommands,
  ...findCommands,
  ...appCommands,
  ...historyCommands,
];

const byId = new Map(commandRegistry.map((command) => [command.id, command]));

/**
 * Resolves an id against the static registry and one dynamic snapshot. The
 * page uses this for commands it saw in a menu; a static id wins, so a
 * workspace template can never replace a built-in command.
 */
export function getCommand(
  id: string,
  extra: readonly CommandDefinition[] = [],
): CommandDefinition | undefined {
  return byId.get(id) ?? extra.find((command) => command.id === id);
}

/**
 * Slash entries from the static registry plus the current workspace snapshot.
 * The caller passes the snapshot; the registry remains the only place that
 * decides which commands may appear in a menu.
 */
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

/** Converts one CodeMirror key binding to platform shortcut text. */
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
    // `Mod` is Ctrl on Windows and Linux, so it shares the first slot.
    if (parsed.ctrl || parsed.meta) parts.push("Ctrl");
    if (parsed.alt) parts.push("Alt");
    if (parsed.shift) parts.push("Shift");
  }
  parts.push(displayKeyName(parsed.rawKey, platform));
  return mac ? parts.join("") : parts.join("+");
}

/** Shortcut text for the first binding that exists on the platform. */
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

/**
 * Converts a registry binding to MyGo's native accelerator syntax. The native
 * application menu reads this value from the page, so it has no second key
 * table of its own.
 */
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

/**
 * Shortcut text for an entry in the registry. Callers use this instead of
 * spelling keys themselves, so hints, menus and tests share one formatter.
 */
export function commandShortcut(id: string, platform: AppPlatform): string {
  const command = byId.get(id);
  return command ? (formatCommandShortcut(command, platform) ?? "") : "";
}
