import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from "vue";

interface DialogState {
  title: string; message: string; details?: string[];
  actions: { label: string; value: string; primary?: boolean; danger?: boolean; disabled?: boolean; autofocus?: boolean }[];
}
interface FocusRestoreOptions {
  onlyIfUnfocused?: boolean; skipOriginFocus?: boolean; restoreFocus?: boolean;
  beforeOrigin?: () => boolean; fallback?: (origin: HTMLElement | null) => void;
}
export type PopoversAndFocusController = ReturnType<typeof usePopoversAndFocus>;

const focusedControl = (doc: Document = document): HTMLElement | null => {
  const active = doc.activeElement;
  return active instanceof HTMLElement && active !== doc.body && active !== doc.documentElement ? active : null;
};

const SIDEBAR_FOCUS_PAIRS: readonly (readonly [string, string])[] = [
  ['[data-theme-toggle="status"]', '[data-theme-toggle="sidebar"]'],
  ['[data-theme-toggle="sidebar"]', '[data-theme-toggle="status"]'],
  ['[data-settings-button="status"]', '[data-settings-button="sidebar"]'],
  ['[data-settings-button="sidebar"]', '[data-settings-button="status"]'],
];

export function focusAfterRemovedSidebarControl(removed: HTMLElement | null, doc: Document = document): boolean {
  if (removed === null) return false;
  const pair = SIDEBAR_FOCUS_PAIRS.find(([from]) => removed.matches(from));
  let target = pair ? doc.querySelector<HTMLElement>(pair[1]) : null;
  if (target === null && (removed.matches("[data-sidebar-toggle], [data-sidebar-hide]") || removed.closest("aside") !== null)) {
    target = doc.querySelector<HTMLElement>("[data-sidebar-hide]") ?? doc.querySelector<HTMLElement>("[data-sidebar-toggle]");
  }
  target?.focus();
  return target !== null;
}

function restoreElementOnNextTick(origin: HTMLElement | null, opts: FocusRestoreOptions = {}, doc: Document = document) {
  const onlyIfUnfocused = opts.onlyIfUnfocused ?? true;
  void nextTick().then(() => {
    if ((onlyIfUnfocused && focusedControl(doc) !== null) || opts.beforeOrigin?.()) return;
    if (!opts.skipOriginFocus && origin?.isConnected) { if (doc.activeElement !== origin) origin.focus(); return; }
    opts.fallback?.(origin);
  });
}

export function createFocusReturnTracker(doc: Document = document) {
  let origin: HTMLElement | null = null;
  const take = () => { const captured = origin; origin = null; return captured; };
  return {
    capture: (fallback: HTMLElement | null = null) => (origin = focusedControl(doc) ?? fallback),
    peek: () => origin,
    set: (el: HTMLElement | null) => { origin = el; },
    take,
    clear: () => { origin = null; },
    restoreOnNextTick: (opts: FocusRestoreOptions = {}) => {
      const captured = take();
      if (opts.restoreFocus !== false) restoreElementOnNextTick(captured, opts, doc);
    },
  };
}

const SETTLE_EVENTS = ["mousedown", "pointerup", "pointercancel"] as const;

export function usePopoversAndFocus(options: {
  hasWorkspace: ComputedRef<boolean>; isWide: ComputedRef<boolean>;
  isMarkdownOpen: ComputedRef<boolean>; outlineWide: ComputedRef<boolean>;
  outlineVisible: Ref<boolean>; isPaletteOpen: ComputedRef<boolean>; isSlashOpen: ComputedRef<boolean>;
  isRecoveryDialogOpen: () => boolean; isRecoveryChecking: () => boolean;
  isUnusedImagesDialogOpen?: () => boolean; isDocumentDialogOpen: () => boolean;
  setOutlineVisiblePreference: (visible: boolean) => void;
  closeLinkImageEditor: (options?: { restoreFocus?: boolean }) => void;
  closeSlashMenu: () => void; closeModeMenu: () => void; closeFormatToolbarMenus: () => void;
  closeFind: (options?: { restoreFocus?: boolean }) => void; closeCommandPalette: () => void;
  focusOutlineActiveHeading: () => void; focusSearchInput: () => void; focusSearchButton: () => void;
  documentTarget?: Document;
}) {
  const doc = options.documentTarget ?? document;
  const sidebarOpen = ref(true), overlaySidebar = ref(false), outlineOverlayOpen = ref(false), searchOpen = ref(false);
  const sidebarShown = computed(() => options.hasWorkspace.value && (options.isWide.value ? sidebarOpen.value : overlaySidebar.value));
  const showSidebarToggle = computed(() => options.hasWorkspace.value && !sidebarShown.value);
  const dialog = ref<DialogState | null>(null);
  let dialogResolve: ((value: string) => void) | null = null;
  const paletteFocus = createFocusReturnTracker(doc), searchFocus = createFocusReturnTracker(doc);
  const outlineFocus = createFocusReturnTracker(doc), linkImageFocus = createFocusReturnTracker(doc);
  const overlaySidebarFocus = createFocusReturnTracker(doc);
  let overlayDismissal: { origin: HTMLElement | null; removed: HTMLElement | null } | null = null;
  let outlineFocusSettlement: (() => void) | null = null, mounted = false;

  const isAppModalOpen = (): boolean =>
    dialog.value !== null || options.isRecoveryDialogOpen() || (options.isUnusedImagesDialogOpen?.() ?? false);
  const isAnyModalBlocking = (opts: { includeRecoveryChecking?: boolean; includeDocumentDialog?: boolean; includeDomModal?: boolean } = {}): boolean =>
    isAppModalOpen() ||
    Boolean(opts.includeRecoveryChecking && options.isRecoveryChecking()) ||
    Boolean(opts.includeDocumentDialog && options.isDocumentDialogOpen()) ||
    Boolean(opts.includeDomModal && doc.querySelector('[role="dialog"][aria-modal="true"]') !== null);

  const outlineToggleEl = () => doc.querySelector<HTMLButtonElement>("[data-outline-toggle]");
  const cancelOutlineSettlement = () => { const c = outlineFocusSettlement; outlineFocusSettlement = null; c?.(); };
  const focusOutlineToggleIfInside = () => {
    if (doc.querySelector("[data-outline-panel]")?.contains(doc.activeElement)) outlineToggleEl()?.focus();
  };

  function closeOutlineOverlay(restoreFocus = false) {
    cancelOutlineSettlement();
    const origin = outlineFocus.take();
    if (!outlineOverlayOpen.value) return;
    outlineOverlayOpen.value = false;
    if (restoreFocus) restoreElementOnNextTick(origin, { onlyIfUnfocused: false, fallback: () => outlineToggleEl()?.focus() }, doc);
  }

  function closePopovers(spec: {
    linkImage?: boolean; slash?: boolean; modeMenu?: boolean; formatToolbar?: boolean;
    outline?: boolean | "focus-toggle"; find?: "keep-focus" | "restore-focus"; palette?: boolean; overlaySidebar?: boolean;
  }) {
    if (spec.linkImage) options.closeLinkImageEditor({ restoreFocus: false });
    if (spec.slash) options.closeSlashMenu();
    if (spec.modeMenu) options.closeModeMenu();
    if (spec.find === "keep-focus") options.closeFind({ restoreFocus: false });
    if (spec.formatToolbar) options.closeFormatToolbarMenus();
    if (spec.outline === "focus-toggle") { focusOutlineToggleIfInside(); closeOutlineOverlay(false); }
    else if (spec.outline === true) closeOutlineOverlay(false);
    if (spec.palette) options.closeCommandPalette();
    if (spec.find === "restore-focus") options.closeFind();
    if (spec.overlaySidebar) overlaySidebar.value = false;
  }

  const closePopoverMenus = () =>
    closePopovers({ linkImage: true, slash: true, modeMenu: true, formatToolbar: true, outline: "focus-toggle" });
  const handleModeMenuWillOpen = () =>
    closePopovers({ linkImage: true, find: "keep-focus", formatToolbar: true, outline: "focus-toggle" });
  const handleFormatToolbarMenuWillOpen = () =>
    closePopovers({ linkImage: true, slash: true, modeMenu: true, find: "keep-focus", outline: "focus-toggle" });
  const handleFindOpened = () => closePopovers({ modeMenu: true, formatToolbar: true, outline: true });
  const closePalettePopovers = () => closePopovers({
    linkImage: true, slash: true, modeMenu: true, formatToolbar: true,
    outline: "focus-toggle", find: "restore-focus", overlaySidebar: true,
  });

  function resolveDialog(value: string) {
    const resolve = dialogResolve;
    dialogResolve = null; dialog.value = null;
    resolve?.(value);
  }
  function askDialog(state: DialogState): Promise<string> {
    closePopoverMenus();
    if (dialogResolve !== null) resolveDialog("cancel");
    dialog.value = state;
    return new Promise<string>((resolve) => { dialogResolve = resolve; });
  }
  const cancelOpenDialog = () => { if (dialog.value !== null) resolveDialog("cancel"); };
  const closeOverlaySidebar = () => { if (!options.isWide.value) overlaySidebar.value = false; };
  function toggleSidebar() {
    if (!options.hasWorkspace.value) return;
    if (options.isWide.value) sidebarOpen.value = !sidebarOpen.value;
    else overlaySidebar.value = !overlaySidebar.value;
  }

  function dismissOverlaySidebar() {
    if (options.isWide.value) { overlaySidebar.value = false; return; }
    const dismissal = { origin: overlaySidebarFocus.peek(), removed: focusedControl(doc) };
    overlayDismissal = dismissal;
    overlaySidebar.value = false;
    void nextTick().then(() => {
      if (overlayDismissal !== dismissal) return;
      overlayDismissal = null;
      if (focusedControl(doc) !== null) return;
      if (dismissal.origin?.isConnected) dismissal.origin.focus();
      else focusAfterRemovedSidebarControl(dismissal.removed, doc);
    });
  }

  function handleContentPointerDown(event: PointerEvent) {
    if (overlaySidebar.value && !options.isWide.value && !(event.target instanceof Element && event.target.closest("[data-sidebar-toggle]"))) {
      dismissOverlaySidebar();
    }
  }

  function toggleOutline() {
    if (!options.isMarkdownOpen.value) return;
    cancelOutlineSettlement();
    closePopovers({ formatToolbar: true, modeMenu: true, slash: true, linkImage: true });
    if (options.outlineWide.value) {
      const next = !options.outlineVisible.value;
      const wasInside = doc.querySelector("[data-outline-panel]")?.contains(doc.activeElement) ?? false;
      options.setOutlineVisiblePreference(next);
      if (!next && wasInside) void nextTick().then(() => outlineToggleEl()?.focus());
      return;
    }
    if (outlineOverlayOpen.value) { closeOutlineOverlay(true); return; }
    options.closeFind();
    outlineFocus.capture();
    outlineOverlayOpen.value = true;
    void nextTick().then(() => {
      if (!outlineOverlayOpen.value) return;
      const captured = outlineFocus.peek();
      if (captured !== null && !captured.isConnected) outlineFocus.set(outlineToggleEl());
      options.focusOutlineActiveHeading();
    });
  }

  const handleOutlineNavigate = () => { cancelOutlineSettlement(); outlineOverlayOpen.value = false; outlineFocus.clear(); };

  function handleOutlinePointerDown(event: PointerEvent) {
    if (!outlineOverlayOpen.value || (event.target instanceof Element && event.target.closest("[data-outline-panel], [data-outline-toggle]"))) return;
    const origin = outlineFocus.take();
    cancelOutlineSettlement();
    outlineOverlayOpen.value = false;
    let finished = false, timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      for (const evt of SETTLE_EVENTS) doc.removeEventListener(evt, settleLater, true);
      if (timer !== null) { clearTimeout(timer); timer = null; }
      if (outlineFocusSettlement === cleanup) outlineFocusSettlement = null;
    };
    const settleLater = () => {
      if (timer !== null || finished) return;
      timer = setTimeout(() => {
        if (finished) return;
        finished = true; cleanup();
        if (focusedControl(doc) === null) (origin?.isConnected ? origin : outlineToggleEl())?.focus();
      }, 0);
    };
    outlineFocusSettlement = cleanup;
    for (const evt of SETTLE_EVENTS) doc.addEventListener(evt, settleLater, true);
  }

  function openWorkspaceSearch() {
    if (!options.hasWorkspace.value || isAnyModalBlocking({ includeRecoveryChecking: true })) return;
    if (!searchOpen.value) { searchFocus.capture(); searchOpen.value = true; }
    options.closeFormatToolbarMenus();
    if (options.isWide.value) sidebarOpen.value = true; else overlaySidebar.value = true;
    void nextTick(() => options.focusSearchInput());
  }

  function closeWorkspaceSearch(closeOptions: { restoreFocus?: boolean } = {}) {
    if (!searchOpen.value) return;
    const origin = searchFocus.take();
    searchOpen.value = false;
    if (closeOptions.restoreFocus === false) return;
    restoreElementOnNextTick(origin, {
      onlyIfUnfocused: true,
      beforeOrigin: () => overlaySidebar.value && (options.focusSearchButton(), true),
      fallback: () => {
        options.focusSearchButton();
        if (focusedControl(doc) === null) doc.querySelector<HTMLElement>("[data-sidebar-toggle]")?.focus();
      },
    }, doc);
  }

  const closeOutlineForLayout = () => { focusOutlineToggleIfInside(); closeOutlineOverlay(false); };
  const watchStops = [
    watch(overlaySidebar, (open) => { if (open) { overlaySidebarFocus.capture(); closeOutlineForLayout(); } }),
    watch(sidebarShown, () => {
      const removed = focusedControl(doc);
      void nextTick().then(() => {
        if (overlayDismissal === null && !options.isPaletteOpen.value && focusedControl(doc) === null) {
          focusAfterRemovedSidebarControl(removed, doc);
        }
      });
    }),
    watch(options.outlineWide, closeOutlineForLayout),
    watch(options.isMarkdownOpen, (enabled) => { if (!enabled) closeOutlineForLayout(); }),
    watch(options.isSlashOpen, (open) => { if (open) closePopovers({ linkImage: true, outline: true }); }),
    watch(options.isPaletteOpen, (open, wasOpen) => {
      if (!open && wasOpen) {
        paletteFocus.restoreOnNextTick({
          onlyIfUnfocused: true, skipOriginFocus: true,
          fallback: (origin) => focusAfterRemovedSidebarControl(origin, doc),
        });
      }
    }),
  ];

  return {
    sidebarOpen, overlaySidebar, sidebarShown, showSidebarToggle, outlineOverlayOpen,
    searchOpen, dialog, paletteFocus, linkImageFocus, isAppModalOpen, isAnyModalBlocking,
    askDialog, resolveDialog, cancelOpenDialog, closePopovers, closePopoverMenus,
    closePalettePopovers, handleModeMenuWillOpen, handleFormatToolbarMenuWillOpen,
    handleFindOpened, toggleSidebar, closeOverlaySidebar, dismissOverlaySidebar,
    handleContentPointerDown, closeOutlineOverlay, toggleOutline, handleOutlineNavigate,
    openWorkspaceSearch, closeWorkspaceSearch,
    mount() { if (!mounted) { mounted = true; doc.addEventListener("pointerdown", handleOutlinePointerDown, true); } },
    dispose() {
      cancelOutlineSettlement();
      if (mounted) { mounted = false; doc.removeEventListener("pointerdown", handleOutlinePointerDown, true); }
      for (const stop of watchStops) stop();
    },
  };
}
