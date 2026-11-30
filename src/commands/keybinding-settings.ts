import type { AppPlatform } from "../app/platform";
import type { CommandDefinition, CommandKeyBinding } from "./types";

export interface ParsedKeyBinding {
  /** Original key segment from the binding string (e.g. `"ArrowDown"`, `"-"`, `"b"`). */
  readonly rawKey: string;
  /** Canonical lowercase key name for keyboard event matching. */
  readonly key: string;
  readonly meta: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** True when the binding used the platform-abstract `Mod` modifier. */
  readonly mod: boolean;
}

export function resolveKeyBinding(
  binding: CommandKeyBinding,
  platform: AppPlatform,
): string | null {
  if (platform === "macos") return binding.mac ?? binding.key ?? null;
  if (platform === "windows") return binding.win ?? binding.key ?? null;
  return binding.linux ?? binding.key ?? null;
}

export function canonicalKeyName(name: string): string {
  let value = name;
  if (value === "Space") value = " ";
  if (value === "Esc") value = "Escape";
  if (value === "Del") value = "Delete";
  if (value === "Left") value = "ArrowLeft";
  if (value === "Right") value = "ArrowRight";
  if (value === "Up") value = "ArrowUp";
  if (value === "Down") value = "ArrowDown";
  return value.toLowerCase();
}

/**
 * Parses a single CodeMirror key string (including dash keys like `Mod--`).
 * `Mod` resolves to `meta` on macOS and `ctrl` on Windows/Linux.
 */
export function parseKeyString(
  raw: string,
  platform: AppPlatform,
  options: { allowShortModifiers?: boolean } = {},
): ParsedKeyBinding | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/-(?!$)/);
  const rawKey = parts.pop();
  if (!rawKey) return null;

  const allowShort = options.allowShortModifiers ?? true;
  let meta = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let mod = false;
  for (const part of parts) {
    switch (part.toLowerCase()) {
      case "cmd":
      case "meta":
        meta = true;
        break;
      case "m":
        if (!allowShort) return null;
        meta = true;
        break;
      case "alt":
      case "option":
        alt = true;
        break;
      case "a":
        if (!allowShort) return null;
        alt = true;
        break;
      case "ctrl":
      case "control":
        ctrl = true;
        break;
      case "c":
        if (!allowShort) return null;
        ctrl = true;
        break;
      case "shift":
        shift = true;
        break;
      case "s":
        if (!allowShort) return null;
        shift = true;
        break;
      case "mod":
        mod = true;
        if (platform === "macos") {
          meta = true;
        } else {
          ctrl = true;
        }
        break;
      default:
        return null;
    }
  }
  return {
    rawKey,
    key: canonicalKeyName(rawKey),
    meta,
    ctrl,
    alt,
    shift,
    mod,
  };
}

/**
 * Resolves a platform-specific binding and parses it into modifiers + key.
 */
export function parseKeyBinding(
  binding: CommandKeyBinding,
  platform: AppPlatform,
): ParsedKeyBinding | null {
  const resolved = resolveKeyBinding(binding, platform);
  return resolved ? parseKeyString(resolved, platform) : null;
}

let overrides: Readonly<Record<string, string>> = {};
let observe = () => {};

/** UI consumers can track changes without making the command layer depend on Vue. */
export function setCommandKeybindings(
  value: Readonly<Record<string, string>>,
  onRead: () => void = () => {},
) {
  overrides = { ...value };
  observe = onRead;
}
export function commandBindings(
  command: CommandDefinition,
): readonly CommandKeyBinding[] {
  observe();
  const value = overrides[command.id];
  return value === undefined
    ? (command.keys ?? [])
    : value === ""
      ? []
      : [{ key: value }];
}
const fixedCommands = new Set([
  "app.settings",
  "tab.close",
  "tab.next",
  "tab.previous",
]);
const CUSTOMIZABLE_KEY =
  /^(?:[a-z0-9,./;='\[\]`\\-]|F(?:[1-9]|1[0-9]|2[0-4])|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Space|Enter|Tab|Backspace|Delete)$/i;

export function canonicalShortcut(
  value: string,
  platform: AppPlatform,
): string | null {
  const parsed = parseKeyString(value, platform, {
    allowShortModifiers: false,
  });
  if (!parsed || !CUSTOMIZABLE_KEY.test(parsed.rawKey)) return null;
  if (
    !(parsed.meta || parsed.ctrl || parsed.alt) &&
    !/^F\d+$/i.test(parsed.rawKey)
  )
    return null;
  const parts: string[] = [];
  if (parsed.meta) parts.push("meta");
  if (parsed.ctrl) parts.push("ctrl");
  if (parsed.alt) parts.push("alt");
  if (parsed.shift) parts.push("shift");
  parts.push(parsed.rawKey.toLowerCase());
  return parts.join("-");
}
export function validateKeybinding(
  id: string,
  value: string,
  values: Record<string, string>,
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
): string | null {
  const command = commands.find((item) => item.id === id);
  if (!command) return "未知命令";
  if (fixedCommands.has(id)) return "设置入口与标签页导航保留默认快捷键";
  if (value.trim() === "") return null;
  const canonical = canonicalShortcut(value, platform);
  if (canonical === null) return "请输入带修饰键的快捷键，如 Mod-Alt-b";
  const primary = platform === "macos" ? "meta" : "ctrl";
  if (
    ["c", "x", "v", "a", "q", "h", "m", ","].some(
      (key) => canonical === `${primary}-${key}`,
    ) ||
    /^(?:alt|meta)-tab$/.test(canonical)
  )
    return "此快捷键由系统或基础文本操作保留";
  for (const other of commands) {
    if (
      other.id === id ||
      (other.scope !== command.scope &&
        other.scope !== "app" &&
        command.scope !== "app")
    )
      continue;
    const custom = values[other.id],
      bindings =
        custom === undefined
          ? (other.keys ?? [])
          : custom === ""
            ? []
            : [{ key: custom }];
    if (
      bindings.some(
        (binding) =>
          canonicalShortcut(resolveKeyBinding(binding, platform) ?? "", platform) ===
          canonical,
      )
    )
      return `与“${other.label}”冲突`;
  }
  return null;
}
export function validatedKeybindings(
  values: Record<string, string>,
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
) {
  const valid: Record<string, string> = {};
  for (const [id, key] of Object.entries(values))
    if (validateKeybinding(id, key, values, commands, platform) === null)
      valid[id] = key.trim();
  return valid;
}
export function canCustomizeCommand(id: string) {
  return !fixedCommands.has(id);
}
