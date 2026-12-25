const OPENING_LINE = /^(?:\uFEFF)?---[ \t]*$/;
const CLOSING_LINE = /^(---|\.\.\.)[ \t]*$/;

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
  requireOpeningNewline?: boolean;
}

export interface FrontmatterScan {
  readonly closed: boolean;
  readonly newline: string;
  readonly bodyStart: number;
  readonly closingStart: number;
  readonly closingEnd: number;
  readonly to: number;
  readonly closing: "---" | "..." | null;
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
