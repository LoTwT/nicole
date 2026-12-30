import { GFM, parser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { renderMarkdownPreview } from "./preview";
import { mathMarkdown } from "./syntax";

const mathParser = parser.configure([GFM, mathMarkdown]);

async function previewDom(source: string) {
  const dom = document.createElement("div");
  dom.innerHTML = await renderMarkdownPreview(source);
  return dom;
}

describe("math syntax boundaries", () => {
  it.each([
    "$$\n未闭合\n\n# 标题\n\n[链接](https://example.com)\n",
    "$$\nx\n    $$\n\n# 标题\n\n正文\n",
  ])("leaves later Markdown intact when a valid closing delimiter is absent", async (source) => {
    const tree = mathParser.parse(source).toString();
    expect(tree).not.toContain("BlockMath");
    expect(tree).toContain("ATXHeading1");
    const preview = await previewDom(source);
    expect(preview.querySelector("h1")?.textContent).toBe("标题");
    expect(preview.querySelector(".katex")).toBeNull();
  });

  it("accepts blank lines inside a closed formula and retains the following heading", () => {
    const tree = mathParser.parse("$$\nx\n\n+y\n  $$\n\n# 标题\n").toString();
    expect(tree).toContain("BlockMath(MathMark,MathText,MathMark)");
    expect(tree).toContain("ATXHeading1");
  });

  it.each([
    "> $$\n> x^2\n> $$\n\n# 标题",
    "- 项目\n\n  $$\n  x^2\n  $$\n\n# 标题",
    "> - $$\n>   x^2\n>   $$\n\n# 标题",
  ])("parses container math without including structural prefixes in its text", async (source) => {
    const parsed = mathParser.parse(source);
    const pieces: string[] = [];
    parsed.iterate({
      enter(node) {
        if (node.name === "MathText") pieces.push(source.slice(node.from, node.to));
      },
    });
    expect(parsed.toString()).toContain("BlockMath");
    expect(parsed.toString()).toContain("ATXHeading1");
    expect(pieces.join("").trim()).toBe("x^2");
    const dom = await previewDom(source);
    expect(dom.querySelector(".katex-display")).not.toBeNull();
    expect(dom.querySelector("h1")?.textContent).toBe("标题");
  });

  it.each([
    "> $$\n> 未闭合\n\n# 标题\n\n$$",
    "- $$\n  未闭合\n\n# 标题\n\n$$",
  ])("does not borrow a closing delimiter after its container ends", async (source) => {
    const tree = mathParser.parse(source).toString();
    expect(tree).not.toContain("BlockMath");
    expect(tree).toContain("ATXHeading1");
    const dom = await previewDom(source);
    expect(dom.querySelector(".katex-display")).toBeNull();
    expect(dom.querySelector("h1")?.textContent).toBe("标题");
  });

  it("caps single-line and multi-line BlockMath at 20,000 chars so distant stray delimiters keep intermediate Markdown intact", async () => {
    expect(mathParser.parse("$$x" + " ".repeat(19_994) + "y$$").toString()).toContain("BlockMath");

    for (const exactMulti of [
      "$$\nx" + " ".repeat(19_992) + "y\n$$\n===\n",
      "> $$\n> x" + " ".repeat(19_988) + "y\n> $$\n> ===\n",
    ]) {
      const exactTree = mathParser.parse(exactMulti).toString();
      expect(exactTree).toContain("BlockMath");
      expect(exactTree).not.toContain("SetextHeading1");
      const exactDom = await previewDom(exactMulti);
      expect(exactDom.querySelector(".nicole-math-block")).not.toBeNull();
      expect(exactDom.querySelector("h1")).toBeNull();
    }

    const overLimitMulti = "$$\nx" + " ".repeat(19_993) + "y\n$$\n===\n";
    const overMultiTree = mathParser.parse(overLimitMulti).toString();
    expect(overMultiTree).not.toContain("BlockMath");
    expect(overMultiTree).toContain("SetextHeading1");
    const overMultiDom = await previewDom(overLimitMulti);
    expect(overMultiDom.querySelector(".nicole-math-block")).toBeNull();
    expect(overMultiDom.querySelector("h1")).not.toBeNull();

    const overLimitSingle = "$$" + "x".repeat(19_997) + "$$\n\n# 单行后标题\n";
    const singleTree = mathParser.parse(overLimitSingle).toString();
    expect(singleTree).not.toContain("BlockMath");
    expect(singleTree).toContain("ATXHeading1");
    const singleDom = await previewDom(overLimitSingle);
    expect(singleDom.querySelector(".nicole-math-block,.katex")).toBeNull();
    expect(singleDom.querySelector("h1")?.textContent).toBe("单行后标题");
    expect(singleDom.textContent).toContain("x".repeat(100));

    const distantStray =
      "$$\n\n# 中间标题\n\n[链接](https://example.com)\n\n" +
      "普通段落内容。".repeat(3_000) +
      "\n\n$$\n";
    const multiTree = mathParser.parse(distantStray).toString();
    expect(multiTree).not.toContain("BlockMath");
    expect(multiTree).toContain("ATXHeading1");
    const multiDom = await previewDom(distantStray);
    expect(multiDom.querySelector(".nicole-math-block,.katex")).toBeNull();
    expect(multiDom.querySelector("h1")?.textContent).toBe("中间标题");
    expect(multiDom.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
  });
});
