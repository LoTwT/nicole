function isWhitespaceAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code <= 32 ? code === 32 || (code >= 9 && code <= 13) : code >= 160 && /\s/.test(text[index]!);
}

export function splitEdgeWhitespace(text: string): { leading: string; trailing: string; core: string } {
  const len = text.length;
  let start = 0;
  while (start < len && isWhitespaceAt(text, start)) start++;
  if (start === len) return { leading: text, trailing: "", core: "" };
  let end = len;
  while (end > start && isWhitespaceAt(text, end - 1)) end--;
  return {
    leading: start === 0 ? "" : text.slice(0, start),
    trailing: end === len ? "" : text.slice(end),
    core: start === 0 && end === len ? text : text.slice(start, end),
  };
}
