import type { EditorState } from "@codemirror/state";
import { inExcludedContext, rangeInOrdinaryBody } from "./markdown-context";

const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_NESTING_DEPTH = 48;
const MAX_TABLE_COLS = 64;
const MAX_TABLE_CELLS = 2000;
const MAX_COLSPAN = 16;

const IGNORED_TAGS = new Set([
  "HEAD",
  "SCRIPT",
  "STYLE",
  "META",
  "LINK",
  "NOSCRIPT",
  "SVG",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "FORM",
  "TEMPLATE",
  "TITLE",
]);

const BLOCK_CONTAINER_TAGS = new Set([
  "DIV",
  "SECTION",
  "ARTICLE",
  "MAIN",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "NAV",
  "FIGURE",
  "FIGCAPTION",
]);

const BLOCK_ELEMENT_SELECTOR =
  "p,div,h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,hr,section,article,main,header,footer,aside,nav,figure,figcaption";

const SAFE_URL_SCHEME = /^(?:https?:|mailto:)/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export type SmartPasteResult =
  | { readonly kind: "image" }
  | { readonly kind: "markdown"; readonly text: string }
  | { readonly kind: "default" };

export interface HtmlConversionResult {
  readonly markdown: string;
  readonly rich: boolean;
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function readClipboardString(
  data: DataTransfer | null,
  type: string,
): string {
  if (!data || typeof data.getData !== "function") return "";
  try {
    return data.getData(type) ?? "";
  } catch {
    return "";
  }
}

function collectImageFiles(data: DataTransfer): {
  hasImage: boolean;
  names: string[];
} {
  let hasImage = false;
  const names: string[] = [];
  const seen = new Set<string>();
  const recordName = (name: string | undefined) => {
    if (!name) return;
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    names.push(trimmed);
  };

  if (data.items) {
    for (let index = 0; index < data.items.length; index++) {
      const item = data.items[index];
      if (item?.kind === "file" && item.type.startsWith("image/")) {
        hasImage = true;
        if (typeof item.getAsFile === "function") {
          recordName(item.getAsFile()?.name);
        }
      }
    }
  }
  if (data.files) {
    for (const file of [...data.files]) {
      if (file.type.startsWith("image/")) {
        hasImage = true;
        recordName(file.name);
      }
    }
  }
  return { hasImage, names };
}

function visibleTextLength(node: Node): number {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(/\s+/g, "").length;
  }
  if (node.nodeType !== 1) return 0;
  const el = node as Element;
  if (IGNORED_TAGS.has(el.tagName) || isHiddenElement(el)) return 0;
  let total = 0;
  for (const child of [...el.childNodes]) {
    total += visibleTextLength(child);
    if (total > 0) return total;
  }
  return total;
}

function isImageOnlyHtml(html: string): boolean {
  const fragment = extractHtmlFragment(html).trim();
  if (!fragment) return true;
  if (typeof DOMParser === "undefined") return false;
  const parsed = new DOMParser().parseFromString(fragment, "text/html");
  const body = parsed.body;
  if (!body) return false;
  if (body.querySelector("img") === null) return false;
  return visibleTextLength(body) === 0;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function plainTextMatchesImageFiles(
  plainText: string,
  fileNames: readonly string[],
): boolean {
  if (fileNames.length === 0) return false;
  const lines = normalizeNewlines(plainText)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  const lowerNames = new Set(fileNames.map((name) => name.toLowerCase()));
  return lines.every((line) => {
    const clean = line.replace(/^file:\/\//i, "");
    const parts = clean.split(/[\\/]/);
    const rawBase = parts[parts.length - 1] ?? "";
    const decodedBase = safeDecodeURIComponent(rawBase);
    return (
      lowerNames.has(rawBase.toLowerCase()) ||
      lowerNames.has(decodedBase.toLowerCase())
    );
  });
}

/**
 * Distinguishes real image/screenshot/Finder-file pastes from rich-text or
 * spreadsheet copies (Word, Excel, Keynote, WeChat, etc.) that attach a
 * preview PNG alongside text/html and text/plain.
 */
export function shouldTreatAsImagePaste(data: DataTransfer | null): boolean {
  if (!data) return false;
  const { hasImage, names } = collectImageFiles(data);
  if (!hasImage) return false;

  const plainText = readClipboardString(data, "text/plain");
  const html = readClipboardString(data, "text/html");

  if (plainText.trim() === "") {
    return html.trim() === "" || isImageOnlyHtml(html);
  }
  // Finder and desktop file managers place the copied file name(s) in
  // text/plain with no text/html.
  if (html.trim() === "" && plainTextMatchesImageFiles(plainText, names)) {
    return true;
  }
  return false;
}

/**
 * Returns true when any selection range sits inside code, HTML, comments, or
 * YAML frontmatter, where smart HTML/TSV conversion must downgrade to plain
 * text.
 */
export function isLiteralPasteContext(state: EditorState): boolean {
  for (const range of state.selection.ranges) {
    if (range.empty) {
      if (inExcludedContext(state, range.head)) return true;
    } else {
      if (!rangeInOrdinaryBody(state, range.from, range.to)) return true;
    }
  }
  return false;
}

function extractHtmlFragment(raw: string): string {
  const startMarker = "<!--StartFragment-->";
  const endMarker = "<!--EndFragment-->";
  const start = raw.indexOf(startMarker);
  if (start !== -1) {
    const end = raw.indexOf(endMarker, start + startMarker.length);
    if (end !== -1) {
      return raw.slice(start + startMarker.length, end);
    }
  }
  // Strip Windows CF_HTML header lines if markers were absent.
  const htmlStart = raw.search(
    /<(?:!doctype|html|body|p|div|h[1-6]|ul|ol|table|pre|blockquote)\b/i,
  );
  if (htmlStart > 0 && /^Version:\d/i.test(raw)) {
    return raw.slice(htmlStart);
  }
  return raw;
}

function isHiddenElement(el: Element): boolean {
  if (el.hasAttribute("hidden")) return true;
  const style = el.getAttribute("style");
  if (!style) return false;
  return (
    /(?:^|;)\s*display\s*:\s*none\b/i.test(style) ||
    /(?:^|;)\s*visibility\s*:\s*(?:hidden|collapse)\b/i.test(style)
  );
}

interface InlineStyleFlags {
  bold: boolean;
  boldReset: boolean;
  italic: boolean;
  italicReset: boolean;
  strike: boolean;
  strikeReset: boolean;
}

function styleMarks(el: Element): InlineStyleFlags {
  const flags: InlineStyleFlags = {
    bold: false,
    boldReset: false,
    italic: false,
    italicReset: false,
    strike: false,
    strikeReset: false,
  };
  const style = el.getAttribute("style");
  if (!style) return flags;
  for (const decl of style.split(";")) {
    const colon = decl.indexOf(":");
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim().toLowerCase();
    if (prop === "font-weight") {
      if (val === "bold" || val === "bolder") {
        flags.bold = true;
        flags.boldReset = false;
      } else if (val === "normal" || val === "lighter") {
        flags.bold = false;
        flags.boldReset = true;
      } else {
        const numeric = Number.parseInt(val, 10);
        if (!Number.isNaN(numeric)) {
          if (numeric >= 600) {
            flags.bold = true;
            flags.boldReset = false;
          } else if (numeric <= 500) {
            flags.bold = false;
            flags.boldReset = true;
          }
        }
      }
    } else if (prop === "font-style") {
      if (val === "italic" || val === "oblique") {
        flags.italic = true;
        flags.italicReset = false;
      } else if (val === "normal") {
        flags.italic = false;
        flags.italicReset = true;
      }
    } else if (prop === "text-decoration" || prop === "text-decoration-line") {
      if (/\bline-through\b/.test(val)) {
        flags.strike = true;
        flags.strikeReset = false;
      } else if (val === "none") {
        flags.strike = false;
        flags.strikeReset = true;
      }
    }
  }
  return flags;
}

function sanitizeHref(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (SAFE_URL_SCHEME.test(trimmed)) return trimmed;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }
  if (!HAS_SCHEME.test(trimmed)) return trimmed;
  return null;
}

function escapeLinkLabel(label: string): string {
  return label.replace(/([\[\]])/g, "\\$1");
}

function formatInlineCode(text: string): string {
  const cleaned = text.replace(/\u00a0/g, " ");
  let maxRun = 0;
  for (const match of cleaned.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  const needsSpace =
    cleaned.startsWith("`") ||
    cleaned.endsWith("`") ||
    (cleaned.startsWith(" ") && cleaned.endsWith(" ") && cleaned.trim() !== "");
  return needsSpace
    ? `${fence} ${cleaned} ${fence}`
    : `${fence}${cleaned}${fence}`;
}

function formatCodeFence(code: string, language: string): string {
  const normalized = normalizeNewlines(code).replace(/\n$/, "");
  let maxRun = 2;
  for (const match of normalized.matchAll(/`{3,}/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  const info = language.replace(/[^a-zA-Z0-9_+#.-]/g, "");
  return `${fence}${info}\n${normalized}\n${fence}`;
}

function extractCodeLanguage(el: Element): string {
  const candidates = [el, el.querySelector("code")].filter(
    (node): node is Element => node !== null,
  );
  for (const node of candidates) {
    const cls = node.getAttribute("class") ?? "";
    const match = cls.match(/(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+#.-]+)/i);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return "";
}

function extractPreText(node: Node): string {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(/\u00a0/g, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (IGNORED_TAGS.has(el.tagName) || isHiddenElement(el)) return "";
  if (el.tagName === "BR") return "\n";
  let out = "";
  const isLineWrapper = el.tagName === "DIV" || el.tagName === "P";
  for (const child of [...el.childNodes]) {
    out += extractPreText(child);
  }
  if (isLineWrapper && !out.endsWith("\n")) {
    out += "\n";
  }
  return out;
}

function wrapInlineMark(text: string, marker: string): string {
  if (!text.trim()) return text;
  const leading = text.match(/^\s*/)?.[0] ?? "";
  const trailing = text.match(/\s*$/)?.[0] ?? "";
  const core = text.slice(leading.length, text.length - trailing.length);
  return `${leading}${marker}${core}${marker}${trailing}`;
}

function escapeTableCell(text: string): string {
  return text
    .replace(/\r\n?|\n/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\|/g, "\\|");
}

function detectCellAlignment(
  cell: Element,
): "left" | "center" | "right" | null {
  const alignAttr = (cell.getAttribute("align") ?? "").trim().toLowerCase();
  if (alignAttr === "left" || alignAttr === "center" || alignAttr === "right") {
    return alignAttr;
  }
  const style = cell.getAttribute("style") ?? "";
  const match = style.match(
    /(?:^|;)\s*text-align\s*:\s*(left|center|right)\b/i,
  );
  if (match?.[1]) return match[1].toLowerCase() as "left" | "center" | "right";
  return null;
}

function alignmentSeparator(
  align: "left" | "center" | "right" | null,
): string {
  if (align === "left") return ":---";
  if (align === "center") return ":---:";
  if (align === "right") return "---:";
  return "---";
}

interface ConversionState {
  rich: boolean;
  paragraphs: number;
}

function serializeInline(
  node: Node,
  state: ConversionState,
  depth: number,
): string {
  if (depth > MAX_NESTING_DEPTH) return "";
  if (node.nodeType === 3) {
    return (node.textContent ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[\t\r\n]+/g, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName;
  if (IGNORED_TAGS.has(tag) || isHiddenElement(el)) return "";

  if (tag === "BR") return "\n";
  if (tag === "INPUT") return "";

  if (tag === "CODE" || tag === "KBD" || tag === "SAMP" || tag === "TT") {
    const raw = (el.textContent ?? "").replace(/\r\n?|\n/g, " ");
    if (!raw) return "";
    state.rich = true;
    return formatInlineCode(raw);
  }

  const isInlineBlockBoundary = tag === "P" || tag === "DIV";
  let inner = "";
  for (const child of [...el.childNodes]) {
    const part = serializeInline(child, state, depth + 1);
    if (!part) continue;
    if (
      inner !== "" &&
      child.nodeType === 1 &&
      ((child as Element).tagName === "P" ||
        (child as Element).tagName === "DIV") &&
      !/\s$/.test(inner) &&
      !/^\s/.test(part)
    ) {
      inner += " ";
    }
    inner += part;
  }

  if (tag === "A") {
    const href = sanitizeHref(el.getAttribute("href"));
    let label = inner.trim();
    if (!label) {
      const imgAlt = el.querySelector("img")?.getAttribute("alt")?.trim() ?? "";
      label = imgAlt;
    }
    if (href && label) {
      state.rich = true;
      const safeDest = /[\s()]/.test(href)
        ? `<${href.replace(/[<>]/g, encodeURIComponent)}>`
        : href;
      return `[${escapeLinkLabel(label)}](${safeDest})`;
    }
    return inner;
  }

  if (isInlineBlockBoundary) {
    return inner;
  }

  const css = styleMarks(el);
  const isBold =
    ((tag === "STRONG" || tag === "B") && !css.boldReset) || css.bold;
  const isItalic =
    ((tag === "EM" ||
      tag === "I" ||
      tag === "CITE" ||
      tag === "DFN" ||
      tag === "VAR") &&
      !css.italicReset) ||
    css.italic;
  const isStrike =
    ((tag === "DEL" || tag === "S" || tag === "STRIKE") && !css.strikeReset) ||
    css.strike;

  let result = inner;
  if (result.trim() !== "") {
    if (isStrike) {
      state.rich = true;
      result = wrapInlineMark(result, "~~");
    }
    if (isItalic) {
      state.rich = true;
      result = wrapInlineMark(result, "*");
    }
    if (isBold) {
      state.rich = true;
      result = wrapInlineMark(result, "**");
    }
  }
  return result;
}

function collapseInlineSpaces(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n")
    .trim();
}

function serializeTable(
  table: Element,
  state: ConversionState,
  depth: number,
): string {
  const rowElements: Element[] = [];
  const collectRows = (parent: Element) => {
    for (const child of [...parent.children]) {
      if (child.tagName === "TR") {
        rowElements.push(child);
      } else if (
        child.tagName === "THEAD" ||
        child.tagName === "TBODY" ||
        child.tagName === "TFOOT"
      ) {
        collectRows(child);
      }
    }
  };
  collectRows(table);
  if (rowElements.length === 0) return "";

  const grid: string[][] = [];
  const alignments: Array<"left" | "center" | "right" | null> = [];
  let maxCols = 0;
  let totalCells = 0;
  let hasHeaderCell = false;

  for (const tr of rowElements) {
    const cells: string[] = [];
    for (const cell of [...tr.children]) {
      if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
      if (cell.tagName === "TH") hasHeaderCell = true;
      const spanRaw = Number.parseInt(cell.getAttribute("colspan") ?? "1", 10);
      const span = Math.min(
        MAX_COLSPAN,
        Number.isNaN(spanRaw) || spanRaw < 1 ? 1 : spanRaw,
      );
      const content = escapeTableCell(serializeInline(cell, state, depth + 1));
      const align = detectCellAlignment(cell);
      for (let i = 0; i < span; i++) {
        if (cells.length >= MAX_TABLE_COLS) break;
        const colIdx = cells.length;
        if (alignments[colIdx] === undefined) alignments[colIdx] = align;
        cells.push(i === 0 ? content : "");
        totalCells++;
      }
    }
    if (cells.length > 0) {
      if (cells.length > maxCols) maxCols = cells.length;
      grid.push(cells);
    }
    if (totalCells > MAX_TABLE_CELLS) break;
  }

  if (grid.length === 0 || maxCols === 0) return "";

  // Copying a single spreadsheet cell produces a 1x1 <td> table; return plain
  // cell content instead of an unwanted 1x1 header table.
  if (grid.length === 1 && maxCols === 1 && !hasHeaderCell) {
    return grid[0]![0] ?? "";
  }

  state.rich = true;

  const padRow = (row: string[]) => {
    const padded = [...row];
    while (padded.length < maxCols) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };

  const sepCells: string[] = [];
  for (let col = 0; col < maxCols; col++) {
    sepCells.push(alignmentSeparator(alignments[col] ?? null));
  }

  const lines = [padRow(grid[0]!), `| ${sepCells.join(" | ")} |`];
  for (let i = 1; i < grid.length; i++) {
    lines.push(padRow(grid[i]!));
  }
  return lines.join("\n");
}

function serializeList(
  list: Element,
  state: ConversionState,
  depth: number,
  indent: string,
): string {
  state.rich = true;
  const ordered = list.tagName === "OL";
  const startAttr = Number.parseInt(list.getAttribute("start") ?? "1", 10);
  let counter = Number.isNaN(startAttr) || startAttr < 1 ? 1 : startAttr;

  const lines: string[] = [];
  for (const child of [...list.children]) {
    if (child.tagName === "UL" || child.tagName === "OL") {
      const nested = serializeList(child, state, depth + 1, `${indent}  `);
      if (nested) lines.push(nested);
      continue;
    }
    if (child.tagName !== "LI") continue;

    let taskPrefix = "";
    const checkbox = child.querySelector(
      ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]',
    );
    if (checkbox) {
      const checked =
        checkbox.hasAttribute("checked") ||
        (checkbox as HTMLInputElement).checked === true;
      taskPrefix = checked ? "[x] " : "[ ] ";
    }

    const prefix = ordered ? `${counter++}. ${taskPrefix}` : `- ${taskPrefix}`;
    const continuationIndent = " ".repeat(indent.length + prefix.length);
    const bodyBlocks: string[] = [];
    const nestedLists: string[] = [];
    let inlineAcc = "";

    const flushInline = () => {
      const text = collapseInlineSpaces(inlineAcc);
      inlineAcc = "";
      if (text) bodyBlocks.push(text);
    };

    for (const liChild of [...child.childNodes]) {
      if (liChild.nodeType === 1) {
        const el = liChild as Element;
        if (IGNORED_TAGS.has(el.tagName) || isHiddenElement(el)) continue;
        if (el.tagName === "UL" || el.tagName === "OL") {
          flushInline();
          const nested = serializeList(el, state, depth + 1, `${indent}  `);
          if (nested) nestedLists.push(nested);
          continue;
        }
        if (el.tagName === "PRE") {
          flushInline();
          const code = extractPreText(el);
          if (code.trim() !== "") {
            bodyBlocks.push(formatCodeFence(code, extractCodeLanguage(el)));
          }
          continue;
        }
        if (el.tagName === "BLOCKQUOTE") {
          flushInline();
          const innerBlocks = serializeBlocks(el, state, depth + 1);
          if (innerBlocks.length > 0) {
            bodyBlocks.push(
              innerBlocks
                .join("\n\n")
                .split("\n")
                .map((line) => (line ? `> ${line}` : ">"))
                .join("\n"),
            );
          }
          continue;
        }
        if (el.tagName === "P" || el.tagName === "DIV") {
          flushInline();
          const subBlocks = serializeBlocks(el, state, depth + 1);
          for (const sub of subBlocks) {
            if (sub) bodyBlocks.push(sub);
          }
          continue;
        }
      }
      inlineAcc += serializeInline(liChild, state, depth + 1);
    }
    flushInline();

    if (bodyBlocks.length === 0) {
      lines.push(`${indent}${prefix}`);
    } else {
      const firstBlockLines = bodyBlocks[0]!.split("\n");
      lines.push(`${indent}${prefix}${firstBlockLines[0]}`);
      for (let i = 1; i < firstBlockLines.length; i++) {
        lines.push(`${continuationIndent}${firstBlockLines[i]}`);
      }
      for (let b = 1; b < bodyBlocks.length; b++) {
        for (const blockLine of bodyBlocks[b]!.split("\n")) {
          lines.push(blockLine ? `${continuationIndent}${blockLine}` : "");
        }
      }
    }
    for (const nested of nestedLists) {
      lines.push(nested);
    }
  }
  return lines.join("\n");
}

function hasBlockDescendant(el: Element): boolean {
  return el.querySelector(BLOCK_ELEMENT_SELECTOR) !== null;
}

function serializeBlocks(
  container: Node,
  state: ConversionState,
  depth: number,
): string[] {
  if (depth > MAX_NESTING_DEPTH) return [];
  const blocks: string[] = [];
  let inlineBuffer = "";

  const flushInline = () => {
    const text = collapseInlineSpaces(inlineBuffer);
    inlineBuffer = "";
    if (text) blocks.push(text);
  };

  for (const child of [...container.childNodes]) {
    if (child.nodeType === 3) {
      const text = child.textContent ?? "";
      if (text.trim() !== "" || inlineBuffer !== "") {
        inlineBuffer += text
          .replace(/\u00a0/g, " ")
          .replace(/[\t\r\n]+/g, " ");
      }
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    const tag = el.tagName;
    if (IGNORED_TAGS.has(tag) || isHiddenElement(el)) continue;

    if (/^H[1-6]$/.test(tag)) {
      flushInline();
      const level = Number.parseInt(tag.slice(1), 10);
      const headingText = collapseInlineSpaces(
        serializeInline(el, state, depth + 1),
      ).replace(/\n+/g, " ");
      if (headingText) {
        state.rich = true;
        blocks.push(`${"#".repeat(level)} ${headingText}`);
      }
      continue;
    }

    if (tag === "HR") {
      flushInline();
      state.rich = true;
      blocks.push("---");
      continue;
    }

    if (tag === "PRE") {
      flushInline();
      const code = extractPreText(el);
      if (code.trim() !== "") {
        state.rich = true;
        blocks.push(formatCodeFence(code, extractCodeLanguage(el)));
      }
      continue;
    }

    if (tag === "BLOCKQUOTE") {
      flushInline();
      const innerBlocks = serializeBlocks(el, state, depth + 1);
      if (innerBlocks.length > 0) {
        state.rich = true;
        const quoted = innerBlocks
          .join("\n\n")
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n");
        blocks.push(quoted);
      }
      continue;
    }

    if (tag === "UL" || tag === "OL") {
      flushInline();
      const listMd = serializeList(el, state, depth + 1, "");
      if (listMd) blocks.push(listMd);
      continue;
    }

    if (tag === "TABLE") {
      flushInline();
      const tableMd = serializeTable(el, state, depth + 1);
      if (tableMd) blocks.push(tableMd);
      continue;
    }

    if (tag === "P") {
      flushInline();
      state.paragraphs++;
      const text = collapseInlineSpaces(serializeInline(el, state, depth + 1));
      if (text) blocks.push(text);
      continue;
    }

    if (BLOCK_CONTAINER_TAGS.has(tag) || hasBlockDescendant(el)) {
      // Google Docs wraps copied documents in `<b style="font-weight:normal;">`
      // around block elements; unwrap block-containing inline wrappers rather
      // than flattening them into one bold paragraph.
      flushInline();
      blocks.push(...serializeBlocks(el, state, depth + 1));
      continue;
    }

    inlineBuffer += serializeInline(el, state, depth + 1);
  }

  flushInline();
  return blocks;
}

/**
 * Converts clipboard HTML to clean Markdown. Only marks `rich: true` when
 * semantic structures or inline formatting are present (or >= 2 paragraphs),
 * so plain wrapper HTML (such as code editors copying styled plain text)
 * falls back to text/plain untouched.
 */
export function htmlToMarkdown(rawHtml: string): HtmlConversionResult {
  if (!rawHtml || rawHtml.length > MAX_HTML_BYTES) {
    return { markdown: "", rich: false };
  }
  if (typeof DOMParser === "undefined") {
    return { markdown: "", rich: false };
  }
  const fragment = extractHtmlFragment(rawHtml);
  if (!fragment.trim()) return { markdown: "", rich: false };

  const doc = new DOMParser().parseFromString(fragment, "text/html");
  if (!doc.body) return { markdown: "", rich: false };

  const state: ConversionState = { rich: false, paragraphs: 0 };
  const blocks = serializeBlocks(doc.body, state, 0);
  if (state.paragraphs >= 2) {
    state.rich = true;
  }
  const markdown = blocks.join("\n\n").trim();
  if (!markdown) return { markdown: "", rich: false };
  return { markdown, rich: state.rich };
}

/**
 * Converts tab-separated spreadsheet rows into a GFM pipe table when there are
 * at least 2 rows, every row has the same column count (>= 2), and the text is
 * not merely tab-indented code/prose (all-empty first column).
 */
export function tsvToMarkdownTable(rawText: string): string | null {
  if (!rawText || !rawText.includes("\t")) return null;
  const lines = normalizeNewlines(rawText).replace(/\n+$/, "").split("\n");
  if (lines.length < 2) return null;

  const rows: string[][] = [];
  let cols = 0;
  let totalCells = 0;

  for (const line of lines) {
    if (!line.includes("\t")) return null;
    const cells = line.split("\t").map((cell) => escapeTableCell(cell));
    if (cols === 0) {
      cols = cells.length;
      if (cols < 2 || cols > MAX_TABLE_COLS) return null;
    } else if (cells.length !== cols) {
      return null;
    }
    totalCells += cols;
    if (totalCells > MAX_TABLE_CELLS) return null;
    rows.push(cells);
  }

  // Leading-tab indented code (`\tx := 1\n\ty := 2`) has an empty first column
  // on every line; do not turn code into a table.
  if (rows.every((row) => row[0] === "")) return null;

  let nonEmptyColumns = 0;
  for (let col = 0; col < cols; col++) {
    if (rows.some((row) => row[col] !== "")) nonEmptyColumns++;
  }
  if (nonEmptyColumns < 2) return null;

  const header = `| ${rows[0]!.join(" | ")} |`;
  const separator = `| ${Array(cols).fill("---").join(" | ")} |`;
  const body = rows.slice(1).map((row) => `| ${row.join(" | ")} |`);
  return [header, separator, ...body].join("\n");
}

/**
 * Resolves a DOM paste event inside CodeMirror:
 * 1. Real images / screenshots / Finder image files -> `image`
 * 2. Code / HTML / Frontmatter literal context -> `default` (raw plain text)
 * 3. Rich HTML -> clean Markdown
 * 4. Uniform TSV -> GFM pipe table
 * 5. Everything else -> `default`
 */
export function resolveSmartPaste(
  state: EditorState,
  data: DataTransfer | null,
): SmartPasteResult {
  if (!data) return { kind: "default" };
  if (shouldTreatAsImagePaste(data)) {
    return { kind: "image" };
  }
  if (isLiteralPasteContext(state)) {
    return { kind: "default" };
  }

  const html = readClipboardString(data, "text/html");
  if (html) {
    const converted = htmlToMarkdown(html);
    if (converted.rich && converted.markdown) {
      return { kind: "markdown", text: converted.markdown };
    }
  }

  const plainText = readClipboardString(data, "text/plain");
  if (plainText) {
    const table = tsvToMarkdownTable(plainText);
    if (table) {
      return { kind: "markdown", text: table };
    }
  }

  return { kind: "default" };
}
