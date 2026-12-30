import { LanguageDescription } from "@codemirror/language";
import { getCachedCodeLanguages, loadCodeLanguages } from "./code-languages";
import { MAX_HIGHLIGHT_CHARS, decodeCssEscapes, escapeHtml, readLRU, throwIfAborted, walkHighlightedSpans, writeLRU } from "./text-utils";

let sanitizeModule: Promise<typeof import("./sanitize")> | null = null;
const loadSanitize = () => (sanitizeModule ??= import("./sanitize"));

const MAX_FORMULA_LENGTH = 20_000;
const MAX_DIAGRAM_LENGTH = 30_000;
const MERMAID_ID_SENTINEL = "\0nicole-diagram-id\0";

const mathCache = new Map<string, string>();
const highlightCache = new Map<string, string>();
const mermaidCache = new Map<string, string>();
let diagramId = 0;
let mermaidEngine: Promise<typeof import("mermaid")["default"]> | null = null;

export async function renderMath(source: string, displayMode: boolean, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  if (source.length > MAX_FORMULA_LENGTH) {
    return `<code class="nicole-render-error" title="公式过长，保留源码">公式过长，保留源码\n${escapeHtml(source.slice(0, MAX_FORMULA_LENGTH))}</code>`;
  }
  const cacheKey = `${displayMode ? 1 : 0}:${source}`;
  const cached = readLRU(mathCache, cacheKey);
  if (cached !== undefined) return cached;
  const [{ default: katex }, , { sanitizePreview }] = await Promise.all([
    import("katex"), import("katex/dist/katex.min.css"), loadSanitize(),
  ]);
  throwIfAborted(signal);
  try {
    const html = sanitizePreview(katex.renderToString(source, {
      displayMode, throwOnError: true, trust: false, strict: "error", maxExpand: 1000, maxSize: 20, output: "htmlAndMathml", macros: {},
    }));
    writeLRU(mathCache, cacheKey, html, 256);
    return html;
  } catch {
    return `<code class="nicole-render-error" title="公式无法渲染">${escapeHtml(source.slice(0, MAX_FORMULA_LENGTH))}</code>`;
  }
}

function loadMermaid() {
  return (mermaidEngine ??= import("mermaid")
    .then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: "neutral",
        fontFamily: "system-ui, sans-serif", maxTextSize: MAX_DIAGRAM_LENGTH, maxEdges: 500, htmlLabels: false,
        flowchart: { htmlLabels: false },
        secure: ["securityLevel", "startOnLoad", "suppressErrorRendering", "maxTextSize", "maxEdges", "theme", "themeCSS", "themeVariables", "fontFamily", "htmlLabels"],
      });
      return mermaid;
    })
    .catch((err) => { mermaidEngine = null; throw err; }));
}

const hasForbiddenMermaidContent = (t: string): boolean =>
  /%%\s*\{/.test(t) || /(?:^|[\r\n])\s*---(?:\r?\n|\r|$)/.test(t) ||
  /(?:^|[;\r\n])\s*(?:style|classDef|linkStyle|UpdateElementStyle|UpdateRelStyle|UpdateLayoutConfig)\b/i.test(t) ||
  /\b(?:https?|file|ftp|data|javascript|nicole-image)\s*:/i.test(t) ||
  /url\s*\(|(?:-webkit-)?image-set\s*\(|@import|!\[|<\s*(?:img|image|iframe|object|embed|foreignObject)\b|@\{/i.test(t);

export async function renderMermaid(source: string, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  if (source.length > MAX_DIAGRAM_LENGTH || hasForbiddenMermaidContent(source) || (source.includes("\\") && hasForbiddenMermaidContent(decodeCssEscapes(source)))) {
    return `<pre class="nicole-render-error">图表过长或包含不支持的配置、样式或外部资源\n${escapeHtml(source.slice(0, MAX_DIAGRAM_LENGTH))}</pre>`;
  }
  const cached = readLRU(mermaidCache, source);
  if (cached !== undefined) return cached.replaceAll(MERMAID_ID_SENTINEL, `nicole-diagram-${++diagramId}`);
  try {
    const [mermaid, { sanitizeSvg }] = await Promise.all([loadMermaid(), loadSanitize()]);
    throwIfAborted(signal);
    const id = `nicole-diagram-${++diagramId}`;
    const { svg } = await mermaid.render(id, source);
    throwIfAborted(signal);
    const clean = sanitizeSvg(svg);
    if (clean.includes(id)) writeLRU(mermaidCache, source, clean.replaceAll(id, MERMAID_ID_SENTINEL), 64);
    return clean;
  } catch {
    throwIfAborted(signal);
    return `<pre class="nicole-render-error" title="图表无法渲染">${escapeHtml(source.slice(0, MAX_DIAGRAM_LENGTH))}</pre>`;
  }
}

export async function highlightCode(source: string, info: string, signal?: AbortSignal): Promise<string> {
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
    const ok = walkHighlightedSpans(support.language.parser.parse(source), source, (text, classes) => {
      parts.push(classes ? `<span class="${escapeHtml(classes)}">${escapeHtml(text)}</span>` : escapeHtml(text));
    });
    if (!ok) return escapeHtml(source);
    const html = parts.join("");
    writeLRU(highlightCache, cacheKey, html, 128);
    return html;
  } catch {
    throwIfAborted(signal);
    return escapeHtml(source);
  }
}
