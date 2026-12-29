import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderMath } from "./engines";
import { renderInlineMarkdownPreview, renderMarkdownPreview } from "./preview";
import { sanitizeSvg } from "./sanitize";

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async () => ({
    svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>diagram</text></svg>',
  })),
}));
vi.mock("mermaid", () => ({ default: mermaid }));

function fragment(html: string) {
  const element = document.createElement("div");
  element.innerHTML = html;
  return element;
}

beforeEach(() => {
  mermaid.render.mockImplementation(async () => ({
    svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>diagram</text></svg>',
  }));
});

describe("safe Markdown preview", () => {
  it("renders ordinary Markdown and GFM without executing document HTML", async () => {
    const html = await renderMarkdownPreview(
      "# Title\n\n| A | B |\n| --- | --- |\n| x | y |\n\n- [x] done\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))",
    );
    const dom = fragment(html);
    expect(dom.querySelector("h1")?.textContent).toBe("Title");
    expect(dom.querySelectorAll("td")).toHaveLength(2);
    expect(dom.querySelector("input")?.disabled).toBe(true);
    expect(dom.querySelector("input")?.checked).toBe(true);
    expect(dom.querySelector("script")).toBeNull();
    expect(dom.textContent).toContain("<script>alert(1)</script>");
    expect(dom.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  it("resolves image paths without leaking the app protocol into Markdown", async () => {
    const source = "![alt](../assets/photo.png)";
    const resolveImage = vi.fn(() => "nicole-image://localhost/1/assets/photo.png");
    const dom = fragment(await renderMarkdownPreview(source, { resolveImage }));
    expect(resolveImage).toHaveBeenCalledWith("../assets/photo.png");
    expect(dom.querySelector("img")?.getAttribute("src"))
      .toBe("nicole-image://localhost/1/assets/photo.png");
    expect(dom.querySelector("img")?.alt).toBe("alt");
    const denied = fragment(await renderMarkdownPreview(source, { resolveImage: () => null }));
    expect(denied.querySelector("img")).toBeNull();
    expect(denied.textContent?.trim()).toBe("alt");
  });

  it("rejects data:image/svg+xml images consistently while allowing raster data images", async () => {
    const svgData = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
    const pngData = "data:image/png;base64,iVBORw0KGgo=";

    const rawSvg = fragment(await renderMarkdownPreview(`![svg](${svgData})`));
    expect(rawSvg.querySelector("img")).toBeNull();

    const resolvedSvg = fragment(await renderMarkdownPreview("![svg](diagram.svg)", {
      resolveImage: () => svgData,
    }));
    expect(resolvedSvg.querySelector("img")).toBeNull();
    expect(resolvedSvg.querySelector(".nicole-image-unavailable")?.textContent).toBe("svg");

    const raster = fragment(await renderMarkdownPreview(`![png](${pngData})`));
    expect(raster.querySelector("img")?.getAttribute("src")).toBe(pngData);
  });

  it("renders inline and block math and preserves invalid formula text", async () => {
    const inline = await renderInlineMarkdownPreview("**value** $x^2$");
    const dom = fragment(inline);
    expect(dom.querySelector("strong")?.textContent).toBe("value");
    expect(dom.querySelector(".katex")).not.toBeNull();
    expect(dom.querySelector("p")).toBeNull();
    const block = fragment(await renderMarkdownPreview("$$\nx^2 + y^2\n$$"));
    expect(block.querySelector(".katex-display")).not.toBeNull();
    const invalid = fragment(await renderInlineMarkdownPreview("$\\badcommand{x}$"));
    expect(invalid.querySelector(".nicole-render-error")?.textContent).toBe("\\badcommand{x}");
    const hostile = fragment(await renderInlineMarkdownPreview("$\\href{javascript:alert(1)}{x}$"));
    expect(hostile.querySelector("a")).toBeNull();
  });

  it("keeps escaped dollars, prices, code and incomplete formulas as text", async () => {
    const dom = fragment(await renderMarkdownPreview(
      "\\$notmath$ costs $5 and $10.\n\n" +
      String.fromCharCode(96) + "$x$" + String.fromCharCode(96) +
      "\n\n$$\nunclosed",
    ));
    expect(dom.querySelector(".katex")).toBeNull();
    expect(dom.querySelector("code")?.textContent).toBe("$x$");
    expect(dom.textContent).toContain("unclosed");
  });

  it("renders a callout's kind and Markdown title without treating arbitrary quotes as callouts", async () => {
    const dom = fragment(await renderMarkdownPreview(
      "> [!WARNING] **Careful**\n> Keep your files.\n\n> ordinary",
    ));
    expect(dom.querySelector(".nicole-callout-warning")).not.toBeNull();
    expect(dom.querySelector(".nicole-callout-title strong")?.textContent).toBe("Careful");
    expect(dom.querySelector(".nicole-callout-title")?.textContent).not.toContain("Keep your files.");
    expect(dom.querySelectorAll(".nicole-callout")).toHaveLength(1);
    expect(dom.querySelectorAll("blockquote")).toHaveLength(2);
  });

  it("uses native disclosure semantics for signed callouts, including nested ones", async () => {
    const dom = fragment(await renderMarkdownPreview(
      "> [!NOTE]- **Closed**\n> Body\n>\n> > [!TIP]+ Open\n> > Nested body\n\n> [!INFO] Plain\n> Always visible",
    ));
    const closed = dom.querySelector<HTMLDetailsElement>("details.nicole-callout-note")!;
    const opened = dom.querySelector<HTMLDetailsElement>("details.nicole-callout-tip")!;
    expect(closed.open).toBe(false);
    expect(closed.querySelector("summary strong")?.textContent).toBe("Closed");
    expect(opened.open).toBe(true);
    expect(opened.querySelector("summary")?.textContent).toBe("Open");
    expect(dom.querySelector("blockquote.nicole-callout-info")?.textContent).toContain("Always visible");
    expect(dom.querySelectorAll("summary")).toHaveLength(2);
  });

  it.each(["---", "..."])("skips closed Frontmatter ending with %s and maps real body source lines", async (closing) => {
    const fence = String.fromCharCode(96).repeat(3);
    const source = "---\ntitle: $metadata$\n" + closing + "\n\n# Heading\n\n$$x^2$$\n\n" +
      fence + "text\ncode\n" + fence;
    const dom = fragment(await renderMarkdownPreview(source, { sourceLines: true }));
    expect(dom.querySelector("hr")).toBeNull();
    expect(dom.textContent).not.toContain("metadata");
    expect(dom.querySelector("h1")?.getAttribute("data-source-line")).toBe("5");
    expect(dom.querySelector(".nicole-math-block")?.getAttribute("data-source-line")).toBe("7");
    expect(dom.querySelector("pre")?.getAttribute("data-source-line")).toBe("9");
    expect(fragment(await renderMarkdownPreview(source)).querySelector("[data-source-line]")).toBeNull();
  });

  it("keeps unfinished Frontmatter literal without interpreting YAML or document HTML", async () => {
    const source = "---\ntitle: <img src=x onerror=alert(1)>\n\n# Still metadata";
    const dom = fragment(await renderMarkdownPreview(source, { sourceLines: true }));
    expect(dom.querySelector("pre")?.textContent).toBe(source);
    expect(dom.querySelector("pre")?.getAttribute("data-source-line")).toBe("1");
    expect(dom.querySelector("img,h1,hr")).toBeNull();
  });

  it("lazy-renders code languages and keeps unknown-language text readable", async () => {
    const fence = String.fromCharCode(96).repeat(3);
    const dom = fragment(await renderMarkdownPreview(
      fence + "typescript\nconst answer: number = 42;\n" + fence,
    ));
    expect(dom.querySelector(".tok-keyword")?.textContent).toBe("const");
    const tsxDom = fragment(await renderMarkdownPreview(
      fence + "tsx\nconst re = /abc/g;\nexport function Card() { return <article>{fmt(1)}</article>; }\n" + fence,
    ));
    expect(tsxDom.querySelector(".tok-tagName")?.textContent).toBe("article");
    expect(tsxDom.querySelector(".tok-string2")?.textContent).toBe("/abc/g");
    expect(
      [...tsxDom.querySelectorAll(".tok-function")].map((el) => el.textContent),
    ).toEqual(["Card", "fmt"]);
    const unknown = fragment(await renderMarkdownPreview(
      fence + "unknown-nicole-language\n<tag>\n" + fence,
    ));
    expect(unknown.querySelector("code")?.textContent).toBe("<tag>\n");
    expect(unknown.querySelector("tag")).toBeNull();
  });

  it("renders diagrams with fixed strict configuration and sanitizes generated SVG", async () => {
    const fence = String.fromCharCode(96).repeat(3);
    mermaid.render.mockResolvedValueOnce({
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script><image href="https://bad.test/a"/><foreignObject><iframe src="https://bad.test"></iframe></foreignObject><text onclick="alert(1)">safe</text></svg>',
    });
    const dom = fragment(await renderMarkdownPreview(fence + "mermaid\nflowchart LR\nA-->B\n" + fence, { sourceLines: true }));
    expect(dom.querySelector(".nicole-mermaid")?.getAttribute("data-source-line")).toBe("1");
    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({
      securityLevel: "strict",
      startOnLoad: false,
    }));
    expect(dom.querySelector("svg text")?.textContent).toBe("safe");
    expect(dom.querySelector("script,image,foreignObject,iframe,[onclick]")).toBeNull();
    const before = mermaid.render.mock.calls.length;
    const configured = fragment(await renderMarkdownPreview(fence + "mermaid\n%%{init: {securityLevel: 'loose'}}%%\nA-->B\n" + fence));
    expect(mermaid.render.mock.calls.length).toBe(before);
    expect(configured.textContent).toContain("不支持的配置");
    const image = fragment(await renderMarkdownPreview(
      fence + 'mermaid\nflowchart LR\nA@{ img: "https://bad.test/a" }\n' + fence,
    ));
    expect(mermaid.render.mock.calls.length).toBe(before);
    expect(image.textContent).toContain("不支持的配置");
    const escapedCss = fragment(await renderMarkdownPreview(
      fence + "mermaid\nflowchart LR; classDef evil fill:u\\72l(//bad.test/a); A:::evil-->B\n" + fence,
    ));
    expect(mermaid.render.mock.calls.length).toBe(before);
    expect(escapedCss.textContent).toContain("不支持的配置");
  });

  it("returns readable Mermaid errors and rejects stale async previews", async () => {
    const fence = String.fromCharCode(96).repeat(3);
    mermaid.render.mockRejectedValueOnce(new Error("parse failed"));
    const dom = fragment(await renderMarkdownPreview(fence + "mermaid\nnot a diagram\n" + fence));
    expect(dom.querySelector(".nicole-render-error")?.textContent).toContain("not a diagram");
    let complete!: (result: { svg: string }) => void;
    mermaid.render.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    const controller = new AbortController();
    const pending = renderMarkdownPreview(fence + "mermaid\nflowchart LR\nA-->B\n" + fence, { signal: controller.signal });
    await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
    controller.abort();
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    complete({ svg: "<svg><text>stale</text></svg>" });
    await rejected;
  });

  it("removes external SVG resource references while keeping internal markers", () => {
    const dom = fragment(sanitizeSvg(
      '<svg><defs><marker id="arrow"/></defs><path marker-end="url(#arrow)" style="fill:u\\72l(//bad.test/a)"/><style>@im\\70ort "//bad.test/x";</style></svg>',
    ));
    expect(dom.querySelector("path")?.getAttribute("marker-end")).toBe("url(#arrow)");
    expect(dom.querySelector("path")?.hasAttribute("style")).toBe(false);
    expect(dom.querySelector("style")).toBeNull();
  });

  it("isolates per-call options and async jobs across concurrent singleton renders", async () => {
    const fence = String.fromCharCode(96).repeat(3);
    const pending: Array<(result: { svg: string }) => void> = [];
    mermaid.render.mockImplementation(() => new Promise((resolve) => { pending.push(resolve); }));
    const aborted = new AbortController();
    const keepA = new AbortController();

    const pA = renderMarkdownPreview(
      "# A\n\n![one](a.png)\n\n" + fence + "mermaid\nflowchart LR\nA-->B\n" + fence,
      {
        sourceLines: true,
        resolveImage: (src) => "nicole-image://localhost/1/" + src,
        signal: keepA.signal,
      },
    );
    const pB = renderMarkdownPreview(
      "# B\n\n![two](b.png)\n\n" + fence + "mermaid\nflowchart LR\nC-->D\n" + fence,
      {
        sourceLines: false,
        resolveImage: () => null,
      },
    );
    const pC = renderInlineMarkdownPreview(
      "![three](c.png) $x^2$",
      {
        resolveImage: (src) => "nicole-image://localhost/2/" + src,
      },
    );
    const pD = renderMarkdownPreview(
      fence + "mermaid\nflowchart LR\nE-->F\n" + fence,
      {
        sourceLines: true,
        signal: aborted.signal,
      },
    );

    await vi.waitFor(() => expect(pending).toHaveLength(3));
    aborted.abort();
    pending[0]!({ svg: "<svg><text>diagA</text></svg>" });
    pending[1]!({ svg: "<svg><text>diagB</text></svg>" });
    pending[2]!({ svg: "<svg><text>diagD</text></svg>" });

    const [htmlA, htmlB, htmlC] = await Promise.all([pA, pB, pC]);
    await expect(pD).rejects.toMatchObject({ name: "AbortError" });

    const domA = fragment(htmlA);
    expect(domA.querySelector("h1")?.getAttribute("data-source-line")).toBe("1");
    expect(domA.querySelector("img")?.getAttribute("src")).toBe("nicole-image://localhost/1/a.png");
    expect(domA.querySelector(".nicole-mermaid")?.getAttribute("data-source-line")).toBe("5");
    expect(domA.querySelector("svg text")?.textContent).toBe("diagA");

    const domB = fragment(htmlB);
    expect(domB.querySelector("[data-source-line]")).toBeNull();
    expect(domB.querySelector("img")).toBeNull();
    expect(domB.querySelector(".nicole-image-unavailable")?.textContent).toBe("two");
    expect(domB.querySelector("svg text")?.textContent).toBe("diagB");

    const domC = fragment(htmlC);
    expect(domC.querySelector("img")?.getAttribute("src")).toBe("nicole-image://localhost/2/c.png");
    expect(domC.querySelector(".katex")).not.toBeNull();
    expect(domC.querySelector("[data-source-line]")).toBeNull();
  });

  it("rejects zero-job previews aborted synchronously before awaiting", async () => {
    const inlineController = new AbortController();
    const inlinePending = renderInlineMarkdownPreview("abc", {
      signal: inlineController.signal,
    });
    inlineController.abort();
    await expect(inlinePending).rejects.toMatchObject({ name: "AbortError" });

    const blockController = new AbortController();
    const blockPending = renderMarkdownPreview("plain text", {
      signal: blockController.signal,
    });
    blockController.abort();
    await expect(blockPending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("preserves a bounded escaped source snippet when renderMath exceeds 20,000 chars", async () => {
    const prefix = "<script>alert(1)</script>";
    const huge = prefix + "x".repeat(25_000) + "TAIL_BEYOND_CAP";
    const html = await renderMath(huge, true);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("TAIL_BEYOND_CAP");
    const dom = fragment(html);
    expect(dom.querySelector("script")).toBeNull();
    const code = dom.querySelector("code.nicole-render-error");
    expect(code?.getAttribute("title")).toBe("公式过长，保留源码");
    expect(code?.textContent).toContain("公式过长，保留源码\n" + prefix);
    expect(code?.textContent).not.toContain("TAIL_BEYOND_CAP");
  });

  it("renders empty GFM task list items with trailing whitespace while keeping space-less brackets literal", async () => {
    const dom = fragment(
      await renderMarkdownPreview(
        [
          "- [ ] ",
          "- [ ]\t",
          "1. [x] ",
          "- [ ]",
          "2. [x]",
          "- [ ]\n  续行",
          "- \\[ ] ",
        ].join("\n"),
      ),
    );
    const items = [...dom.querySelectorAll("li")];
    expect(items).toHaveLength(7);
    expect(items[0]?.querySelector("input[type='checkbox']")).toMatchObject({
      disabled: true,
      checked: false,
    });
    expect(items[1]?.querySelector("input[type='checkbox']")).toMatchObject({
      disabled: true,
      checked: false,
    });
    expect(items[2]?.querySelector("input[type='checkbox']")).toMatchObject({
      disabled: true,
      checked: true,
    });
    expect(items[3]?.querySelector("input")).toBeNull();
    expect(items[3]?.textContent).toBe("[ ]");
    expect(items[4]?.querySelector("input")).toBeNull();
    expect(items[4]?.textContent).toBe("[x]");
    expect(items[5]?.querySelector("input")).toBeNull();
    expect(items[5]?.textContent).toContain("[ ]");
    expect(items[6]?.querySelector("input")).toBeNull();
    expect(items[6]?.textContent?.trim()).toBe("[ ]");
  });
});
