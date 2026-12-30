export const LARGE_DOCUMENT_WARN_BYTES = 1 * 1024 * 1024;
export const LARGE_DOCUMENT_FORCE_SOURCE_BYTES = 5 * 1024 * 1024;
export const LARGE_DOCUMENT_WARN_LINE_CHARS = 10_000;
export const LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS = 50_000;

export type LargeDocumentTier = "normal" | "warn" | "force-source";
export type LargeDocumentReason = "bytes" | "long-line" | "both";

export interface LargeDocumentAssessment {
  readonly tier: LargeDocumentTier;
  readonly reason: LargeDocumentReason | null;
  readonly utf8Bytes: number;
  readonly maxLineLength: number;
}

const reasonFor = (bytes: boolean, line: boolean): LargeDocumentReason => (bytes && line ? "both" : bytes ? "bytes" : "long-line");

export function assessDocumentSize(text: string): LargeDocumentAssessment {
  let utf8Bytes = 0, maxLineLength = 0, curLen = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10 || code === 13) {
      utf8Bytes += 1;
      if (curLen > maxLineLength) maxLineLength = curLen;
      curLen = 0;
      if (code === 13 && text.charCodeAt(i + 1) === 10) { utf8Bytes += 1; i += 1; }
      continue;
    }
    curLen += 1;
    if (code <= 0x7f) utf8Bytes += 1;
    else if (code <= 0x7ff) utf8Bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      utf8Bytes += 4; curLen += 1; i += 1;
    } else utf8Bytes += 3;
  }
  if (curLen > maxLineLength) maxLineLength = curLen;

  const forceB = utf8Bytes > LARGE_DOCUMENT_FORCE_SOURCE_BYTES, forceL = maxLineLength > LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS;
  if (forceB || forceL) return { tier: "force-source", reason: reasonFor(forceB, forceL), utf8Bytes, maxLineLength };
  const warnB = utf8Bytes > LARGE_DOCUMENT_WARN_BYTES, warnL = maxLineLength > LARGE_DOCUMENT_WARN_LINE_CHARS;
  return warnB || warnL
    ? { tier: "warn", reason: reasonFor(warnB, warnL), utf8Bytes, maxLineLength }
    : { tier: "normal", reason: null, utf8Bytes, maxLineLength };
}
