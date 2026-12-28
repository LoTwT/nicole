import { classHighlighter, tagHighlighter, tags } from "@lezer/highlight";

export const MAX_HIGHLIGHT_CHARS = 200_000;
export const MAX_HIGHLIGHT_SPANS = 25_000;

export const extraCodeHighlighter = tagHighlighter([
  { tag: tags.tagName, class: "tok-tagName" },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.definition(tags.propertyName),
    ],
    class: "tok-function",
  },
]);

export const codeHighlighters = [extraCodeHighlighter, classHighlighter];

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;",
  })[ch]!);
}

export function normalizeCssForInspection(source: string): string {
  return source
    .replace(/\\(?:\r\n|[\n\r\f])/g, "")
    .replace(/\\([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    })
    .replace(/\\([^\n\r\f])/g, "$1")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Preview cancelled", "AbortError");
}
