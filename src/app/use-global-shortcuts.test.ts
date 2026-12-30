import { afterEach, describe, expect, it, vi } from "vitest";
import { computed, ref } from "vue";

import type { CommandContext, CommandDefinition } from "../commands/types";
import type { AppPlatform } from "./platform";
import {
  useGlobalShortcuts,
  type GlobalShortcutsController,
  type LinkImageShortcutState,
} from "./use-global-shortcuts";

const TEST_COMMAND_SPECS: ReadonlyArray<
  [string, string, NonNullable<CommandDefinition["keys"]>[number]]
> = [
  ["nav.quick-open", "Quick Open", { key: "Mod-p" }],
  ["nav.command-palette", "Command Palette", { key: "Mod-Shift-p" }],
  ["tab.close", "Close Tab", { key: "Mod-w" }],
  ["view.outline", "Outline", { mac: "Cmd-Shift-o", win: "Ctrl-Shift-l", linux: "Ctrl-Shift-l" }],
];

function createTestCommands(runSpy: (id: string) => void): CommandDefinition[] {
  return TEST_COMMAND_SPECS.map(([id, label, key]) => ({
    id,
    label,
    group: "app",
    scope: "app",
    keys: [key],
    run: () => {
      runSpy(id);
      return true;
    },
  }));
}

function pressKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: target !== window,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

function pressImeKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "keyCode", { value: 229 });
  target.dispatchEvent(event);
  return event;
}

describe("useGlobalShortcuts", () => {
  const controllers: GlobalShortcutsController[] = [];

  function createHarness(options: { platform?: AppPlatform } = {}) {
    const platform = ref<AppPlatform>(options.platform ?? "macos");
    const runSpy = vi.fn();
    const state = {
      appModalOpen: false,
      documentDialogOpen: false,
      paletteOpen: false,
      slashOpen: false,
      findOpen: false,
      outlineOverlayOpen: false,
      overlaySidebarOpen: false,
      searchOpen: false,
      settingsActive: false,
      activeExport: false,
      linkImageEditor: null as LinkImageShortcutState | null,
      editorDom: null as HTMLElement | null,
      editorContentDom: null as HTMLElement | null,
      allowCommand: true,
    };

    const spies = {
      noteCompositionEndKey: vi.fn(),
      abortDocumentExport: vi.fn(() => {
        state.activeExport = false;
      }),
      closeLinkImageEditor: vi.fn(() => {
        state.linkImageEditor = null;
      }),
      focusLinkImageFirstField: vi.fn(),
      closeCommandPalette: vi.fn(() => {
        state.paletteOpen = false;
      }),
      switchPaletteMode: vi.fn(),
      closeFind: vi.fn(() => {
        state.findOpen = false;
      }),
      closeOutlineOverlay: vi.fn(() => {
        state.outlineOverlayOpen = false;
      }),
      dismissOverlaySidebar: vi.fn(() => {
        state.overlaySidebarOpen = false;
      }),
      closeWorkspaceSearch: vi.fn(() => {
        state.searchOpen = false;
      }),
    };

    const controller = useGlobalShortcuts({
      platform: computed(() => platform.value),
      commands: createTestCommands(runSpy),
      isAppModalOpen: () => state.appModalOpen,
      isDocumentDialogOpen: () => state.documentDialogOpen,
      isPaletteOpen: () => state.paletteOpen,
      isSlashOpen: () => state.slashOpen,
      isFindOpen: () => state.findOpen,
      isOutlineOverlayOpen: () => state.outlineOverlayOpen,
      isOverlaySidebarOpen: () => state.overlaySidebarOpen,
      isSearchOpen: () => state.searchOpen,
      isSettingsActive: () => state.settingsActive,
      hasActiveExport: () => state.activeExport,
      getLinkImageEditor: () => state.linkImageEditor,
      getEditorDom: () => state.editorDom,
      getEditorContentDom: () => state.editorContentDom,
      commandContextAllows: () => state.allowCommand,
      getCommandContext: (): CommandContext => ({ view: null, platform: platform.value }),
      ...spies,
    });
    controllers.push(controller);
    controller.mount();

    return { controller, platform, state, runSpy, ...spies };
  }

  afterEach(() => {
    for (const c of controllers.splice(0)) c.dispose();
    document.body.replaceChildren();
  });

  it("runs app shortcuts in capture phase before target bubble listeners and only once per event", () => {
    const h = createHarness({ platform: "windows" });
    const target = document.createElement("div");
    document.body.append(target);
    const order: string[] = [];
    h.runSpy.mockImplementation((id: string) => order.push(`app:${id}`));
    target.addEventListener("keydown", () => order.push("target"));

    const event = pressKey(target, "l", { ctrlKey: true, shiftKey: true });

    expect(order).toEqual(["app:view.outline", "target"]);
    expect(h.runSpy).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("records slash Escape in capture phase so bubble Escape does not also close find/outline", () => {
    const h = createHarness();
    const target = document.createElement("div");
    document.body.append(target);
    h.state.slashOpen = true;
    h.state.findOpen = true;

    target.addEventListener("keydown", (event) => {
      if (event.key === "Escape") h.state.slashOpen = false;
    });

    pressKey(target, "Escape");
    expect(h.closeFind).not.toHaveBeenCalled();

    pressKey(target, "Escape");
    expect(h.closeFind).toHaveBeenCalledTimes(1);
  });

  it("intercepts Tab and Escape in capture phase for immersive link/image editor when editor owns focus", () => {
    const h = createHarness();
    const contentDom = document.createElement("div");
    contentDom.tabIndex = 0;
    document.body.append(contentDom);
    contentDom.focus();
    h.state.editorContentDom = contentDom;
    h.state.linkImageEditor = { preserveEditorFocus: true };

    const targetBubble = vi.fn();
    contentDom.addEventListener("keydown", targetBubble);

    const tabEvent = pressKey(contentDom, "Tab");
    expect(h.focusLinkImageFirstField).toHaveBeenCalledTimes(1);
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(targetBubble).not.toHaveBeenCalled();

    const escEvent = pressKey(contentDom, "Escape");
    expect(h.closeLinkImageEditor).toHaveBeenCalledTimes(1);
    expect(escEvent.defaultPrevented).toBe(true);
    expect(targetBubble).not.toHaveBeenCalled();
  });

  it("respects IME composing/keyCode 229, modal gating, document dialogs, and palette mode switching", () => {
    const h = createHarness({ platform: "macos" });

    pressImeKey(window, "p", { metaKey: true });
    expect(h.runSpy).not.toHaveBeenCalled();

    h.state.appModalOpen = true;
    pressKey(window, "p", { metaKey: true });
    expect(h.runSpy).not.toHaveBeenCalled();
    h.state.appModalOpen = false;

    h.state.documentDialogOpen = true;
    const docDialogEvent = pressKey(window, "p", { metaKey: true });
    expect(h.runSpy).not.toHaveBeenCalled();
    expect(docDialogEvent.defaultPrevented).toBe(true);
    h.state.documentDialogOpen = false;

    h.state.paletteOpen = true;
    const switchEvent = pressKey(window, "p", { metaKey: true, shiftKey: true });
    expect(h.switchPaletteMode).toHaveBeenCalledWith("command");
    expect(switchEvent.defaultPrevented).toBe(true);

    pressKey(window, "Escape");
    expect(h.closeCommandPalette).toHaveBeenCalledTimes(1);
  });

  it("allows Settings global tab shortcuts inside Settings inputs and stops handling after dispose", () => {
    const h = createHarness({ platform: "macos" });
    const settingsRoot = document.createElement("div");
    settingsRoot.setAttribute("data-settings-view", "");
    const input = document.createElement("input");
    settingsRoot.append(input);
    document.body.append(settingsRoot);
    h.state.settingsActive = true;

    pressKey(input, "w", { metaKey: true });
    expect(h.runSpy).toHaveBeenCalledWith("tab.close");

    h.runSpy.mockClear();
    pressKey(input, "p", { metaKey: true });
    expect(h.runSpy).not.toHaveBeenCalled();

    h.controller.dispose();
    pressKey(window, "w", { metaKey: true });
    expect(h.runSpy).not.toHaveBeenCalled();
  });

  it("follows exact Escape overlay priority: find > export > outline > overlay sidebar > workspace search", () => {
    const h = createHarness();
    h.state.activeExport = true;
    h.state.findOpen = true;
    h.state.outlineOverlayOpen = true;
    h.state.overlaySidebarOpen = true;
    h.state.searchOpen = true;

    pressKey(window, "Escape");
    expect(h.closeFind).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    pressKey(window, "Escape");
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);
    expect(h.closeOutlineOverlay).not.toHaveBeenCalled();

    pressKey(window, "Escape");
    expect(h.closeOutlineOverlay).toHaveBeenCalledTimes(1);
    expect(h.dismissOverlaySidebar).not.toHaveBeenCalled();

    pressKey(window, "Escape");
    expect(h.dismissOverlaySidebar).toHaveBeenCalledTimes(1);
    expect(h.closeWorkspaceSearch).not.toHaveBeenCalled();

    pressKey(window, "Escape");
    expect(h.closeWorkspaceSearch).toHaveBeenCalledTimes(1);
  });

  it("closes FindReplacePanel before canceling active export when focus is in editor body or workspace search input", () => {
    const h = createHarness();
    const editorContent = document.createElement("div");
    editorContent.tabIndex = 0;
    const searchPanel = document.createElement("div");
    searchPanel.setAttribute("data-search-panel", "");
    const searchInput = document.createElement("input");
    searchInput.setAttribute("data-search-input", "");
    searchPanel.append(searchInput);
    document.body.append(editorContent, searchPanel);
    h.state.editorContentDom = editorContent;

    h.state.activeExport = true;
    h.state.findOpen = true;
    editorContent.focus();

    const escFromEditor1 = pressKey(editorContent, "Escape");
    expect(escFromEditor1.defaultPrevented).toBe(true);
    expect(h.closeFind).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    const escFromEditor2 = pressKey(editorContent, "Escape");
    expect(escFromEditor2.defaultPrevented).toBe(true);
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);

    h.closeFind.mockClear();
    h.abortDocumentExport.mockClear();
    h.state.activeExport = true;
    h.state.findOpen = true;
    h.state.searchOpen = true;
    searchInput.focus();

    pressKey(searchInput, "Escape");
    expect(h.closeFind).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();
    expect(h.closeWorkspaceSearch).not.toHaveBeenCalled();

    pressKey(searchInput, "Escape");
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);
    expect(h.closeWorkspaceSearch).not.toHaveBeenCalled();

    pressKey(searchInput, "Escape");
    expect(h.closeWorkspaceSearch).toHaveBeenCalledTimes(1);
  });

  it("does not abort active export when Escape is consumed by IME composition, keyCode 229, Slash menu, modals, or CommandPalette", () => {
    const h = createHarness();
    const target = document.createElement("div");
    document.body.append(target);
    target.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && h.state.slashOpen) h.state.slashOpen = false;
    });

    h.state.activeExport = true;

    pressKey(target, "Escape", { isComposing: true });
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    pressImeKey(target, "Escape");
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    h.state.documentDialogOpen = true;
    pressKey(target, "Escape");
    expect(h.abortDocumentExport).not.toHaveBeenCalled();
    h.state.documentDialogOpen = false;

    h.state.appModalOpen = true;
    pressKey(target, "Escape");
    expect(h.abortDocumentExport).not.toHaveBeenCalled();
    h.state.appModalOpen = false;

    h.state.paletteOpen = true;
    pressKey(target, "Escape");
    expect(h.closeCommandPalette).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    h.state.slashOpen = true;
    pressKey(target, "Escape");
    expect(h.state.slashOpen).toBe(false);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    const stoppedTarget = document.createElement("div");
    document.body.append(stoppedTarget);
    stoppedTarget.addEventListener("keydown", (event) => event.stopPropagation());
    h.state.slashOpen = true;
    pressKey(stoppedTarget, "Escape");
    h.state.slashOpen = false;
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    pressKey(target, "Escape");
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);
  });
});
