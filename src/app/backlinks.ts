import { markdownLanguage } from "@codemirror/lang-markdown";

import { decodeLinkDestination } from "./link-navigation";
import { frontmatterEnd } from "./link-references";
import {
  pathBaseName,
  relativeParent,
  resolveWorkspaceRelativePath,
} from "./paths";

export type BacklinkKind = "markdown" | "wiki";

export interface BacklinkCandidateDocument {
  path: string;
  content: string;
}

export interface BacklinkMatch {
  sourcePath: string;
  /** 1-based line number in the source document. */
  line: number;
  /** 1-based UTF-16 column within the source line. */
  column: number;
  /** 0-based UTF-16 offset in the source document. */
  offset: number;
  /** Trimmed single-line context snippet. */
  context: string;
  /** Start offset of the matched link within `context`. */
  matchStart: number;
  /** End offset of the matched link within `context`. */
  matchEnd: number;
  kind: BacklinkKind;
}

export interface BacklinkGroup {
  sourcePath: string;
  matches: BacklinkMatch[];
}

export interface FindBacklinksOptions {
  targetPath: string;
  diskCandidates: readonly BacklinkCandidateDocument[];
  allMarkdownPaths: readonly string[];
  dirtyTabs?: readonly BacklinkCandidateDocument[];
}

export interface BacklinkQueryResult {
  groups: BacklinkGroup[];
  totalMatches: number;
}

export interface BacklinksCacheStats {
  hits: number;
  misses: number;
}

export interface BacklinksIndex {
  findBacklinks(options: FindBacklinksOptions): BacklinkQueryResult;
  clear(): void;
  stats(): BacklinksCacheStats;
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WIKI_ILLEGAL_CHARS = /[\u0000-\u001F\u007F\\:?]/;
const WIKI_PATTERN = /\[\[([^\[\]\r\n]+)\]\]/g;
const MAX_CONTEXT_LENGTH = 160;
const CONTEXT_LEAD = 48;

const WIKI_SKIP_SUBTREE_NODES = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
  "Image",
]);

const MARKDOWN_LINK_PARENTS = new Set(["Link", "LinkReference"]);

type ExtractedOutgoingLink =
  | {
      kind: "markdown";
      resolvedPath: string;
      from: number;
      to: number;
    }
  | {
      kind: "wiki";
      resolvedPath: string | null;
      /** Non-null only for wiki targets without `/`, resolved against known workspace paths. */
      basenameTarget: string | null;
      from: number;
      to: number;
    };

interface TextRange {
  from: number;
  to: number;
}

interface CachedDocumentLinks {
  content: string;
  links: ExtractedOutgoingLink[];
}

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  let pos = index - 1;
  while (pos >= 0 && source[pos] === "\\") {
    backslashes += 1;
    pos -= 1;
  }
  return backslashes % 2 === 1;
}

function appendMdIfMissing(target: string): string | null {
  if (target === "" || target.endsWith("/")) {
    return null;
  }
  const lastSlash = target.lastIndexOf("/");
  const lastSegment = lastSlash < 0 ? target : target.slice(lastSlash + 1);
  if (lastSegment === "" || lastSegment === "." || lastSegment === "..") {
    return null;
  }
  return /\.md$/i.test(lastSegment) ? target : `${target}.md`;
}

function resolveWikiRelativePath(
  rawPath: string,
  sourcePath: string,
): string | null {
  if (
    rawPath === "" ||
    rawPath.startsWith("//") ||
    WIKI_ILLEGAL_CHARS.test(rawPath)
  ) {
    return null;
  }
  const rootRelative = rawPath.startsWith("/");
  const rawSegments = (rootRelative ? rawPath.slice(1) : rawPath).split("/");
  if (rawSegments.length === 0 || rawSegments.some((part) => part === "")) {
    return null;
  }
  const segments = rootRelative
    ? []
    : sourcePath.split("/").slice(0, -1).filter(Boolean);
  for (const part of rawSegments) {
    if (part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.length > 0 ? segments.join("/") : null;
}

function resolveMarkdownDestination(
  rawUrl: string,
  sourcePath: string,
): string | null {
  const decoded = decodeLinkDestination(rawUrl);
  if (
    decoded.trim() === "" ||
    decoded.startsWith("#") ||
    SCHEME.test(decoded)
  ) {
    return null;
  }
  const fragmentAt = decoded.indexOf("#");
  const rawPath = fragmentAt < 0 ? decoded : decoded.slice(0, fragmentAt);
  const resolved = resolveWorkspaceRelativePath(rawPath, sourcePath);
  if (resolved === null || !/\.md$/i.test(resolved)) {
    return null;
  }
  return resolved;
}

function overlapsExcluded(
  ranges: readonly TextRange[],
  from: number,
  to: number,
): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const current = ranges[mid]!;
    if (current.to <= from) {
      low = mid + 1;
    } else if (current.from >= to) {
      high = mid - 1;
    } else {
      return true;
    }
  }
  return false;
}

function mergeSortedRanges(ranges: TextRange[]): TextRange[] {
  if (ranges.length <= 1) {
    return ranges;
  }
  ranges.sort((left, right) => left.from - right.from || left.to - right.to);
  const merged: TextRange[] = [ranges[0]!];
  for (let index = 1; index < ranges.length; index += 1) {
    const current = ranges[index]!;
    const last = merged[merged.length - 1]!;
    if (current.from <= last.to) {
      if (current.to > last.to) {
        last.to = current.to;
      }
    } else {
      merged.push(current);
    }
  }
  return merged;
}

function extractOutgoingLinks(
  sourcePath: string,
  content: string,
): ExtractedOutgoingLink[] {
  const metadataEnd = frontmatterEnd(content);
  const body = content.slice(metadataEnd);
  const links: ExtractedOutgoingLink[] = [];
  const excludedRanges: TextRange[] = [];

  markdownLanguage.parser.parse(body).iterate({
    enter(node) {
      if (WIKI_SKIP_SUBTREE_NODES.has(node.name)) {
        excludedRanges.push({
          from: node.from + metadataEnd,
          to: node.to + metadataEnd,
        });
        return false;
      }
      if (node.name === "LinkReference") {
        excludedRanges.push({
          from: node.from + metadataEnd,
          to: node.to + metadataEnd,
        });
        return;
      }
      if (node.name === "Link") {
        // Lezer parses any bare `[text]` (including the inner `[target]` of
        // `[[target]]`) as a shortcut `Link` with no destination or label.
        // Only real inline/reference links exclude wiki-link syntax inside them.
        const syntaxNode = node.node;
        const isRealLink =
          syntaxNode.getChild("URL") !== null ||
          syntaxNode.getChild("LinkLabel") !== null ||
          syntaxNode.getChild("LinkTitle") !== null ||
          content[node.to + metadataEnd - 1] === ")";
        if (isRealLink) {
          excludedRanges.push({
            from: node.from + metadataEnd,
            to: node.to + metadataEnd,
          });
        }
        return;
      }
      if (node.name !== "URL") {
        return;
      }
      const parent = node.node.parent;
      if (parent === null || !MARKDOWN_LINK_PARENTS.has(parent.name)) {
        return;
      }
      const urlFrom = node.from + metadataEnd;
      const urlTo = node.to + metadataEnd;
      const resolvedPath = resolveMarkdownDestination(
        content.slice(urlFrom, urlTo),
        sourcePath,
      );
      if (resolvedPath === null) {
        return;
      }
      links.push({
        kind: "markdown",
        resolvedPath,
        from: parent.from + metadataEnd,
        to: parent.to + metadataEnd,
      });
    },
  });

  if (body.includes("[[")) {
    const mergedExcluded = mergeSortedRanges(excludedRanges);
    WIKI_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = WIKI_PATTERN.exec(body)) !== null) {
      const from = metadataEnd + match.index;
      const to = from + match[0].length;
      if (isEscaped(content, from)) {
        continue;
      }
      if (
        from > 0 &&
        content[from - 1] === "!" &&
        !isEscaped(content, from - 1)
      ) {
        continue;
      }
      if (overlapsExcluded(mergedExcluded, from, to)) {
        continue;
      }
      const rawInner = match[1]!;
      const pipeAt = rawInner.indexOf("|");
      const withoutAlias = pipeAt < 0 ? rawInner : rawInner.slice(0, pipeAt);
      const hashAt = withoutAlias.indexOf("#");
      const rawTarget = (
        hashAt < 0 ? withoutAlias : withoutAlias.slice(0, hashAt)
      ).trim();
      if (rawTarget === "" || WIKI_ILLEGAL_CHARS.test(rawTarget)) {
        continue;
      }
      const withExt = appendMdIfMissing(rawTarget);
      if (withExt === null) {
        continue;
      }
      if (withExt.includes("/")) {
        const resolvedPath = resolveWikiRelativePath(withExt, sourcePath);
        if (resolvedPath !== null && /\.md$/i.test(resolvedPath)) {
          links.push({
            kind: "wiki",
            resolvedPath,
            basenameTarget: null,
            from,
            to,
          });
        }
      } else {
        links.push({
          kind: "wiki",
          resolvedPath: null,
          basenameTarget: withExt,
          from,
          to,
        });
      }
    }
  }

  links.sort((left, right) => left.from - right.from || left.to - right.to);
  return links;
}

function resolveOutgoingLinkTarget(
  link: ExtractedOutgoingLink,
  sourcePath: string,
  knownPaths: ReadonlySet<string>,
  basenameMap: ReadonlyMap<string, readonly string[]>,
): string | null {
  if (link.kind === "markdown") {
    return link.resolvedPath;
  }
  if (link.resolvedPath !== null) {
    return link.resolvedPath;
  }
  const basename = link.basenameTarget;
  if (basename === null) {
    return null;
  }
  // Strict priority order:
  // (a) same directory <sourceDir>/<name>.md
  const sourceDir = relativeParent(sourcePath);
  const sameDirCandidate =
    sourceDir === "." ? basename : `${sourceDir}/${basename}`;
  if (knownPaths.has(sameDirCandidate)) {
    return sameDirCandidate;
  }
  // (b) workspace root <name>.md
  if (sourceDir !== "." && knownPaths.has(basename)) {
    return basename;
  }
  // (c) unique basename match in allMarkdownPaths (ambiguous -> do not guess)
  const matches = basenameMap.get(basename);
  if (matches !== undefined && matches.length === 1) {
    return matches[0]!;
  }
  return null;
}

interface LineIndex {
  starts: number[];
  ends: number[];
}

function buildLineIndex(content: string): LineIndex {
  const starts: number[] = [0];
  const ends: number[] = [];
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    if (code === 13) {
      ends.push(index);
      if (content.charCodeAt(index + 1) === 10) {
        index += 1;
      }
      starts.push(index + 1);
    } else if (code === 10) {
      ends.push(index);
      starts.push(index + 1);
    }
  }
  ends.push(content.length);
  return { starts, ends };
}

function lineIndexForOffset(lineIndex: LineIndex, offset: number): number {
  let low = 0;
  let high = lineIndex.starts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lineIndex.starts[mid]! <= offset) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return Math.max(0, high);
}

function buildSnippet(
  rawLine: string,
  lineMatchStart: number,
  lineMatchEnd: number,
): { context: string; matchStart: number; matchEnd: number } {
  const leadingWhitespace = rawLine.length - rawLine.trimStart().length;
  const trimmed = rawLine.trim();
  let matchStart = Math.max(
    0,
    Math.min(trimmed.length, lineMatchStart - leadingWhitespace),
  );
  let matchEnd = Math.max(
    matchStart,
    Math.min(trimmed.length, lineMatchEnd - leadingWhitespace),
  );

  if (trimmed.length <= MAX_CONTEXT_LENGTH) {
    return { context: trimmed, matchStart, matchEnd };
  }

  let windowStart = Math.max(0, matchStart - CONTEXT_LEAD);
  let windowEnd = Math.min(trimmed.length, windowStart + MAX_CONTEXT_LENGTH);
  if (windowEnd - windowStart < MAX_CONTEXT_LENGTH) {
    windowStart = Math.max(0, windowEnd - MAX_CONTEXT_LENGTH);
  }
  const hasPrefix = windowStart > 0;
  const hasSuffix = windowEnd < trimmed.length;
  const slice = trimmed.slice(windowStart, windowEnd);
  const context = `${hasPrefix ? "…" : ""}${slice}${hasSuffix ? "…" : ""}`;
  const minStart = hasPrefix ? 1 : 0;
  const maxEnd = context.length - (hasSuffix ? 1 : 0);
  const shift = minStart - windowStart;
  const adjustedStart = Math.max(
    minStart,
    Math.min(maxEnd, matchStart + shift),
  );
  const adjustedEnd = Math.max(
    adjustedStart,
    Math.min(maxEnd, matchEnd + shift),
  );
  return {
    context,
    matchStart: adjustedStart,
    matchEnd: adjustedEnd,
  };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Creates a reusable backlinks query index with a per-(path, content)
 * outgoing-link cache so switching active tabs avoids re-parsing unchanged
 * workspace documents.
 */
export function createBacklinksIndex(): BacklinksIndex {
  const cache = new Map<string, CachedDocumentLinks>();
  let hits = 0;
  let misses = 0;

  function findBacklinks(options: FindBacklinksOptions): BacklinkQueryResult {
    const { targetPath, diskCandidates, allMarkdownPaths, dirtyTabs } = options;

    const merged = new Map<string, string>();
    for (const candidate of diskCandidates) {
      merged.set(candidate.path, candidate.content);
    }
    if (dirtyTabs !== undefined) {
      for (const tab of dirtyTabs) {
        merged.set(tab.path, tab.content);
      }
    }

    // Prune stale cache entries so deleted or switched-workspace files do not linger.
    for (const cachedPath of cache.keys()) {
      if (!merged.has(cachedPath)) {
        cache.delete(cachedPath);
      }
    }

    const knownPaths = new Set<string>(allMarkdownPaths);
    knownPaths.add(targetPath);
    if (dirtyTabs !== undefined) {
      for (const tab of dirtyTabs) {
        knownPaths.add(tab.path);
      }
    }

    const basenameMap = new Map<string, string[]>();
    for (const filePath of knownPaths) {
      const base = pathBaseName(filePath);
      const list = basenameMap.get(base);
      if (list === undefined) {
        basenameMap.set(base, [filePath]);
      } else {
        list.push(filePath);
      }
    }

    const groups: BacklinkGroup[] = [];
    let totalMatches = 0;

    for (const [sourcePath, content] of merged) {
      if (sourcePath === targetPath) {
        continue;
      }

      const cached = cache.get(sourcePath);
      let links: ExtractedOutgoingLink[];
      if (cached !== undefined && cached.content === content) {
        hits += 1;
        links = cached.links;
      } else {
        misses += 1;
        links = extractOutgoingLinks(sourcePath, content);
        cache.set(sourcePath, { content, links });
      }

      const matchingLinks: ExtractedOutgoingLink[] = [];
      for (const link of links) {
        const resolved = resolveOutgoingLinkTarget(
          link,
          sourcePath,
          knownPaths,
          basenameMap,
        );
        if (resolved === targetPath && resolved !== sourcePath) {
          matchingLinks.push(link);
        }
      }
      if (matchingLinks.length === 0) {
        continue;
      }

      const lineIndex = buildLineIndex(content);
      const matches: BacklinkMatch[] = matchingLinks.map((link) => {
        const idx = lineIndexForOffset(lineIndex, link.from);
        const lineStart = lineIndex.starts[idx]!;
        const lineEnd = lineIndex.ends[idx]!;
        const rawLine = content.slice(lineStart, lineEnd);
        const lineMatchStart = link.from - lineStart;
        const lineMatchEnd = Math.min(link.to, lineEnd) - lineStart;
        const snippet = buildSnippet(rawLine, lineMatchStart, lineMatchEnd);
        return {
          sourcePath,
          line: idx + 1,
          column: lineMatchStart + 1,
          offset: link.from,
          context: snippet.context,
          matchStart: snippet.matchStart,
          matchEnd: snippet.matchEnd,
          kind: link.kind,
        };
      });

      matches.sort((left, right) => left.offset - right.offset);
      groups.push({ sourcePath, matches });
      totalMatches += matches.length;
    }

    groups.sort((left, right) => compareStrings(left.sourcePath, right.sourcePath));
    return { groups, totalMatches };
  }

  function clear() {
    cache.clear();
    hits = 0;
    misses = 0;
  }

  function stats(): BacklinksCacheStats {
    return { hits, misses };
  }

  return { findBacklinks, clear, stats };
}

/** Stateless convenience wrapper for one-off backlink queries. */
export function findBacklinks(
  options: FindBacklinksOptions,
): BacklinkQueryResult {
  return createBacklinksIndex().findBacklinks(options);
}
