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
  const len = text.length;
  let last = 0;
  let out = "";
  for (let i = 0; i < len; i++) {
    let entity: string;
    switch (text.charCodeAt(i)) {
      case 38: entity = "&amp;"; break;
      case 60: entity = "&lt;"; break;
      case 62: entity = "&gt;"; break;
      case 34: entity = "&quot;"; break;
      case 39: entity = "&#39;"; break;
      default: continue;
    }
    if (i > last) out += text.slice(last, i);
    out += entity;
    last = i + 1;
  }
  if (last === 0) return text;
  return last < len ? out + text.slice(last) : out;
}

export function stripCssComments(source: string): string {
  const input = /[\r\f]/.test(source)
    ? source.replace(/\r\n|[\r\f]/g, "\n")
    : source;
  if (!input.includes("/*")) return input;
  let result = "";
  let quote = 0;
  let i = 0;
  while (i < input.length) {
    const ch = input.charCodeAt(i);
    if (quote !== 0) {
      if (ch === 92 && i + 1 < input.length) {
        result += input.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === quote || ch === 10) quote = 0;
      result += input[i]!;
      i += 1;
      continue;
    }
    if (ch === 92 && i + 1 < input.length) {
      result += input.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
      result += input[i]!;
      i += 1;
      continue;
    }
    if (ch === 47 && input.charCodeAt(i + 1) === 42) {
      const end = input.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    result += input[i]!;
    i += 1;
  }
  return result;
}

export function decodeCssEscapes(source: string): string {
  if (!source.includes("\\")) return source;
  return source
    .replace(/\\(?:\r\n|[\n\r\f])/g, "")
    .replace(/\\([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    })
    .replace(/\\([^\n\r\f])/g, "$1");
}

export function normalizeCssForInspection(source: string): string {
  return decodeCssEscapes(stripCssComments(source));
}

export function safeLink(source: string): boolean {
  const value = source.trim();
  if (/[\u0000-\u001f\u007f]/.test(value) || value.startsWith("//")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  return !scheme || /^(https?|mailto)$/i.test(scheme[1]!);
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Preview cancelled", "AbortError");
}
