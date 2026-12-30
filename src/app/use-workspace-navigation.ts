import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { watch, type ComputedRef, type Ref } from "vue";
import type { EditorHandle, LinkImageEditorSession } from "../editor";
import { isDocumentTab, isEditableTab, type DocumentTabModel, type TabModel } from "./tabs";

export interface WorkspaceState { root: string; generation: number }
export interface LinkImageEditorLike { readonly id: number; readonly session: LinkImageEditorSession; readonly fieldRevision: number }
interface LinkImageDialogSnapshot { readonly revision: number; readonly id: number | null; readonly session: LinkImageEditorSession | null; readonly fieldRevision: number }

export const captureLinkImageDialogSnapshot = (revision: number, current: LinkImageEditorLike | null): LinkImageDialogSnapshot => ({
  revision, id: current?.id ?? null, session: current?.session ?? null, fieldRevision: current?.fieldRevision ?? 0,
});
export const isLinkImageDialogSnapshotCurrent = (snapshot: LinkImageDialogSnapshot, revision: number, current: LinkImageEditorLike | null): boolean =>
  revision === snapshot.revision &&
  (snapshot.id === null
    ? current === null
    : current !== null && current.id === snapshot.id && current.session === snapshot.session && current.fieldRevision === snapshot.fieldRevision);

export interface WorkspaceActivation {
  navigationIntent: number; tabNavigationRevision: number; tabId: number; kind: "workspace" | "single"; path: string;
  workspaceRoot: string | null; workspaceGeneration: number; text: string; view: EditorView; doc: Text; dialog: LinkImageDialogSnapshot;
}
export interface NavigationSourceSnapshot {
  navigationIntent: number; tabNavigationRevision: number; workspaceRoot: string | null; workspaceGeneration: number;
  tabId: number | null; tabKind: TabModel["kind"] | null; tabPath: string | null; tabText: string | null;
  editor: EditorHandle | null; view: EditorView | null; doc: Text | null; dialog: LinkImageDialogSnapshot;
}
export interface WorkspaceOpenRequest {
  isRequestCurrent?: () => boolean; onHandoff?: (activation: WorkspaceActivation) => void; handedOff: boolean; navigationIntent: number;
}

export function useWorkspaceNavigation(options: {
  workspace: Ref<WorkspaceState | null>; activeTabId: Ref<number | null>; currentTab: ComputedRef<TabModel | null>;
  findTab: (id: number | null) => TabModel | null; getEditor: () => EditorHandle | null;
  getLinkImageEditor: () => LinkImageEditorLike | null; getLinkImageEditorRevision: () => number;
  onActiveTabChanged?: (id: number | null, previous: number | null) => void;
}) {
  let tabNavRev = 0, settingsEntryRev = 0, searchSeq = 0, linkSeq = 0, ordinaryOpenRev = 0, navIntentRev = 0;
  const stopActiveTabWatch = watch(options.activeTabId, (id, prev) => {
    if (id !== prev) { tabNavRev += 1; options.onActiveTabChanged?.(id, prev); }
  }, { flush: "sync" });

  const currentWorkspaceContext = (): WorkspaceState | null =>
    options.workspace.value ? { root: options.workspace.value.root, generation: options.workspace.value.generation } : null;
  const isCurrentWorkspace = (root: string, generation: number): boolean =>
    options.workspace.value?.root === root && options.workspace.value.generation === generation;
  const captureDialog = () => captureLinkImageDialogSnapshot(options.getLinkImageEditorRevision(), options.getLinkImageEditor());
  const isDialogCurrent = (s: LinkImageDialogSnapshot) =>
    isLinkImageDialogSnapshotCurrent(s, options.getLinkImageEditorRevision(), options.getLinkImageEditor());

  function captureWorkspaceActivation(tab: DocumentTabModel, navigationIntent: number): WorkspaceActivation | null {
    const ed = options.getEditor();
    if (!ed || !isEditableTab(tab)) return null;
    return {
      navigationIntent, tabNavigationRevision: tabNavRev, tabId: tab.id, kind: tab.kind, path: tab.path,
      workspaceRoot: options.workspace.value?.root ?? null, workspaceGeneration: options.workspace.value?.generation ?? 0,
      text: tab.text, view: ed.view, doc: ed.view.state.doc, dialog: captureDialog(),
    };
  }

  function workspaceActivationCurrent(a: WorkspaceActivation): boolean {
    const tab = options.findTab(a.tabId), ed = options.getEditor();
    return (
      a.navigationIntent === navIntentRev && a.tabNavigationRevision === tabNavRev &&
      (options.workspace.value?.root ?? null) === a.workspaceRoot && (options.workspace.value?.generation ?? 0) === a.workspaceGeneration &&
      options.activeTabId.value === a.tabId && tab !== null && tab.kind === a.kind && tab.path === a.path && tab.text === a.text &&
      ed !== null && ed.view === a.view && ed.view.state.doc === a.doc && isDialogCurrent(a.dialog)
    );
  }

  function captureNavigationSource(navigationIntent: number): NavigationSourceSnapshot {
    const tab = options.currentTab.value, docTab = tab !== null && isDocumentTab(tab) ? tab : null;
    const editor = options.getEditor(), view = editor?.view ?? null;
    return {
      navigationIntent, tabNavigationRevision: tabNavRev,
      workspaceRoot: options.workspace.value?.root ?? null, workspaceGeneration: options.workspace.value?.generation ?? 0,
      tabId: tab?.id ?? null, tabKind: tab?.kind ?? null, tabPath: docTab?.path ?? null, tabText: docTab?.text ?? null,
      editor, view, doc: view?.state.doc ?? null, dialog: captureDialog(),
    };
  }

  const sourceDialogCurrent = (source: NavigationSourceSnapshot): boolean => isDialogCurrent(source.dialog);
  function navigationSourceCurrent(s: NavigationSourceSnapshot): boolean {
    if (
      options.activeTabId.value !== s.tabId || (s.tabId !== null && options.findTab(s.tabId) !== options.currentTab.value) ||
      (s.tabId === null && s.editor !== null) ||
      (s.tabKind === "settings" && (s.tabPath !== null || s.tabText !== null || s.editor !== null)) ||
      (s.editor !== null && (s.view === null || s.doc === null))
    ) return false;
    const now = captureNavigationSource(navIntentRev);
    return (
      s.navigationIntent === now.navigationIntent && s.tabNavigationRevision === now.tabNavigationRevision &&
      s.workspaceRoot === now.workspaceRoot && s.workspaceGeneration === now.workspaceGeneration &&
      s.tabId === now.tabId && s.tabKind === now.tabKind && s.tabPath === now.tabPath && s.tabText === now.tabText &&
      s.editor === now.editor && s.view === now.view && s.doc === now.doc && sourceDialogCurrent(s)
    );
  }

  const workspaceOpenRequestCurrent = (req: WorkspaceOpenRequest): boolean => req.isRequestCurrent === undefined || req.isRequestCurrent();

  return {
    currentWorkspaceContext, isCurrentWorkspace,
    getTabNavigationRevision: () => tabNavRev, getSettingsEntryRevision: () => settingsEntryRev,
    noteExplicitSettingsEntry: () => { settingsEntryRev += 1; },
    getOrdinaryOpenActivationRevision: () => ordinaryOpenRev, invalidateOlderOrdinaryOpens: () => { ordinaryOpenRev += 1; },
    latestCurrentSingleOpenRequest: (reqs: readonly number[]) => [...reqs].reverse().find((rev) => rev === ordinaryOpenRev),
    beginWorkspaceNavigationIntent: () => ++navIntentRev,
    nextSearchNavigationSequence: () => ++searchSeq, isSearchNavigationSequenceCurrent: (seq: number) => searchSeq === seq,
    nextLinkNavigationSequence: () => ++linkSeq, isLinkNavigationSequenceCurrent: (seq: number) => linkSeq === seq,
    captureWorkspaceActivation, workspaceActivationCurrent, captureNavigationSource, sourceDialogCurrent, navigationSourceCurrent,
    workspaceOpenRequestCurrent,
    latestCurrentWorkspaceOpenRequest: (reqs: readonly WorkspaceOpenRequest[]) => [...reqs].reverse().find(workspaceOpenRequestCurrent),
    grantWorkspaceOpenHandoff(req: WorkspaceOpenRequest, activation: WorkspaceActivation) {
      if (!req.handedOff && workspaceActivationCurrent(activation)) { req.handedOff = true; req.onHandoff?.(activation); }
    },
    dispose: () => stopActiveTabWatch(),
  };
}
