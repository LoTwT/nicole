import { afterEach, describe, expect, it, vi } from "vitest";
import { computed, ref } from "vue";

import type { RecoveryItem, RecoveryListing } from "../services/backend";
import {
  isEditableTab,
  type DocumentTabModel,
  type TabModel,
} from "./tabs";
import {
  needsRecoveryCopy,
  presentRecoveryItem,
  useCrashRecovery,
  type CrashRecoveryWorkspace,
  type RecoveryBackend,
} from "./use-crash-recovery";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDocTab(
  overrides: Partial<DocumentTabModel> = {},
): DocumentTabModel {
  return {
    id: 1,
    kind: "workspace",
    path: "notes/a.md",
    name: "a.md",
    text: "edited",
    originalText: "disk",
    lineEnding: "\n",
    mixedLineEndings: false,
    savePhase: "editing",
    saveError: null,
    saveErrorDetail: null,
    externalState: "none",
    revision: 1,
    generation: 1,
    restored: false,
    recoveryId: null,
    snapshot: null,
    ...overrides,
  };
}

function makeRecoveryItem(overrides: Partial<RecoveryItem> = {}): RecoveryItem {
  return {
    id: "rec-1",
    kind: "workspace",
    root: "/ws",
    path: "notes/a.md",
    name: "a.md",
    lineEnding: "\n",
    savedAt: "2026-12-01T10:00:00Z",
    text: "recovered text",
    diskText: "disk text",
    diskState: "same",
    restorable: true,
    reason: "",
    ...overrides,
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function createHarness(options: {
  tabs?: TabModel[];
  activeTabId?: number | null;
  workspace?: CrashRecoveryWorkspace | null;
  backend?: Partial<RecoveryBackend>;
} = {}) {
  const tabs = ref<TabModel[]>(options.tabs ?? []);
  const activeTabId = ref<number | null>(options.activeTabId ?? null);
  const workspace = ref<CrashRecoveryWorkspace | null>(
    options.workspace === undefined ? { root: "/ws", generation: 1 } : options.workspace,
  );
  const currentMarkdown = computed<DocumentTabModel | null>(() => {
    const tab = tabs.value.find((t) => t.id === activeTabId.value) ?? null;
    return tab !== null && isEditableTab(tab) ? tab : null;
  });

  let nextId = 100;
  const backend: RecoveryBackend = {
    saveRecovery: vi.fn().mockResolvedValue("rec-saved"),
    deleteRecovery: vi.fn().mockResolvedValue(undefined),
    discardRecovery: vi.fn().mockResolvedValue(undefined),
    listRecovery: vi
      .fn()
      .mockResolvedValue({ items: [], otherFolders: 0 } satisfies RecoveryListing),
    restoreRecoverySingleFile: vi.fn().mockResolvedValue(undefined),
    ...options.backend,
  };

  const clearTabSaveTimers = vi.fn();
  const scheduleAutosave = vi.fn();
  const rescheduleDirtyTabs = vi.fn();
  const saveTab = vi.fn().mockResolvedValue(true);
  const replaceActiveEditorDocument = vi.fn();
  const focusEditor = vi.fn();
  const onBeforeShowDialog = vi.fn();
  const showNotice = vi.fn();
  const activateTab = vi.fn(async (id: number) => {
    activeTabId.value = id;
  });

  const controller = useCrashRecovery({
    backend,
    tabs,
    activeTabId,
    currentMarkdown,
    workspace,
    findTab: (id) =>
      id === null ? null : (tabs.value.find((t) => t.id === id) ?? null),
    findOpenTabForWorkspacePath: (_root, path) =>
      tabs.value.find(
        (t): t is DocumentTabModel =>
          t.kind === "workspace" && t.path === path,
      ),
    makeMarkdownTab: (kind, path, name, text, opts) =>
      makeDocTab({
        id: nextId++,
        kind,
        path,
        name,
        text,
        originalText: text,
        generation: opts?.generation ?? 0,
      }),
    insertTab: (tab) => {
      tabs.value = [...tabs.value, tab];
    },
    activateTab,
    clearTabSaveTimers,
    scheduleAutosave,
    rescheduleDirtyTabs,
    saveTab,
    replaceActiveEditorDocument,
    focusEditor,
    onBeforeShowDialog,
    showNotice,
  });

  return {
    controller,
    backend,
    tabs,
    activeTabId,
    workspace,
    clearTabSaveTimers,
    scheduleAutosave,
    rescheduleDirtyTabs,
    saveTab,
    replaceActiveEditorDocument,
    focusEditor,
    onBeforeShowDialog,
    showNotice,
    activateTab,
  };
}

describe("useCrashRecovery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("identifies tabs needing recovery copies and formats dialog items", () => {
    expect(needsRecoveryCopy(makeDocTab({ text: "a", originalText: "a" }))).toBe(
      false,
    );
    expect(
      needsRecoveryCopy(
        makeDocTab({ text: "a", originalText: "a", externalState: "deleted" }),
      ),
    ).toBe(true);
    expect(needsRecoveryCopy(makeDocTab({ kind: "preview" }))).toBe(false);
    expect(needsRecoveryCopy({ id: 9, kind: "settings" })).toBe(false);

    expect(
      presentRecoveryItem(
        makeRecoveryItem({ restorable: false, reason: "符号链接" }),
      ),
    ).toMatchObject({ unable: true, note: "无法恢复（符号链接）" });
    expect(
      presentRecoveryItem(makeRecoveryItem({ diskState: "changed" })).note,
    ).toBe("磁盘上的文件已更改");
    expect(
      presentRecoveryItem(makeRecoveryItem({ diskState: "missing" })).note,
    ).toBe("文件已不存在");
  });

  it("deduplicates identical writes, serializes queued writes, and tracks baselineUnconfirmed", async () => {
    const firstWrite = deferred<string>();
    const secondWrite = deferred<string>();
    const saveRecovery = vi
      .fn()
      .mockReturnValueOnce(firstWrite.promise)
      .mockReturnValueOnce(secondWrite.promise);
    const tab = makeDocTab({ id: 1, text: "v1", originalText: "v0" });
    const { controller } = createHarness({
      tabs: [tab],
      backend: { saveRecovery },
    });

    controller.writeRecoveryCopy(1);
    tab.text = "v2";
    controller.writeRecoveryCopy(1);
    expect(saveRecovery).toHaveBeenCalledTimes(1);

    firstWrite.resolve("rec-1");
    await flushMicrotasks();

    expect(saveRecovery).toHaveBeenCalledTimes(2);
    expect(saveRecovery).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "v2", baselineUnconfirmed: false }),
      1,
    );
    secondWrite.resolve("rec-1");
    await flushMicrotasks();

    controller.writeRecoveryCopy(1);
    expect(saveRecovery).toHaveBeenCalledTimes(2);

    tab.externalState = "modified";
    saveRecovery.mockResolvedValueOnce("rec-1");
    controller.writeRecoveryCopy(1);
    await flushMicrotasks();
    expect(saveRecovery).toHaveBeenCalledTimes(3);
    expect(saveRecovery).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "v2", baselineUnconfirmed: true }),
      1,
    );
  });

  it("flushes a queued recovery write in finally when a clean tab is marked externally deleted", async () => {
    const firstWrite = deferred<string>();
    const saveRecovery = vi
      .fn()
      .mockReturnValueOnce(firstWrite.promise)
      .mockResolvedValueOnce("rec-deleted");
    const tab = makeDocTab({ id: 1, text: "v1", originalText: "v0" });
    const { controller } = createHarness({
      tabs: [tab],
      backend: { saveRecovery },
    });

    controller.writeRecoveryCopy(1);
    expect(saveRecovery).toHaveBeenCalledTimes(1);

    tab.originalText = "v1";
    tab.externalState = "deleted";
    controller.writeRecoveryCopy(1);
    expect(saveRecovery).toHaveBeenCalledTimes(1);

    firstWrite.resolve("rec-initial");
    await flushMicrotasks();

    expect(saveRecovery).toHaveBeenCalledTimes(2);
    expect(saveRecovery).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: "v1",
        baselineUnconfirmed: true,
      }),
      1,
    );
    expect(tab.recoveryId).toBe("rec-deleted");
  });

  it("deletes orphaned in-flight copy when epoch is invalidated by forgetRecoveryForTab", async () => {
    const writeGate = deferred<string>();
    const tab = makeDocTab({ id: 1, text: "v1", originalText: "v0" });
    const { controller, backend } = createHarness({
      tabs: [tab],
      backend: { saveRecovery: vi.fn(() => writeGate.promise) },
    });

    controller.writeRecoveryCopy(1);
    controller.forgetRecoveryForTab(tab);

    writeGate.resolve("rec-orphan");
    await flushMicrotasks();

    expect(tab.recoveryId).toBeNull();
    expect(backend.deleteRecovery).toHaveBeenCalledWith("rec-orphan", 1);
  });

  it("waits for pending operations with timeout and resumes copies after pending deletes", async () => {
    vi.useFakeTimers();
    const deleteGate = deferred<void>();
    const tab = makeDocTab({
      id: 1,
      text: "dirty",
      originalText: "disk",
      recoveryId: "rec-old",
    });
    const { controller, backend } = createHarness({
      tabs: [tab],
      backend: {
        deleteRecovery: vi.fn(() => deleteGate.promise),
        saveRecovery: vi.fn().mockResolvedValue("rec-new"),
      },
    });

    controller.forgetRecoveryForTab(tab);
    const waitPromise = controller.waitForRecoveryOperations(200);
    await vi.advanceTimersByTimeAsync(200);
    expect(await waitPromise).toBe(false);

    const resumePromise = controller.resumeRecoveryCopiesAfterPending([tab]);
    await flushMicrotasks();
    expect(backend.saveRecovery).not.toHaveBeenCalled();

    deleteGate.resolve();
    await resumePromise;
    await flushMicrotasks();

    expect(backend.saveRecovery).toHaveBeenCalledTimes(1);
    expect(tab.recoveryId).toBe("rec-new");
    controller.stopAllRecoveryTimers();
  });

  it("scans recovery copies, ignores stale generation, and discards cleanly", async () => {
    const listGate = deferred<RecoveryListing>();
    const item = makeRecoveryItem();
    const {
      controller,
      backend,
      workspace,
      onBeforeShowDialog,
      rescheduleDirtyTabs,
    } = createHarness({
      backend: { listRecovery: vi.fn(() => listGate.promise) },
    });

    const staleCheck = controller.maybeShowRecoveryDialog();
    expect(controller.recoveryChecking.value).toBe(true);
    workspace.value = { root: "/ws2", generation: 2 };
    listGate.resolve({ items: [item], otherFolders: 1 });
    await staleCheck;
    expect(controller.recoveryDialog.value).toBeNull();
    expect(controller.recoveryChecking.value).toBe(false);

    const wsItem = makeRecoveryItem({ root: "/ws2" });
    vi.mocked(backend.listRecovery).mockResolvedValueOnce({
      items: [wsItem],
      otherFolders: 2,
    });
    await controller.maybeShowRecoveryDialog();

    expect(onBeforeShowDialog).toHaveBeenCalledTimes(1);
    expect(controller.recoveryDialog.value?.otherFolders).toBe(2);
    expect(
      controller.tabInRecoveryDialog(makeDocTab({ path: "notes/a.md" })),
    ).toBe(true);
    expect(
      controller.tabInRecoveryDialog(makeDocTab({ path: "notes/other.md" })),
    ).toBe(false);

    let closed = false;
    const waitClosed = controller.waitForDialogClosed().then(() => {
      closed = true;
    });

    await controller.discardRecoveryCopies();
    await waitClosed;

    expect(closed).toBe(true);
    expect(backend.discardRecovery).toHaveBeenCalledWith(["rec-1"], 2);
    expect(controller.recoveryDialog.value).toBeNull();
    expect(rescheduleDirtyTabs).toHaveBeenCalledTimes(1);
  });

  it("restores unchanged items with autosave, pauses reviewed items, and reports skipped unable items", async () => {
    const sameItem = makeRecoveryItem({
      id: "rec-same",
      path: "notes/same.md",
      name: "same.md",
      text: "updated",
      diskText: "original",
      diskState: "same",
    });
    const unableItem = makeRecoveryItem({
      id: "rec-bad",
      kind: "single",
      root: "",
      path: "/outside/bad.md",
      name: "bad.md",
      restorable: false,
      reason: "路径已失效",
    });
    const listing: RecoveryListing = {
      items: [sameItem, unableItem],
      otherFolders: 0,
    };
    const {
      controller,
      tabs,
      scheduleAutosave,
      showNotice,
      focusEditor,
    } = createHarness({
      backend: { listRecovery: vi.fn().mockResolvedValue(listing) },
    });

    await controller.maybeShowRecoveryDialog();
    await controller.finishRecovery("restore");

    expect(controller.recoveryDialog.value).toBeNull();
    expect(tabs.value).toHaveLength(1);
    const restoredTab = tabs.value[0] as DocumentTabModel;
    expect(restoredTab.path).toBe("notes/same.md");
    expect(restoredTab.text).toBe("updated");
    expect(restoredTab.restored).toBe(false);
    expect(restoredTab.recoveryId).toBe("rec-same");
    expect(scheduleAutosave).toHaveBeenCalledWith(restoredTab.id);
    expect(showNotice).toHaveBeenCalledWith("有 1 个文件无法恢复", "danger");
    expect(focusEditor).toHaveBeenCalledTimes(1);
  });

  it("re-verifies disk state in keepRestoredContent before force-saving", async () => {
    const tab = makeDocTab({
      id: 1,
      text: "recovered",
      originalText: "disk-v1",
      restored: true,
      savePhase: "paused",
      recoveryId: "rec-1",
    });
    const { controller, backend, saveTab } = createHarness({
      tabs: [tab],
      activeTabId: 1,
      backend: {
        listRecovery: vi
          .fn()
          .mockResolvedValueOnce({
            items: [
              makeRecoveryItem({
                id: "rec-1",
                diskText: "disk-v2-changed",
                diskState: "changed",
              }),
            ],
            otherFolders: 0,
          })
          .mockResolvedValueOnce({
            items: [
              makeRecoveryItem({
                id: "rec-1",
                diskText: "disk-v1",
                diskState: "same",
              }),
            ],
            otherFolders: 0,
          }),
      },
    });

    await controller.keepRestoredContent();
    expect(saveTab).not.toHaveBeenCalled();
    expect(tab.externalState).toBe("modified");
    expect(tab.originalText).toBe("disk-v2-changed");
    expect(tab.restored).toBe(false);

    tab.originalText = "disk-v1";
    tab.externalState = "none";
    tab.restored = true;
    tab.savePhase = "paused";
    const revBefore = tab.revision;
    await controller.keepRestoredContent();
    expect(backend.listRecovery).toHaveBeenCalledTimes(2);
    expect(tab.restored).toBe(false);
    expect(saveTab).toHaveBeenCalledWith(1, true, revBefore);
  });
});
