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
export type KeybindingInspection =
  | { readonly kind: "ok" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "conflict";
      readonly owners: readonly CommandDefinition[];
      readonly replaceable: boolean;
    };

const CODE_TO_KEY: Readonly<Record<string, string>> = {
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  Space: "Space",
};

export const BARE_MODIFIER_KEYS: ReadonlySet<string> = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "OS",
  "AltGraph",
  "CapsLock",
  "Dead",
  "Process",
]);

function eventKeySegment(event: KeyboardEvent): string | null {
  if (BARE_MODIFIER_KEYS.has(event.key)) return null;
  if (event.key === " ") return "Space";
  // Named non-character keys (Arrows, F1-F24, Home, End, Enter, Tab, etc.)
  if (event.key.length > 1 && CUSTOMIZABLE_KEY.test(event.key)) {
    return event.key;
  }
  // Printable ASCII character produced by the active keyboard layout (matches
  // keybinding.ts so Dvorak/AZERTY/QWERTZ users record the exact key that
  // triggers at runtime). Shifted symbols like "@" or "{" fall through to
  // event.code below because they are not in CUSTOMIZABLE_KEY.
  if (event.key.length === 1 && CUSTOMIZABLE_KEY.test(event.key)) {
    return event.key.toLowerCase();
  }
  // Physical-key fallback for non-ASCII output (e.g. macOS Cmd+Alt+B -> "∫",
  // Cyrillic layouts) or shifted digit/punctuation symbols.
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  if (event.code in CODE_TO_KEY) return CODE_TO_KEY[event.code]!;
  return null;
}

/**
 * Converts a live keyboard event into a canonical CodeMirror shortcut string
 * (`Mod-Alt-b`, `Shift-F3`, etc.) for in-place shortcut recording. Returns null
 * for IME composition, bare modifier keys, or keys without required modifiers.
 */
export function keyboardEventToKeybinding(
  event: KeyboardEvent,
  platform: AppPlatform,
): string | null {
  if (event.isComposing || event.keyCode === 229) return null;
  const key = eventKeySegment(event);
  if (key === null) return null;

  const parts: string[] = [];
  if (platform === "macos") {
    if (event.metaKey) parts.push("Mod");
    if (event.ctrlKey) parts.push("Ctrl");
  } else {
    if (event.ctrlKey) parts.push("Mod");
    if (event.metaKey) parts.push("Meta");
  }
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(key);

  const candidate = parts.join("-");
  return canonicalShortcut(candidate, platform) === null ? null : candidate;
}

function collectConflictingOwners(
  command: CommandDefinition,
  canonical: string,
  values: Record<string, string>,
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
): CommandDefinition[] {
  const owners: CommandDefinition[] = [];
  for (const other of commands) {
    if (
      other.id === command.id ||
      (other.scope !== command.scope &&
        other.scope !== "app" &&
        command.scope !== "app")
    ) {
      continue;
    }
    const custom = values[other.id];
    const bindings =
      custom === undefined
        ? (other.keys ?? [])
        : custom === ""
          ? []
          : [{ key: custom }];
    if (
      bindings.some(
        (binding) =>
          canonicalShortcut(
            resolveKeyBinding(binding, platform) ?? "",
            platform,
          ) === canonical,
      )
    ) {
      owners.push(other);
    }
  }
  return owners;
}

/**
 * Inspects a proposed keybinding for one command, aligning modifier rules with
 * runtime matching (`keybinding.ts`) and returning all conflicting owners.
 */
export function inspectKeybinding(
  id: string,
  value: string,
  values: Record<string, string>,
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
): KeybindingInspection {
  const command = commands.find((item) => item.id === id);
  if (!command) return { kind: "error", message: "未知命令" };
  if (fixedCommands.has(id)) {
    return { kind: "error", message: "设置入口与标签页导航保留默认快捷键" };
  }
  if (value.trim() === "") return { kind: "ok" };
  const parsed = parseKeyString(value, platform, {
    allowShortModifiers: false,
  });
  const canonical = canonicalShortcut(value, platform);
  if (canonical === null || parsed === null) {
    return {
      kind: "error",
      message: "请按下带修饰键的组合键（如 ⌘/Ctrl 搭配字母或功能键）",
    };
  }
  const isFunctionKey = /^F\d+$/i.test(parsed.rawKey);
  if (
    platform === "macos" &&
    parsed.alt &&
    !parsed.meta &&
    !parsed.ctrl &&
    !isFunctionKey
  ) {
    return {
      kind: "error",
      message: "macOS 上单独使用 Option 会输入字符，请同时搭配 ⌘ 或 ⌃",
    };
  }
  if (
    platform !== "macos" &&
    parsed.ctrl &&
    parsed.alt &&
    !parsed.meta &&
    !isFunctionKey
  ) {
    return {
      kind: "error",
      message: "Windows 与 Linux 上 Ctrl+Alt 可能与 AltGr 冲突，请换用其他组合",
    };
  }
  const primary = platform === "macos" ? "meta" : "ctrl";
  if (
    ["c", "x", "v", "a", "q", "h", "m", ","].some(
      (key) => canonical === `${primary}-${key}`,
    ) ||
    /^(?:alt|meta)-tab$/.test(canonical)
  ) {
    return { kind: "error", message: "此快捷键由系统或基础文本操作保留" };
  }
  const owners = collectConflictingOwners(
    command,
    canonical,
    values,
    commands,
    platform,
  );
  if (owners.length > 0) {
    return {
      kind: "conflict",
      owners,
      replaceable: owners.every((owner) => canCustomizeCommand(owner.id)),
    };
  }
  return { kind: "ok" };
}

/**
 * Checks whether resetting `id` back to its default bindings conflicts with
 * any currently bound commands.
 */
export function findResetConflicts(
  id: string,
  values: Record<string, string>,
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
): CommandDefinition[] {
  const command = commands.find((item) => item.id === id);
  if (!command || !(command.keys?.length)) return [];
  const nextValues = { ...values };
  delete nextValues[id];
  const owners: CommandDefinition[] = [];
  const seen = new Set<string>();
  for (const binding of command.keys) {
    const resolved = resolveKeyBinding(binding, platform);
    if (!resolved) continue;
    const canonical = canonicalShortcut(resolved, platform);
    if (!canonical) continue;
    for (const owner of collectConflictingOwners(
      command,
      canonical,
      nextValues,
      commands,
      platform,
    )) {
      if (!seen.has(owner.id)) {
        seen.add(owner.id);
        owners.push(owner);
      }
    }
  }
  return owners;
}

export function validateKeybinding(
  id: string,
  value: string,
  values: Record<string, string>,
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
): string | null {
  const result = inspectKeybinding(id, value, values, commands, platform);
  if (result.kind === "ok") return null;
  if (result.kind === "conflict") {
    const names = result.owners.map((owner) => `“${owner.label}”`).join("、");
    return `与${names}冲突`;
  }
  return result.message;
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
