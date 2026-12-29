import { highlightTree } from "@lezer/highlight";
import { LanguageDescription } from "@codemirror/language";
import { getCachedCodeLanguages, loadCodeLanguages } from "./code-languages";
import {
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_SPANS,
  codeHighlighters,
  decodeCssEscapes,
  escapeHtml,
  throwIfAborted,
} from "./text-utils";

let sanitizeModule: Promise<typeof import("./sanitize")> | null = null;
function loadSanitize() {
  sanitizeModule ??= import("./sanitize");
  return sanitizeModule;
}

const MAX_FORMULA_LENGTH = 20_000;
const MAX_DIAGRAM_LENGTH = 30_000;
const MATH_CACHE_LIMIT = 256;
const HIGHLIGHT_CACHE_LIMIT = 128;
const MERMAID_CACHE_LIMIT = 64;
const mathCache = new Map<string, string>();
const highlightCache = new Map<string, string>();
const mermaidCache = new Map<string, string>();
let diagramId = 0;
let mermaidEngine: Promise<typeof import("mermaid")["default"]> | null = null;

function readLRU(cache: Map<string, string>, key: string): string | undefined {
  const value = cache.get(key);
  if (value !== undefined) {
    cache.delete(key);
    cache.set(key, value);
  }
  return value;
}

function writeLRU(cache: Map<string, string>, key: string, value: string, limit: number) {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export async function renderMath(
  source: string,
  displayMode: boolean,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal);
  if (source.length > MAX_FORMULA_LENGTH) {
    return '<code class="nicole-render-error" title="公式过长，保留源码">公式过长，保留源码\n' +
      escapeHtml(source.slice(0, MAX_FORMULA_LENGTH)) + "</code>";
  }
  const cacheKey = (displayMode ? "1:" : "0:") + source;
  const cached = readLRU(mathCache, cacheKey);
  if (cached !== undefined) return cached;
  const [{ default: katex }, , { sanitizePreview }] = await Promise.all([
    import("katex"),
    import("katex/dist/katex.min.css"),
    loadSanitize(),
  ]);
  throwIfAborted(signal);
  try {
    const html = sanitizePreview(katex.renderToString(source, {
      displayMode,
      throwOnError: true,
      trust: false,
      strict: "error",
      maxExpand: 1000,
      maxSize: 20,
      output: "htmlAndMathml",
      macros: {},
    }));
    writeLRU(mathCache, cacheKey, html, MATH_CACHE_LIMIT);
    return html;
  } catch {
    return '<code class="nicole-render-error" title="公式无法渲染">' +
      escapeHtml(source.slice(0, MAX_FORMULA_LENGTH)) + "</code>";
  }
}

function loadMermaid() {
  if (!mermaidEngine) {
    mermaidEngine = import("mermaid").then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "neutral",
        fontFamily: "system-ui, sans-serif",
        maxTextSize: MAX_DIAGRAM_LENGTH,
        maxEdges: 500,
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        secure: [
          "securityLevel", "startOnLoad", "suppressErrorRendering", "maxTextSize",
          "maxEdges", "theme", "themeCSS", "themeVariables", "fontFamily", "htmlLabels",
        ],
      });
      return mermaid;
    }).catch((error) => {
      mermaidEngine = null;
      throw error;
    });
  }
  return mermaidEngine;
}

const MERMAID_ID_SENTINEL = "\0nicole-diagram-id\0";

function hasForbiddenMermaidContent(text: string): boolean {
  return (
    /%%\s*\{/.test(text) ||
    /(?:^|[\r\n])\s*---(?:\r?\n|\r|$)/.test(text) ||
    /(?:^|[;\r\n])\s*(?:style|classDef|linkStyle|UpdateElementStyle|UpdateRelStyle|UpdateLayoutConfig)\b/i.test(text) ||
    /\b(?:https?|file|ftp|data|javascript|nicole-image)\s*:/i.test(text) ||
    /url\s*\(|(?:-webkit-)?image-set\s*\(|@import|!\[|<\s*(?:img|image|iframe|object|embed|foreignObject)\b|@\{/i.test(text)
  );
}

export async function renderMermaid(
  source: string,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal);
  const forbidden =
    source.length > MAX_DIAGRAM_LENGTH ||
    hasForbiddenMermaidContent(source) ||
    (source.includes("\\") && hasForbiddenMermaidContent(decodeCssEscapes(source)));
  if (forbidden)
    return '<pre class="nicole-render-error">图表过长或包含不支持的配置、样式或外部资源\n' +
      escapeHtml(source.slice(0, MAX_DIAGRAM_LENGTH)) + "</pre>";
  const cached = readLRU(mermaidCache, source);
  if (cached !== undefined) {
    const nextId = "nicole-diagram-" + ++diagramId;
    return cached.replaceAll(MERMAID_ID_SENTINEL, nextId);
  }
  try {
    const [mermaid, { sanitizeSvg }] = await Promise.all([
      loadMermaid(),
      loadSanitize(),
    ]);
    throwIfAborted(signal);
    const id = "nicole-diagram-" + ++diagramId;
    const { svg } = await mermaid.render(id, source);
    throwIfAborted(signal);
    const clean = sanitizeSvg(svg);
    if (clean.includes(id)) {
      writeLRU(mermaidCache, source, clean.replaceAll(id, MERMAID_ID_SENTINEL), MERMAID_CACHE_LIMIT);
    }
    return clean;
  } catch (error) {
    throwIfAborted(signal);
    return '<pre class="nicole-render-error" title="图表无法渲染">' +
      escapeHtml(source.slice(0, MAX_DIAGRAM_LENGTH)) + "</pre>";
  }
}

export async function highlightCode(
  source: string,
  info: string,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal);
  const name = info.trim().split(/\s+/)[0] ?? "";
  if (!name || source.length > MAX_HIGHLIGHT_CHARS) return escapeHtml(source);
  const cacheKey = `${name.toLowerCase()}\0${source}`;
  const cached = readLRU(highlightCache, cacheKey);
  if (cached !== undefined) return cached;
  try {
    const languages = getCachedCodeLanguages() ?? (await loadCodeLanguages());
    throwIfAborted(signal);
    const description = LanguageDescription.matchLanguageName(languages, name, true);
    if (!description) return escapeHtml(source);
    const support = await description.load();
    throwIfAborted(signal);
    const parts: string[] = [];
    let end = 0;
    let spans = 0;
    let exceeded = false;
    highlightTree(support.language.parser.parse(source), codeHighlighters, (from, to, classes) => {
      if (exceeded) return;
      spans += 1;
      if (spans > MAX_HIGHLIGHT_SPANS) {
        exceeded = true;
        return;
      }
      if (from > end) parts.push(escapeHtml(source.slice(end, from)));
      parts.push('<span class="', escapeHtml(classes), '">', escapeHtml(source.slice(from, to)), "</span>");
      end = to;
    });
    if (exceeded) return escapeHtml(source);
    if (end < source.length) parts.push(escapeHtml(source.slice(end)));
    const html = parts.join("");
    writeLRU(highlightCache, cacheKey, html, HIGHLIGHT_CACHE_LIMIT);
    return html;
  } catch {
    throwIfAborted(signal);
    return escapeHtml(source);
  }
}
