import { GFM, parser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";

import {
  htmlToMarkdown,
  isLiteralPasteContext,
  resolveSmartPaste,
  shouldTreatAsImagePaste,
  tsvToMarkdownTable,
} from "./paste";
import { createClipboardData, createMarkdownState } from "./test-helpers";

const makeState = (doc: string, anchor: number, head = anchor) =>
  createMarkdownState(doc, { anchor, head });

describe("shouldTreatAsImagePaste", () => {
  it("accepts pure bitmap screenshots with no text", () => {
    const data = createClipboardData({ items: [{ kind: "file", type: "image/png" }] });
    expect(shouldTreatAsImagePaste(data)).toBe(true);
  });

  it("accepts browser Copy Image where HTML wraps an <img> alongside <style>", () => {
    const data = createClipboardData({
      html: '<style>img{max-width:100%}</style><img src="https://example.com/a.png" alt="a">',
      items: [{ kind: "file", type: "image/png" }],
    });
    expect(shouldTreatAsImagePaste(data)).toBe(true);
  });

  it("accepts Finder image file copies including percent-encoded file:// paths", () => {
    const file = new File(["png"], "my photo.jpg", { type: "image/jpeg" });
    const data = createClipboardData({
      plain: "file:///Users/demo/my%20photo.jpg",
      items: [{ kind: "file", type: "image/jpeg", file }],
      files: [file],
    });
    expect(shouldTreatAsImagePaste(data)).toBe(true);
  });

  it("rejects rich-text or spreadsheet copies that attach a preview PNG", () => {
    const preview = new File(["png"], "image.png", { type: "image/png" });
    const data = createClipboardData({
      plain: "项目\t进度\nNicole\t完成",
      html: "<table><tr><th>项目</th><th>进度</th></tr><tr><td>Nicole</td><td>完成</td></tr></table>",
      items: [{ kind: "file", type: "image/png", file: preview }],
      files: [preview],
    });
    expect(shouldTreatAsImagePaste(data)).toBe(false);
  });

  it("rejects plain text copies accompanied by a preview PNG", () => {
    const preview = new File(["png"], "image.png", { type: "image/png" });
    const data = createClipboardData({
      plain: "从文档复制的一段正文",
      items: [{ kind: "file", type: "image/png", file: preview }],
      files: [preview],
    });
    expect(shouldTreatAsImagePaste(data)).toBe(false);
  });
});

describe("htmlToMarkdown", () => {
  it("converts semantic HTML structures into clean Markdown", () => {
    const html = [
      "<!--StartFragment-->",
      "<h2>标题</h2>",
      '<p>包含 <strong>加粗</strong>、<em>斜体</em>、<del>删除线</del>、<code>code</code> 和 <a href="https://example.com">链接</a>。</p>',
      "<blockquote><p>引用文字</p></blockquote>",
      '<ul><li><input type="checkbox" checked> 已完成</li><li>待办<ul><li>子项</li></ul></li></ul>',
      '<pre><code class="language-ts">const x = 1;\n</code></pre>',
      "<hr>",
      "<!--EndFragment-->",
    ].join("");
    const result = htmlToMarkdown(html);
    expect(result.rich).toBe(true);
    expect(result.markdown).toBe(
      [
        "## 标题",
        "",
        "包含 **加粗**、*斜体*、~~删除线~~、`code` 和 [链接](https://example.com)。",
        "",
        "> 引用文字",
        "",
        "- [x] 已完成\n- 待办\n  - 子项",
        "",
        "```ts\nconst x = 1;\n```",
        "",
        "---",
      ].join("\n"),
    );
  });

  it("converts HTML tables with alignment and colspan", () => {
    const html =
      '<table><thead><tr><th align="left">列1</th><th style="text-align:right">列2</th></tr></thead><tbody><tr><td>a|b</td><td>42</td></tr></tbody></table>';
    const result = htmlToMarkdown(html);
    expect(result.rich).toBe(true);
    expect(result.markdown).toBe("| 列1 | 列2 |\n| :--- | ---: |\n| a\\|b | 42 |");
  });

  it("preserves already-escaped pipes in table cells without breaking GFM cell boundaries and formats complex link destinations", () => {
    const html =
      '<table><tr><th>表达式</th><th>链接</th></tr><tr><td><code>foo\\|bar</code> a\\\\|b</td><td><a href="https://example.com/wiki/A_(B)">平衡括号</a> <a href="https://example.com/a (b">非平衡</a> <a href="//evil.test/x">协议相对</a></td></tr></table>';
    const result = htmlToMarkdown(html);
    expect(result.rich).toBe(true);
    expect(result.markdown).toBe(
      "| 表达式 | 链接 |\n| --- | --- |\n| `foo\\|bar` a\\\\\\|b | [平衡括号](https://example.com/wiki/A_(B)) [非平衡](<https://example.com/a (b>) 协议相对 |",
    );
    const cells: string[] = [];
    parser.configure([GFM]).parse(result.markdown).iterate({
      enter(node) {
        if (node.name === "TableCell") cells.push(result.markdown.slice(node.from, node.to));
      },
    });
    expect(cells).toEqual([
      "表达式",
      "链接",
      "`foo\\|bar` a\\\\\\|b",
      "[平衡括号](https://example.com/wiki/A_(B)) [非平衡](<https://example.com/a (b>) 协议相对",
    ]);
  });

  it("recognizes inline CSS bold/italic/strikethrough and strips unsafe links/scripts", () => {
    const result = htmlToMarkdown(
      '<p><span style="font-weight: 700">粗</span> <a href="javascript:alert(1)">坏链</a><script>evil()</script></p>',
    );
    expect(result.rich).toBe(true);
    expect(result.markdown).toBe("**粗** 坏链");
  });

  it("marks plain wrapper HTML and empty styled tags as non-rich so text/plain stays untouched", () => {
    const result = htmlToMarkdown(
      '<div style="color: #333; font-family: Menlo">plain line<span style="font-weight:700"></span></div>',
    );
    expect(result.rich).toBe(false);
  });

  it("unwraps Google Docs <b style='font-weight:normal'> wrappers without bolding or flattening blocks", () => {
    const result = htmlToMarkdown(
      '<b style="font-weight:normal;" id="docs-internal-guid-1"><h1>文档标题</h1><p>第一段含<span style="font-weight:700">加粗</span></p><p>第二段</p></b>',
    );
    expect(result.rich).toBe(true);
    expect(result.markdown).toBe("# 文档标题\n\n第一段含**加粗**\n\n第二段");
  });

  it("does not turn a single spreadsheet cell table into a 1x1 header table", () => {
    expect(htmlToMarkdown("<table><tr><td>42</td></tr></table>").rich).toBe(false);
  });

  it("separates multi-paragraph list items and table cells and escapes link brackets", () => {
    const html = [
      "<ul><li><p>第一段</p><p>第二段</p><pre><code>let x = 1;</code></pre></li></ul>",
      '<table><tr><th>标题</th><th>内容</th></tr><tr><td><p>A</p><p>B</p></td><td><a href="https://example.com">[RFC] 说明</a></td></tr></table>',
    ].join("");
    const result = htmlToMarkdown(html);
    expect(result.rich).toBe(true);
    expect(result.markdown).toContain("- 第一段\n  第二段\n  ```\n  let x = 1;\n  ```");
    expect(result.markdown).toContain("| A B | [\\[RFC\\] 说明](https://example.com) |");
  });
});

describe("tsvToMarkdownTable", () => {
  it("converts uniform tab-separated rows into a GFM pipe table", () => {
    expect(tsvToMarkdownTable("名称\t值\nA\tfoo\\|bar\nB\t2|3\n")).toBe(
      "| 名称 | 值 |\n| --- | --- |\n| A | foo\\|bar |\n| B | 2\\|3 |",
    );
  });

  it("ignores single-line text, inconsistent columns, and tab-indented code", () => {
    for (const sample of ["only\tone\tline", "a\tb\nno-tabs-here", "a\tb\nc\td\te", "\tx := 1\n\ty := 2\n"]) {
      expect(tsvToMarkdownTable(sample)).toBeNull();
    }
  });
});

describe("resolveSmartPaste & literal context downgrade", () => {
  it("converts rich HTML with preview PNG into Markdown in prose", () => {
    const data = createClipboardData({
      plain: "加粗",
      html: "<p><strong>加粗</strong></p>",
      items: [{ kind: "file", type: "image/png", file: new File(["x"], "image.png", { type: "image/png" }) }],
    });
    expect(resolveSmartPaste(makeState("开头\n\n", 4), data)).toEqual({
      kind: "markdown",
      text: "**加粗**",
    });
  });

  it("downgrades to default plain paste inside code blocks, inline code, and frontmatter", () => {
    const richHtml = createClipboardData({ plain: "加粗", html: "<p><strong>加粗</strong></p>" });
    for (const [doc, pos] of [
      ["```ts\nconst a = 1;\n```\n", 6],
      ["正文 `code` 结束", 5],
      ["---\ntitle: 测试\n---\n\n正文", 11],
    ] as const) {
      const state = makeState(doc, pos);
      expect(isLiteralPasteContext(state)).toBe(true);
      expect(resolveSmartPaste(state, richHtml)).toEqual({ kind: "default" });
    }
  });
});
