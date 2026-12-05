import { describe, expect, it } from "vitest";

import {
  assessDocumentSize,
  LARGE_DOCUMENT_FORCE_SOURCE_BYTES,
  LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS,
  LARGE_DOCUMENT_WARN_BYTES,
  LARGE_DOCUMENT_WARN_LINE_CHARS,
} from "./large-document";

describe("assessDocumentSize", () => {
  it("computes exact UTF-8 byte lengths for ASCII, CJK, 2-byte, and surrogate-pair emoji", () => {
    // "a" (1) + "é" (2) + "中" (3) + "🚀" (4, 2 UTF-16 code units) + "\r\n" (2) + "b" (1) = 13 bytes
    const text = "aé中🚀\r\nb";
    const expectedBytes = new TextEncoder().encode(text).byteLength;
    const result = assessDocumentSize(text);

    expect(result.utf8Bytes).toBe(expectedBytes);
    expect(result.utf8Bytes).toBe(13);
    expect(result.maxLineLength).toBe(5);
    expect(result.tier).toBe("normal");
    expect(result.reason).toBeNull();
  });

  it("handles lone CR and trailing LF line endings when computing maxLineLength", () => {
    const result = assessDocumentSize("abc\r12345\nxy\n");
    expect(result.maxLineLength).toBe(5);
    expect(result.utf8Bytes).toBe(13);
    expect(result.tier).toBe("normal");
  });

  it("triggers warn and force-source strictly above byte thresholds", () => {
    const line = `${"a".repeat(999)}\n`; // 1000 bytes per line, short lines
    const atWarn = line.repeat(Math.floor(LARGE_DOCUMENT_WARN_BYTES / 1000)) +
      "a".repeat(LARGE_DOCUMENT_WARN_BYTES % 1000);
    expect(assessDocumentSize(atWarn)).toMatchObject({
      tier: "normal",
      reason: null,
      utf8Bytes: LARGE_DOCUMENT_WARN_BYTES,
    });

    const overWarn = `${atWarn}x`;
    expect(assessDocumentSize(overWarn)).toMatchObject({
      tier: "warn",
      reason: "bytes",
      utf8Bytes: LARGE_DOCUMENT_WARN_BYTES + 1,
    });

    const atForce = line.repeat(Math.floor(LARGE_DOCUMENT_FORCE_SOURCE_BYTES / 1000)) +
      "a".repeat(LARGE_DOCUMENT_FORCE_SOURCE_BYTES % 1000);
    expect(assessDocumentSize(atForce)).toMatchObject({
      tier: "warn",
      reason: "bytes",
      utf8Bytes: LARGE_DOCUMENT_FORCE_SOURCE_BYTES,
    });

    const overForce = `${atForce}x`;
    expect(assessDocumentSize(overForce)).toMatchObject({
      tier: "force-source",
      reason: "bytes",
      utf8Bytes: LARGE_DOCUMENT_FORCE_SOURCE_BYTES + 1,
    });
  });

  it("triggers warn and force-source strictly above single-line thresholds", () => {
    const atWarnLine = "a".repeat(LARGE_DOCUMENT_WARN_LINE_CHARS);
    expect(assessDocumentSize(atWarnLine)).toMatchObject({
      tier: "normal",
      reason: null,
      maxLineLength: LARGE_DOCUMENT_WARN_LINE_CHARS,
    });

    const overWarnLine = "a".repeat(LARGE_DOCUMENT_WARN_LINE_CHARS + 1);
    expect(assessDocumentSize(overWarnLine)).toMatchObject({
      tier: "warn",
      reason: "long-line",
      maxLineLength: LARGE_DOCUMENT_WARN_LINE_CHARS + 1,
    });

    const atForceLine = "a".repeat(LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS);
    expect(assessDocumentSize(atForceLine)).toMatchObject({
      tier: "warn",
      reason: "long-line",
      maxLineLength: LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS,
    });

    const overForceLine = "a".repeat(LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS + 1);
    expect(assessDocumentSize(overForceLine)).toMatchObject({
      tier: "force-source",
      reason: "long-line",
      maxLineLength: LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS + 1,
    });
  });

  it("reports reason='both' when both byte and single-line thresholds are exceeded", () => {
    const warnBoth = `${"a".repeat(LARGE_DOCUMENT_WARN_LINE_CHARS + 1)}\n${"b".repeat(1000)}\n`.repeat(100);
    expect(assessDocumentSize(warnBoth).tier).toBe("warn");
    expect(assessDocumentSize(warnBoth).reason).toBe("both");

    const forceBoth = "a".repeat(LARGE_DOCUMENT_FORCE_SOURCE_BYTES + 1);
    expect(assessDocumentSize(forceBoth)).toMatchObject({
      tier: "force-source",
      reason: "both",
    });
  });
});
