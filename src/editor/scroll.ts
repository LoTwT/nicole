export interface ScrollAnchor {
  line: number;
  offset: number;
}

export function visibleTopHeight(
  scrollTop: number,
  paddingTop: number,
): number {
  return Math.max(0, scrollTop - paddingTop + 1);
}

export function scrollAnchor(
  scrollTop: number,
  paddingTop: number,
  line: number,
  lineTop: number,
): ScrollAnchor {
  return { line, offset: scrollTop - paddingTop - lineTop };
}

export function scrollTopForAnchor(
  anchor: ScrollAnchor,
  paddingTop: number,
  lineTop: number,
): number {
  return Math.max(0, paddingTop + lineTop + anchor.offset);
}
