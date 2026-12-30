import type { SearchMatch, SearchPart } from "../services/search";
import { lineStartOffsetExact } from "./line-endings";

interface SearchSegment { text: string; highlighted: boolean; zeroWidth: boolean; matchIndex: number | null }
export interface SearchResultLine {
  path: string; line: number; text: string; fingerprint: string;
  prefixTruncated: boolean; suffixTruncated: boolean; matches: SearchMatch[]; segments: SearchSegment[];
}
export interface SearchFileGroup { path: string; name: string; folder: string; matchCount: number; lines: SearchResultLine[] }
export interface SearchOpenTarget { generation: number; line: SearchResultLine; match: SearchMatch }

function lineSegments(text: string, matches: readonly SearchMatch[]): SearchSegment[] {
  const ranges = matches
    .map((m, index) => ({ m, index }))
    .filter(({ m }) => m.highlightStart >= 0 && m.highlightEnd >= m.highlightStart)
    .map(({ m, index }) => ({ start: Math.min(text.length, m.highlightStart), end: Math.min(text.length, m.highlightEnd), index }))
    .sort((l, r) => l.start - r.start || l.end - r.end || l.index - r.index);
  const segments: SearchSegment[] = [], zeroPositions = new Set<number>();
  let at = 0;
  for (const r of ranges) {
    if (r.end < at) continue;
    if (r.start < at) r.start = at;
    if (r.start > at) segments.push({ text: text.slice(at, r.start), highlighted: false, zeroWidth: false, matchIndex: null });
    if (r.end > r.start) segments.push({ text: text.slice(r.start, r.end), highlighted: true, zeroWidth: false, matchIndex: r.index });
    else if (!zeroPositions.has(r.start)) { zeroPositions.add(r.start); segments.push({ text: "", highlighted: true, zeroWidth: true, matchIndex: r.index }); }
    at = Math.max(at, r.end);
  }
  if (at < text.length) segments.push({ text: text.slice(at), highlighted: false, zeroWidth: false, matchIndex: null });
  return segments;
}

export function searchLineFromPart(part: SearchPart): SearchResultLine | null {
  const path = part.path ?? "", line = part.line ?? 0, matches = part.matches ?? [];
  if (part.type !== "line" || !path || line < 1 || !matches.length) return null;
  const text = part.text ?? "";
  return {
    path, line, text, fingerprint: part.lineFingerprint ?? "",
    prefixTruncated: part.prefixTruncated === true, suffixTruncated: part.suffixTruncated === true,
    matches, segments: lineSegments(text, matches),
  };
}

export const splitSearchPath = (path: string) => {
  const s = path.lastIndexOf("/");
  return s === -1 ? { name: path, folder: "" } : { name: path.slice(s + 1), folder: path.slice(0, s) };
};
export const formatSearchSummary = (files: number, matches: number): string => `${files} 个文件中有 ${matches} 处结果`;

export function searchErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const invalid = "workspace: invalid search pattern: ", at = text.indexOf(invalid);
  if (at !== -1) { const d = text.slice(at + invalid.length).trim(); return d ? `正则表达式无效：${d}` : "正则表达式无效"; }
  if (text.includes("workspace: no folder is open")) return "没有打开工作区";
  if (text.includes("workspace: folder changed")) return "工作区已切换，请重新搜索";
  const detail = text.replace(/^workspace:\s*/, "").trim();
  return detail ? `搜索失败：${detail}` : "搜索失败";
}

function mul1b3(hi: number, lo: number): [number, number] {
  const t0 = (lo & 0xffff) * 0x1b3, t1 = (lo >>> 16) * 0x1b3 + (t0 >>> 16);
  return [(Math.imul(hi, 0x1b3) + ((lo << 8) >>> 0) + (t1 >>> 16)) >>> 0, (((t1 & 0xffff) << 16) | (t0 & 0xffff)) >>> 0];
}

export function searchFingerprint(text: string): string {
  let fHi = 0xcbf29ce4, fLo = 0x84222325, sHi = 0xcbf29ce4, sLo = 0x84222325;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    for (const byte of [unit & 0xff, (unit >>> 8) & 0xff]) {
      [fHi, fLo] = mul1b3(fHi, (fLo ^ byte) >>> 0);
      [sHi, sLo] = mul1b3(sHi, sLo);
      sLo = (sLo ^ byte) >>> 0;
    }
  }
  return [fHi, fLo, sHi, sLo].map((v) => v.toString(16).padStart(8, "0")).join("");
}

export function locateSearchMatch(docText: string, line: SearchResultLine, match: SearchMatch): { from: number; to: number } | null {
  if (!line.fingerprint || !match.fingerprint) return null;
  const lineStart = lineStartOffsetExact(docText, line.line);
  if (lineStart === null) return null;
  const lineEndAt = (s: number) => { const nl = docText.indexOf("\n", s); return nl === -1 ? docText.length : nl; };
  const currentLine = docText.slice(lineStart, lineEndAt(lineStart));
  const column = Math.max(0, Math.trunc(match.column)), length = Math.max(0, Math.trunc(match.length));
  if (searchFingerprint(currentLine) !== line.fingerprint || column > currentLine.length) return null;
  const from = lineStart + column, to = from + length;
  if (
    to > docText.length || (match.startsAtDocumentStart && from !== 0) ||
    (match.startsAtLineStart && from !== lineStart) || searchFingerprint(docText.slice(from, to)) !== match.fingerprint
  ) return null;
  const endLineStart = match.endLine === line.line ? lineStart : match.endLine > line.line ? lineStartOffsetExact(docText, match.endLine - line.line + 1, lineStart) : null;
  if (endLineStart === null || endLineStart < lineStart) return null;
  const endLineEnd = lineEndAt(endLineStart);
  return searchFingerprint(docText.slice(endLineStart, endLineEnd)) === match.endLineFingerprint &&
    to >= endLineStart && to <= endLineEnd && (!match.endsAtDocumentEnd || to === docText.length) && (!match.endsAtLineEnd || to === endLineEnd)
    ? { from, to } : null;
}
