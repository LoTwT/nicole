import type { Tree } from "@lezer/common";
import { classHighlighter, highlightTree, tagHighlighter, tags } from "@lezer/highlight";

export const MAX_HIGHLIGHT_CHARS = 200_000;
const MAX_HIGHLIGHT_SPANS = 25_000;

export const extraCodeHighlighter = tagHighlighter([
  { tag: tags.tagName, class: "tok-tagName" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.propertyName)], class: "tok-function" },
]);

const codeHighlighters = [extraCodeHighlighter, classHighlighter];

export function walkHighlightedSpans(tree: Tree, source: string, onSegment: (text: string, classes?: string) => void): boolean {
  let cursor = 0, spans = 0, exceeded = false;
  highlightTree(tree, codeHighlighters, (from, to, classes) => {
    if (exceeded || ++spans > MAX_HIGHLIGHT_SPANS) { exceeded = true; return; }
    if (from > cursor) onSegment(source.slice(cursor, from));
    onSegment(source.slice(from, to), classes);
    cursor = to;
  });
  if (exceeded) return false;
  if (cursor < source.length) onSegment(source.slice(cursor));
  return true;
}

const HTML_ENTITIES: Readonly<Record<number, string>> = { 38: "&amp;", 60: "&lt;", 62: "&gt;", 34: "&quot;", 39: "&#39;" };

export function escapeHtml(text: string): string {
  let last = 0, out = "";
  for (let i = 0; i < text.length; i++) {
    const entity = HTML_ENTITIES[text.charCodeAt(i)];
    if (entity) {
      if (i > last) out += text.slice(last, i);
      out += entity;
      last = i + 1;
    }
  }
  return last === 0 ? text : last < text.length ? out + text.slice(last) : out;
}

export function readLRU<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const value = cache.get(key);
  if (value !== undefined) { cache.delete(key); cache.set(key, value); }
  return value;
}

export function writeLRU<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export function stripCssComments(source: string, replacement = " "): string {
  const input = /[\r\f]/.test(source) ? source.replace(/\r\n|[\r\f]/g, "\n") : source;
  if (!input.includes("/*")) return input;
  let result = "", quote = 0;
  for (let i = 0; i < input.length; ) {
    const ch = input.charCodeAt(i);
    if (ch === 92 && i + 1 < input.length) { result += input.slice(i, i + 2); i += 2; }
    else if (quote !== 0) { if (ch === quote || ch === 10) quote = 0; result += input[i++]!; }
    else if (ch === 34 || ch === 39) { quote = ch; result += input[i++]!; }
    else if (ch === 47 && input.charCodeAt(i + 1) === 42) {
      result += replacement;
      const end = input.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 2;
    } else result += input[i++]!;
  }
  return result;
}

export function decodeCssEscapes(source: string): string {
  return !source.includes("\\")
    ? source
    : source
        .replace(/\\(?:\r\n|[\n\r\f])/g, "")
        .replace(/\\([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?/gi, (_m, hex: string) => {
          const code = Number.parseInt(hex, 16);
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
        })
        .replace(/\\([^\n\r\f])/g, "$1");
}

export const normalizeCssForInspection = (source: string): string => decodeCssEscapes(stripCssComments(source));

export function safeLink(source: string): boolean {
  const value = source.trim();
  if (/[\u0000-\u001f\u007f]/.test(value) || value.startsWith("//")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  return !scheme || /^(https?|mailto)$/i.test(scheme[1]!);
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Preview cancelled", "AbortError");
}
