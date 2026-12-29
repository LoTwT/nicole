import type { Text } from "@codemirror/state";
import type { DocumentHeading, HeadingLevel } from "./headings";
import { cachedFrontmatterLines } from "./markdown-context";
import { continuationPrefix, continuationStart } from "./rendering/syntax";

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
  stage: "await-label" | "await-url" | "await-title-close";
  readonly containerDepth: number;
  labelChars: number;
  hasNonWs: boolean;
  closer?: number;
}

interface ScanBudget {
  deadline: number;
  charsProcessed: number;
}

type BlankStatus = "blank" | "non-blank" | "unknown";

export interface ResumableScanState {
  readonly headings: DocumentHeading[];
  readonly budget: ScanBudget;
  readonly iter: Generator<void, void, void>;
}

const isSpaceOrTab = (code: number) => code === 32 || code === 9;
const isAsciiLetter = (code: number) =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isAsciiDigit = (code: number) => code >= 48 && code <= 57;

function chargeBudget(budget: ScanBudget, chars: number): boolean {
  budget.charsProcessed += chars;
  if (budget.charsProcessed >= BUDGET_CHAR_INTERVAL) {
    budget.charsProcessed = 0;
    return performance.now() >= budget.deadline;
  }
  return false;
}

function parseAtxPrefix(
  raw: string,
  contentStart: number,
  trimEnd: number,
): { level: HeadingLevel; bodyStart: number } | null {
  if (contentStart >= trimEnd || raw.charCodeAt(contentStart) !== 35) {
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

function matchHtmlBlockTypes1to6(
  raw: string,
  start: number,
  end: number,
): { readonly kind: "end-pattern" | "blank-line"; readonly endPattern?: RegExp } | null {
  if (start >= end || raw.charCodeAt(start) !== 60) return null;
  const head = raw.slice(start, Math.min(end, start + 24));
  if (HTML_TYPE1_OPEN.test(head)) return { kind: "end-pattern", endPattern: HTML_TYPE1_CLOSE };
  if (head.startsWith("<!--")) return { kind: "end-pattern", endPattern: /-->/ };
  if (head.startsWith("<?")) return { kind: "end-pattern", endPattern: /\?>/ };
  if (HTML_TYPE4_OPEN.test(head)) return { kind: "end-pattern", endPattern: />/ };
  if (head.startsWith("<![CDATA[")) return { kind: "end-pattern", endPattern: /\]\]>/ };
  if (HTML_TYPE6_OPEN.test(head)) return { kind: "blank-line" };
  return null;
}

function parseLinkRefLabelPrefix(
  raw: string,
  start: number,
  end: number,
):
  | { readonly kind: "closed"; readonly afterColon: number }
  | { readonly kind: "open"; readonly labelChars: number; readonly hasNonWs: boolean }
  | null {
  if (start >= end || raw.charCodeAt(start) !== 91) return null;
  let pos = start + 1;
  const labelLimit = Math.min(end, pos + 1000);
  let hasNonWs = false;
  let escaped = false;
  while (pos < labelLimit) {
    const ch = raw.charCodeAt(pos);
    if (escaped) {
      escaped = false;
    } else if (ch === 93) {
      if (!hasNonWs) return null;
      pos += 1;
      if (pos >= end || raw.charCodeAt(pos) !== 58) return null;
      return { kind: "closed", afterColon: pos + 1 };
    } else {
      if (!isSpaceOrTab(ch)) hasNonWs = true;
      if (ch === 91) return null;
      if (ch === 92) escaped = true;
    }
    pos += 1;
  }
  if (pos === end && end - (start + 1) <= 1000) {
    return { kind: "open", labelChars: end - (start + 1), hasNonWs };
  }
  return null;
}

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
      if (lead.done && lead.indent <= 3 && raw.charCodeAt(lead.index) === 62) {
        index = lead.index + 1;
        col = lead.col + 1;
        virtualSpaces = 0;
        if (raw.charCodeAt(index) === 32) {
          index += 1;
          col += 1;
        } else if (raw.charCodeAt(index) === 9) {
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
  return { matchedDepth, index, col, virtualSpaces, blankStatus };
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
  if (first === 45 || first === 43 || first === 42) {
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
  if (delim !== 46 && delim !== 41) return null;
  const afterDelim = pos + 1;
  if (afterDelim < end && !isSpaceOrTab(raw.charCodeAt(afterDelim))) return null;
  return {
    listKind: "ordered",
    markerLen: afterDelim - start,
    isOrderedOne: pos - start === 1 && first === 49,
  };
}

function isThematicBreakShort(raw: string, start: number, end: number): boolean {
  if (start >= end) return false;
  const marker = raw.charCodeAt(start);
  if (marker !== 42 && marker !== 45 && marker !== 95) return false;
  let count = 0;
  for (let i = start; i < end; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch === marker) count += 1;
    else if (!isSpaceOrTab(ch)) return false;
  }
  return count >= 3;
}

function openNestedContainers(
  raw: string,
  startIndex: number,
  startCol: number,
  startVirtual: number,
  existingContainers: readonly Container[],
  hasOpenParagraph: boolean,
  siblingListKind?: "bullet" | "ordered",
): { index: number; col: number; virtualSpaces: number; opened: Container[] } {
  let curIdx = startIndex;
  let curCol = startCol;
  let curVirtual = startVirtual;
  const opened: Container[] = [];
  let breaking = hasOpenParagraph;
  let inBullet = hasListKind(existingContainers, "bullet") || siblingListKind === "bullet";
  let inOrdered = hasListKind(existingContainers, "ordered") || siblingListKind === "ordered";

  for (;;) {
    const lead = measureIndentBounded(raw, curIdx, curCol, 4, curVirtual);
    if (!lead.done || lead.indent > 3 || lead.index >= raw.length) break;
    if (raw.charCodeAt(lead.index) === 62) {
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
      if (marker.listKind === "bullet" && raw.length - lead.index < BUDGET_CHAR_INTERVAL) {
        let trimEnd = raw.length;
        while (trimEnd > lead.index && isSpaceOrTab(raw.charCodeAt(trimEnd - 1))) {
          trimEnd -= 1;
        }
        if (isThematicBreakShort(raw, lead.index, trimEnd)) break;
      }

      const afterMarkerIdx = lead.index + marker.markerLen;
      const afterMarkerCol = lead.col + marker.markerLen;
      const spacesAfter = measureIndentBounded(raw, afterMarkerIdx, afterMarkerCol, 5);
      const afterEmpty = spacesAfter.done && spacesAfter.index >= raw.length;

      if (breaking) {
        if (marker.listKind === "bullet") {
          if (!inBullet && afterEmpty) break;
        } else if (!inOrdered && (afterEmpty || !marker.isOrderedOne)) {
          break;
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

function scanLeadingIndentFast(
  raw: string,
  index: number,
  col: number,
  virtualSpaces: number,
): { index: number; indent: number } {
  let i = index;
  let c = col + virtualSpaces;
  const startCol = col;
  const len = raw.length;
  while (i < len) {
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
  return { index: i, indent: c - startCol };
}

function scanTrimEndFast(raw: string, floor: number): number {
  let end = raw.length;
  while (end > floor && isSpaceOrTab(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end;
}

function canStartContainer(raw: string, index: number, col: number, virtualSpaces: number): boolean {
  let i = index;
  let c = col + virtualSpaces;
  const limitCol = col + 3;
  const len = raw.length;
  while (i < len && c <= limitCol) {
    const ch = raw.charCodeAt(i);
    if (ch === 32) {
      c += 1;
      i += 1;
    } else if (ch === 9) {
      c += 4 - (c % 4);
      i += 1;
    } else {
      return ch === 62 || ch === 45 || ch === 42 || ch === 43 || (ch >= 48 && ch <= 57);
    }
  }
  return false;
}

function* scanLeadingIndent(
  raw: string,
  index: number,
  col: number,
  virtualSpaces: number,
  budget: ScanBudget,
): Generator<void, { index: number; indent: number }, void> {
  let i = index;
  let c = col + virtualSpaces;
  const startCol = col;
  while (i < raw.length) {
    const limit = Math.min(raw.length, i + BUDGET_CHAR_INTERVAL);
    const start = i;
    while (i < limit) {
      const ch = raw.charCodeAt(i);
      if (ch === 32) {
        c += 1;
        i += 1;
      } else if (ch === 9) {
        c += 4 - (c % 4);
        i += 1;
      } else {
        return { index: i, indent: c - startCol };
      }
    }
    if (i < raw.length && chargeBudget(budget, i - start)) yield;
  }
  return { index: i, indent: c - startCol };
}

function* scanTrimEnd(
  raw: string,
  floor: number,
  budget: ScanBudget,
): Generator<void, number, void> {
  let end = raw.length;
  while (end > floor) {
    const stop = Math.max(floor, end - BUDGET_CHAR_INTERVAL);
    const start = end;
    while (end > stop && isSpaceOrTab(raw.charCodeAt(end - 1))) {
      end -= 1;
    }
    if (end > stop || end === floor) return end;
    if (chargeBudget(budget, start - end)) yield;
  }
  return end;
}

function* copySliceChunked(
  raw: string,
  start: number,
  end: number,
  budget: ScanBudget,
): Generator<void, string, void> {
  if (end - start < BUDGET_CHAR_INTERVAL) return raw.slice(start, end);
  const chunks: string[] = [];
  for (let pos = start; pos < end; ) {
    const next = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    chunks.push(raw.slice(pos, next));
    pos = next;
    if (chargeBudget(budget, BUDGET_CHAR_INTERVAL)) yield;
  }
  return chunks.join("");
}

function* testEndPatternChunked(
  raw: string,
  start: number,
  end: number,
  pattern: RegExp,
  budget: ScanBudget,
): Generator<void, boolean, void> {
  if (end - start < BUDGET_CHAR_INTERVAL) {
    return pattern.test(raw.slice(start, end));
  }
  for (let pos = start; pos < end; ) {
    const next = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    const windowStart = Math.max(start, pos - 16);
    if (pattern.test(raw.slice(windowStart, next))) return true;
    const scanned = next - pos;
    pos = next;
    if (chargeBudget(budget, scanned)) yield;
  }
  return false;
}

function* parseFenceOpen(
  raw: string,
  start: number,
  end: number,
  budget: ScanBudget,
): Generator<void, { char: string; length: number } | null, void> {
  if (start >= end) return null;
  const ch = raw.charCodeAt(start);
  if (ch !== 96 && ch !== 126) return null;
  let pos = start;
  while (pos < end) {
    const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    const chunkStart = pos;
    while (pos < limit && raw.charCodeAt(pos) === ch) pos += 1;
    if (pos < limit) break;
    if (pos < end && chargeBudget(budget, pos - chunkStart)) yield;
  }
  const length = pos - start;
  if (length < 3) return null;
  if (ch === 96) {
    while (pos < end) {
      const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
      for (let i = pos; i < limit; i += 1) {
        if (raw.charCodeAt(i) === 96) return null;
      }
      const scanned = limit - pos;
      pos = limit;
      if (pos < end && chargeBudget(budget, scanned)) yield;
    }
  }
  return { char: ch === 96 ? "`" : "~", length };
}

function* checkRuleOrSetext(
  raw: string,
  start: number,
  end: number,
  budget: ScanBudget,
): Generator<void, { allSame: boolean; thematic: boolean; marker: number }, void> {
  const marker = raw.charCodeAt(start);
  let allSame = marker === 61 || marker === 45;
  let thematic = marker !== 61;
  let count = 0;
  for (let pos = start; pos < end; ) {
    const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    for (let i = pos; i < limit; i += 1) {
      const ch = raw.charCodeAt(i);
      if (ch === marker) {
        count += 1;
      } else {
        allSame = false;
        if (!isSpaceOrTab(ch)) {
          thematic = false;
          return { allSame: false, thematic: false, marker };
        }
      }
    }
    const scanned = limit - pos;
    pos = limit;
    if (pos < end && chargeBudget(budget, scanned)) yield;
  }
  return { allSame, thematic: thematic && count >= 3, marker };
}

function* isHtmlType7(
  raw: string,
  start: number,
  end: number,
  budget: ScanBudget,
): Generator<void, boolean, void> {
  if (start + 3 > end || raw.charCodeAt(start) !== 60) return false;
  let pos = start + 1;
  const isClose = raw.charCodeAt(pos) === 47;
  if (isClose) pos += 1;
  if (pos >= end || !isAsciiLetter(raw.charCodeAt(pos))) return false;
  pos += 1;
  let stepCount = 0;
  const tick = () => {
    stepCount += 1;
    if (stepCount >= BUDGET_CHAR_INTERVAL) {
      stepCount = 0;
      return chargeBudget(budget, BUDGET_CHAR_INTERVAL);
    }
    return false;
  };
  while (pos < end) {
    const ch = raw.charCodeAt(pos);
    if (isAsciiLetter(ch) || isAsciiDigit(ch) || ch === 45 || ch === 95) {
      pos += 1;
      if (tick()) yield;
    } else {
      break;
    }
  }
  if (isClose) {
    while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) {
      pos += 1;
      if (tick()) yield;
    }
    return pos === end - 1 && raw.charCodeAt(pos) === 62;
  }
  for (;;) {
    const wsStart = pos;
    while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) {
      pos += 1;
      if (tick()) yield;
    }
    if (pos === end - 1 && raw.charCodeAt(pos) === 62) return true;
    if (pos === wsStart || pos >= end) return false;
    const first = raw.charCodeAt(pos);
    if (!isAsciiLetter(first) && first !== 58 && first !== 95) return false;
    pos += 1;
    while (pos < end) {
      const ch = raw.charCodeAt(pos);
      if (isAsciiLetter(ch) || isAsciiDigit(ch) || ch === 95 || ch === 45 || ch === 46) {
        pos += 1;
        if (tick()) yield;
      } else {
        break;
      }
    }
    const afterName = pos;
    while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) {
      pos += 1;
      if (tick()) yield;
    }
    if (pos < end && raw.charCodeAt(pos) === 61) {
      pos += 1;
      while (pos < end && isSpaceOrTab(raw.charCodeAt(pos))) {
        pos += 1;
        if (tick()) yield;
      }
      if (pos >= end) return false;
      const quote = raw.charCodeAt(pos);
      if (quote === 39 || quote === 34) {
        pos += 1;
        while (pos < end && raw.charCodeAt(pos) !== quote) {
          pos += 1;
          if (tick()) yield;
        }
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
          if (tick()) yield;
        }
        if (pos === valStart) return false;
      }
    } else {
      pos = afterName;
    }
  }
}

function* skipSpacesChunked(
  raw: string,
  start: number,
  end: number,
  budget: ScanBudget,
): Generator<void, number, void> {
  let pos = start;
  while (pos < end) {
    const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    const chunkStart = pos;
    while (pos < limit && isSpaceOrTab(raw.charCodeAt(pos))) pos += 1;
    if (pos < limit) break;
    if (pos < end && chargeBudget(budget, pos - chunkStart)) yield;
  }
  return pos;
}

function* scanLinkTitleTail(
  raw: string,
  start: number,
  end: number,
  closer: number,
  budget: ScanBudget,
): Generator<void, "closed" | "open" | null, void> {
  let pos = start;
  let escaped = false;
  while (pos < end) {
    const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    const chunkStart = pos;
    while (pos < limit) {
      const ch = raw.charCodeAt(pos);
      if (escaped) {
        escaped = false;
      } else if (ch === closer) {
        return (yield* skipSpacesChunked(raw, pos + 1, end, budget)) === end
          ? "closed"
          : null;
      } else if (closer === 41 && ch === 40) {
        return null;
      } else if (ch === 92) {
        escaped = true;
      }
      pos += 1;
    }
    if (pos < end && chargeBudget(budget, pos - chunkStart)) yield;
  }
  return "open";
}

function* isStandaloneLinkTitle(
  raw: string,
  start: number,
  end: number,
  budget: ScanBudget,
): Generator<void, { status: "closed" | "open"; closer: number } | null, void> {
  if (start >= end) return null;
  const opener = raw.charCodeAt(start);
  if (opener !== 34 && opener !== 39 && opener !== 40) return null;
  const closer = opener === 40 ? 41 : opener;
  const status = yield* scanLinkTitleTail(raw, start + 1, end, closer, budget);
  return status === null ? null : { status, closer };
}

type LinkRefDestResult =
  | { kind: "empty" | "no-title" | "with-title" }
  | { kind: "open-title"; closer: number }
  | null;

function* parseLinkRefDestAndTitle(
  raw: string,
  start: number,
  end: number,
  allowEmpty: boolean,
  budget: ScanBudget,
): Generator<void, LinkRefDestResult, void> {
  let pos = yield* skipSpacesChunked(raw, start, end, budget);
  if (pos >= end) return allowEmpty ? { kind: "empty" } : null;

  if (raw.charCodeAt(pos) === 60) {
    pos += 1;
    let urlEsc = false;
    let closed = false;
    while (pos < end) {
      const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
      const chunkStart = pos;
      while (pos < limit) {
        const ch = raw.charCodeAt(pos);
        if (ch === 62 && !urlEsc) {
          closed = true;
          pos += 1;
          break;
        }
        if (ch === 60 && !urlEsc) return null;
        urlEsc = !urlEsc && ch === 92;
        pos += 1;
      }
      if (closed) break;
      if (pos < end && chargeBudget(budget, pos - chunkStart)) yield;
    }
    if (!closed) return null;
  } else {
    const urlStart = pos;
    let depth = 0;
    let urlEsc = false;
    let ended = false;
    while (pos < end) {
      const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
      const chunkStart = pos;
      while (pos < limit) {
        const ch = raw.charCodeAt(pos);
        if (isSpaceOrTab(ch)) {
          ended = true;
          break;
        }
        if (urlEsc) {
          urlEsc = false;
        } else if (ch === 40) {
          depth += 1;
        } else if (ch === 41) {
          if (depth === 0) return null;
          depth -= 1;
        } else if (ch === 92) {
          urlEsc = true;
        }
        pos += 1;
      }
      if (ended) break;
      if (pos < end && chargeBudget(budget, pos - chunkStart)) yield;
    }
    if (pos === urlStart || depth !== 0) return null;
  }

  const wsStart = pos;
  pos = yield* skipSpacesChunked(raw, pos, end, budget);
  if (pos >= end) return { kind: "no-title" };
  if (pos === wsStart) return null;

  const title = yield* isStandaloneLinkTitle(raw, pos, end, budget);
  if (title === null) return null;
  return title.status === "closed"
    ? { kind: "with-title" }
    : { kind: "open-title", closer: title.closer };
}

function* countTableCells(
  raw: string,
  start: number,
  end: number,
  budget: ScanBudget,
): Generator<void, { cells: number; hasPipe: boolean }, void> {
  let count = 0;
  let first = true;
  let cellStart = -1;
  let esc = false;
  let hasPipe = false;
  for (let pos = start; pos < end; ) {
    const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    for (let i = pos; i < limit; i += 1) {
      const ch = raw.charCodeAt(i);
      if (ch === 124 && !esc) {
        hasPipe = true;
        if (!first || cellStart > -1) count += 1;
        first = false;
        cellStart = -1;
      } else if (esc || !isSpaceOrTab(ch)) {
        if (cellStart < 0) cellStart = i;
      }
      esc = !esc && ch === 92;
    }
    const scanned = limit - pos;
    pos = limit;
    if (pos < end && chargeBudget(budget, scanned)) yield;
  }
  if (cellStart > -1) count += 1;
  return { cells: count, hasPipe };
}

function* isGfmTableStart(
  doc: Text,
  lineNumber: number,
  raw: string,
  contentStart: number,
  trimEnd: number,
  containers: readonly Container[],
  budget: ScanBudget,
): Generator<void, boolean, void> {
  if (lineNumber >= doc.lines) return false;
  const header = yield* countTableCells(raw, contentStart, trimEnd, budget);
  if (!header.hasPipe) return false;
  const nextLine = doc.line(lineNumber + 1).text;
  const matched = matchOpenContainers(nextLine, containers);
  if (matched.matchedDepth < containers.length || matched.blankStatus === "blank") {
    return false;
  }
  const lead = yield* scanLeadingIndent(
    nextLine,
    matched.index,
    matched.col,
    matched.virtualSpaces,
    budget,
  );
  if (lead.indent > 3 || lead.index >= nextLine.length) return false;
  const nextTrimEnd = yield* scanTrimEnd(nextLine, lead.index, budget);
  if (nextTrimEnd - lead.index < BUDGET_CHAR_INTERVAL) {
    const delim = nextLine.slice(lead.index, nextTrimEnd);
    if (!delim.includes("|") || !TABLE_DELIMITER_ROW.test(delim)) return false;
    const delimCells = yield* countTableCells(delim, 0, delim.length, budget);
    return delimCells.cells === header.cells;
  }
  let state: "start" | "ws" | "colon-open" | "dash" | "colon-close" | "after" = "start";
  let hasDash = false;
  let hasPipe = false;
  let delimCells = 0;
  let first = true;
  let hasToken = false;
  for (let pos = lead.index; pos < nextTrimEnd; ) {
    const limit = Math.min(nextTrimEnd, pos + BUDGET_CHAR_INTERVAL);
    for (let i = pos; i < limit; i += 1) {
      const ch = nextLine.charCodeAt(i);
      if (ch === 124) {
        hasPipe = true;
        if (state === "start") {
          state = "ws";
          first = false;
          continue;
        }
        if (!hasDash) return false;
        delimCells += 1;
        first = false;
        hasDash = false;
        hasToken = false;
        state = "ws";
      } else if (isSpaceOrTab(ch)) {
        if (state === "dash" || state === "colon-close") state = "after";
        else if (state === "start") state = "ws";
        else if (state === "colon-open") return false;
      } else if (ch === 58) {
        hasToken = true;
        if (state === "start" || state === "ws") state = "colon-open";
        else if (state === "dash") state = "colon-close";
        else return false;
      } else if (ch === 45) {
        hasToken = true;
        if (state === "start" || state === "ws" || state === "colon-open" || state === "dash") {
          state = "dash";
          hasDash = true;
        } else {
          return false;
        }
      } else {
        return false;
      }
    }
    const scanned = limit - pos;
    pos = limit;
    if (pos < nextTrimEnd && chargeBudget(budget, scanned)) yield;
  }
  if (hasToken) {
    if (!hasDash) return false;
    delimCells += 1;
  } else if (first) {
    return false;
  }
  return hasPipe && delimCells === header.cells;
}

function* scanDocumentHeadings(
  doc: Text,
  headings: DocumentHeading[],
  budget: ScanBudget,
): Generator<void, void, void> {
  const fm = cachedFrontmatterLines(doc);
  let nextLine = fm?.closed ? fm.endLine + 1 : 1;
  let containers: Container[] = [];
  let fence: FenceState | null = null;
  let htmlBlock: HtmlBlockState | null = null;
  let paragraph: ParagraphState | null = null;
  let linkRefCandidate: LinkRefCandidate | null = null;
  let linkRefPendingTitle = false;

  const pushParagraph = (
    lineNumber: number,
    lineFrom: number,
    text: string,
    newParagraph: boolean,
  ) => {
    if (
      paragraph === null ||
      newParagraph ||
      containers.length !== paragraph.containerDepth
    ) {
      paragraph = {
        containerDepth: containers.length,
        firstLine: lineNumber,
        firstFrom: lineFrom,
        lines: [text],
        totalChars: text.length,
      };
    } else {
      paragraph.lines.push(text);
      paragraph.totalChars += text.length + 1;
    }
  };

  function* emitSetext(level: HeadingLevel): Generator<void, void, void> {
    const para = paragraph!;
    paragraph = null;
    linkRefCandidate = null;
    linkRefPendingTitle = false;
    const parts: string[] = [];
    for (let i = 0; i < para.lines.length; i += 1) {
      const part = para.lines[i]!;
      parts.push(part.trim());
      if (chargeBudget(budget, part.length + 1)) yield;
    }
    headings.push({
      level,
      text: parts.join(" ").trim(),
      position: para.firstFrom,
      line: para.firstLine,
    });
  }

  while (nextLine <= doc.lines) {
    const number = nextLine;
    const lineObj = doc.line(number);
    const raw = lineObj.text;

    if (
      budget.charsProcessed > 0 &&
      budget.charsProcessed + raw.length + 1 >= BUDGET_CHAR_INTERVAL
    ) {
      budget.charsProcessed = 0;
      if (performance.now() >= budget.deadline) yield;
    }

    if (fence !== null) {
      const matched = matchOpenContainers(raw, containers, fence.containerDepth);
      if (matched.matchedDepth < fence.containerDepth) {
        containers.length = matched.matchedDepth;
        fence = null;
      } else {
        const lead = measureIndentBounded(raw, matched.index, matched.col, 4, matched.virtualSpaces);
        if (lead.done && lead.indent <= 3) {
          const trimEnd = yield* scanTrimEnd(raw, lead.index, budget);
          if (trimEnd - lead.index >= fence.length) {
            const fenceCode = fence.char.charCodeAt(0);
            let allFenceChar = true;
            for (let pos = lead.index; pos < trimEnd; ) {
              const limit = Math.min(trimEnd, pos + BUDGET_CHAR_INTERVAL);
              for (let i = pos; i < limit; i += 1) {
                if (raw.charCodeAt(i) !== fenceCode) {
                  allFenceChar = false;
                  break;
                }
              }
              if (!allFenceChar) break;
              const scanned = limit - pos;
              pos = limit;
              if (pos < trimEnd && chargeBudget(budget, scanned)) yield;
            }
            if (allFenceChar) fence = null;
          }
        }
        nextLine = number + 1;
        if (chargeBudget(budget, raw.length + 1)) yield;
        continue;
      }
    }

    if (htmlBlock !== null) {
      const matched = matchOpenContainers(raw, containers, htmlBlock.containerDepth);
      if (matched.matchedDepth < htmlBlock.containerDepth) {
        containers.length = matched.matchedDepth;
        htmlBlock = null;
      } else if (htmlBlock.kind === "blank-line") {
        let isBlank = matched.blankStatus === "blank";
        if (matched.blankStatus === "unknown") {
          isBlank = true;
          for (let pos = matched.index + BUDGET_CHAR_INTERVAL; pos < raw.length; ) {
            const limit = Math.min(raw.length, pos + BUDGET_CHAR_INTERVAL);
            for (let i = pos; i < limit; i += 1) {
              if (!isSpaceOrTab(raw.charCodeAt(i))) {
                isBlank = false;
                break;
              }
            }
            if (!isBlank) break;
            const scanned = limit - pos;
            pos = limit;
            if (pos < raw.length && chargeBudget(budget, scanned)) yield;
          }
        }
        if (isBlank) htmlBlock = null;
        nextLine = number + 1;
        if (chargeBudget(budget, raw.length + 1)) yield;
        continue;
      } else {
        if (yield* testEndPatternChunked(raw, matched.index, raw.length, htmlBlock.endPattern!, budget)) {
          htmlBlock = null;
        }
        nextLine = number + 1;
        if (chargeBudget(budget, raw.length + 1)) yield;
        continue;
      }
    }

    const openMatch =
      containers.length === 0
        ? {
            matchedDepth: 0,
            index: 0,
            col: 0,
            virtualSpaces: 0,
            blankStatus: (raw.length === 0 ? "blank" : "non-blank") as BlankStatus,
          }
        : matchOpenContainers(raw, containers);
    let index = openMatch.index;
    let col = openMatch.col;
    let virtualSpaces = openMatch.virtualSpaces;
    const matchedDepth = openMatch.matchedDepth;

    if (openMatch.blankStatus === "blank") {
      containers.length = matchedDepth;
      paragraph = null;
      linkRefCandidate = null;
      linkRefPendingTitle = false;
      nextLine = number + 1;
      if (chargeBudget(budget, raw.length + 1)) yield;
      continue;
    }

    let openedNewContainer = false;
    let lazyContinueCandidate = false;
    const previousDepth = containers.length;
    const activeContainers =
      matchedDepth === previousDepth ? containers : containers.slice(0, matchedDepth);
    const siblingContainer =
      matchedDepth < previousDepth ? containers[matchedDepth] : undefined;
    const siblingListKind =
      siblingContainer?.kind === "list" ? siblingContainer.listKind : undefined;

    if (canStartContainer(raw, index, col, virtualSpaces)) {
      const probe = openNestedContainers(
        raw,
        index,
        col,
        virtualSpaces,
        activeContainers,
        paragraph !== null,
        siblingListKind,
      );
      if (probe.opened.length > 0) {
        openedNewContainer = true;
        containers = [...activeContainers, ...probe.opened];
        index = probe.index;
        col = probe.col;
        virtualSpaces = probe.virtualSpaces;
        paragraph = null;
        linkRefCandidate = null;
        linkRefPendingTitle = false;
      } else if (matchedDepth < previousDepth) {
        lazyContinueCandidate = true;
      }
    } else if (matchedDepth < previousDepth) {
      lazyContinueCandidate = true;
    }

    const shortLine = raw.length < BUDGET_CHAR_INTERVAL;
    const lead = shortLine
      ? scanLeadingIndentFast(raw, index, col, virtualSpaces)
      : yield* scanLeadingIndent(raw, index, col, virtualSpaces, budget);
    const contentStart = lead.index;
    const indent = lead.indent;
    const trimEnd = shortLine
      ? scanTrimEndFast(raw, contentStart)
      : yield* scanTrimEnd(raw, contentStart, budget);
    const isBlankContent = contentStart >= trimEnd;

    if (lazyContinueCandidate) {
      if (isBlankContent) {
        containers = [...activeContainers];
        paragraph = null;
        linkRefCandidate = null;
        linkRefPendingTitle = false;
        nextLine = number + 1;
        if (chargeBudget(budget, raw.length + 1)) yield;
        continue;
      }
      let interrupts = false;
      if (indent <= 3) {
        if (
          parseAtxPrefix(raw, contentStart, trimEnd) !== null ||
          matchHtmlBlockTypes1to6(raw, contentStart, trimEnd) !== null
        ) {
          interrupts = true;
        } else {
          const first = raw.charCodeAt(contentStart);
          if (first === 96 || first === 126) {
            interrupts = (yield* parseFenceOpen(raw, contentStart, trimEnd, budget)) !== null;
          } else if (first === 42 || first === 45 || first === 95) {
            interrupts = (yield* checkRuleOrSetext(raw, contentStart, trimEnd, budget)).thematic;
          }
          if (!interrupts && paragraph !== null && raw.indexOf("|", contentStart) !== -1) {
            interrupts = yield* isGfmTableStart(doc, number, raw, contentStart, trimEnd, activeContainers, budget);
          }
        }
      }
      if (!interrupts && paragraph !== null) {
        linkRefCandidate = null;
        const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
        pushParagraph(number, lineObj.from, text, false);
        nextLine = number + 1;
        if (chargeBudget(budget, raw.length + 1)) yield;
        continue;
      }
      containers = [...activeContainers];
      paragraph = null;
      linkRefCandidate = null;
      linkRefPendingTitle = false;
    }

    if (isBlankContent) {
      paragraph = null;
      linkRefCandidate = null;
      linkRefPendingTitle = false;
      nextLine = number + 1;
      if (chargeBudget(budget, raw.length + 1)) yield;
      continue;
    }

    if (linkRefPendingTitle) {
      linkRefPendingTitle = false;
      if (paragraph === null && !openedNewContainer && indent <= 3) {
        const standaloneTitle = yield* isStandaloneLinkTitle(raw, contentStart, trimEnd, budget);
        if (standaloneTitle?.status === "closed") {
          nextLine = number + 1;
          if (chargeBudget(budget, raw.length + 1)) yield;
          continue;
        }
      }
    }

    if (indent >= 4 && paragraph === null) {
      linkRefCandidate = null;
      nextLine = number + 1;
      if (chargeBudget(budget, raw.length + 1)) yield;
      continue;
    }

    if (indent <= 3) {
      const firstCh = raw.charCodeAt(contentStart);

      if (
        paragraph === null &&
        trimEnd - contentStart >= 2 &&
        firstCh === 36 &&
        raw.charCodeAt(contentStart + 1) === 36
      ) {
        const restAfterOpen = raw.length < BUDGET_CHAR_INTERVAL
          ? raw.slice(contentStart + 2)
          : null;
        const sameLineAt = restAfterOpen !== null ? restAfterOpen.lastIndexOf("$$") : -1;
        const isSameLineMath =
          (sameLineAt >= 0 && restAfterOpen!.slice(sameLineAt + 2).trim() === "") ||
          (restAfterOpen === null &&
            trimEnd - contentStart >= 4 &&
            raw.charCodeAt(trimEnd - 2) === 36 &&
            raw.charCodeAt(trimEnd - 1) === 36);
        if (isSameLineMath) {
          nextLine = number + 1;
          if (chargeBudget(budget, raw.length + 1)) yield;
          continue;
        }
        const isOnlyOpenMath =
          restAfterOpen !== null
            ? restAfterOpen.trim() === ""
            : trimEnd - contentStart === 2;
        if (isOnlyOpenMath) {
          const mathPrefix = continuationPrefix(raw.slice(0, index));
          const limitOffset = Math.min(doc.length, lineObj.from + contentStart + BLOCK_MATH_LOOKAHEAD_CHARS);
          let closedAt = 0;
          for (let probeLine = number + 1; probeLine <= doc.lines; probeLine += 1) {
            const pObj = doc.line(probeLine);
            if (pObj.to > limitOffset) break;
            const pStart = continuationStart(pObj.text, mathPrefix);
            if (pStart === null) break;
            if (/^ {0,3}\$\$[ \t]*\r?$/.test(pObj.text.slice(pStart))) {
              closedAt = probeLine;
              if (chargeBudget(budget, pObj.length + 1)) yield;
              break;
            }
            if (chargeBudget(budget, pObj.length + 1)) yield;
          }
          if (closedAt > 0) {
            paragraph = null;
            nextLine = closedAt + 1;
            continue;
          }
          pushParagraph(number, lineObj.from, "$$", true);
          nextLine = number + 1;
          continue;
        }
      }

      if (firstCh === 96 || firstCh === 126) {
        const fenceOpen = yield* parseFenceOpen(raw, contentStart, trimEnd, budget);
        if (fenceOpen !== null) {
          fence = {
            char: fenceOpen.char,
            length: fenceOpen.length,
            containerDepth: containers.length,
          };
          paragraph = null;
          linkRefCandidate = null;
          nextLine = number + 1;
          if (chargeBudget(budget, raw.length + 1)) yield;
          continue;
        }
      }

      if (firstCh === 60) {
        const html16 = matchHtmlBlockTypes1to6(raw, contentStart, trimEnd);
        if (html16 !== null) {
          paragraph = null;
          linkRefCandidate = null;
          if (html16.kind === "blank-line") {
            htmlBlock = { kind: "blank-line", containerDepth: containers.length };
          } else {
            const closedOnSameLine = yield* testEndPatternChunked(
              raw,
              contentStart,
              trimEnd,
              html16.endPattern!,
              budget,
            );
            if (!closedOnSameLine) {
              htmlBlock = {
                kind: "end-pattern",
                endPattern: html16.endPattern,
                containerDepth: containers.length,
              };
            }
          }
          nextLine = number + 1;
          if (chargeBudget(budget, raw.length + 1)) yield;
          continue;
        }
        if (paragraph === null && (yield* isHtmlType7(raw, contentStart, trimEnd, budget))) {
          htmlBlock = { kind: "blank-line", containerDepth: containers.length };
          nextLine = number + 1;
          if (chargeBudget(budget, raw.length + 1)) yield;
          continue;
        }
      }

      const atxPrefix = parseAtxPrefix(raw, contentStart, trimEnd);
      if (atxPrefix !== null) {
        paragraph = null;
        linkRefCandidate = null;
        let start = atxPrefix.bodyStart;
        while (start < trimEnd) {
          const limit = Math.min(trimEnd, start + BUDGET_CHAR_INTERVAL);
          const chunkStart = start;
          while (start < limit && isSpaceOrTab(raw.charCodeAt(start))) start += 1;
          if (start < limit) break;
          if (start < trimEnd && chargeBudget(budget, start - chunkStart)) yield;
        }
        let end = trimEnd;
        let hashEnd = end;
        while (hashEnd > start) {
          const stop = Math.max(start, hashEnd - BUDGET_CHAR_INTERVAL);
          const chunkStart = hashEnd;
          while (hashEnd > stop && raw.charCodeAt(hashEnd - 1) === 35) hashEnd -= 1;
          if (hashEnd > stop) break;
          if (hashEnd > start && chargeBudget(budget, chunkStart - hashEnd)) yield;
        }
        if (hashEnd < end) {
          if (hashEnd === start) {
            end = start;
          } else if (isSpaceOrTab(raw.charCodeAt(hashEnd - 1))) {
            end = hashEnd;
            while (end > start) {
              const stop = Math.max(start, end - BUDGET_CHAR_INTERVAL);
              const chunkStart = end;
              while (end > stop && isSpaceOrTab(raw.charCodeAt(end - 1))) end -= 1;
              if (end > stop) break;
              if (end > start && chargeBudget(budget, chunkStart - end)) yield;
            }
          }
        }
        const text = (yield* copySliceChunked(raw, start, end, budget)).trim();
        headings.push({
          level: atxPrefix.level,
          text,
          position: lineObj.from,
          line: number,
        });
        nextLine = number + 1;
        if (chargeBudget(budget, raw.length + 1)) yield;
        continue;
      }

      if (firstCh === 61 || firstCh === 45 || firstCh === 42 || firstCh === 95) {
        const currentParagraph = paragraph as ParagraphState | null;
        const canSetext =
          (firstCh === 61 || firstCh === 45) &&
          currentParagraph !== null &&
          !openedNewContainer &&
          !lazyContinueCandidate &&
          containers.length === currentParagraph.containerDepth;
        const rule = yield* checkRuleOrSetext(raw, contentStart, trimEnd, budget);
        if (canSetext && rule.allSame) {
          yield* emitSetext(firstCh === 61 ? 1 : 2);
          nextLine = number + 1;
          if (chargeBudget(budget, raw.length + 1)) yield;
          continue;
        }
        if (rule.thematic) {
          paragraph = null;
          linkRefCandidate = null;
          nextLine = number + 1;
          if (chargeBudget(budget, raw.length + 1)) yield;
          continue;
        }
      }

      if (
        linkRefCandidate !== null &&
        !openedNewContainer &&
        containers.length === linkRefCandidate.containerDepth
      ) {
        const cand = linkRefCandidate;
        if (cand.stage === "await-title-close") {
          const titleStatus = yield* scanLinkTitleTail(raw, contentStart, trimEnd, cand.closer!, budget);
          if (titleStatus === "closed") {
            paragraph = null;
            linkRefCandidate = null;
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          }
          if (titleStatus === "open") {
            const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
            if (paragraph !== null) pushParagraph(number, lineObj.from, text, false);
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          }
          linkRefCandidate = null;
        } else if (cand.stage === "await-url") {
          linkRefCandidate = null;
          const dest = yield* parseLinkRefDestAndTitle(raw, contentStart, trimEnd, false, budget);
          if (dest !== null) {
            if (dest.kind === "open-title") {
              linkRefCandidate = {
                stage: "await-title-close",
                containerDepth: containers.length,
                labelChars: 0,
                hasNonWs: true,
                closer: dest.closer,
              };
              const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
              pushParagraph(number, lineObj.from, text, false);
            } else {
              paragraph = null;
              linkRefPendingTitle = dest.kind === "no-title";
            }
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          }
        } else {
          const maxRemaining = Math.max(0, 1000 - cand.labelChars);
          const searchLimit = Math.min(trimEnd, contentStart + maxRemaining);
          let pos = contentStart;
          let escaped = false;
          let closedAt = -1;
          let failed = false;
          let hasNonWs = cand.hasNonWs;
          while (pos < searchLimit) {
            const ch = raw.charCodeAt(pos);
            if (escaped) escaped = false;
            else if (ch === 93) {
              if (!hasNonWs) {
                failed = true;
                break;
              }
              closedAt = pos;
              break;
            } else {
              if (!isSpaceOrTab(ch)) hasNonWs = true;
              if (ch === 91) {
                failed = true;
                break;
              }
              if (ch === 92) {
                escaped = true;
              }
            }
            pos += 1;
          }
          if (closedAt >= 0 && closedAt + 1 < trimEnd && raw.charCodeAt(closedAt + 1) === 58) {
            const dest = yield* parseLinkRefDestAndTitle(raw, closedAt + 2, trimEnd, true, budget);
            if (dest?.kind === "empty") {
              cand.stage = "await-url";
              cand.hasNonWs = hasNonWs;
              const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
              pushParagraph(number, lineObj.from, text, false);
              nextLine = number + 1;
              if (chargeBudget(budget, raw.length + 1)) yield;
              continue;
            }
            if (dest?.kind === "open-title") {
              linkRefCandidate = {
                stage: "await-title-close",
                containerDepth: containers.length,
                labelChars: 0,
                hasNonWs: true,
                closer: dest.closer,
              };
              const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
              pushParagraph(number, lineObj.from, text, false);
              nextLine = number + 1;
              if (chargeBudget(budget, raw.length + 1)) yield;
              continue;
            }
            linkRefCandidate = null;
            if (dest !== null) {
              paragraph = null;
              linkRefPendingTitle = dest.kind === "no-title";
              nextLine = number + 1;
              if (chargeBudget(budget, raw.length + 1)) yield;
              continue;
            }
          } else if (!failed && pos === trimEnd && cand.labelChars + (trimEnd - contentStart) + 1 <= 1000) {
            cand.labelChars += trimEnd - contentStart + 1;
            cand.hasNonWs = hasNonWs;
            const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
            pushParagraph(number, lineObj.from, text, false);
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          } else {
            linkRefCandidate = null;
          }
        }
      }

      if (paragraph === null && firstCh === 91) {
        const label = parseLinkRefLabelPrefix(raw, contentStart, trimEnd);
        if (label !== null) {
          if (label.kind === "open") {
            linkRefCandidate = {
              stage: "await-label",
              containerDepth: containers.length,
              labelChars: label.labelChars + 1,
              hasNonWs: label.hasNonWs,
            };
            const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
            pushParagraph(number, lineObj.from, text, openedNewContainer);
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          }
          const dest = yield* parseLinkRefDestAndTitle(raw, label.afterColon, trimEnd, true, budget);
          if (dest?.kind === "empty") {
            linkRefCandidate = {
              stage: "await-url",
              containerDepth: containers.length,
              labelChars: 0,
              hasNonWs: true,
            };
            const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
            pushParagraph(number, lineObj.from, text, openedNewContainer);
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          }
          if (dest?.kind === "open-title") {
            linkRefCandidate = {
              stage: "await-title-close",
              containerDepth: containers.length,
              labelChars: 0,
              hasNonWs: true,
              closer: dest.closer,
            };
            const text = yield* copySliceChunked(raw, contentStart, trimEnd, budget);
            pushParagraph(number, lineObj.from, text, openedNewContainer);
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          }
          if (dest !== null) {
            linkRefPendingTitle = dest.kind === "no-title";
            nextLine = number + 1;
            if (chargeBudget(budget, raw.length + 1)) yield;
            continue;
          }
        }
      }

      if (
        paragraph !== null &&
        raw.indexOf("|", contentStart) !== -1 &&
        (yield* isGfmTableStart(doc, number, raw, contentStart, trimEnd, containers, budget))
      ) {
        linkRefCandidate = null;
        const text = shortLine
          ? raw.slice(contentStart, trimEnd)
          : yield* copySliceChunked(raw, contentStart, trimEnd, budget);
        pushParagraph(number, lineObj.from, text, true);
        nextLine = number + 1;
        if (chargeBudget(budget, raw.length + 1)) yield;
        continue;
      }
    }

    linkRefCandidate = null;
    const text = shortLine
      ? raw.slice(contentStart, trimEnd)
      : yield* copySliceChunked(raw, contentStart, trimEnd, budget);
    pushParagraph(number, lineObj.from, text, openedNewContainer);
    nextLine = number + 1;
    if (chargeBudget(budget, raw.length + 1)) yield;
  }
}

export function createHeadingScanState(doc: Text): ResumableScanState {
  const headings: DocumentHeading[] = [];
  const budget: ScanBudget = { deadline: 0, charsProcessed: 0 };
  return {
    headings,
    budget,
    iter: scanDocumentHeadings(doc, headings, budget),
  };
}

export function advanceHeadingScan(
  _doc: Text,
  scan: ResumableScanState,
  timeoutMs: number,
): boolean {
  scan.budget.deadline = performance.now() + timeoutMs;
  scan.budget.charsProcessed = 0;
  return scan.iter.next().done === true;
}
