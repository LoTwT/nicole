const OPENING_LINE = /^(?:\uFEFF)?---[ \t]*$/;
const CLOSING_LINE = /^(---|\.\.\.)[ \t]*$/;

export interface FrontmatterLineDocument {
  readonly lines: number;
  readonly length: number;
  line(number: number): { readonly from: number; readonly to: number; readonly text: string };
  iterLines?(from?: number, to?: number): { next(): { done: boolean; value: string } };
}

interface FrontmatterScan {
  readonly closed: boolean;
  readonly newline: string;
  readonly bodyStart: number;
  readonly closingStart: number;
  readonly closingEnd: number;
  readonly to: number;
  readonly closing: "---" | "..." | null;
  readonly endLine: number;
}

const unclosed = (newline: string, bodyStart: number, endPos: number, endLine: number): FrontmatterScan => ({
  closed: false, newline, bodyStart, closingStart: endPos, closingEnd: endPos, to: endPos, closing: null, endLine,
});
const closed = (
  newline: string, bodyStart: number, closingStart: number, closingEnd: number, to: number, closing: string, endLine: number,
): FrontmatterScan => ({
  closed: true, newline, bodyStart, closingStart, closingEnd, to, closing: closing as "---" | "...", endLine,
});

function nextLineBreak(source: string, start: number) {
  for (let i = start; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code === 10) return { end: i, next: i + 1, newline: "\n" };
    if (code === 13) return source.charCodeAt(i + 1) === 10 ? { end: i, next: i + 2, newline: "\r\n" } : { end: i, next: i + 1, newline: "\r" };
  }
  return { end: source.length, next: source.length, newline: "" };
}

export function scanFrontmatter(source: string, options: { requireOpeningNewline?: boolean } = {}): FrontmatterScan | null {
  const first = nextLineBreak(source, 0);
  if (!OPENING_LINE.test(source.slice(0, first.end))) return null;
  if (first.newline === "") return options.requireOpeningNewline ? null : unclosed("", source.length, source.length, 1);
  let line = 1;
  for (let pos = first.next; pos <= source.length; ) {
    line += 1;
    const bounds = nextLineBreak(source, pos);
    const match = CLOSING_LINE.exec(source.slice(pos, bounds.end));
    if (match) return closed(first.newline, first.next, pos, bounds.end, bounds.next, match[1]!, line);
    if (bounds.next === source.length && bounds.newline === "") break;
    pos = bounds.next;
  }
  return unclosed(first.newline, first.next, source.length, line);
}

export function scanFrontmatterLines(doc: FrontmatterLineDocument, options: { requireOpeningNewline?: boolean } = {}): FrontmatterScan | null {
  if (doc.lines < 1) return null;
  const first = doc.line(1);
  if (!OPENING_LINE.test(first.text)) return null;
  if (doc.lines < 2) return options.requireOpeningNewline ? null : unclosed("", doc.length, doc.length, 1);
  const bodyStart = Math.min(first.to + 1, doc.length);
  const checkClosing = (text: string) => (text.charCodeAt(0) === 45 || text.charCodeAt(0) === 46 ? CLOSING_LINE.exec(text)?.[1] : undefined);
  if (typeof doc.iterLines === "function") {
    const iter = doc.iterLines(2);
    let offset = bodyStart;
    for (let number = 2; number <= doc.lines; number++) {
      const step = iter.next();
      if (step.done) break;
      const delim = checkClosing(step.value);
      if (delim) {
        const lineTo = offset + step.value.length;
        return closed("\n", bodyStart, offset, lineTo, Math.min(lineTo + 1, doc.length), delim, number);
      }
      offset += step.value.length + 1;
    }
  } else {
    for (let number = 2; number <= doc.lines; number++) {
      const line = doc.line(number);
      const delim = checkClosing(line.text);
      if (delim) return closed("\n", bodyStart, line.from, line.to, Math.min(line.to + 1, doc.length), delim, number);
    }
  }
  return unclosed("\n", bodyStart, doc.length, doc.lines);
}
