import type { FrontmatterLineDocument } from "../editor/frontmatter";
import type { DocumentHeading } from "../editor/headings";
import { cachedFrontmatterLines } from "../editor/markdown-context";

export const OUTLINE_FIXED_MIN_WIDTH = 840;
export const OUTLINE_PANEL_WIDTH = 220;
export const OUTLINE_JUMP_MARGIN = 24;
export const OUTLINE_UPDATE_DELAY_MS = 300;

export type OutlinePlacement = "fixed" | "floating";

export function outlinePlacement(contentWidth: number): OutlinePlacement {
  return contentWidth >= OUTLINE_FIXED_MIN_WIDTH ? "fixed" : "floating";
}

function firstNonEmptyBodyLine(
  doc: FrontmatterLineDocument,
  bodyStartLine: number,
  maxLine: number,
): number | null {
  const limit = Math.min(doc.lines, maxLine);
  for (let number = bodyStartLine + 1; number <= limit; number += 1) {
    if (doc.line(number).text.trim() !== "") {
      return number;
    }
  }
  return null;
}

export function outlineHeadings(
  doc: FrontmatterLineDocument,
  headings: readonly DocumentHeading[],
): DocumentHeading[] {
  if (headings.length === 0) {
    return [];
  }
  const frontmatter = cachedFrontmatterLines(doc);
  const frontmatterEndLine = frontmatter?.closed ? frontmatter.endLine : null;
  const visible = headings.filter(
    (heading) =>
      heading.level <= 3 &&
      (frontmatterEndLine === null || heading.line > frontmatterEndLine),
  );
  const levelOne = visible.filter((heading) => heading.level === 1);
  if (levelOne.length !== 1) {
    return visible;
  }
  const soleH1 = levelOne[0]!;
  const firstBodyLine = firstNonEmptyBodyLine(
    doc,
    frontmatter?.closed ? frontmatter.endLine : 0,
    soleH1.line,
  );
  if (firstBodyLine === null || soleH1.line !== firstBodyLine) {
    return visible;
  }
  return visible.filter((heading) => heading !== soleH1);
}

export function activeOutlineHeadingIndex(
  headings: readonly DocumentHeading[],
  topLine: number,
): number | null {
  let low = 0;
  let high = headings.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (headings[mid]!.line <= topLine) low = mid + 1;
    else high = mid;
  }
  return low > 0 ? low - 1 : null;
}
