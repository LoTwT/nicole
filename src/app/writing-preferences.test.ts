import { describe, expect, it } from "vitest";
import {
  compileReadingCSS,
  defaultWritingPreferences,
  normalizeWritingPreferences,
  writingDocumentStatistics,
  writingStatistics,
  writingStatisticsForSelection,
} from "./writing-preferences";

describe("writing preferences", () => {
  it("uses theme defaults and bounds numeric settings independently", () => {
    expect(defaultWritingPreferences()).toMatchObject({
      fontSize: 18,
      lineHeight: 1.7,
      contentWidth: 65,
      focusMode: false,
      cjkTypography: true,
    });
    expect(
      normalizeWritingPreferences({
        fontSize: 99,
        lineHeight: Number.NaN,
        contentWidth: 12,
        focusMode: true,
      }),
    ).toMatchObject({
      fontSize: 36,
      lineHeight: 1.7,
      contentWidth: 40,
      focusMode: true,
      cjkTypography: true,
    });
    expect(normalizeWritingPreferences({ cjkTypography: false }).cjkTypography).toBe(false);
    expect(normalizeWritingPreferences({ cjkTypography: undefined }).cjkTypography).toBe(true);
    for (const invalid of ["false", 0, null, {}]) {
      expect(
        normalizeWritingPreferences({
          cjkTypography: invalid as unknown as boolean,
        }).cjkTypography,
      ).toBe(true);
    }
  });
  it("scopes accepted CSS and rejects resource, layout, and unbalanced-quote escapes", () => {
    expect(
      compileReadingCSS(
        "/* reader's note */ .cm-content, p { color: red; font-family: \"Playfair's Display\", 'PingFang SC', serif; margin: 1rem; }",
      ),
    ).toEqual({
      css: "[data-nicole-reading] .cm-content,[data-nicole-reading] p { color: red;font-family: \"Playfair's Display\", 'PingFang SC', serif;margin: 1rem }",
      error: null,
    });
    for (const source of [
      "@import 'https://x';",
      "p { color: url(https://x); }",
      "p { position: fixed; }",
      ":root { color: red; }",
      "p { color: red;",
      "p { background-color: u\\72l(x); }",
      "p { --image: u/**/rl(https://example.test/image.png); }",
      'p { font-family: "Georgia; }',
      "p { font-family: 'Georgia; }",
      'p { font-family: "Georgia; color: red"; }',
      'p { font-family: "Georgia; }\nh1 { font-family: Arial"; }',
      'p { font-family: "\'" \'"; }',
      'p { font-family: "Georgia\n"; }',
    ])
      expect(compileReadingCSS(source).error, source).not.toBeNull();
  });
  it("counts document and selection without stripping Markdown", () => {
    expect(writingStatistics("你好 hello world", "你好")).toEqual({
      words: 4,
      selectedWords: 2,
      hasSelection: true,
      minutes: 1,
    });
    const base = writingDocumentStatistics("你好 hello world");
    expect(writingStatisticsForSelection(base, "")).toEqual(
      writingStatistics("你好 hello world", ""),
    );
    expect(writingStatisticsForSelection(base, "你好")).toEqual(
      writingStatistics("你好 hello world", "你好"),
    );
    expect(writingStatistics("")).toEqual({
      words: 0,
      selectedWords: 0,
      hasSelection: false,
      minutes: 0,
    });
  });
});
