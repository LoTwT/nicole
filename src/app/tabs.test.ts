import { history, historyField, redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

import type { EditorRestoreState } from "../editor";
import {
  distinguishingSuffixes,
  insertionIndex,
  mapSnapshotForReplacement,
  referenceUpdatedSnapshot,
  reorderTabs,
  tabBadge,
  tabCloseProblems,
  tabTooltip,
  type DocumentTabModel,
} from "./tabs";

let nextId = 1;

function model(overrides: Partial<DocumentTabModel> = {}): DocumentTabModel {
  return {
    id: nextId++,
    kind: "workspace",
    path: "a.md",
    name: "a.md",
    text: "text",
    originalText: "text",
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
    ...overrides,
  };
}

function snapshot(overrides: Partial<EditorRestoreState> = {}): EditorRestoreState {
  return {
    selection: { ranges: [{ anchor: 0, head: 0 }], main: 0 },
    history: null,
    scrollTopLine: 1,
    scrollTopOffset: 0,
    ...overrides,
  };
}

function createStateWithUndoStep(initialDoc: string, insertAt: number, inserted: string) {
  const base = EditorState.create({
    doc: initialDoc,
    extensions: [history(), EditorState.allowMultipleSelections.of(true)],
  });
  const edited = base.update({
    changes: { from: insertAt, insert: inserted },
    userEvent: "input.type",
  }).state;
  return {
    doc: edited.doc.toString(),
    history: edited.toJSON({ history: historyField }).history,
  };
}

function applyUndoOnRestored(doc: string, restored: EditorRestoreState): string[] {
  let current = EditorState.fromJSON(
    {
      doc,
      selection: restored.selection ?? { ranges: [{ anchor: 0, head: 0 }], main: 0 },
      ...(restored.history != null ? { history: restored.history } : {}),
    },
    { extensions: [history(), EditorState.allowMultipleSelections.of(true)] },
    { history: historyField },
  );
  const steps: string[] = [];
  while (
    undo({
      state: current,
      dispatch(tr) {
        current = tr.state;
      },
    })
  ) {
    steps.push(current.doc.toString());
  }
  const redone: string[] = [];
  while (
    redo({
      state: current,
      dispatch(tr) {
        current = tr.state;
      },
    })
  ) {
    redone.push(current.doc.toString());
  }
  return [...steps, ...redone];
}

describe("tab presentation", () => {
  it("adds a parent-folder suffix only for duplicated names across POSIX and Windows separators", () => {
    const essay = model({ path: "随笔/README.md", name: "README.md" });
    const travel = model({ path: "旅行\\README.md", name: "README.md" });
    const unique = model({ path: "notes.md", name: "notes.md" });
    const suffixes = distinguishingSuffixes(
      [essay, travel, unique],
      "写作",
    );
    expect(suffixes.get(essay.id)).toBe("随笔");
    expect(suffixes.get(travel.id)).toBe("旅行");
    expect(suffixes.has(unique.id)).toBe(false);
  });

  it("uses the folder name for same-named POSIX and Windows single files", () => {
    const workspace = model({ path: "README.md", name: "README.md" });
    const posixSingle = model({
      kind: "single",
      path: "/Users/me/blog/README.md",
      name: "README.md",
    });
    const winSingle = model({
      kind: "single",
      path: "C:\\Users\\alice\\journal\\README.md",
      name: "README.md",
    });
    const suffixes = distinguishingSuffixes(
      [workspace, posixSingle, winSingle],
      "写作",
    );
    expect(suffixes.get(workspace.id)).toBe("写作");
    expect(suffixes.get(posixSingle.id)).toBe("blog");
    expect(suffixes.get(winSingle.id)).toBe("journal");
  });

  it("builds the full path tooltip", () => {
    expect(tabTooltip(model({ path: "a/b.md" }), "notes")).toBe(
      "notes/a/b.md",
    );
    expect(
      tabTooltip(
        model({ kind: "single", path: "/tmp/a.md" }),
        "notes",
      ),
    ).toBe("/tmp/a.md");
  });

  it("marks only states the user has to resolve", () => {
    expect(tabBadge(model({ savePhase: "editing" }))).toBeNull();
    expect(tabBadge(model({ savePhase: "saving" }))).toBeNull();
    expect(tabBadge(model({ mixedLineEndings: true }))).toEqual({
      tone: "warning",
      label: "换行风格混合",
    });
    expect(
      tabBadge(model({ saveError: "失败", savePhase: "failed" })),
    ).toEqual({ tone: "danger", label: "保存失败" });
    expect(
      tabBadge(
        model({
          externalState: "deleted",
          saveError: "失败",
          mixedLineEndings: true,
        }),
      ),
    ).toEqual({ tone: "danger", label: "文件已在磁盘上被删除或移走" });
  });

  it("lists every reason a tab cannot be discarded silently", () => {
    const tab = model({
      name: "draft.md",
      text: "new",
      originalText: "old",
      externalState: "deleted",
      saveError: "保存失败",
      mixedLineEndings: true,
    });
    expect(tabCloseProblems(tab)).toEqual([
      "draft.md：文件已在磁盘上被删除或移走",
      "draft.md：保存失败",
      "draft.md：换行风格混合",
    ]);
    expect(tabCloseProblems(model())).toEqual([]);
  });

  it("puts a new tab immediately after the active one", () => {
    const first = model({ path: "a.md" });
    const second = model({ path: "b.md" });
    expect(insertionIndex([first, second], first.id)).toBe(1);
    expect(insertionIndex([first, second], second.id)).toBe(2);
    expect(insertionIndex([first, second], null)).toBe(2);
    expect(insertionIndex([], null)).toBe(0);
  });
});

describe("background snapshot mapping", () => {
  it("maps selections and preserves undo history through an external insertion, falling back to null when incompatible", () => {
    const recorded = createStateWithUndoStep("one\ntwo\n", 7, "!");
    expect(recorded.doc).toBe("one\ntwo!\n");

    const mapped = mapSnapshotForReplacement(
      snapshot({
        selection: {
          ranges: [
            { anchor: 4, head: 8 },
            { anchor: 0, head: 2 },
          ],
          main: 1,
        },
        history: recorded.history,
        scrollTopLine: 2,
        scrollTopOffset: 6,
      }),
      "one\ntwo!\n",
      "zero\none\ntwo!\n",
    );
    expect(mapped?.selection).toEqual({
      ranges: [
        { anchor: 9, head: 13 },
        { anchor: 0, head: 7 },
      ],
      main: 1,
    });
    expect(mapped?.scrollTopLine).toBe(3);
    expect(mapped?.scrollTopOffset).toBe(6);
    expect(mapped?.history).not.toBeNull();
    expect(applyUndoOnRestored("zero\none\ntwo!\n", mapped!)).toEqual([
      "zero\none\ntwo\n",
      "zero\none\ntwo!\n",
    ]);

    const incompatible = mapSnapshotForReplacement(
      snapshot({ history: recorded.history }),
      "different length doc\n",
      "zero\ndifferent length doc\n",
    );
    expect(incompatible?.history).toBeNull();
  });

  it("preserves history across referenceUpdatedSnapshot for both null/empty and non-empty selections", () => {
    const recorded = createStateWithUndoStep("[A](a.md)\nbody", 14, "!");
    expect(recorded.doc).toBe("[A](a.md)\nbody!");

    const update = {
      path: "b.md",
      newPath: "b.md",
      content: "[A](a.md)\nbody!",
      updatedContent: "[A](renamed.md)\nbody!",
      edits: [{ from: 4, to: 8, before: "a.md", after: "renamed.md" }],
    };

    const withNullSelection = referenceUpdatedSnapshot(
      snapshot({
        selection: null,
        history: recorded.history,
        scrollTopLine: 2,
        scrollTopOffset: 4,
      }),
      update,
    );
    expect(withNullSelection?.selection).toBeNull();
    expect(withNullSelection?.history).not.toBeNull();
    expect(
      applyUndoOnRestored("[A](renamed.md)\nbody!", withNullSelection!),
    ).toEqual([
      "[A](a.md)\nbody!",
      "[A](a.md)\nbody",
      "[A](a.md)\nbody!",
      "[A](renamed.md)\nbody!",
    ]);

    const withRangeSelection = referenceUpdatedSnapshot(
      snapshot({
        selection: {
          ranges: [
            { anchor: 0, head: 0 },
            { anchor: 10, head: 15 },
          ],
          main: 1,
        },
        history: recorded.history,
      }),
      update,
    );
    expect(withRangeSelection?.selection).toEqual({
      ranges: [
        { anchor: 0, head: 0 },
        { anchor: 16, head: 21 },
      ],
      main: 1,
    });
    expect(
      applyUndoOnRestored("[A](renamed.md)\nbody!", withRangeSelection!),
    ).toEqual([
      "[A](a.md)\nbody!",
      "[A](a.md)\nbody",
      "[A](a.md)\nbody!",
      "[A](renamed.md)\nbody!",
    ]);

    const withCorruptHistory = referenceUpdatedSnapshot(
      snapshot({
        selection: { ranges: [{ anchor: 10, head: 15 }], main: 0 },
        history: { done: "corrupt" },
      }),
      update,
    );
    expect(withCorruptHistory?.history).toBeNull();
    expect(withCorruptHistory?.selection).toEqual({
      ranges: [{ anchor: 16, head: 21 }],
      main: 0,
    });
  });

  it("returns the same snapshot when the text did not change", () => {
    const original = snapshot();
    expect(mapSnapshotForReplacement(original, "text", "text")).toBe(original);
    expect(mapSnapshotForReplacement(null, "a", "b")).toBeNull();
  });

  it("clamps selections after a shorter document replaces the text", () => {
    const mapped = mapSnapshotForReplacement(
      snapshot({
        selection: { ranges: [{ anchor: 18, head: 30 }], main: 0 },
        scrollTopLine: 5,
      }),
      "one\ntwo\nthree\nfour\nfive\n",
      "short\n",
    );
    expect(mapped?.selection?.ranges[0]).toEqual({ anchor: 0, head: 6 });
    expect(mapped?.scrollTopLine).toBe(1);
  });
});

describe("tab order", () => {
  const tabs = [
    { id: 1, kind: "markdown" },
    { id: 2, kind: "settings" },
    { id: 3, kind: "markdown" },
  ];

  it("moves a tab around settings without changing the original models", () => {
    const next = reorderTabs(tabs, 3, 1, false);
    expect(next.map((tab) => tab.id)).toEqual([3, 1, 2]);
    expect(next[0]).toBe(tabs[2]);
    expect(tabs.map((tab) => tab.id)).toEqual([1, 2, 3]);
    expect(reorderTabs(next, 3, 2, true).map((tab) => tab.id)).toEqual([
      1, 2, 3,
    ]);
  });

  it("leaves stale or identical drag targets unchanged", () => {
    expect(reorderTabs(tabs, 4, 1, false)).toBe(tabs);
    expect(reorderTabs(tabs, 1, 4, false)).toBe(tabs);
    expect(reorderTabs(tabs, 1, 1, true)).toBe(tabs);
  });
});
