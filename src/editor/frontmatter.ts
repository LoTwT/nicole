const OPENING_LINE = /^(?:\uFEFF)?---[ \t]*$/;
const CLOSING_LINE = /^(---|\.\.\.)[ \t]*$/;

/** Minimal line-indexed document shape (satisfied by CodeMirror `Text`). */
export interface FrontmatterLineDocument {
  readonly lines: number;
  readonly length: number;
  line(number: number): {
    readonly from: number;
    readonly to: number;
    readonly text: string;
  };
}

export interface FrontmatterScanOptions {
  /** Require a line break after the opening `---` line (a lone `---` returns `null`). */
  requireOpeningNewline?: boolean;
}

export interface FrontmatterScan {
  /** Whether the opening `---` has a matching closing `---` or `...` line. */
  readonly closed: boolean;
  /** Line ending after the opening `---` line (`"\r\n"`, `"\n"`, `"\r"`, or `""`). */
  readonly newline: string;
  /** Offset immediately after the opening delimiter line and its line ending. */
  readonly bodyStart: number;
  /** Offset at the start of the closing delimiter line, or document length when unclosed. */
  readonly closingStart: number;
  /** Offset at the end of the closing delimiter line (before line ending), or document length when unclosed. */
  readonly closingEnd: number;
  /** Offset immediately after the closing delimiter line and its line ending, or document length when unclosed. */
  readonly to: number;
  /** Closing delimiter token (`"---"` or `"..."`), or `null` when unclosed. */
  readonly closing: "---" | "..." | null;
  /** 1-based line number of the closing delimiter, or total line count when unclosed. */
  readonly endLine: number;
}

function nextLineBreak(
  source: string,
  start: number,
): { end: number; next: number; newline: string } {
  for (let index = start; index < source.length; index++) {
    const code = source.charCodeAt(index);
    if (code === 10) return { end: index, next: index + 1, newline: "\n" };
    if (code === 13) {
      return source.charCodeAt(index + 1) === 10
        ? { end: index, next: index + 2, newline: "\r\n" }
        : { end: index, next: index + 1, newline: "\r" };
    }
  }
  return { end: source.length, next: source.length, newline: "" };
}

/**
 * Pure boundary scanner for leading YAML frontmatter in a plain string.
 * Scans only until the closing delimiter without splitting the whole document
 * or parsing YAML.
 */
export function scanFrontmatter(
  source: string,
  options: FrontmatterScanOptions = {},
): FrontmatterScan | null {
  const first = nextLineBreak(source, 0);
  if (!OPENING_LINE.test(source.slice(0, first.end))) return null;
  if (first.newline === "") {
    if (options.requireOpeningNewline) return null;
    return {
      closed: false,
      newline: "",
      bodyStart: source.length,
      closingStart: source.length,
      closingEnd: source.length,
      to: source.length,
      closing: null,
      endLine: 1,
    };
  }
  let line = 1;
  let position = first.next;
  while (position <= source.length) {
    line += 1;
    const bounds = nextLineBreak(source, position);
    const match = CLOSING_LINE.exec(source.slice(position, bounds.end));
    if (match) {
      return {
        closed: true,
        newline: first.newline,
        bodyStart: first.next,
        closingStart: position,
        closingEnd: bounds.end,
        to: bounds.next,
        closing: match[1] as "---" | "...",
        endLine: line,
      };
    }
    if (bounds.next === source.length && bounds.newline === "") break;
    position = bounds.next;
  }
  return {
    closed: false,
    newline: first.newline,
    bodyStart: first.next,
    closingStart: source.length,
    closingEnd: source.length,
    to: source.length,
    closing: null,
    endLine: line,
  };
}

/**
 * Boundary scanner for leading YAML frontmatter over a line-indexed document
 * (such as CodeMirror's `Text`) without materializing the full string.
 */
export function scanFrontmatterLines(
  doc: FrontmatterLineDocument,
  options: FrontmatterScanOptions = {},
): FrontmatterScan | null {
  if (doc.lines < 1) return null;
  const first = doc.line(1);
  if (!OPENING_LINE.test(first.text)) return null;
  if (doc.lines < 2) {
    if (options.requireOpeningNewline) return null;
    return {
      closed: false,
      newline: "",
      bodyStart: doc.length,
      closingStart: doc.length,
      closingEnd: doc.length,
      to: doc.length,
      closing: null,
      endLine: 1,
    };
  }
  const bodyStart = Math.min(first.to + 1, doc.length);
  for (let number = 2; number <= doc.lines; number++) {
    const line = doc.line(number);
    const match = CLOSING_LINE.exec(line.text);
    if (match) {
      return {
        closed: true,
        newline: "\n",
        bodyStart,
        closingStart: line.from,
        closingEnd: line.to,
        to: Math.min(line.to + 1, doc.length),
        closing: match[1] as "---" | "...",
        endLine: number,
      };
    }
  }
  return {
    closed: false,
    newline: "\n",
    bodyStart,
    closingStart: doc.length,
    closingEnd: doc.length,
    to: doc.length,
    closing: null,
    endLine: doc.lines,
  };
}
