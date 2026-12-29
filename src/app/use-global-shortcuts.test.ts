import { afterEach, describe, expect, it, vi } from "vitest";
import { computed, ref } from "vue";

import type { CommandContext, CommandDefinition } from "../commands/types";
import type { AppPlatform } from "./platform";
import {
  useGlobalShortcuts,
  type GlobalShortcutsController,
  type LinkImageShortcutState,
} from "./use-global-shortcuts";

function createTestCommands(runSpy: (id: string) => void): CommandDefinition[] {
  return [
    {
      id: "nav.quick-open",
      label: "Quick Open",
      group: "app",
      scope: "app",
      keys: [{ key: "Mod-p" }],
      run: () => {
        runSpy("nav.quick-open");
        return true;
      },
    },
    {
      id: "nav.command-palette",
      label: "Command Palette",
      group: "app",
      scope: "app",
      keys: [{ key: "Mod-Shift-p" }],
      run: () => {
        runSpy("nav.command-palette");
        return true;
      },
    },
    {
      id: "tab.close",
      label: "Close Tab",
      group: "app",
      scope: "app",
      keys: [{ key: "Mod-w" }],
      run: () => {
        runSpy("tab.close");
        return true;
      },
    },
    {
      id: "view.outline",
      label: "Outline",
      group: "app",
      scope: "app",
      keys: [{ mac: "Cmd-Shift-o", win: "Ctrl-Shift-l", linux: "Ctrl-Shift-l" }],
      run: () => {
        runSpy("view.outline");
        return true;
      },
    },
  ];
}

function createHarness(options: {
  platform?: AppPlatform;
} = {}) {
  const platform = ref<AppPlatform>(options.platform ?? "macos");
  const runSpy = vi.fn();
  const commands = createTestCommands(runSpy);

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

  const noteCompositionEndKey = vi.fn();
  const abortDocumentExport = vi.fn(() => {
    state.activeExport = false;
  });
  const closeLinkImageEditor = vi.fn(() => {
    state.linkImageEditor = null;
  });
  const focusLinkImageFirstField = vi.fn();
  const closeCommandPalette = vi.fn(() => {
    state.paletteOpen = false;
  });
  const switchPaletteMode = vi.fn();
  const closeFind = vi.fn(() => {
    state.findOpen = false;
  });
  const closeOutlineOverlay = vi.fn(() => {
    state.outlineOverlayOpen = false;
  });
  const dismissOverlaySidebar = vi.fn(() => {
    state.overlaySidebarOpen = false;
  });
  const closeWorkspaceSearch = vi.fn(() => {
    state.searchOpen = false;
  });

  const controller = useGlobalShortcuts({
    platform: computed(() => platform.value),
    commands,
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
    getCommandContext: (): CommandContext => ({
      view: null,
      platform: platform.value,
    }),
    noteCompositionEndKey,
    abortDocumentExport,
    closeLinkImageEditor,
    focusLinkImageFirstField,
    closeCommandPalette,
    switchPaletteMode,
    closeFind,
    closeOutlineOverlay,
    dismissOverlaySidebar,
    closeWorkspaceSearch,
  });

  return {
    controller,
    platform,
    state,
    runSpy,
    noteCompositionEndKey,
    abortDocumentExport,
    closeLinkImageEditor,
    focusLinkImageFirstField,
    closeCommandPalette,
    switchPaletteMode,
    closeFind,
    closeOutlineOverlay,
    dismissOverlaySidebar,
    closeWorkspaceSearch,
  };
}

describe("useGlobalShortcuts", () => {
  const controllers: GlobalShortcutsController[] = [];

  afterEach(() => {
    for (const c of controllers.splice(0)) {
      c.dispose();
    }
    document.body.replaceChildren();
  });

  it("runs app shortcuts in capture phase before target bubble listeners and only once per event", () => {
    const h = createHarness({ platform: "windows" });
    controllers.push(h.controller);
    h.controller.mount();

    const target = document.createElement("div");
    document.body.append(target);
    const order: string[] = [];
    h.runSpy.mockImplementation((id: string) => order.push(`app:${id}`));
    target.addEventListener("keydown", () => order.push("target"));

    const event = new KeyboardEvent("keydown", {
      key: "l",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);

    expect(order).toEqual(["app:view.outline", "target"]);
    expect(h.runSpy).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("records slash Escape in capture phase so bubble Escape does not also close find/outline", () => {
    const h = createHarness();
    controllers.push(h.controller);
    h.controller.mount();

    const target = document.createElement("div");
    document.body.append(target);
    h.state.slashOpen = true;
    h.state.findOpen = true;

    target.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        h.state.slashOpen = false;
      }
    });

    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.closeFind).not.toHaveBeenCalled();

    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.closeFind).toHaveBeenCalledTimes(1);
  });

  it("intercepts Tab and Escape in capture phase for immersive link/image editor when editor owns focus", () => {
    const h = createHarness();
    controllers.push(h.controller);
    h.controller.mount();

    const contentDom = document.createElement("div");
    contentDom.tabIndex = 0;
    document.body.append(contentDom);
    contentDom.focus();
    h.state.editorContentDom = contentDom;
    h.state.linkImageEditor = { preserveEditorFocus: true };

    const targetBubble = vi.fn();
    contentDom.addEventListener("keydown", targetBubble);

    const tabEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    contentDom.dispatchEvent(tabEvent);
    expect(h.focusLinkImageFirstField).toHaveBeenCalledTimes(1);
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(targetBubble).not.toHaveBeenCalled();

    const escEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    contentDom.dispatchEvent(escEvent);
    expect(h.closeLinkImageEditor).toHaveBeenCalledTimes(1);
    expect(escEvent.defaultPrevented).toBe(true);
    expect(targetBubble).not.toHaveBeenCalled();
  });

  it("respects IME composing/keyCode 229, modal gating, document dialogs, and palette mode switching", () => {
    const h = createHarness({ platform: "macos" });
    controllers.push(h.controller);
    h.controller.mount();

    const imeEvent = new KeyboardEvent("keydown", {
      key: "p",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeEvent, "keyCode", { value: 229 });
    window.dispatchEvent(imeEvent);
    expect(h.runSpy).not.toHaveBeenCalled();

    h.state.appModalOpen = true;
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "p", metaKey: true, cancelable: true }),
    );
    expect(h.runSpy).not.toHaveBeenCalled();
    h.state.appModalOpen = false;

    h.state.documentDialogOpen = true;
    const docDialogEvent = new KeyboardEvent("keydown", {
      key: "p",
      metaKey: true,
      cancelable: true,
    });
    window.dispatchEvent(docDialogEvent);
    expect(h.runSpy).not.toHaveBeenCalled();
    expect(docDialogEvent.defaultPrevented).toBe(true);
    h.state.documentDialogOpen = false;

    h.state.paletteOpen = true;
    const switchEvent = new KeyboardEvent("keydown", {
      key: "p",
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });
    window.dispatchEvent(switchEvent);
    expect(h.switchPaletteMode).toHaveBeenCalledWith("command");
    expect(switchEvent.defaultPrevented).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
    );
    expect(h.closeCommandPalette).toHaveBeenCalledTimes(1);
  });

  it("allows Settings global tab shortcuts inside Settings inputs and stops handling after dispose", () => {
    const h = createHarness({ platform: "macos" });
    controllers.push(h.controller);
    h.controller.mount();

    const settingsRoot = document.createElement("div");
    settingsRoot.setAttribute("data-settings-view", "");
    const input = document.createElement("input");
    settingsRoot.append(input);
    document.body.append(settingsRoot);
    h.state.settingsActive = true;

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "w",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.runSpy).toHaveBeenCalledWith("tab.close");

    h.runSpy.mockClear();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "p",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.runSpy).not.toHaveBeenCalled();

    h.controller.dispose();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true, cancelable: true }),
    );
    expect(h.runSpy).not.toHaveBeenCalled();
  });

  it("follows exact Escape overlay priority: find > export > outline > overlay sidebar > workspace search", () => {
    const h = createHarness();
    controllers.push(h.controller);
    h.controller.mount();

    h.state.activeExport = true;
    h.state.findOpen = true;
    h.state.outlineOverlayOpen = true;
    h.state.overlaySidebarOpen = true;
    h.state.searchOpen = true;

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(h.closeFind).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);
    expect(h.closeOutlineOverlay).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(h.closeOutlineOverlay).toHaveBeenCalledTimes(1);
    expect(h.dismissOverlaySidebar).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(h.dismissOverlaySidebar).toHaveBeenCalledTimes(1);
    expect(h.closeWorkspaceSearch).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(h.closeWorkspaceSearch).toHaveBeenCalledTimes(1);
  });

  it("closes FindReplacePanel before canceling active export when focus is in editor body or workspace search input", () => {
    const h = createHarness();
    controllers.push(h.controller);
    h.controller.mount();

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

    const escFromEditor1 = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    editorContent.dispatchEvent(escFromEditor1);
    expect(escFromEditor1.defaultPrevented).toBe(true);
    expect(h.closeFind).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    const escFromEditor2 = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    editorContent.dispatchEvent(escFromEditor2);
    expect(escFromEditor2.defaultPrevented).toBe(true);
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);

    h.closeFind.mockClear();
    h.abortDocumentExport.mockClear();
    h.state.activeExport = true;
    h.state.findOpen = true;
    h.state.searchOpen = true;
    searchInput.focus();

    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.closeFind).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();
    expect(h.closeWorkspaceSearch).not.toHaveBeenCalled();

    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);
    expect(h.closeWorkspaceSearch).not.toHaveBeenCalled();

    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.closeWorkspaceSearch).toHaveBeenCalledTimes(1);
  });

  it("does not abort active export when Escape is consumed by IME composition, keyCode 229, Slash menu, modals, or CommandPalette", () => {
    const h = createHarness();
    controllers.push(h.controller);
    h.controller.mount();

    const target = document.createElement("div");
    document.body.append(target);
    target.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && h.state.slashOpen) {
        h.state.slashOpen = false;
      }
    });

    h.state.activeExport = true;

    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    const wkEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(wkEscape, "keyCode", { value: 229 });
    target.dispatchEvent(wkEscape);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    h.state.documentDialogOpen = true;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(h.abortDocumentExport).not.toHaveBeenCalled();
    h.state.documentDialogOpen = false;

    h.state.appModalOpen = true;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(h.abortDocumentExport).not.toHaveBeenCalled();
    h.state.appModalOpen = false;

    h.state.paletteOpen = true;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(h.closeCommandPalette).toHaveBeenCalledTimes(1);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    h.state.slashOpen = true;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(h.state.slashOpen).toBe(false);
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    const stoppedTarget = document.createElement("div");
    document.body.append(stoppedTarget);
    stoppedTarget.addEventListener("keydown", (event) => {
      event.stopPropagation();
    });
    h.state.slashOpen = true;
    stoppedTarget.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    h.state.slashOpen = false;
    expect(h.abortDocumentExport).not.toHaveBeenCalled();

    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(h.abortDocumentExport).toHaveBeenCalledTimes(1);
  });
});
