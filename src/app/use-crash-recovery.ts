import { nextTick, ref, type ComputedRef, type Ref } from "vue";

import { assessDocumentSize } from "../editor/large-document";
import {
  deleteRecovery,
  discardRecovery,
  listRecovery,
  restoreRecoverySingleFile,
  saveRecovery,
  type RecoveryCopy,
  type RecoveryItem,
  type RecoveryListing,
} from "../services/backend";
import {
  detectLineEndings,
  normalizeLineEndings,
  type LineEnding,
} from "./line-endings";
import {
  createRecoveryTimers,
  formatRecoveryTime,
  type RecoveryDialogItem,
} from "./recovery";
import {
  isDirty,
  isDocumentTab,
  type DocumentTabModel,
  type TabModel,
} from "./tabs";
import { describeWordDifference } from "./word-count";

// Keep close/switch inside the same five-second budget as the window-close path.
export const RECOVERY_OPERATION_TIMEOUT_MS = 5000;

export interface RecoveryDialogState {
  items: RecoveryDialogItem[];
  raw: RecoveryItem[];
  otherFolders: number;
}

interface RecoveryWriteState {
  written: string | null;
  writtenBaselineUnconfirmed: boolean | null;
  writing: boolean;
  queued: boolean;
}

export interface RecoveryBackend {
  saveRecovery: (copy: RecoveryCopy, generation: number) => Promise<string>;
  deleteRecovery: (id: string, generation: number) => Promise<void>;
  discardRecovery: (ids: string[], generation: number) => Promise<void>;
  listRecovery: (generation: number) => Promise<RecoveryListing>;
  restoreRecoverySingleFile: (id: string) => Promise<unknown>;
}

export interface CrashRecoveryWorkspace {
  root: string;
  generation: number;
}

export interface CrashRecoveryOptions {
  backend?: Partial<RecoveryBackend>;
  tabs: Ref<TabModel[]>;
  activeTabId: Ref<number | null>;
  currentMarkdown: ComputedRef<DocumentTabModel | null>;
  workspace: Ref<CrashRecoveryWorkspace | null>;
  findTab: (id: number | null) => TabModel | null;
  findOpenTabForWorkspacePath: (
    root: string,
    path: string,
  ) => DocumentTabModel | undefined;
  makeMarkdownTab: (
    kind: "workspace" | "single",
    path: string,
    name: string,
    text: string,
    options?: { generation?: number },
  ) => DocumentTabModel;
  insertTab: (tab: DocumentTabModel) => void;
  activateTab: (id: number, focus?: boolean) => Promise<unknown>;
  clearTabSaveTimers: (tabId: number) => void;
  scheduleAutosave: (tabId: number) => void;
  rescheduleDirtyTabs: () => void;
  saveTab: (
    tabId: number,
    force?: boolean,
    revisionAtRequest?: number,
  ) => Promise<boolean>;
  replaceActiveEditorDocument: (text: string) => void;
  focusEditor: () => void;
  onBeforeShowDialog: () => void;
  showNotice: (text: string, tone: "danger") => void;
}

export interface CrashRecoveryController {
  recoveryDialog: Ref<RecoveryDialogState | null>;
  recoveryChecking: Ref<boolean>;
  needsRecoveryCopy: (tab: TabModel) => boolean;
  waitForRecoveryOperations: (timeoutMs?: number) => Promise<boolean>;
  waitForDialogClosed: () => Promise<void>;
  tabInRecoveryDialog: (tab: TabModel) => boolean;
  startRecoveryTimer: (tabId: number) => void;
  stopAllRecoveryTimers: () => void;
  forgetRecoveryForTab: (tab: TabModel) => void;
  /** Drops epoch tracking for a tab ID already removed from the open tabs list. */
  pruneClosedTabRecovery: (tabId: number) => void;
  writeRecoveryCopy: (tabId: number) => void;
  writeAllRecoveryCopies: () => void;
  resumeRecoveryCopies: (closing: readonly TabModel[]) => void;
  resumeRecoveryCopiesAfterPending: (
    closing: readonly TabModel[],
  ) => Promise<void>;
  maybeShowRecoveryDialog: () => Promise<void>;
  discardRecoveryCopies: () => Promise<void>;
  finishRecovery: (mode: "review" | "restore") => Promise<void>;
  keepRestoredContent: () => Promise<void>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameFilePath(left: string, right: string): boolean {
  return left.replace(/\\/g, "/") === right.replace(/\\/g, "/");
}

function asLineEnding(value: string): LineEnding {
  return value === "\r\n" || value === "\r" ? value : "\n";
}

function recoveryKindFor(tab: TabModel): "workspace" | "single" | null {
  if (tab.kind === "workspace") {
    return "workspace";
  }
  if (tab.kind === "single") {
    return "single";
  }
  return null;
}

/**
 * A clean tab normally needs no copy, because its text is still on disk. An
 * externally deleted file is the exception: the only remaining copy of the
 * content lives in the tab until the user saves or closes it.
 */
export function needsRecoveryCopy(tab: TabModel): boolean {
  if (!isDocumentTab(tab)) return false;
  return (
    recoveryKindFor(tab) !== null &&
    (isDirty(tab) || tab.externalState === "deleted")
  );
}

/** Formats one backend RecoveryItem into a row for RecoveryDialog. */
export function presentRecoveryItem(item: RecoveryItem): RecoveryDialogItem {
  let note: string;
  if (!item.restorable) {
    note = item.reason ? `无法恢复（${item.reason}）` : "无法恢复";
  } else if (item.diskState === "changed") {
    note = "磁盘上的文件已更改";
  } else if (item.diskState === "missing") {
    note = "文件已不存在";
  } else {
    note = describeWordDifference(item.text, item.diskText);
  }
  return {
    id: item.id,
    name: item.name,
    location: item.path,
    time: formatRecoveryTime(item.savedAt),
    note,
    unable: !item.restorable,
  };
}

/**
 * Coordinates crash-recovery copy timers, per-tab write serialization and epoch
 * invalidation, recovery scanning, dialog resolution, and disk re-verification.
 */
export function useCrashRecovery(
  options: CrashRecoveryOptions,
): CrashRecoveryController {
  const api: RecoveryBackend = {
    saveRecovery,
    deleteRecovery,
    discardRecovery,
    listRecovery,
    restoreRecoverySingleFile,
    ...options.backend,
  };

  const recoveryDialog = ref<RecoveryDialogState | null>(null);
  const recoveryChecking = ref(false);
  const recoveryWrites = new Map<number, RecoveryWriteState>();
  const recoveryEpoch = new Map<number, number>();
  const pendingRecoveryOperations = new Set<Promise<unknown>>();
  const recoveryTicker = createRecoveryTimers((id) => onRecoveryDue(id));
  let recoveryClosed: Promise<void> | null = null;
  let resolveRecoveryClosed: (() => void) | null = null;
  let recoveryApplying = false;

  function recoveryGeneration(): number {
    return options.workspace.value?.generation ?? 0;
  }

  function recoveryPayload(tab: TabModel): RecoveryCopy | null {
    if (!isDocumentTab(tab)) return null;
    const kind = recoveryKindFor(tab);
    if (kind === null) {
      return null;
    }
    const root = kind === "workspace" ? (options.workspace.value?.root ?? "") : "";
    if (kind === "workspace" && root === "") {
      return null;
    }
    return {
      kind,
      root,
      path: tab.path,
      lineEnding: tab.lineEnding,
      text: tab.text,
      baselineUnconfirmed: tab.externalState !== "none" || tab.restored,
    };
  }

  /**
   * Tracks recovery writes and deletes so the close handshake can wait for them
   * before telling Go the window is ready to close.
   */
  function trackRecovery<T>(promise: Promise<T>): Promise<T> {
    pendingRecoveryOperations.add(promise);
    void promise
      .finally(() => {
        pendingRecoveryOperations.delete(promise);
      })
      .catch(() => {});
    return promise;
  }

  async function waitForRecoveryOperations(
    timeoutMs = Number.POSITIVE_INFINITY,
  ): Promise<boolean> {
    if (timeoutMs <= 0) {
      return pendingRecoveryOperations.size === 0;
    }
    const deadline = Number.isFinite(timeoutMs)
      ? Date.now() + timeoutMs
      : Number.POSITIVE_INFINITY;
    while (pendingRecoveryOperations.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return false;
      }
      const pending = [...pendingRecoveryOperations];
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const settled = Promise.allSettled(pending).then(() => undefined);
        if (deadline === Number.POSITIVE_INFINITY) {
          await settled;
        } else {
          await Promise.race([
            settled,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, remaining);
            }),
          ]);
        }
      } finally {
        if (timer !== null) {
          clearTimeout(timer);
        }
      }
    }
    return true;
  }

  async function waitForDialogClosed(): Promise<void> {
    while (recoveryDialog.value !== null) {
      const wait = recoveryClosed;
      if (wait === null) {
        return;
      }
      await wait;
    }
  }

  function tabInRecoveryDialog(tab: TabModel): boolean {
    const state = recoveryDialog.value;
    if (state === null) {
      return false;
    }
    if (tab.kind === "workspace") {
      const root = options.workspace.value?.root ?? "";
      return state.raw.some(
        (item) =>
          item.kind === "workspace" &&
          item.root === root &&
          item.path === tab.path,
      );
    }
    if (tab.kind === "single") {
      return state.raw.some(
        (item) => item.kind === "single" && sameFilePath(item.path, tab.path),
      );
    }
    return false;
  }

  function closeRecoveryDialog() {
    recoveryDialog.value = null;
    const resolve = resolveRecoveryClosed;
    resolveRecoveryClosed = null;
    recoveryClosed = null;
    resolve?.();
    options.rescheduleDirtyTabs();
  }

  /** Called every five seconds by the per-tab copy timer after the first copy. */
  function onRecoveryDue(tabId: number): boolean {
    const tab = options.findTab(tabId);
    if (tab === null || !needsRecoveryCopy(tab)) {
      return false;
    }
    writeRecoveryCopy(tabId);
    return true;
  }

  function startRecoveryTimer(tabId: number) {
    recoveryTicker.start(tabId);
  }

  function stopAllRecoveryTimers() {
    recoveryTicker.stopAll();
  }

  function deleteRecoveryForTab(tab: TabModel) {
    if (!isDocumentTab(tab)) return;
    const id = tab.recoveryId;
    tab.recoveryId = null;
    if (id === null) {
      return;
    }
    void trackRecovery(
      api.deleteRecovery(id, tab.kind === "workspace" ? tab.generation : 0),
    ).catch((error) => {
      console.warn("recovery: could not remove copy", error);
    });
  }

  /**
   * Stops the copy timer for a tab and removes its copy. It is used when the
   * text returns to the disk baseline, a tab closes, or a dialog discards the
   * changes. An in-flight write deletes its own result when it finds the tab
   * clean or gone.
   */
  function forgetRecoveryForTab(tab: TabModel) {
    if (!isDocumentTab(tab)) return;
    recoveryTicker.stop(tab.id);
    recoveryWrites.delete(tab.id);
    recoveryEpoch.set(tab.id, (recoveryEpoch.get(tab.id) ?? 0) + 1);
    deleteRecoveryForTab(tab);
  }

  function pruneClosedTabRecovery(tabId: number) {
    recoveryTicker.stop(tabId);
    recoveryWrites.delete(tabId);
    recoveryEpoch.delete(tabId);
  }

  function writeRecoveryCopy(tabId: number) {
    const tab = options.findTab(tabId);
    if (tab === null || !isDocumentTab(tab) || !needsRecoveryCopy(tab)) {
      return;
    }
    const payload = recoveryPayload(tab);
    if (payload === null) {
      return;
    }
    let state = recoveryWrites.get(tabId);
    if (state === undefined) {
      state = {
        written: null,
        writtenBaselineUnconfirmed: null,
        writing: false,
        queued: false,
      };
      recoveryWrites.set(tabId, state);
    }
    if (state.writing) {
      state.queued = true;
      return;
    }
    const baselineUnconfirmed = payload.baselineUnconfirmed === true;
    if (
      state.written === payload.text &&
      state.writtenBaselineUnconfirmed === baselineUnconfirmed
    ) {
      return;
    }
    state.writing = true;
    const captured = { ...payload };
    const generation = tab.kind === "workspace" ? tab.generation : 0;
    const epoch = recoveryEpoch.get(tabId) ?? 0;
    void trackRecovery(api.saveRecovery(captured, generation))
      .then((id) => {
        const current = options.findTab(tabId);
        if (
          (recoveryEpoch.get(tabId) ?? 0) !== epoch ||
          current === null ||
          !isDocumentTab(current) ||
          current.kind !== tab.kind ||
          current.path !== captured.path ||
          !needsRecoveryCopy(current)
        ) {
          if (
            current === null ||
            !isDocumentTab(current) ||
            current.recoveryId !== id
          ) {
            void trackRecovery(api.deleteRecovery(id, generation)).catch(
              () => {},
            );
          }
          return;
        }
        current.recoveryId = id;
        const currentState = recoveryWrites.get(tabId);
        if (currentState !== undefined) {
          currentState.written = captured.text;
          currentState.writtenBaselineUnconfirmed =
            captured.baselineUnconfirmed === true;
        }
      })
      .catch((error) => {
        // A failed copy only goes to the log; the editor keeps working.
        console.warn("recovery: could not write copy", error);
      })
      .finally(() => {
        const currentState = recoveryWrites.get(tabId);
        if (currentState === undefined) {
          return;
        }
        currentState.writing = false;
        const current = options.findTab(tabId);
        if (
          currentState.queued &&
          current !== null &&
          isDocumentTab(current) &&
          isDirty(current)
        ) {
          currentState.queued = false;
          writeRecoveryCopy(tabId);
        } else {
          currentState.queued = false;
        }
      });
  }

  function writeAllRecoveryCopies() {
    for (const tab of options.tabs.value) {
      if (needsRecoveryCopy(tab)) {
        writeRecoveryCopy(tab.id);
      }
    }
  }

  /** Re-protects tabs whose copies were removed before a failed close. */
  function resumeRecoveryCopies(closing: readonly TabModel[]) {
    for (const tab of closing) {
      const current = options.findTab(tab.id);
      if (current === null || !needsRecoveryCopy(current)) {
        continue;
      }
      startRecoveryTimer(current.id);
      writeRecoveryCopy(current.id);
    }
  }

  /**
   * A timed-out close/switch may leave an old delete in flight. Recovery ids are
   * deterministic per kind/root/path, and the write cache suppresses identical
   * text, so rewriting before that delete settles could lose the new copy. Wait
   * for the old operations, reset the cache, then write again.
   */
  async function resumeRecoveryCopiesAfterPending(
    closing: readonly TabModel[],
  ) {
    while (pendingRecoveryOperations.size > 0) {
      await Promise.allSettled([...pendingRecoveryOperations]);
    }
    for (const tab of closing) {
      const state = recoveryWrites.get(tab.id);
      if (state !== undefined) {
        state.written = null;
        state.writtenBaselineUnconfirmed = null;
      }
    }
    resumeRecoveryCopies(closing);
  }

  async function maybeShowRecoveryDialog() {
    if (recoveryChecking.value || recoveryDialog.value !== null) {
      return;
    }
    recoveryChecking.value = true;
    const generation = recoveryGeneration();
    try {
      const listing = await api.listRecovery(generation);
      if (recoveryGeneration() !== generation) {
        return;
      }
      if (listing.items.length === 0) {
        return;
      }
      recoveryClosed = new Promise<void>((resolve) => {
        resolveRecoveryClosed = resolve;
      });
      options.onBeforeShowDialog();
      recoveryDialog.value = {
        items: listing.items.map(presentRecoveryItem),
        raw: listing.items,
        otherFolders: listing.otherFolders,
      };
    } catch (error) {
      console.warn("recovery: could not list copies", error);
    } finally {
      recoveryChecking.value = false;
    }
  }

  async function discardRecoveryCopies() {
    const state = recoveryDialog.value;
    if (state === null || recoveryApplying) {
      return;
    }
    recoveryApplying = true;
    try {
      await trackRecovery(
        api.discardRecovery(
          state.raw.map((item) => item.id),
          recoveryGeneration(),
        ),
      );
      closeRecoveryDialog();
    } catch (error) {
      options.showNotice(`无法丢弃恢复内容：${errorText(error)}`, "danger");
    } finally {
      recoveryApplying = false;
    }
  }

  /**
   * Puts recovered text into a tab without writing anything. The copy id stays
   * attached so saving, loading the disk version or closing the tab removes it.
   */
  function setRecoveredContent(
    tab: DocumentTabModel,
    item: RecoveryItem,
    mode: "review" | "restore",
    existing: boolean,
  ) {
    options.clearTabSaveTimers(tab.id);
    recoveryTicker.stop(tab.id);
    recoveryWrites.delete(tab.id);
    recoveryEpoch.set(tab.id, (recoveryEpoch.get(tab.id) ?? 0) + 1);

    const text = normalizeLineEndings(item.text);
    // The copy on disk already has this text. Remember it so a later
    // save-before-close pass does not rewrite the copy and lose its diskHash.
    recoveryWrites.set(tab.id, {
      written: text,
      // A review copy was written before the page could confirm a baseline, so
      // an untouched tab does not need an identical rewrite on close. Any edit
      // or external state change compares against the actual current flag.
      writtenBaselineUnconfirmed: mode === "review",
      writing: false,
      queued: false,
    });

    // An existing tab may have received a newer disk baseline from the watcher
    // while the dialog was open. Never replace it with the older List snapshot.
    const itemDiskText =
      item.diskState === "missing" ? "" : normalizeLineEndings(item.diskText);
    const diskText = existing ? tab.originalText : itemDiskText;
    let diskState: "same" | "changed" | "missing";
    if (!existing) {
      diskState =
        item.diskState === "missing"
          ? "missing"
          : item.diskState === "same"
            ? "same"
            : "changed";
    } else if (item.diskState === "missing") {
      diskState = "missing";
    } else if (itemDiskText === diskText) {
      diskState = item.diskState === "same" ? "same" : "changed";
    } else if (tab.externalState === "none" && !isDirty(tab)) {
      // The tab's baseline is current disk content, newer than the snapshot.
      diskState = text === diskText ? "same" : "changed";
    } else {
      diskState = "changed";
    }
    const detected = existing
      ? { ending: tab.lineEnding, mixed: tab.mixedLineEndings }
      : item.diskState === "missing"
        ? { ending: asLineEnding(item.lineEnding), mixed: false }
        : detectLineEndings(item.diskText);

    const active = tab.id === options.activeTabId.value;
    tab.text = text;
    const assessment = assessDocumentSize(text);
    tab.largeDocument = assessment;
    if (assessment.tier === "normal") {
      tab.largeWarningDismissed = false;
    }
    tab.originalText = diskText;
    tab.lineEnding = detected.ending;
    tab.mixedLineEndings = detected.mixed;
    tab.saveError = null;
    tab.saveErrorDetail = null;
    tab.externalState =
      diskState === "missing"
        ? "deleted"
        : diskState === "changed"
          ? "modified"
          : "none";
    tab.revision += 1;
    tab.restored = mode === "review";
    tab.savePhase = tab.restored
      ? "paused"
      : detected.mixed
        ? "mixed"
        : "editing";
    tab.recoveryId = item.id;
    if (!active) {
      tab.snapshot = null;
    }
    if (active) {
      options.replaceActiveEditorDocument(text);
    }
  }

  /**
   * Opens one recovered document. With mode "review" it stays paused behind the
   * recovery banner; with "restore" unchanged disk content is queued for the
   * normal autosave. Returns null when the item cannot be used, typically a
   * single-file path that no longer resolves safely.
   */
  async function applyRecoveryItem(
    item: RecoveryItem,
    mode: "review" | "restore",
  ): Promise<TabModel | null> {
    if (!item.restorable) {
      return null;
    }
    if (item.kind === "workspace") {
      const current = options.workspace.value;
      if (current === null || current.root !== item.root) {
        return null;
      }
      const existing = options.findOpenTabForWorkspacePath(
        current.root,
        item.path,
      );
      if (existing !== undefined) {
        if (isDirty(existing) && existing.recoveryId === null) {
          return null;
        }
        setRecoveredContent(existing, item, mode, true);
        await options.activateTab(existing.id, false);
        return existing;
      }
      const tab = options.makeMarkdownTab(
        "workspace",
        item.path,
        item.name,
        item.text,
        { generation: current.generation },
      );
      setRecoveredContent(tab, item, mode, false);
      options.insertTab(tab);
      await options.activateTab(tab.id, false);
      return tab;
    }

    try {
      await api.restoreRecoverySingleFile(item.id);
    } catch {
      return null;
    }
    const existing = options.tabs.value.find(
      (tab): tab is DocumentTabModel =>
        isDocumentTab(tab) &&
        tab.kind === "single" &&
        sameFilePath(tab.path, item.path),
    );
    if (existing !== undefined) {
      if (isDirty(existing) && existing.recoveryId === null) {
        return null;
      }
      setRecoveredContent(existing, item, mode, true);
      await options.activateTab(existing.id, false);
      return existing;
    }
    const tab = options.makeMarkdownTab(
      "single",
      item.path,
      item.name,
      item.text,
    );
    setRecoveredContent(tab, item, mode, false);
    options.insertTab(tab);
    await options.activateTab(tab.id, false);
    return tab;
  }

  async function finishRecovery(mode: "review" | "restore") {
    const state = recoveryDialog.value;
    if (state === null || recoveryApplying) {
      return;
    }
    recoveryApplying = true;
    const generation = recoveryGeneration();
    const autosave: number[] = [];
    const skipped: string[] = [];
    try {
      // The dialog can stay open for a long time. Re-read the disk state so a
      // sync client or `git pull` cannot be mistaken for the version the user
      // saw when the dialog opened.
      let listing: RecoveryListing;
      try {
        listing = await api.listRecovery(generation);
      } catch (error) {
        options.showNotice(`无法确认恢复内容：${errorText(error)}`, "danger");
        return;
      }
      if (recoveryGeneration() !== generation) {
        return;
      }
      const latest = new Map(listing.items.map((item) => [item.id, item]));
      for (const original of state.raw) {
        const item = latest.get(original.id);
        if (item === undefined) {
          skipped.push(original.name);
          continue;
        }
        const tab = await applyRecoveryItem(item, mode);
        if (tab === null) {
          skipped.push(item.name);
          continue;
        }
        if (mode === "restore" && item.diskState === "same") {
          autosave.push(tab.id);
        }
      }
    } finally {
      recoveryApplying = false;
    }
    closeRecoveryDialog();
    for (const id of autosave) {
      const tab = options.findTab(id);
      if (
        tab !== null &&
        isDocumentTab(tab) &&
        isDirty(tab) &&
        !tab.restored
      ) {
        options.scheduleAutosave(id);
      }
    }
    if (skipped.length > 0) {
      options.showNotice(`有 ${skipped.length} 个文件无法恢复`, "danger");
    }
    await nextTick();
    options.focusEditor();
  }

  async function latestRecoveryItem(
    id: string,
    generation: number,
  ): Promise<RecoveryItem | null> {
    const listing = await api.listRecovery(generation);
    return listing.items.find((item) => item.id === id) ?? null;
  }

  /** Updates only the disk baseline and external state; the text stays put. */
  function applyRecoveryDiskChange(tab: TabModel, item: RecoveryItem) {
    if (!isDocumentTab(tab)) return;
    options.clearTabSaveTimers(tab.id);
    recoveryTicker.stop(tab.id);
    const missing = item.diskState === "missing";
    const detected = missing
      ? { ending: tab.lineEnding, mixed: false }
      : detectLineEndings(item.diskText);
    tab.originalText = missing ? "" : normalizeLineEndings(item.diskText);
    tab.lineEnding = detected.ending;
    tab.mixedLineEndings = detected.mixed;
    tab.externalState = missing ? "deleted" : "modified";
    tab.restored = false;
    tab.revision += 1;
    tab.savePhase = detected.mixed ? "mixed" : "editing";
  }

  async function keepRestoredContent() {
    const tab = options.currentMarkdown.value;
    if (tab === null) {
      return;
    }
    const revision = tab.revision;
    const recoveryId = tab.recoveryId;
    if (recoveryId !== null) {
      const generation = recoveryGeneration();
      let item: RecoveryItem | null;
      try {
        item = await latestRecoveryItem(recoveryId, generation);
      } catch (error) {
        options.showNotice(`无法确认磁盘状态：${errorText(error)}`, "danger");
        return;
      }
      const current = options.findTab(tab.id);
      if (
        current === null ||
        !isDocumentTab(current) ||
        current.recoveryId !== recoveryId
      ) {
        return;
      }
      if (current.revision !== revision || current.externalState !== "none") {
        // A watcher update landed while List was running. Its revision bump
        // makes the force save fail, but do not keep offering a stale decision.
        current.restored = false;
        return;
      }
      if (item !== null) {
        if (!item.restorable) {
          applyRecoveryDiskChange(current, item);
          return;
        }
        if (item.diskState === "missing") {
          applyRecoveryDiskChange(current, item);
          return;
        }
        // The page may have rewritten this copy without a disk hash after an
        // edit, so List reports "changed" even when the disk text is unchanged.
        // originalText is the baseline the user saw when reviewing the copy.
        if (normalizeLineEndings(item.diskText) !== current.originalText) {
          applyRecoveryDiskChange(current, item);
          return;
        }
      }
    }
    tab.restored = false;
    if (tab.savePhase === "paused") {
      tab.savePhase = tab.saveError === null ? "editing" : "failed";
    }
    void options.saveTab(tab.id, true, revision);
  }

  return {
    recoveryDialog,
    recoveryChecking,
    needsRecoveryCopy,
    waitForRecoveryOperations,
    waitForDialogClosed,
    tabInRecoveryDialog,
    startRecoveryTimer,
    stopAllRecoveryTimers,
    forgetRecoveryForTab,
    pruneClosedTabRecovery,
    writeRecoveryCopy,
    writeAllRecoveryCopies,
    resumeRecoveryCopies,
    resumeRecoveryCopiesAfterPending,
    maybeShowRecoveryDialog,
    discardRecoveryCopies,
    finishRecovery,
    keepRestoredContent,
  };
}
