export type LineEnding = "\n" | "\r\n" | "\r";

export interface LineEndingInfo {
  ending: LineEnding;
  mixed: boolean;
}

export function detectLineEndings(text: string): LineEndingInfo {
  const styles = new Set<LineEnding>();
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\r") {
      if (text[index + 1] === "\n") {
        styles.add("\r\n");
        index++;
      } else {
        styles.add("\r");
      }
    } else if (text[index] === "\n") {
      styles.add("\n");
    }
  }
  if (styles.size === 0) {
    return { ending: "\n", mixed: false };
  }
  return { ending: [...styles][0]!, mixed: styles.size > 1 };
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function withLineEnding(text: string, ending: LineEnding): string {
  const normalized = normalizeLineEndings(text);
  return ending === "\n" ? normalized : normalized.replace(/\n/g, ending);
}
