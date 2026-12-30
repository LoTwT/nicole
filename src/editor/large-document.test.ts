import { describe, expect, it } from "vitest";

import {
  assessDocumentSize,
  LARGE_DOCUMENT_FORCE_SOURCE_BYTES,
  LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS,
  LARGE_DOCUMENT_WARN_BYTES,
  LARGE_DOCUMENT_WARN_LINE_CHARS,
} from "./large-document";

const bytesPayload = (bytes: number) =>
  `${"a".repeat(999)}\n`.repeat(Math.floor(bytes / 1000)) + "a".repeat(bytes % 1000);

describe("assessDocumentSize", () => {
  it("computes exact UTF-8 byte lengths for ASCII, CJK, 2-byte, and surrogate-pair emoji", () => {
    const text = "aé中🚀\r\nb";
    const result = assessDocumentSize(text);

    expect(result.utf8Bytes).toBe(new TextEncoder().encode(text).byteLength);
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
    const atWarn = bytesPayload(LARGE_DOCUMENT_WARN_BYTES);
    expect(assessDocumentSize(atWarn)).toMatchObject({
      tier: "normal", reason: null, utf8Bytes: LARGE_DOCUMENT_WARN_BYTES,
    });
    expect(assessDocumentSize(`${atWarn}x`)).toMatchObject({
      tier: "warn", reason: "bytes", utf8Bytes: LARGE_DOCUMENT_WARN_BYTES + 1,
    });

    const atForce = bytesPayload(LARGE_DOCUMENT_FORCE_SOURCE_BYTES);
    expect(assessDocumentSize(atForce)).toMatchObject({
      tier: "warn", reason: "bytes", utf8Bytes: LARGE_DOCUMENT_FORCE_SOURCE_BYTES,
    });
    expect(assessDocumentSize(`${atForce}x`)).toMatchObject({
      tier: "force-source", reason: "bytes", utf8Bytes: LARGE_DOCUMENT_FORCE_SOURCE_BYTES + 1,
    });
  });

  it("triggers warn and force-source strictly above single-line thresholds", () => {
    for (const [len, tier, reason] of [
      [LARGE_DOCUMENT_WARN_LINE_CHARS, "normal", null],
      [LARGE_DOCUMENT_WARN_LINE_CHARS + 1, "warn", "long-line"],
      [LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS, "warn", "long-line"],
      [LARGE_DOCUMENT_FORCE_SOURCE_LINE_CHARS + 1, "force-source", "long-line"],
    ] as const) {
      expect(assessDocumentSize("a".repeat(len))).toMatchObject({
        tier, reason, maxLineLength: len,
      });
    }
  });

  it("reports reason='both' when both byte and single-line thresholds are exceeded", () => {
    const warnBoth = `${"a".repeat(LARGE_DOCUMENT_WARN_LINE_CHARS + 1)}\n${"b".repeat(1000)}\n`.repeat(100);
    expect(assessDocumentSize(warnBoth).tier).toBe("warn");
    expect(assessDocumentSize(warnBoth).reason).toBe("both");

    expect(assessDocumentSize("a".repeat(LARGE_DOCUMENT_FORCE_SOURCE_BYTES + 1))).toMatchObject({
      tier: "force-source", reason: "both",
    });
  });
});
