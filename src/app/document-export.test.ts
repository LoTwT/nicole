import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as preview from "../editor/rendering/preview";
import {
  captureExportReadingStyle,
  prepareDocumentExport,
  resetDocumentExportCache,
} from "./document-export";

// @ts-expect-error
vi.mock("katex/dist/katex.css?raw", async () => ({ default: await (await import("node:fs/promises")).readFile("node_modules/katex/dist/katex.css", "utf8") }));
// @ts-expect-error
vi.mock("../editor/rendering/rendering.css?raw", async () => ({ default: await (await import("node:fs/promises")).readFile("src/editor/rendering/rendering.css", "utf8") }));

vi.mock("mermaid", () => ({ default: {
  initialize: vi.fn(),
  render: vi.fn(async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 30"><text x="1" y="20">中文图表</text></svg>' })),
} }));

const fetchResource = vi.fn<typeof fetch>();
beforeEach(() => { vi.stubGlobal("fetch", fetchResource); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fetchResource.mockReset();
  resetDocumentExportCache();
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("style");
});

function parsed(html: string): Document { return new DOMParser().parseFromString(html, "text/html"); }

describe("standalone document export", () => {
  it("exports sanitized semantic HTML, resolved reading preferences and plain text without changing source", async () => {
    const source = "# 中文标题\n\n**加粗**与[链接](https://example.com)\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n> [!NOTE]\n> 提示\n\n<script>alert(1)</script>";
    const result = await prepareDocumentExport({ source, title: "标题</title><script>x</script>", style: {
      theme: "dark", fontSize: 22, lineHeight: 2, contentWidth: 72,
      variables: { "--text-primary": "#eee", "--surface-canvas": "#222", "--unrelated": "red" },
      css: ".nicole-reading-preview { color: purple; }",
    } });
    const dom = parsed(result.html);
    expect(dom.documentElement.classList.contains("dark")).toBe(true);
    expect(dom.title).toBe("标题</title><script>x</script>");
    expect(dom.querySelector("h1")?.textContent).toBe("中文标题");
    expect(dom.querySelector("strong")?.textContent).toBe("加粗");
    expect(dom.querySelectorAll("td")).toHaveLength(2);
    expect(dom.querySelector("script")).toBeNull();
    expect(dom.querySelector("style")?.textContent).toContain("--reading-font-size:22px");
    expect(dom.querySelector("style")?.textContent).toContain("[data-nicole-reading] .nicole-reading-preview { color: purple }");
    expect(dom.querySelector("[data-nicole-reading] .nicole-reading-preview")).not.toBeNull();
    expect(dom.querySelector("style")?.textContent).not.toContain("--unrelated");
    expect(dom.querySelector("style")?.textContent).not.toContain("nicole-export-missing-image");
    expect(dom.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content")).toContain("script-src 'none'");
    expect(result.plainText).toContain("A\tB\n1\t2");
    expect(result.plainText).toContain("加粗与链接");
    expect(result.warnings).toEqual([]);
    expect(fetchResource).not.toHaveBeenCalled();
    expect(source).toContain("**加粗**");
  });

  it("embeds generation-authorized local images, reuses duplicates and does not request remote images", async () => {
    fetchResource.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const result = await prepareDocumentExport({
      source: "![本地](a.png) ![重复](a.png) ![远程](https://example.com/tracker.png)", title: "图片",
      resolveImage: (source) => source === "a.png" ? "nicole-image://localhost/7/assets/a.png" : source,
      style: {},
    });
    const images = [...parsed(result.html).querySelectorAll("img")];
    expect(images).toHaveLength(2);
    expect(images.every((image) => image.getAttribute("src") === "data:image/png;base64,AQID")).toBe(true);
    expect(images.every((image) => !image.hasAttribute("loading"))).toBe(true);
    expect(fetchResource).toHaveBeenCalledTimes(1);
    expect(fetchResource.mock.calls[0]?.[0]).toBe("nicole-image://localhost/7/assets/a.png");
    expect(result.plainText).toContain("远程");
    expect(result.warnings).toEqual(["远程图片未嵌入，已保留替代文本"]);
  });

  it("includes folded callout bodies in print and rich clipboard output", async () => {
    const options = { source: "> [!NOTE]- 备注\n> 必须包含的内容", title: "折叠备注", style: {} };
    const html = await prepareDocumentExport(options);
    expect(parsed(html.html).querySelector("details")?.open).toBe(false);
    const printed = await prepareDocumentExport({ ...options, expandCallouts: true });
    expect(parsed(printed.html).querySelector("details")?.open).toBe(true);
    expect(printed.plainText).toContain("必须包含的内容");
  });

  it("embeds local formula fonts and keeps math plus diagrams in the standalone HTML", async () => {
    fetchResource.mockImplementation(async () => new Response(new Uint8Array([119, 79, 70, 50])));
    const result = await prepareDocumentExport({
      source: "中文 $x^2$\n\n```mermaid\ngraph TD\nA-->B\n```", title: "公式与图表", style: {},
    });
    const dom = parsed(result.html);
    expect(dom.querySelector(".katex math")).not.toBeNull();
    expect(dom.querySelector(".nicole-mermaid svg text")?.textContent).toBe("中文图表");
    expect(dom.querySelector("style")?.textContent).toContain('src:url("data:font/woff2;base64,');
    expect(dom.querySelector("style")?.textContent).not.toMatch(/url\((?!["']?data:)/i);
    expect(fetchResource.mock.calls.length).toBeGreaterThan(0);
    expect(fetchResource.mock.calls.every(([url]) => String(url).includes("KaTeX_") && String(url).endsWith(".woff2"))).toBe(true);
    expect(result.plainText).toContain("中文 x^2");
    expect(result.plainText.match(/x\^2/g)).toHaveLength(1);
  });

  it("rejects failed local resources rather than returning a broken export", async () => {
    fetchResource.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(prepareDocumentExport({ source: "![本地](a.png)", title: "失效", resolveImage: () => "nicole-image://localhost/7/a.png", style: {} }))
      .rejects.toThrow("本地图片无法嵌入，导出未保存");
  });

  it("rejects a changed async source and an explicitly canceled operation", async () => {
    let current = true;
    fetchResource.mockImplementation(async () => {
      current = false;
      return new Response(new Uint8Array([1]));
    });
    await expect(prepareDocumentExport({ source: "![](a.png)", title: "过期", resolveImage: () => "nicole-image://localhost/7/a.png", isCurrent: () => current, style: {} }))
      .rejects.toMatchObject({ name: "AbortError" });
    const controller = new AbortController();
    controller.abort();
    await expect(prepareDocumentExport({ source: "正文", title: "取消", signal: controller.signal, style: {} }))
      .rejects.toMatchObject({ name: "AbortError" });
  });

  it("bounds a renderer that never settles with an explicit timeout", async () => {
    vi.useFakeTimers();
    vi.spyOn(preview, "renderMarkdownPreview").mockReturnValue(new Promise(() => {}));
    const result = prepareDocumentExport({ source: "正文", title: "超时", style: {} });
    const assertion = expect(result).rejects.toMatchObject({ name: "TimeoutError", message: "导出准备超过 30 秒，请重试" });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });

  it("captures the current resolved theme and rejects resource-bearing custom CSS", async () => {
    document.documentElement.classList.add("dark");
    document.documentElement.style.setProperty("--reading-font-body", '"Songti SC", serif');
    document.documentElement.style.setProperty("--text-primary", "rgb(230, 230, 230)");
    document.documentElement.style.setProperty("--color-syntax-tag", "#7ee787");
    document.documentElement.style.setProperty("--color-syntax-keyword-weight", "600");
    const style = captureExportReadingStyle();
    expect(style.theme).toBe("dark");
    expect(style.fontFamily).toBe('"Songti SC", serif');
    expect(style.variables?.["--text-primary"]).toBe("rgb(230, 230, 230)");
    expect(style.variables?.["--color-syntax-tag"]).toBe("#7ee787");
    expect(style.variables?.["--color-syntax-keyword-weight"]).toBe("600");
    const exported = await prepareDocumentExport({ source: "```tsx\n<article />\n```", title: "主题导出", style });
    expect(exported.html).toMatch(/--color-syntax-tag:\s*#7ee787/);
    expect(exported.html).toMatch(/--color-syntax-keyword-weight:\s*600/);
    document.documentElement.style.removeProperty("--color-syntax-tag");
    document.documentElement.style.removeProperty("--color-syntax-keyword-weight");
    await expect(prepareDocumentExport({ source: "正文", title: "CSS", style: { css: 'p{background:url(https://example.com)}' } }))
      .rejects.toThrow("不支持外部资源");
    expect(fetchResource).not.toHaveBeenCalled();
  });

  it("applies display-only CJK typography when enabled, omits it when disabled, and excludes code/math/diagrams", async () => {
    fetchResource.mockImplementation(async () => new Response(new Uint8Array([119, 79, 70, 50])));
    const source = "中文English「标点」与`代码code`和 $x^2$\n\n```ts\nconst s = '中文code';\n```";
    const enabled = await prepareDocumentExport({ source, title: "中文排版", style: { cjkTypography: true } });
    const enabledDom = parsed(enabled.html);
    const enabledMain = enabledDom.querySelector("main.nicole-reading-preview")!;
    expect(enabledMain.getAttribute("data-nicole-cjk-typography")).toBe("true");
    const css = enabledDom.querySelector("style")?.textContent ?? "";
    expect(css).toContain('.nicole-reading-preview[data-nicole-cjk-typography="true"]');
    expect(css).toContain("text-autospace: normal");
    expect(css).toContain("text-spacing-trim: trim-start");
    expect(css).toContain('font-feature-settings: "chws"');
    expect(css).not.toContain('"halt"');
    expect(css).toMatch(/\.nicole-reading-preview\[data-nicole-cjk-typography="true"\]\s+pre[\s\S]*text-autospace:\s*no-autospace/);
    expect(css).toMatch(/\.nicole-reading-preview\[data-nicole-cjk-typography="true"\]\s+code[\s\S]*text-spacing-trim:\s*space-all/);
    expect(css).toMatch(/\.nicole-reading-preview\[data-nicole-cjk-typography="true"\]\s+\.katex[\s\S]*font-feature-settings:\s*normal/);
    expect(css).toContain('.nicole-reading-preview[data-nicole-cjk-typography="true"] .nicole-mermaid');
    expect(enabled.plainText).toContain("中文English「标点」");

    const disabled = await prepareDocumentExport({ source, title: "中文排版关闭", style: { cjkTypography: false } });
    const disabledDom = parsed(disabled.html);
    const disabledMain = disabledDom.querySelector("main.nicole-reading-preview")!;
    expect(disabledMain.hasAttribute("data-nicole-cjk-typography")).toBe(false);
  });

  it("validates all local images upfront, loads them sequentially, and stops on first failure", async () => {
    await expect(prepareDocumentExport({
      source: "![one](a.png) ![two](b.bmp)",
      title: "校验顺序",
      resolveImage: (source) => `nicole-image://localhost/7/${source}`,
      style: {},
    })).rejects.toThrow("不支持的图片类型");
    expect(fetchResource).not.toHaveBeenCalled();

    let inFlight = 0;
    let maxInFlight = 0;
    const requested: string[] = [];
    fetchResource.mockImplementation(async (input) => {
      const url = String(input);
      requested.push(url);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return new Response(new Uint8Array([1, 2, 3]));
    });
    const ok = await prepareDocumentExport({
      source: "![one](a.png) ![two](b.png) ![dup](a.png)",
      title: "顺序读取",
      resolveImage: (source) => `nicole-image://localhost/7/${source}`,
      style: {},
    });
    expect(maxInFlight).toBe(1);
    expect(requested).toEqual([
      "nicole-image://localhost/7/a.png",
      "nicole-image://localhost/7/b.png",
    ]);
    expect(parsed(ok.html).querySelectorAll("img")).toHaveLength(3);

    requested.length = 0;
    fetchResource.mockImplementation(async (input) => {
      const url = String(input);
      requested.push(url);
      return url.endsWith("fail.png")
        ? new Response(null, { status: 404 })
        : new Response(new Uint8Array([1]));
    });
    await expect(prepareDocumentExport({
      source: "![fail](fail.png) ![after](after.png)",
      title: "失败即停",
      resolveImage: (source) => `nicole-image://localhost/7/${source}`,
      style: {},
    })).rejects.toThrow("本地图片无法嵌入，导出未保存");
    expect(requested).toEqual(["nicole-image://localhost/7/fail.png"]);
  });

  it("enforces the 16 MB per-resource cap, total export cap, sanitized SVG embedding, and custom CSS quote balance", async () => {
    const bufferResponse = (byteLength: number, headers?: Record<string, string>) =>
      ({
        ok: true,
        status: 200,
        headers: new Headers(headers),
        arrayBuffer: async () => new ArrayBuffer(byteLength),
      }) as unknown as Response;

    const unreadBody = vi.fn(async () => new ArrayBuffer(1));
    fetchResource.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": String(16 * 1024 * 1024 + 1) }),
      arrayBuffer: unreadBody,
    } as unknown as Response);
    await expect(prepareDocumentExport({
      source: "![big](big.png)",
      title: "单资源头超限",
      resolveImage: (s) => `nicole-image://localhost/7/${s}`,
      style: {},
    })).rejects.toThrow("单个导出资源不能超过 16 MB");
    expect(unreadBody).not.toHaveBeenCalled();

    fetchResource.mockResolvedValueOnce(bufferResponse(16 * 1024 * 1024 + 1));
    await expect(prepareDocumentExport({
      source: "![big](big.png)",
      title: "单资源体超限",
      resolveImage: (s) => `nicole-image://localhost/7/${s}`,
      style: {},
    })).rejects.toThrow("导出资源过大");

    fetchResource.mockImplementation(async () => bufferResponse(13 * 1024 * 1024));
    await expect(prepareDocumentExport({
      source: "![a](a.png) ![b](b.png) ![c](c.png)",
      title: "累计资源超限",
      resolveImage: (s) => `nicole-image://localhost/7/${s}`,
      style: {},
    })).rejects.toThrow("导出资源过大");
    await expect(prepareDocumentExport({
      source: "![1](a.png) ![2](a.png) ![3](a.png)",
      title: "总HTML超限",
      resolveImage: (s) => `nicole-image://localhost/7/${s}`,
      style: {},
    })).rejects.toThrow("导出文档不能超过 48 MB");

    const rawSvg =
      '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><script>alert(1)</script><rect fill="url(#g)" onclick="evil()"/><style>@import "//evil.test/a.css";</style><text>安全矢量</text></svg>';
    fetchResource.mockResolvedValueOnce(
      new Response(new TextEncoder().encode(rawSvg)),
    );
    const svgExport = await prepareDocumentExport({
      source: "![矢量](diagram.svg)",
      title: "本地SVG",
      resolveImage: (s) => `nicole-image://localhost/7/${s}`,
      style: {},
    });
    const src = parsed(svgExport.html).querySelector("img")?.getAttribute("src") ?? "";
    expect(src.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const decodedSvg = new TextDecoder().decode(
      Uint8Array.from(atob(src.slice("data:image/svg+xml;base64,".length)), (c) => c.charCodeAt(0)),
    );
    expect(decodedSvg).toContain("安全矢量");
    expect(decodedSvg).toContain('fill="url(#g)"');
    expect(decodedSvg).not.toMatch(/<script|onclick|@import/i);

    await expect(prepareDocumentExport({
      source: "正文",
      title: "未闭合引号",
      style: { css: 'p { font-family: "Georgia; }' },
    })).rejects.toThrow("引号未闭合");
  });
});
