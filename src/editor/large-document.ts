/**
 * Size thresholds for large-document editing guardrails (see docs/specs/editor-modes.md).
 * Total size is measured in UTF-8 bytes; single-line length is measured in
 * UTF-16 code units between line breaks so minified single-line dumps are caught
 * before CodeMirror lays out or decorates them in Live/Immersive mode.
 */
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

/**
 * Computes UTF-8 byte length and longest line length in a single zero-allocation
 * pass over a string.
 */
export function assessDocumentSize(text: string): LargeDocumentAssessment {
  let utf8Bytes = 0;
  let maxLineLength = 0;
  let currentLineLength = 0;
  const length = text.length;

  for (let i = 0; i < length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      utf8Bytes += 1;
      if (currentLineLength > maxLineLength) maxLineLength = currentLineLength;
      currentLineLength = 0;
      continue;
    }
    if (code === 13) {
      utf8Bytes += 1;
      if (currentLineLength > maxLineLength) maxLineLength = currentLineLength;
      currentLineLength = 0;
      if (i + 1 < length && text.charCodeAt(i + 1) === 10) {
        utf8Bytes += 1;
        i += 1;
      }
      continue;
    }
    currentLineLength += 1;
    if (code <= 0x7f) {
      utf8Bytes += 1;
    } else if (code <= 0x7ff) {
      utf8Bytes += 2;
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < length &&
      text.charCodeAt(i + 1) >= 0xdc00 &&
      text.charCodeAt(i + 1) <= 0xdfff
    ) {
      utf8Bytes += 4;
      currentLineLength += 1;
      i += 1;
    } else {
      utf8Bytes += 3;
    }
  }

  if (currentLineLength > maxLineLength) maxLineLength = currentLineLength;

  const forceBytes = utf8Bytes > LARGE_DOCUMENT_FORCE_SOURCE_BYTES;
  const forceLine = maxLineLength > LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS;
  if (forceBytes || forceLine) {
    return {
      tier: "force-source",
      reason: forceBytes && forceLine ? "both" : forceBytes ? "bytes" : "long-line",
      utf8Bytes,
      maxLineLength,
    };
  }

  const warnBytes = utf8Bytes > LARGE_DOCUMENT_WARN_BYTES;
  const warnLine = maxLineLength > LARGE_DOCUMENT_WARN_LINE_CHARS;
  if (warnBytes || warnLine) {
    return {
      tier: "warn",
      reason: warnBytes && warnLine ? "both" : warnBytes ? "bytes" : "long-line",
      utf8Bytes,
      maxLineLength,
    };
  }

  return {
    tier: "normal",
    reason: null,
    utf8Bytes,
    maxLineLength,
  };
}
