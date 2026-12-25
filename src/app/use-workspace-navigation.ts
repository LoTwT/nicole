import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { watch, type ComputedRef, type Ref } from "vue";

import type { EditorHandle, LinkImageEditorSession } from "../editor";
import {
  isDocumentTab,
  isEditableTab,
  type DocumentTabModel,
  type TabModel,
} from "./tabs";

export interface WorkspaceState {
  root: string;
  generation: number;
}

export interface LinkImageEditorLike {
  readonly id: number;
  readonly session: LinkImageEditorSession;
  readonly fieldRevision: number;
}

export interface LinkImageDialogSnapshot {
  readonly revision: number;
  readonly id: number | null;
  readonly session: LinkImageEditorSession | null;
  readonly fieldRevision: number;
}

export function captureLinkImageDialogSnapshot(
  revision: number,
  current: LinkImageEditorLike | null,
): LinkImageDialogSnapshot {
  return {
    revision,
    id: current?.id ?? null,
    session: current?.session ?? null,
    fieldRevision: current?.fieldRevision ?? 0,
  };
}

export function isLinkImageDialogSnapshotCurrent(
  snapshot: LinkImageDialogSnapshot,
  revision: number,
  current: LinkImageEditorLike | null,
): boolean {
  if (revision !== snapshot.revision) return false;
  if (snapshot.id === null) return current === null;
  return (
    current !== null &&
    current.id === snapshot.id &&
    current.session === snapshot.session &&
    current.fieldRevision === snapshot.fieldRevision
  );
}

export interface WorkspaceActivation {
  navigationIntent: number;
  tabNavigationRevision: number;
  tabId: number;
  kind: "workspace" | "single";
  path: string;
  workspaceRoot: string | null;
  workspaceGeneration: number;
  text: string;
  view: EditorView;
  doc: Text;
  dialog: LinkImageDialogSnapshot;
}

export interface NavigationSourceSnapshot {
  navigationIntent: number;
  tabNavigationRevision: number;
  workspaceRoot: string | null;
  workspaceGeneration: number;
  tabId: number | null;
  tabKind: TabModel["kind"] | null;
  tabPath: string | null;
  tabText: string | null;
  editor: EditorHandle | null;
  view: EditorView | null;
  doc: Text | null;
  dialog: LinkImageDialogSnapshot;
}

export interface WorkspaceOpenRequest {
  isRequestCurrent?: () => boolean;
  onHandoff?: (activation: WorkspaceActivation) => void;
  handedOff: boolean;
  navigationIntent: number;
}

export interface WorkspaceNavigationOptions {
  workspace: Ref<WorkspaceState | null>;
  activeTabId: Ref<number | null>;
  currentTab: ComputedRef<TabModel | null>;
  findTab: (id: number | null) => TabModel | null;
  getEditor: () => EditorHandle | null;
  getLinkImageEditor: () => LinkImageEditorLike | null;
  getLinkImageEditorRevision: () => number;
  onActiveTabChanged?: (id: number | null, previous: number | null) => void;
}

export interface WorkspaceNavigationController {
  currentWorkspaceContext: () => WorkspaceState | null;
  isCurrentWorkspace: (root: string, generation: number) => boolean;
  getTabNavigationRevision: () => number;
  getSettingsEntryRevision: () => number;
  noteExplicitSettingsEntry: () => void;
  getOrdinaryOpenActivationRevision: () => number;
  invalidateOlderOrdinaryOpens: () => void;
  latestCurrentSingleOpenRequest: (
    requests: readonly number[],
  ) => number | undefined;
  beginWorkspaceNavigationIntent: () => number;
  nextSearchNavigationSequence: () => number;
  isSearchNavigationSequenceCurrent: (sequence: number) => boolean;
  nextLinkNavigationSequence: () => number;
  isLinkNavigationSequenceCurrent: (sequence: number) => boolean;
  captureWorkspaceActivation: (
    tab: DocumentTabModel,
    navigationIntent: number,
  ) => WorkspaceActivation | null;
  workspaceActivationCurrent: (activation: WorkspaceActivation) => boolean;
  captureNavigationSource: (
    navigationIntent: number,
  ) => NavigationSourceSnapshot;
  sourceDialogCurrent: (source: NavigationSourceSnapshot) => boolean;
  navigationSourceCurrent: (source: NavigationSourceSnapshot) => boolean;
  workspaceOpenRequestCurrent: (request: WorkspaceOpenRequest) => boolean;
  latestCurrentWorkspaceOpenRequest: (
    requests: readonly WorkspaceOpenRequest[],
  ) => WorkspaceOpenRequest | undefined;
  grantWorkspaceOpenHandoff: (
    request: WorkspaceOpenRequest,
    activation: WorkspaceActivation,
  ) => void;
  dispose: () => void;
}

export function useWorkspaceNavigation(
  options: WorkspaceNavigationOptions,
): WorkspaceNavigationController {
  let tabNavigationRevision = 0;
  let settingsEntryRevision = 0;
  let searchNavigationSequence = 0;
  let linkNavigationSequence = 0;
  let ordinaryOpenActivationRevision = 0;
  let workspaceNavigationIntentRevision = 0;

  const stopActiveTabWatch = watch(
    options.activeTabId,
    (id, previous) => {
      if (id !== previous) {
        tabNavigationRevision += 1;
        options.onActiveTabChanged?.(id, previous);
      }
    },
    { flush: "sync" },
  );

  function currentWorkspaceContext(): WorkspaceState | null {
    const current = options.workspace.value;
    return current === null
      ? null
      : { root: current.root, generation: current.generation };
  }

  function isCurrentWorkspace(root: string, generation: number): boolean {
    return (
      options.workspace.value !== null &&
      options.workspace.value.root === root &&
      options.workspace.value.generation === generation
    );
  }

  function getTabNavigationRevision(): number {
    return tabNavigationRevision;
  }

  function getSettingsEntryRevision(): number {
    return settingsEntryRevision;
  }

  function noteExplicitSettingsEntry() {
    settingsEntryRevision += 1;
  }

  function getOrdinaryOpenActivationRevision(): number {
    return ordinaryOpenActivationRevision;
  }

  function invalidateOlderOrdinaryOpens() {
    ordinaryOpenActivationRevision += 1;
  }

  function latestCurrentSingleOpenRequest(
    requests: readonly number[],
  ): number | undefined {
    for (let index = requests.length - 1; index >= 0; index -= 1) {
      const revision = requests[index]!;
      if (revision === ordinaryOpenActivationRevision) return revision;
    }
    return undefined;
  }

  function beginWorkspaceNavigationIntent(): number {
    workspaceNavigationIntentRevision += 1;
    return workspaceNavigationIntentRevision;
  }

  function nextSearchNavigationSequence(): number {
    searchNavigationSequence += 1;
    return searchNavigationSequence;
  }

  function isSearchNavigationSequenceCurrent(sequence: number): boolean {
    return searchNavigationSequence === sequence;
  }

  function nextLinkNavigationSequence(): number {
    linkNavigationSequence += 1;
    return linkNavigationSequence;
  }

  function isLinkNavigationSequenceCurrent(sequence: number): boolean {
    return linkNavigationSequence === sequence;
  }

  function captureDialog(): LinkImageDialogSnapshot {
    return captureLinkImageDialogSnapshot(
      options.getLinkImageEditorRevision(),
      options.getLinkImageEditor(),
    );
  }

  function isDialogCurrent(snapshot: LinkImageDialogSnapshot): boolean {
    return isLinkImageDialogSnapshotCurrent(
      snapshot,
      options.getLinkImageEditorRevision(),
      options.getLinkImageEditor(),
    );
  }

  function captureWorkspaceActivation(
    tab: DocumentTabModel,
    navigationIntent: number,
  ): WorkspaceActivation | null {
    const activeEditor = options.getEditor();
    if (activeEditor === null || !isEditableTab(tab)) return null;
    return {
      navigationIntent,
      tabNavigationRevision,
      tabId: tab.id,
      kind: tab.kind,
      path: tab.path,
      workspaceRoot: options.workspace.value?.root ?? null,
      workspaceGeneration: options.workspace.value?.generation ?? 0,
      text: tab.text,
      view: activeEditor.view,
      doc: activeEditor.view.state.doc,
      dialog: captureDialog(),
    };
  }

  function workspaceActivationCurrent(activation: WorkspaceActivation): boolean {
    if (activation.navigationIntent !== workspaceNavigationIntentRevision) {
      return false;
    }
    if (activation.tabNavigationRevision !== tabNavigationRevision) {
      return false;
    }
    if (
      (options.workspace.value?.root ?? null) !== activation.workspaceRoot ||
      (options.workspace.value?.generation ?? 0) !==
        activation.workspaceGeneration
    ) {
      return false;
    }
    if (options.activeTabId.value !== activation.tabId) return false;
    const tab = options.findTab(activation.tabId);
    if (
      tab === null ||
      tab.kind !== activation.kind ||
      tab.path !== activation.path ||
      tab.text !== activation.text
    ) {
      return false;
    }
    const activeEditor = options.getEditor();
    if (
      activeEditor === null ||
      activeEditor.view !== activation.view ||
      activation.view.state.doc !== activation.doc
    ) {
      return false;
    }
    return isDialogCurrent(activation.dialog);
  }

  function captureNavigationSource(
    navigationIntent: number,
  ): NavigationSourceSnapshot {
    const tab = options.currentTab.value;
    const documentTab = tab !== null && isDocumentTab(tab) ? tab : null;
    const sourceEditor = options.getEditor();
    const view = sourceEditor?.view ?? null;
    return {
      navigationIntent,
      tabNavigationRevision,
      workspaceRoot: options.workspace.value?.root ?? null,
      workspaceGeneration: options.workspace.value?.generation ?? 0,
      tabId: tab?.id ?? null,
      tabKind: tab?.kind ?? null,
      tabPath: documentTab?.path ?? null,
      tabText: documentTab?.text ?? null,
      editor: sourceEditor,
      view,
      doc: view?.state.doc ?? null,
      dialog: captureDialog(),
    };
  }

  function sourceDialogCurrent(source: NavigationSourceSnapshot): boolean {
    return isDialogCurrent(source.dialog);
  }

  function navigationSourceCurrent(source: NavigationSourceSnapshot): boolean {
    if (source.navigationIntent !== workspaceNavigationIntentRevision) {
      return false;
    }
    if (source.tabNavigationRevision !== tabNavigationRevision) return false;
    if (
      (options.workspace.value?.root ?? null) !== source.workspaceRoot ||
      (options.workspace.value?.generation ?? 0) !== source.workspaceGeneration
    ) {
      return false;
    }
    const activeEditor = options.getEditor();
    if (source.tabId === null) {
      if (
        options.currentTab.value !== null ||
        options.activeTabId.value !== null ||
        activeEditor !== null
      ) {
        return false;
      }
    } else {
      if (options.activeTabId.value !== source.tabId) return false;
      const tab = options.findTab(source.tabId);
      if (tab === null) return false;
      if (source.tabKind === "settings") {
        if (
          tab.kind !== "settings" ||
          options.currentTab.value?.kind !== "settings" ||
          source.tabPath !== null ||
          source.tabText !== null ||
          source.editor !== null ||
          source.view !== null ||
          source.doc !== null ||
          activeEditor !== null
        ) {
          return false;
        }
      } else {
        if (
          !isDocumentTab(tab) ||
          tab.kind !== source.tabKind ||
          tab.path !== source.tabPath ||
          tab.text !== source.tabText
        ) {
          return false;
        }
        if (source.editor === null) {
          if (activeEditor !== null) return false;
        } else if (
          activeEditor !== source.editor ||
          source.view === null ||
          source.doc === null ||
          activeEditor.view !== source.view ||
          source.view.state.doc !== source.doc
        ) {
          return false;
        }
      }
    }
    return sourceDialogCurrent(source);
  }

  function workspaceOpenRequestCurrent(request: WorkspaceOpenRequest): boolean {
    return (
      request.isRequestCurrent === undefined || request.isRequestCurrent()
    );
  }

  function latestCurrentWorkspaceOpenRequest(
    requests: readonly WorkspaceOpenRequest[],
  ): WorkspaceOpenRequest | undefined {
    for (let index = requests.length - 1; index >= 0; index -= 1) {
      const request = requests[index]!;
      if (workspaceOpenRequestCurrent(request)) return request;
    }
    return undefined;
  }

  function grantWorkspaceOpenHandoff(
    request: WorkspaceOpenRequest,
    activation: WorkspaceActivation,
  ) {
    if (request.handedOff) return;
    if (!workspaceActivationCurrent(activation)) return;
    request.handedOff = true;
    request.onHandoff?.(activation);
  }

  function dispose() {
    stopActiveTabWatch();
  }

  return {
    currentWorkspaceContext,
    isCurrentWorkspace,
    getTabNavigationRevision,
    getSettingsEntryRevision,
    noteExplicitSettingsEntry,
    getOrdinaryOpenActivationRevision,
    invalidateOlderOrdinaryOpens,
    latestCurrentSingleOpenRequest,
    beginWorkspaceNavigationIntent,
    nextSearchNavigationSequence,
    isSearchNavigationSequenceCurrent,
    nextLinkNavigationSequence,
    isLinkNavigationSequenceCurrent,
    captureWorkspaceActivation,
    workspaceActivationCurrent,
    captureNavigationSource,
    sourceDialogCurrent,
    navigationSourceCurrent,
    workspaceOpenRequestCurrent,
    latestCurrentWorkspaceOpenRequest,
    grantWorkspaceOpenHandoff,
    dispose,
  };
}
