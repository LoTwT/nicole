import { describe, expect, it } from "vitest";

import {
  scrollAnchor,
  scrollTopForAnchor,
  visibleTopHeight,
} from "./scroll";

describe("scroll geometry", () => {
  it("measures the viewport top from the first line, below the padding", () => {
    expect(visibleTopHeight(0, 48)).toBe(0);
    expect(visibleTopHeight(48, 48)).toBe(1);
    expect(visibleTopHeight(636, 48)).toBe(589);
  });

  it("reports the top visible line with its in-line offset", () => {
    const anchor = scrollAnchor(636, 48, 20, 581.28);
    expect(anchor.line).toBe(20);
    expect(anchor.offset).toBeCloseTo(6.72);
  });

  it("keeps a negative offset while the top padding is in view", () => {
    expect(scrollAnchor(0, 48, 1, 0)).toEqual({ line: 1, offset: -48 });
  });

  it("round-trips a scroll position through an anchor", () => {
    const anchor = scrollAnchor(636, 48, 20, 581.28);
    expect(scrollTopForAnchor(anchor, 48, 581.28)).toBeCloseTo(636);
    const padded = scrollAnchor(0, 48, 1, 0);
    expect(scrollTopForAnchor(padded, 48, 0)).toBe(0);
  });

  it("does not scroll above the document", () => {
    expect(scrollTopForAnchor({ line: 1, offset: -20 }, 0, 0)).toBe(0);
  });
});
