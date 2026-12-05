import type { Ref } from "vue";

import { writeFile, writeSingleFile } from "../services/backend";
import { withLineEnding } from "./line-endings";
import { saveFailureMessage } from "./status";
import {
  isDirty,
  isDocumentTab,
  isEditableTab,
  type TabModel,
} from "./tabs";

export const AUTOSAVE_DELAY_MS = 1000;
export const SAVING_DISPLAY_DELAY_MS = 300;

export type SaveTrigger = "autosave" | "explicit";

/** Keys that only change modifier state; a live composition can still send them. */
const LONE_MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "CapsLock",
  "AltGraph",
  "OS",
]);

export interface TabSavingBackend {
  writeFile: (path: string, content: string, generation: number) => Promise<void>;
  writeSingleFile: (path: string, content: string) => Promise<void>;
}

export interface CompositionEditorView {
  readonly compositionStarted: boolean;
  readonly composing: boolean;
  readonly hasFocus: boolean;
}

export interface TabSavingOptions {
  backend?: Partial<TabSavingBackend>;
  tabs: Ref<TabModel[]>;
  activeTabId: Ref<number | null>;
  editorComposing: Ref<boolean>;
  findTab: (id: number | null) => TabModel | null;
  getEditorView: () => CompositionEditorView | null;
  isBlockedByReferenceRename: () => boolean;
  isTabFrozenByRecovery: (tab: TabModel) => boolean;
  markExternalState: (
    tab: TabModel,
    next: "none" | "modified" | "deleted",
  ) => void;
  writeRecoveryCopy: (tabId: number) => void;
  startRecoveryTimer: (tabId: number) => void;
  forgetRecoveryForTab: (tab: TabModel) => void;
  /** Called when DOM composition ends on the active tab. */
  onActiveCompositionEnd?: () => void;
  /** Runs on every visibilitychange and at the start of exit flush (e.g. writing preferences). */
  onFlushAuxiliary?: () => void;
  /** Runs before saving all tabs on exit or visibility hidden (e.g. fonts & recovery copies). */
  onBeforeExitSave?: () => void;
  /** Runs after queuing saveAllTabs on exit or visibility hidden (e.g. persist tab layout). */
  onAfterExitSave?: () => void;
  /** Called after a workspace document finishes writing to disk. */
  onWorkspaceTabSaved?: (path: string, generation: number) => void;
  windowTarget?: Pick<Window, "addEventListener" | "removeEventListener">;
  documentTarget?: Pick<
    Document,
    "addEventListener" | "removeEventListener" | "visibilityState"
  >;
}

export interface TabSavingController {
  clearTabSaveTimer: (id: number) => void;
  clearSavingDisplay: (id: number) => void;
  clearTabTimers: (id: number) => void;
  clearAllTimers: () => void;
  isWriteInFlight: (tabId: number) => boolean;
  waitForSaveQueue: () => Promise<void>;
  rescheduleDirtyTabs: () => void;
  autosaveBlockedByComposition: (tabId: number) => boolean;
  noteCompositionEndKey: (event: KeyboardEvent) => void;
  handleEditorCompositionStart: (tabId: number) => void;
  handleEditorCompositionEnd: (tabId: number) => void;
  scheduleAutosave: (tabId: number) => void;
  applyAutosaveState: (tab: TabModel) => void;
  saveTab: (
    tabId: number,
    force?: boolean,
    revisionAtRequest?: number,
    trigger?: SaveTrigger,
  ) => Promise<boolean>;
  saveAllTabs: (force?: boolean) => Promise<boolean>;
  saveWorkspaceTabs: () => Promise<boolean>;
  handleVisibilityChange: () => void;
  saveBeforeExit: () => void;
  mount: () => void;
  dispose: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Coordinates serialized tab saves, autosave and saving-indicator timers,
 * IME composition save deferral/recovery, conflict/error state transitions,
 * and beforeunload/pagehide/visibilitychange exit flushes.
 */
export function useTabSaving(options: TabSavingOptions): TabSavingController {
  const api: TabSavingBackend = {
    writeFile,
    writeSingleFile,
    ...options.backend,
  };
  const win = options.windowTarget ?? window;
  const doc = options.documentTarget ?? document;

  let saveQueue: Promise<boolean> = Promise.resolve(true);
  const saveTimers = new Map<number, ReturnType<typeof setTimeout>>();
  // Tabs whose composition flag CodeMirror never cleared; a real key press
  // proves the IME is gone, until the next composition start or end.
  const invalidatedCompositions = new Set<number>();
  const savingTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const writesInFlight = new Map<number, number>();
  let mounted = false;

  function clearTabSaveTimer(id: number) {
    const timer = saveTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      saveTimers.delete(id);
    }
  }

  function clearSavingDisplay(id: number) {
    const timer = savingTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      savingTimers.delete(id);
    }
  }

  function clearTabTimers(id: number) {
    clearTabSaveTimer(id);
    clearSavingDisplay(id);
  }

  function clearAllTimers() {
    for (const id of [...saveTimers.keys()]) {
      clearTabSaveTimer(id);
    }
    for (const id of [...savingTimers.keys()]) {
      clearSavingDisplay(id);
    }
  }

  function isWriteInFlight(tabId: number): boolean {
    return (writesInFlight.get(tabId) ?? 0) > 0;
  }

  async function waitForSaveQueue(): Promise<void> {
    await saveQueue;
  }

  function rescheduleDirtyTabs() {
    for (const tab of options.tabs.value) {
      if (
        !isEditableTab(tab) ||
        !isDirty(tab) ||
        tab.restored ||
        tab.externalState !== "none" ||
        tab.mixedLineEndings ||
        tab.savePhase !== "editing" ||
        saveTimers.has(tab.id)
      ) {
        continue;
      }
      scheduleAutosave(tab.id);
    }
  }

  /**
   * Only the active tab has a mounted editor, and an IME only composes in a
   * focused editable. Checking the live view here keeps a missed
   * `compositionend` from freezing autosave: once that view is destroyed
   * (tab switch, close, remount) or the editor loses focus, the tab saves
   * normally again. `invalidatedCompositions` covers the remaining case where
   * CodeMirror's flag never clears while the view stays focused.
   */
  function autosaveBlockedByComposition(tabId: number): boolean {
    const view = options.getEditorView();
    if (tabId !== options.activeTabId.value || view === null) {
      return false;
    }
    if (invalidatedCompositions.has(tabId)) {
      return false;
    }
    return (view.compositionStarted || view.composing) && view.hasFocus;
  }

  /**
   * A fallback for a composition whose CodeMirror flag never clears while the
   * editor keeps focus; the 2026-11-08 Rime/WKWebView probe did not observe a
   * lost `compositionend`, so this is not a confirmed platform behavior. A key
   * that is neither part of a composition nor a lone modifier proves the IME
   * no longer owns the editor: ignore the stale flag for autosave until the
   * next composition start or end. This changes only the save decision;
   * CodeMirror's state and rendering stay untouched.
   */
  function noteCompositionEndKey(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    if (LONE_MODIFIER_KEYS.has(event.key)) {
      return;
    }
    // A real key proves the IME handed the editor back even if WKWebView missed
    // compositionend. Re-enable the toolbar before the autosave-only check.
    options.editorComposing.value = false;
    const tab = options.findTab(options.activeTabId.value);
    const view = options.getEditorView();
    if (tab === null || view === null) {
      return;
    }
    if (!view.compositionStarted && !view.composing) {
      return;
    }
    invalidatedCompositions.add(tab.id);
  }

  function handleEditorCompositionStart(tabId: number) {
    invalidatedCompositions.delete(tabId);
    if (tabId === options.activeTabId.value) {
      options.editorComposing.value = true;
    }
  }

  function scheduleAutosave(tabId: number) {
    clearTabSaveTimer(tabId);
    saveTimers.set(
      tabId,
      setTimeout(() => {
        saveTimers.delete(tabId);
        if (autosaveBlockedByComposition(tabId)) {
          // Recheck periodically instead of dropping the save: a real
          // composition end reschedules through handleEditorCompositionEnd,
          // and this covers the ones that never report one.
          scheduleAutosave(tabId);
          return;
        }
        void saveTab(tabId, false, undefined, "autosave");
      }, AUTOSAVE_DELAY_MS),
    );
  }

  /**
   * Applies the autosave policy to the tab's current text. Shared by document
   * changes and the end of a composition, which can happen without a change.
   */
  function applyAutosaveState(tab: TabModel) {
    if (!isEditableTab(tab)) return;
    const tabId = tab.id;
    if (tab.text === tab.originalText) {
      clearTabSaveTimer(tabId);
      if (tab.externalState === "deleted") {
        // The disk baseline is gone; the tab is the only remaining copy.
        options.writeRecoveryCopy(tabId);
      } else {
        options.forgetRecoveryForTab(tab);
        tab.restored = false;
      }
      if (tab.savePhase !== "failed" && tab.savePhase !== "saving") {
        tab.savePhase = "saved";
      }
      return;
    }
    options.startRecoveryTimer(tabId);
    if (tab.mixedLineEndings) {
      clearTabSaveTimer(tabId);
      tab.savePhase = "mixed";
      options.writeRecoveryCopy(tabId);
      return;
    }
    if (tab.restored) {
      clearTabSaveTimer(tabId);
      tab.savePhase = "paused";
      return;
    }
    tab.savePhase = tab.saveError === null ? "editing" : "failed";
    scheduleAutosave(tabId);
  }

  /**
   * A commit usually arrives with one more document change, which schedules by
   * itself. Ending a composition without a change still restarts a save that
   * was waiting or clears text that returned to the baseline, but it must not
   * retry a failed save; only new input does that (see ui.md).
   */
  function handleEditorCompositionEnd(tabId: number) {
    const tab = options.findTab(tabId);
    if (tab === null || !isEditableTab(tab)) {
      return;
    }
    invalidatedCompositions.delete(tabId);
    if (tabId === options.activeTabId.value) {
      options.editorComposing.value = false;
      options.onActiveCompositionEnd?.();
    }
    if (saveTimers.has(tabId) || tab.text === tab.originalText) {
      applyAutosaveState(tab);
    }
  }

  function saveTab(
    tabId: number,
    force = false,
    revisionAtRequest?: number,
    trigger: SaveTrigger = "explicit",
  ): Promise<boolean> {
    const tab = options.findTab(tabId);
    if (options.isBlockedByReferenceRename()) return Promise.resolve(false);
    if (tab === null || !isDocumentTab(tab)) {
      return Promise.resolve(true);
    }
    // Only the files listed in the recovery dialog are frozen until the user
    // chooses. Other tabs, such as a dirty single file, keep autosaving.
    if (options.isTabFrozenByRecovery(tab)) {
      return Promise.resolve(false);
    }
    const revision = revisionAtRequest ?? tab.revision;
    const next = saveQueue.then(() =>
      saveTabNow(tabId, force, revision, trigger),
    );
    saveQueue = next.then(
      (saved) => saved,
      () => false,
    );
    return next;
  }

  function beginWrite(tabId: number) {
    writesInFlight.set(tabId, (writesInFlight.get(tabId) ?? 0) + 1);
    clearSavingDisplay(tabId);
    savingTimers.set(
      tabId,
      setTimeout(() => {
        savingTimers.delete(tabId);
        const tab = options.findTab(tabId);
        if (
          tab !== null &&
          isDocumentTab(tab) &&
          (writesInFlight.get(tabId) ?? 0) > 0 &&
          tab.savePhase !== "failed"
        ) {
          tab.savePhase = "saving";
        }
      }, SAVING_DISPLAY_DELAY_MS),
    );
  }

  function endWrite(tabId: number) {
    const remaining = (writesInFlight.get(tabId) ?? 0) - 1;
    if (remaining > 0) {
      writesInFlight.set(tabId, remaining);
    } else {
      writesInFlight.delete(tabId);
    }
    clearSavingDisplay(tabId);
  }

  function stopForcedSave(tabId: number): false {
    clearTabSaveTimer(tabId);
    const tab = options.findTab(tabId);
    if (
      tab !== null &&
      isDocumentTab(tab) &&
      tab.externalState !== "deleted" &&
      tab.text !== tab.originalText
    ) {
      options.markExternalState(tab, "modified");
    }
    if (tab !== null && isDocumentTab(tab)) {
      tab.savePhase = "paused";
      options.writeRecoveryCopy(tabId);
    }
    return false;
  }

  async function saveTabNow(
    tabId: number,
    force: boolean,
    revisionAtRequest: number,
    trigger: SaveTrigger,
  ): Promise<boolean> {
    let tab = options.findTab(tabId);
    if (tab === null || !isDocumentTab(tab)) {
      return true;
    }
    if (force && tab.revision !== revisionAtRequest) {
      return stopForcedSave(tabId);
    }
    if (!force && tab.restored) {
      tab.savePhase = "paused";
      return false;
    }
    if (
      !force &&
      tab.externalState !== "none" &&
      (isDirty(tab) || tab.externalState === "deleted")
    ) {
      return false;
    }
    let mustWrite = force;
    for (;;) {
      tab = options.findTab(tabId);
      if (tab === null || !isDocumentTab(tab)) {
        return true;
      }
      if (tab.mixedLineEndings && !force) {
        tab.savePhase = "mixed";
        return false;
      }
      if (!isDirty(tab) && !mustWrite) {
        if (tab.savePhase !== "failed" && tab.savePhase !== "saving") {
          tab.savePhase = "saved";
        }
        return true;
      }
      if (!force && tab.externalState !== "none") {
        tab.savePhase = tab.saveError === null ? "editing" : "failed";
        return false;
      }
      // The composition can start while this save waits in the queue, or
      // between loop iterations after an earlier write landed, so recheck
      // before every actual write instead of only when the timer fires.
      if (trigger === "autosave" && autosaveBlockedByComposition(tabId)) {
        tab.savePhase = tab.saveError === null ? "editing" : "failed";
        scheduleAutosave(tabId);
        return false;
      }
      const edit = {
        kind: tab.kind,
        path: tab.path,
        generation: tab.generation,
        text: tab.text,
        ending: tab.lineEnding,
      };
      beginWrite(tabId);
      try {
        if (edit.kind === "workspace") {
          await api.writeFile(
            edit.path,
            withLineEnding(edit.text, edit.ending),
            edit.generation,
          );
        } else if (edit.kind === "single") {
          await api.writeSingleFile(
            edit.path,
            withLineEnding(edit.text, edit.ending),
          );
        }
      } catch (error) {
        endWrite(tabId);
        const current = options.findTab(tabId);
        if (
          current !== null &&
          isDocumentTab(current) &&
          current.path === edit.path
        ) {
          const raw = errorText(error);
          current.saveError = saveFailureMessage(raw);
          current.saveErrorDetail = raw;
          current.savePhase = "failed";
          options.writeRecoveryCopy(tabId);
        }
        return false;
      }
      endWrite(tabId);
      if (edit.kind === "workspace") {
        options.onWorkspaceTabSaved?.(edit.path, edit.generation);
      }
      mustWrite = false;
      const current = options.findTab(tabId);
      if (current === null || !isDocumentTab(current)) {
        return true;
      }
      if (force && current.revision !== revisionAtRequest) {
        return stopForcedSave(tabId);
      }
      if (current.path !== edit.path || current.kind !== edit.kind) {
        // A rename landed while the write was in flight. Do not treat the old
        // path's content as the new path's baseline; save the current text to
        // the new path instead.
        current.savePhase = "editing";
        continue;
      }
      current.originalText = edit.text;
      current.saveError = null;
      current.saveErrorDetail = null;
      if (force) {
        current.externalState = "none";
      }
      if (current.text === current.originalText) {
        current.savePhase = "saved";
        current.restored = false;
        options.forgetRecoveryForTab(current);
        return true;
      }
      current.savePhase = "editing";
    }
  }

  async function saveAllTabs(force = false): Promise<boolean> {
    const ids = options.tabs.value
      .filter(isDocumentTab)
      .filter((tab) => tab.kind !== "preview")
      .map((tab) => tab.id);
    const results = await Promise.all(ids.map((id) => saveTab(id, force)));
    return results.every(Boolean);
  }

  async function saveWorkspaceTabs(): Promise<boolean> {
    const ids = options.tabs.value
      .filter((tab) => tab.kind === "workspace")
      .map((tab) => tab.id);
    const results = await Promise.all(ids.map((id) => saveTab(id)));
    return results.every(Boolean);
  }

  function handleVisibilityChange() {
    options.onFlushAuxiliary?.();
    if (doc.visibilityState === "hidden") {
      options.onBeforeExitSave?.();
      void saveAllTabs();
      options.onAfterExitSave?.();
    }
  }

  function saveBeforeExit() {
    options.onFlushAuxiliary?.();
    options.onBeforeExitSave?.();
    void saveAllTabs();
    options.onAfterExitSave?.();
  }

  function mount() {
    if (mounted) return;
    mounted = true;
    win.addEventListener("beforeunload", saveBeforeExit);
    win.addEventListener("pagehide", saveBeforeExit);
    doc.addEventListener("visibilitychange", handleVisibilityChange);
  }

  function dispose() {
    if (mounted) {
      mounted = false;
      win.removeEventListener("beforeunload", saveBeforeExit);
      win.removeEventListener("pagehide", saveBeforeExit);
      doc.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    clearAllTimers();
  }

  return {
    clearTabSaveTimer,
    clearSavingDisplay,
    clearTabTimers,
    clearAllTimers,
    isWriteInFlight,
    waitForSaveQueue,
    rescheduleDirtyTabs,
    autosaveBlockedByComposition,
    noteCompositionEndKey,
    handleEditorCompositionStart,
    handleEditorCompositionEnd,
    scheduleAutosave,
    applyAutosaveState,
    saveTab,
    saveAllTabs,
    saveWorkspaceTabs,
    handleVisibilityChange,
    saveBeforeExit,
    mount,
    dispose,
  };
}
