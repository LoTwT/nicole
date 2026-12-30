import katexCSS from "katex/dist/katex.css?raw";
import readingCSS from "../editor/rendering/rendering.css?raw";
import { renderMarkdownPreview } from "../editor/rendering/preview";
import { escapeHtml, sanitizeSvg } from "../editor/rendering/sanitize";
import type { ImageResolver } from "../editor/types";
import { CODE_FONT_FALLBACK, READING_FONT_FALLBACK } from "./settings-display";
import { clampReadingTypography, compileReadingCSS } from "./writing-preferences";

const fontAssets = import.meta.glob<string>("../../node_modules/katex/dist/fonts/*.woff2", { eager: true, import: "default", query: "?url" });
const MAX_RES_BYTES = 16 * 1024 * 1024, MAX_DOC_BYTES = 48 * 1024 * 1024, EXPORT_TIMEOUT_MS = 30_000;
const VARIABLE = /^--(?:reading-|text-|surface-|border-|color-syntax-|status-|radius-)[a-z0-9-]+$/;
const LOCAL_IMAGE_URL = /^nicole-image:\/\/localhost\/[1-9][0-9]*\//;
const DATA_IMAGE_URL = /^data:image\/(?:png|jpe?g|gif|webp|avif)[;,]/i;
const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
};
const FONT_URL_BY_NAME = new Map(Object.entries(fontAssets).map(([p, url]) => [p.slice(p.lastIndexOf("/") + 1), url]));

let cachedMathCSS: string | null = null;
export const resetDocumentExportCache = () => { cachedMathCSS = null; };

interface ExportReadingStyle {
  theme?: "light" | "dark"; fontSize?: number; lineHeight?: number; contentWidth?: number;
  cjkTypography?: boolean; fontFamily?: string; codeFontFamily?: string;
  variables?: Readonly<Record<string, string>>; css?: string;
}

export function captureExportReadingStyle(element: Element = document.documentElement): ExportReadingStyle {
  const computed = getComputedStyle(element), variables: Record<string, string> = {};
  for (const name of computed) if (VARIABLE.test(name)) variables[name] = computed.getPropertyValue(name).trim();
  return {
    theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
    fontFamily: computed.getPropertyValue("--reading-font-body").trim(),
    codeFontFamily: computed.getPropertyValue("--reading-font-mono").trim(),
    variables,
  };
}

const aborted = () => new DOMException("导出已取消或来源文档已变化", "AbortError");
const safeStyleValue = (v: string): boolean =>
  !/[;{}<>\\\u0000-\u001f]|\/\*|\*\/|url\s*\(|(?:-webkit-)?image-set\s*\(|\bimage\s*\(|@|expression\s*\(/i.test(v);

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? aborted());
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function exportStyle(style: ExportReadingStyle): string {
  const vars = Object.entries(style.variables ?? {}).filter(([k, v]) => VARIABLE.test(k) && safeStyleValue(v));
  const family = style.fontFamily && safeStyleValue(style.fontFamily) ? style.fontFamily : READING_FONT_FALLBACK;
  const code = style.codeFontFamily && safeStyleValue(style.codeFontFamily) ? style.codeFontFamily : CODE_FONT_FALLBACK;
  const custom = compileReadingCSS(style.css ?? "");
  if (custom.error) throw new Error(custom.error);
  return `:root{color-scheme:${style.theme === "dark" ? "dark" : "light"};--text-primary:#242128;--text-secondary:#625b68;--text-muted:#77717d;--text-accent:#7955a3;--surface-canvas:#fff;--surface-subtle:#f4f1f6;--border-subtle:#e6e2ec;--border-default:#d9d3df;--border-strong:#afa5ba;--status-info-fg:#526eaa;--status-warning-fg:#976311;--status-danger-fg:#b3424b;--status-success-fg:#39734f;${vars.map(([k, v]) => `${k}:${v}`).join(";")};--reading-font-body:${family};--reading-font-mono:${code};--reading-font-size:${clampReadingTypography("fontSize", style.fontSize)}px;--reading-line-height:${clampReadingTypography("lineHeight", style.lineHeight)}}
html{background:var(--surface-canvas);color:var(--text-primary)}body{margin:0;padding:32px 24px}main{max-width:${clampReadingTypography("contentWidth", style.contentWidth)}ch;margin:auto}
${readingCSS}
${custom.css}
@page{size:A4}@media print{body{padding:0}main{max-width:100%}.nicole-reading-preview pre{white-space:pre-wrap;overflow-wrap:anywhere}.nicole-reading-preview table{display:table;width:100%;overflow:visible}.nicole-reading-preview th,.nicole-reading-preview td{min-width:0;overflow-wrap:anywhere}.nicole-reading-preview thead{display:table-header-group}.nicole-reading-preview tr,.nicole-reading-preview img,.nicole-mermaid{break-inside:avoid}.nicole-reading-preview h1,.nicole-reading-preview h2,.nicole-reading-preview h3{break-after:avoid}.nicole-reading-preview *{print-color-adjust:exact;-webkit-print-color-adjust:exact}.nicole-math-block,.nicole-mermaid{overflow:visible}}`;
}

function dataURL(bytes: Uint8Array, mime: string): string {
  const capable = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof capable.toBase64 === "function") return `data:${mime};base64,${capable.toBase64()}`;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x4000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
  return `data:${mime};base64,${btoa(binary)}`;
}

function plainTextFromFragment(root: DocumentFragment): string {
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof Element)) return [...node.childNodes].map(walk).join("");
    if (node.matches("style,script")) return "";
    if (node.classList.contains("katex")) {
      const src = node.querySelector("annotation")?.textContent ??
        [...(node.querySelector("math")?.childNodes ?? [])].filter((c) => c.nodeType === Node.TEXT_NODE).map((c) => c.textContent).join("").trim();
      return src || node.querySelector(".katex-html")?.textContent || node.textContent || "";
    }
    if (node.tagName === "IMG") return node.getAttribute("alt") ?? "";
    if (node.tagName === "BR") return "\n";
    if (node.tagName === "TR") return [...node.children].map(walk).join("\t") + "\n";
    if (node.matches("thead,tbody,tfoot")) return [...node.children].map(walk).join("");
    if (node.tagName === "TABLE") return [...node.children].map(walk).join("") + "\n\n";
    const text = [...node.childNodes].map(walk).join("");
    return node.matches("p,h1,h2,h3,h4,h5,h6,pre,blockquote,ul,ol,div,section") ? text + "\n\n" : node.tagName === "LI" ? text + "\n" : text;
  };
  return walk(root).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export async function prepareDocumentExport(options: {
  source: string; title: string; resolveImage?: ImageResolver; style?: ExportReadingStyle;
  signal?: AbortSignal; isCurrent?: () => boolean; expandCallouts?: boolean;
}): Promise<{ html: string; plainText: string; warnings: string[] }> {
  const controller = new AbortController(), abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  const timeout = setTimeout(() => controller.abort(new DOMException("导出准备超过 30 秒，请重试", "TimeoutError")), EXPORT_TIMEOUT_MS);
  const { signal } = controller;
  const check = () => { if (signal.aborted) throw signal.reason ?? aborted(); if (options.isCurrent?.() === false) throw aborted(); };
  const readingStyle = options.style ?? captureExportReadingStyle(), warnings = new Set<string>();
  let consumed = 0;
  const load = async (url: string, mime: string): Promise<string> => {
    check();
    const res = await abortable(fetch(url, { signal, credentials: "omit", redirect: "error" }), signal);
    if (!res.ok) throw new Error("无法读取导出资源");
    if (Number(res.headers.get("content-length")) > MAX_RES_BYTES) throw new Error("单个导出资源不能超过 16 MB");
    const buf = await abortable(res.arrayBuffer(), signal);
    check();
    if (buf.byteLength > MAX_RES_BYTES || (mime === "image/svg+xml" && consumed + buf.byteLength > MAX_DOC_BYTES)) throw new Error("导出资源过大");
    const raw = mime === "image/svg+xml" ? new TextEncoder().encode(sanitizeSvg(new TextDecoder().decode(buf))) : new Uint8Array(buf);
    consumed += 13 + mime.length + Math.ceil(raw.byteLength / 3) * 4;
    if (consumed > MAX_DOC_BYTES) throw new Error("导出资源过大");
    return dataURL(raw, mime);
  };
  const resolveImage: ImageResolver = (source) => {
    const resolved = options.resolveImage ? options.resolveImage(source) : source;
    if (resolved && /^(?:https?:)?\/\//i.test(resolved)) { warnings.add("远程图片未嵌入，已保留替代文本"); return null; }
    if (resolved && (LOCAL_IMAGE_URL.test(resolved) || DATA_IMAGE_URL.test(resolved))) return resolved;
    warnings.add("部分图片无法在当前授权范围内读取，已保留替代文本");
    return null;
  };
  try {
    check();
    const rendered = await abortable(renderMarkdownPreview(options.source, { resolveImage, signal }), signal);
    check();
    const fragment = document.createElement("template");
    fragment.innerHTML = rendered;
    const imageElements = [...fragment.content.querySelectorAll("img")], imageSpecs = new Map<string, string>();
    for (const img of imageElements) {
      check();
      const url = img.getAttribute("src") ?? "";
      img.removeAttribute("loading");
      if (url.startsWith("data:")) continue;
      if (!LOCAL_IMAGE_URL.test(url)) throw new Error("导出图片没有有效的本地授权");
      if (!imageSpecs.has(url)) {
        const mime = MIME_BY_EXT[new URL(url).pathname.split(".").at(-1)?.toLowerCase() ?? ""];
        if (!mime) throw new Error("本地图片无法嵌入，导出未保存：不支持的图片类型");
        imageSpecs.set(url, mime);
      }
    }
    if (imageSpecs.size > 0) {
      const images = new Map<string, string>();
      for (const [url, mime] of imageSpecs) {
        try { images.set(url, await load(url, mime)); }
        catch (err) { check(); throw new Error(`本地图片无法嵌入，导出未保存：${err instanceof Error ? err.message : String(err)}`); }
      }
      let embeddedBytes = 0;
      for (const img of imageElements) {
        const url = img.getAttribute("src") ?? "";
        if ((embeddedBytes += (images.get(url) ?? (url.startsWith("data:") ? url : "")).length) > MAX_DOC_BYTES) {
          throw new Error("导出文档不能超过 48 MB");
        }
      }
      for (const img of imageElements) {
        const embedded = images.get(img.getAttribute("src") ?? "");
        if (embedded !== undefined) img.setAttribute("src", embedded);
      }
    }
    let mathCSS = "";
    if (fragment.content.querySelector(".katex")) {
      if (cachedMathCSS !== null) mathCSS = cachedMathCSS;
      else {
        const fontRe = /src:\s*url\(fonts\/([^()]+\.woff2)\)[^;]*;/g;
        const fontNames = [...new Set([...katexCSS.matchAll(fontRe)].map((m) => m[1]!))];
        const fonts = new Map(await Promise.all(fontNames.map(async (name) => {
          const url = FONT_URL_BY_NAME.get(name);
          if (!url) throw new Error("公式字体不完整，导出未保存");
          return [name, await load(url, "font/woff2")] as const;
        })));
        mathCSS = katexCSS.replace(fontRe, (_m, name: string) => `src:url("${fonts.get(name)}") format("woff2");`);
        if (/url\((?!["']?data:)/i.test(mathCSS)) throw new Error("公式样式包含未嵌入资源");
        cachedMathCSS = mathCSS;
      }
    }
    check();
    if (options.expandCallouts) fragment.content.querySelectorAll("details").forEach((el) => { el.open = true; });
    const previewAttrs = readingStyle.cjkTypography !== false
      ? 'class="nicole-reading-preview" data-nicole-cjk-typography="true"' : 'class="nicole-reading-preview"';
    const html = `<!doctype html>\n<html lang="zh-CN"${readingStyle.theme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"><title>${escapeHtml(options.title)}</title><style>${exportStyle(readingStyle)}\n${mathCSS}</style></head><body data-nicole-reading><main ${previewAttrs}>${fragment.innerHTML}</main></body></html>`;
    if (new TextEncoder().encode(html).byteLength > MAX_DOC_BYTES) throw new Error("导出文档不能超过 48 MB");
    return { html, plainText: plainTextFromFragment(fragment.content), warnings: [...warnings] };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    controller.abort();
  }
}
