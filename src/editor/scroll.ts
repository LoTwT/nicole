export interface ScrollAnchor { line: number; offset: number }

export const visibleTopHeight = (scrollTop: number, paddingTop: number): number => Math.max(0, scrollTop - paddingTop + 1);
export const scrollAnchor = (scrollTop: number, paddingTop: number, line: number, lineTop: number): ScrollAnchor => ({
  line, offset: scrollTop - paddingTop - lineTop,
});
export const scrollTopForAnchor = (anchor: ScrollAnchor, paddingTop: number, lineTop: number): number =>
  Math.max(0, paddingTop + lineTop + anchor.offset);
