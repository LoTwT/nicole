import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { computed, ref } from "vue";

import type { EditorHandle, LinkImageEditorSession } from "../editor";
import type { DocumentTabModel, SettingsTabModel, TabModel } from "./tabs";
import {
  captureLinkImageDialogSnapshot,
  isLinkImageDialogSnapshotCurrent,
  useWorkspaceNavigation,
  type LinkImageEditorLike,
  type WorkspaceOpenRequest,
  type WorkspaceState,
} from "./use-workspace-navigation";

function makeDocTab(
  overrides: Partial<DocumentTabModel> = {},
): DocumentTabModel {
  return {
    id: 1,
    kind: "workspace",
    path: "notes/a.md",
    name: "a.md",
    text: "# Title",
    originalText: "# Title",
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

function makeFakeEditor(docText = "doc") {
  let doc = { text: docText } as unknown as Text;
  const view = {
    get state() {
      return { doc };
    },
  } as unknown as EditorView;
  const handle = { view } as unknown as EditorHandle;
  return {
    handle,
    view,
    replaceDoc(nextText: string) {
      doc = { text: nextText } as unknown as Text;
    },
  };
}

function createHarness(options: {
  workspace?: WorkspaceState | null;
  tabs?: TabModel[];
  activeTabId?: number | null;
  editor?: EditorHandle | null;
} = {}) {
  const workspace = ref<WorkspaceState | null>(
    options.workspace === undefined
      ? { root: "/ws", generation: 1 }
      : options.workspace,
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
    findTab: (id) =>
      id === null ? null : (tabs.value.find((tab) => tab.id === id) ?? null),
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
    getLinkImage() {
      return linkImage;
    },
  };
}

describe("useWorkspaceNavigation", () => {
  it("unifies linkImageEditor dialog snapshot capture and staleness checks", () => {
    const sessionA = {} as LinkImageEditorSession;
    const sessionB = {} as LinkImageEditorSession;

    const empty = captureLinkImageDialogSnapshot(0, null);
    expect(isLinkImageDialogSnapshotCurrent(empty, 0, null)).toBe(true);
    // Opening and closing bumps revision, so null->open->null still invalidates.
    expect(isLinkImageDialogSnapshotCurrent(empty, 2, null)).toBe(false);

    const openState = { id: 1, session: sessionA, fieldRevision: 0 };
    const snap = captureLinkImageDialogSnapshot(3, openState);
    expect(isLinkImageDialogSnapshotCurrent(snap, 3, openState)).toBe(true);
    expect(
      isLinkImageDialogSnapshotCurrent(snap, 3, {
        ...openState,
        fieldRevision: 1,
      }),
    ).toBe(false);
    expect(
      isLinkImageDialogSnapshotCurrent(snap, 3, {
        ...openState,
        session: sessionB,
      }),
    ).toBe(false);
    expect(isLinkImageDialogSnapshotCurrent(snap, 4, openState)).toBe(false);
  });

  it("invalidates WorkspaceActivation on intent, tab switch, workspace generation, doc edit, view rebuild, or popup cycle", () => {
    const tab = makeDocTab({ id: 1 });
    const fake = makeFakeEditor("# Title");
    const h = createHarness({
      tabs: [tab],
      activeTabId: 1,
      editor: fake.handle,
    });

    const intent = h.nav.beginWorkspaceNavigationIntent();
    const activation = h.nav.captureWorkspaceActivation(tab, intent)!;
    expect(activation).not.toBeNull();
    expect(h.nav.workspaceActivationCurrent(activation)).toBe(true);

    // Popup open+close cycles revision and invalidates.
    const session = {} as LinkImageEditorSession;
    h.setLinkImage({ id: 1, session, fieldRevision: 0 });
    expect(h.nav.workspaceActivationCurrent(activation)).toBe(false);
    h.setLinkImage(null);
    expect(h.nav.workspaceActivationCurrent(activation)).toBe(false);

    // Capture fresh activation with no popup.
    const intent2 = h.nav.beginWorkspaceNavigationIntent();
    const act2 = h.nav.captureWorkspaceActivation(tab, intent2)!;
    expect(h.nav.workspaceActivationCurrent(act2)).toBe(true);

    // Document edit invalidates.
    fake.replaceDoc("# Edited");
    expect(h.nav.workspaceActivationCurrent(act2)).toBe(false);

    // Fresh activation invalidated by view rebuild.
    const intent3 = h.nav.beginWorkspaceNavigationIntent();
    const act3 = h.nav.captureWorkspaceActivation(tab, intent3)!;
    const rebuilt = makeFakeEditor("# Edited");
    h.setEditor(rebuilt.handle);
    expect(h.nav.workspaceActivationCurrent(act3)).toBe(false);

    // Fresh activation invalidated by generation change.
    const intent4 = h.nav.beginWorkspaceNavigationIntent();
    const act4 = h.nav.captureWorkspaceActivation(tab, intent4)!;
    h.workspace.value = { root: "/ws", generation: 2 };
    expect(h.nav.workspaceActivationCurrent(act4)).toBe(false);

    h.nav.dispose();
  });

  it("qualifies NavigationSourceSnapshot across empty start page, settings tab, and editable document", () => {
    // 1. Start page (no active tab, no editor)
    const h = createHarness({ tabs: [], activeTabId: null, editor: null });
    const startIntent = h.nav.beginWorkspaceNavigationIntent();
    const startSnap = h.nav.captureNavigationSource(startIntent);
    expect(h.nav.navigationSourceCurrent(startSnap)).toBe(true);

    // Opening a tab invalidates the start-page snapshot synchronously via activeTabId watch.
    const settingsTab: SettingsTabModel = { id: 10, kind: "settings" };
    h.tabs.value = [settingsTab];
    h.activeTabId.value = 10;
    expect(h.onActiveTabChanged).toHaveBeenCalledWith(10, null);
    expect(h.nav.navigationSourceCurrent(startSnap)).toBe(false);

    // 2. Settings tab snapshot
    const settingsIntent = h.nav.beginWorkspaceNavigationIntent();
    const settingsSnap = h.nav.captureNavigationSource(settingsIntent);
    expect(h.nav.navigationSourceCurrent(settingsSnap)).toBe(true);

    // Switching to document tab invalidates settings snapshot.
    const docTab = makeDocTab({ id: 2, text: "hello" });
    const fake = makeFakeEditor("hello");
    h.tabs.value = [settingsTab, docTab];
    h.activeTabId.value = 2;
    h.setEditor(fake.handle);
    expect(h.nav.navigationSourceCurrent(settingsSnap)).toBe(false);

    // 3. Editable document with open popup
    const session = {} as LinkImageEditorSession;
    const popup = { id: 5, session, fieldRevision: 0 };
    h.setLinkImage(popup);
    const docIntent = h.nav.beginWorkspaceNavigationIntent();
    const docSnap = h.nav.captureNavigationSource(docIntent);
    expect(docSnap.dialog.id).toBe(5);
    expect(h.nav.sourceDialogCurrent(docSnap)).toBe(true);
    expect(h.nav.navigationSourceCurrent(docSnap)).toBe(true);

    // Editing a popup field invalidates source without closing the popup.
    popup.fieldRevision += 1;
    expect(h.nav.sourceDialogCurrent(docSnap)).toBe(false);
    expect(h.nav.navigationSourceCurrent(docSnap)).toBe(false);

    h.nav.dispose();
  });

  it("grants shared workspace-open handoff once to the latest current request", () => {
    const tab = makeDocTab({ id: 1 });
    const fake = makeFakeEditor("body");
    const h = createHarness({
      tabs: [tab],
      activeTabId: 1,
      editor: fake.handle,
    });

    const staleIntent = h.nav.beginWorkspaceNavigationIntent();
    const freshIntent = h.nav.beginWorkspaceNavigationIntent();
    const onHandoff = vi.fn();

    const r1: WorkspaceOpenRequest = {
      isRequestCurrent: () => false,
      onHandoff: vi.fn(),
      handedOff: false,
      navigationIntent: staleIntent,
    };
    const r2: WorkspaceOpenRequest = {
      isRequestCurrent: () => true,
      onHandoff,
      handedOff: false,
      navigationIntent: freshIntent,
    };
    const r3: WorkspaceOpenRequest = {
      isRequestCurrent: () => false,
      onHandoff: vi.fn(),
      handedOff: false,
      navigationIntent: freshIntent,
    };

    const winner = h.nav.latestCurrentWorkspaceOpenRequest([r1, r2, r3]);
    expect(winner).toBe(r2);

    const activation = h.nav.captureWorkspaceActivation(tab, freshIntent)!;
    h.nav.grantWorkspaceOpenHandoff(winner!, activation);
    h.nav.grantWorkspaceOpenHandoff(winner!, activation);
    expect(onHandoff).toHaveBeenCalledTimes(1);
    expect(onHandoff).toHaveBeenCalledWith(activation);

    // Ordinary open invalidation revokes older single-file requests.
    const revBefore = h.nav.getOrdinaryOpenActivationRevision();
    h.nav.invalidateOlderOrdinaryOpens();
    const revAfter = h.nav.getOrdinaryOpenActivationRevision();
    expect(h.nav.latestCurrentSingleOpenRequest([revBefore])).toBeUndefined();
    expect(h.nav.latestCurrentSingleOpenRequest([revBefore, revAfter])).toBe(
      revAfter,
    );

    expect(h.nav.isCurrentWorkspace("/ws", 1)).toBe(true);
    expect(h.nav.isCurrentWorkspace("/ws", 2)).toBe(false);
    expect(h.nav.currentWorkspaceContext()).toEqual({
      root: "/ws",
      generation: 1,
    });

    h.nav.dispose();
  });
});
