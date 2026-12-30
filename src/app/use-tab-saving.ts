import type { Ref } from "vue";
import { writeFile, writeSingleFile } from "../services/backend";
import { errorText } from "./format";
import { withLineEnding } from "./line-endings";
import { saveFailureMessage } from "./status";
import { isDirty, isDocumentTab, isEditableTab, type TabModel } from "./tabs";

export const AUTOSAVE_DELAY_MS = 1000;
export const SAVING_DISPLAY_DELAY_MS = 300;
const LONE_MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph", "OS"]);

export interface TabSavingBackend {
  writeFile: (path: string, content: string, generation: number) => Promise<void>;
  writeSingleFile: (path: string, content: string) => Promise<void>;
}
export interface CompositionEditorView {
  readonly compositionStarted: boolean; readonly composing: boolean; readonly hasFocus: boolean;
}

export function useTabSaving(options: {
  backend?: Partial<TabSavingBackend>;
  tabs: Ref<TabModel[]>; activeTabId: Ref<number | null>; editorComposing: Ref<boolean>;
  findTab: (id: number | null) => TabModel | null; getEditorView: () => CompositionEditorView | null;
  isBlockedByReferenceRename: () => boolean; isTabFrozenByRecovery: (tab: TabModel) => boolean;
  markExternalState: (tab: TabModel, next: "none" | "modified" | "deleted") => void;
  writeRecoveryCopy: (tabId: number) => void; startRecoveryTimer: (tabId: number) => void;
  forgetRecoveryForTab: (tab: TabModel) => void;
  onActiveCompositionEnd?: () => void; onFlushAuxiliary?: () => void;
  onBeforeExitSave?: () => void; onAfterExitSave?: () => void;
  windowTarget?: Pick<Window, "addEventListener" | "removeEventListener">;
  documentTarget?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
}) {
  const api: TabSavingBackend = { writeFile, writeSingleFile, ...options.backend };
  const win = options.windowTarget ?? (typeof window === "undefined" ? null : window);
  const doc = options.documentTarget ?? (typeof document === "undefined" ? null : document);
  let saveQueue: Promise<boolean> = Promise.resolve(true), mounted = false;
  const saveTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const savingTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const invalidatedCompositions = new Set<number>(), writesInFlight = new Map<number, number>();

  const clearTimer = (map: Map<number, ReturnType<typeof setTimeout>>, id: number) => {
    const t = map.get(id); if (t !== undefined) { clearTimeout(t); map.delete(id); }
  };
  const clearTabSaveTimer = (id: number) => clearTimer(saveTimers, id);
  const clearTabTimers = (id: number) => { clearTimer(saveTimers, id); clearTimer(savingTimers, id); };
  const isWriteInFlight = (tabId: number): boolean => (writesInFlight.get(tabId) ?? 0) > 0;
  const waitForSaveQueue = async (): Promise<void> => { await saveQueue; };

  function rescheduleDirtyTabs() {
    for (const tab of options.tabs.value) {
      if (
        isEditableTab(tab) && isDirty(tab) && !tab.restored && tab.externalState === "none" &&
        !tab.mixedLineEndings && tab.savePhase === "editing" && !saveTimers.has(tab.id)
      ) scheduleAutosave(tab.id);
    }
  }

  const autosaveBlockedByComposition = (tabId: number): boolean => {
    const view = options.getEditorView();
    return Boolean(
      tabId === options.activeTabId.value && view && !invalidatedCompositions.has(tabId) &&
      (view.compositionStarted || view.composing) && view.hasFocus,
    );
  };

  function noteCompositionEndKey(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || LONE_MODIFIER_KEYS.has(event.key)) return;
    options.editorComposing.value = false;
    const tab = options.findTab(options.activeTabId.value), view = options.getEditorView();
    if (tab && view && (view.compositionStarted || view.composing)) invalidatedCompositions.add(tab.id);
  }

  function handleEditorCompositionStart(tabId: number) {
    invalidatedCompositions.delete(tabId);
    if (tabId === options.activeTabId.value) options.editorComposing.value = true;
  }

  function scheduleAutosave(tabId: number) {
    clearTabSaveTimer(tabId);
    saveTimers.set(tabId, setTimeout(() => {
      saveTimers.delete(tabId);
      if (autosaveBlockedByComposition(tabId)) scheduleAutosave(tabId);
      else void saveTab(tabId, false, undefined, "autosave");
    }, AUTOSAVE_DELAY_MS));
  }

  function applyAutosaveState(tab: TabModel) {
    if (!isEditableTab(tab)) return;
    if (tab.text === tab.originalText) {
      clearTabSaveTimer(tab.id);
      if (tab.externalState === "deleted") options.writeRecoveryCopy(tab.id);
      else { options.forgetRecoveryForTab(tab); tab.restored = false; }
      if (tab.savePhase !== "failed" && tab.savePhase !== "saving") tab.savePhase = "saved";
      return;
    }
    options.startRecoveryTimer(tab.id);
    if (tab.mixedLineEndings) { clearTabSaveTimer(tab.id); tab.savePhase = "mixed"; options.writeRecoveryCopy(tab.id); }
    else if (tab.restored) { clearTabSaveTimer(tab.id); tab.savePhase = "paused"; }
    else { tab.savePhase = tab.saveError === null ? "editing" : "failed"; scheduleAutosave(tab.id); }
  }

  function handleEditorCompositionEnd(tabId: number) {
    const tab = options.findTab(tabId);
    if (tab === null || !isEditableTab(tab)) return;
    invalidatedCompositions.delete(tabId);
    if (tabId === options.activeTabId.value) { options.editorComposing.value = false; options.onActiveCompositionEnd?.(); }
    if (saveTimers.has(tabId) || tab.text === tab.originalText) applyAutosaveState(tab);
  }

  function saveTab(tabId: number, force = false, revisionAtRequest?: number, trigger: "autosave" | "explicit" = "explicit"): Promise<boolean> {
    if (options.isBlockedByReferenceRename()) return Promise.resolve(false);
    const tab = options.findTab(tabId);
    if (tab === null || !isDocumentTab(tab)) return Promise.resolve(true);
    if (options.isTabFrozenByRecovery(tab)) return Promise.resolve(false);
    const revision = revisionAtRequest ?? tab.revision;
    const next = saveQueue.then(() => saveTabNow(tabId, force, revision, trigger));
    saveQueue = next.then((saved) => saved, () => false);
    return next;
  }

  function stopForcedSave(tabId: number): false {
    clearTabSaveTimer(tabId);
    const tab = options.findTab(tabId);
    if (tab !== null && isDocumentTab(tab)) {
      if (tab.externalState !== "deleted" && tab.text !== tab.originalText) options.markExternalState(tab, "modified");
      tab.savePhase = "paused"; options.writeRecoveryCopy(tabId);
    }
    return false;
  }

  async function saveTabNow(tabId: number, force: boolean, revisionAtRequest: number, trigger: "autosave" | "explicit"): Promise<boolean> {
    let tab = options.findTab(tabId);
    if (tab === null || !isDocumentTab(tab)) return true;
    if (force && tab.revision !== revisionAtRequest) return stopForcedSave(tabId);
    if (!force && tab.restored) { tab.savePhase = "paused"; return false; }
    if (!force && tab.externalState !== "none" && (isDirty(tab) || tab.externalState === "deleted")) return false;
    let mustWrite = force;
    for (;;) {
      tab = options.findTab(tabId);
      if (tab === null || !isDocumentTab(tab)) return true;
      if (tab.mixedLineEndings && !force) { tab.savePhase = "mixed"; return false; }
      if (!isDirty(tab) && !mustWrite) {
        if (tab.savePhase !== "failed" && tab.savePhase !== "saving") tab.savePhase = "saved";
        return true;
      }
      if (!force && tab.externalState !== "none") { tab.savePhase = tab.saveError === null ? "editing" : "failed"; return false; }
      if (trigger === "autosave" && autosaveBlockedByComposition(tabId)) {
        tab.savePhase = tab.saveError === null ? "editing" : "failed"; scheduleAutosave(tabId); return false;
      }
      const { kind, path, generation, text, lineEnding } = tab, serialized = withLineEnding(text, lineEnding);
      writesInFlight.set(tabId, (writesInFlight.get(tabId) ?? 0) + 1);
      clearTimer(savingTimers, tabId);
      savingTimers.set(tabId, setTimeout(() => {
        savingTimers.delete(tabId);
        const cur = options.findTab(tabId);
        if (cur !== null && isDocumentTab(cur) && isWriteInFlight(tabId) && cur.savePhase !== "failed") cur.savePhase = "saving";
      }, SAVING_DISPLAY_DELAY_MS));
      const endWrite = () => {
        const rem = (writesInFlight.get(tabId) ?? 0) - 1;
        if (rem > 0) writesInFlight.set(tabId, rem); else writesInFlight.delete(tabId);
        clearTimer(savingTimers, tabId);
      };
      try {
        if (kind === "workspace") await api.writeFile(path, serialized, generation);
        else if (kind === "single") await api.writeSingleFile(path, serialized);
      } catch (error) {
        endWrite();
        const cur = options.findTab(tabId);
        if (cur !== null && isDocumentTab(cur) && cur.path === path) {
          const raw = errorText(error);
          Object.assign(cur, { saveError: saveFailureMessage(raw), saveErrorDetail: raw, savePhase: "failed" });
          options.writeRecoveryCopy(tabId);
        }
        return false;
      }
      endWrite();
      mustWrite = false;
      const cur = options.findTab(tabId);
      if (cur === null || !isDocumentTab(cur)) return true;
      if (force && cur.revision !== revisionAtRequest) return stopForcedSave(tabId);
      if (cur.path !== path || cur.kind !== kind) { cur.savePhase = "editing"; continue; }
      Object.assign(cur, { originalText: text, saveError: null, saveErrorDetail: null });
      if (force) cur.externalState = "none";
      if (cur.text === cur.originalText) { cur.savePhase = "saved"; cur.restored = false; options.forgetRecoveryForTab(cur); return true; }
      cur.savePhase = "editing";
    }
  }

  const saveMatching = async (pred: (t: TabModel) => boolean, force = false) =>
    (await Promise.all(options.tabs.value.filter(pred).map((t) => saveTab(t.id, force)))).every(Boolean);
  const saveAllTabs = (force = false) => saveMatching((t) => isDocumentTab(t) && t.kind !== "preview", force);
  const saveWorkspaceTabs = () => saveMatching((t) => t.kind === "workspace");
  const saveBeforeExit = () => {
    options.onFlushAuxiliary?.(); options.onBeforeExitSave?.(); void saveAllTabs(); options.onAfterExitSave?.();
  };
  const handleVisibilityChange = () => { if (doc?.visibilityState === "hidden") saveBeforeExit(); else options.onFlushAuxiliary?.(); };

  return {
    clearTabSaveTimer, clearTabTimers, isWriteInFlight, waitForSaveQueue, rescheduleDirtyTabs,
    noteCompositionEndKey, handleEditorCompositionStart, handleEditorCompositionEnd,
    scheduleAutosave, applyAutosaveState, saveTab, saveAllTabs, saveWorkspaceTabs,
    mount() {
      if (mounted) return;
      mounted = true;
      win?.addEventListener("beforeunload", saveBeforeExit);
      win?.addEventListener("pagehide", saveBeforeExit);
      doc?.addEventListener("visibilitychange", handleVisibilityChange);
    },
    dispose() {
      if (mounted) {
        mounted = false;
        win?.removeEventListener("beforeunload", saveBeforeExit);
        win?.removeEventListener("pagehide", saveBeforeExit);
        doc?.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      for (const t of [...saveTimers.values(), ...savingTimers.values()]) clearTimeout(t);
      saveTimers.clear(); savingTimers.clear();
    },
  };
}
