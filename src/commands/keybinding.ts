import { base, keyName, shift } from "w3c-keyname";

import type { AppPlatform } from "../app/platform";
import {
  canonicalKeyName,
  commandBindings,
  parseKeyBinding,
  type ParsedKeyBinding,
} from "./keybinding-settings";
import type {
  CommandDefinition,
  CommandKeyBinding,
  CommandScope,
} from "./types";

const CODE_KEYS: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  IntlBackslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  Space: " ",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Escape: "Escape",
};

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return CODE_KEYS[code] ?? null;
}

function characterKey(event: KeyboardEvent): string {
  return canonicalKeyName(keyName(event));
}

function physicalKeys(event: KeyboardEvent): Set<string> {
  const keys = new Set<string>();
  const character = characterKey(event);
  const allowLetters = !(
    character.length === 1 && character.charCodeAt(0) < 0x80
  );
  const add = (name: string | null | undefined) => {
    if (!name) return;
    const key = canonicalKeyName(name);
    if (!allowLetters && /^[a-z]$/.test(key)) return;
    if (key !== character) keys.add(key);
  };

  if (allowLetters) add(keyFromCode(event.code));
  const fromKeyCode = event.keyCode;
  if (fromKeyCode) {
    add(base[fromKeyCode]);
    if (event.shiftKey) add(shift[fromKeyCode]);
  }
  return keys;
}

function allowsPhysicalFallback(
  event: KeyboardEvent,
  platform: AppPlatform,
): boolean {
  if (!(event.altKey || event.ctrlKey || event.metaKey)) return false;
  if (platform !== "macos" && event.ctrlKey && event.altKey) return false;
  if (platform === "macos" && event.altKey && !event.ctrlKey && !event.metaKey) {
    return false;
  }
  return true;
}

function modifiersMatch(
  event: KeyboardEvent,
  parsed: ParsedKeyBinding,
): boolean {
  return (
    event.metaKey === parsed.meta &&
    event.ctrlKey === parsed.ctrl &&
    event.altKey === parsed.alt &&
    event.shiftKey === parsed.shift
  );
}

function matchesCharacter(
  event: KeyboardEvent,
  parsed: ParsedKeyBinding,
): boolean {
  return modifiersMatch(event, parsed) && characterKey(event) === parsed.key;
}

function matchesPhysicalKey(
  event: KeyboardEvent,
  parsed: ParsedKeyBinding,
  platform: AppPlatform,
): boolean {
  if (!modifiersMatch(event, parsed)) return false;
  if (!allowsPhysicalFallback(event, platform)) return false;
  return physicalKeys(event).has(parsed.key);
}

export function matchesKeyBinding(
  event: KeyboardEvent,
  binding: CommandKeyBinding,
  platform: AppPlatform,
): boolean {
  const parsed = parseKeyBinding(binding, platform);
  if (!parsed) return false;
  return (
    matchesCharacter(event, parsed) || matchesPhysicalKey(event, parsed, platform)
  );
}

export function matchCommand(
  event: KeyboardEvent,
  platform: AppPlatform,
  commands: readonly CommandDefinition[],
  scope: CommandScope,
): CommandDefinition | null {
  if (event.isComposing || event.keyCode === 229) return null;

  const candidates: { command: CommandDefinition; parsed: ParsedKeyBinding }[] =
    [];
  for (const command of commands) {
    if (command.scope !== scope) continue;
    for (const binding of commandBindings(command)) {
      const parsed = parseKeyBinding(binding, platform);
      if (parsed) candidates.push({ command, parsed });
    }
  }
  for (const { command, parsed } of candidates) {
    if (matchesCharacter(event, parsed)) return command;
  }
  for (const { command, parsed } of candidates) {
    if (matchesPhysicalKey(event, parsed, platform)) return command;
  }
  return null;
}

function sameBindings(
  a: readonly CommandKeyBinding[],
  b: readonly CommandKeyBinding[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) =>
      item.key === b[index]!.key &&
      item.mac === b[index]!.mac &&
      item.win === b[index]!.win &&
      item.linux === b[index]!.linux,
  );
}

export function matchesRetiredAppShortcut(
  event: KeyboardEvent,
  platform: AppPlatform,
  commands: readonly CommandDefinition[],
): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  for (const command of commands) {
    if (command.scope !== "app") continue;
    const defaults = command.keys ?? [];
    if (!defaults.length || sameBindings(commandBindings(command), defaults)) {
      continue;
    }
    for (const binding of defaults) {
      if (matchesKeyBinding(event, binding, platform)) return true;
    }
  }
  return false;
}
