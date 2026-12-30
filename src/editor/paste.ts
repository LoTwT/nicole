import type { EditorState } from "@codemirror/state";
import { formatMarkdownDestination } from "../image-url";
import { inExcludedContext, rangeInOrdinaryBody } from "./markdown-context";
import { safeLink } from "./rendering/text-utils";
import { MAX_TABLE_CELLS, alignmentCell, escapeCellPipes, formatPipeRow, type TableAlignment } from "./tables/model";
import { splitEdgeWhitespace } from "./whitespace";

const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_NESTING_DEPTH = 48;
const MAX_TABLE_COLS = 64;
const MAX_COLSPAN = 16;

const IGNORED_TAGS = new Set([
  "HEAD", "SCRIPT", "STYLE", "META", "LINK", "NOSCRIPT", "SVG",
  "IFRAME", "OBJECT", "EMBED", "FORM", "TEMPLATE", "TITLE",
]);
const BLOCK_CONTAINER_TAGS = new Set([
  "DIV", "SECTION", "ARTICLE", "MAIN", "HEADER", "FOOTER", "ASIDE", "NAV", "FIGURE", "FIGCAPTION",
]);
const BLOCK_ELEMENT_SELECTOR =
  "p,div,h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,hr,section,article,main,header,footer,aside,nav,figure,figcaption";

type SmartPasteResult =
  | { readonly kind: "image" }
  | { readonly kind: "markdown"; readonly text: string }
  | { readonly kind: "default" };

const normalizeNewlines = (text: string) => text.replace(/\r\n?/g, "\n");

function readClipboardString(data: DataTransfer | null, type: string): string {
  if (!data || typeof data.getData !== "function") return "";
  try { return data.getData(type) ?? ""; } catch { return ""; }
}

function collectImageFiles(data: DataTransfer): { hasImage: boolean; names: string[] } {
  let hasImage = false;
  const names: string[] = [];
  const seen = new Set<string>();
  const record = (name?: string) => {
    const t = name?.trim();
    if (t && !seen.has(t)) { seen.add(t); names.push(t); }
  };
  for (let i = 0; data.items && i < data.items.length; i++) {
    const item = data.items[i];
    if (item?.kind === "file" && item.type.startsWith("image/")) {
      hasImage = true;
      if (typeof item.getAsFile === "function") record(item.getAsFile()?.name);
    }
  }
  for (let i = 0; data.files && i < data.files.length; i++) {
    const file = data.files[i]!;
    if (file.type.startsWith("image/")) { hasImage = true; record(file.name); }
  }
  return { hasImage, names };
}

const isHiddenElement = (el: Element): boolean =>
  el.hasAttribute("hidden") ||
  Boolean(el.getAttribute("style") && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\b/i.test(el.getAttribute("style")!));

function hasVisibleText(node: Node): boolean {
  if (node.nodeType === 3) return /\S/.test(node.textContent ?? "");
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  if (IGNORED_TAGS.has(el.tagName) || isHiddenElement(el)) return false;
  for (let c = el.firstChild; c; c = c.nextSibling) if (hasVisibleText(c)) return true;
  return false;
}

function extractHtmlFragment(raw: string): string {
  const marker = "<!--StartFragment-->";
  const start = raw.indexOf(marker);
  if (start !== -1) {
    const end = raw.indexOf("<!--EndFragment-->", start + marker.length);
    if (end !== -1) return raw.slice(start + marker.length, end);
  }
  const htmlStart = raw.search(/<(?:!doctype|html|body|p|div|h[1-6]|ul|ol|table|pre|blockquote)\b/i);
  return htmlStart > 0 && /^Version:\d/i.test(raw) ? raw.slice(htmlStart) : raw;
}

function isImageOnlyHtml(html: string): boolean {
  const fragment = extractHtmlFragment(html).trim();
  if (!fragment) return true;
  if (typeof DOMParser === "undefined") return false;
  const body = new DOMParser().parseFromString(fragment, "text/html").body;
  return Boolean(body?.querySelector("img") && !hasVisibleText(body));
}

function plainTextMatchesImageFiles(plainText: string, fileNames: readonly string[]): boolean {
  if (!fileNames.length) return false;
  const lines = normalizeNewlines(plainText).split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const lowerNames = new Set(fileNames.map((n) => n.toLowerCase()));
  return lines.every((line) => {
    const rawBase = line.replace(/^file:\/\//i, "").split(/[\\/]/).pop() ?? "";
    let decoded = rawBase;
    try { decoded = decodeURIComponent(rawBase); } catch {}
    return lowerNames.has(rawBase.toLowerCase()) || lowerNames.has(decoded.toLowerCase());
  });
}

export function shouldTreatAsImagePaste(data: DataTransfer | null): boolean {
  if (!data) return false;
  const { hasImage, names } = collectImageFiles(data);
  if (!hasImage) return false;
  const plainText = readClipboardString(data, "text/plain");
  const html = readClipboardString(data, "text/html");
  return !plainText.trim() ? !html.trim() || isImageOnlyHtml(html) : !html.trim() && plainTextMatchesImageFiles(plainText, names);
}

export const isLiteralPasteContext = (state: EditorState): boolean =>
  state.selection.ranges.some((r) => (r.empty ? inExcludedContext(state, r.head) : !rangeInOrdinaryBody(state, r.from, r.to)));

function styleMarks(el: Element): { bold: boolean | null; italic: boolean | null; strike: boolean | null } {
  const flags: { bold: boolean | null; italic: boolean | null; strike: boolean | null } = { bold: null, italic: null, strike: null };
  const style = el.getAttribute("style");
  if (!style) return flags;
  for (const decl of style.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim().toLowerCase();
    if (prop === "font-weight") {
      const n = Number.parseInt(val, 10);
      if (val === "bold" || val === "bolder" || n >= 600) flags.bold = true;
      else if (val === "normal" || val === "lighter" || (!Number.isNaN(n) && n <= 500)) flags.bold = false;
    } else if (prop === "font-style") {
      if (val === "italic" || val === "oblique") flags.italic = true;
      else if (val === "normal") flags.italic = false;
    } else if (prop === "text-decoration" || prop === "text-decoration-line") {
      if (/\bline-through\b/.test(val)) flags.strike = true;
      else if (val === "none") flags.strike = false;
    }
  }
  return flags;
}

const LINK_LABEL_ASCII_PUNCT = /[!-/:-@[-`{-~]/;

export function escapeMarkdownLinkText(label: string): string {
  let out = "";
  for (let i = 0; i < label.length; i++) {
    const ch = label[i]!;
    if (ch === "`") {
      let ticks = 1;
      while (label[i + ticks] === "`") ticks++;
      let closeAt = -1;
      for (let j = i + ticks; j < label.length && label[j] !== "\n" && label[j] !== "\r"; j++) {
        if (label[j] === "`") {
          let run = 1;
          while (label[j + run] === "`") run++;
          if (run === ticks) { closeAt = j + run - 1; break; }
          j += run - 1;
        }
      }
      if (closeAt !== -1) { out += label.slice(i, closeAt + 1); i = closeAt; }
      else { out += "`".repeat(ticks); i += ticks - 1; }
    } else if (ch === "\\") {
      out += i + 1 < label.length && LINK_LABEL_ASCII_PUNCT.test(label[i + 1]!) ? ch + label[++i]! : i === label.length - 1 ? "\\\\" : ch;
    } else out += ch === "[" || ch === "]" ? `\\${ch}` : ch;
  }
  return out;
}

const maxBacktickRun = (text: string, pattern: RegExp, init: number) =>
  [...text.matchAll(pattern)].reduce((max, m) => Math.max(max, m[0].length), init);

function formatInlineCode(text: string): string {
  const cleaned = text.replace(/\u00a0/g, " ");
  const fence = "`".repeat(maxBacktickRun(cleaned, /`+/g, 0) + 1);
  const pad = cleaned.startsWith("`") || cleaned.endsWith("`") || (cleaned.startsWith(" ") && cleaned.endsWith(" ") && cleaned.trim() !== "");
  return pad ? `${fence} ${cleaned} ${fence}` : `${fence}${cleaned}${fence}`;
}

function formatCodeFence(code: string, language: string): string {
  const normalized = normalizeNewlines(code).replace(/\n$/, "");
  const fence = "`".repeat(maxBacktickRun(normalized, /`{3,}/g, 2) + 1);
  return `${fence}${language.replace(/[^a-zA-Z0-9_+#.-]/g, "")}\n${normalized}\n${fence}`;
}

function extractCodeLanguage(el: Element): string {
  for (const node of [el, el.querySelector("code")]) {
    const m = node?.getAttribute("class")?.match(/(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+#.-]+)/i);
    if (m?.[1]) return m[1].toLowerCase();
  }
  return "";
}

function extractPreText(node: Node): string {
  if (node.nodeType === 3) return (node.textContent ?? "").replace(/\u00a0/g, " ");
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (IGNORED_TAGS.has(el.tagName) || isHiddenElement(el)) return "";
  if (el.tagName === "BR") return "\n";
  let out = "";
  for (let c = el.firstChild; c; c = c.nextSibling) out += extractPreText(c);
  return (el.tagName === "DIV" || el.tagName === "P") && !out.endsWith("\n") ? `${out}\n` : out;
}

function wrapInlineMark(text: string, marker: string): string {
  const { leading, core, trailing } = splitEdgeWhitespace(text);
  return core ? `${leading}${marker}${core}${marker}${trailing}` : text;
}

const escapeTableCell = (text: string) => escapeCellPipes(text.replace(/\r\n?|\n/g, " ").replace(/\s+/g, " ").trim());

function detectCellAlignment(cell: Element): TableAlignment {
  const attr = (cell.getAttribute("align") ?? "").trim().toLowerCase();
  if (attr === "left" || attr === "center" || attr === "right") return attr;
  const m = (cell.getAttribute("style") ?? "").match(/(?:^|;)\s*text-align\s*:\s*(left|center|right)\b/i);
  return m?.[1] ? (m[1].toLowerCase() as TableAlignment) : null;
}

interface ConversionState { rich: boolean; paragraphs: number; blockAncestors: Set<Element> }

function serializeInline(node: Node, state: ConversionState, depth: number): string {
  if (depth > MAX_NESTING_DEPTH) return "";
  if (node.nodeType === 3) return (node.textContent ?? "").replace(/\u00a0/g, " ").replace(/[\t\r\n]+/g, " ");
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName;
  if (IGNORED_TAGS.has(tag) || isHiddenElement(el) || tag === "INPUT") return "";
  if (tag === "BR") return "\n";
  if (tag === "CODE" || tag === "KBD" || tag === "SAMP" || tag === "TT") {
    const raw = (el.textContent ?? "").replace(/\r\n?|\n/g, " ");
    if (!raw) return "";
    state.rich = true;
    return formatInlineCode(raw);
  }

  let inner = "";
  for (let child = el.firstChild; child; child = child.nextSibling) {
    const part = serializeInline(child, state, depth + 1);
    if (!part) continue;
    if (inner && child.nodeType === 1 && ((child as Element).tagName === "P" || (child as Element).tagName === "DIV") && !/\s$/.test(inner) && !/^\s/.test(part)) {
      inner += " ";
    }
    inner += part;
  }

  if (tag === "A") {
    const hrefRaw = el.getAttribute("href")?.trim() ?? "";
    const label = inner.trim() || el.querySelector("img")?.getAttribute("alt")?.trim() || "";
    if (hrefRaw && safeLink(hrefRaw) && label) {
      state.rich = true;
      return `[${escapeMarkdownLinkText(label)}](${formatMarkdownDestination(hrefRaw)})`;
    }
    return inner;
  }
  if (tag === "P" || tag === "DIV" || !inner.trim()) return inner;

  const css = styleMarks(el);
  for (const [active, mark] of [
    [css.strike ?? (tag === "DEL" || tag === "S" || tag === "STRIKE"), "~~"],
    [css.italic ?? (tag === "EM" || tag === "I" || tag === "CITE" || tag === "DFN" || tag === "VAR"), "*"],
    [css.bold ?? (tag === "STRONG" || tag === "B"), "**"],
  ] as const) {
    if (active) { state.rich = true; inner = wrapInlineMark(inner, mark); }
  }
  return inner;
}

const collapseInlineSpaces = (text: string) => text.split("\n").map((l) => l.replace(/ {2,}/g, " ").trim()).join("\n").trim();

function serializeTable(table: Element, state: ConversionState, depth: number): string {
  const rowElements: Element[] = [];
  const collectRows = (p: Element) => {
    for (let c = p.firstElementChild; c; c = c.nextElementSibling) {
      if (c.tagName === "TR") rowElements.push(c);
      else if (c.tagName === "THEAD" || c.tagName === "TBODY" || c.tagName === "TFOOT") collectRows(c);
    }
  };
  collectRows(table);
  if (!rowElements.length) return "";

  const grid: string[][] = [];
  const alignments: TableAlignment[] = [];
  let maxCols = 0, totalCells = 0, hasHeaderCell = false;

  for (const tr of rowElements) {
    const cells: string[] = [];
    for (let cell = tr.firstElementChild; cell; cell = cell.nextElementSibling) {
      if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
      if (cell.tagName === "TH") hasHeaderCell = true;
      const spanRaw = Number.parseInt(cell.getAttribute("colspan") ?? "1", 10);
      const span = Math.min(MAX_COLSPAN, Number.isNaN(spanRaw) || spanRaw < 1 ? 1 : spanRaw);
      const content = escapeTableCell(serializeInline(cell, state, depth + 1));
      const align = detectCellAlignment(cell);
      for (let i = 0; i < span && cells.length < MAX_TABLE_COLS; i++) {
        if (alignments[cells.length] === undefined) alignments[cells.length] = align;
        cells.push(i === 0 ? content : "");
        totalCells++;
      }
    }
    if (cells.length) { maxCols = Math.max(maxCols, cells.length); grid.push(cells); }
    if (totalCells > MAX_TABLE_CELLS) break;
  }

  if (!grid.length || !maxCols) return "";
  if (grid.length === 1 && maxCols === 1 && !hasHeaderCell) return grid[0]![0] ?? "";

  state.rich = true;
  const padRow = (r: string[]) => formatPipeRow(r.length < maxCols ? [...r, ...Array(maxCols - r.length).fill("")] : r);
  const sepRow = formatPipeRow(Array.from({ length: maxCols }, (_, col) => alignmentCell(alignments[col] ?? null)));
  return [padRow(grid[0]!), sepRow, ...grid.slice(1).map(padRow)].join("\n");
}

function serializeList(list: Element, state: ConversionState, depth: number, indent: string): string {
  state.rich = true;
  const ordered = list.tagName === "OL";
  const startAttr = Number.parseInt(list.getAttribute("start") ?? "1", 10);
  let counter = Number.isNaN(startAttr) || startAttr < 1 ? 1 : startAttr;
  const lines: string[] = [];

  for (let child = list.firstElementChild; child; child = child.nextElementSibling) {
    if (child.tagName === "UL" || child.tagName === "OL") {
      const nested = serializeList(child, state, depth + 1, `${indent}  `);
      if (nested) lines.push(nested);
      continue;
    }
    if (child.tagName !== "LI") continue;
    const cb = child.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
    const task = cb ? (cb.hasAttribute("checked") || (cb as HTMLInputElement).checked ? "[x] " : "[ ] ") : "";
    const prefix = ordered ? `${counter++}. ${task}` : `- ${task}`;
    const contIndent = " ".repeat(indent.length + prefix.length);
    const nestedLists: string[] = [];
    const body = serializeBlocks(child, state, depth + 1, { indent, nestedLists });

    if (!body.length) lines.push(`${indent}${prefix}`);
    else {
      const firstLines = body[0]!.split("\n");
      lines.push(`${indent}${prefix}${firstLines[0]}`, ...firstLines.slice(1).map((l) => `${contIndent}${l}`));
      for (const blk of body.slice(1)) {
        for (const l of blk.split("\n")) lines.push(l ? `${contIndent}${l}` : "");
      }
    }
    lines.push(...nestedLists);
  }
  return lines.join("\n");
}

function serializeBlocks(
  container: Node,
  state: ConversionState,
  depth: number,
  listItem?: { indent: string; nestedLists: string[] },
): string[] {
  if (depth > MAX_NESTING_DEPTH) return [];
  const blocks: string[] = [];
  let inlineBuffer = "";
  const flushInline = () => {
    const text = collapseInlineSpaces(inlineBuffer);
    inlineBuffer = "";
    if (text) blocks.push(text);
  };

  for (let child = container.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) {
      const text = child.textContent ?? "";
      if (text.trim() || inlineBuffer) inlineBuffer += text.replace(/\u00a0/g, " ").replace(/[\t\r\n]+/g, " ");
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    const tag = el.tagName;
    if (IGNORED_TAGS.has(tag) || isHiddenElement(el)) continue;

    if (/^H[1-6]$/.test(tag) && !listItem) {
      flushInline();
      const text = collapseInlineSpaces(serializeInline(el, state, depth + 1)).replace(/\n+/g, " ");
      if (text) { state.rich = true; blocks.push(`${"#".repeat(Number(tag.slice(1)))} ${text}`); }
    } else if (tag === "HR" && !listItem) {
      flushInline();
      state.rich = true;
      blocks.push("---");
    } else if (tag === "PRE") {
      flushInline();
      const code = extractPreText(el);
      if (code.trim()) { state.rich = true; blocks.push(formatCodeFence(code, extractCodeLanguage(el))); }
    } else if (tag === "BLOCKQUOTE") {
      flushInline();
      const inner = serializeBlocks(el, state, depth + 1);
      if (inner.length) {
        state.rich = true;
        blocks.push(inner.join("\n\n").split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n"));
      }
    } else if (tag === "UL" || tag === "OL") {
      flushInline();
      const listMd = serializeList(el, state, depth + 1, listItem ? `${listItem.indent}  ` : "");
      if (listMd) (listItem ? listItem.nestedLists : blocks).push(listMd);
    } else if (tag === "TABLE" && !listItem) {
      flushInline();
      const tableMd = serializeTable(el, state, depth + 1);
      if (tableMd) blocks.push(tableMd);
    } else if (tag === "P") {
      flushInline();
      if (!listItem) state.paragraphs++;
      const text = collapseInlineSpaces(serializeInline(el, state, depth + 1));
      if (text) blocks.push(text);
    } else if (BLOCK_CONTAINER_TAGS.has(tag) || (!listItem && state.blockAncestors.has(el))) {
      flushInline();
      blocks.push(...serializeBlocks(el, state, depth + 1));
    } else {
      inlineBuffer += serializeInline(el, state, depth + 1);
    }
  }
  flushInline();
  return blocks;
}

export function htmlToMarkdown(rawHtml: string): { readonly markdown: string; readonly rich: boolean } {
  if (!rawHtml || rawHtml.length > MAX_HTML_BYTES || typeof DOMParser === "undefined") return { markdown: "", rich: false };
  const fragment = extractHtmlFragment(rawHtml);
  if (!fragment.trim()) return { markdown: "", rich: false };
  const body = new DOMParser().parseFromString(fragment, "text/html").body;
  if (!body) return { markdown: "", rich: false };

  const blockAncestors = new Set<Element>();
  for (const node of body.querySelectorAll(BLOCK_ELEMENT_SELECTOR)) {
    for (let p = node.parentElement; p && p !== body && !blockAncestors.has(p); p = p.parentElement) blockAncestors.add(p);
  }
  const state: ConversionState = { rich: false, paragraphs: 0, blockAncestors };
  const markdown = serializeBlocks(body, state, 0).join("\n\n").trim();
  return markdown ? { markdown, rich: state.rich || state.paragraphs >= 2 } : { markdown: "", rich: false };
}

export function tsvToMarkdownTable(rawText: string): string | null {
  if (!rawText || !rawText.includes("\t")) return null;
  const lines = normalizeNewlines(rawText).replace(/\n+$/, "").split("\n");
  if (lines.length < 2) return null;

  const rows: string[][] = [];
  let cols = 0;
  for (const line of lines) {
    if (!line.includes("\t")) return null;
    const cells = line.split("\t").map(escapeTableCell);
    if (cols === 0) {
      cols = cells.length;
      if (cols < 2 || cols > MAX_TABLE_COLS) return null;
    } else if (cells.length !== cols) return null;
    rows.push(cells);
    if (rows.length * cols > MAX_TABLE_CELLS) return null;
  }
  if (rows.every((r) => r[0] === "")) return null;
  let nonEmptyCols = 0;
  for (let col = 0; col < cols; col++) if (rows.some((r) => r[col] !== "")) nonEmptyCols++;
  return nonEmptyCols < 2
    ? null
    : [formatPipeRow(rows[0]!), formatPipeRow(Array(cols).fill("---")), ...rows.slice(1).map(formatPipeRow)].join("\n");
}

export function resolveSmartPaste(state: EditorState, data: DataTransfer | null): SmartPasteResult {
  if (!data) return { kind: "default" };
  if (shouldTreatAsImagePaste(data)) return { kind: "image" };
  if (isLiteralPasteContext(state)) return { kind: "default" };
  const html = readClipboardString(data, "text/html");
  if (html) {
    const converted = htmlToMarkdown(html);
    if (converted.rich && converted.markdown) return { kind: "markdown", text: converted.markdown };
  }
  const plainText = readClipboardString(data, "text/plain");
  const table = plainText ? tsvToMarkdownTable(plainText) : null;
  return table ? { kind: "markdown", text: table } : { kind: "default" };
}
