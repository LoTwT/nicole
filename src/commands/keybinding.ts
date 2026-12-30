import { base, keyName, shift } from "w3c-keyname";
import type { AppPlatform } from "../app/platform";
import { canonicalKeyName, commandBindings, keyFromPhysicalCode, parseKeyBinding, type ParsedKeyBinding } from "./keybinding-settings";
import type { CommandDefinition, CommandKeyBinding, CommandScope } from "./types";

const characterKey = (e: KeyboardEvent): string => canonicalKeyName(keyName(e));

function physicalKeys(event: KeyboardEvent): Set<string> {
  const keys = new Set<string>();
  const character = characterKey(event);
  const allowLetters = !(character.length === 1 && character.charCodeAt(0) < 0x80);
  const add = (name?: string | null) => {
    if (!name) return;
    const k = canonicalKeyName(name);
    if ((allowLetters || !/^[a-z]$/.test(k)) && k !== character) keys.add(k);
  };
  if (allowLetters) add(keyFromPhysicalCode(event.code));
  if (event.keyCode) {
    add(base[event.keyCode]);
    if (event.shiftKey) add(shift[event.keyCode]);
  }
  return keys;
}

const allowsPhysicalFallback = (e: KeyboardEvent, platform: AppPlatform): boolean =>
  (e.altKey || e.ctrlKey || e.metaKey) &&
  !(platform !== "macos" && e.ctrlKey && e.altKey) &&
  !(platform === "macos" && e.altKey && !e.ctrlKey && !e.metaKey);

const modifiersMatch = (e: KeyboardEvent, p: ParsedKeyBinding): boolean =>
  e.metaKey === p.meta && e.ctrlKey === p.ctrl && e.altKey === p.alt && e.shiftKey === p.shift;

const matchesCharacter = (e: KeyboardEvent, p: ParsedKeyBinding): boolean => modifiersMatch(e, p) && characterKey(e) === p.key;
const matchesPhysicalKey = (e: KeyboardEvent, p: ParsedKeyBinding, platform: AppPlatform): boolean =>
  modifiersMatch(e, p) && allowsPhysicalFallback(e, platform) && physicalKeys(e).has(p.key);

export function matchesKeyBinding(event: KeyboardEvent, binding: CommandKeyBinding, platform: AppPlatform): boolean {
  const parsed = parseKeyBinding(binding, platform);
  return parsed !== null && (matchesCharacter(event, parsed) || matchesPhysicalKey(event, parsed, platform));
}

export function matchCommand(event: KeyboardEvent, platform: AppPlatform, commands: readonly CommandDefinition[], scope: CommandScope): CommandDefinition | null {
  if (event.isComposing || event.keyCode === 229) return null;
  const candidates: { command: CommandDefinition; parsed: ParsedKeyBinding }[] = [];
  for (const command of commands) {
    if (command.scope !== scope) continue;
    for (const b of commandBindings(command)) {
      const parsed = parseKeyBinding(b, platform);
      if (parsed) candidates.push({ command, parsed });
    }
  }
  return (
    candidates.find(({ parsed }) => matchesCharacter(event, parsed))?.command ??
    candidates.find(({ parsed }) => matchesPhysicalKey(event, parsed, platform))?.command ??
    null
  );
}

const sameBindings = (a: readonly CommandKeyBinding[], b: readonly CommandKeyBinding[]): boolean =>
  a === b || (a.length === b.length && a.every((x, i) => x.key === b[i]!.key && x.mac === b[i]!.mac && x.win === b[i]!.win && x.linux === b[i]!.linux));

export function matchesRetiredAppShortcut(event: KeyboardEvent, platform: AppPlatform, commands: readonly CommandDefinition[]): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  return commands.some((c) => {
    const defaults = c.scope === "app" ? (c.keys ?? []) : [];
    return defaults.length > 0 && !sameBindings(commandBindings(c), defaults) && defaults.some((b) => matchesKeyBinding(event, b, platform));
  });
}
