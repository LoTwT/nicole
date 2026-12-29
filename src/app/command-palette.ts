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

interface IndexedPaletteFile {
  readonly path: string;
  readonly base: string;
  readonly index: number;
  readonly order: number;
  readonly normalizedBase: string;
  readonly normalizedPath: string;
}

const indexedFilesCache = new WeakMap<
  readonly string[],
  readonly IndexedPaletteFile[]
>();

function indexedPaletteFiles(
  files: readonly string[],
): readonly IndexedPaletteFile[] {
  const cached = indexedFilesCache.get(files);
  if (cached !== undefined) return cached;
  const sorted = [...files].sort((left, right) =>
    pathCollator.compare(left, right),
  );
  const order = new Map<string, number>();
  for (let i = 0; i < sorted.length; i += 1) {
    if (!order.has(sorted[i]!)) order.set(sorted[i]!, i);
  }
  const indexed: IndexedPaletteFile[] = files.map((path, index) => {
    const base = pathBaseName(path);
    return {
      path,
      base,
      index,
      order: order.get(path) ?? 0,
      normalizedBase: normalizeSearchText(base),
      normalizedPath: normalizeSearchText(path),
    };
  });
  indexedFilesCache.set(files, indexed);
  return indexed;
}

function fastPlainRank(value: string, query: string, base: number): number | null {
  if (!value) return null;
  if (value.startsWith(query)) return base;
  if (value.includes(query)) return base + 1;
  let cursor = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === query[cursor]) {
      cursor++;
      if (cursor === query.length) return base + 2;
    }
  }
  return null;
}

export function filterPaletteFiles(
  files: readonly string[],
  query: string,
  options: FilterPaletteFilesOptions = {},
): string[] {
  const normalized = normalizeSearchText(query);
  const recent = options.recentFiles ?? [];
  const recentIndex = recent.length
    ? new Map(recent.map((path, index) => [path, index]))
    : null;
  const indexed = indexedPaletteFiles(files);
  if (!normalized) {
    return [...indexed]
      .sort((left, right) => {
        const leftRecent = recentIndex?.get(left.path);
        const rightRecent = recentIndex?.get(right.path);
        if (leftRecent !== undefined || rightRecent !== undefined) {
          if (leftRecent === undefined) return 1;
          if (rightRecent === undefined) return -1;
          return leftRecent - rightRecent;
        }
        return left.order - right.order || left.index - right.index;
      })
      .map((entry) => entry.path);
  }

  const matcher = options.matcher ?? null;
  const matched: {
    path: string;
    index: number;
    order: number;
    rank: number;
    recent: number | undefined;
  }[] = [];
  for (let i = 0; i < indexed.length; i++) {
    const item = indexed[i]!;
    const nameRank =
      matcher === null
        ? fastPlainRank(item.normalizedBase, normalized, 0)
        : textMatchRank(item.base, normalized, matcher, 0);
    const pathRank =
      nameRank === 0
        ? null
        : matcher === null
          ? fastPlainRank(item.normalizedPath, normalized, 1)
          : textMatchRank(item.path, normalized, matcher, 1);
    const rank =
      nameRank === null
        ? pathRank
        : pathRank === null
          ? nameRank
          : Math.min(nameRank, pathRank);
    if (rank !== null) {
      matched.push({
        path: item.path,
        index: item.index,
        order: item.order,
        rank,
        recent: recentIndex?.get(item.path),
      });
    }
  }
  matched.sort((left, right) => {
    if (left.rank !== right.rank) return left.rank - right.rank;
    if (left.recent !== undefined || right.recent !== undefined) {
      if (left.recent === undefined) return 1;
      if (right.recent === undefined) return -1;
      if (left.recent !== right.recent) return left.recent - right.recent;
    }
    return left.order - right.order || left.index - right.index;
  });
  return matched.map((entry) => entry.path);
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
