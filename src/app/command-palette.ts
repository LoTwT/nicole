import { normalizeSearchText, textMatchRank, textMatchRankNormalized, type PinyinMatcher } from "../commands/search";
import type { DocumentHeading } from "../editor/headings";
import { pathBaseName } from "./paths";

export type CommandPaletteMode = "command" | "file" | "heading";
export const RECENT_FILES_LIMIT = 20;

const MODE_PREFIXES: Record<CommandPaletteMode, ">" | "@" | null> = { command: ">", heading: "@", file: null };
const MODE_LABELS: Record<CommandPaletteMode, string> = { command: "命令", file: "文件", heading: "标题" };
const COMMAND_MODES: Record<string, CommandPaletteMode> = {
  "nav.quick-open": "file", "nav.command-palette": "command", "nav.goto-heading": "heading",
};

export const paletteModePrefix = (mode: CommandPaletteMode): ">" | "@" | null => MODE_PREFIXES[mode];
export const paletteModeLabel = (mode: CommandPaletteMode): string => MODE_LABELS[mode];
export const paletteModeForCommandId = (id: string | undefined): CommandPaletteMode | null => (id ? COMMAND_MODES[id] : undefined) ?? null;
export const paletteModeForLeadingPrefix = (v: string): "command" | "heading" | null =>
  v[0] === ">" || v[0] === "》" || v[0] === "＞" ? "command" : v[0] === "@" || v[0] === "＠" ? "heading" : null;
export const rememberRecentFilePath = (current: readonly string[], path: string, limit = RECENT_FILES_LIMIT): string[] =>
  !path || path === "." ? [...current].slice(0, limit) : [path, ...current.filter((i) => i !== path)].slice(0, limit);

export function normalizeRecentFiles(paths: readonly string[] | null | undefined, limit = RECENT_FILES_LIMIT): string[] {
  if (!Array.isArray(paths)) return [];
  const seen = new Set<string>(), kept: string[] = [];
  for (const path of paths) {
    if (
      typeof path !== "string" || !path || path === "." || path.startsWith("/") || /[\\:]/.test(path) ||
      path.split("/").some((p) => !p || p === "." || p === "..") || seen.has(path)
    ) continue;
    seen.add(path); kept.push(path);
    if (kept.length === limit) break;
  }
  return kept;
}

const pathCollator = new Intl.Collator("zh-Hans-CN", { numeric: true, sensitivity: "base" });
interface IndexedFile {
  readonly path: string; readonly base: string; readonly index: number;
  readonly order: number; readonly normalizedBase: string; readonly normalizedPath: string;
}
const indexedFilesCache = new WeakMap<readonly string[], readonly IndexedFile[]>();

function indexedPaletteFiles(files: readonly string[]): readonly IndexedFile[] {
  const cached = indexedFilesCache.get(files);
  if (cached) return cached;
  const order = new Map<string, number>();
  [...files].sort(pathCollator.compare).forEach((p, i) => { if (!order.has(p)) order.set(p, i); });
  const indexed = files.map((path, index) => {
    const base = pathBaseName(path);
    return { path, base, index, order: order.get(path) ?? 0, normalizedBase: normalizeSearchText(base), normalizedPath: normalizeSearchText(path) };
  });
  indexedFilesCache.set(files, indexed);
  return indexed;
}

const compareRecent = (l: number | undefined, r: number | undefined): number => (l === r ? 0 : l === undefined ? 1 : r === undefined ? -1 : l - r);

export function filterPaletteFiles(
  files: readonly string[], query: string, options: { matcher?: PinyinMatcher | null; recentFiles?: readonly string[] } = {},
): string[] {
  const normalized = normalizeSearchText(query), recent = options.recentFiles ?? [];
  const recentIndex = recent.length ? new Map(recent.map((p, i) => [p, i])) : null, indexed = indexedPaletteFiles(files);
  if (!normalized) {
    return [...indexed].sort((l, r) => compareRecent(recentIndex?.get(l.path), recentIndex?.get(r.path)) || l.order - r.order || l.index - r.index).map((e) => e.path);
  }
  const matcher = options.matcher ?? null, hasAscii = /[a-z]/.test(normalized);
  const matched: { path: string; index: number; order: number; rank: number; recent: number | undefined }[] = [];
  for (const item of indexed) {
    const nameRank = textMatchRankNormalized(item.base, item.normalizedBase, normalized, matcher, hasAscii, 0);
    const pathRank = nameRank === 0 ? null : textMatchRankNormalized(item.path, item.normalizedPath, normalized, matcher, hasAscii, 1);
    const rank = nameRank === null ? pathRank : pathRank === null ? nameRank : Math.min(nameRank, pathRank);
    if (rank !== null) matched.push({ path: item.path, index: item.index, order: item.order, rank, recent: recentIndex?.get(item.path) });
  }
  return matched.sort((l, r) => l.rank - r.rank || compareRecent(l.recent, r.recent) || l.order - r.order || l.index - r.index).map((e) => e.path);
}

export function filterPaletteHeadings(headings: readonly DocumentHeading[], query: string, matcher: PinyinMatcher | null = null): DocumentHeading[] {
  const normalized = normalizeSearchText(query);
  if (!normalized) return [...headings];
  return headings
    .map((heading, index) => ({ heading, index, rank: textMatchRank(heading.text, normalized, matcher, 0) }))
    .filter((e): e is typeof e & { rank: number } => e.rank !== null)
    .sort((l, r) => l.rank - r.rank || l.heading.position - r.heading.position || l.index - r.index)
    .map((e) => e.heading);
}
