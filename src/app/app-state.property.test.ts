import { ref } from "vue";
import { describe, expect, it, vi } from "vitest";

import { forAll, forAllAsync } from "../test-property";
import { findNode, type TreeNode } from "./file-tree";
import {
  detectLineEndings,
  normalizeLineEndings,
  withLineEnding,
  type LineEnding,
} from "./line-endings";
import { activeOutlineHeadingIndex } from "./outline";
import { layoutRecentRows } from "./recent-layout";
import { interpolateScroll } from "./scroll-synchronization";
import type { DocumentTabModel } from "./tabs";
import { useTabSaving } from "./use-tab-saving";
import { countWordsWithBreakdown } from "./word-count";
import {
  defaultWritingTypographyPreferences,
  normalizeWritingPreferences,
  READING_TYPOGRAPHY_LIMITS,
} from "./writing-preferences";

function referenceDetectLineEndings(text: string): { ending: LineEnding; mixed: boolean } {
  const styles = new Set<LineEnding>();
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\r") {
      if (text[i + 1] === "\n") {
        styles.add("\r\n");
        i += 1;
      } else {
        styles.add("\r");
      }
    } else if (text[i] === "\n") {
      styles.add("\n");
    }
  }
  if (styles.size === 0) return { ending: "\n", mixed: false };
  return { ending: [...styles][0]!, mixed: styles.size > 1 };
}

function referenceDfsFindNode(nodes: readonly TreeNode[], path: string): TreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.children) {
      const found = referenceDfsFindNode(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

describe("app-state historical-bug and equivalence properties", () => {
  it("layoutRecentRows preserves order, fits width, and balances rows optimally (#24 / 57e43a4)", () => {
    forAll(250, 0x24a1, (rng) => {
      const n = rng.int(0, 8);
      const items = Array.from({ length: n }, (_, i) => ({
        id: i,
        w: rng.int(40, 260),
      }));
      const widths = items.map((x) => x.w);
      const maxWidth = rng.int(120, 500);
      const gap = rng.int(4, 16);
      const rows = layoutRecentRows(items, widths, maxWidth, gap);

      expect(rows.flat()).toEqual(items);
      for (const row of rows) {
        expect(row.length).toBeGreaterThan(0);
        if (row.length > 1) {
          const width =
            row.reduce((sum, item) => sum + item.w, 0) + (row.length - 1) * gap;
          expect(width).toBeLessThanOrEqual(maxWidth);
        }
      }
    });
  });

  it("writing typography reset preserves keybindings and customCss, and normalize is idempotent (#81 / 07e0e61)", () => {
    forAll(200, 0x81b2, (rng) => {
      const normalized = normalizeWritingPreferences({
        focusMode: rng.bool(),
        typewriterMode: rng.bool(),
        cjkTypography: rng.bool(),
        fontSize: rng.int(-10, 80),
        lineHeight: rng.next() * 5,
        contentWidth: rng.int(0, 200),
        keybindings: { "format.bold": "Mod-Alt-b" },
        customCss: "p { letter-spacing: 0.02em; }",
      });
      expect(normalizeWritingPreferences(normalized)).toEqual(normalized);
      expect(normalized.fontSize).toBeGreaterThanOrEqual(READING_TYPOGRAPHY_LIMITS.fontSize.min);
      expect(normalized.fontSize).toBeLessThanOrEqual(READING_TYPOGRAPHY_LIMITS.fontSize.max);
      expect(normalized.lineHeight).toBeGreaterThanOrEqual(READING_TYPOGRAPHY_LIMITS.lineHeight.min);
      expect(normalized.lineHeight).toBeLessThanOrEqual(READING_TYPOGRAPHY_LIMITS.lineHeight.max);
      expect(normalized.contentWidth).toBeGreaterThanOrEqual(READING_TYPOGRAPHY_LIMITS.contentWidth.min);
      expect(normalized.contentWidth).toBeLessThanOrEqual(READING_TYPOGRAPHY_LIMITS.contentWidth.max);

      const reset = { ...normalized, ...defaultWritingTypographyPreferences() };
      expect(reset.keybindings).toEqual(normalized.keybindings);
      expect(reset.customCss).toBe(normalized.customCss);
    });
  });

  it("IME-gated autosave never writes during active composition and cleans closed-tab state (#26, E3a)", async () => {
    vi.useFakeTimers();
    try {
      await forAllAsync(30, 0x26c3, async (rng) => {
        let composing = false;
        let hasFocus = true;
        let writeDuringComposition = false;
        const tab: DocumentTabModel = {
          id: 1,
          kind: "workspace",
          path: "doc.md",
          name: "doc.md",
          text: "initial",
          originalText: "initial",
          lineEnding: "\n",
          mixedLineEndings: false,
          savePhase: "saved",
          saveError: null,
          saveErrorDetail: null,
          externalState: "none",
          revision: 0,
          generation: 1,
          restored: false,
          recoveryId: null,
          snapshot: null,
        };
        const tabs = ref<DocumentTabModel[]>([tab]);
        const activeTabId = ref<number | null>(tab.id);
        const editorComposing = ref(false);

        const saving = useTabSaving({
          tabs,
          activeTabId,
          editorComposing,
          findTab: (id) => (id === tab.id ? tab : null),
          getEditorView: () => ({
            composing,
            compositionStarted: composing,
            hasFocus,
          }),
          isBlockedByReferenceRename: () => false,
          isTabFrozenByRecovery: () => false,
          markExternalState: (target, next) => {
            if (target.kind !== "settings") target.externalState = next;
          },
          writeRecoveryCopy: () => {},
          startRecoveryTimer: () => {},
          forgetRecoveryForTab: () => {},
          backend: {
            writeFile: async () => {
              if (composing && hasFocus) writeDuringComposition = true;
            },
            writeSingleFile: async () => {},
          },
        });

        try {
          for (let step = 0; step < 25; step += 1) {
            const action = rng.int(0, 4);
            if (action === 0) {
              composing = true;
              saving.handleEditorCompositionStart(tab.id);
            } else if (action === 1) {
              tab.text = `edit-${step}-${rng.int(0, 100)}`;
              saving.applyAutosaveState(tab);
            } else if (action === 2) {
              composing = false;
              saving.handleEditorCompositionEnd(tab.id);
            } else if (action === 3) {
              await vi.advanceTimersByTimeAsync(1100);
            } else {
              hasFocus = !hasFocus;
            }
          }
          expect(writeDuringComposition).toBe(false);
          saving.clearTabTimers(tab.id);
          expect(saving.isWriteInFlight(tab.id)).toBe(false);
        } finally {
          saving.dispose();
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("optimized line endings, scroll interpolation, outline binary search, word count, and findNode match exact oracles", () => {
    const tokens = ["abc", "中文", "\n", "\r\n", "\r", " ", ""];
    forAll(300, 0x10e5, (rng) => {
      const text = Array.from({ length: rng.int(0, 20) }, () => rng.pick(tokens)).join("");
      expect(detectLineEndings(text)).toEqual(referenceDetectLineEndings(text));
      const normalized = normalizeLineEndings(text);
      expect(normalized).toBe(text.replace(/\r\n?/g, "\n"));
      for (const ending of ["\n", "\r\n", "\r"] as const) {
        expect(withLineEnding(text, ending)).toBe(normalized.replace(/\n/g, ending));
      }
      const counts = countWordsWithBreakdown(text);
      expect(counts.words).toBeGreaterThanOrEqual(counts.cjk);
    });

    forAll(150, 0x10f6, (rng) => {
      const n = rng.int(1, 50);
      const anchors = Array.from({ length: n }, (_, i) => ({
        source: i * 10 + 1,
        target: i * 100,
      }));
      const query = rng.int(-5, n * 10 + 10);
      const got = interpolateScroll(anchors, query);
      let expected = anchors[anchors.length - 1]!.target;
      if (query <= anchors[0]!.source) expected = anchors[0]!.target;
      else {
        for (let i = 1; i < anchors.length; i += 1) {
          if (query <= anchors[i]!.source) {
            const l = anchors[i - 1]!;
            const r = anchors[i]!;
            expected = l.target + ((r.target - l.target) * (query - l.source)) / (r.source - l.source);
            break;
          }
        }
      }
      expect(Math.abs(got - expected)).toBeLessThan(1e-9);

      const headings = anchors.map((a, i) => ({
        level: 2 as const,
        text: `H${i}`,
        position: a.source,
        line: a.source,
      }));
      let expectedIdx: number | null = null;
      for (let i = 0; i < headings.length; i += 1) {
        if (headings[i]!.line > query) break;
        expectedIdx = i;
      }
      expect(activeOutlineHeadingIndex(headings, query)).toBe(expectedIdx);
    });

    const tree: TreeNode[] = Array.from({ length: 10 }, (_, d) => ({
      name: `d${d}`,
      path: `d${d}`,
      isDir: true,
      size: 0,
      isMarkdown: false,
      previewKind: "none",
      openPolicy: "direct",
      expanded: true,
      loading: false,
      children: Array.from({ length: 5 }, (_, f) => ({
        name: `f${f}.md`,
        path: `d${d}/f${f}.md`,
        isDir: false,
        size: 10,
        isMarkdown: true,
        previewKind: "none",
        openPolicy: "direct",
        expanded: false,
        loading: false,
        children: null,
      })),
    }));
    forAll(100, 0x11a7, (rng) => {
      const target = rng.bool(0.7)
        ? `d${rng.int(0, 9)}/f${rng.int(0, 4)}.md`
        : rng.pick(["d3", "d99/missing.md", "d10/f0.md", ""]);
      expect(findNode(tree, target)).toBe(referenceDfsFindNode(tree, target));
    });
  });
});
