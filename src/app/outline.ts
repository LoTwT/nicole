import type { FrontmatterLineDocument } from "../editor/frontmatter";
import type { DocumentHeading } from "../editor/headings";
import { cachedFrontmatterLines } from "../editor/markdown-context";

export const OUTLINE_FIXED_MIN_WIDTH = 840;
export const OUTLINE_PANEL_WIDTH = 220;
export const OUTLINE_JUMP_MARGIN = 24;
export const OUTLINE_UPDATE_DELAY_MS = 300;

export const outlinePlacement = (contentWidth: number): "fixed" | "floating" =>
  contentWidth >= OUTLINE_FIXED_MIN_WIDTH ? "fixed" : "floating";

export function outlineHeadings(doc: FrontmatterLineDocument, headings: readonly DocumentHeading[]): DocumentHeading[] {
  if (!headings.length) return [];
  const fm = cachedFrontmatterLines(doc), bodyStart = fm?.closed ? fm.endLine : 0;
  const visible = headings.filter((h) => h.level <= 3 && (!fm?.closed || h.line > bodyStart));
  const levelOne = visible.filter((h) => h.level === 1);
  if (levelOne.length !== 1) return visible;
  const soleH1 = levelOne[0]!;
  for (let line = bodyStart + 1, limit = Math.min(doc.lines, soleH1.line); line <= limit; line++) {
    if (doc.line(line).text.trim() !== "") return line === soleH1.line ? visible.filter((h) => h !== soleH1) : visible;
  }
  return visible;
}

export function activeOutlineHeadingIndex(headings: readonly DocumentHeading[], topLine: number): number | null {
  let low = 0, high = headings.length;
  while (low < high) { const mid = (low + high) >>> 1; if (headings[mid]!.line <= topLine) low = mid + 1; else high = mid; }
  return low > 0 ? low - 1 : null;
}
