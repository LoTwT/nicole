import { describe, expect, it } from "vitest";

import { parseDelimitedTable } from "./csv";

describe("parseDelimitedTable", () => {
  it("parses RFC-4180 CSV with quotes, escaped quotes, embedded newlines, and mid-field quotes", () => {
    const csv = [
      'Name,Notes,Size',
      '"Alice","Line 1\n""Quoted"" Line 2",15" screen',
      'Bob,Plain',
      '',
    ].join("\n");
    const result = parseDelimitedTable(csv, ",");
    expect(result.empty).toBe(false);
    expect(result.totalRows).toBe(3);
    expect(result.totalCols).toBe(3);
    expect(result.renderedCols).toBe(3);
    expect(result.truncatedRows).toBe(false);
    expect(result.truncatedCols).toBe(false);
    expect(result.headers).toEqual(["Name", "Notes", "Size"]);
    expect(result.rows).toEqual([
      ["Alice", 'Line 1\n"Quoted" Line 2', '15" screen'],
      ["Bob", "Plain", ""],
    ]);
  });

  it("parses TSV and handles empty input", () => {
    const tsv = "col1\tcol2\n15\" display\t200\n";
    const parsed = parseDelimitedTable(tsv, "\t");
    expect(parsed.headers).toEqual(["col1", "col2"]);
    expect(parsed.rows).toEqual([['15" display', "200"]]);

    const empty = parseDelimitedTable("", ",");
    expect(empty.empty).toBe(true);
    expect(empty.totalRows).toBe(0);
    expect(empty.totalCols).toBe(0);
  });

  it("enforces maxCells product cap and maxCols while reporting accurate total dimensions", () => {
    const header = Array.from({ length: 12 }, (_, i) => `c${i}`).join(",");
    const dataRows = Array.from({ length: 30 }, (_, r) =>
      Array.from({ length: 12 }, (_, c) => `${r}-${c}`).join(","),
    );
    const csv = [header, ...dataRows].join("\n");

    const parsed = parseDelimitedTable(csv, ",", {
      maxRows: 5000,
      maxCols: 10,
      maxCells: 100,
    });
    expect(parsed.totalRows).toBe(31);
    expect(parsed.totalCols).toBe(12);
    expect(parsed.renderedCols).toBe(10);
    expect(parsed.truncatedCols).toBe(true);
    expect(parsed.truncatedRows).toBe(true);
    expect(parsed.rows).toHaveLength(10);
    expect(parsed.rows.length * parsed.renderedCols).toBeLessThanOrEqual(100);
  });
});
