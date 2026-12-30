import type { CommandDefinition } from "./types";

export interface PinyinMatcher { full(text: string): string; initials(text: string): string }
export type CommandStorage = Pick<Storage, "getItem" | "setItem">;

export const RECENT_COMMANDS_KEY = "nicole:commands:recent";
const RECENT_LIMIT = 8;
const CACHE_LIMIT = 16_384;
const NON_ASCII = /[^\x00-\x7f]/;
const ASCII_LETTER = /[a-z]/;

function browserStorage(): CommandStorage | null {
  try { return window.localStorage; } catch { return null; }
}

export function readRecentCommandIds(storage: CommandStorage | null | undefined = browserStorage()): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(RECENT_COMMANDS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string").slice(0, RECENT_LIMIT) : [];
  } catch { return []; }
}

export function rememberRecentCommandId(id: string, storage: CommandStorage | null | undefined = browserStorage()): string[] {
  const next = [id, ...readRecentCommandIds(storage).filter((item) => item !== id)].slice(0, RECENT_LIMIT);
  try { storage?.setItem(RECENT_COMMANDS_KEY, JSON.stringify(next)); } catch {}
  return next;
}

function cachedTransform(limit: number, compute: (text: string) => string): (text: string) => string {
  const cache = new Map<string, string>();
  return (text) => {
    const hit = cache.get(text);
    if (hit !== undefined) return hit;
    const value = compute(text);
    if (cache.size >= limit) {
      let removed = 0;
      for (const k of cache.keys()) { cache.delete(k); if (++removed >= limit >> 2) break; }
    }
    cache.set(text, value);
    return value;
  };
}

let pinyinMatcher: Promise<PinyinMatcher> | null = null;

export function loadPinyinMatcher(): Promise<PinyinMatcher> {
  return (pinyinMatcher ??= import("pinyin-pro").then(({ pinyin }) => {
    const make = (pattern?: "first") => {
      const transform = cachedTransform(CACHE_LIMIT, (t) =>
        pinyin(t, { ...(pattern ? { pattern } : {}), toneType: "none", type: "array", nonZh: "consecutive" }).join(""),
      );
      return (t: string) => (NON_ASCII.test(t) ? transform(t) : t);
    };
    return { full: make(), initials: make("first") };
  }));
}

const normalize = cachedTransform(CACHE_LIMIT, (v) => v.toLowerCase().replace(/[\s_-]+/g, ""));
export const normalizeSearchText = (value: string): string => normalize(value);

function isSubsequence(value: string, query: string): boolean {
  if (!query.length) return true;
  let cursor = 0, target = query.charCodeAt(0);
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) === target) {
      if (++cursor === query.length) return true;
      target = query.charCodeAt(cursor);
    }
  }
  return false;
}

function rank(value: string, query: string, base: number): number | null {
  if (!value || value.length < query.length) return null;
  return value.startsWith(query) ? base : value.includes(query) ? base + 1 : isSubsequence(value, query) ? base + 2 : null;
}

const pickBetter = (a: number | null, b: number | null) => (b !== null && (a === null || b < a) ? b : a);

export function textMatchRankNormalized(
  text: string,
  normalizedText: string,
  normalizedQuery: string,
  matcher: PinyinMatcher | null,
  queryHasAsciiLetter: boolean,
  base = 0,
): number | null {
  if (!normalizedQuery) return base;
  let best = rank(normalizedText, normalizedQuery, base);
  if (best === base || !matcher || !queryHasAsciiLetter) return best;
  best = pickBetter(best, rank(normalize(matcher.full(text)), normalizedQuery, base + 2));
  return best !== null && best <= base + 4 ? best : pickBetter(best, rank(normalize(matcher.initials(text)), normalizedQuery, base + 4));
}

export const textMatchRank = (text: string, normalizedQuery: string, matcher: PinyinMatcher | null, base = 0): number | null =>
  textMatchRankNormalized(text, normalize(text), normalizedQuery, matcher, ASCII_LETTER.test(normalizedQuery), base);

function matchRank(cmd: CommandDefinition, query: string, matcher: PinyinMatcher | null, hasAscii: boolean): number | null {
  const best = textMatchRankNormalized(cmd.label, normalize(cmd.label), query, matcher, hasAscii, 0);
  return best !== null && best <= 6 ? best : pickBetter(best, rank(normalize(cmd.pinyin ?? ""), query, 6));
}

const compareRecent = (a: number, b: number): number => (a === b ? 0 : a === -1 ? 1 : b === -1 ? -1 : a - b);

export function filterCommands(
  commands: readonly CommandDefinition[],
  query: string,
  options: { matcher?: PinyinMatcher | null; recentIds?: readonly string[] } = {},
): CommandDefinition[] {
  if (/\s/.test(query)) return [];
  const normalized = normalize(query);
  const matcher = options.matcher ?? null;
  const recentIndex = new Map((options.recentIds ?? []).map((id, i) => [id, i]));
  if (!normalized) return [...commands].sort((a, b) => compareRecent(recentIndex.get(a.id) ?? -1, recentIndex.get(b.id) ?? -1));
  const hasAscii = ASCII_LETTER.test(normalized);
  return commands
    .map((command, index) => ({ command, index, rank: matchRank(command, normalized, matcher, hasAscii), recent: recentIndex.get(command.id) ?? -1 }))
    .filter((e): e is typeof e & { rank: number } => e.rank !== null)
    .sort((a, b) => compareRecent(a.recent, b.recent) || a.rank - b.rank || a.index - b.index)
    .map((e) => e.command);
}
