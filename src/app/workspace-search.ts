import type { SearchMatch, SearchPart } from "../services/mygo";

export interface SearchSegment {
  text: string;
  highlighted: boolean;
  zeroWidth: boolean;
  matchIndex: number | null;
}

export interface SearchResultLine {
  path: string;
  line: number;
  text: string;
  fingerprint: string;
  prefixTruncated: boolean;
  suffixTruncated: boolean;
  matches: SearchMatch[];
  segments: SearchSegment[];
}

export interface SearchFileGroup {
  path: string;
  name: string;
  folder: string;
  matchCount: number;
  lines: SearchResultLine[];
}

export interface SearchOpenTarget {
  generation: number;
  line: SearchResultLine;
  match: SearchMatch;
}

export function searchLineFromPart(part: SearchPart): SearchResultLine | null {
  if (part.type !== "line") return null;
  const path = part.path ?? "";
  const line = part.line ?? 0;
  const matches = part.matches ?? [];
  if (path === "" || line < 1 || matches.length === 0) return null;
  const text = part.text ?? "";
  return {
    path,
    line,
    text,
    fingerprint: part.lineFingerprint ?? "",
    prefixTruncated: part.prefixTruncated === true,
    suffixTruncated: part.suffixTruncated === true,
    matches,
    segments: searchLineSegments(text, matches),
  };
}

export function addSearchLine(
  groups: readonly SearchFileGroup[],
  part: SearchPart,
): SearchFileGroup[] {
  const line = searchLineFromPart(part);
  if (line === null) return [...groups];
  const index = groups.findIndex((group) => group.path === line.path);
  if (index === -1) {
    return [
      ...groups,
      {
        path: line.path,
        ...splitSearchPath(line.path),
        matchCount: line.matches.length,
        lines: [line],
      },
    ];
  }
  const existing = groups[index]!;
  const updated: SearchFileGroup = {
    ...existing,
    matchCount: existing.matchCount + line.matches.length,
    lines: [...existing.lines, line],
  };
  return groups.map((group, current) => (current === index ? updated : group));
}

export function splitSearchPath(path: string): {
  name: string;
  folder: string;
} {
  const slash = path.lastIndexOf("/");
  return slash === -1
    ? { name: path, folder: "" }
    : { name: path.slice(slash + 1), folder: path.slice(0, slash) };
}

export function formatSearchSummary(files: number, matches: number): string {
  return `${files} 个文件中有 ${matches} 处结果`;
}

export function searchErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const invalid = "workspace: invalid search pattern: ";
  const invalidAt = text.indexOf(invalid);
  if (invalidAt !== -1) {
    const detail = text.slice(invalidAt + invalid.length).trim();
    return detail === "" ? "正则表达式无效" : `正则表达式无效：${detail}`;
  }
  if (text.includes("workspace: no folder is open")) {
    return "没有打开工作区";
  }
  if (text.includes("workspace: folder changed")) {
    return "工作区已切换，请重新搜索";
  }
  const detail = text.replace(/^workspace:\s*/, "").trim();
  return detail === "" ? "搜索失败" : `搜索失败：${detail}`;
}

export function searchLineSegments(
  text: string,
  matches: readonly SearchMatch[],
): SearchSegment[] {
  const ranges = matches
    .map((match, index) => ({ match, index }))
    .filter(
      ({ match }) =>
        match.highlightStart >= 0 &&
        match.highlightEnd >= match.highlightStart,
    )
    .map(({ match, index }) => ({
      start: Math.min(text.length, match.highlightStart),
      end: Math.min(text.length, match.highlightEnd),
      index,
    }))
    .filter((range) => range.start <= range.end)
    .sort(
      (left, right) =>
        left.start - right.start ||
        left.end - right.end ||
        left.index - right.index,
    );

  const segments: SearchSegment[] = [];
  const zeroPositions = new Set<number>();
  let at = 0;
  for (const range of ranges) {
    if (range.end < at) continue;
    if (range.start < at) range.start = at;
    if (range.start > at) {
      segments.push({
        text: text.slice(at, range.start),
        highlighted: false,
        zeroWidth: false,
        matchIndex: null,
      });
    }
    if (range.end > range.start) {
      segments.push({
        text: text.slice(range.start, range.end),
        highlighted: true,
        zeroWidth: false,
        matchIndex: range.index,
      });
    } else if (!zeroPositions.has(range.start)) {
      zeroPositions.add(range.start);
      segments.push({
        text: "",
        highlighted: true,
        zeroWidth: true,
        matchIndex: range.index,
      });
    }
    at = Math.max(at, range.end);
  }
  if (at < text.length) {
    segments.push({
      text: text.slice(at),
      highlighted: false,
      zeroWidth: false,
      matchIndex: null,
    });
  }
  return segments;
}

export function searchFingerprint(text: string): string {
  let fHi = 0xcbf29ce4;
  let fLo = 0x84222325;
  let sHi = 0xcbf29ce4;
  let sLo = 0x84222325;
  const length = text.length;
  for (let index = 0; index < length; index += 1) {
    const unit = text.charCodeAt(index);
    const low = unit & 0xff;
    const high = (unit >>> 8) & 0xff;

    fLo = (fLo ^ low) >>> 0;
    let t0 = (fLo & 0xffff) * 0x1b3;
    let t1 = (fLo >>> 16) * 0x1b3 + (t0 >>> 16);
    fHi = (Math.imul(fHi, 0x1b3) + ((fLo << 8) >>> 0) + (t1 >>> 16)) >>> 0;
    fLo = (((t1 & 0xffff) << 16) | (t0 & 0xffff)) >>> 0;

    fLo = (fLo ^ high) >>> 0;
    t0 = (fLo & 0xffff) * 0x1b3;
    t1 = (fLo >>> 16) * 0x1b3 + (t0 >>> 16);
    fHi = (Math.imul(fHi, 0x1b3) + ((fLo << 8) >>> 0) + (t1 >>> 16)) >>> 0;
    fLo = (((t1 & 0xffff) << 16) | (t0 & 0xffff)) >>> 0;

    t0 = (sLo & 0xffff) * 0x1b3;
    t1 = (sLo >>> 16) * 0x1b3 + (t0 >>> 16);
    sHi = (Math.imul(sHi, 0x1b3) + ((sLo << 8) >>> 0) + (t1 >>> 16)) >>> 0;
    sLo = ((((t1 & 0xffff) << 16) | (t0 & 0xffff)) ^ low) >>> 0;

    t0 = (sLo & 0xffff) * 0x1b3;
    t1 = (sLo >>> 16) * 0x1b3 + (t0 >>> 16);
    sHi = (Math.imul(sHi, 0x1b3) + ((sLo << 8) >>> 0) + (t1 >>> 16)) >>> 0;
    sLo = ((((t1 & 0xffff) << 16) | (t0 & 0xffff)) ^ high) >>> 0;
  }
  return (
    fHi.toString(16).padStart(8, "0") +
    fLo.toString(16).padStart(8, "0") +
    sHi.toString(16).padStart(8, "0") +
    sLo.toString(16).padStart(8, "0")
  );
}

export function locateSearchMatch(
  docText: string,
  line: SearchResultLine,
  match: SearchMatch,
): { from: number; to: number } | null {
  if (line.fingerprint === "" || match.fingerprint === "") return null;
  const lineStart = lineStartOffset(docText, line.line);
  if (lineStart === null) return null;
  const newline = docText.indexOf("\n", lineStart);
  const lineEnd = newline === -1 ? docText.length : newline;
  const currentLine = docText.slice(lineStart, lineEnd);
  if (searchFingerprint(currentLine) !== line.fingerprint) return null;

  const column = Math.max(0, Math.trunc(match.column));
  const length = Math.max(0, Math.trunc(match.length));
  if (column > currentLine.length) return null;
  const from = lineStart + column;
  const to = from + length;
  if (to > docText.length) return null;
  if (
    (match.startsAtDocumentStart && from !== 0) ||
    (match.startsAtLineStart && from !== lineStart)
  ) {
    return null;
  }
  if (searchFingerprint(docText.slice(from, to)) !== match.fingerprint) {
    return null;
  }

  const endLineStart =
    match.endLine === line.line
      ? lineStart
      : match.endLine > line.line
        ? lineStartOffset(docText, match.endLine - line.line + 1, lineStart)
        : null;
  if (endLineStart === null || endLineStart < lineStart) return null;
  const endNewline = docText.indexOf("\n", endLineStart);
  const endLineEnd =
    endNewline === -1 ? docText.length : endNewline;
  const endLine = docText.slice(endLineStart, endLineEnd);
  if (searchFingerprint(endLine) !== match.endLineFingerprint) return null;
  if (to < endLineStart || to > endLineEnd) return null;
  if (match.endsAtDocumentEnd && to !== docText.length) return null;
  if (match.endsAtLineEnd && to !== endLineEnd) return null;
  return { from, to };
}

function lineStartOffset(
  text: string,
  line: number,
  initialStart = 0,
): number | null {
  if (line < 1) return null;
  let start = initialStart;
  for (let current = 1; current < line; current += 1) {
    const newline = text.indexOf("\n", start);
    if (newline === -1) return null;
    start = newline + 1;
  }
  return start;
}
