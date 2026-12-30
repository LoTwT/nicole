export type LineEnding = "\n" | "\r\n" | "\r";

export function detectLineEndings(text: string): { ending: LineEnding; mixed: boolean } {
  const firstCR = text.indexOf("\r");
  if (firstCR === -1) return { ending: "\n", mixed: false };
  const firstLF = text.indexOf("\n");
  if (firstLF !== -1 && firstLF < firstCR) return { ending: "\n", mixed: true };
  if (firstCR + 1 >= text.length || text.charCodeAt(firstCR + 1) !== 10) return { ending: "\r", mixed: firstLF !== -1 };
  for (let pos = firstCR + 2; pos < text.length; ) {
    const nextCR = text.indexOf("\r", pos), nextLF = text.indexOf("\n", pos);
    if (nextCR === -1 && nextLF === -1) break;
    if ((nextLF !== -1 && (nextCR === -1 || nextLF < nextCR)) || nextCR + 1 >= text.length || text.charCodeAt(nextCR + 1) !== 10) {
      return { ending: "\r\n", mixed: true };
    }
    pos = nextCR + 2;
  }
  return { ending: "\r\n", mixed: false };
}

export const normalizeLineEndings = (text: string): string => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);
export function withLineEnding(text: string, ending: LineEnding): string {
  const normalized = normalizeLineEndings(text);
  return ending === "\n" || !normalized.includes("\n") ? normalized : normalized.replace(/\n/g, ending);
}
export function lineStartOffsetExact(text: string, line: number, initialStart = 0): number | null {
  if (line < 1) return null;
  let start = initialStart;
  for (let cur = 1; cur < line; cur++) { const nl = text.indexOf("\n", start); if (nl === -1) return null; start = nl + 1; }
  return start;
}
