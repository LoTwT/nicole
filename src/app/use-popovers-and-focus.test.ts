import { afterEach, describe, expect, it, vi } from "vitest";
import { computed, nextTick, ref } from "vue";

import {
  createFocusReturnTracker,
  focusAfterRemovedSidebarControl,
  usePopoversAndFocus,
  type PopoversAndFocusController,
} from "./use-popovers-and-focus";

function createButton(attrs: Record<string, string> = {}): HTMLButtonElement {
  const btn = document.createElement("button");
  for (const [key, value] of Object.entries(attrs)) {
    btn.setAttribute(key, value);
  }
  document.body.append(btn);
  return btn;
}

function createHarness(options: {
  hasWorkspace?: boolean;
  isWide?: boolean;
  isMarkdownOpen?: boolean;
  outlineWide?: boolean;
} = {}) {
  const hasWorkspace = ref(options.hasWorkspace ?? true);
  const isWide = ref(options.isWide ?? true);
  const isMarkdownOpen = ref(options.isMarkdownOpen ?? true);
  const outlineWide = ref(options.outlineWide ?? false);
  const outlineVisible = ref(false);
  const paletteOpen = ref(false);
  const slashOpen = ref(false);
  let recoveryDialogOpen = false;
  let recoveryChecking = false;
  let documentDialogOpen = false;

  const setOutlineVisiblePreference = vi.fn((v: boolean) => {
    outlineVisible.value = v;
  });
  const closeLinkImageEditor = vi.fn();
  const closeSlashMenu = vi.fn();
  const closeModeMenu = vi.fn();
  const closeFormatToolbarMenus = vi.fn();
  const closeFind = vi.fn();
  const closeCommandPalette = vi.fn(() => {
    paletteOpen.value = false;
  });
  const focusOutlineActiveHeading = vi.fn();
  const focusSearchInput = vi.fn();
  const focusSearchButton = vi.fn();

  const controller = usePopoversAndFocus({
    hasWorkspace: computed(() => hasWorkspace.value),
    isWide: computed(() => isWide.value),
    isMarkdownOpen: computed(() => isMarkdownOpen.value),
    outlineWide: computed(() => outlineWide.value),
    outlineVisible,
    isPaletteOpen: computed(() => paletteOpen.value),
    isSlashOpen: computed(() => slashOpen.value),
    isRecoveryDialogOpen: () => recoveryDialogOpen,
    isRecoveryChecking: () => recoveryChecking,
    isDocumentDialogOpen: () => documentDialogOpen,
    setOutlineVisiblePreference,
    closeLinkImageEditor,
    closeSlashMenu,
    closeModeMenu,
    closeFormatToolbarMenus,
    closeFind,
    closeCommandPalette,
    focusOutlineActiveHeading,
    focusSearchInput,
    focusSearchButton,
  });

  return {
    controller,
    hasWorkspace,
    isWide,
    isMarkdownOpen,
    outlineWide,
    outlineVisible,
    paletteOpen,
    slashOpen,
    setRecoveryDialogOpen: (v: boolean) => {
      recoveryDialogOpen = v;
    },
    setRecoveryChecking: (v: boolean) => {
      recoveryChecking = v;
    },
    setDocumentDialogOpen: (v: boolean) => {
      documentDialogOpen = v;
    },
    setOutlineVisiblePreference,
    closeLinkImageEditor,
    closeSlashMenu,
    closeModeMenu,
    closeFormatToolbarMenus,
    closeFind,
    closeCommandPalette,
    focusOutlineActiveHeading,
    focusSearchInput,
    focusSearchButton,
  };
}

describe("usePopoversAndFocus", () => {
  const controllers: PopoversAndFocusController[] = [];

  afterEach(() => {
    for (const c of controllers.splice(0)) {
      c.dispose();
    }
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("restores connected focus, falls back when disconnected, and respects another control taking focus", async () => {
    const opener = createButton();
    const other = createButton();
    const fallback = vi.fn();
    const tracker = createFocusReturnTracker();

    opener.focus();
    tracker.capture();
    opener.blur();
    tracker.restoreOnNextTick({ fallback });
    await nextTick();
    expect(document.activeElement).toBe(opener);
    expect(fallback).not.toHaveBeenCalled();

    opener.focus();
    tracker.capture();
    other.focus();
    tracker.restoreOnNextTick({ onlyIfUnfocused: true, fallback });
    await nextTick();
    expect(document.activeElement).toBe(other);
    expect(fallback).not.toHaveBeenCalled();

    opener.focus();
    tracker.capture();
    opener.remove();
    tracker.restoreOnNextTick({ fallback });
    await nextTick();
    expect(fallback).toHaveBeenCalledWith(opener);
  });

  it("enforces mutual popover exclusion with exact close semantics per surface", () => {
    const h = createHarness();
    controllers.push(h.controller);

    h.controller.handleModeMenuWillOpen();
    expect(h.closeLinkImageEditor).toHaveBeenCalledWith({ restoreFocus: false });
    expect(h.closeFind).toHaveBeenCalledWith({ restoreFocus: false });
    expect(h.closeFormatToolbarMenus).toHaveBeenCalledTimes(1);
    expect(h.closeModeMenu).not.toHaveBeenCalled();
    expect(h.closeSlashMenu).not.toHaveBeenCalled();

    vi.clearAllMocks();
    h.controller.handleFindOpened();
    expect(h.closeModeMenu).toHaveBeenCalledTimes(1);
    expect(h.closeFormatToolbarMenus).toHaveBeenCalledTimes(1);
    expect(h.closeLinkImageEditor).not.toHaveBeenCalled();
    expect(h.closeSlashMenu).not.toHaveBeenCalled();

    vi.clearAllMocks();
    h.controller.overlaySidebar.value = true;
    h.controller.closePalettePopovers();
    expect(h.closeLinkImageEditor).toHaveBeenCalledWith({ restoreFocus: false });
    expect(h.closeSlashMenu).toHaveBeenCalledTimes(1);
    expect(h.closeModeMenu).toHaveBeenCalledTimes(1);
    expect(h.closeFormatToolbarMenus).toHaveBeenCalledTimes(1);
    expect(h.closeFind).toHaveBeenCalledWith();
    expect(h.controller.overlaySidebar.value).toBe(false);
  });

  it("unifies modal predicates and dialog lifecycle while closing transient popovers", async () => {
    const h = createHarness();
    controllers.push(h.controller);

    expect(h.controller.isAppModalOpen()).toBe(false);
    expect(h.controller.isAnyModalBlocking()).toBe(false);

    const answer = h.controller.askDialog({
      title: "Confirm",
      message: "Sure?",
      actions: [{ label: "OK", value: "ok" }],
    });
    expect(h.closeLinkImageEditor).toHaveBeenCalledWith({ restoreFocus: false });
    expect(h.controller.isAppModalOpen()).toBe(true);
    expect(h.controller.isAnyModalBlocking()).toBe(true);

    h.controller.resolveDialog("ok");
    await expect(answer).resolves.toBe("ok");
    expect(h.controller.isAppModalOpen()).toBe(false);

    h.setRecoveryDialogOpen(true);
    expect(h.controller.isAppModalOpen()).toBe(true);
    h.setRecoveryDialogOpen(false);

    h.setRecoveryChecking(true);
    expect(h.controller.isAnyModalBlocking()).toBe(false);
    expect(
      h.controller.isAnyModalBlocking({ includeRecoveryChecking: true }),
    ).toBe(true);
  });

  it("handles floating outline open/close focus restoration and outside pointer dismissal", async () => {
    vi.useFakeTimers();
    const opener = createButton();
    const toggleBtn = createButton({ "data-outline-toggle": "" });
    const h = createHarness({ outlineWide: false });
    controllers.push(h.controller);
    h.controller.mount();

    opener.focus();
    h.controller.toggleOutline();
    expect(h.controller.outlineOverlayOpen.value).toBe(true);
    expect(h.closeFind).toHaveBeenCalledWith();
    await nextTick();
    expect(h.focusOutlineActiveHeading).toHaveBeenCalledTimes(1);

    opener.blur();
    document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(h.controller.outlineOverlayOpen.value).toBe(false);
    document.dispatchEvent(new Event("pointerup", { bubbles: true }));
    vi.advanceTimersByTime(0);
    expect(document.activeElement).toBe(opener);

    opener.focus();
    h.controller.toggleOutline();
    await nextTick();
    opener.remove();
    h.controller.closeOutlineOverlay(true);
    await nextTick();
    expect(document.activeElement).toBe(toggleBtn);
  });

  it("restores overlay sidebar focus on Esc dismissal and swaps theme and settings controls when sidebar hides", async () => {
    const sidebarTheme = createButton({ "data-theme-toggle": "sidebar" });
    const statusTheme = createButton({ "data-theme-toggle": "status" });
    const sidebarSettings = createButton({ "data-settings-button": "sidebar" });
    const statusSettings = createButton({ "data-settings-button": "status" });
    const editorBtn = createButton();
    const h = createHarness({ isWide: false });
    controllers.push(h.controller);

    editorBtn.focus();
    h.controller.overlaySidebar.value = true;
    await nextTick();
    editorBtn.blur();
    h.controller.dismissOverlaySidebar();
    await nextTick();
    expect(h.controller.overlaySidebar.value).toBe(false);
    expect(document.activeElement).toBe(editorBtn);

    sidebarTheme.focus();
    expect(focusAfterRemovedSidebarControl(sidebarTheme)).toBe(true);
    expect(document.activeElement).toBe(statusTheme);

    sidebarSettings.focus();
    expect(focusAfterRemovedSidebarControl(sidebarSettings)).toBe(true);
    expect(document.activeElement).toBe(statusSettings);

    statusSettings.focus();
    expect(focusAfterRemovedSidebarControl(statusSettings)).toBe(true);
    expect(document.activeElement).toBe(sidebarSettings);
  });

  it("gates workspace search opening on modal state and restores opener on close", async () => {
    const opener = createButton();
    const h = createHarness({ isWide: true });
    controllers.push(h.controller);

    h.setRecoveryDialogOpen(true);
    h.controller.openWorkspaceSearch();
    expect(h.controller.searchOpen.value).toBe(false);

    h.setRecoveryDialogOpen(false);
    opener.focus();
    h.controller.openWorkspaceSearch();
    expect(h.controller.searchOpen.value).toBe(true);
    expect(h.closeFormatToolbarMenus).toHaveBeenCalledTimes(1);
    await nextTick();
    expect(h.focusSearchInput).toHaveBeenCalledTimes(1);

    opener.blur();
    h.controller.closeWorkspaceSearch();
    expect(h.controller.searchOpen.value).toBe(false);
    await nextTick();
    expect(document.activeElement).toBe(opener);
  });

  it("leaves focus untouched when dismissing a stale overlaySidebar flag after widening", async () => {
    const opener = createButton();
    const h = createHarness({ isWide: false });
    controllers.push(h.controller);

    opener.focus();
    h.controller.toggleSidebar();
    expect(h.controller.overlaySidebar.value).toBe(true);

    h.isWide.value = true;
    opener.blur();
    expect(document.activeElement).toBe(document.body);

    h.controller.dismissOverlaySidebar();
    await nextTick();
    expect(h.controller.overlaySidebar.value).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });
});
