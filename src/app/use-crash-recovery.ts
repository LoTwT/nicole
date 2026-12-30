import { nextTick, ref, type ComputedRef, type Ref } from "vue";
import { assessDocumentSize } from "../editor/large-document";
import * as backendSvc from "../services/backend";
import type { RecoveryCopy, RecoveryItem, RecoveryListing } from "../services/backend";
import { errorText } from "./format";
import { detectLineEndings, normalizeLineEndings, type LineEnding } from "./line-endings";
import { sameFilePath } from "./paths";
import { createRecoveryTimers, formatRecoveryTime, type RecoveryDialogItem } from "./recovery";
import { isDirty, isDocumentTab, isEditableTab, type DocumentTabModel, type TabModel } from "./tabs";
import { describeWordDifference } from "./word-count";

export const RECOVERY_OPERATION_TIMEOUT_MS = 5000;
export interface RecoveryBackend {
  saveRecovery: (copy: RecoveryCopy, generation: number) => Promise<string>;
  deleteRecovery: (id: string, generation: number) => Promise<void>;
  discardRecovery: (ids: string[], generation: number) => Promise<void>;
  listRecovery: (generation: number) => Promise<RecoveryListing>;
  restoreRecoverySingleFile: (id: string) => Promise<unknown>;
}
export interface CrashRecoveryWorkspace { root: string; generation: number }

export const needsRecoveryCopy = (tab: TabModel): boolean =>
  isEditableTab(tab) && (isDirty(tab) || tab.externalState === "deleted");

export function presentRecoveryItem(item: RecoveryItem): RecoveryDialogItem {
  const note = !item.restorable
    ? item.reason ? `无法恢复（${item.reason}）` : "无法恢复"
    : item.diskState === "changed" ? "磁盘上的文件已更改"
    : item.diskState === "missing" ? "文件已不存在"
    : describeWordDifference(item.text, item.diskText);
  return { id: item.id, name: item.name, location: item.path, time: formatRecoveryTime(item.savedAt), note, unable: !item.restorable };
}

export function useCrashRecovery(options: {
  backend?: Partial<RecoveryBackend>;
  tabs: Ref<TabModel[]>; activeTabId: Ref<number | null>;
  currentMarkdown: ComputedRef<DocumentTabModel | null>; workspace: Ref<CrashRecoveryWorkspace | null>;
  findTab: (id: number | null) => TabModel | null;
  findOpenTabForWorkspacePath: (root: string, path: string) => DocumentTabModel | undefined;
  makeMarkdownTab: (kind: "workspace" | "single", path: string, name: string, text: string, opts?: { generation?: number }) => DocumentTabModel;
  insertTab: (tab: DocumentTabModel) => void; activateTab: (id: number, focus?: boolean) => Promise<unknown>;
  clearTabSaveTimers: (tabId: number) => void; scheduleAutosave: (tabId: number) => void; rescheduleDirtyTabs: () => void;
  saveTab: (tabId: number, force?: boolean, revisionAtRequest?: number) => Promise<boolean>;
  replaceActiveEditorDocument: (text: string) => void; focusEditor: () => void;
  onBeforeShowDialog: () => void; showNotice: (text: string, tone: "danger") => void;
}) {
  const api: RecoveryBackend = { ...backendSvc, ...options.backend };
  const recoveryDialog = ref<{ items: RecoveryDialogItem[]; raw: RecoveryItem[]; otherFolders: number } | null>(null);
  const recoveryChecking = ref(false);
  const writes = new Map<number, { written: string | null; unconfirmed: boolean | null; writing: boolean; queued: boolean }>();
  const epochs = new Map<number, number>();
  const pendingOps = new Set<Promise<unknown>>();
  const ticker = createRecoveryTimers((id) => {
    const tab = options.findTab(id);
    if (tab === null || !needsRecoveryCopy(tab)) return false;
    writeRecoveryCopy(id);
    return true;
  });
  let recoveryClosed: Promise<void> | null = null, resolveClosed: (() => void) | null = null, applying = false;

  const recoveryGeneration = () => options.workspace.value?.generation ?? 0;
  function trackRecovery<T>(promise: Promise<T>): Promise<T> {
    pendingOps.add(promise);
    void promise.finally(() => pendingOps.delete(promise)).catch(() => {});
    return promise;
  }

  async function waitForRecoveryOperations(timeoutMs = Number.POSITIVE_INFINITY): Promise<boolean> {
    if (timeoutMs <= 0) return pendingOps.size === 0;
    const deadline = Number.isFinite(timeoutMs) ? Date.now() + timeoutMs : Number.POSITIVE_INFINITY;
    while (pendingOps.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const settled = Promise.allSettled([...pendingOps]);
      if (!Number.isFinite(deadline)) await settled;
      else {
        let timer!: ReturnType<typeof setTimeout>;
        await Promise.race([settled, new Promise((r) => { timer = setTimeout(r, remaining); })]);
        clearTimeout(timer);
      }
    }
    return true;
  }

  const waitForDialogClosed = async () => { while (recoveryDialog.value !== null && recoveryClosed !== null) await recoveryClosed; };

  function tabInRecoveryDialog(tab: TabModel): boolean {
    const raw = recoveryDialog.value?.raw;
    if (!raw) return false;
    const root = options.workspace.value?.root ?? "";
    return tab.kind === "workspace"
      ? raw.some((i) => i.kind === "workspace" && i.root === root && i.path === tab.path)
      : tab.kind === "single" && raw.some((i) => i.kind === "single" && sameFilePath(i.path, tab.path));
  }

  function closeRecoveryDialog() {
    recoveryDialog.value = null;
    const resolve = resolveClosed;
    resolveClosed = null; recoveryClosed = null;
    resolve?.();
    options.rescheduleDirtyTabs();
  }

  function forgetRecoveryForTab(tab: TabModel) {
    if (!isDocumentTab(tab)) return;
    ticker.stop(tab.id); writes.delete(tab.id);
    epochs.set(tab.id, (epochs.get(tab.id) ?? 0) + 1);
    const id = tab.recoveryId;
    tab.recoveryId = null;
    if (id !== null) {
      void trackRecovery(api.deleteRecovery(id, tab.kind === "workspace" ? tab.generation : 0))
        .catch((error) => console.warn("recovery: could not remove copy", error));
    }
  }

  const pruneClosedTabRecovery = (tabId: number) => { ticker.stop(tabId); writes.delete(tabId); epochs.delete(tabId); };

  function writeRecoveryCopy(tabId: number) {
    const tab = options.findTab(tabId);
    if (tab === null || !isEditableTab(tab) || !needsRecoveryCopy(tab)) return;
    const root = tab.kind === "workspace" ? (options.workspace.value?.root ?? "") : "";
    if (tab.kind === "workspace" && !root) return;
    const unconfirmed = tab.externalState !== "none" || tab.restored;
    const payload: RecoveryCopy = {
      kind: tab.kind, root, path: tab.path, lineEnding: tab.lineEnding, text: tab.text, baselineUnconfirmed: unconfirmed,
    };
    let state = writes.get(tabId);
    if (!state) { state = { written: null, unconfirmed: null, writing: false, queued: false }; writes.set(tabId, state); }
    if (state.writing) { state.queued = true; return; }
    if (state.written === payload.text && state.unconfirmed === unconfirmed) return;
    state.writing = true;
    const generation = tab.kind === "workspace" ? tab.generation : 0, epoch = epochs.get(tabId) ?? 0;
    void (async () => {
      try {
        const id = await trackRecovery(api.saveRecovery(payload, generation));
        const cur = options.findTab(tabId);
        if (
          (epochs.get(tabId) ?? 0) !== epoch || cur === null || !isDocumentTab(cur) ||
          cur.kind !== tab.kind || cur.path !== payload.path || !needsRecoveryCopy(cur)
        ) {
          if (cur === null || !isDocumentTab(cur) || cur.recoveryId !== id) {
            void trackRecovery(api.deleteRecovery(id, generation)).catch(() => {});
          }
          return;
        }
        cur.recoveryId = id;
        const cs = writes.get(tabId);
        if (cs) { cs.written = payload.text; cs.unconfirmed = unconfirmed; }
      } catch (error) { console.warn("recovery: could not write copy", error); }
      finally {
        const cs = writes.get(tabId);
        if (!cs) return;
        const { queued } = cs;
        cs.writing = false; cs.queued = false;
        const cur = options.findTab(tabId);
        if (queued && cur !== null && needsRecoveryCopy(cur)) writeRecoveryCopy(tabId);
      }
    })();
  }

  const writeAllRecoveryCopies = () => { for (const t of options.tabs.value) if (needsRecoveryCopy(t)) writeRecoveryCopy(t.id); };
  function resumeRecoveryCopies(closing: readonly TabModel[]) {
    for (const t of closing) {
      const cur = options.findTab(t.id);
      if (cur !== null && needsRecoveryCopy(cur)) { ticker.start(cur.id); writeRecoveryCopy(cur.id); }
    }
  }
  async function resumeRecoveryCopiesAfterPending(closing: readonly TabModel[]) {
    while (pendingOps.size > 0) await Promise.allSettled([...pendingOps]);
    for (const t of closing) { const s = writes.get(t.id); if (s) { s.written = null; s.unconfirmed = null; } }
    resumeRecoveryCopies(closing);
  }

  async function maybeShowRecoveryDialog() {
    if (recoveryChecking.value || recoveryDialog.value !== null) return;
    recoveryChecking.value = true;
    const gen = recoveryGeneration();
    try {
      const listing = await api.listRecovery(gen);
      if (recoveryGeneration() !== gen || !listing.items.length) return;
      recoveryClosed = new Promise<void>((resolve) => { resolveClosed = resolve; });
      options.onBeforeShowDialog();
      recoveryDialog.value = { items: listing.items.map(presentRecoveryItem), raw: listing.items, otherFolders: listing.otherFolders };
    } catch (error) { console.warn("recovery: could not list copies", error); }
    finally { recoveryChecking.value = false; }
  }

  async function discardRecoveryCopies() {
    const state = recoveryDialog.value;
    if (state === null || applying) return;
    applying = true;
    try { await trackRecovery(api.discardRecovery(state.raw.map((i) => i.id), recoveryGeneration())); closeRecoveryDialog(); }
    catch (error) { options.showNotice(`无法丢弃恢复内容：${errorText(error)}`, "danger"); }
    finally { applying = false; }
  }

  function setRecoveredContent(tab: DocumentTabModel, item: RecoveryItem, mode: "review" | "restore", existing: boolean) {
    options.clearTabSaveTimers(tab.id);
    ticker.stop(tab.id);
    epochs.set(tab.id, (epochs.get(tab.id) ?? 0) + 1);
    const text = normalizeLineEndings(item.text);
    writes.set(tab.id, { written: text, unconfirmed: mode === "review", writing: false, queued: false });
    const itemDiskText = item.diskState === "missing" ? "" : normalizeLineEndings(item.diskText);
    const diskText = existing ? tab.originalText : itemDiskText;
    const diskState = item.diskState === "missing" ? "missing"
      : !existing || itemDiskText === diskText ? (item.diskState === "same" ? "same" : "changed")
      : tab.externalState === "none" && !isDirty(tab) && text === diskText ? "same" : "changed";
    const ending = (item.lineEnding === "\r\n" || item.lineEnding === "\r" ? item.lineEnding : "\n") as LineEnding;
    const detected = existing ? { ending: tab.lineEnding, mixed: tab.mixedLineEndings }
      : item.diskState === "missing" ? { ending, mixed: false } : detectLineEndings(item.diskText);
    const active = tab.id === options.activeTabId.value, assessment = assessDocumentSize(text);
    Object.assign(tab, {
      text, largeDocument: assessment, originalText: diskText,
      ...(assessment.tier === "normal" ? { largeWarningDismissed: false } : {}),
      lineEnding: detected.ending, mixedLineEndings: detected.mixed, saveError: null, saveErrorDetail: null,
      externalState: diskState === "missing" ? "deleted" : diskState === "changed" ? "modified" : "none",
      revision: tab.revision + 1, restored: mode === "review",
      savePhase: mode === "review" ? "paused" : detected.mixed ? "mixed" : "editing",
      recoveryId: item.id, ...(active ? {} : { snapshot: null }),
    });
    if (active) options.replaceActiveEditorDocument(text);
  }

  async function applyRecoveryItem(item: RecoveryItem, mode: "review" | "restore"): Promise<TabModel | null> {
    if (!item.restorable) return null;
    let existing: DocumentTabModel | undefined, tabOpts: { generation?: number } | undefined;
    if (item.kind === "workspace") {
      const cur = options.workspace.value;
      if (!cur || cur.root !== item.root) return null;
      existing = options.findOpenTabForWorkspacePath(cur.root, item.path);
      tabOpts = { generation: cur.generation };
    } else {
      try { await api.restoreRecoverySingleFile(item.id); } catch { return null; }
      existing = options.tabs.value.find((t): t is DocumentTabModel => isDocumentTab(t) && t.kind === "single" && sameFilePath(t.path, item.path));
    }
    if (existing !== undefined && isDirty(existing) && existing.recoveryId === null) return null;
    const tab = existing ?? options.makeMarkdownTab(item.kind === "workspace" ? "workspace" : "single", item.path, item.name, item.text, tabOpts);
    setRecoveredContent(tab, item, mode, existing !== undefined);
    if (!existing) options.insertTab(tab);
    await options.activateTab(tab.id, false);
    return tab;
  }

  async function finishRecovery(mode: "review" | "restore") {
    const state = recoveryDialog.value;
    if (state === null || applying) return;
    applying = true;
    const gen = recoveryGeneration(), autosave: number[] = [], skipped: string[] = [];
    try {
      let listing: RecoveryListing;
      try { listing = await api.listRecovery(gen); }
      catch (error) { options.showNotice(`无法确认恢复内容：${errorText(error)}`, "danger"); return; }
      if (recoveryGeneration() !== gen) return;
      const latest = new Map(listing.items.map((i) => [i.id, i]));
      for (const orig of state.raw) {
        const item = latest.get(orig.id), tab = item ? await applyRecoveryItem(item, mode) : null;
        if (!item || !tab) skipped.push((item ?? orig).name);
        else if (mode === "restore" && item.diskState === "same") autosave.push(tab.id);
      }
    } finally { applying = false; }
    closeRecoveryDialog();
    for (const id of autosave) {
      const tab = options.findTab(id);
      if (tab !== null && isDocumentTab(tab) && isDirty(tab) && !tab.restored) options.scheduleAutosave(id);
    }
    if (skipped.length > 0) options.showNotice(`有 ${skipped.length} 个文件无法恢复`, "danger");
    await nextTick();
    options.focusEditor();
  }

  async function keepRestoredContent() {
    const tab = options.currentMarkdown.value;
    if (tab === null) return;
    const { revision, recoveryId } = tab;
    if (recoveryId !== null) {
      let item: RecoveryItem | null;
      try { item = (await api.listRecovery(recoveryGeneration())).items.find((i) => i.id === recoveryId) ?? null; }
      catch (error) { options.showNotice(`无法确认磁盘状态：${errorText(error)}`, "danger"); return; }
      const cur = options.findTab(tab.id);
      if (cur === null || !isDocumentTab(cur) || cur.recoveryId !== recoveryId) return;
      if (cur.revision !== revision || cur.externalState !== "none") { cur.restored = false; return; }
      if (item !== null && (!item.restorable || item.diskState === "missing" || normalizeLineEndings(item.diskText) !== cur.originalText)) {
        options.clearTabSaveTimers(cur.id);
        ticker.stop(cur.id);
        const missing = item.diskState === "missing";
        const detected = missing ? { ending: cur.lineEnding, mixed: false } : detectLineEndings(item.diskText);
        Object.assign(cur, {
          originalText: missing ? "" : normalizeLineEndings(item.diskText),
          lineEnding: detected.ending, mixedLineEndings: detected.mixed,
          externalState: missing ? "deleted" : "modified", restored: false,
          revision: cur.revision + 1, savePhase: detected.mixed ? "mixed" : "editing",
        });
        return;
      }
    }
    tab.restored = false;
    if (tab.savePhase === "paused") tab.savePhase = tab.saveError === null ? "editing" : "failed";
    void options.saveTab(tab.id, true, revision);
  }

  return {
    recoveryDialog, recoveryChecking, needsRecoveryCopy, waitForRecoveryOperations,
    waitForDialogClosed, tabInRecoveryDialog, startRecoveryTimer: (id: number) => ticker.start(id),
    stopAllRecoveryTimers: () => ticker.stopAll(), forgetRecoveryForTab, pruneClosedTabRecovery,
    writeRecoveryCopy, writeAllRecoveryCopies, resumeRecoveryCopies, resumeRecoveryCopiesAfterPending,
    maybeShowRecoveryDialog, discardRecoveryCopies, finishRecovery, keepRestoredContent,
  };
}
