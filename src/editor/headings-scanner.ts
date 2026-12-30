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

type Container =
  | { readonly kind: "quote" }
  | { readonly kind: "list"; readonly listKind: "bullet" | "ordered"; readonly contentCol: number };
type BlankStatus = "blank" | "non-blank" | "unknown";
type ScanGen<T = void> = Generator<void, T, void>;

interface FenceState { readonly char: string; readonly length: number; readonly containerDepth: number }
interface HtmlBlockState { readonly kind: "end-pattern" | "blank-line"; readonly endPattern?: RegExp; readonly containerDepth: number }
interface ParagraphState { readonly containerDepth: number; readonly firstLine: number; readonly firstFrom: number; readonly lines: string[] }
interface LinkRefCandidate {
  stage: "await-label" | "await-url" | "await-title-close";
  readonly containerDepth: number;
  labelChars: number;
  hasNonWs: boolean;
  closer?: number;
}
interface ScanBudget { deadline: number; charsProcessed: number }

export interface ResumableScanState {
  readonly headings: DocumentHeading[];
  readonly budget: ScanBudget;
  readonly iter: ScanGen;
}

const isSpaceOrTab = (c: number) => c === 32 || c === 9;
const isAsciiLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isAsciiDigit = (c: number) => c >= 48 && c <= 57;

function chargeBudget(budget: ScanBudget, chars: number): boolean {
  budget.charsProcessed += chars;
  if (budget.charsProcessed < BUDGET_CHAR_INTERVAL) return false;
  budget.charsProcessed = 0;
  return performance.now() >= budget.deadline;
}

function* scanWhile(raw: string, start: number, end: number, pred: (c: number) => boolean, budget: ScanBudget): ScanGen<number> {
  let pos = start;
  while (pos < end) {
    const limit = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    const chunkStart = pos;
    while (pos < limit && pred(raw.charCodeAt(pos))) pos++;
    if (pos < limit) break;
    if (pos < end && chargeBudget(budget, pos - chunkStart)) yield;
  }
  return pos;
}

function* scanBackWhile(raw: string, fromEnd: number, floor: number, pred: (c: number) => boolean, budget: ScanBudget): ScanGen<number> {
  let end = fromEnd;
  while (end > floor) {
    const stop = Math.max(floor, end - BUDGET_CHAR_INTERVAL);
    const start = end;
    while (end > stop && pred(raw.charCodeAt(end - 1))) end--;
    if (end > stop || end === floor) return end;
    if (chargeBudget(budget, start - end)) yield;
  }
  return end;
}

function* sliceCharged(raw: string, start: number, end: number, budget: ScanBudget): ScanGen<string> {
  if (end - start >= BUDGET_CHAR_INTERVAL) {
    for (let pos = start; pos < end; pos += BUDGET_CHAR_INTERVAL) {
      if (chargeBudget(budget, BUDGET_CHAR_INTERVAL)) yield;
    }
  }
  return raw.slice(start, end);
}

function parseAtxPrefix(raw: string, contentStart: number, trimEnd: number) {
  if (contentStart >= trimEnd || raw.charCodeAt(contentStart) !== 35) return null;
  let pos = contentStart;
  while (pos < trimEnd && raw.charCodeAt(pos) === 35 && pos - contentStart <= 6) pos++;
  const hashes = pos - contentStart;
  return hashes < 1 || hashes > 6 || (pos < trimEnd && !isSpaceOrTab(raw.charCodeAt(pos)))
    ? null
    : { level: hashes as HeadingLevel, bodyStart: pos };
}

function matchHtmlBlockTypes1to6(raw: string, start: number, end: number) {
  if (start >= end || raw.charCodeAt(start) !== 60) return null;
  const head = raw.slice(start, Math.min(end, start + 24));
  if (HTML_TYPE1_OPEN.test(head)) return { kind: "end-pattern" as const, endPattern: HTML_TYPE1_CLOSE };
  if (head.startsWith("<!--")) return { kind: "end-pattern" as const, endPattern: /-->/ };
  if (head.startsWith("<?")) return { kind: "end-pattern" as const, endPattern: /\?>/ };
  if (HTML_TYPE4_OPEN.test(head)) return { kind: "end-pattern" as const, endPattern: />/ };
  if (head.startsWith("<![CDATA[")) return { kind: "end-pattern" as const, endPattern: /\]\]>/ };
  return HTML_TYPE6_OPEN.test(head) ? { kind: "blank-line" as const } : null;
}

function scanLinkLabelSegment(raw: string, start: number, end: number, maxChars: number, initialHasNonWs: boolean) {
  const limit = Math.min(end, start + Math.max(0, maxChars));
  let pos = start;
  let hasNonWs = initialHasNonWs;
  let escaped = false;
  while (pos < limit) {
    const ch = raw.charCodeAt(pos);
    if (escaped) escaped = false;
    else if (ch === 93) {
      return hasNonWs && pos + 1 < end && raw.charCodeAt(pos + 1) === 58
        ? { kind: "closed" as const, afterColon: pos + 2 }
        : null;
    } else {
      if (!isSpaceOrTab(ch)) hasNonWs = true;
      if (ch === 91) return null;
      if (ch === 92) escaped = true;
    }
    pos++;
  }
  return pos === end && end - start <= maxChars ? { kind: "open" as const, scannedChars: end - start, hasNonWs } : null;
}

function advanceColumns(raw: string, index: number, col: number, virtualSpaces: number, maxCols: number) {
  const use = Math.min(Math.max(0, virtualSpaces), maxCols);
  let i = index, c = col + use, v = virtualSpaces - use, consumed = use;
  while (i < raw.length && consumed < maxCols) {
    const ch = raw.charCodeAt(i);
    if (ch === 32) { c++; i++; consumed++; }
    else if (ch === 9) {
      const tabW = 4 - (c % 4);
      const need = maxCols - consumed;
      i++;
      if (tabW <= need) { c += tabW; consumed += tabW; }
      else { c += need; consumed += need; v = tabW - need; break; }
    } else break;
  }
  return { index: i, col: c, virtualSpaces: v, consumed };
}

function measureIndentBounded(raw: string, index: number, col: number, maxChars: number, virtualSpaces = 0) {
  let i = index, c = col + virtualSpaces;
  const limit = Math.min(raw.length, index + maxChars);
  while (i < limit) {
    const ch = raw.charCodeAt(i);
    if (ch === 32) c++;
    else if (ch === 9) c += 4 - (c % 4);
    else return { index: i, col: c, indent: c - col, done: true };
    i++;
  }
  return { index: i, col: c, indent: c - col, done: i >= raw.length };
}

function* scanLeadingIndent(raw: string, index: number, col: number, virtualSpaces: number, budget: ScanBudget): ScanGen<{ index: number; indent: number }> {
  let step = measureIndentBounded(raw, index, col, BUDGET_CHAR_INTERVAL, virtualSpaces);
  let totalIndent = step.indent;
  while (!step.done) {
    if (chargeBudget(budget, BUDGET_CHAR_INTERVAL)) yield;
    step = measureIndentBounded(raw, step.index, step.col, BUDGET_CHAR_INTERVAL);
    totalIndent += step.indent;
  }
  return { index: step.index, indent: totalIndent };
}

function consumeQuoteMarker(raw: string, quoteIndex: number, quoteCol: number) {
  let index = quoteIndex + 1, col = quoteCol + 1, virtualSpaces = 0;
  if (raw.charCodeAt(index) === 32) { index++; col++; }
  else if (raw.charCodeAt(index) === 9) { const tabW = 4 - (col % 4); index++; col++; virtualSpaces = tabW - 1; }
  return { index, col, virtualSpaces };
}

function matchOpenContainers(raw: string, containers: readonly Container[], maxDepth = containers.length) {
  let index = 0, col = 0, virtualSpaces = 0, matchedDepth = 0;
  for (let d = 0; d < maxDepth; d++) {
    const container = containers[d]!;
    if (container.kind === "quote") {
      const lead = measureIndentBounded(raw, index, col, 4, virtualSpaces);
      if (!lead.done || lead.indent > 3 || raw.charCodeAt(lead.index) !== 62) break;
      ({ index, col, virtualSpaces } = consumeQuoteMarker(raw, lead.index, lead.col));
      matchedDepth++;
      continue;
    }
    const step = advanceColumns(raw, index, col, virtualSpaces, container.contentCol);
    if (step.consumed >= container.contentCol) {
      ({ index, col, virtualSpaces } = step);
      matchedDepth++;
      continue;
    }
    const rest = measureIndentBounded(raw, step.index, step.col, BUDGET_CHAR_INTERVAL, step.virtualSpaces);
    if (rest.done && rest.index >= raw.length) {
      return { matchedDepth: maxDepth, index: rest.index, col: rest.col, virtualSpaces: 0, blankStatus: "blank" as BlankStatus };
    }
    break;
  }
  const tail = measureIndentBounded(raw, index, col, BUDGET_CHAR_INTERVAL, virtualSpaces);
  const blankStatus: BlankStatus = !tail.done ? "unknown" : tail.index >= raw.length ? "blank" : "non-blank";
  return { matchedDepth, index, col, virtualSpaces, blankStatus };
}

function parseListMarker(raw: string, start: number, end: number) {
  if (start >= end) return null;
  const first = raw.charCodeAt(start);
  if (first === 45 || first === 43 || first === 42) {
    return start + 1 === end || isSpaceOrTab(raw.charCodeAt(start + 1))
      ? { listKind: "bullet" as const, markerLen: 1, isOrderedOne: false }
      : null;
  }
  if (!isAsciiDigit(first)) return null;
  let pos = start;
  while (pos < end && isAsciiDigit(raw.charCodeAt(pos)) && pos - start < 9) pos++;
  const delim = pos < end ? raw.charCodeAt(pos) : 0;
  if ((delim !== 46 && delim !== 41) || (pos + 1 < end && !isSpaceOrTab(raw.charCodeAt(pos + 1)))) return null;
  return { listKind: "ordered" as const, markerLen: pos + 1 - start, isOrderedOne: pos - start === 1 && first === 49 };
}

function* openNestedContainers(
  raw: string,
  startIndex: number,
  startCol: number,
  startVirtual: number,
  existing: readonly Container[],
  hasOpenParagraph: boolean,
  budget: ScanBudget,
  siblingListKind?: "bullet" | "ordered",
): ScanGen<{ index: number; col: number; virtualSpaces: number; opened: Container[] }> {
  let curIdx = startIndex, curCol = startCol, curVirtual = startVirtual;
  let bad42 = -1, bad45 = -1, bad95 = -1;
  const opened: Container[] = [];
  let breaking = hasOpenParagraph;
  let inBullet = existing.some((c) => c.kind === "list" && c.listKind === "bullet") || siblingListKind === "bullet";
  let inOrdered = existing.some((c) => c.kind === "list" && c.listKind === "ordered") || siblingListKind === "ordered";

  for (;;) {
    const prevIdx = curIdx;
    const lead = measureIndentBounded(raw, curIdx, curCol, 4, curVirtual);
    if (!lead.done || lead.indent > 3 || lead.index >= raw.length) break;
    if (raw.charCodeAt(lead.index) === 62) {
      ({ index: curIdx, col: curCol, virtualSpaces: curVirtual } = consumeQuoteMarker(raw, lead.index, lead.col));
      opened.push({ kind: "quote" });
      breaking = false;
      if (chargeBudget(budget, curIdx - prevIdx)) yield;
      continue;
    }
    const marker = parseListMarker(raw, lead.index, raw.length);
    if (!marker) break;
    if (marker.listKind === "bullet") {
      const mCh = raw.charCodeAt(lead.index);
      const bad = mCh === 42 ? bad42 : mCh === 45 ? bad45 : mCh === 95 ? bad95 : raw.length;
      if (bad <= lead.index) {
        let count = 0;
        const pos = yield* scanWhile(raw, lead.index, raw.length, (ch) => (ch === mCh ? (count++, true) : isSpaceOrTab(ch)), budget);
        if (pos >= raw.length && count >= 3) break;
        if (mCh === 42) bad42 = pos; else if (mCh === 45) bad45 = pos; else if (mCh === 95) bad95 = pos;
      }
    }
    const afterIdx = lead.index + marker.markerLen;
    const afterCol = lead.col + marker.markerLen;
    const spacesAfter = measureIndentBounded(raw, afterIdx, afterCol, 5);
    const afterEmpty = spacesAfter.done && spacesAfter.index >= raw.length;
    if (breaking && (marker.listKind === "bullet" ? !inBullet && afterEmpty : !inOrdered && (afterEmpty || !marker.isOrderedOne))) break;
    const padding = afterEmpty || !spacesAfter.done || spacesAfter.indent > 4 ? 1 : Math.max(1, spacesAfter.indent);
    const step = advanceColumns(raw, afterIdx, afterCol, 0, padding);
    curIdx = step.index;
    curCol = step.col;
    curVirtual = step.virtualSpaces;
    opened.push({ kind: "list", listKind: marker.listKind, contentCol: lead.indent + marker.markerLen + padding });
    if (marker.listKind === "bullet") inBullet = true;
    else inOrdered = true;
    breaking = false;
    if (chargeBudget(budget, curIdx - prevIdx)) yield;
  }
  return { index: curIdx, col: curCol, virtualSpaces: curVirtual, opened };
}

function* testEndPatternChunked(raw: string, start: number, end: number, pattern: RegExp, budget: ScanBudget): ScanGen<boolean> {
  if (end - start < BUDGET_CHAR_INTERVAL) return pattern.test(raw.slice(start, end));
  for (let pos = start; pos < end; ) {
    const next = Math.min(end, pos + BUDGET_CHAR_INTERVAL);
    if (pattern.test(raw.slice(Math.max(start, pos - 16), next))) return true;
    const scanned = next - pos;
    pos = next;
    if (chargeBudget(budget, scanned)) yield;
  }
  return false;
}

function* parseFenceOpen(raw: string, start: number, end: number, budget: ScanBudget): ScanGen<{ char: string; length: number } | null> {
  if (start >= end) return null;
  const ch = raw.charCodeAt(start);
  if (ch !== 96 && ch !== 126) return null;
  const pos = yield* scanWhile(raw, start, end, (c) => c === ch, budget);
  if (pos - start < 3 || (ch === 96 && (yield* scanWhile(raw, pos, end, (c) => c !== 96, budget)) < end)) return null;
  return { char: ch === 96 ? "`" : "~", length: pos - start };
}

function* checkRuleOrSetext(raw: string, start: number, end: number, budget: ScanBudget): ScanGen<{ allSame: boolean; thematic: boolean }> {
  const marker = raw.charCodeAt(start);
  let allSame = marker === 61 || marker === 45;
  let count = 0;
  const pos = yield* scanWhile(raw, start, end, (ch) => {
    if (ch === marker) { count++; return true; }
    allSame = false;
    return isSpaceOrTab(ch);
  }, budget);
  return pos < end ? { allSame: false, thematic: false } : { allSame, thematic: marker !== 61 && count >= 3 };
}

const isTagBodyChar = (ch: number) => isAsciiLetter(ch) || isAsciiDigit(ch) || ch === 45 || ch === 95;
const isAttrBodyChar = (ch: number) => isTagBodyChar(ch) || ch === 46;
const isUnquotedAttrChar = (ch: number) => !isSpaceOrTab(ch) && ch !== 34 && ch !== 39 && ch !== 61 && ch !== 60 && ch !== 62 && ch !== 96;

function* isHtmlType7(raw: string, start: number, end: number, budget: ScanBudget): ScanGen<boolean> {
  if (start + 3 > end || raw.charCodeAt(start) !== 60) return false;
  let pos = start + 1;
  const isClose = raw.charCodeAt(pos) === 47;
  if (isClose) pos++;
  if (pos >= end || !isAsciiLetter(raw.charCodeAt(pos))) return false;
  pos = yield* scanWhile(raw, pos + 1, end, isTagBodyChar, budget);
  if (isClose) {
    pos = yield* scanWhile(raw, pos, end, isSpaceOrTab, budget);
    return pos === end - 1 && raw.charCodeAt(pos) === 62;
  }
  let smallStepChars = 0;
  for (;;) {
    const wsStart = pos;
    pos = yield* scanWhile(raw, pos, end, isSpaceOrTab, budget);
    if (pos === end - 1 && raw.charCodeAt(pos) === 62) return true;
    if (pos === wsStart || pos >= end) return false;
    const first = raw.charCodeAt(pos);
    if (!isAsciiLetter(first) && first !== 58 && first !== 95) return false;
    const attrStart = pos;
    pos = yield* scanWhile(raw, pos + 1, end, isAttrBodyChar, budget);
    const afterName = pos;
    pos = yield* scanWhile(raw, pos, end, isSpaceOrTab, budget);
    if (pos < end && raw.charCodeAt(pos) === 61) {
      pos = yield* scanWhile(raw, pos + 1, end, isSpaceOrTab, budget);
      if (pos >= end) return false;
      const quote = raw.charCodeAt(pos);
      if (quote === 39 || quote === 34) {
        pos = yield* scanWhile(raw, pos + 1, end, (c) => c !== quote, budget);
        if (pos >= end) return false;
        pos++;
      } else {
        const valStart = pos;
        pos = yield* scanWhile(raw, pos, end, isUnquotedAttrChar, budget);
        if (pos === valStart) return false;
      }
    } else pos = afterName;
    smallStepChars += Math.min(pos - attrStart, 16);
    if (smallStepChars >= BUDGET_CHAR_INTERVAL) {
      smallStepChars = 0;
      if (chargeBudget(budget, BUDGET_CHAR_INTERVAL)) yield;
    }
  }
}

function* scanLinkTitleTail(raw: string, start: number, end: number, closer: number, budget: ScanBudget): ScanGen<"closed" | "open" | null> {
  let esc = false, bad = false;
  const pos = yield* scanWhile(raw, start, end, (ch) => {
    if (esc) { esc = false; return true; }
    if (ch === 92) { esc = true; return true; }
    if (ch === closer) return false;
    if (closer === 41 && ch === 40) { bad = true; return false; }
    return true;
  }, budget);
  if (bad) return null;
  if (pos >= end) return "open";
  return (yield* scanWhile(raw, pos + 1, end, isSpaceOrTab, budget)) === end ? "closed" : null;
}

function* parseStandaloneLinkTitle(raw: string, start: number, end: number, budget: ScanBudget): ScanGen<{ status: "closed" | "open"; closer: number } | null> {
  if (start >= end) return null;
  const opener = raw.charCodeAt(start);
  if (opener !== 34 && opener !== 39 && opener !== 40) return null;
  const closer = opener === 40 ? 41 : opener;
  const status = yield* scanLinkTitleTail(raw, start + 1, end, closer, budget);
  return status === null ? null : { status, closer };
}

type LinkRefDestResult = { kind: "empty" | "no-title" | "with-title" } | { kind: "open-title"; closer: number } | null;

function* parseLinkRefDestAndTitle(raw: string, start: number, end: number, allowEmpty: boolean, budget: ScanBudget): ScanGen<LinkRefDestResult> {
  let pos = yield* scanWhile(raw, start, end, isSpaceOrTab, budget);
  if (pos >= end) return allowEmpty ? { kind: "empty" } : null;
  if (raw.charCodeAt(pos) === 60) {
    let esc = false, bad = false;
    pos = yield* scanWhile(raw, pos + 1, end, (ch) => {
      if (esc) { esc = false; return true; }
      if (ch === 92) { esc = true; return true; }
      if (ch === 60) { bad = true; return false; }
      return ch !== 62;
    }, budget);
    if (bad || pos >= end) return null;
    pos++;
  } else {
    const urlStart = pos;
    let depth = 0, esc = false, bad = false;
    pos = yield* scanWhile(raw, pos, end, (ch) => {
      if (isSpaceOrTab(ch)) return false;
      if (esc) { esc = false; return true; }
      if (ch === 92) { esc = true; return true; }
      if (ch === 40) depth++;
      else if (ch === 41 && --depth < 0) { bad = true; return false; }
      return true;
    }, budget);
    if (bad || pos === urlStart || depth !== 0) return null;
  }
  const wsStart = pos;
  pos = yield* scanWhile(raw, pos, end, isSpaceOrTab, budget);
  if (pos >= end) return { kind: "no-title" };
  if (pos === wsStart) return null;
  const title = yield* parseStandaloneLinkTitle(raw, pos, end, budget);
  return !title ? null : title.status === "closed" ? { kind: "with-title" } : { kind: "open-title", closer: title.closer };
}

function* isGfmTableStart(
  doc: Text,
  lineNumber: number,
  raw: string,
  contentStart: number,
  trimEnd: number,
  containers: readonly Container[],
  budget: ScanBudget,
): ScanGen<boolean> {
  if (lineNumber >= doc.lines) return false;
  let headerCells = 0, first = true, hasCell = false, esc = false, hasPipe = false;
  yield* scanWhile(raw, contentStart, trimEnd, (ch) => {
    if (ch === 124 && !esc) {
      hasPipe = true;
      if (!first || hasCell) headerCells++;
      first = hasCell = false;
    } else if (esc || !isSpaceOrTab(ch)) hasCell = true;
    esc = !esc && ch === 92;
    return true;
  }, budget);
  if (hasCell) headerCells++;
  if (!hasPipe) return false;

  const nextLine = doc.line(lineNumber + 1).text;
  const matched = matchOpenContainers(nextLine, containers);
  if (matched.matchedDepth < containers.length || matched.blankStatus === "blank") return false;
  const lead = yield* scanLeadingIndent(nextLine, matched.index, matched.col, matched.virtualSpaces, budget);
  if (lead.indent > 3 || lead.index >= nextLine.length) return false;
  const nextTrimEnd = yield* scanBackWhile(nextLine, nextLine.length, lead.index, isSpaceOrTab, budget);

  let st = 0, pipeAfterCell = false, delimCells = 0;
  const stop = yield* scanWhile(nextLine, lead.index, nextTrimEnd, (ch) => {
    if (ch === 124) {
      if (st === 0) st = 1;
      else if (st < 3) return false;
      else { pipeAfterCell = true; delimCells++; st = 1; }
    } else if (isSpaceOrTab(ch)) {
      if (st === 0) st = 1;
      else if (st === 2) return false;
      else if (st === 3 || st === 4) st = 5;
    } else if (ch === 58 && (st <= 1 || st === 3)) st = st <= 1 ? 2 : 4;
    else if (ch === 45 && st <= 3) st = 3;
    else return false;
    return true;
  }, budget);
  if (stop < nextTrimEnd || st === 2) return false;
  if (st >= 3) delimCells++;
  return pipeAfterCell && delimCells === headerCells;
}

function* scanDocumentHeadings(doc: Text, headings: DocumentHeading[], budget: ScanBudget): ScanGen {
  const fm = cachedFrontmatterLines(doc);
  let nextLine = fm?.closed ? fm.endLine + 1 : 1;
  let containers: Container[] = [];
  let fence: FenceState | null = null;
  let htmlBlock: HtmlBlockState | null = null;
  let paragraph: ParagraphState | null = null;
  let linkRefCandidate: LinkRefCandidate | null = null;
  let linkRefPendingTitle = false;

  const clearParagraph = (clearPendingTitle = false) => {
    paragraph = null;
    linkRefCandidate = null;
    if (clearPendingTitle) linkRefPendingTitle = false;
  };
  const pushParagraph = (lineNumber: number, lineFrom: number, text: string, newPara: boolean) => {
    if (!paragraph || newPara || containers.length !== paragraph.containerDepth) {
      paragraph = { containerDepth: containers.length, firstLine: lineNumber, firstFrom: lineFrom, lines: [text] };
    } else paragraph.lines.push(text);
  };

  while (nextLine <= doc.lines) {
    const number = nextLine;
    const lineObj = doc.line(number);
    const raw = lineObj.text;
    if (budget.charsProcessed > 0 && budget.charsProcessed + raw.length + 1 >= BUDGET_CHAR_INTERVAL) {
      budget.charsProcessed = 0;
      if (performance.now() >= budget.deadline) yield;
    }

    let advanceTo = number + 1;
    let chargeLine = true;

    function* pushLineSlice(contentStart: number, trimEnd: number, newPara: boolean) {
      pushParagraph(number, lineObj.from, yield* sliceCharged(raw, contentStart, trimEnd, budget), newPara);
    }
    function* consumeLinkRefDest(destStart: number, contentStart: number, trimEnd: number, allowEmpty: boolean, newPara: boolean): ScanGen<boolean> {
      linkRefCandidate = null;
      const dest = yield* parseLinkRefDestAndTitle(raw, destStart, trimEnd, allowEmpty, budget);
      if (!dest) return false;
      if (dest.kind === "empty" || dest.kind === "open-title") {
        linkRefCandidate = dest.kind === "open-title"
          ? { stage: "await-title-close", containerDepth: containers.length, labelChars: 0, hasNonWs: true, closer: dest.closer }
          : { stage: "await-url", containerDepth: containers.length, labelChars: 0, hasNonWs: true };
        yield* pushLineSlice(contentStart, trimEnd, newPara);
        return true;
      }
      paragraph = null;
      linkRefPendingTitle = dest.kind === "no-title";
      return true;
    }

    lineStep: {
      if (fence) {
        const matched = matchOpenContainers(raw, containers, fence.containerDepth);
        if (matched.matchedDepth < fence.containerDepth) {
          containers.length = matched.matchedDepth;
          fence = null;
        } else {
          const lead = measureIndentBounded(raw, matched.index, matched.col, 4, matched.virtualSpaces);
          if (lead.done && lead.indent <= 3) {
            const trimEnd = yield* scanBackWhile(raw, raw.length, lead.index, isSpaceOrTab, budget);
            const fenceCode = fence.char.charCodeAt(0);
            if (trimEnd - lead.index >= fence.length && (yield* scanWhile(raw, lead.index, trimEnd, (c) => c === fenceCode, budget)) === trimEnd) {
              fence = null;
            }
          }
          break lineStep;
        }
      }

      if (htmlBlock) {
        const matched = matchOpenContainers(raw, containers, htmlBlock.containerDepth);
        if (matched.matchedDepth < htmlBlock.containerDepth) {
          containers.length = matched.matchedDepth;
          htmlBlock = null;
        } else if (htmlBlock.kind === "blank-line") {
          if (
            matched.blankStatus === "blank" ||
            (matched.blankStatus === "unknown" &&
              (yield* scanWhile(raw, matched.index + BUDGET_CHAR_INTERVAL, raw.length, isSpaceOrTab, budget)) === raw.length)
          ) {
            htmlBlock = null;
          }
          break lineStep;
        } else {
          if (yield* testEndPatternChunked(raw, matched.index, raw.length, htmlBlock.endPattern!, budget)) htmlBlock = null;
          break lineStep;
        }
      }

      const openMatch = containers.length === 0
        ? { matchedDepth: 0, index: 0, col: 0, virtualSpaces: 0, blankStatus: (raw.length === 0 ? "blank" : "non-blank") as BlankStatus }
        : matchOpenContainers(raw, containers);
      let { index, col, virtualSpaces } = openMatch;
      const { matchedDepth } = openMatch;
      if (openMatch.blankStatus === "blank") {
        containers.length = matchedDepth;
        clearParagraph(true);
        break lineStep;
      }

      let openedNewContainer = false;
      let lazyContinueCandidate = false;
      const previousDepth = containers.length;
      const activeContainers = matchedDepth === previousDepth ? containers : containers.slice(0, matchedDepth);
      const sibling = matchedDepth < previousDepth ? containers[matchedDepth] : undefined;
      const probe = yield* openNestedContainers(
        raw, index, col, virtualSpaces, activeContainers, paragraph !== null, budget,
        sibling?.kind === "list" ? sibling.listKind : undefined,
      );
      if (probe.opened.length > 0) {
        openedNewContainer = true;
        containers = [...activeContainers, ...probe.opened];
        ({ index, col, virtualSpaces } = probe);
        clearParagraph(true);
      } else if (matchedDepth < previousDepth) lazyContinueCandidate = true;

      const { index: contentStart, indent } = yield* scanLeadingIndent(raw, index, col, virtualSpaces, budget);
      const trimEnd = yield* scanBackWhile(raw, raw.length, contentStart, isSpaceOrTab, budget);
      const isBlankContent = contentStart >= trimEnd;
      const isClosedStandaloneTitle = function* (): ScanGen<boolean> {
        return !paragraph && indent <= 3 && (yield* parseStandaloneLinkTitle(raw, contentStart, trimEnd, budget))?.status === "closed";
      };

      if (lazyContinueCandidate) {
        if (isBlankContent) { containers = [...activeContainers]; clearParagraph(true); break lineStep; }
        const first = raw.charCodeAt(contentStart);
        const interrupts =
          indent <= 3 &&
          (Boolean(parseAtxPrefix(raw, contentStart, trimEnd) || matchHtmlBlockTypes1to6(raw, contentStart, trimEnd)) ||
            ((first === 96 || first === 126) && (yield* parseFenceOpen(raw, contentStart, trimEnd, budget)) !== null) ||
            ((first === 42 || first === 45 || first === 95) && (yield* checkRuleOrSetext(raw, contentStart, trimEnd, budget)).thematic) ||
            Boolean(paragraph && raw.indexOf("|", contentStart) !== -1 && (yield* isGfmTableStart(doc, number, raw, contentStart, trimEnd, activeContainers, budget))));
        if (!interrupts && paragraph) { linkRefCandidate = null; yield* pushLineSlice(contentStart, trimEnd, false); break lineStep; }
        if (!interrupts && linkRefPendingTitle && (yield* isClosedStandaloneTitle())) { linkRefPendingTitle = false; break lineStep; }
        containers = [...activeContainers];
        clearParagraph(true);
      }

      if (isBlankContent) { clearParagraph(true); break lineStep; }
      if (linkRefPendingTitle) {
        linkRefPendingTitle = false;
        if (!openedNewContainer && (yield* isClosedStandaloneTitle())) break lineStep;
      }
      if (indent >= 4 && !paragraph) { linkRefCandidate = null; break lineStep; }

      if (indent <= 3) {
        const firstCh = raw.charCodeAt(contentStart);

        if (!paragraph && trimEnd - contentStart >= 2 && firstCh === 36 && raw.charCodeAt(contentStart + 1) === 36) {
          const rest = trimEnd - contentStart <= BLOCK_MATH_LOOKAHEAD_CHARS ? raw.slice(contentStart + 2, trimEnd) : null;
          const sameLineAt = rest !== null ? rest.lastIndexOf("$$") : -1;
          if (sameLineAt >= 0 && sameLineAt + 4 <= BLOCK_MATH_LOOKAHEAD_CHARS && rest!.slice(sameLineAt + 2).trim() === "") break lineStep;
          if (trimEnd === contentStart + 2 || (rest !== null && rest.trim() === "")) {
            const mathPrefix = continuationPrefix(raw.slice(0, index));
            const limitOffset = Math.min(doc.length, lineObj.from + contentStart + BLOCK_MATH_LOOKAHEAD_CHARS);
            let closedAt = 0;
            for (let probeLine = number + 1; probeLine <= doc.lines; probeLine++) {
              const pObj = doc.line(probeLine);
              if (pObj.to > limitOffset) break;
              const pStart = continuationStart(pObj.text, mathPrefix);
              if (pStart === null) break;
              const isClose = /^ {0,3}\$\$[ \t]*\r?$/.test(pObj.text.slice(pStart));
              if (isClose) closedAt = probeLine;
              if (chargeBudget(budget, pObj.length + 1)) yield;
              if (isClose) break;
            }
            chargeLine = false;
            if (closedAt > 0) { paragraph = null; advanceTo = closedAt + 1; }
            else pushParagraph(number, lineObj.from, "$$", true);
            break lineStep;
          }
        }

        if (firstCh === 96 || firstCh === 126) {
          const fenceOpen = yield* parseFenceOpen(raw, contentStart, trimEnd, budget);
          if (fenceOpen) {
            fence = { char: fenceOpen.char, length: fenceOpen.length, containerDepth: containers.length };
            clearParagraph();
            break lineStep;
          }
        }

        if (firstCh === 60) {
          const html16 = matchHtmlBlockTypes1to6(raw, contentStart, trimEnd);
          if (html16) {
            clearParagraph();
            if (html16.kind === "blank-line") htmlBlock = { kind: "blank-line", containerDepth: containers.length };
            else if (!(yield* testEndPatternChunked(raw, contentStart, trimEnd, html16.endPattern!, budget))) {
              htmlBlock = { kind: "end-pattern", endPattern: html16.endPattern, containerDepth: containers.length };
            }
            break lineStep;
          }
          if (!paragraph && (yield* isHtmlType7(raw, contentStart, trimEnd, budget))) {
            htmlBlock = { kind: "blank-line", containerDepth: containers.length };
            break lineStep;
          }
        }

        const atxPrefix = parseAtxPrefix(raw, contentStart, trimEnd);
        if (atxPrefix) {
          clearParagraph();
          const start = yield* scanWhile(raw, atxPrefix.bodyStart, trimEnd, isSpaceOrTab, budget);
          let end = trimEnd;
          const hashEnd = yield* scanBackWhile(raw, end, start, (c) => c === 35, budget);
          if (hashEnd < end) {
            if (hashEnd === start) end = start;
            else if (isSpaceOrTab(raw.charCodeAt(hashEnd - 1))) end = yield* scanBackWhile(raw, hashEnd, start, isSpaceOrTab, budget);
          }
          headings.push({
            level: atxPrefix.level,
            text: (yield* sliceCharged(raw, start, end, budget)).trim(),
            position: lineObj.from,
            line: number,
          });
          break lineStep;
        }

        if (firstCh === 61 || firstCh === 45 || firstCh === 42 || firstCh === 95) {
          const curPara = paragraph as ParagraphState | null;
          const canSetext =
            (firstCh === 61 || firstCh === 45) && curPara !== null && !openedNewContainer &&
            !lazyContinueCandidate && containers.length === curPara.containerDepth;
          const rule = yield* checkRuleOrSetext(raw, contentStart, trimEnd, budget);
          if (canSetext && rule.allSame && curPara) {
            clearParagraph(true);
            const parts: string[] = [];
            for (const part of curPara.lines) {
              parts.push(part.trim());
              if (chargeBudget(budget, part.length + 1)) yield;
            }
            headings.push({ level: firstCh === 61 ? 1 : 2, text: parts.join(" ").trim(), position: curPara.firstFrom, line: curPara.firstLine });
            break lineStep;
          }
          if (rule.thematic) { clearParagraph(); break lineStep; }
        }

        if (linkRefCandidate && !openedNewContainer && containers.length === linkRefCandidate.containerDepth) {
          const cand = linkRefCandidate;
          if (cand.stage === "await-title-close") {
            const titleStatus = yield* scanLinkTitleTail(raw, contentStart, trimEnd, cand.closer!, budget);
            if (titleStatus === "closed") { clearParagraph(); break lineStep; }
            if (titleStatus === "open") {
              const text = yield* sliceCharged(raw, contentStart, trimEnd, budget);
              if (paragraph) pushParagraph(number, lineObj.from, text, false);
              break lineStep;
            }
            linkRefCandidate = null;
          } else if (cand.stage === "await-url") {
            if (yield* consumeLinkRefDest(contentStart, contentStart, trimEnd, false, false)) break lineStep;
          } else {
            const seg = scanLinkLabelSegment(raw, contentStart, trimEnd, 1000 - cand.labelChars, cand.hasNonWs);
            if (seg?.kind === "closed") {
              if (yield* consumeLinkRefDest(seg.afterColon, contentStart, trimEnd, true, false)) break lineStep;
            } else if (seg?.kind === "open" && cand.labelChars + seg.scannedChars + 1 <= 1000) {
              cand.labelChars += seg.scannedChars + 1;
              cand.hasNonWs = seg.hasNonWs;
              yield* pushLineSlice(contentStart, trimEnd, false);
              break lineStep;
            } else linkRefCandidate = null;
          }
        }

        if (!paragraph && firstCh === 91) {
          const label = contentStart < trimEnd ? scanLinkLabelSegment(raw, contentStart + 1, trimEnd, 1000, false) : null;
          if (label) {
            if (label.kind === "open") {
              linkRefCandidate = { stage: "await-label", containerDepth: containers.length, labelChars: label.scannedChars + 1, hasNonWs: label.hasNonWs };
              yield* pushLineSlice(contentStart, trimEnd, openedNewContainer);
              break lineStep;
            }
            if (yield* consumeLinkRefDest(label.afterColon, contentStart, trimEnd, true, openedNewContainer)) break lineStep;
          }
        }

        if (paragraph && raw.indexOf("|", contentStart) !== -1 && (yield* isGfmTableStart(doc, number, raw, contentStart, trimEnd, containers, budget))) {
          linkRefCandidate = null;
          yield* pushLineSlice(contentStart, trimEnd, true);
          break lineStep;
        }
      }

      linkRefCandidate = null;
      yield* pushLineSlice(contentStart, trimEnd, openedNewContainer);
    }

    nextLine = advanceTo;
    if (chargeLine && chargeBudget(budget, raw.length + 1)) yield;
  }
}

export function createHeadingScanState(doc: Text): ResumableScanState {
  const headings: DocumentHeading[] = [];
  const budget: ScanBudget = { deadline: 0, charsProcessed: 0 };
  return { headings, budget, iter: scanDocumentHeadings(doc, headings, budget) };
}

export function advanceHeadingScan(_doc: Text, scan: ResumableScanState, timeoutMs: number): boolean {
  scan.budget.deadline = performance.now() + timeoutMs;
  scan.budget.charsProcessed = 0;
  return scan.iter.next().done === true;
}
