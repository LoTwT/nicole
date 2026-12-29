export type LineEnding = "\n" | "\r\n" | "\r";

export interface LineEndingInfo {
  ending: LineEnding;
  mixed: boolean;
}

export function detectLineEndings(text: string): LineEndingInfo {
  const firstCR = text.indexOf("\r");
  if (firstCR === -1) {
    return { ending: "\n", mixed: false };
  }
  const firstLF = text.indexOf("\n");
  if (firstLF !== -1 && firstLF < firstCR) {
    return { ending: "\n", mixed: true };
  }
  if (firstCR + 1 >= text.length || text.charCodeAt(firstCR + 1) !== 10) {
    return { ending: "\r", mixed: firstLF !== -1 };
  }
  let pos = firstCR + 2;
  while (pos < text.length) {
    const nextCR = text.indexOf("\r", pos);
    const nextLF = text.indexOf("\n", pos);
    if (nextCR === -1 && nextLF === -1) {
      return { ending: "\r\n", mixed: false };
    }
    if (nextLF !== -1 && (nextCR === -1 || nextLF < nextCR)) {
      return { ending: "\r\n", mixed: true };
    }
    if (nextCR + 1 >= text.length || text.charCodeAt(nextCR + 1) !== 10) {
      return { ending: "\r\n", mixed: true };
    }
    pos = nextCR + 2;
  }
  return { ending: "\r\n", mixed: false };
}

export function normalizeLineEndings(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

export function withLineEnding(text: string, ending: LineEnding): string {
  const normalized = normalizeLineEndings(text);
  if (ending === "\n") return normalized;
  return normalized.includes("\n")
    ? normalized.replace(/\n/g, ending)
    : normalized;
}
