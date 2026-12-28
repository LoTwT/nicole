import {
  normalizeSearchText,
  textMatchRank,
  type PinyinMatcher,
} from "../commands/search";
import type { DocumentHeading } from "../editor/headings";
import { pathBaseName } from "./paths";

export type CommandPaletteMode = "command" | "file" | "heading";

export const RECENT_FILES_LIMIT = 20;

export function paletteModePrefix(
  mode: CommandPaletteMode,
): ">" | "@" | null {
  switch (mode) {
    case "command":
      return ">";
    case "heading":
      return "@";
    case "file":
      return null;
  }
}

export function paletteModeForLeadingPrefix(
  value: string,
): "command" | "heading" | null {
  const first = value[0];
  if (first === ">" || first === "》" || first === "＞") {
    return "command";
  }
  if (first === "@" || first === "＠") {
    return "heading";
  }
  return null;
}

export function paletteModeLabel(mode: CommandPaletteMode): string {
  switch (mode) {
    case "command":
      return "命令";
    case "file":
      return "文件";
    case "heading":
      return "标题";
  }
}

export function rememberRecentFilePath(
  current: readonly string[],
  path: string,
  limit = RECENT_FILES_LIMIT,
): string[] {
  if (!path || path === ".") return [...current].slice(0, limit);
  return [path, ...current.filter((item) => item !== path)].slice(0, limit);
}

export function normalizeRecentFiles(
  paths: readonly string[] | null | undefined,
  limit = RECENT_FILES_LIMIT,
): string[] {
  if (!Array.isArray(paths)) return [];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const path of paths) {
    if (
      typeof path !== "string" ||
      path === "" ||
      path === "." ||
      path.startsWith("/") ||
      path.startsWith("\\") ||
      path.includes("\\") ||
      path.includes(":") ||
      path.split("/").some((part) => part === "" || part === "." || part === "..")
    ) {
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    kept.push(path);
    if (kept.length === limit) break;
  }
  return kept;
}

const pathCollator = new Intl.Collator("zh-Hans-CN", {
  numeric: true,
  sensitivity: "base",
});

export interface FilterPaletteFilesOptions {
  matcher?: PinyinMatcher | null;
  recentFiles?: readonly string[];
}

const sortedOrderCache = new WeakMap<
  readonly string[],
  Map<string, number>
>();

function pathSortOrder(files: readonly string[]): Map<string, number> {
  const cached = sortedOrderCache.get(files);
  if (cached !== undefined) return cached;
  const sorted = [...files].sort((left, right) =>
    pathCollator.compare(left, right),
  );
  const order = new Map<string, number>();
  for (let i = 0; i < sorted.length; i += 1) {
    if (!order.has(sorted[i]!)) order.set(sorted[i]!, i);
  }
  sortedOrderCache.set(files, order);
  return order;
}

export function filterPaletteFiles(
  files: readonly string[],
  query: string,
  options: FilterPaletteFilesOptions = {},
): string[] {
  const normalized = normalizeSearchText(query);
  const recent = options.recentFiles ?? [];
  const recentIndex = new Map(recent.map((path, index) => [path, index]));
  const order = pathSortOrder(files);
  if (!normalized) {
    return [...files].sort((left, right) => {
      const leftRecent = recentIndex.get(left);
      const rightRecent = recentIndex.get(right);
      if (leftRecent !== undefined || rightRecent !== undefined) {
        if (leftRecent === undefined) return 1;
        if (rightRecent === undefined) return -1;
        return leftRecent - rightRecent;
      }
      return (order.get(left) ?? 0) - (order.get(right) ?? 0);
    });
  }

  const matcher = options.matcher ?? null;
  return files
    .map((path, index) => {
      const nameRank = textMatchRank(pathBaseName(path), normalized, matcher, 0);
      const pathRank =
        nameRank === 0 ? null : textMatchRank(path, normalized, matcher, 1);
      const rank =
        nameRank === null
          ? pathRank
          : pathRank === null
            ? nameRank
            : Math.min(nameRank, pathRank);
      return {
        path,
        index,
        order: order.get(path) ?? 0,
        rank,
        recent: recentIndex.get(path),
      };
    })
    .filter(
      (entry): entry is typeof entry & { rank: number } => entry.rank !== null,
    )
    .sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      if (left.recent !== undefined || right.recent !== undefined) {
        if (left.recent === undefined) return 1;
        if (right.recent === undefined) return -1;
        if (left.recent !== right.recent) return left.recent - right.recent;
      }
      return left.order - right.order || left.index - right.index;
    })
    .map((entry) => entry.path);
}

export function filterPaletteHeadings(
  headings: readonly DocumentHeading[],
  query: string,
  matcher: PinyinMatcher | null = null,
): DocumentHeading[] {
  const normalized = normalizeSearchText(query);
  if (!normalized) return [...headings];

  return headings
    .map((heading, index) => ({
      heading,
      index,
      rank: textMatchRank(heading.text, normalized, matcher, 0),
    }))
    .filter(
      (entry): entry is typeof entry & { rank: number } => entry.rank !== null,
    )
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.heading.position - right.heading.position ||
        left.index - right.index,
    )
    .map((entry) => entry.heading);
}
