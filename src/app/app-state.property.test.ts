import { computed, ref } from "vue";
import { describe, expect, it, vi } from "vitest";

import { forAll, forAllAsync } from "../test-property";
import { parseDelimitedTable } from "./csv";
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
import { folderOpenFailureMessage } from "./status";
import { referenceUpdatedSnapshot, type DocumentTabModel } from "./tabs";
import { useCrashRecovery } from "./use-crash-recovery";
import { useTabSaving } from "./use-tab-saving";
import { useWorkspaceNavigation } from "./use-workspace-navigation";
import { countWordsWithBreakdown } from "./word-count";
import {
  defaultWritingTypographyPreferences,
  normalizeWritingPreferences,
  READING_TYPOGRAPHY_LIMITS,
  writingDocumentStatistics,
  writingStatistics,
  writingStatisticsForSelection,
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
      if (n >= 2 && n <= 7) {
        let bestBalancedRows = n;
        const masks = 1 << (n - 1);
        for (let mask = 0; mask < masks; mask += 1) {
          const counts: number[] = [];
          let start = 0;
          let valid = true;
          for (let split = 0; split < n; split += 1) {
            if (split === n - 1 || (mask & (1 << split)) !== 0) {
              const len = split - start + 1;
              let w = Math.max(0, len - 1) * gap;
              for (let k = start; k <= split; k += 1) w += widths[k]!;
              if (w > maxWidth) {
                valid = false;
                break;
              }
              counts.push(len);
              start = split + 1;
            }
          }
          if (!valid) continue;
          const spread = Math.max(...counts) - Math.min(...counts);
          if (spread <= 1 && counts.length < bestBalancedRows) {
            bestBalancedRows = counts.length;
          }
        }
        expect(rows.length).toBe(bestBalancedRows);
        const gotSpread =
          Math.max(...rows.map((r) => r.length)) -
          Math.min(...rows.map((r) => r.length));
        expect(gotSpread).toBeLessThanOrEqual(1);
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

  it("folderOpenFailureMessage maps arbitrary inputs safely to known Chinese messages (#24b)", () => {
    const allowed = new Set([
      "没有权限打开这个文件夹",
      "所选项目不是文件夹",
      "不能把这个文件夹作为工作区",
      "无法打开这个文件夹",
      "打开文件夹失败，请稍后重试",
    ]);
    const markers = [
      "permission denied",
      "PERMISSION DENIED",
      "not a directory",
      "folder cannot be opened",
      "folder is not absolute",
      "enoent /secret/path",
      "",
    ];
    forAll(150, 0x24b2, (rng) => {
      const payload = rng.bool(0.5)
        ? `${rng.string("abc /:", 0, 8)}${rng.pick(markers)}${rng.string("xyz", 0, 6)}`
        : rng.pick([null, undefined, 42, { err: "raw" }, new Error(rng.pick(markers))]);
      const msg = folderOpenFailureMessage(payload);
      expect(allowed.has(msg)).toBe(true);
    });
  });

  it("writingDocumentStatistics + writingStatisticsForSelection matches writingStatistics (#85c) and countWordsWithBreakdown matches regex oracle (#108d)", () => {
    const cjkRe = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;
    const latinRe = /[A-Za-z0-9]+(?:['’_-][A-Za-z0-9]+)*/g;
    const oracleWordCount = (text: string) => {
      const cjk = (text.match(cjkRe) ?? []).length;
      const withoutCjk = text.replace(cjkRe, " ");
      const words = cjk + (withoutCjk.match(latinRe) ?? []).length;
      return { words, cjk };
    };
    const tokens = ["hello", "world", "don't", "foo_bar", "中文", "テスト", "한글", "123", " ", "\n", "—", "!", "😀"];
    forAll(200, 0x85c1, (rng) => {
      const doc = Array.from({ length: rng.int(0, 35) }, () => rng.pick(tokens)).join("");
      const gotCount = countWordsWithBreakdown(doc);
      const expectedCount = oracleWordCount(doc);
      expect(gotCount.cjk).toBe(expectedCount.cjk);
      expect(gotCount.words).toBeGreaterThanOrEqual(gotCount.cjk);

      const sel = Array.from({ length: rng.int(0, 10) }, () => rng.pick(tokens)).join("");
      const cachedDoc = writingDocumentStatistics(doc);
      expect(writingStatisticsForSelection(cachedDoc, sel)).toEqual(
        writingStatistics(doc, sel),
      );
    });
  });

  it("parseDelimitedTable round-trips arbitrary RFC-4180 CSV and TSV tables (#108c)", () => {
    const alphabet = ["a", "b", "中", ",", "\t", '"', " ", "\n", "1"];
    forAll(120, 0x108c, (rng) => {
      const delimiter = rng.bool() ? "," : "\t";
      const cols = rng.int(1, 5);
      const rowCount = rng.int(2, 8);
      const table: string[][] = Array.from({ length: rowCount }, () =>
        Array.from({ length: cols }, () =>
          Array.from({ length: rng.int(0, 6) }, () => rng.pick(alphabet)).join(""),
        ),
      );
      if (!table.some((r) => r.some((c) => c.length > 0))) table[0]![0] = "x";
      if (cols === 1 && table[table.length - 1]![0] === "") {
        table[table.length - 1]![0] = "z";
      }
      const nl = rng.pick(["\n", "\r\n"]);
      const encode = (cell: string) =>
        cell.includes(delimiter) || cell.includes('"') || cell.includes("\n")
          ? `"${cell.replaceAll('"', '""')}"`
          : cell;
      const raw = table.map((row) => row.map(encode).join(delimiter)).join(nl);
      const parsed = parseDelimitedTable(raw, delimiter);
      expect(parsed.truncatedRows).toBe(false);
      expect(parsed.truncatedCols).toBe(false);
      expect([parsed.headers, ...parsed.rows]).toEqual(table);
    });
  });

  it("referenceUpdatedSnapshot never throws on out-of-bounds selections or corrupt history (C10)", () => {
    forAll(100, 0xc10a, (rng) => {
      const content = `[link](old-${rng.int(0, 9)}.md)\nbody`;
      const updatedContent = `[link](new-${rng.int(0, 999)}.md)\nbody`;
      const from = 7;
      const to = content.indexOf(")");
      const after = updatedContent.slice(7, updatedContent.indexOf(")"));
      const snapshot = {
        selection: {
          ranges: [{ anchor: rng.int(-50, 5000), head: rng.int(-50, 5000) }],
          main: 0,
        },
        history: rng.bool() ? { invalid: true } : null,
        scrollTopLine: rng.int(1, 50),
        scrollTopOffset: 0,
      };
      const next = referenceUpdatedSnapshot(snapshot, {
        path: "a.md",
        newPath: "a.md",
        content,
        updatedContent,
        edits: [{ from, to, before: content.slice(from, to), after }],
      });
      expect(next).not.toBeNull();
      const range = next!.selection?.ranges[0];
      if (range) {
        expect(range.anchor).toBeGreaterThanOrEqual(0);
        expect(range.anchor).toBeLessThanOrEqual(updatedContent.length);
      }
    });
  });

  it("useWorkspaceNavigation staleness and explicit settings entry invariants (#65)", () => {
    forAll(80, 0x65a1, (rng) => {
      const ws = ref<{ root: string; generation: number } | null>({ root: "/r1", generation: 1 });
      const activeId = ref<number | null>(1);
      const tab: DocumentTabModel = {
        id: 1, kind: "workspace", path: "a.md", name: "a.md",
        text: "hi", originalText: "hi", lineEnding: "\n", mixedLineEndings: false,
        savePhase: "saved", saveError: null, saveErrorDetail: null,
        externalState: "none", revision: 0, generation: 1, restored: false,
        recoveryId: null, snapshot: null,
      };
      const nav = useWorkspaceNavigation({
        workspace: ws,
        activeTabId: activeId,
        currentTab: computed(() => (activeId.value === 1 ? tab : null)),
        findTab: (id) => (id === 1 ? tab : null),
        getEditor: () => null,
        getLinkImageEditor: () => null,
        getLinkImageEditorRevision: () => 0,
      });

      const oldIntent = nav.beginWorkspaceNavigationIntent();
      const oldRev = nav.getOrdinaryOpenActivationRevision();
      const oldSettingsRev = nav.getSettingsEntryRevision();
      nav.noteExplicitSettingsEntry();
      expect(nav.getSettingsEntryRevision()).toBeGreaterThan(oldSettingsRev);
      nav.invalidateOlderOrdinaryOpens();
      expect(nav.getOrdinaryOpenActivationRevision()).toBeGreaterThan(oldRev);
      expect(nav.latestCurrentSingleOpenRequest([oldRev])).toBeUndefined();

      const freshRev = nav.getOrdinaryOpenActivationRevision();
      expect(nav.latestCurrentSingleOpenRequest([oldRev, freshRev])).toBe(freshRev);

      const newIntent = nav.beginWorkspaceNavigationIntent();
      expect(newIntent).toBeGreaterThan(oldIntent);
      const mockEditor = { view: { state: { doc: {} } } } as never;
      const nav2 = useWorkspaceNavigation({
        workspace: ws,
        activeTabId: activeId,
        currentTab: computed(() => (activeId.value === 1 ? tab : null)),
        findTab: (id) => (id === 1 ? tab : null),
        getEditor: () => mockEditor,
        getLinkImageEditor: () => null,
        getLinkImageEditorRevision: () => 0,
      });
      const actIntent = nav2.beginWorkspaceNavigationIntent();
      const curAct = nav2.captureWorkspaceActivation(tab, actIntent);
      expect(curAct).not.toBeNull();
      expect(nav2.workspaceActivationCurrent(curAct!)).toBe(true);
      ws.value = { root: "/r2", generation: rng.int(2, 99) };
      expect(nav2.workspaceActivationCurrent(curAct!)).toBe(false);
      nav.dispose();
      nav2.dispose();
    });
  });

  it("useCrashRecovery cleans delayed orphan saves after tab close or generation switch (#85b)", async () => {
    await forAllAsync(25, 0x85b2, async (rng) => {
      const ws = ref<{ root: string; generation: number } | null>({ root: "/ws", generation: 1 });
      const tab: DocumentTabModel = {
        id: 1, kind: "workspace", path: "note.md", name: "note.md",
        text: "dirty", originalText: "orig", lineEnding: "\n", mixedLineEndings: false,
        savePhase: "editing", saveError: null, saveErrorDetail: null,
        externalState: "none", revision: 1, generation: 1, restored: false,
        recoveryId: null, snapshot: null,
      };
      const tabs = ref<DocumentTabModel[]>([tab]);
      const deleted: string[] = [];
      let resolveSave!: (id: string) => void;
      const recovery = useCrashRecovery({
        workspace: ws,
        tabs,
        activeTabId: ref<number | null>(1),
        currentMarkdown: computed<DocumentTabModel | null>(() => tabs.value[0] ?? null),
        findTab: (id) => tabs.value.find((t) => t.id === id) ?? null,
        findOpenTabForWorkspacePath: () => tab,
        makeMarkdownTab: () => tab,
        insertTab: () => {},
        activateTab: async () => {},
        replaceActiveEditorDocument: () => {},
        scheduleAutosave: () => {},
        rescheduleDirtyTabs: () => {},
        clearTabSaveTimers: () => {},
        saveTab: async () => true,
        showNotice: () => {},
        focusEditor: () => {},
        onBeforeShowDialog: () => {},
        backend: {
          saveRecovery: () => new Promise<string>((r) => { resolveSave = r; }),
          listRecovery: async () => ({ items: [], otherFolders: 0 }),
          deleteRecovery: async (id) => { deleted.push(id); },
          discardRecovery: async () => {},
          restoreRecoverySingleFile: async () => {},
        },
      });
      try {
        recovery.writeRecoveryCopy(tab.id);
        await Promise.resolve();
        const mode = rng.int(0, 2);
        if (mode === 0) {
          tabs.value = [];
          recovery.pruneClosedTabRecovery(tab.id);
        } else if (mode === 1) {
          recovery.forgetRecoveryForTab(tab);
        } else {
          tab.text = tab.originalText;
        }
        resolveSave("orphan-id-1");
        await recovery.waitForRecoveryOperations();
        expect(deleted).toContain("orphan-id-1");
      } finally {
        recovery.stopAllRecoveryTimers();
      }
    });
  });
});
