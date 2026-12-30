import { describe, expect, it } from "vitest";

import { layoutRecentRows } from "./recent-layout";

const widths = [100, 100, 100, 100, 100];
const rowLengths = (items: number[], itemWidths: number[], maxWidth: number, gap = 6) =>
  layoutRecentRows(items, itemWidths, maxWidth, gap).map((row) => row.length);

describe("layoutRecentRows", () => {
  it("keeps one through five items on one row when they fit", () => {
    for (let count = 1; count <= 5; count++) {
      const items = Array.from({ length: count }, (_, index) => index);
      expect(layoutRecentRows(items, widths.slice(0, count), 600, 6)).toEqual([items]);
    }
  });

  it("balances a medium width into 2+2 or 3+2", () => {
    expect(rowLengths([1, 2, 3, 4], widths.slice(0, 4), 320)).toEqual([2, 2]);
    expect(rowLengths([1, 2, 3, 4, 5], widths, 320)).toEqual([3, 2]);
  });

  it("keeps a narrow layout in recent order", () => {
    expect(rowLengths([1, 2, 3], widths.slice(0, 3), 220)).toEqual([2, 1]);
    expect(rowLengths([1, 2, 3, 4], widths.slice(0, 4), 220)).toEqual([2, 2]);
    expect(layoutRecentRows([1, 2, 3, 4, 5], widths, 220, 6)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("uses actual widths instead of the widest-item estimate", () => {
    expect(rowLengths([1, 2, 3, 4, 5], [131, 148, 118, 158, 95], 420)).toEqual([3, 2]);
  });

  it("tries a front-light balanced split before adding a third row", () => {
    expect(rowLengths([1, 2, 3, 4, 5], [143, 132, 198, 86, 86], 420, 16)).toEqual([2, 3]);
  });

  it("keeps a balanced three-row split when both two-row splits fail", () => {
    expect(rowLengths([1, 2, 3, 4, 5], [143, 132, 198, 180, 180], 420, 16)).toEqual([2, 2, 1]);
  });

  it("tries every balanced allocation at a row count", () => {
    expect(rowLengths([1, 2, 3, 4, 5], [100, 100, 300, 100, 100], 320, 8)).toEqual([2, 1, 2]);
  });

  it("counts the gaps between capsules", () => {
    expect(layoutRecentRows([1, 2, 3], [100, 100, 100], 312, 6)).toEqual([[1, 2, 3]]);
    expect(rowLengths([1, 2, 3], [100, 100, 100], 311)).toEqual([2, 1]);
  });

  it("handles a single row and an empty list", () => {
    expect(layoutRecentRows([1], [100], 100, 6)).toEqual([[1]]);
    expect(layoutRecentRows([], [], 420, 6)).toEqual([]);
  });
});
