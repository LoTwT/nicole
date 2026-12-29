import type { CommandDefinition } from "./types";

export interface PinyinMatcher {
  full(text: string): string;
  initials(text: string): string;
}

export type CommandStorage = Pick<Storage, "getItem" | "setItem">;

export const RECENT_COMMANDS_KEY = "nicole:commands:recent";
const RECENT_COMMAND_LIMIT = 8;

function browserStorage(): CommandStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRecentCommandIds(
  storage: CommandStorage | null | undefined = browserStorage(),
): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(
      storage.getItem(RECENT_COMMANDS_KEY) ?? "[]",
    );
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((id): id is string => typeof id === "string")
      .slice(0, RECENT_COMMAND_LIMIT);
  } catch {
    return [];
  }
}

export function rememberRecentCommandId(
  id: string,
  storage: CommandStorage | null | undefined = browserStorage(),
): string[] {
  const current = readRecentCommandIds(storage);
  const next = [id, ...current.filter((item) => item !== id)].slice(
    0,
    RECENT_COMMAND_LIMIT,
  );
  if (storage) {
    try {
      storage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(next));
    } catch {}
  }
  return next;
}

let pinyinMatcher: Promise<PinyinMatcher> | null = null;
const PINYIN_CACHE_LIMIT = 16_384;
const NON_ASCII_PATTERN = /[^\x00-\x7f]/;

function evictOldest(cache: Map<string, string>, limit: number): void {
  if (cache.size < limit) return;
  const target = limit >> 2;
  let removed = 0;
  for (const key of cache.keys()) {
    cache.delete(key);
    if (++removed >= target) break;
  }
}

export function loadPinyinMatcher(): Promise<PinyinMatcher> {
  pinyinMatcher ??= import("pinyin-pro").then(({ pinyin }) => {
    const fullCache = new Map<string, string>();
    const initialsCache = new Map<string, string>();
    return {
      full: (text) => {
        if (!NON_ASCII_PATTERN.test(text)) return text;
        let cached = fullCache.get(text);
        if (cached !== undefined) return cached;
        cached = pinyin(text, {
          toneType: "none",
          type: "array",
          nonZh: "consecutive",
        }).join("");
        evictOldest(fullCache, PINYIN_CACHE_LIMIT);
        fullCache.set(text, cached);
        return cached;
      },
      initials: (text) => {
        if (!NON_ASCII_PATTERN.test(text)) return text;
        let cached = initialsCache.get(text);
        if (cached !== undefined) return cached;
        cached = pinyin(text, {
          pattern: "first",
          toneType: "none",
          type: "array",
          nonZh: "consecutive",
        }).join("");
        evictOldest(initialsCache, PINYIN_CACHE_LIMIT);
        initialsCache.set(text, cached);
        return cached;
      },
    };
  });
  return pinyinMatcher;
}

const normalizedCache = new Map<string, string>();
const NORMALIZED_CACHE_LIMIT = 16_384;

function normalize(value: string): string {
  let cached = normalizedCache.get(value);
  if (cached !== undefined) return cached;
  cached = value.toLowerCase().replace(/[\s_-]+/g, "");
  evictOldest(normalizedCache, NORMALIZED_CACHE_LIMIT);
  normalizedCache.set(value, cached);
  return cached;
}

export function normalizeSearchText(value: string): string {
  return normalize(value);
}

function isSubsequence(value: string, query: string): boolean {
  let cursor = 0;
  for (const character of value) {
    if (character === query[cursor]) cursor++;
    if (cursor === query.length) return true;
  }
  return query.length === 0;
}

function rank(value: string, query: string, base: number): number | null {
  if (!value) return null;
  if (value.startsWith(query)) return base;
  if (value.includes(query)) return base + 1;
  if (isSubsequence(value, query)) return base + 2;
  return null;
}

export function textMatchRank(
  text: string,
  normalizedQuery: string,
  matcher: PinyinMatcher | null,
  base = 0,
): number | null {
  if (!normalizedQuery) return base;
  let best = rank(normalize(text), normalizedQuery, base);
  if (best === base || !matcher) return best;
  const fullRank = rank(normalize(matcher.full(text)), normalizedQuery, base + 2);
  if (fullRank !== null && (best === null || fullRank < best)) best = fullRank;
  if (best !== null && best <= base + 4) return best;
  const initialsRank = rank(
    normalize(matcher.initials(text)),
    normalizedQuery,
    base + 4,
  );
  if (initialsRank !== null && (best === null || initialsRank < best)) {
    best = initialsRank;
  }
  return best;
}

function matchRank(
  command: CommandDefinition,
  query: string,
  matcher: PinyinMatcher | null,
): number | null {
  let best = rank(normalize(command.label), query, 0);
  if (best === 0) return 0;
  if (matcher) {
    const fullRank = rank(normalize(matcher.full(command.label)), query, 2);
    if (fullRank !== null && (best === null || fullRank < best)) best = fullRank;
    if (best === null || best > 4) {
      const initialsRank = rank(
        normalize(matcher.initials(command.label)),
        query,
        4,
      );
      if (initialsRank !== null && (best === null || initialsRank < best)) {
        best = initialsRank;
      }
    }
  }
  if (best === null || best > 6) {
    const extraRank = rank(normalize(command.pinyin ?? ""), query, 6);
    if (extraRank !== null && (best === null || extraRank < best)) {
      best = extraRank;
    }
  }
  return best;
}

export interface FilterCommandsOptions {
  matcher?: PinyinMatcher | null;
  recentIds?: readonly string[];
}

export function filterCommands(
  commands: readonly CommandDefinition[],
  query: string,
  options: FilterCommandsOptions = {},
): CommandDefinition[] {
  if (/\s/.test(query)) return [];
  const normalized = normalize(query);
  const recentIds = options.recentIds ?? [];
  const matcher = options.matcher ?? null;
  const recentIndex = new Map(recentIds.map((id, index) => [id, index]));
  if (!normalized) {
    return [...commands].sort((left, right) => {
      const leftIndex = recentIndex.get(left.id) ?? -1;
      const rightIndex = recentIndex.get(right.id) ?? -1;
      if (leftIndex !== -1 || rightIndex !== -1) {
        if (leftIndex === -1) return 1;
        if (rightIndex === -1) return -1;
        return leftIndex - rightIndex;
      }
      return 0;
    });
  }

  return commands
    .map((command, index) => ({
      command,
      index,
      rank: matchRank(command, normalized, matcher),
      recent: recentIndex.get(command.id) ?? -1,
    }))
    .filter(
      (entry): entry is typeof entry & { rank: number } => entry.rank !== null,
    )
    .sort((left, right) => {
      if (left.recent !== -1 || right.recent !== -1) {
        if (left.recent === -1) return 1;
        if (right.recent === -1) return -1;
        if (left.recent !== right.recent) return left.recent - right.recent;
      }
      return left.rank - right.rank || left.index - right.index;
    })
    .map((entry) => entry.command);
}
