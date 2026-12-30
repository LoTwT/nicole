import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";

import { deferred, makeDocTab as baseMakeDocTab } from "../test-fixtures";
import type { DocumentTabModel, TabModel } from "./tabs";
import {
  AUTOSAVE_DELAY_MS,
  SAVING_DISPLAY_DELAY_MS,
  useTabSaving,
  type CompositionEditorView,
  type TabSavingBackend,
} from "./use-tab-saving";

const makeDocTab = (overrides: Partial<DocumentTabModel> = {}) =>
  baseMakeDocTab({
    id: 1,
    path: "notes/a.md",
    text: "edited",
    originalText: "disk",
    savePhase: "editing",
    revision: 1,
    ...overrides,
  });

describe("useTabSaving", () => {
  const controllers: Array<ReturnType<typeof useTabSaving>> = [];

  function createHarness(
    options: {
      tabs?: TabModel[];
      activeTabId?: number | null;
      editorView?: CompositionEditorView | null;
      backend?: Partial<TabSavingBackend>;
      blockedByReferenceRename?: boolean;
      frozenTabIds?: Set<number>;
    } = {},
  ) {
    const tabs = ref<TabModel[]>(options.tabs ?? []);
    const activeTabId = ref<number | null>(options.activeTabId ?? 1);
    const editorComposing = ref(false);
    let editorView: CompositionEditorView | null =
      options.editorView === undefined
        ? { compositionStarted: false, composing: false, hasFocus: true }
        : options.editorView;
    let blockedByReferenceRename = options.blockedByReferenceRename ?? false;
    const frozenTabIds = options.frozenTabIds ?? new Set<number>();

    const backend: TabSavingBackend = {
      writeFile: vi.fn().mockResolvedValue(undefined),
      writeSingleFile: vi.fn().mockResolvedValue(undefined),
      ...options.backend,
    };
    const spies = {
      markExternalState: vi.fn((tab: TabModel, next: "none" | "modified" | "deleted") => {
        if (tab.kind !== "settings") {
          tab.externalState = next;
          tab.revision += 1;
        }
      }),
      writeRecoveryCopy: vi.fn(),
      startRecoveryTimer: vi.fn(),
      forgetRecoveryForTab: vi.fn(),
      onActiveCompositionEnd: vi.fn(),
      onFlushAuxiliary: vi.fn(),
      onBeforeExitSave: vi.fn(),
      onAfterExitSave: vi.fn(),
    };

    const controller = useTabSaving({
      backend,
      tabs,
      activeTabId,
      editorComposing,
      findTab: (id) => (id === null ? null : (tabs.value.find((tab) => tab.id === id) ?? null)),
      getEditorView: () => editorView,
      isBlockedByReferenceRename: () => blockedByReferenceRename,
      isTabFrozenByRecovery: (tab) => frozenTabIds.has(tab.id),
      ...spies,
    });
    controllers.push(controller);

    return {
      controller,
      tabs,
      activeTabId,
      editorComposing,
      backend,
      ...spies,
      setEditorView: (next: CompositionEditorView | null) => {
        editorView = next;
      },
      setBlockedByReferenceRename: (blocked: boolean) => {
        blockedByReferenceRename = blocked;
      },
    };
  }

  afterEach(() => {
    for (const c of controllers.splice(0)) c.dispose();
    vi.useRealTimers();
  });

  it("serializes queued saves, shows saving indicator after delay, and forgets recovery on success", async () => {
    vi.useFakeTimers();
    const firstWrite = deferred<void>();
    const secondWrite = deferred<void>();
    const writeFile = vi
      .fn()
      .mockReturnValueOnce(firstWrite.promise)
      .mockReturnValueOnce(secondWrite.promise);
    const tab1 = makeDocTab({ id: 1, path: "a.md", text: "one", lineEnding: "\r\n" });
    const tab2 = makeDocTab({ id: 2, path: "b.md", text: "two" });
    const h = createHarness({ tabs: [tab1, tab2], backend: { writeFile } });

    const p1 = h.controller.saveTab(1);
    const p2 = h.controller.saveTab(2);
    await Promise.resolve();

    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith("a.md", "one", 1);
    expect(h.controller.isWriteInFlight(1)).toBe(true);
    expect(tab1.savePhase).toBe("editing");

    vi.advanceTimersByTime(SAVING_DISPLAY_DELAY_MS);
    expect(tab1.savePhase).toBe("saving");

    firstWrite.resolve();
    await p1;
    expect(tab1.savePhase).toBe("saved");
    expect(tab1.originalText).toBe("one");
    expect(h.controller.isWriteInFlight(1)).toBe(false);
    expect(h.forgetRecoveryForTab).toHaveBeenCalledWith(tab1);

    await Promise.resolve();
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(writeFile).toHaveBeenCalledWith("b.md", "two", 1);

    secondWrite.resolve();
    await expect(p2).resolves.toBe(true);
    expect(tab2.savePhase).toBe("saved");
  });

  it("defers autosave during IME composition and resumes after composition end or real key", async () => {
    vi.useFakeTimers();
    const view = { compositionStarted: true, composing: true, hasFocus: true };
    const tab = makeDocTab({ id: 1, text: "nihao", originalText: "" });
    const h = createHarness({ tabs: [tab], editorView: view });

    h.controller.handleEditorCompositionStart(1);
    expect(h.editorComposing.value).toBe(true);
    h.controller.scheduleAutosave(1);

    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    await Promise.resolve();
    expect(h.backend.writeFile).not.toHaveBeenCalled();

    h.controller.noteCompositionEndKey(new KeyboardEvent("keydown", { key: "Shift" }));
    expect(h.editorComposing.value).toBe(true);
    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    await Promise.resolve();
    expect(h.backend.writeFile).not.toHaveBeenCalled();

    h.controller.noteCompositionEndKey(new KeyboardEvent("keydown", { key: "a" }));
    expect(h.editorComposing.value).toBe(false);

    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    await h.controller.waitForSaveQueue();
    expect(h.backend.writeFile).toHaveBeenCalledTimes(1);
  });

  it("reschedules autosave on composition end and clears recovery when text returns to baseline", () => {
    vi.useFakeTimers();
    const tab = makeDocTab({ id: 1, text: "same", originalText: "same" });
    const h = createHarness({ tabs: [tab] });

    h.controller.handleEditorCompositionStart(1);
    h.controller.handleEditorCompositionEnd(1);

    expect(h.editorComposing.value).toBe(false);
    expect(h.onActiveCompositionEnd).toHaveBeenCalledTimes(1);
    expect(h.forgetRecoveryForTab).toHaveBeenCalledWith(tab);
    expect(tab.savePhase).toBe("saved");
  });

  it("stops forced save on revision mismatch and records save errors with recovery copy", async () => {
    const tab = makeDocTab({ id: 1, revision: 5, text: "local", originalText: "disk" });
    const h = createHarness({
      tabs: [tab],
      backend: { writeFile: vi.fn().mockRejectedValue(new Error("permission denied")) },
    });

    await expect(h.controller.saveTab(1, true, 4)).resolves.toBe(false);
    expect(h.backend.writeFile).not.toHaveBeenCalled();
    expect(tab.savePhase).toBe("paused");
    expect(h.markExternalState).toHaveBeenCalledWith(tab, "modified");
    expect(h.writeRecoveryCopy).toHaveBeenCalledWith(1);

    tab.externalState = "none";
    await expect(h.controller.saveTab(1, true, tab.revision)).resolves.toBe(false);
    expect(tab.savePhase).toBe("failed");
    expect(tab.saveError).not.toBeNull();
    expect(tab.saveErrorDetail).toBe("permission denied");
    expect(h.writeRecoveryCopy).toHaveBeenCalledTimes(2);
  });

  it("re-writes to the new path when a rename lands while a write is in flight", async () => {
    const first = deferred<void>();
    const writeFile = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(undefined);
    const tab = makeDocTab({ id: 1, path: "old.md", text: "content", originalText: "" });
    const h = createHarness({ tabs: [tab], backend: { writeFile } });

    const pending = h.controller.saveTab(1);
    await Promise.resolve();
    expect(writeFile).toHaveBeenCalledWith("old.md", "content", 1);

    tab.path = "new.md";
    first.resolve();

    await expect(pending).resolves.toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(writeFile).toHaveBeenLastCalledWith("new.md", "content", 1);
    expect(tab.originalText).toBe("content");
    expect(tab.savePhase).toBe("saved");
  });

  it("respects reference-rename and recovery-dialog freeze gates and saves single files", async () => {
    const wsTab = makeDocTab({ id: 1, kind: "workspace", path: "a.md", text: "x" });
    const singleTab = makeDocTab({ id: 2, kind: "single", path: "/tmp/s.md", text: "y" });
    const h = createHarness({ tabs: [wsTab, singleTab], frozenTabIds: new Set([1]) });

    await expect(h.controller.saveTab(1)).resolves.toBe(false);
    await expect(h.controller.saveTab(2)).resolves.toBe(true);
    expect(h.backend.writeSingleFile).toHaveBeenCalledWith("/tmp/s.md", "y");

    h.setBlockedByReferenceRename(true);
    await expect(h.controller.saveTab(2)).resolves.toBe(false);
  });

  it("flushes on beforeunload, pagehide, and hidden visibilitychange and cleans up timers on dispose", async () => {
    vi.useFakeTimers();
    const tab = makeDocTab({ id: 1, text: "dirty", originalText: "" });
    const h = createHarness({ tabs: [tab] });
    h.controller.mount();
    h.controller.scheduleAutosave(1);

    window.dispatchEvent(new Event("pagehide"));
    expect(h.onFlushAuxiliary).toHaveBeenCalledTimes(1);
    expect(h.onBeforeExitSave).toHaveBeenCalledTimes(1);
    expect(h.onAfterExitSave).toHaveBeenCalledTimes(1);
    await h.controller.waitForSaveQueue();
    expect(h.backend.writeFile).toHaveBeenCalledTimes(1);

    tab.text = "later";
    h.controller.scheduleAutosave(1);
    h.controller.dispose();
    window.dispatchEvent(new Event("beforeunload"));
    vi.advanceTimersByTime(AUTOSAVE_DELAY_MS * 2);
    await Promise.resolve();
    expect(h.backend.writeFile).toHaveBeenCalledTimes(1);
  });
});
