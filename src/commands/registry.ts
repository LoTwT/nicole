import { isMac, type AppPlatform } from "../app/platform";
import { appCommands, findCommands, historyCommands } from "./app";
import { formatCommands } from "./format";
import { commandBindings, parseKeyBinding, resolveKeyBinding } from "./keybinding-settings";
import type { CommandDefinition, CommandKeyBinding } from "./types";

export { resolveKeyBinding };

export const commandRegistry: readonly CommandDefinition[] = [...formatCommands, ...findCommands, ...appCommands, ...historyCommands];
const byId = new Map(commandRegistry.map((c) => [c.id, c]));

export const getCommand = (id: string, extra: readonly CommandDefinition[] = []): CommandDefinition | undefined =>
  byId.get(id) ?? extra.find((c) => c.id === id);

export const slashCommands = (extra: readonly CommandDefinition[] = []): readonly CommandDefinition[] =>
  [...commandRegistry, ...extra].filter((c) => c.scope === "editor" && c.inSlashMenu);

const SHARED_KEY_LABELS: Record<string, string> = {
  enter: "Enter", backspace: "Backspace", delete: "Delete", tab: "Tab",
  pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End", space: "Space",
};
const KEY_LABELS: Record<string, string> = { ...SHARED_KEY_LABELS, arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→", escape: "Esc" };
const NATIVE_KEY_LABELS: Record<string, string> = { ...SHARED_KEY_LABELS, arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", escape: "Escape" };

export function formatKeyBinding(binding: CommandKeyBinding, platform: AppPlatform): string | null {
  const p = parseKeyBinding(binding, platform);
  if (!p) return null;
  const mac = isMac(platform);
  const lower = p.rawKey.toLowerCase();
  const key = lower === "backspace" && mac ? "⌫" : (KEY_LABELS[lower] ?? (p.rawKey.length === 1 ? p.rawKey.toUpperCase() : p.rawKey));
  const mods = mac
    ? [p.ctrl && "⌃", p.alt && "⌥", p.shift && "⇧", p.meta && "⌘"]
    : [p.ctrl && "Ctrl", p.meta && (platform === "windows" ? "Win" : "Super"), p.alt && "Alt", p.shift && "Shift"];
  return [...mods.filter(Boolean), key].join(mac ? "" : "+");
}

export function formatCommandShortcut(command: CommandDefinition, platform: AppPlatform): string | null {
  for (const b of commandBindings(command)) {
    const text = formatKeyBinding(b, platform);
    if (text) return text;
  }
  return null;
}

export function nativeAccelerator(command: CommandDefinition, platform: AppPlatform): string | null {
  const mac = isMac(platform);
  for (const b of commandBindings(command)) {
    const p = parseKeyBinding(b, platform);
    if (!p) continue;
    const parts = [
      p.ctrl && !(p.mod && !mac) && "Ctrl",
      p.alt && "Alt",
      p.shift && "Shift",
      p.mod ? (mac ? "Cmd" : "CmdOrCtrl") : p.meta && (mac ? "Cmd" : "Super"),
      p.mod && p.meta && !mac && "Super",
      NATIVE_KEY_LABELS[p.rawKey.toLowerCase()] ?? p.rawKey,
    ].filter(Boolean);
    return parts.join("+");
  }
  return null;
}

export const commandShortcut = (id: string, platform: AppPlatform): string => {
  const cmd = byId.get(id);
  return cmd ? (formatCommandShortcut(cmd, platform) ?? "") : "";
};
