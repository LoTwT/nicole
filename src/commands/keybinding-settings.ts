import type { AppPlatform } from "../app/platform";
import type { CommandDefinition, CommandKeyBinding } from "./types";

export interface ParsedKeyBinding {
  readonly rawKey: string; readonly key: string;
  readonly meta: boolean; readonly ctrl: boolean; readonly alt: boolean; readonly shift: boolean; readonly mod: boolean;
}

export const resolveKeyBinding = (b: CommandKeyBinding, platform: AppPlatform): string | null =>
  platform === "macos" ? (b.mac ?? b.key ?? null) : ((platform === "windows" ? b.win : b.linux) ?? b.key ?? null);

const CANONICAL_KEYS: Readonly<Record<string, string>> = {
  Space: " ", Esc: "Escape", Del: "Delete", Left: "ArrowLeft", Right: "ArrowRight", Up: "ArrowUp", Down: "ArrowDown",
};
export const canonicalKeyName = (name: string): string => (CANONICAL_KEYS[name] ?? name).toLowerCase();

type ModifierKind = "meta" | "alt" | "ctrl" | "shift" | "mod";
const MODIFIER_NAMES: Readonly<Record<string, ModifierKind>> = {
  cmd: "meta", meta: "meta", alt: "alt", option: "alt", ctrl: "ctrl", control: "ctrl", shift: "shift", mod: "mod",
};
const SHORT_MODIFIERS: Readonly<Record<string, Exclude<ModifierKind, "mod">>> = { m: "meta", a: "alt", c: "ctrl", s: "shift" };

export function parseKeyString(raw: string, platform: AppPlatform, options: { allowShortModifiers?: boolean } = {}): ParsedKeyBinding | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/-(?!$)/);
  const rawKey = parts.pop();
  if (!rawKey) return null;

  const allowShort = options.allowShortModifiers ?? true;
  const flags = { meta: false, ctrl: false, alt: false, shift: false, mod: false };
  for (const part of parts) {
    const lower = part.toLowerCase();
    const kind = MODIFIER_NAMES[lower] ?? (allowShort ? SHORT_MODIFIERS[lower] : undefined);
    if (!kind) return null;
    if (kind === "mod") { flags.mod = true; flags[platform === "macos" ? "meta" : "ctrl"] = true; }
    else flags[kind] = true;
  }
  return { rawKey, key: canonicalKeyName(rawKey), ...flags };
}

export function parseKeyBinding(binding: CommandKeyBinding, platform: AppPlatform): ParsedKeyBinding | null {
  const resolved = resolveKeyBinding(binding, platform);
  return resolved ? parseKeyString(resolved, platform) : null;
}

let overrides: Readonly<Record<string, string>> = {};
let observe = () => {};

export function setCommandKeybindings(value: Readonly<Record<string, string>>, onRead: () => void = () => {}) {
  overrides = { ...value };
  observe = onRead;
}

const bindingsForMap = (cmd: CommandDefinition, map: Readonly<Record<string, string>>): readonly CommandKeyBinding[] => {
  const v = map[cmd.id];
  return v === undefined ? (cmd.keys ?? []) : v === "" ? [] : [{ key: v }];
};

export function commandBindings(command: CommandDefinition): readonly CommandKeyBinding[] {
  observe();
  return bindingsForMap(command, overrides);
}

const fixedCommands = new Set(["app.settings", "tab.close", "tab.next", "tab.previous"]);
const CUSTOMIZABLE_KEY =
  /^(?:[a-z0-9,./;='\[\]`\\-]|F(?:[1-9]|1[0-9]|2[0-4])|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Space|Enter|Tab|Backspace|Delete)$/i;

export function canonicalShortcut(value: string, platform: AppPlatform): string | null {
  const p = parseKeyString(value, platform, { allowShortModifiers: false });
  if (!p || !CUSTOMIZABLE_KEY.test(p.rawKey) || (!(p.meta || p.ctrl || p.alt) && !/^F\d+$/i.test(p.rawKey))) return null;
  return [p.meta && "meta", p.ctrl && "ctrl", p.alt && "alt", p.shift && "shift", p.rawKey.toLowerCase()].filter(Boolean).join("-");
}

type KeybindingInspection =
  | { readonly kind: "ok" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "conflict"; readonly owners: readonly CommandDefinition[]; readonly replaceable: boolean };

const PHYSICAL_CODE_KEYS: Readonly<Record<string, string>> = {
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", IntlBackslash: "\\",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`", Space: "Space",
  Enter: "Enter", NumpadEnter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete",
  Insert: "Insert", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", Escape: "Escape",
};

export function keyFromPhysicalCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(code) ? code : (PHYSICAL_CODE_KEYS[code] ?? null);
}

export const BARE_MODIFIER_KEYS: ReadonlySet<string> = new Set([
  "Shift", "Control", "Alt", "Meta", "OS", "AltGraph", "CapsLock", "Dead", "Process",
]);
const CODE_TO_RECORDABLE = new Set(["Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash", "Backquote", "Space"]);

function eventKeySegment(e: KeyboardEvent): string | null {
  if (BARE_MODIFIER_KEYS.has(e.key)) return null;
  if (e.key === " ") return "Space";
  if (CUSTOMIZABLE_KEY.test(e.key)) return e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return /^(?:Key[A-Z]|Digit[0-9])$/.test(e.code) || CODE_TO_RECORDABLE.has(e.code) ? keyFromPhysicalCode(e.code) : null;
}

export function keyboardEventToKeybinding(event: KeyboardEvent, platform: AppPlatform): string | null {
  if (event.isComposing || event.keyCode === 229) return null;
  const key = eventKeySegment(event);
  if (key === null) return null;
  const mac = platform === "macos";
  const candidate = [
    (mac ? event.metaKey : event.ctrlKey) && "Mod",
    (mac ? event.ctrlKey : event.metaKey) && (mac ? "Ctrl" : "Meta"),
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    key,
  ].filter(Boolean).join("-");
  return canonicalShortcut(candidate, platform) === null ? null : candidate;
}

const collectConflictingOwners = (cmd: CommandDefinition, canonical: string, values: Record<string, string>, commands: readonly CommandDefinition[], platform: AppPlatform) =>
  commands.filter((o) =>
    o.id !== cmd.id && (o.scope === cmd.scope || o.scope === "app" || cmd.scope === "app") &&
    bindingsForMap(o, values).some((b) => canonicalShortcut(resolveKeyBinding(b, platform) ?? "", platform) === canonical),
  );

export function inspectKeybinding(id: string, value: string, values: Record<string, string>, commands: readonly CommandDefinition[], platform: AppPlatform): KeybindingInspection {
  const command = commands.find((c) => c.id === id);
  if (!command) return { kind: "error", message: "未知命令" };
  if (fixedCommands.has(id)) return { kind: "error", message: "设置入口与标签页导航保留默认快捷键" };
  if (value.trim() === "") return { kind: "ok" };
  const parsed = parseKeyString(value, platform, { allowShortModifiers: false });
  const canonical = canonicalShortcut(value, platform);
  if (!canonical || !parsed) return { kind: "error", message: "请按下带修饰键的组合键（如 ⌘/Ctrl 搭配字母或功能键）" };
  const isFn = /^F\d+$/i.test(parsed.rawKey);
  if (platform === "macos" && parsed.alt && !parsed.meta && !parsed.ctrl && !isFn) {
    return { kind: "error", message: "macOS 上单独使用 Option 会输入字符，请同时搭配 ⌘ 或 ⌃" };
  }
  if (platform !== "macos" && parsed.ctrl && parsed.alt && !parsed.meta && !isFn) {
    return { kind: "error", message: "Windows 与 Linux 上 Ctrl+Alt 可能与 AltGr 冲突，请换用其他组合" };
  }
  const primary = platform === "macos" ? "meta" : "ctrl";
  const reserved = platform === "macos" ? ["c", "x", "v", "a", ",", "q", "h", "m"] : ["c", "x", "v", "a", ","];
  if (reserved.some((k) => canonical === `${primary}-${k}`) || /^(?:alt|meta)-tab$/.test(canonical)) {
    return { kind: "error", message: "此快捷键由系统或基础文本操作保留" };
  }
  const owners = collectConflictingOwners(command, canonical, values, commands, platform);
  return owners.length ? { kind: "conflict", owners, replaceable: owners.every((o) => canCustomizeCommand(o.id)) } : { kind: "ok" };
}

export function findResetConflicts(id: string, values: Record<string, string>, commands: readonly CommandDefinition[], platform: AppPlatform): CommandDefinition[] {
  const command = commands.find((c) => c.id === id);
  if (!command?.keys?.length) return [];
  const nextValues = { ...values };
  delete nextValues[id];
  const seen = new Set<string>(), owners: CommandDefinition[] = [];
  for (const b of command.keys) {
    const canonical = canonicalShortcut(resolveKeyBinding(b, platform) ?? "", platform);
    if (!canonical) continue;
    for (const owner of collectConflictingOwners(command, canonical, nextValues, commands, platform)) {
      if (!seen.has(owner.id)) { seen.add(owner.id); owners.push(owner); }
    }
  }
  return owners;
}

export function validateKeybinding(id: string, value: string, values: Record<string, string>, commands: readonly CommandDefinition[], platform: AppPlatform): string | null {
  const res = inspectKeybinding(id, value, values, commands, platform);
  return res.kind === "ok" ? null : res.kind === "conflict" ? `与${res.owners.map((o) => `“${o.label}”`).join("、")}冲突` : res.message;
}

const LEGACY_COMMAND_IDS: Readonly<Record<string, string>> = {
  "file-tree.new-folder": "app.new-folder",
};

export function validatedKeybindings(values: Record<string, string>, commands: readonly CommandDefinition[], platform: AppPlatform): Record<string, string> {
  const mapped = new Map<string, string>();
  for (const [rawId, rawKey] of Object.entries(values)) {
    const targetId = LEGACY_COMMAND_IDS[rawId];
    if (targetId && !commands.some((c) => c.id === rawId) && commands.some((c) => c.id === targetId)) {
      if (!mapped.has(targetId) && !(targetId in values)) mapped.set(targetId, rawKey.trim());
    } else {
      mapped.set(rawId, rawKey.trim());
    }
  }
  let cur: Record<string, string> = Object.fromEntries(mapped);
  for (;;) {
    const next: Record<string, string> = {};
    let removed = false;
    for (const [id, k] of Object.entries(cur)) {
      if (validateKeybinding(id, k, cur, commands, platform) === null) next[id] = k;
      else removed = true;
    }
    if (!removed) return next;
    cur = next;
  }
}

export const canCustomizeCommand = (id: string): boolean => !fixedCommands.has(id);
