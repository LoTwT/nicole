import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { DocInput, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { MarkdownParser } from "@lezer/markdown";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  extractHeadingsWithStatus,
  loadHeadingScanner,
} from "./headings";
import { mathMarkdown } from "./rendering/syntax";

function state(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [mathMarkdown] })],
  });
}

function extractHeadings(docState: EditorState) {
  return extractHeadingsWithStatus(docState).headings;
}

describe("extractHeadings lazy scanner loading", () => {
  it("loads the large-document scanner chunk on demand when syntaxTree is incomplete", async () => {
    vi.resetModules();
    const fresh = await import("./headings");
    const doc = `${"普通段落内容\n".repeat(4000)}# 末尾标题\n`;
    const docState = state(doc);
    expect(syntaxTreeAvailable(docState, docState.doc.length)).toBe(false);
    expect(fresh.pendingHeadingScanner()).toBeNull();

    const first = fresh.extractHeadingsWithStatus(docState);
    expect(first.complete).toBe(false);
    const loading = fresh.pendingHeadingScanner();
    expect(loading).not.toBeNull();
    const concurrent = fresh.extractHeadingsWithStatus(docState);
    expect(concurrent.complete).toBe(false);
    expect(fresh.pendingHeadingScanner()).toBe(loading);
    await loading;
    expect(fresh.pendingHeadingScanner()).toBeNull();

    const second = fresh.extractHeadingsWithStatus(docState);
    expect(second.complete).toBe(true);
    expect(second.headings).toEqual([
      {
        level: 1,
        text: "末尾标题",
        position: doc.indexOf("# 末尾标题"),
        line: 4001,
      },
    ]);
  });

  it("resets pendingHeadingScanner on load failure so a later retry succeeds", async () => {
    vi.resetModules();
    vi.doMock("./headings-scanner", () => {
      throw new Error("chunk load failed");
    });
    try {
      const fresh = await import("./headings");
      const doc = `${"普通段落内容\n".repeat(4000)}# 恢复标题\n`;
      const docState = state(doc);
      expect(syntaxTreeAvailable(docState, docState.doc.length)).toBe(false);

      await expect(fresh.loadHeadingScanner()).rejects.toThrow();
      expect(fresh.pendingHeadingScanner()).toBeNull();

      vi.doUnmock("./headings-scanner");
      await fresh.loadHeadingScanner();
      expect(fresh.pendingHeadingScanner()).toBeNull();
      const result = fresh.extractHeadingsWithStatus(docState);
      expect(result.complete).toBe(true);
      expect(result.headings).toEqual([
        {
          level: 1,
          text: "恢复标题",
          position: doc.indexOf("# 恢复标题"),
          line: 4001,
        },
      ]);
    } finally {
      vi.doUnmock("./headings-scanner");
    }
  });
});

describe("extractHeadings", () => {
  beforeAll(async () => {
    await loadHeadingScanner();
  });
  it("does not treat Frontmatter fields or comments as document headings", () => {
    const source = "---\ntitle: 标题\n# 元数据注释\ncustom: [a, b]\n---\n\n# 正文\n";
    expect(extractHeadings(state(source))).toEqual([
      { level: 1, text: "正文", position: source.indexOf("# 正文"), line: 7 },
    ]);
  });

  it("reads ATX and Setext headings in document order", () => {
    const doc = [
      "# 标题",
      "",
      "## 二级 *重点*",
      "",
      "Setext 一级",
      "===========",
      "",
      "Setext 二级",
      "-----------",
      "",
      "###### 六级",
      "",
    ].join("\n");

    expect(extractHeadings(state(doc))).toEqual([
      { level: 1, text: "标题", position: 0, line: 1 },
      { level: 2, text: "二级 *重点*", position: 6, line: 3 },
      { level: 1, text: "Setext 一级", position: 18, line: 5 },
      { level: 2, text: "Setext 二级", position: 41, line: 8 },
      { level: 6, text: "六级", position: 64, line: 11 },
    ]);
  });

  it("ignores headings inside fenced code and trims ATX closing hashes", () => {
    const doc = ["## Real ##", "", "```md", "# Not a heading", "```"].join("\n");
    expect(extractHeadings(state(doc))).toEqual([
      { level: 2, text: "Real", position: 0, line: 1 },
    ]);
  });

  it("removes quote and list prefixes, including from Setext headings", () => {
    const doc = [
      "> # Quote ##",
      "",
      "- # Item",
      "",
      "# #",
      "",
      "> Setext",
      "> ------",
    ].join("\n");

    expect(extractHeadings(state(doc))).toEqual([
      { level: 1, text: "Quote", position: 0, line: 1 },
      {
        level: 1,
        text: "Item",
        position: doc.indexOf("- # Item"),
        line: 3,
      },
      { level: 1, text: "", position: doc.indexOf("# #"), line: 5 },
      {
        level: 2,
        text: "Setext",
        position: doc.indexOf("> Setext"),
        line: 7,
      },
    ]);
  });

  it("joins multi-line Setext headings and removes container prefixes", () => {
    const doc = [
      "Line one",
      "line two",
      "===",
      "",
      "> Quote one",
      "> quote two",
      "> ---",
      "",
      "- List one",
      "  list two",
      "  ---",
      "",
      "Line one",
      "    > foo",
      "===",
      "",
      "> Quote one",
      ">     > foo",
      "> ---",
      "",
      "-   > Quote one",
      "    > quote two",
      "    > ---",
      "",
      "> *Quote one",
      "> quote two*",
      "> ---",
    ].join("\n");

    expect(extractHeadings(state(doc))).toEqual([
      { level: 1, text: "Line one line two", position: 0, line: 1 },
      {
        level: 2,
        text: "Quote one quote two",
        position: doc.indexOf("> Quote one"),
        line: 5,
      },
      {
        level: 2,
        text: "List one list two",
        position: doc.indexOf("- List one"),
        line: 9,
      },
      {
        level: 1,
        text: "Line one > foo",
        position: doc.indexOf("Line one\n    > foo"),
        line: 13,
      },
      {
        level: 2,
        text: "Quote one > foo",
        position: doc.indexOf("> Quote one\n>     > foo"),
        line: 17,
      },
      {
        level: 2,
        text: "Quote one quote two",
        position: doc.indexOf("-   > Quote one"),
        line: 21,
      },
      {
        level: 2,
        text: "*Quote one quote two*",
        position: doc.indexOf("> *Quote one"),
        line: 25,
      },
    ]);
  });

  it("reports a complete extraction for a parsed document", () => {
    const result = extractHeadingsWithStatus(state("# Title\n"));
    expect(result.complete).toBe(true);
    expect(result.headings).toHaveLength(1);
  });

  it("reports an incomplete extraction at the deadline", () => {
    const result = extractHeadingsWithStatus(
      state("# Heading\n\n".repeat(20000)),
      0,
    );
    expect(result.complete).toBe(false);
  });

  it("matches full production markdown+mathMarkdown parser across tricky block constructs without expanding EditorState syntaxTree", () => {
    const cases = [
      "$$\n# Real\n",
      "$$x$$\n---\n",
      "$$\n# Hidden Math\n$$\n\n# After Math\n",
      "intro\n$$\n# Real\n$$\n",
      "intro\n$$x$$\n---\n",
      "> para\n$$\n# Real\n$$\n",
      "- ~~~\n  x\n# Real\n",
      "~~~\n> ~~~\n# Fake\n~~~\n",
      "-     # Fake\n",
      "1. item\n\n    # Real\n",
      "- item\n\n\t# Real\n",
      ">\t# Real\n",
      ">\t\t# Fake\n",
      "- Item\n---\n",
      "> One\nlazy\n> ===\n",
      "text\n2. # fake\n",
      "text\n1. # real\n",
      "<div>\n# Fake\n</div>\n\n# Real\n",
      "<div>\n     \n# First\n## Second\n",
      "> <!--\n# Real\n",
      "<?proc\n# hidden\n?>\n",
      "<!DOCTYPE html\n# hidden\n>\n",
      "<![CDATA[\n# hidden\n]]>\n",
      "<custom>\n# hidden\n</custom>\n",
      "para\n<custom>\n# real\n</custom>\n",
      "[ref]: /url\n---\n",
      "[ref]: /url extra\n---\n",
      '[ref]: /url "title"\n---\n',
      "[r]:\n  /url\n---\n",
      '[r]:\n  /url\n  "title"\n---\n',
      "[r]:\n  not a url extra\n---\n",
      "[r]:\n---\n",
      "[r\n2]: /url\n---\n",
      '[r]: /url\n"title"\n---\n',
      "[r]: /url\npara\n---\n",
      "Intro\n| a |\n|---|\n| x |\n===\n",
      "Intro\n|a|b|\n|-|\n===\n",
      "> para\n| a |\n|---|\n===\n",
      "Intro\n| a\n| ---\n===\n",
      `Intro\n| a\n| ${"-".repeat(17_000)}\n===\n`,
      "Line one\n    > foo\n===\n",
      "> Quote one\n>     > foo\n> ---\n",
      `$$${"x".repeat(20_000)}$$\n===\n`,
      `$$\n${"x".repeat(19_994)}\n$$\n===\n`,
      `> $$\n> ${"x".repeat(19_990)}\n> $$\n> ===\n`,
      `$$\n${"x".repeat(19_995)}\n$$\n===\n`,
      "# A\u2028B\n",
      "\u3000章节\u3000\n===\n",
      "\u3000第一行\u3000\n\u00a0第二行\u00a0\n---\n",
      "# \u3000标题\u3000\n",
    ];

    const fullProdParser = (
      markdownLanguage.parser as MarkdownParser
    ).configure(mathMarkdown);
    const trailer = `\n${"普通正文段落。\n".repeat(1_500)}\n## 结尾标题\n`;
    for (const sample of cases) {
      const fullDoc = `${sample}${trailer}`;
      const unparsedState = state(fullDoc);
      const doc = unparsedState.doc;
      const fullTree = fullProdParser.parse(new DocInput(doc));
      expect(fullTree.length).toBe(fullDoc.length);
      const expected: { level: number; text: string; position: number; line: number }[] = [];
      fullTree.iterate({
        enter(node) {
          const match = /^(?:ATXHeading|SetextHeading)([1-6])$/.exec(node.name);
          if (!match) return;
          const line = doc.lineAt(node.from);
          const marks = [];
          for (let c = node.node.firstChild; c; c = c.nextSibling) {
            if (c.name === "HeaderMark") marks.push(c);
          }
          let text: string;
          if (node.name.startsWith("ATX")) {
            text = doc
              .sliceString(
                marks[0]?.to ?? node.from,
                marks.length > 1 ? marks[marks.length - 1]!.from : node.to,
              )
              .trim();
          } else {
            const firstLine = doc.lineAt(node.from);
            const lastLine = marks[0]
              ? doc.lineAt(marks[0].from).number - 1
              : doc.lineAt(node.to).number;
            const quoteEnds = new Map<number, number>();
            const stack = [node.node];
            while (stack.length > 0) {
              const cur = stack.pop()!;
              if (cur.name === "QuoteMark") {
                const ln = doc.lineAt(cur.from).number;
                quoteEnds.set(ln, Math.max(quoteEnds.get(ln) ?? 0, cur.to));
              }
              for (let c = cur.firstChild; c; c = c.nextSibling) stack.push(c);
            }
            const parts: string[] = [];
            for (let ln = firstLine.number; ln <= lastLine; ln++) {
              const l = doc.line(ln);
              const s = ln === firstLine.number ? node.from : (quoteEnds.get(ln) ?? l.from);
              parts.push(doc.sliceString(s, l.to).trim());
            }
            text = parts.join(" ").trim();
          }
          expected.push({
            level: Number(match[1]),
            text,
            position: line.from,
            line: line.number,
          });
          return false;
        },
      });

      const beforeLen = syntaxTree(unparsedState).length;
      expect(syntaxTreeAvailable(unparsedState, fullDoc.length)).toBe(false);
      const actual = extractHeadingsWithStatus(unparsedState, 5_000);
      expect(actual.complete).toBe(true);
      expect(actual.headings).toEqual(expected);
      expect(syntaxTree(unparsedState).length).toBe(beforeLen);
      expect(syntaxTreeAvailable(unparsedState, fullDoc.length)).toBe(false);
    }
  });

  it("yields mid-line on a long final ATX heading, BlockMath lookahead, and large Setext join before completing", () => {
    const longFinalAtx = `${"普通正文段落。\n".repeat(1_500)}# a${" ".repeat(20_000)}B`;
    const atxState = state(longFinalAtx);
    expect(syntaxTreeAvailable(atxState, longFinalAtx.length)).toBe(false);

    let now = 0;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => {
      now += 10;
      return now;
    });
    try {
      const firstAtx = extractHeadingsWithStatus(atxState, 5);
      expect(firstAtx.complete).toBe(false);

      let latestAtx = firstAtx;
      let atxCalls = 1;
      while (!latestAtx.complete && atxCalls < 20) {
        latestAtx = extractHeadingsWithStatus(atxState, 5);
        atxCalls += 1;
      }
      expect(atxCalls).toBeGreaterThanOrEqual(3);
      expect(latestAtx.complete).toBe(true);
      expect(latestAtx.headings).toHaveLength(1);
      expect(latestAtx.headings[0]?.text).toBe(`a${" ".repeat(20_000)}B`);

      const mathDoc = `$$\n${"x".repeat(100)}\n`.repeat(1) + `${"x".repeat(90)}\n`.repeat(220) + "# 数学后标题\n";
      const mathState = state(mathDoc);
      expect(syntaxTreeAvailable(mathState, mathDoc.length)).toBe(false);
      const firstMath = extractHeadingsWithStatus(mathState, 5);
      expect(firstMath.complete).toBe(false);
      let latestMath = firstMath;
      let mathCalls = 1;
      while (!latestMath.complete && mathCalls < 20) {
        latestMath = extractHeadingsWithStatus(mathState, 5);
        mathCalls += 1;
      }
      expect(mathCalls).toBeGreaterThanOrEqual(2);
      expect(latestMath.complete).toBe(true);
      expect(latestMath.headings.map((h) => h.text)).toEqual(["数学后标题"]);

      const setextDoc = `${"行内容abcdefg\n".repeat(1_800)}===\n`;
      const setextState = state(setextDoc);
      expect(syntaxTreeAvailable(setextState, setextDoc.length)).toBe(false);
      const firstSetext = extractHeadingsWithStatus(setextState, 5);
      expect(firstSetext.complete).toBe(false);
      let latestSetext = firstSetext;
      let setextCalls = 1;
      while (!latestSetext.complete && setextCalls < 20) {
        latestSetext = extractHeadingsWithStatus(setextState, 5);
        setextCalls += 1;
      }
      expect(setextCalls).toBeGreaterThanOrEqual(3);
      expect(latestSetext.complete).toBe(true);
      expect(latestSetext.headings).toHaveLength(1);
      expect(latestSetext.headings[0]?.level).toBe(1);
      expect(latestSetext.headings[0]?.line).toBe(1);

      const longLinkRefDoc = `[asset]: /${"a".repeat(20_000)}\n---\n# After LinkRef\n`;
      const linkRefState = state(longLinkRefDoc);
      expect(syntaxTreeAvailable(linkRefState, longLinkRefDoc.length)).toBe(false);
      const firstLinkRef = extractHeadingsWithStatus(linkRefState, 5);
      expect(firstLinkRef.complete).toBe(false);
      let latestLinkRef = firstLinkRef;
      let linkRefCalls = 1;
      while (!latestLinkRef.complete && linkRefCalls < 20) {
        latestLinkRef = extractHeadingsWithStatus(linkRefState, 5);
        linkRefCalls += 1;
      }
      expect(linkRefCalls).toBeGreaterThanOrEqual(2);
      expect(latestLinkRef.complete).toBe(true);
      expect(latestLinkRef.headings.map((h) => h.text)).toEqual(["After LinkRef"]);

      const longFenceDoc = `\`\`\`${"a".repeat(20_000)}\n# Hidden\n\`\`\`\n# Visible\n`;
      const fenceState = state(longFenceDoc);
      expect(syntaxTreeAvailable(fenceState, longFenceDoc.length)).toBe(false);
      const firstFence = extractHeadingsWithStatus(fenceState, 5);
      expect(firstFence.complete).toBe(false);
      let latestFence = firstFence;
      let fenceCalls = 1;
      while (!latestFence.complete && fenceCalls < 20) {
        latestFence = extractHeadingsWithStatus(fenceState, 5);
        fenceCalls += 1;
      }
      expect(latestFence.complete).toBe(true);
      expect(latestFence.headings.map((h) => h.text)).toEqual(["Visible"]);

      const longBlankHtmlDoc = `<div>\n${" ".repeat(20_000)}\n# After Blank\n`;
      const blankHtmlState = state(longBlankHtmlDoc);
      expect(syntaxTreeAvailable(blankHtmlState, longBlankHtmlDoc.length)).toBe(false);
      const firstBlankHtml = extractHeadingsWithStatus(blankHtmlState, 5);
      expect(firstBlankHtml.complete).toBe(false);
      let latestBlankHtml = firstBlankHtml;
      let blankHtmlCalls = 1;
      while (!latestBlankHtml.complete && blankHtmlCalls < 20) {
        latestBlankHtml = extractHeadingsWithStatus(blankHtmlState, 5);
        blankHtmlCalls += 1;
      }
      expect(latestBlankHtml.complete).toBe(true);
      expect(latestBlankHtml.headings.map((h) => h.text)).toEqual(["After Blank"]);

      const longColonWsDoc = `[asset]:${" ".repeat(20_000)}/a\n---\n# After Colon Spaces\n`;
      const colonWsState = state(longColonWsDoc);
      expect(syntaxTreeAvailable(colonWsState, longColonWsDoc.length)).toBe(false);
      const firstColonWs = extractHeadingsWithStatus(colonWsState, 5);
      expect(firstColonWs.complete).toBe(false);
      let latestColonWs = firstColonWs;
      let colonWsCalls = 1;
      while (!latestColonWs.complete && colonWsCalls < 20) {
        latestColonWs = extractHeadingsWithStatus(colonWsState, 5);
        colonWsCalls += 1;
      }
      expect(colonWsCalls).toBeGreaterThanOrEqual(2);
      expect(latestColonWs.complete).toBe(true);
      expect(latestColonWs.headings.map((h) => h.text)).toEqual(["After Colon Spaces"]);

      const longTitleDoc = `[r]: /url\n"${"a".repeat(20_000)}"\n---\n# Real\n`;
      const longTitleState = state(longTitleDoc);
      expect(syntaxTreeAvailable(longTitleState, longTitleDoc.length)).toBe(false);
      const firstTitle = extractHeadingsWithStatus(longTitleState, 5);
      expect(firstTitle.complete).toBe(false);
      let latestTitle = firstTitle;
      let titleCalls = 1;
      while (!latestTitle.complete && titleCalls < 20) {
        latestTitle = extractHeadingsWithStatus(longTitleState, 5);
        titleCalls += 1;
      }
      expect(titleCalls).toBeGreaterThanOrEqual(2);
      expect(latestTitle.complete).toBe(true);
      expect(latestTitle.headings.map((h) => h.text)).toEqual(["Real"]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("handles long whitespace ATX headings in linear time without ReDoS", () => {
    const longHeading = `${"普通正文段落。\n".repeat(1_500)}\n# a${" ".repeat(20_000)}B\n\n## 结尾\n`;
    const docState = state(longHeading);
    expect(syntaxTreeAvailable(docState, longHeading.length)).toBe(false);
    const start = performance.now();
    const result = extractHeadingsWithStatus(docState, 500);
    const elapsedMs = performance.now() - start;
    expect(result.complete).toBe(true);
    expect(result.headings[0]?.text).toBe(`a${" ".repeat(20_000)}B`);
    expect(result.headings.at(-1)?.text).toBe("结尾");
    expect(elapsedMs).toBeLessThan(200);
  });

  it("resumes incremental parsing across tight deadlines on the same Text until complete", () => {
    const doc = `${"# 节标题\n\n普通正文内容。\n\n".repeat(4_000)}\n## 最终结尾\n`;
    const docState = state(doc);
    const beforeLen = syntaxTree(docState).length;
    expect(syntaxTreeAvailable(docState, doc.length)).toBe(false);

    let now = 0;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => {
      now += 10;
      return now;
    });
    try {
      const first = extractHeadingsWithStatus(docState, 5);
      expect(first.complete).toBe(false);
      expect(first.headings.length).toBeGreaterThan(0);

      const second = extractHeadingsWithStatus(docState, 5);
      expect(second.headings.length).toBeGreaterThan(first.headings.length);

      let latest = second;
      let attempts = 2;
      while (!latest.complete && attempts < 200) {
        latest = extractHeadingsWithStatus(docState, 5);
        attempts += 1;
      }
      expect(attempts).toBeGreaterThan(2);
      expect(latest.complete).toBe(true);
      expect(latest.headings.at(-1)?.text).toBe("最终结尾");
      expect(syntaxTree(docState).length).toBe(beforeLen);

      const callsBeforeCache = nowSpy.mock.calls.length;
      const cached = extractHeadingsWithStatus(docState, 5);
      expect(cached.complete).toBe(true);
      expect(cached.headings).toEqual(latest.headings);
      expect(nowSpy.mock.calls.length).toBe(callsBeforeCache);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
