import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { cachedFrontmatterLines, frontmatterEnd } from "./markdown-context";

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** The subset of a Lezer syntax node that heading extraction needs. */
interface HeadingNode {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly firstChild: HeadingNode | null;
  readonly nextSibling: HeadingNode | null;
}

/** One Markdown heading in document order. */
export interface DocumentHeading {
  level: HeadingLevel;
  /** Heading text without the ATX/Setext markers or container prefixes. */
  text: string;
  /** Start of the heading line; jumping to a heading puts the caret here. */
  position: number;
  line: number;
}

export interface HeadingExtraction {
  headings: DocumentHeading[];
  /**
   * False when parsing hit the time budget before reaching the end of the
   * document, so headings near the end may still be missing.
   */
  complete: boolean;
}

const HEADING_NODE = /^(?:ATXHeading|SetextHeading)([1-6])$/;
const SYNTAX_TREE_TIMEOUT_MS = 250;
const BUDGET_CHAR_INTERVAL = 16_384;
const BLOCK_MATH_LOOKAHEAD_CHARS = 20_000;

const HTML_TYPE1_OPEN = /^<(?:script|pre|style|textarea)(?:[ \t>]|$)/i;
const HTML_TYPE1_CLOSE = /<\/(?:script|pre|style|textarea)>/i;
const HTML_TYPE4_OPEN = /^<![A-Z]/;
const HTML_TYPE6_OPEN =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t]|\/?>|$)/i;
const TABLE_DELIMITER_ROW =
  /^\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/;

type Container =
  | { readonly kind: "quote" }
  | {
      readonly kind: "list";
      readonly listKind: "bullet" | "ordered";
      readonly contentCol: number;
    };

interface FenceState {
  readonly char: string;
  readonly length: number;
  readonly containerDepth: number;
}

interface HtmlBlockState {
  readonly kind: "end-pattern" | "blank-line";
  readonly endPattern?: RegExp;
  readonly containerDepth: number;
}

interface ParagraphState {
  readonly containerDepth: number;
  readonly firstLine: number;
  readonly firstFrom: number;
  readonly lines: string[];
  totalChars: number;
}

interface LinkRefCandidate {
  stage: "await-label" | "await-url";
  readonly containerDepth: number;
  labelChars: number;
}

interface ScanBudget {
  readonly deadline: number;
  charsProcessed: number;
}

type BlankStatus = "blank" | "non-blank" | "unknown";

type PendingWork =
  | {
      readonly kind: "block-math";
      readonly openLine: number;
      readonly openFrom: number;
      readonly limitOffset: number;
      probeLine: number;
    }
  | {
      readonly kind: "setext-join";
      readonly level: HeadingLevel;
      readonly firstFrom: number;
      readonly firstLine: number;
      readonly lines: readonly string[];
      nextIdx: number;
      readonly parts: string[];
    }
  | {
      readonly kind: "long-atx";
      readonly lineNumber: number;
      readonly lineFrom: number;
      readonly level: HeadingLevel;
      phase: "skip-leading" | "trim-hash" | "trim-pre-hash" | "copy";
      start: number;
      end: number;
      hashEnd: number;
      cursor: number;
      readonly chunks: string[];
    }
  | {
      readonly kind: "long-para";
      readonly lineNumber: number;
      readonly lineFrom: number;
      readonly sliceEnd: number;
      readonly newParagraph: boolean;
      cursor: number;
      readonly chunks: string[];
    }
  | {
      readonly kind: "long-line-scan";
      readonly lineNumber: number;
      readonly lineFrom: number;
      phase: "lead-indent" | "trim-end";
      baseIdx: number;
      baseCol: number;
      scanIdx: number;
      scanCol: number;
      trimEnd: number;
      readonly matchedDepth: number;
      readonly openedNewContainer: boolean;
      readonly lazyContinueCandidate: boolean;
      readonly activeContainers: readonly Container[];
    }
  | {
      readonly kind: "long-blank-check";
      readonly lineNumber: number;
      cursor: number;
      readonly closeHtmlOnBlank: boolean;
    }
  | {
      readonly kind: "long-fence-close";
      readonly lineNumber: number;
      readonly fenceChar: string;
      readonly fenceLength: number;
      readonly startIdx: number;
      cursor: number;
      trimEnd: number;
      phase: "trim-end" | "check-char";
    }
  | {
      readonly kind: "long-html-end";
      readonly lineNumber: number;
      readonly endPattern: RegExp;
      cursor: number;
    }
  | {
      readonly kind: "long-fence-open";
      readonly lineNumber: number;
      readonly lineFrom: number;
      readonly contentStart: number;
      readonly trimEnd: number;
      readonly fenceCode: number;
      readonly openedNewContainer: boolean;
      readonly fromLazy: boolean;
      readonly activeContainers: readonly Container[];
      phase: "count-fence" | "check-info";
      cursor: number;
      fenceLength: number;
    }
  | {
      readonly kind: "long-rule-check";
      readonly lineNumber: number;
      readonly lineFrom: number;
      readonly contentStart: number;
      readonly trimEnd: number;
      readonly markerCode: number;
      readonly canSetext: boolean;
      readonly openedNewContainer: boolean;
      readonly fromLazy: boolean;
      readonly activeContainers: readonly Container[];
      cursor: number;
      allSame: boolean;
      thematicValid: boolean;
      markerCount: number;
    }
  | {
      readonly kind: "long-link-ref";
      readonly lineNumber: number;
      readonly lineFrom: number;
      readonly contentStart: number;
      readonly trimEnd: number;
      readonly openedNewContainer: boolean;
      readonly allowAwaitUrlOnEmpty: boolean;
      phase: "before-url" | "url-angle" | "url-bare" | "after-url" | "title" | "after-title";
      cursor: number;
      urlStart: number;
      parenDepth: number;
      escaped: boolean;
      titleCloser: number;
      wsBeforeTitle: boolean;
    }
  | {
      readonly kind: "long-html7";
      readonly lineNumber: number;
      readonly lineFrom: number;
      readonly contentStart: number;
      readonly trimEnd: number;
      readonly openedNewContainer: boolean;
      phase: "scan";
      cursor: number;
      state:
        | "tag-name"
        | "close-ws"
        | "attr-ws"
        | "attr-name"
        | "after-name-ws"
        | "after-eq-ws"
        | "val-quote"
        | "val-bare";
      isClose: boolean;
      sawWs: boolean;
      quoteCode: number;
    }
  | {
      readonly kind: "long-table-check";
      readonly lineNumber: number;
      readonly lineFrom: number;
      readonly contentStart: number;
      readonly trimEnd: number;
      readonly openedNewContainer: boolean;
      readonly fromLazy: boolean;
      readonly activeContainers: readonly Container[];
      phase: "header" | "delim";
      cursor: number;
      hasPipe: boolean;
      headerCells: number;
      firstCell: boolean;
      inCell: boolean;
      esc: boolean;
      delimStart: number;
      delimEnd: number;
      delimCells: number;
      delimHasPipe: boolean;
      delimValid: boolean;
      delimState: "start" | "cell-ws1" | "cell-colon1" | "cell-dash" | "cell-colon2" | "cell-ws2";
      delimHasDash: boolean;
    };

interface ResumableScanState {
  nextLine: number;
  containers: Container[];
  fence: FenceState | null;
  htmlBlock: HtmlBlockState | null;
  blockMathEndLine: number;
  paragraph: ParagraphState | null;
  linkRefCandidate: LinkRefCandidate | null;
  linkRefPendingTitle: boolean;
  pending: PendingWork | null;
  headings: DocumentHeading[];
}

type HeadingCacheEntry =
  | {
      readonly complete: true;
      readonly source: "tree" | "scan";
      readonly headings: readonly DocumentHeading[];
    }
  | { readonly complete: false; readonly scan: ResumableScanState };

const headingCache = new WeakMap<Text, HeadingCacheEntry>();

function isSpaceOrTab(code: number): boolean {
  return code === 32 || code === 9;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function chargeBudget(budget: ScanBudget, chars: number): boolean {
  budget.charsProcessed += chars;
  if (budget.charsProcessed >= BUDGET_CHAR_INTERVAL) {
    budget.charsProcessed = 0;
    return performance.now() >= budget.deadline;
  }
  return false;
}

function trimSpacesTabs(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isSpaceOrTab(text.charCodeAt(start))) start += 1;
  while (end > start && isSpaceOrTab(text.charCodeAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

/** O(1) check whether `raw[contentStart..trimEnd]` begins with a valid ATX `#` prefix. */
function parseAtxPrefix(
  raw: string,
  contentStart: number,
  trimEnd: number,
): { level: HeadingLevel; bodyStart: number } | null {
  if (contentStart >= trimEnd || raw.charCodeAt(contentStart) !== 35 /* '#' */) {
    return null;
  }
  let hashes = 0;
  let pos = contentStart;
  while (pos < trimEnd && raw.charCodeAt(pos) === 35 && hashes <= 6) {
    hashes += 1;
    pos += 1;
  }
  if (hashes < 1 || hashes > 6) return null;
  if (pos < trimEnd && !isSpaceOrTab(raw.charCodeAt(pos))) return null;
  return { level: hashes as HeadingLevel, bodyStart: pos };
}

/**
 * Linear-time CommonMark ATX heading boundary parser (no backtracking regex,
 * preserves U+2028/U+2029 inside headings). For short lines (< BUDGET_CHAR_INTERVAL).
 */
function parseAtxBounds(
  raw: string,
  contentStart: number,
  trimEnd: number,
): { level: HeadingLevel; start: number; end: number } | null {
  const prefix = parseAtxPrefix(raw, contentStart, trimEnd);
  if (prefix === null) return null;

  let start = prefix.bodyStart;
  let end = trimEnd;
  while (start < end && isSpaceOrTab(raw.charCodeAt(start))) start += 1;
  while (end > start && isSpaceOrTab(raw.charCodeAt(end - 1))) end -= 1;

  // Optional closing '#' sequence must be preceded by space/tab or be the entire body.
  let hashEnd = end;
  while (hashEnd > start && raw.charCodeAt(hashEnd - 1) === 35 /* '#' */) {
    hashEnd -= 1;
  }
  if (hashEnd < end) {
    if (hashEnd === start) {
      end = start;
    } else if (isSpaceOrTab(raw.charCodeAt(hashEnd - 1))) {
      end = hashEnd;
      while (end > start && isSpaceOrTab(raw.charCodeAt(end - 1))) end -= 1;
    }
  }

  return { level: prefix.level, start, end };
}

function isThematicBreakRange(
  raw: string,
  start: number,
  end: number,
): boolean {
  if (start >= end) return false;
  const marker = raw.charCodeAt(start);
  if (marker !== 42 /* '*' */ && marker !== 45 /* '-' */ && marker !== 95 /* '_' */) {
    return false;
  }
  let count = 0;
  for (let i = start; i < end; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch === marker) {
      count += 1;
    } else if (!isSpaceOrTab(ch)) {
      return false;
    }
  }
  return count >= 3;
}

function parseSetextUnderlineRange(
  raw: string,
  start: number,
  end: number,
): HeadingLevel | null {
  if (start >= end) return null;
  const marker = raw.charCodeAt(start);
  if (marker !== 61 /* '=' */ && marker !== 45 /* '-' */) return null;
  for (let i = start + 1; i < end; i += 1) {
    if (raw.charCodeAt(i) !== marker) return null;
  }
  return marker === 61 ? 1 : 2;
}

function parseFenceOpenRange(
  raw: string,
  start: number,
  end: number,
): { char: string; length: number } | null {
  if (start >= end) return null;
  const ch = raw.charCodeAt(start);
  if (ch !== 96 /* '`' */ && ch !== 126 /* '~' */) return null;
  let pos = start;
  while (pos < end && raw.charCodeAt(pos) === ch) pos += 1;
  const length = pos - start;
  if (length < 3) return null;
  if (ch === 96) {
    for (let i = pos; i < end; i += 1) {
      if (raw.charCodeAt(i) === 96) return null;
    }
  }
  return { char: ch === 96 ? "`" : "~", length };
}

/**
 * Linear-time matcher for Lezer's HTML Block Type 7 (a single complete open
 * tag without self-closing `/>` or a closing tag alone on the line).
 */
function isHtmlType7Range(raw: string, start: number, end: number): boolean {
  if (start + 3 > end || raw.charCodeAt(start) !== 60 /* '<' */) return false;
  let pos = start + 1;
  const isClose = raw.charCodeAt(pos) === 47 /* '/' */;
  if (isClose) pos += 1;

  if (pos >= end || !isAsciiLetter(raw.charCodeAt(pos))) return false;
  pos += 1;
  while (pos < end) {
    const ch = raw.charCodeAt(pos);
    if (isAsciiLetter(ch) || isAsciiDigit(ch) || ch === 45 /* '-' */ || ch === 95 /* '_' */) {
      pos += 1;
    } else {
      break;
    }
  }

  if (isClose) {
    while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
    return pos === end - 1 && raw.charCodeAt(pos) === 62 /* '>' */;
  }

  for (;;) {
    const wsStart = pos;
    while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
    if (pos === end - 1 && raw.charCodeAt(pos) === 62 /* '>' */) {
      return true;
    }
    if (pos === wsStart || pos >= end) return false;

    const first = raw.charCodeAt(pos);
    if (!isAsciiLetter(first) && first !== 58 /* ':' */ && first !== 95 /* '_' */) {
      return false;
    }
    pos += 1;
    while (pos < end) {
      const ch = raw.charCodeAt(pos);
      if (
        isAsciiLetter(ch) ||
        isAsciiDigit(ch) ||
        ch === 95 /* '_' */ ||
        ch === 45 /* '-' */ ||
        ch === 46 /* '.' */
      ) {
        pos += 1;
      } else {
        break;
      }
    }

    const afterName = pos;
    while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
    if (pos < end && raw.charCodeAt(pos) === 61 /* '=' */) {
      pos += 1;
      while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
      if (pos >= end) return false;
      const quote = raw.charCodeAt(pos);
      if (quote === 39 /* '\'' */ || quote === 34 /* '"' */) {
        pos += 1;
        while (pos < end && raw.charCodeAt(pos) !== quote) pos += 1;
        if (pos >= end) return false;
        pos += 1;
      } else {
        const valStart = pos;
        while (pos < end) {
          const ch = raw.charCodeAt(pos);
          if (
            isSpaceOrTab(ch) ||
            ch === 34 ||
            ch === 39 ||
            ch === 61 ||
            ch === 60 ||
            ch === 62 ||
            ch === 96
          ) {
            break;
          }
          pos += 1;
        }
        if (pos === valStart) return false;
      }
    } else {
      pos = afterName;
    }
  }
}

interface HtmlOpenMatch {
  readonly kind: "end-pattern" | "blank-line";
  readonly endPattern?: RegExp;
}

/**
 * Matches CommonMark / Lezer HTML Block Types 1-6 in O(1) using only the first
 * 24 characters. Type 7 is handled separately so long lines can be chunked.
 */
function matchHtmlBlockTypes1to6(
  raw: string,
  start: number,
  end: number,
): HtmlOpenMatch | null {
  if (start >= end || raw.charCodeAt(start) !== 60 /* '<' */) return null;
  const head = raw.slice(start, Math.min(end, start + 24));
  if (HTML_TYPE1_OPEN.test(head)) {
    return { kind: "end-pattern", endPattern: HTML_TYPE1_CLOSE };
  }
  if (head.startsWith("<!--")) {
    return { kind: "end-pattern", endPattern: /-->/ };
  }
  if (head.startsWith("<?")) {
    return { kind: "end-pattern", endPattern: /\?>/ };
  }
  if (HTML_TYPE4_OPEN.test(head)) {
    return { kind: "end-pattern", endPattern: />/ };
  }
  if (head.startsWith("<![CDATA[")) {
    return { kind: "end-pattern", endPattern: /\]\]>/ };
  }
  if (HTML_TYPE6_OPEN.test(head)) {
    return { kind: "blank-line" };
  }
  return null;
}

/** Parses `[label]:` prefix (max 1000 chars, O(1) bounded). */
function parseLinkRefLabelPrefix(
  raw: string,
  start: number,
  end: number,
):
  | { readonly kind: "closed"; readonly afterColon: number }
  | { readonly kind: "open"; readonly labelChars: number }
  | null {
  if (start >= end || raw.charCodeAt(start) !== 91 /* '[' */) return null;
  let pos = start + 1;
  const labelLimit = Math.min(end, pos + 1000);
  let hasNonWs = false;
  let escaped = false;
  while (pos < labelLimit) {
    const ch = raw.charCodeAt(pos);
    if (escaped) {
      escaped = false;
    } else if (ch === 93 /* ']' */) {
      if (!hasNonWs) return null;
      pos += 1;
      if (pos >= end || raw.charCodeAt(pos) !== 58 /* ':' */) return null;
      return { kind: "closed", afterColon: pos + 1 };
    } else {
      if (!isSpaceOrTab(ch)) hasNonWs = true;
      if (ch === 91 /* '[' */) return null;
      if (ch === 92 /* '\\' */) escaped = true;
    }
    pos += 1;
  }
  if (pos === end && end - (start + 1) <= 1000) {
    return { kind: "open", labelChars: end - (start + 1) };
  }
  return null;
}

/** Matches a standalone quoted/parenthesized link title on a line (`"..."`, `'...'`, `(...)`). */
function isStandaloneLinkTitle(raw: string, start: number, end: number): boolean {
  if (start >= end) return false;
  const opener = raw.charCodeAt(start);
  if (opener !== 34 /* '"' */ && opener !== 39 /* '\'' */ && opener !== 40 /* '(' */) {
    return false;
  }
  const closer = opener === 40 ? 41 : opener;
  let pos = start + 1;
  let escaped = false;
  while (pos < end) {
    const ch = raw.charCodeAt(pos);
    if (escaped) {
      escaped = false;
    } else if (ch === closer) {
      pos += 1;
      while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
      return pos >= end;
    } else if (ch === 92 /* '\\' */) {
      escaped = true;
    }
    pos += 1;
  }
  return false;
}

/**
 * Matches destination URL + optional title starting at `start` (for short lines
 * `< BUDGET_CHAR_INTERVAL`). Returns `"no-title"`, `"with-title"`, or `null`.
 */
function parseLinkRefDestinationAndTitle(
  raw: string,
  start: number,
  end: number,
): "no-title" | "with-title" | null {
  let pos = start;
  while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
  if (pos >= end) return null;

  if (raw.charCodeAt(pos) === 60 /* '<' */) {
    pos += 1;
    let urlEsc = false;
    let closed = false;
    while (pos < end) {
      const ch = raw.charCodeAt(pos);
      if (ch === 62 /* '>' */ && !urlEsc) {
        closed = true;
        pos += 1;
        break;
      }
      if (ch === 60 /* '<' */ && !urlEsc) return null;
      urlEsc = !urlEsc && ch === 92;
      pos += 1;
    }
    if (!closed) return null;
  } else {
    const urlStart = pos;
    let depth = 0;
    let urlEsc = false;
    while (pos < end) {
      const ch = raw.charCodeAt(pos);
      if (isSpaceOrTab(ch)) break;
      if (urlEsc) {
        urlEsc = false;
      } else if (ch === 40 /* '(' */) {
        depth += 1;
      } else if (ch === 41 /* ')' */) {
        if (depth === 0) return null;
        depth -= 1;
      } else if (ch === 92 /* '\\' */) {
        urlEsc = true;
      }
      pos += 1;
    }
    if (pos === urlStart || depth !== 0) return null;
  }

  const wsStart = pos;
  while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
  if (pos >= end) return "no-title";
  if (pos === wsStart) return null;

  return isStandaloneLinkTitle(raw, pos, end) ? "with-title" : null;
}

function hasUnescapedPipe(raw: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch === 124 /* '|' */) return true;
    if (ch === 92 /* '\\' */) i += 1;
  }
  return false;
}

/** Exact cell-count port of Lezer's `parseRow` (without building syntax nodes). */
function countTableRowCells(raw: string, start: number, end: number): number {
  let count = 0;
  let first = true;
  let cellStart = -1;
  let esc = false;
  for (let i = start; i < end; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch === 124 /* '|' */ && !esc) {
      if (!first || cellStart > -1) count += 1;
      first = false;
      cellStart = -1;
    } else if (esc || !isSpaceOrTab(ch)) {
      if (cellStart < 0) cellStart = i;
    }
    esc = !esc && ch === 92 /* '\\' */;
  }
  if (cellStart > -1) count += 1;
  return count;
}

/**
 * Consumes up to `maxCols` columns of spaces/tabs starting from `(index, col,
 * virtualSpaces)`. If a tab overshoots `maxCols`, consumes the tab character
 * and returns the leftover columns in `virtualSpaces` (CommonMark §2.2).
 */
function advanceColumns(
  raw: string,
  index: number,
  col: number,
  virtualSpaces: number,
  maxCols: number,
): { index: number; col: number; virtualSpaces: number; consumed: number } {
  let i = index;
  let c = col;
  let v = virtualSpaces;
  let consumed = 0;

  if (v > 0) {
    const use = Math.min(v, maxCols);
    c += use;
    v -= use;
    consumed += use;
  }

  while (i < raw.length && consumed < maxCols) {
    const ch = raw.charCodeAt(i);
    if (ch === 32) {
      c += 1;
      i += 1;
      consumed += 1;
    } else if (ch === 9) {
      const tabWidth = 4 - (c % 4);
      const need = maxCols - consumed;
      i += 1;
      if (tabWidth <= need) {
        c += tabWidth;
        consumed += tabWidth;
      } else {
        c += need;
        consumed += need;
        v = tabWidth - need;
        break;
      }
    } else {
      break;
    }
  }
  return { index: i, col: c, virtualSpaces: v, consumed };
}

function measureLeadingIndent(
  raw: string,
  index: number,
  col: number,
  virtualSpaces = 0,
): { index: number; col: number; indent: number } {
  let i = index;
  let c = col + virtualSpaces;
  const startCol = col;
  while (i < raw.length) {
    const ch = raw.charCodeAt(i);
    if (ch === 32) {
      c += 1;
      i += 1;
    } else if (ch === 9) {
      c += 4 - (c % 4);
      i += 1;
    } else {
      break;
    }
  }
  return { index: i, col: c, indent: c - startCol };
}

/**
 * Measures at most `maxChars` spaces/tabs from `(index, col, virtualSpaces)`,
 * allowing callers to check `indent <= 3` in O(1) even on lines with 100k spaces.
 */
function measureIndentBounded(
  raw: string,
  index: number,
  col: number,
  maxChars: number,
  virtualSpaces = 0,
): { index: number; col: number; indent: number; done: boolean } {
  let i = index;
  let c = col + virtualSpaces;
  const startCol = col;
  const limit = Math.min(raw.length, index + maxChars);
  while (i < limit) {
    const ch = raw.charCodeAt(i);
    if (ch === 32) {
      c += 1;
      i += 1;
    } else if (ch === 9) {
      c += 4 - (c % 4);
      i += 1;
    } else {
      return { index: i, col: c, indent: c - startCol, done: true };
    }
  }
  return { index: i, col: c, indent: c - startCol, done: i >= raw.length };
}

function matchOpenContainers(
  raw: string,
  containers: readonly Container[],
  maxDepth = containers.length,
): {
  matchedDepth: number;
  index: number;
  col: number;
  virtualSpaces: number;
  blankStatus: BlankStatus;
} {
  let index = 0;
  let col = 0;
  let virtualSpaces = 0;
  let matchedDepth = 0;

  for (let d = 0; d < maxDepth; d += 1) {
    const container = containers[d]!;
    if (container.kind === "quote") {
      const lead = measureIndentBounded(raw, index, col, 4, virtualSpaces);
      if (lead.done && lead.indent <= 3 && raw.charCodeAt(lead.index) === 62 /* '>' */) {
        index = lead.index + 1;
        col = lead.col + 1;
        virtualSpaces = 0;
        if (raw.charCodeAt(index) === 32) {
          index += 1;
          col += 1;
        } else if (raw.charCodeAt(index) === 9) {
          // Optional single space consumes 1 column of the tab; remainder stays virtual.
          const tabWidth = 4 - (col % 4);
          index += 1;
          col += 1;
          virtualSpaces = tabWidth - 1;
        }
        matchedDepth += 1;
        continue;
      }
      break;
    }

    // List container: blank lines keep the list open; non-blank lines must indent to contentCol.
    const step = advanceColumns(raw, index, col, virtualSpaces, container.contentCol);
    if (step.consumed >= container.contentCol) {
      index = step.index;
      col = step.col;
      virtualSpaces = step.virtualSpaces;
      matchedDepth += 1;
      continue;
    }
    const rest = measureIndentBounded(
      raw,
      step.index,
      step.col,
      BUDGET_CHAR_INTERVAL,
      step.virtualSpaces,
    );
    if (rest.done && rest.index >= raw.length) {
      return {
        matchedDepth: maxDepth,
        index: rest.index,
        col: rest.col,
        virtualSpaces: 0,
        blankStatus: "blank",
      };
    }
    break;
  }

  const tail = measureIndentBounded(raw, index, col, BUDGET_CHAR_INTERVAL, virtualSpaces);
  const blankStatus: BlankStatus = !tail.done
    ? "unknown"
    : tail.index >= raw.length
      ? "blank"
      : "non-blank";
  return {
    matchedDepth,
    index,
    col,
    virtualSpaces,
    blankStatus,
  };
}

function isGfmTableStartShort(
  doc: Text,
  lineNumber: number,
  raw: string,
  contentStart: number,
  trimEnd: number,
  containers: readonly Container[],
): boolean {
  if (
    lineNumber >= doc.lines ||
    !hasUnescapedPipe(raw, contentStart, trimEnd)
  ) {
    return false;
  }
  const nextLine = doc.line(lineNumber + 1).text;
  if (nextLine.length >= BUDGET_CHAR_INTERVAL) return false;
  const matched = matchOpenContainers(nextLine, containers);
  if (matched.matchedDepth < containers.length || matched.blankStatus === "blank") {
    return false;
  }
  const lead = measureLeadingIndent(
    nextLine,
    matched.index,
    matched.col,
    matched.virtualSpaces,
  );
  if (lead.indent > 3) return false;
  const delim = trimSpacesTabs(nextLine.slice(lead.index));
  if (!delim.includes("|") || !TABLE_DELIMITER_ROW.test(delim)) return false;
  return (
    countTableRowCells(raw, contentStart, trimEnd) ===
    countTableRowCells(delim, 0, delim.length)
  );
}

function hasListKind(
  containers: readonly Container[],
  kind: "bullet" | "ordered",
): boolean {
  for (let i = containers.length - 1; i >= 0; i -= 1) {
    const c = containers[i]!;
    if (c.kind === "list" && c.listKind === kind) return true;
  }
  return false;
}

function parseListMarker(
  raw: string,
  start: number,
  end: number,
): {
  listKind: "bullet" | "ordered";
  markerLen: number;
  isOrderedOne: boolean;
} | null {
  if (start >= end) return null;
  const first = raw.charCodeAt(start);
  if (first === 45 /* '-' */ || first === 43 /* '+' */ || first === 42 /* '*' */) {
    const next = start + 1;
    if (next === end || isSpaceOrTab(raw.charCodeAt(next))) {
      return { listKind: "bullet", markerLen: 1, isOrderedOne: false };
    }
    return null;
  }
  if (!isAsciiDigit(first)) return null;
  let pos = start;
  while (pos < end && isAsciiDigit(raw.charCodeAt(pos)) && pos - start < 9) {
    pos += 1;
  }
  if (pos >= end) return null;
  const delim = raw.charCodeAt(pos);
  if (delim !== 46 /* '.' */ && delim !== 41 /* ')' */) return null;
  const afterDelim = pos + 1;
  if (afterDelim < end && !isSpaceOrTab(raw.charCodeAt(afterDelim))) {
    return null;
  }
  return {
    listKind: "ordered",
    markerLen: afterDelim - start,
    isOrderedOne: pos - start === 1 && first === 49 /* '1' */,
  };
}

function openNestedContainers(
  raw: string,
  startIndex: number,
  startCol: number,
  startVirtual: number,
  existingContainers: readonly Container[],
  hasOpenParagraph: boolean,
): { index: number; col: number; virtualSpaces: number; opened: Container[] } {
  let curIdx = startIndex;
  let curCol = startCol;
  let curVirtual = startVirtual;
  const opened: Container[] = [];
  let breaking = hasOpenParagraph;
  let inBullet = hasListKind(existingContainers, "bullet");
  let inOrdered = hasListKind(existingContainers, "ordered");

  for (;;) {
    const lead = measureIndentBounded(raw, curIdx, curCol, 4, curVirtual);
    if (!lead.done || lead.indent > 3 || lead.index >= raw.length) break;
    if (raw.charCodeAt(lead.index) === 62 /* '>' */) {
      curIdx = lead.index + 1;
      curCol = lead.col + 1;
      curVirtual = 0;
      if (raw.charCodeAt(curIdx) === 32) {
        curIdx += 1;
        curCol += 1;
      } else if (raw.charCodeAt(curIdx) === 9) {
        const tabWidth = 4 - (curCol % 4);
        curIdx += 1;
        curCol += 1;
        curVirtual = tabWidth - 1;
      }
      opened.push({ kind: "quote" });
      breaking = false;
      continue;
    }

    const marker = parseListMarker(raw, lead.index, raw.length);
    if (marker) {
      if (
        marker.listKind === "bullet" &&
        raw.length - lead.index < BUDGET_CHAR_INTERVAL
      ) {
        let trimEnd = raw.length;
        while (trimEnd > lead.index && isSpaceOrTab(raw.charCodeAt(trimEnd - 1))) {
          trimEnd -= 1;
        }
        if (isThematicBreakRange(raw, lead.index, trimEnd)) {
          break;
        }
      }

      const afterMarkerIdx = lead.index + marker.markerLen;
      const afterMarkerCol = lead.col + marker.markerLen;
      const spacesAfter = measureIndentBounded(raw, afterMarkerIdx, afterMarkerCol, 5);
      const afterEmpty = spacesAfter.done && spacesAfter.index >= raw.length;

      if (breaking) {
        if (marker.listKind === "bullet") {
          if (!inBullet && afterEmpty) break;
        } else {
          if (!inOrdered && (afterEmpty || !marker.isOrderedOne)) break;
        }
      }

      const padding =
        afterEmpty || !spacesAfter.done || spacesAfter.indent > 4
          ? 1
          : Math.max(1, spacesAfter.indent);
      const contentCol = lead.indent + marker.markerLen + padding;
      const step = advanceColumns(raw, afterMarkerIdx, afterMarkerCol, 0, padding);
      curIdx = step.index;
      curCol = step.col;
      curVirtual = step.virtualSpaces;
      opened.push({ kind: "list", listKind: marker.listKind, contentCol });
      if (marker.listKind === "bullet") inBullet = true;
      else inOrdered = true;
      breaking = false;
      continue;
    }
    break;
  }
  return { index: curIdx, col: curCol, virtualSpaces: curVirtual, opened };
}

function searchEndPatternChunked(
  raw: string,
  pattern: RegExp,
  cursor: number,
): { matched: boolean; nextCursor: number; scanned: number } {
  const end = Math.min(raw.length, cursor + BUDGET_CHAR_INTERVAL);
  const windowStart = Math.max(0, cursor - 16);
  const matched = pattern.test(raw.slice(windowStart, end));
  return { matched, nextCursor: end, scanned: end - cursor };
}

function pushParagraphText(
  scan: ResumableScanState,
  lineNumber: number,
  lineFrom: number,
  text: string,
  newParagraph: boolean,
): void {
  if (
    scan.paragraph === null ||
    newParagraph ||
    scan.containers.length !== scan.paragraph.containerDepth
  ) {
    scan.paragraph = {
      containerDepth: scan.containers.length,
      firstLine: lineNumber,
      firstFrom: lineFrom,
      lines: [text],
      totalChars: text.length,
    };
  } else {
    scan.paragraph.lines.push(text);
    scan.paragraph.totalChars += text.length + 1;
  }
}

function enqueueLongParagraphOrPush(
  scan: ResumableScanState,
  lineNumber: number,
  lineFrom: number,
  raw: string,
  contentStart: number,
  trimEnd: number,
  newParagraph: boolean,
): void {
  if (trimEnd - contentStart >= BUDGET_CHAR_INTERVAL) {
    scan.pending = {
      kind: "long-para",
      lineNumber,
      lineFrom,
      sliceEnd: trimEnd,
      newParagraph,
      cursor: contentStart,
      chunks: [],
    };
    return;
  }
  pushParagraphText(
    scan,
    lineNumber,
    lineFrom,
    raw.slice(contentStart, trimEnd),
    newParagraph,
  );
  scan.nextLine = lineNumber + 1;
}

function emitSetextOrEnqueueJoin(
  scan: ResumableScanState,
  level: HeadingLevel,
  nextLineNumber: number,
): void {
  const para = scan.paragraph!;
  scan.paragraph = null;
  scan.linkRefCandidate = null;
  scan.nextLine = nextLineNumber;
  if (para.totalChars >= BUDGET_CHAR_INTERVAL) {
    scan.pending = {
      kind: "setext-join",
      level,
      firstFrom: para.firstFrom,
      firstLine: para.firstLine,
      lines: para.lines,
      nextIdx: 0,
      parts: [],
    };
    return;
  }
  scan.headings.push({
    level,
    text: para.lines.join(" ").trim(),
    position: para.firstFrom,
    line: para.firstLine,
  });
}

function enqueueLongTableCheck(
  doc: Text,
  scan: ResumableScanState,
  lineNumber: number,
  lineFrom: number,
  contentStart: number,
  trimEnd: number,
  openedNewContainer: boolean,
  fromLazy: boolean,
  activeContainers: readonly Container[],
): boolean {
  if (lineNumber >= doc.lines) return false;
  const nextLine = doc.line(lineNumber + 1).text;
  const matched = matchOpenContainers(nextLine, activeContainers);
  if (matched.matchedDepth < activeContainers.length || matched.blankStatus === "blank") {
    return false;
  }
  const lead = measureIndentBounded(
    nextLine,
    matched.index,
    matched.col,
    4,
    matched.virtualSpaces,
  );
  if (!lead.done || lead.indent > 3) return false;
  const firstCh = nextLine.charCodeAt(lead.index);
  if (firstCh !== 124 /* '|' */ && firstCh !== 58 /* ':' */ && firstCh !== 45 /* '-' */) {
    return false;
  }
  scan.pending = {
    kind: "long-table-check",
    lineNumber,
    lineFrom,
    contentStart,
    trimEnd,
    openedNewContainer,
    fromLazy,
    activeContainers,
    phase: "header",
    cursor: contentStart,
    hasPipe: false,
    headerCells: 0,
    firstCell: true,
    inCell: false,
    esc: false,
    delimStart: lead.index,
    delimEnd: nextLine.length,
    delimCells: 0,
    delimHasPipe: false,
    delimValid: true,
    delimState: "start",
    delimHasDash: false,
  };
  return true;
}

/**
 * Classifies and applies a single line once its leading indent (`contentStart`,
 * `indent`) and trailing trim (`trimEnd`) are known. Never runs an unbounded
 * O(L) scan on lines >= BUDGET_CHAR_INTERVAL; instead enqueues a resumable
 * `PendingWork` task that yields every `BUDGET_CHAR_INTERVAL` chars.
 */
function applyClassifiedLine(
  doc: Text,
  scan: ResumableScanState,
  number: number,
  lineFrom: number,
  raw: string,
  contentStart: number,
  indent: number,
  trimEnd: number,
  openedNewContainer: boolean,
  lazyContinueCandidate: boolean,
  activeContainers: readonly Container[],
): void {
  const isBlankContent = contentStart >= trimEnd;
  const isLongBody = trimEnd - contentStart >= BUDGET_CHAR_INTERVAL;

  // Lazy continuation resolution when open containers dropped off.
  if (lazyContinueCandidate) {
    if (isBlankContent) {
      scan.containers = [...activeContainers];
      scan.paragraph = null;
      scan.linkRefCandidate = null;
      scan.linkRefPendingTitle = false;
      scan.nextLine = number + 1;
      return;
    }

    if (indent <= 3) {
      // O(1) interruption checks first (ATX prefix, HTML Types 1-6).
      const fastInterrupts =
        parseAtxPrefix(raw, contentStart, trimEnd) !== null ||
        matchHtmlBlockTypes1to6(raw, contentStart, trimEnd) !== null;

      if (fastInterrupts) {
        scan.containers = [...activeContainers];
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.linkRefPendingTitle = false;
        // Fall through to parse this line in `activeContainers`.
      } else if (isLongBody) {
        const first = raw.charCodeAt(contentStart);
        if (first === 96 /* '`' */ || first === 126 /* '~' */) {
          scan.pending = {
            kind: "long-fence-open",
            lineNumber: number,
            lineFrom,
            contentStart,
            trimEnd,
            fenceCode: first,
            openedNewContainer: false,
            fromLazy: true,
            activeContainers,
            phase: "count-fence",
            cursor: contentStart,
            fenceLength: 0,
          };
          return;
        }
        if (first === 42 /* '*' */ || first === 45 /* '-' */ || first === 95 /* '_' */) {
          scan.pending = {
            kind: "long-rule-check",
            lineNumber: number,
            lineFrom,
            contentStart,
            trimEnd,
            markerCode: first,
            canSetext: false,
            openedNewContainer: false,
            fromLazy: true,
            activeContainers,
            cursor: contentStart,
            allSame: false,
            thematicValid: true,
            markerCount: 0,
          };
          return;
        }
        if (
          scan.paragraph !== null &&
          enqueueLongTableCheck(
            doc,
            scan,
            number,
            lineFrom,
            contentStart,
            trimEnd,
            false,
            true,
            activeContainers,
          )
        ) {
          return;
        }
        // Not an interrupting block -> lazy continuation of the open paragraph.
        if (scan.paragraph !== null) {
          scan.linkRefCandidate = null;
          enqueueLongParagraphOrPush(
            scan,
            number,
            lineFrom,
            raw,
            contentStart,
            trimEnd,
            false,
          );
          return;
        }
        scan.containers = [...activeContainers];
        scan.paragraph = null;
      } else {
        const interrupts =
          isThematicBreakRange(raw, contentStart, trimEnd) ||
          parseFenceOpenRange(raw, contentStart, trimEnd) !== null ||
          isGfmTableStartShort(
            doc,
            number,
            raw,
            contentStart,
            trimEnd,
            activeContainers,
          );
        if (scan.paragraph !== null && !interrupts) {
          scan.linkRefCandidate = null;
          enqueueLongParagraphOrPush(
            scan,
            number,
            lineFrom,
            raw,
            contentStart,
            trimEnd,
            false,
          );
          return;
        }
        scan.containers = [...activeContainers];
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.linkRefPendingTitle = false;
      }
    } else if (scan.paragraph !== null && indent < 4) {
      scan.linkRefCandidate = null;
      enqueueLongParagraphOrPush(
        scan,
        number,
        lineFrom,
        raw,
        contentStart,
        trimEnd,
        false,
      );
      return;
    } else {
      scan.containers = [...activeContainers];
      scan.paragraph = null;
      scan.linkRefCandidate = null;
      scan.linkRefPendingTitle = false;
    }
  }

  if (isBlankContent) {
    scan.paragraph = null;
    scan.linkRefCandidate = null;
    scan.linkRefPendingTitle = false;
    scan.nextLine = number + 1;
    return;
  }

  // Standalone title line immediately following a completed `[label]: url`.
  if (scan.linkRefPendingTitle) {
    scan.linkRefPendingTitle = false;
    if (scan.paragraph === null && !openedNewContainer && indent <= 3) {
      if (isLongBody) {
        const opener = raw.charCodeAt(contentStart);
        if (opener === 34 /* '"' */ || opener === 39 /* '\'' */ || opener === 40 /* '(' */) {
          scan.pending = {
            kind: "long-link-ref",
            lineNumber: number,
            lineFrom,
            contentStart,
            trimEnd,
            openedNewContainer: false,
            allowAwaitUrlOnEmpty: false,
            phase: "title",
            cursor: contentStart + 1,
            urlStart: contentStart,
            parenDepth: 0,
            escaped: false,
            titleCloser: opener === 40 ? 41 : opener,
            wsBeforeTitle: true,
          };
          return;
        }
      } else if (isStandaloneLinkTitle(raw, contentStart, trimEnd)) {
        scan.nextLine = number + 1;
        return;
      }
    }
  }

  // Indented code block (only when no paragraph is open).
  if (indent >= 4 && scan.paragraph === null) {
    scan.linkRefCandidate = null;
    scan.nextLine = number + 1;
    return;
  }

  if (indent <= 3) {
    // BlockMath (`$$...$$` single-line or validated multi-line `$$`).
    // Matches `src/editor/rendering/syntax.ts`: BlockMath has no `endLeaf`,
    // so it NEVER interrupts an open paragraph.
    if (
      scan.paragraph === null &&
      trimEnd - contentStart >= 2 &&
      raw.charCodeAt(contentStart) === 36 /* '$' */ &&
      raw.charCodeAt(contentStart + 1) === 36 /* '$' */
    ) {
      if (
        trimEnd - contentStart >= 4 &&
        raw.charCodeAt(trimEnd - 2) === 36 &&
        raw.charCodeAt(trimEnd - 1) === 36
      ) {
        scan.nextLine = number + 1;
        return;
      }
      if (trimEnd - contentStart === 2) {
        scan.pending = {
          kind: "block-math",
          openLine: number,
          openFrom: lineFrom,
          limitOffset: Math.min(doc.length, lineFrom + BLOCK_MATH_LOOKAHEAD_CHARS),
          probeLine: number + 1,
        };
        return;
      }
    }

    // Fenced code block open.
    const firstCh = raw.charCodeAt(contentStart);
    if (firstCh === 96 /* '`' */ || firstCh === 126 /* '~' */) {
      if (isLongBody) {
        scan.pending = {
          kind: "long-fence-open",
          lineNumber: number,
          lineFrom,
          contentStart,
          trimEnd,
          fenceCode: firstCh,
          openedNewContainer,
          fromLazy: false,
          activeContainers: scan.containers,
          phase: "count-fence",
          cursor: contentStart,
          fenceLength: 0,
        };
        return;
      }
      const fenceOpen = parseFenceOpenRange(raw, contentStart, trimEnd);
      if (fenceOpen !== null) {
        scan.fence = {
          char: fenceOpen.char,
          length: fenceOpen.length,
          containerDepth: scan.containers.length,
        };
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.nextLine = number + 1;
        return;
      }
    }

    // HTML blocks (Types 1-6 in O(1); Type 7 only when no paragraph is active).
    if (firstCh === 60 /* '<' */) {
      const html16 = matchHtmlBlockTypes1to6(raw, contentStart, trimEnd);
      if (html16 !== null) {
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        if (html16.kind === "blank-line") {
          scan.htmlBlock = {
            kind: "blank-line",
            containerDepth: scan.containers.length,
          };
          scan.nextLine = number + 1;
          return;
        }
        const endPattern = html16.endPattern!;
        if (isLongBody) {
          scan.htmlBlock = {
            kind: "end-pattern",
            endPattern,
            containerDepth: scan.containers.length,
          };
          scan.pending = {
            kind: "long-html-end",
            lineNumber: number,
            endPattern,
            cursor: contentStart,
          };
          return;
        }
        if (!endPattern.test(raw.slice(contentStart, trimEnd))) {
          scan.htmlBlock = {
            kind: "end-pattern",
            endPattern,
            containerDepth: scan.containers.length,
          };
        }
        scan.nextLine = number + 1;
        return;
      }
      if (scan.paragraph === null) {
        if (isLongBody) {
          const second = raw.charCodeAt(contentStart + 1);
          const isClose = second === 47 /* '/' */;
          const nameStart = isClose ? contentStart + 2 : contentStart + 1;
          if (nameStart < trimEnd && isAsciiLetter(raw.charCodeAt(nameStart))) {
            scan.pending = {
              kind: "long-html7",
              lineNumber: number,
              lineFrom,
              contentStart,
              trimEnd,
              openedNewContainer,
              phase: "scan",
              cursor: nameStart + 1,
              state: "tag-name",
              isClose,
              sawWs: false,
              quoteCode: 0,
            };
            return;
          }
        } else if (isHtmlType7Range(raw, contentStart, trimEnd)) {
          scan.htmlBlock = {
            kind: "blank-line",
            containerDepth: scan.containers.length,
          };
          scan.nextLine = number + 1;
          return;
        }
      }
    }

    // ATX heading (O(1) prefix check; chunked scan & copy for long lines).
    const atxPrefix = parseAtxPrefix(raw, contentStart, trimEnd);
    if (atxPrefix !== null) {
      scan.paragraph = null;
      scan.linkRefCandidate = null;
      if (trimEnd - atxPrefix.bodyStart >= BUDGET_CHAR_INTERVAL) {
        scan.pending = {
          kind: "long-atx",
          lineNumber: number,
          lineFrom,
          level: atxPrefix.level,
          phase: "skip-leading",
          start: atxPrefix.bodyStart,
          end: trimEnd,
          hashEnd: trimEnd,
          cursor: atxPrefix.bodyStart,
          chunks: [],
        };
        return;
      }
      const atx = parseAtxBounds(raw, contentStart, trimEnd)!;
      scan.headings.push({
        level: atx.level,
        text: raw.slice(atx.start, atx.end),
        position: lineFrom,
        line: number,
      });
      scan.nextLine = number + 1;
      return;
    }

    // Setext underline (for long lines) & Thematic break.
    if (
      firstCh === 61 /* '=' */ ||
      firstCh === 45 /* '-' */ ||
      firstCh === 42 /* '*' */ ||
      firstCh === 95 /* '_' */
    ) {
      const canSetext =
        (firstCh === 61 || firstCh === 45) &&
        scan.paragraph !== null &&
        !openedNewContainer &&
        !lazyContinueCandidate &&
        scan.containers.length === scan.paragraph.containerDepth;
      if (isLongBody) {
        scan.pending = {
          kind: "long-rule-check",
          lineNumber: number,
          lineFrom,
          contentStart,
          trimEnd,
          markerCode: firstCh,
          canSetext,
          openedNewContainer,
          fromLazy: false,
          activeContainers: scan.containers,
          cursor: contentStart,
          allSame: firstCh === 61 || firstCh === 45,
          thematicValid: firstCh !== 61,
          markerCount: 0,
        };
        return;
      }
      if (canSetext) {
        const setextLevel = parseSetextUnderlineRange(raw, contentStart, trimEnd);
        if (setextLevel !== null) {
          emitSetextOrEnqueueJoin(scan, setextLevel, number + 1);
          return;
        }
      }
      if (isThematicBreakRange(raw, contentStart, trimEnd)) {
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.nextLine = number + 1;
        return;
      }
    }

    // Multi-line link reference definition continuation (`[r]:\n  /url` or `[r\n2]: /url`).
    if (
      scan.linkRefCandidate !== null &&
      !openedNewContainer &&
      scan.containers.length === scan.linkRefCandidate.containerDepth
    ) {
      const cand = scan.linkRefCandidate;
      if (cand.stage === "await-url") {
        scan.linkRefCandidate = null;
        if (isLongBody) {
          scan.pending = {
            kind: "long-link-ref",
            lineNumber: number,
            lineFrom,
            contentStart,
            trimEnd,
            openedNewContainer: false,
            allowAwaitUrlOnEmpty: false,
            phase: firstCh === 60 ? "url-angle" : "url-bare",
            cursor: firstCh === 60 ? contentStart + 1 : contentStart,
            urlStart: contentStart,
            parenDepth: 0,
            escaped: false,
            titleCloser: 0,
            wsBeforeTitle: false,
          };
          return;
        }
        const dest = parseLinkRefDestinationAndTitle(raw, contentStart, trimEnd);
        if (dest !== null) {
          scan.paragraph = null;
          scan.linkRefPendingTitle = dest === "no-title";
          scan.nextLine = number + 1;
          return;
        }
      } else {
        // stage === "await-label": look for closing `]:` within remaining 1000-char label limit.
        const maxRemaining = Math.max(0, 1000 - cand.labelChars);
        const searchLimit = Math.min(trimEnd, contentStart + maxRemaining);
        let pos = contentStart;
        let escaped = false;
        let closedAt = -1;
        let failed = false;
        while (pos < searchLimit) {
          const ch = raw.charCodeAt(pos);
          if (escaped) {
            escaped = false;
          } else if (ch === 93 /* ']' */) {
            closedAt = pos;
            break;
          } else if (ch === 91 /* '[' */) {
            failed = true;
            break;
          } else if (ch === 92 /* '\\' */) {
            escaped = true;
          }
          pos += 1;
        }
        if (closedAt >= 0 && closedAt + 1 < trimEnd && raw.charCodeAt(closedAt + 1) === 58) {
          const afterColon = closedAt + 2;
          if (trimEnd - afterColon >= BUDGET_CHAR_INTERVAL) {
            scan.linkRefCandidate = null;
            scan.pending = {
              kind: "long-link-ref",
              lineNumber: number,
              lineFrom,
              contentStart,
              trimEnd,
              openedNewContainer: false,
              allowAwaitUrlOnEmpty: true,
              phase: "before-url",
              cursor: afterColon,
              urlStart: afterColon,
              parenDepth: 0,
              escaped: false,
              titleCloser: 0,
              wsBeforeTitle: false,
            };
            return;
          }
          let ws = afterColon;
          while (ws < trimEnd && isSpaceOrTab(raw.charCodeAt(ws))) ws += 1;
          if (ws >= trimEnd) {
            cand.stage = "await-url";
            enqueueLongParagraphOrPush(scan, number, lineFrom, raw, contentStart, trimEnd, false);
            return;
          }
          scan.linkRefCandidate = null;
          const dest = parseLinkRefDestinationAndTitle(raw, ws, trimEnd);
          if (dest !== null) {
            scan.paragraph = null;
            scan.linkRefPendingTitle = dest === "no-title";
            scan.nextLine = number + 1;
            return;
          }
        } else if (!failed && pos === trimEnd && cand.labelChars + (trimEnd - contentStart) + 1 <= 1000) {
          cand.labelChars += trimEnd - contentStart + 1;
          enqueueLongParagraphOrPush(scan, number, lineFrom, raw, contentStart, trimEnd, false);
          return;
        } else {
          scan.linkRefCandidate = null;
        }
      }
    }

    // Link reference definition start when no paragraph is active.
    if (scan.paragraph === null && firstCh === 91 /* '[' */) {
      const label = parseLinkRefLabelPrefix(raw, contentStart, trimEnd);
      if (label !== null) {
        if (label.kind === "open") {
          scan.linkRefCandidate = {
            stage: "await-label",
            containerDepth: scan.containers.length,
            labelChars: label.labelChars + 1,
          };
          enqueueLongParagraphOrPush(
            scan,
            number,
            lineFrom,
            raw,
            contentStart,
            trimEnd,
            openedNewContainer,
          );
          return;
        }
        if (trimEnd - label.afterColon >= BUDGET_CHAR_INTERVAL) {
          scan.pending = {
            kind: "long-link-ref",
            lineNumber: number,
            lineFrom,
            contentStart,
            trimEnd,
            openedNewContainer,
            allowAwaitUrlOnEmpty: true,
            phase: "before-url",
            cursor: label.afterColon,
            urlStart: label.afterColon,
            parenDepth: 0,
            escaped: false,
            titleCloser: 0,
            wsBeforeTitle: false,
          };
          return;
        }
        let ws = label.afterColon;
        while (ws < trimEnd && isSpaceOrTab(raw.charCodeAt(ws))) ws += 1;
        if (ws >= trimEnd) {
          // `[label]:` alone on line -> wait for destination URL on next line.
          scan.linkRefCandidate = {
            stage: "await-url",
            containerDepth: scan.containers.length,
            labelChars: 0,
          };
          enqueueLongParagraphOrPush(
            scan,
            number,
            lineFrom,
            raw,
            contentStart,
            trimEnd,
            openedNewContainer,
          );
          return;
        }
        const dest = parseLinkRefDestinationAndTitle(raw, ws, trimEnd);
        if (dest !== null) {
          scan.linkRefPendingTitle = dest === "no-title";
          scan.nextLine = number + 1;
          return;
        }
      }
    }

    // GFM table header interrupts a preceding paragraph so any subsequent
    // Setext underline starts at the table header line (matching Lezer GFM).
    if (scan.paragraph !== null) {
      if (
        isLongBody ||
        (number < doc.lines && doc.line(number + 1).length >= BUDGET_CHAR_INTERVAL)
      ) {
        if (
          enqueueLongTableCheck(
            doc,
            scan,
            number,
            lineFrom,
            contentStart,
            trimEnd,
            openedNewContainer,
            false,
            scan.containers,
          )
        ) {
          return;
        }
      } else if (
        isGfmTableStartShort(doc, number, raw, contentStart, trimEnd, scan.containers)
      ) {
        scan.linkRefCandidate = null;
        enqueueLongParagraphOrPush(scan, number, lineFrom, raw, contentStart, trimEnd, true);
        return;
      }
    }
  }

  // Ordinary paragraph line (candidate for a following Setext underline).
  scan.linkRefCandidate = null;
  enqueueLongParagraphOrPush(
    scan,
    number,
    lineFrom,
    raw,
    contentStart,
    trimEnd,
    openedNewContainer,
  );
}

function stepTableDelimiter(
  pending: Extract<PendingWork, { kind: "long-table-check" }>,
  ch: number,
): boolean {
  if (ch === 124 /* '|' */) {
    pending.delimHasPipe = true;
    if (pending.delimState === "start") {
      pending.delimState = "cell-ws1";
      return true;
    }
    if (!pending.delimHasDash) return false;
    pending.delimCells += 1;
    pending.delimHasDash = false;
    pending.delimState = "cell-ws1";
    return true;
  }
  if (isSpaceOrTab(ch)) {
    if (pending.delimState === "start") pending.delimState = "cell-ws1";
    else if (
      pending.delimState === "cell-dash" ||
      pending.delimState === "cell-colon2"
    ) {
      pending.delimState = "cell-ws2";
    } else if (
      pending.delimState !== "cell-ws1" &&
      pending.delimState !== "cell-ws2"
    ) {
      return false;
    }
    return true;
  }
  if (ch === 58 /* ':' */) {
    if (pending.delimState === "start" || pending.delimState === "cell-ws1") {
      pending.delimState = "cell-colon1";
      return true;
    }
    if (pending.delimState === "cell-dash") {
      pending.delimState = "cell-colon2";
      return true;
    }
    return false;
  }
  if (ch === 45 /* '-' */) {
    if (
      pending.delimState === "start" ||
      pending.delimState === "cell-ws1" ||
      pending.delimState === "cell-colon1" ||
      pending.delimState === "cell-dash"
    ) {
      pending.delimHasDash = true;
      pending.delimState = "cell-dash";
      return true;
    }
    return false;
  }
  return false;
}

/**
 * Advances any in-progress intra-line, BlockMath lookahead, or Setext join work
 * in chunks of at most `BUDGET_CHAR_INTERVAL` chars. Returns `false` when the
 * time budget expired and the caller should yield.
 */
function resumePendingWork(
  doc: Text,
  scan: ResumableScanState,
  budget: ScanBudget,
): boolean {
  while (scan.pending !== null) {
    const pending = scan.pending;

    if (pending.kind === "block-math") {
      while (pending.probeLine <= doc.lines) {
        const lineObj = doc.line(pending.probeLine);
        if (lineObj.to > pending.limitOffset) {
          scan.pending = null;
          pushParagraphText(scan, pending.openLine, pending.openFrom, "$$", true);
          scan.nextLine = pending.openLine + 1;
          break;
        }
        const matched = matchOpenContainers(lineObj.text, scan.containers);
        if (matched.matchedDepth < scan.containers.length) {
          scan.pending = null;
          pushParagraphText(scan, pending.openLine, pending.openFrom, "$$", true);
          scan.nextLine = pending.openLine + 1;
          break;
        }
        const lead = measureIndentBounded(
          lineObj.text,
          matched.index,
          matched.col,
          4,
          matched.virtualSpaces,
        );
        if (
          lead.done &&
          lead.indent <= 3 &&
          lineObj.text.charCodeAt(lead.index) === 36 /* '$' */ &&
          lineObj.text.charCodeAt(lead.index + 1) === 36 /* '$' */
        ) {
          let onlyTrailingWs = true;
          for (let i = lead.index + 2; i < lineObj.text.length; i += 1) {
            if (!isSpaceOrTab(lineObj.text.charCodeAt(i))) {
              onlyTrailingWs = false;
              break;
            }
          }
          if (onlyTrailingWs) {
            scan.blockMathEndLine = pending.probeLine;
            scan.paragraph = null;
            scan.pending = null;
            scan.nextLine = pending.openLine + 1;
            if (chargeBudget(budget, lineObj.length + 1)) {
              return false;
            }
            break;
          }
        }
        pending.probeLine += 1;
        if (chargeBudget(budget, lineObj.length + 1)) {
          return false;
        }
      }
      if (scan.pending === pending && pending.probeLine > doc.lines) {
        scan.pending = null;
        pushParagraphText(scan, pending.openLine, pending.openFrom, "$$", true);
        scan.nextLine = pending.openLine + 1;
      }
      continue;
    }

    if (pending.kind === "setext-join") {
      while (pending.nextIdx < pending.lines.length) {
        const part = pending.lines[pending.nextIdx]!;
        pending.parts.push(part);
        pending.nextIdx += 1;
        if (chargeBudget(budget, part.length + 1)) {
          return false;
        }
      }
      scan.headings.push({
        level: pending.level,
        text: pending.parts.join(" ").trim(),
        position: pending.firstFrom,
        line: pending.firstLine,
      });
      scan.pending = null;
      continue;
    }

    if (pending.kind === "long-blank-check") {
      const raw = doc.line(pending.lineNumber).text;
      let checked = 0;
      let nonBlank = false;
      while (pending.cursor < raw.length && checked < BUDGET_CHAR_INTERVAL) {
        if (!isSpaceOrTab(raw.charCodeAt(pending.cursor))) {
          nonBlank = true;
          break;
        }
        pending.cursor += 1;
        checked += 1;
      }
      if (nonBlank) {
        scan.pending = null;
        scan.nextLine = pending.lineNumber + 1;
        if (chargeBudget(budget, checked)) return false;
        continue;
      }
      if (pending.cursor < raw.length) {
        if (chargeBudget(budget, checked)) return false;
        continue;
      }
      if (pending.closeHtmlOnBlank) {
        scan.htmlBlock = null;
      }
      scan.pending = null;
      scan.nextLine = pending.lineNumber + 1;
      if (checked > 0 && chargeBudget(budget, checked)) return false;
      continue;
    }

    if (pending.kind === "long-atx") {
      const raw = doc.line(pending.lineNumber).text;
      if (pending.phase === "skip-leading") {
        let moved = 0;
        while (
          pending.start < pending.end &&
          moved < BUDGET_CHAR_INTERVAL &&
          isSpaceOrTab(raw.charCodeAt(pending.start))
        ) {
          pending.start += 1;
          moved += 1;
        }
        if (
          pending.start < pending.end &&
          isSpaceOrTab(raw.charCodeAt(pending.start))
        ) {
          if (chargeBudget(budget, moved)) return false;
          continue;
        }
        pending.hashEnd = pending.end;
        pending.phase = "trim-hash";
        if (moved > 0 && chargeBudget(budget, moved)) return false;
      }

      if (pending.phase === "trim-hash") {
        let moved = 0;
        while (
          pending.hashEnd > pending.start &&
          moved < BUDGET_CHAR_INTERVAL &&
          raw.charCodeAt(pending.hashEnd - 1) === 35 /* '#' */
        ) {
          pending.hashEnd -= 1;
          moved += 1;
        }
        if (
          pending.hashEnd > pending.start &&
          raw.charCodeAt(pending.hashEnd - 1) === 35
        ) {
          if (chargeBudget(budget, moved)) return false;
          continue;
        }
        if (pending.hashEnd < pending.end) {
          if (pending.hashEnd === pending.start) {
            pending.end = pending.start;
            pending.phase = "copy";
            pending.cursor = pending.start;
          } else if (isSpaceOrTab(raw.charCodeAt(pending.hashEnd - 1))) {
            pending.end = pending.hashEnd;
            pending.phase = "trim-pre-hash";
          } else {
            pending.phase = "copy";
            pending.cursor = pending.start;
          }
        } else {
          pending.phase = "copy";
          pending.cursor = pending.start;
        }
        if (moved > 0 && chargeBudget(budget, moved)) return false;
      }

      if (pending.phase === "trim-pre-hash") {
        let moved = 0;
        while (
          pending.end > pending.start &&
          moved < BUDGET_CHAR_INTERVAL &&
          isSpaceOrTab(raw.charCodeAt(pending.end - 1))
        ) {
          pending.end -= 1;
          moved += 1;
        }
        if (
          pending.end > pending.start &&
          isSpaceOrTab(raw.charCodeAt(pending.end - 1))
        ) {
          if (chargeBudget(budget, moved)) return false;
          continue;
        }
        pending.phase = "copy";
        pending.cursor = pending.start;
        if (moved > 0 && chargeBudget(budget, moved)) return false;
      }

      while (pending.cursor < pending.end) {
        const next = Math.min(pending.end, pending.cursor + BUDGET_CHAR_INTERVAL);
        pending.chunks.push(raw.slice(pending.cursor, next));
        const step = next - pending.cursor;
        pending.cursor = next;
        if (chargeBudget(budget, step)) {
          return false;
        }
      }
      scan.headings.push({
        level: pending.level,
        text: pending.chunks.join(""),
        position: pending.lineFrom,
        line: pending.lineNumber,
      });
      scan.pending = null;
      scan.nextLine = pending.lineNumber + 1;
      continue;
    }

    if (pending.kind === "long-para") {
      const raw = doc.line(pending.lineNumber).text;
      while (pending.cursor < pending.sliceEnd) {
        const next = Math.min(pending.sliceEnd, pending.cursor + BUDGET_CHAR_INTERVAL);
        pending.chunks.push(raw.slice(pending.cursor, next));
        const step = next - pending.cursor;
        pending.cursor = next;
        if (chargeBudget(budget, step)) {
          return false;
        }
      }
      pushParagraphText(
        scan,
        pending.lineNumber,
        pending.lineFrom,
        pending.chunks.join(""),
        pending.newParagraph,
      );
      scan.pending = null;
      scan.nextLine = pending.lineNumber + 1;
      continue;
    }

    if (pending.kind === "long-fence-close") {
      const raw = doc.line(pending.lineNumber).text;
      if (pending.phase === "trim-end") {
        let moved = 0;
        while (
          pending.trimEnd > pending.startIdx &&
          moved < BUDGET_CHAR_INTERVAL &&
          isSpaceOrTab(raw.charCodeAt(pending.trimEnd - 1))
        ) {
          pending.trimEnd -= 1;
          moved += 1;
        }
        if (
          pending.trimEnd > pending.startIdx &&
          isSpaceOrTab(raw.charCodeAt(pending.trimEnd - 1))
        ) {
          if (chargeBudget(budget, moved)) return false;
          continue;
        }
        if (pending.trimEnd - pending.startIdx < pending.fenceLength) {
          scan.pending = null;
          scan.nextLine = pending.lineNumber + 1;
          continue;
        }
        pending.phase = "check-char";
        if (moved > 0 && chargeBudget(budget, moved)) return false;
      }

      const fenceCode = pending.fenceChar.charCodeAt(0);
      let allMatch = true;
      let checked = 0;
      while (pending.cursor < pending.trimEnd && checked < BUDGET_CHAR_INTERVAL) {
        if (raw.charCodeAt(pending.cursor) !== fenceCode) {
          allMatch = false;
          break;
        }
        pending.cursor += 1;
        checked += 1;
      }
      if (!allMatch) {
        scan.pending = null;
        scan.nextLine = pending.lineNumber + 1;
        continue;
      }
      if (pending.cursor < pending.trimEnd) {
        if (chargeBudget(budget, checked)) return false;
        continue;
      }
      scan.fence = null;
      scan.pending = null;
      scan.nextLine = pending.lineNumber + 1;
      continue;
    }

    if (pending.kind === "long-html-end") {
      const raw = doc.line(pending.lineNumber).text;
      while (pending.cursor < raw.length) {
        const res = searchEndPatternChunked(raw, pending.endPattern, pending.cursor);
        pending.cursor = res.nextCursor;
        if (res.matched) {
          scan.htmlBlock = null;
          scan.pending = null;
          scan.nextLine = pending.lineNumber + 1;
          break;
        }
        if (chargeBudget(budget, res.scanned)) {
          return false;
        }
      }
      if (scan.pending === pending) {
        scan.pending = null;
        scan.nextLine = pending.lineNumber + 1;
      }
      continue;
    }

    if (pending.kind === "long-fence-open") {
      const raw = doc.line(pending.lineNumber).text;
      let failed = false;
      if (pending.phase === "count-fence") {
        let moved = 0;
        while (
          pending.cursor < pending.trimEnd &&
          moved < BUDGET_CHAR_INTERVAL &&
          raw.charCodeAt(pending.cursor) === pending.fenceCode
        ) {
          pending.cursor += 1;
          pending.fenceLength += 1;
          moved += 1;
        }
        if (
          pending.cursor < pending.trimEnd &&
          raw.charCodeAt(pending.cursor) === pending.fenceCode
        ) {
          if (chargeBudget(budget, moved)) return false;
          continue;
        }
        if (pending.fenceLength < 3) {
          failed = true;
        } else if (pending.fenceCode === 96) {
          pending.phase = "check-info";
          if (moved > 0 && chargeBudget(budget, moved)) return false;
        }
      }

      if (!failed && pending.phase === "check-info") {
        let moved = 0;
        while (pending.cursor < pending.trimEnd && moved < BUDGET_CHAR_INTERVAL) {
          if (raw.charCodeAt(pending.cursor) === 96) {
            failed = true;
            break;
          }
          pending.cursor += 1;
          moved += 1;
        }
        if (!failed && pending.cursor < pending.trimEnd) {
          if (chargeBudget(budget, moved)) return false;
          continue;
        }
      }

      scan.pending = null;
      if (!failed) {
        if (pending.fromLazy) {
          scan.containers = [...pending.activeContainers];
        }
        scan.fence = {
          char: pending.fenceCode === 96 ? "`" : "~",
          length: pending.fenceLength,
          containerDepth: scan.containers.length,
        };
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.nextLine = pending.lineNumber + 1;
      } else {
        if (pending.fromLazy && scan.paragraph === null) {
          scan.containers = [...pending.activeContainers];
        }
        scan.linkRefCandidate = null;
        enqueueLongParagraphOrPush(
          scan,
          pending.lineNumber,
          pending.lineFrom,
          raw,
          pending.contentStart,
          pending.trimEnd,
          pending.openedNewContainer,
        );
      }
      continue;
    }

    if (pending.kind === "long-rule-check") {
      const raw = doc.line(pending.lineNumber).text;
      let moved = 0;
      while (
        pending.cursor < pending.trimEnd &&
        moved < BUDGET_CHAR_INTERVAL &&
        (pending.allSame || pending.thematicValid)
      ) {
        const ch = raw.charCodeAt(pending.cursor);
        if (ch === pending.markerCode) {
          pending.markerCount += 1;
        } else {
          pending.allSame = false;
          if (!isSpaceOrTab(ch)) {
            pending.thematicValid = false;
          }
        }
        pending.cursor += 1;
        moved += 1;
      }
      if (
        pending.cursor < pending.trimEnd &&
        (pending.allSame || pending.thematicValid)
      ) {
        if (chargeBudget(budget, moved)) return false;
        continue;
      }

      scan.pending = null;
      if (pending.canSetext && pending.allSame) {
        emitSetextOrEnqueueJoin(
          scan,
          pending.markerCode === 61 ? 1 : 2,
          pending.lineNumber + 1,
        );
      } else if (pending.thematicValid && pending.markerCount >= 3) {
        if (pending.fromLazy) {
          scan.containers = [...pending.activeContainers];
        }
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.nextLine = pending.lineNumber + 1;
      } else {
        if (pending.fromLazy && scan.paragraph === null) {
          scan.containers = [...pending.activeContainers];
        }
        scan.linkRefCandidate = null;
        enqueueLongParagraphOrPush(
          scan,
          pending.lineNumber,
          pending.lineFrom,
          raw,
          pending.contentStart,
          pending.trimEnd,
          pending.openedNewContainer,
        );
      }
      if (moved > 0 && chargeBudget(budget, moved)) return false;
      continue;
    }

    if (pending.kind === "long-link-ref") {
      const raw = doc.line(pending.lineNumber).text;
      let outcome: "continue" | "await-url" | "no-title" | "with-title" | "fail" =
        "continue";
      let moved = 0;

      while (moved < BUDGET_CHAR_INTERVAL && outcome === "continue") {
        if (pending.phase === "before-url") {
          if (pending.cursor >= pending.trimEnd) {
            outcome = pending.allowAwaitUrlOnEmpty ? "await-url" : "fail";
            break;
          }
          const ch = raw.charCodeAt(pending.cursor);
          if (isSpaceOrTab(ch)) {
            pending.cursor += 1;
            moved += 1;
          } else {
            pending.urlStart = pending.cursor;
            if (ch === 60 /* '<' */) {
              pending.phase = "url-angle";
              pending.cursor += 1;
              moved += 1;
            } else {
              pending.phase = "url-bare";
            }
          }
        } else if (pending.phase === "url-angle") {
          if (pending.cursor >= pending.trimEnd) {
            outcome = "fail";
            break;
          }
          const ch = raw.charCodeAt(pending.cursor);
          pending.cursor += 1;
          moved += 1;
          if (ch === 62 /* '>' */ && !pending.escaped) {
            pending.phase = "after-url";
            pending.wsBeforeTitle = false;
          } else if (ch === 60 /* '<' */ && !pending.escaped) {
            outcome = "fail";
          } else {
            pending.escaped = !pending.escaped && ch === 92;
          }
        } else if (pending.phase === "url-bare") {
          if (pending.cursor >= pending.trimEnd) {
            if (pending.cursor === pending.urlStart || pending.parenDepth !== 0) {
              outcome = "fail";
            } else {
              outcome = "no-title";
            }
            break;
          }
          const ch = raw.charCodeAt(pending.cursor);
          if (isSpaceOrTab(ch)) {
            if (pending.cursor === pending.urlStart || pending.parenDepth !== 0) {
              outcome = "fail";
            } else {
              pending.phase = "after-url";
              pending.wsBeforeTitle = false;
            }
            continue;
          }
          pending.cursor += 1;
          moved += 1;
          if (pending.escaped) {
            pending.escaped = false;
          } else if (ch === 40 /* '(' */) {
            pending.parenDepth += 1;
          } else if (ch === 41 /* ')' */) {
            if (pending.parenDepth === 0) {
              outcome = "fail";
            } else {
              pending.parenDepth -= 1;
            }
          } else if (ch === 92 /* '\\' */) {
            pending.escaped = true;
          }
        } else if (pending.phase === "after-url") {
          if (pending.cursor >= pending.trimEnd) {
            outcome = "no-title";
            break;
          }
          const ch = raw.charCodeAt(pending.cursor);
          if (isSpaceOrTab(ch)) {
            pending.wsBeforeTitle = true;
            pending.cursor += 1;
            moved += 1;
          } else if (!pending.wsBeforeTitle) {
            outcome = "fail";
          } else if (ch === 34 || ch === 39 || ch === 40) {
            pending.titleCloser = ch === 40 ? 41 : ch;
            pending.escaped = false;
            pending.cursor += 1;
            moved += 1;
            pending.phase = "title";
          } else {
            outcome = "fail";
          }
        } else if (pending.phase === "title") {
          if (pending.cursor >= pending.trimEnd) {
            outcome = "fail";
            break;
          }
          const ch = raw.charCodeAt(pending.cursor);
          pending.cursor += 1;
          moved += 1;
          if (pending.escaped) {
            pending.escaped = false;
          } else if (ch === pending.titleCloser) {
            pending.phase = "after-title";
          } else if (ch === 92 /* '\\' */) {
            pending.escaped = true;
          }
        } else {
          // after-title
          if (pending.cursor >= pending.trimEnd) {
            outcome = "with-title";
            break;
          }
          const ch = raw.charCodeAt(pending.cursor);
          if (!isSpaceOrTab(ch)) {
            outcome = "fail";
          } else {
            pending.cursor += 1;
            moved += 1;
          }
        }
      }

      if (outcome === "continue") {
        if (chargeBudget(budget, moved)) return false;
        continue;
      }

      scan.pending = null;
      if (outcome === "no-title" || outcome === "with-title") {
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.linkRefPendingTitle = outcome === "no-title";
        scan.nextLine = pending.lineNumber + 1;
      } else if (outcome === "await-url") {
        scan.linkRefCandidate = {
          stage: "await-url",
          containerDepth: scan.containers.length,
          labelChars: 0,
        };
        enqueueLongParagraphOrPush(
          scan,
          pending.lineNumber,
          pending.lineFrom,
          raw,
          pending.contentStart,
          pending.trimEnd,
          pending.openedNewContainer,
        );
      } else {
        scan.linkRefCandidate = null;
        enqueueLongParagraphOrPush(
          scan,
          pending.lineNumber,
          pending.lineFrom,
          raw,
          pending.contentStart,
          pending.trimEnd,
          pending.openedNewContainer,
        );
      }
      if (moved > 0 && chargeBudget(budget, moved)) return false;
      continue;
    }

    if (pending.kind === "long-html7") {
      const raw = doc.line(pending.lineNumber).text;
      let outcome: "continue" | "match" | "fail" = "continue";
      let moved = 0;

      while (moved < BUDGET_CHAR_INTERVAL && outcome === "continue") {
        if (pending.cursor >= pending.trimEnd) {
          outcome = "fail";
          break;
        }
        const ch = raw.charCodeAt(pending.cursor);
        if (pending.state === "tag-name") {
          if (isAsciiLetter(ch) || isAsciiDigit(ch) || ch === 45 || ch === 95) {
            pending.cursor += 1;
            moved += 1;
          } else {
            pending.state = pending.isClose ? "close-ws" : "attr-ws";
            pending.sawWs = false;
          }
        } else if (pending.state === "close-ws") {
          if (isSpaceOrTab(ch)) {
            pending.cursor += 1;
            moved += 1;
          } else if (ch === 62 /* '>' */ && pending.cursor === pending.trimEnd - 1) {
            outcome = "match";
          } else {
            outcome = "fail";
          }
        } else if (pending.state === "attr-ws") {
          if (isSpaceOrTab(ch)) {
            pending.sawWs = true;
            pending.cursor += 1;
            moved += 1;
          } else if (ch === 62 /* '>' */ && pending.cursor === pending.trimEnd - 1) {
            outcome = "match";
          } else if (
            pending.sawWs &&
            (isAsciiLetter(ch) || ch === 58 || ch === 95)
          ) {
            pending.cursor += 1;
            moved += 1;
            pending.state = "attr-name";
          } else {
            outcome = "fail";
          }
        } else if (pending.state === "attr-name") {
          if (
            isAsciiLetter(ch) ||
            isAsciiDigit(ch) ||
            ch === 95 ||
            ch === 45 ||
            ch === 46
          ) {
            pending.cursor += 1;
            moved += 1;
          } else {
            pending.state = "after-name-ws";
            pending.sawWs = false;
          }
        } else if (pending.state === "after-name-ws") {
          if (isSpaceOrTab(ch)) {
            pending.sawWs = true;
            pending.cursor += 1;
            moved += 1;
          } else if (ch === 61 /* '=' */) {
            pending.cursor += 1;
            moved += 1;
            pending.state = "after-eq-ws";
          } else if (ch === 62 /* '>' */ && pending.cursor === pending.trimEnd - 1) {
            outcome = "match";
          } else if (
            pending.sawWs &&
            (isAsciiLetter(ch) || ch === 58 || ch === 95)
          ) {
            pending.cursor += 1;
            moved += 1;
            pending.state = "attr-name";
          } else {
            outcome = "fail";
          }
        } else if (pending.state === "after-eq-ws") {
          if (isSpaceOrTab(ch)) {
            pending.cursor += 1;
            moved += 1;
          } else if (ch === 34 || ch === 39) {
            pending.quoteCode = ch;
            pending.cursor += 1;
            moved += 1;
            pending.state = "val-quote";
          } else if (
            ch !== 61 &&
            ch !== 60 &&
            ch !== 62 &&
            ch !== 96
          ) {
            pending.cursor += 1;
            moved += 1;
            pending.state = "val-bare";
          } else {
            outcome = "fail";
          }
        } else if (pending.state === "val-quote") {
          pending.cursor += 1;
          moved += 1;
          if (ch === pending.quoteCode) {
            pending.state = "attr-ws";
            pending.sawWs = false;
          }
        } else {
          // val-bare
          if (
            isSpaceOrTab(ch) ||
            ch === 34 ||
            ch === 39 ||
            ch === 61 ||
            ch === 60 ||
            ch === 62 ||
            ch === 96
          ) {
            pending.state = "attr-ws";
            pending.sawWs = false;
          } else {
            pending.cursor += 1;
            moved += 1;
          }
        }
      }

      if (outcome === "continue") {
        if (chargeBudget(budget, moved)) return false;
        continue;
      }

      scan.pending = null;
      if (outcome === "match") {
        scan.htmlBlock = {
          kind: "blank-line",
          containerDepth: scan.containers.length,
        };
        scan.nextLine = pending.lineNumber + 1;
      } else {
        enqueueLongParagraphOrPush(
          scan,
          pending.lineNumber,
          pending.lineFrom,
          raw,
          pending.contentStart,
          pending.trimEnd,
          pending.openedNewContainer,
        );
      }
      if (moved > 0 && chargeBudget(budget, moved)) return false;
      continue;
    }

    if (pending.kind === "long-table-check") {
      if (pending.phase === "header") {
        const raw = doc.line(pending.lineNumber).text;
        let moved = 0;
        while (pending.cursor < pending.trimEnd && moved < BUDGET_CHAR_INTERVAL) {
          const ch = raw.charCodeAt(pending.cursor);
          if (ch === 124 /* '|' */ && !pending.esc) {
            pending.hasPipe = true;
            if (!pending.firstCell || pending.inCell) pending.headerCells += 1;
            pending.firstCell = false;
            pending.inCell = false;
          } else if (pending.esc || !isSpaceOrTab(ch)) {
            pending.inCell = true;
          }
          pending.esc = !pending.esc && ch === 92;
          pending.cursor += 1;
          moved += 1;
        }
        if (pending.cursor < pending.trimEnd) {
          if (chargeBudget(budget, moved)) return false;
          continue;
        }
        if (pending.inCell) pending.headerCells += 1;
        if (!pending.hasPipe) {
          scan.pending = null;
          enqueueLongParagraphOrPush(
            scan,
            pending.lineNumber,
            pending.lineFrom,
            raw,
            pending.contentStart,
            pending.trimEnd,
            pending.fromLazy ? false : pending.openedNewContainer,
          );
          if (moved > 0 && chargeBudget(budget, moved)) return false;
          continue;
        }
        pending.phase = "delim";
        pending.cursor = pending.delimStart;
        if (moved > 0 && chargeBudget(budget, moved)) return false;
      }

      const nextRaw = doc.line(pending.lineNumber + 1).text;
      let moved = 0;
      while (
        pending.cursor < pending.delimEnd &&
        moved < BUDGET_CHAR_INTERVAL &&
        pending.delimValid
      ) {
        if (!stepTableDelimiter(pending, nextRaw.charCodeAt(pending.cursor))) {
          pending.delimValid = false;
          break;
        }
        pending.cursor += 1;
        moved += 1;
      }
      if (pending.cursor < pending.delimEnd && pending.delimValid) {
        if (chargeBudget(budget, moved)) return false;
        continue;
      }

      if (pending.delimValid && pending.delimHasDash) {
        pending.delimCells += 1;
      }
      const isTable =
        pending.delimValid &&
        pending.delimHasPipe &&
        pending.headerCells === pending.delimCells;

      const raw = doc.line(pending.lineNumber).text;
      scan.pending = null;
      if (isTable) {
        if (pending.fromLazy) {
          scan.containers = [...pending.activeContainers];
        }
        scan.linkRefCandidate = null;
        enqueueLongParagraphOrPush(
          scan,
          pending.lineNumber,
          pending.lineFrom,
          raw,
          pending.contentStart,
          pending.trimEnd,
          true,
        );
      } else {
        enqueueLongParagraphOrPush(
          scan,
          pending.lineNumber,
          pending.lineFrom,
          raw,
          pending.contentStart,
          pending.trimEnd,
          pending.fromLazy ? false : pending.openedNewContainer,
        );
      }
      if (moved > 0 && chargeBudget(budget, moved)) return false;
      continue;
    }

    // kind === "long-line-scan": chunked leading indent + trailing trim, then classify.
    const raw = doc.line(pending.lineNumber).text;
    if (pending.phase === "lead-indent") {
      const step = measureIndentBounded(
        raw,
        pending.scanIdx,
        pending.scanCol,
        BUDGET_CHAR_INTERVAL,
      );
      const consumed = step.index - pending.scanIdx;
      pending.scanIdx = step.index;
      pending.scanCol = step.col;
      if (!step.done) {
        if (chargeBudget(budget, consumed)) return false;
        continue;
      }
      if (pending.scanIdx >= raw.length) {
        // Entire long line was whitespace -> treat as blank line.
        scan.containers.length = pending.matchedDepth;
        scan.paragraph = null;
        scan.linkRefCandidate = null;
        scan.linkRefPendingTitle = false;
        scan.pending = null;
        scan.nextLine = pending.lineNumber + 1;
        if (consumed > 0 && chargeBudget(budget, consumed)) return false;
        continue;
      }
      pending.phase = "trim-end";
      if (consumed > 0 && chargeBudget(budget, consumed)) return false;
    }

    if (pending.phase === "trim-end") {
      let moved = 0;
      while (
        pending.trimEnd > pending.scanIdx &&
        moved < BUDGET_CHAR_INTERVAL &&
        isSpaceOrTab(raw.charCodeAt(pending.trimEnd - 1))
      ) {
        pending.trimEnd -= 1;
        moved += 1;
      }
      if (
        pending.trimEnd > pending.scanIdx &&
        isSpaceOrTab(raw.charCodeAt(pending.trimEnd - 1))
      ) {
        if (chargeBudget(budget, moved)) return false;
        continue;
      }
      if (moved > 0 && chargeBudget(budget, moved)) return false;
    }

    const indent = pending.scanCol - pending.baseCol;
    scan.pending = null;
    applyClassifiedLine(
      doc,
      scan,
      pending.lineNumber,
      pending.lineFrom,
      raw,
      pending.scanIdx,
      indent,
      pending.trimEnd,
      pending.openedNewContainer,
      pending.lazyContinueCandidate,
      pending.activeContainers,
    );
  }

  return true;
}

function advanceHeadingScan(
  doc: Text,
  scan: ResumableScanState,
  timeoutMs: number,
): boolean {
  const budget: ScanBudget = {
    deadline: performance.now() + timeoutMs,
    charsProcessed: 0,
  };

  for (;;) {
    if (scan.pending !== null) {
      if (!resumePendingWork(doc, scan, budget)) {
        return false;
      }
    }

    if (scan.nextLine > doc.lines) {
      return true;
    }

    const number = scan.nextLine;

    // Fast-skip lines inside a validated multi-line BlockMath without reading line text.
    if (scan.blockMathEndLine > 0) {
      scan.nextLine += 1;
      if (number >= scan.blockMathEndLine) {
        scan.blockMathEndLine = 0;
      }
      continue;
    }

    const lineObj = doc.line(number);
    const raw = lineObj.text;

    // Check budget before starting a line that would cross BUDGET_CHAR_INTERVAL.
    if (
      budget.charsProcessed > 0 &&
      budget.charsProcessed + raw.length + 1 >= BUDGET_CHAR_INTERVAL
    ) {
      budget.charsProcessed = 0;
      if (performance.now() >= budget.deadline) {
        return false;
      }
    }

    // 1. Active fenced code block: only consume up to fence.containerDepth.
    if (scan.fence !== null) {
      const matched = matchOpenContainers(
        raw,
        scan.containers,
        scan.fence.containerDepth,
      );
      if (matched.matchedDepth < scan.fence.containerDepth) {
        scan.containers.length = matched.matchedDepth;
        scan.fence = null;
      } else {
        const lead = measureIndentBounded(
          raw,
          matched.index,
          matched.col,
          4,
          matched.virtualSpaces,
        );
        if (lead.done && lead.indent <= 3) {
          if (raw.length - lead.index >= BUDGET_CHAR_INTERVAL) {
            scan.pending = {
              kind: "long-fence-close",
              lineNumber: number,
              fenceChar: scan.fence.char,
              fenceLength: scan.fence.length,
              startIdx: lead.index,
              cursor: lead.index,
              trimEnd: raw.length,
              phase: "trim-end",
            };
            continue;
          }
          const rest = trimSpacesTabs(raw.slice(lead.index));
          if (rest.length >= scan.fence.length) {
            let allFenceChar = true;
            for (let i = 0; i < rest.length; i += 1) {
              if (rest[i] !== scan.fence.char) {
                allFenceChar = false;
                break;
              }
            }
            if (allFenceChar) {
              scan.fence = null;
            }
          }
        }
        scan.nextLine += 1;
        if (chargeBudget(budget, raw.length + 1)) return false;
        continue;
      }
    }

    // 2. Active HTML block: exits when its container closes, or on endPattern / blank line.
    if (scan.htmlBlock !== null) {
      const matched = matchOpenContainers(
        raw,
        scan.containers,
        scan.htmlBlock.containerDepth,
      );
      if (matched.matchedDepth < scan.htmlBlock.containerDepth) {
        scan.containers.length = matched.matchedDepth;
        scan.htmlBlock = null;
      } else if (scan.htmlBlock.kind === "blank-line") {
        if (matched.blankStatus === "blank") {
          scan.htmlBlock = null;
          scan.nextLine += 1;
          if (chargeBudget(budget, raw.length + 1)) return false;
          continue;
        }
        if (matched.blankStatus === "unknown") {
          scan.pending = {
            kind: "long-blank-check",
            lineNumber: number,
            cursor: matched.index + BUDGET_CHAR_INTERVAL,
            closeHtmlOnBlank: true,
          };
          if (chargeBudget(budget, BUDGET_CHAR_INTERVAL)) return false;
          continue;
        }
        scan.nextLine += 1;
        if (chargeBudget(budget, raw.length + 1)) return false;
        continue;
      } else {
        if (raw.length - matched.index >= BUDGET_CHAR_INTERVAL) {
          scan.pending = {
            kind: "long-html-end",
            lineNumber: number,
            endPattern: scan.htmlBlock.endPattern!,
            cursor: matched.index,
          };
          continue;
        }
        if (scan.htmlBlock.endPattern!.test(raw.slice(matched.index))) {
          scan.htmlBlock = null;
        }
        scan.nextLine += 1;
        if (chargeBudget(budget, raw.length + 1)) return false;
        continue;
      }
    }

    // 3. Match open containers on this line.
    const openMatch = matchOpenContainers(raw, scan.containers);
    let index = openMatch.index;
    let col = openMatch.col;
    let virtualSpaces = openMatch.virtualSpaces;
    const matchedDepth = openMatch.matchedDepth;

    if (openMatch.blankStatus === "blank") {
      scan.containers.length = matchedDepth;
      scan.paragraph = null;
      scan.linkRefCandidate = null;
      scan.linkRefPendingTitle = false;
      scan.nextLine += 1;
      if (chargeBudget(budget, raw.length + 1)) return false;
      continue;
    }

    // Check Setext underline BEFORE opening new containers (short lines).
    if (
      scan.paragraph !== null &&
      matchedDepth === scan.paragraph.containerDepth &&
      openMatch.blankStatus === "non-blank"
    ) {
      const lead = measureIndentBounded(raw, index, col, 4, virtualSpaces);
      if (lead.done && lead.indent <= 3 && raw.length - lead.index < BUDGET_CHAR_INTERVAL) {
        let trimEnd = raw.length;
        while (trimEnd > lead.index && isSpaceOrTab(raw.charCodeAt(trimEnd - 1))) {
          trimEnd -= 1;
        }
        const setextLevel = parseSetextUnderlineRange(raw, lead.index, trimEnd);
        if (setextLevel !== null) {
          const paraChars = scan.paragraph.totalChars;
          emitSetextOrEnqueueJoin(scan, setextLevel, number + 1);
          if (scan.pending === null && chargeBudget(budget, raw.length + 1 + paraChars)) {
            return false;
          }
          continue;
        }
      }
    }

    // Try opening nested blockquote / list containers starting from `index`.
    let openedNewContainer = false;
    let lazyContinueCandidate = false;
    const previousDepth = scan.containers.length;
    const activeContainers = scan.containers.slice(0, matchedDepth);

    const probe = openNestedContainers(
      raw,
      index,
      col,
      virtualSpaces,
      activeContainers,
      scan.paragraph !== null,
    );
    if (probe.opened.length > 0) {
      openedNewContainer = true;
      scan.containers = [...activeContainers, ...probe.opened];
      index = probe.index;
      col = probe.col;
      virtualSpaces = probe.virtualSpaces;
      scan.paragraph = null;
      scan.linkRefCandidate = null;
      scan.linkRefPendingTitle = false;
    } else if (matchedDepth < previousDepth) {
      lazyContinueCandidate = true;
    }

    // For long lines (or unknown blank status), run leading-indent + trailing-trim chunked.
    if (openMatch.blankStatus === "unknown" || raw.length - index >= BUDGET_CHAR_INTERVAL) {
      scan.pending = {
        kind: "long-line-scan",
        lineNumber: number,
        lineFrom: lineObj.from,
        phase: "lead-indent",
        baseIdx: index,
        baseCol: col,
        scanIdx: index,
        scanCol: col + virtualSpaces,
        trimEnd: raw.length,
        matchedDepth,
        openedNewContainer,
        lazyContinueCandidate,
        activeContainers,
      };
      continue;
    }

    const lead = measureLeadingIndent(raw, index, col, virtualSpaces);
    let trimEnd = raw.length;
    while (trimEnd > lead.index && isSpaceOrTab(raw.charCodeAt(trimEnd - 1))) {
      trimEnd -= 1;
    }

    applyClassifiedLine(
      doc,
      scan,
      number,
      lineObj.from,
      raw,
      lead.index,
      lead.indent,
      trimEnd,
      openedNewContainer,
      lazyContinueCandidate,
      activeContainers,
    );

    if (scan.pending === null && chargeBudget(budget, raw.length + 1)) {
      return false;
    }
  }
}

function headerMarks(node: HeadingNode): HeadingNode[] {
  const marks: HeadingNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "HeaderMark") {
      marks.push(child);
    }
  }
  return marks;
}

function atxText(state: EditorState, node: HeadingNode): string {
  const marks = headerMarks(node);
  const start = marks[0]?.to ?? node.from;
  const end = marks.length > 1 ? marks[marks.length - 1]!.from : node.to;
  return state.doc.sliceString(start, end).trim();
}

function setextText(state: EditorState, node: HeadingNode): string {
  const underline = headerMarks(node)[0];
  const end = underline?.from ?? node.to;
  return state.doc
    .sliceString(node.from, end)
    .split("\n")
    .map((line) => line.replace(/^(?:[ \t]*>[ \t]?)+/, "").trim())
    .join(" ")
    .trim();
}

function readHeadingsFromTree(
  state: EditorState,
  tree: Tree,
): DocumentHeading[] {
  const headings: DocumentHeading[] = [];
  const metadataEnd = frontmatterEnd(state) ?? 0;

  tree.iterate({
    enter(node) {
      if (node.name !== "Document" && node.from < metadataEnd) return false;
      const match = HEADING_NODE.exec(node.name);
      if (!match) {
        return;
      }
      const line = state.doc.lineAt(node.from);
      const level = Number(match[1]) as HeadingLevel;
      headings.push({
        level,
        text: node.name.startsWith("ATX")
          ? atxText(state, node.node)
          : setextText(state, node.node),
        position: line.from,
        line: line.number,
      });
      return false;
    },
  });

  return headings;
}

/**
 * Reads ATX and Setext headings from the document.
 *
 * - Reuses cached final headings per immutable CodeMirror `Text` (shallow copy
 *   in O(headings)), preferring an already-complete `syntaxTree(state)` when
 *   available so authoritative parse results always supersede scan caches.
 * - Uses `syntaxTree(state)` directly when it already covers the full document
 *   or when `timeoutMs <= 0`.
 * - For large unparsed documents with a positive budget, runs an incremental,
 *   resumable line-based CommonMark/GFM/BlockMath heading scanner (without
 *   building temporary Lezer trees or expanding EditorState's syntaxTree),
 *   preserving scan progress in a WeakMap across retries.
 */
export function extractHeadingsWithStatus(
  state: EditorState,
  timeoutMs = SYNTAX_TREE_TIMEOUT_MS,
): HeadingExtraction {
  const cached = headingCache.get(state.doc);
  if (cached?.complete && cached.source === "tree") {
    return { headings: [...cached.headings], complete: true };
  }

  const existing = syntaxTree(state);
  const docLength = state.doc.length;
  if (existing.length >= docLength && syntaxTreeAvailable(state, docLength)) {
    const headings = readHeadingsFromTree(state, existing);
    headingCache.set(state.doc, { complete: true, source: "tree", headings });
    return { headings: [...headings], complete: true };
  }

  if (cached?.complete) {
    return { headings: [...cached.headings], complete: true };
  }
  if (timeoutMs <= 0) {
    return { headings: readHeadingsFromTree(state, existing), complete: false };
  }

  const scan: ResumableScanState =
    cached !== undefined
      ? cached.scan
      : (() => {
          const fm = cachedFrontmatterLines(state.doc);
          return {
            nextLine: fm?.closed ? fm.endLine + 1 : 1,
            containers: [],
            fence: null,
            htmlBlock: null,
            blockMathEndLine: 0,
            paragraph: null,
            linkRefCandidate: null,
            linkRefPendingTitle: false,
            pending: null,
            headings: [],
          };
        })();

  const done = advanceHeadingScan(state.doc, scan, timeoutMs);
  if (done) {
    headingCache.set(state.doc, {
      complete: true,
      source: "scan",
      headings: scan.headings,
    });
    return { headings: [...scan.headings], complete: true };
  }
  headingCache.set(state.doc, { complete: false, scan });
  return { headings: [...scan.headings], complete: false };
}
