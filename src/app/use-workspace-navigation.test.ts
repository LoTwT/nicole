import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { computed, ref } from "vue";

import type { EditorHandle, LinkImageEditorSession } from "../editor";
import { makeDocTab } from "../test-fixtures";
import type { SettingsTabModel, TabModel } from "./tabs";
import {
  captureLinkImageDialogSnapshot,
  isLinkImageDialogSnapshotCurrent,
  useWorkspaceNavigation,
  type LinkImageEditorLike,
  type WorkspaceOpenRequest,
  type WorkspaceState,
} from "./use-workspace-navigation";

function makeFakeEditor(docText = "doc") {
  let doc = { text: docText } as unknown as Text;
  const view = {
    get state() {
      return { doc };
    },
  } as unknown as EditorView;
  return {
    handle: { view } as unknown as EditorHandle,
    view,
    replaceDoc(nextText: string) {
      doc = { text: nextText } as unknown as Text;
    },
  };
}

function openReq(
  navigationIntent: number,
  isCurrent: boolean,
  onHandoff = vi.fn(),
): WorkspaceOpenRequest {
  return {
    isRequestCurrent: () => isCurrent,
    onHandoff,
    handedOff: false,
    navigationIntent,
  };
}

function createHarness(
  options: {
    workspace?: WorkspaceState | null;
    tabs?: TabModel[];
    activeTabId?: number | null;
    editor?: EditorHandle | null;
  } = {},
) {
  const workspace = ref<WorkspaceState | null>(
    options.workspace === undefined ? { root: "/ws", generation: 1 } : options.workspace,
  );
  const tabs = ref<TabModel[]>(options.tabs ?? []);
  const activeTabId = ref<number | null>(options.activeTabId ?? null);
  const currentTab = computed<TabModel | null>(
    () => tabs.value.find((tab) => tab.id === activeTabId.value) ?? null,
  );
  let editor: EditorHandle | null = options.editor ?? null;
  let linkImage: LinkImageEditorLike | null = null;
  let linkImageRevision = 0;
  const onActiveTabChanged = vi.fn();

  const nav = useWorkspaceNavigation({
    workspace,
    activeTabId,
    currentTab,
    findTab: (id) => (id === null ? null : (tabs.value.find((tab) => tab.id === id) ?? null)),
    getEditor: () => editor,
    getLinkImageEditor: () => linkImage,
    getLinkImageEditorRevision: () => linkImageRevision,
    onActiveTabChanged,
  });

  return {
    nav,
    workspace,
    tabs,
    activeTabId,
    onActiveTabChanged,
    setEditor(next: EditorHandle | null) {
      editor = next;
    },
    setLinkImage(next: LinkImageEditorLike | null, bumpRevision = true) {
      if (bumpRevision) linkImageRevision += 1;
      linkImage = next;
    },
    getLinkImage: () => linkImage,
  };
}

describe("useWorkspaceNavigation", () => {
  it("unifies linkImageEditor dialog snapshot capture and staleness checks", () => {
    const sessionA = {} as LinkImageEditorSession;
    const sessionB = {} as LinkImageEditorSession;

    const empty = captureLinkImageDialogSnapshot(0, null);
    expect(isLinkImageDialogSnapshotCurrent(empty, 0, null)).toBe(true);
    expect(isLinkImageDialogSnapshotCurrent(empty, 2, null)).toBe(false);

    const openState = { id: 1, session: sessionA, fieldRevision: 0 };
    const snap = captureLinkImageDialogSnapshot(3, openState);
    expect(isLinkImageDialogSnapshotCurrent(snap, 3, openState)).toBe(true);
    expect(isLinkImageDialogSnapshotCurrent(snap, 3, { ...openState, fieldRevision: 1 })).toBe(
      false,
    );
    expect(isLinkImageDialogSnapshotCurrent(snap, 3, { ...openState, session: sessionB })).toBe(
      false,
    );
    expect(isLinkImageDialogSnapshotCurrent(snap, 4, openState)).toBe(false);
  });

  it("invalidates WorkspaceActivation on intent, tab switch, workspace generation, doc edit, view rebuild, or popup cycle", () => {
    const tab = makeDocTab({ id: 1 });
    const fake = makeFakeEditor("# Title");
    const h = createHarness({ tabs: [tab], activeTabId: 1, editor: fake.handle });

    const captureCurrent = () =>
      h.nav.captureWorkspaceActivation(tab, h.nav.beginWorkspaceNavigationIntent())!;

    const activation = captureCurrent();
    expect(activation).not.toBeNull();
    expect(h.nav.workspaceActivationCurrent(activation)).toBe(true);

    h.setLinkImage({ id: 1, session: {} as LinkImageEditorSession, fieldRevision: 0 });
    expect(h.nav.workspaceActivationCurrent(activation)).toBe(false);
    h.setLinkImage(null);
    expect(h.nav.workspaceActivationCurrent(activation)).toBe(false);

    const act2 = captureCurrent();
    expect(h.nav.workspaceActivationCurrent(act2)).toBe(true);
    fake.replaceDoc("# Edited");
    expect(h.nav.workspaceActivationCurrent(act2)).toBe(false);

    const act3 = captureCurrent();
    h.setEditor(makeFakeEditor("# Edited").handle);
    expect(h.nav.workspaceActivationCurrent(act3)).toBe(false);

    const act4 = captureCurrent();
    h.workspace.value = { root: "/ws", generation: 2 };
    expect(h.nav.workspaceActivationCurrent(act4)).toBe(false);

    h.nav.dispose();
  });

  it("qualifies NavigationSourceSnapshot across empty start page, settings tab, and editable document", () => {
    const h = createHarness({ tabs: [], activeTabId: null, editor: null });
    const startSnap = h.nav.captureNavigationSource(h.nav.beginWorkspaceNavigationIntent());
    expect(h.nav.navigationSourceCurrent(startSnap)).toBe(true);

    const settingsTab: SettingsTabModel = { id: 10, kind: "settings" };
    h.tabs.value = [settingsTab];
    h.activeTabId.value = 10;
    expect(h.onActiveTabChanged).toHaveBeenCalledWith(10, null);
    expect(h.nav.navigationSourceCurrent(startSnap)).toBe(false);

    const settingsSnap = h.nav.captureNavigationSource(h.nav.beginWorkspaceNavigationIntent());
    expect(h.nav.navigationSourceCurrent(settingsSnap)).toBe(true);

    const docTab = makeDocTab({ id: 2, text: "hello" });
    h.tabs.value = [settingsTab, docTab];
    h.activeTabId.value = 2;
    h.setEditor(makeFakeEditor("hello").handle);
    expect(h.nav.navigationSourceCurrent(settingsSnap)).toBe(false);

    const popup = { id: 5, session: {} as LinkImageEditorSession, fieldRevision: 0 };
    h.setLinkImage(popup);
    const docSnap = h.nav.captureNavigationSource(h.nav.beginWorkspaceNavigationIntent());
    expect(docSnap.dialog.id).toBe(5);
    expect(h.nav.sourceDialogCurrent(docSnap)).toBe(true);
    expect(h.nav.navigationSourceCurrent(docSnap)).toBe(true);

    popup.fieldRevision += 1;
    expect(h.nav.sourceDialogCurrent(docSnap)).toBe(false);
    expect(h.nav.navigationSourceCurrent(docSnap)).toBe(false);

    h.nav.dispose();
  });

  it("grants shared workspace-open handoff once to the latest current request", () => {
    const tab = makeDocTab({ id: 1 });
    const h = createHarness({ tabs: [tab], activeTabId: 1, editor: makeFakeEditor("body").handle });

    const staleIntent = h.nav.beginWorkspaceNavigationIntent();
    const freshIntent = h.nav.beginWorkspaceNavigationIntent();
    const onHandoff = vi.fn();

    const r1 = openReq(staleIntent, false);
    const r2 = openReq(freshIntent, true, onHandoff);
    const r3 = openReq(freshIntent, false);

    const winner = h.nav.latestCurrentWorkspaceOpenRequest([r1, r2, r3]);
    expect(winner).toBe(r2);

    const activation = h.nav.captureWorkspaceActivation(tab, freshIntent)!;
    h.nav.grantWorkspaceOpenHandoff(winner!, activation);
    h.nav.grantWorkspaceOpenHandoff(winner!, activation);
    expect(onHandoff).toHaveBeenCalledTimes(1);
    expect(onHandoff).toHaveBeenCalledWith(activation);

    const revBefore = h.nav.getOrdinaryOpenActivationRevision();
    h.nav.invalidateOlderOrdinaryOpens();
    const revAfter = h.nav.getOrdinaryOpenActivationRevision();
    expect(h.nav.latestCurrentSingleOpenRequest([revBefore])).toBeUndefined();
    expect(h.nav.latestCurrentSingleOpenRequest([revBefore, revAfter])).toBe(revAfter);

    expect(h.nav.isCurrentWorkspace("/ws", 1)).toBe(true);
    expect(h.nav.isCurrentWorkspace("/ws", 2)).toBe(false);
    expect(h.nav.currentWorkspaceContext()).toEqual({ root: "/ws", generation: 1 });

    h.nav.dispose();
  });
});
