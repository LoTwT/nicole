/** Escapes HTML special characters for plain-text error and code fallback output. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;",
  })[ch]!);
}

/** Inspection only: never use this canonical form as document/source output. */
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
