import {
  computed,
  nextTick,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from "vue";

export interface DialogAction {
  label: string;
  value: string;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  autofocus?: boolean;
}

export interface DialogState {
  title: string;
  message: string;
  details?: string[];
  actions: DialogAction[];
}

export interface FocusReturnRestoreOptions {
  onlyIfUnfocused?: boolean;
  skipOriginFocus?: boolean;
  beforeOrigin?: () => boolean;
  fallback?: (origin: HTMLElement | null) => void;
}

export interface FocusReturnTracker {
  capture: (fallbackElement?: HTMLElement | null) => HTMLElement | null;
  peek: () => HTMLElement | null;
  set: (element: HTMLElement | null) => void;
  take: () => HTMLElement | null;
  clear: () => void;
  restoreOnNextTick: (
    options?: FocusReturnRestoreOptions & { restoreFocus?: boolean },
  ) => void;
}

export interface ClosePopoversSpec {
  linkImage?: boolean;
  slash?: boolean;
  modeMenu?: boolean;
  formatToolbar?: boolean;
  outline?: boolean | "focus-toggle";
  find?: "keep-focus" | "restore-focus";
  palette?: boolean;
  overlaySidebar?: boolean;
}

export interface ModalBlockingOptions {
  includeRecoveryChecking?: boolean;
  includeDocumentDialog?: boolean;
  includeDomModal?: boolean;
}

export interface PopoversAndFocusOptions {
  hasWorkspace: ComputedRef<boolean>;
  isWide: ComputedRef<boolean>;
  isMarkdownOpen: ComputedRef<boolean>;
  outlineWide: ComputedRef<boolean>;
  outlineVisible: Ref<boolean>;
  isPaletteOpen: ComputedRef<boolean>;
  isSlashOpen: ComputedRef<boolean>;
  isRecoveryDialogOpen: () => boolean;
  isRecoveryChecking: () => boolean;
  isUnusedImagesDialogOpen?: () => boolean;
  isDocumentDialogOpen: () => boolean;
  setOutlineVisiblePreference: (visible: boolean) => void;
  closeLinkImageEditor: (options?: { restoreFocus?: boolean }) => void;
  closeSlashMenu: () => void;
  closeModeMenu: () => void;
  closeFormatToolbarMenus: () => void;
  closeFind: (options?: { restoreFocus?: boolean }) => void;
  closeCommandPalette: () => void;
  focusOutlineActiveHeading: () => void;
  focusSearchInput: () => void;
  focusSearchButton: () => void;
  documentTarget?: Document;
}

export interface PopoversAndFocusController {
  sidebarOpen: Ref<boolean>;
  overlaySidebar: Ref<boolean>;
  sidebarShown: ComputedRef<boolean>;
  showSidebarToggle: ComputedRef<boolean>;
  outlineOverlayOpen: Ref<boolean>;
  searchOpen: Ref<boolean>;
  dialog: Ref<DialogState | null>;
  paletteFocus: FocusReturnTracker;
  searchFocus: FocusReturnTracker;
  outlineFocus: FocusReturnTracker;
  linkImageFocus: FocusReturnTracker;
  overlaySidebarFocus: FocusReturnTracker;
  isAppModalOpen: () => boolean;
  isDocumentDialogOpen: () => boolean;
  isAnyModalBlocking: (options?: ModalBlockingOptions) => boolean;
  askDialog: (state: DialogState) => Promise<string>;
  resolveDialog: (value: string) => void;
  cancelOpenDialog: () => void;
  closePopovers: (spec: ClosePopoversSpec) => void;
  closePopoverMenus: () => void;
  closePalettePopovers: () => void;
  handleModeMenuWillOpen: () => void;
  handleFormatToolbarMenuWillOpen: () => void;
  handleFindOpened: () => void;
  toggleSidebar: () => void;
  closeOverlaySidebar: () => void;
  dismissOverlaySidebar: () => void;
  showSidebarForSearch: () => void;
  handleContentPointerDown: (event: PointerEvent) => void;
  cancelPendingOutlineFocusSettlement: () => void;
  closeOutlineOverlay: (restoreFocus?: boolean) => void;
  closeOutlineOverlayAfterPointer: () => void;
  focusOutlineToggleIfInside: () => void;
  toggleOutline: () => void;
  openRightPanel: (focusTarget?: () => void) => void;
  closeRightPanel: () => void;
  handleOutlineNavigate: () => void;
  handleOutlinePointerDown: (event: PointerEvent) => void;
  openWorkspaceSearch: () => void;
  closeWorkspaceSearch: (options?: { restoreFocus?: boolean }) => void;
  mount: () => void;
  dispose: () => void;
}

export function focusedControl(doc: Document = document): HTMLElement | null {
  const active = doc.activeElement;
  return active instanceof HTMLElement &&
    active !== doc.body &&
    active !== doc.documentElement
    ? active
    : null;
}

export function focusAfterRemovedSidebarControl(
  removed: HTMLElement | null,
  doc: Document = document,
): boolean {
  if (removed === null) {
    return false;
  }
  let target: HTMLElement | null = null;
  if (removed.matches('[data-theme-toggle="status"]')) {
    target = doc.querySelector<HTMLElement>('[data-theme-toggle="sidebar"]');
  } else if (removed.matches('[data-theme-toggle="sidebar"]')) {
    target = doc.querySelector<HTMLElement>('[data-theme-toggle="status"]');
  } else if (removed.matches('[data-settings-button="status"]')) {
    target = doc.querySelector<HTMLElement>('[data-settings-button="sidebar"]');
  } else if (removed.matches('[data-settings-button="sidebar"]')) {
    target = doc.querySelector<HTMLElement>('[data-settings-button="status"]');
  } else if (
    removed.matches("[data-sidebar-toggle], [data-sidebar-hide]") ||
    removed.closest("aside") !== null
  ) {
    target =
      doc.querySelector<HTMLElement>("[data-sidebar-hide]") ??
      doc.querySelector<HTMLElement>("[data-sidebar-toggle]");
  }
  target?.focus();
  return target !== null;
}

export function restoreElementOnNextTick(
  origin: HTMLElement | null,
  options: FocusReturnRestoreOptions = {},
  doc: Document = document,
): void {
  const onlyIfUnfocused = options.onlyIfUnfocused ?? true;
  void nextTick().then(() => {
    if (onlyIfUnfocused && focusedControl(doc) !== null) {
      return;
    }
    if (options.beforeOrigin?.()) {
      return;
    }
    if (!options.skipOriginFocus && origin?.isConnected) {
      if (doc.activeElement !== origin) {
        origin.focus();
      }
      return;
    }
    options.fallback?.(origin);
  });
}

export function createFocusReturnTracker(
  doc: Document = document,
): FocusReturnTracker {
  let origin: HTMLElement | null = null;

  function capture(fallbackElement: HTMLElement | null = null) {
    origin = focusedControl(doc) ?? fallbackElement;
    return origin;
  }

  function peek() {
    return origin;
  }

  function set(element: HTMLElement | null) {
    origin = element;
  }

  function take() {
    const captured = origin;
    origin = null;
    return captured;
  }

  function clear() {
    origin = null;
  }

  function restoreOnNextTick(
    options: FocusReturnRestoreOptions & { restoreFocus?: boolean } = {},
  ) {
    const captured = take();
    if (options.restoreFocus === false) {
      return;
    }
    restoreElementOnNextTick(captured, options, doc);
  }

  return {
    capture,
    peek,
    set,
    take,
    clear,
    restoreOnNextTick,
  };
}

export function usePopoversAndFocus(
  options: PopoversAndFocusOptions,
): PopoversAndFocusController {
  const doc = options.documentTarget ?? document;

  const sidebarOpen = ref(true);
  const overlaySidebar = ref(false);
  const sidebarShown = computed(
    () =>
      options.hasWorkspace.value &&
      (options.isWide.value ? sidebarOpen.value : overlaySidebar.value),
  );
  const showSidebarToggle = computed(
    () => options.hasWorkspace.value && !sidebarShown.value,
  );

  const outlineOverlayOpen = ref(false);
  const searchOpen = ref(false);
  const dialog = ref<DialogState | null>(null);
  let dialogResolve: ((value: string) => void) | null = null;

  const paletteFocus = createFocusReturnTracker(doc);
  const searchFocus = createFocusReturnTracker(doc);
  const outlineFocus = createFocusReturnTracker(doc);
  const linkImageFocus = createFocusReturnTracker(doc);
  const overlaySidebarFocus = createFocusReturnTracker(doc);

  let overlayDismissal: {
    origin: HTMLElement | null;
    removed: HTMLElement | null;
  } | null = null;
  let outlineFocusSettlement: (() => void) | null = null;
  let mounted = false;

  function isAppModalOpen(): boolean {
    return (
      dialog.value !== null ||
      options.isRecoveryDialogOpen() ||
      (options.isUnusedImagesDialogOpen?.() ?? false)
    );
  }

  function isDocumentDialogOpen(): boolean {
    return options.isDocumentDialogOpen();
  }

  function isAnyModalBlocking(
    blockingOptions: ModalBlockingOptions = {},
  ): boolean {
    if (isAppModalOpen()) return true;
    if (blockingOptions.includeRecoveryChecking && options.isRecoveryChecking()) {
      return true;
    }
    if (blockingOptions.includeDocumentDialog && isDocumentDialogOpen()) {
      return true;
    }
    if (
      blockingOptions.includeDomModal &&
      doc.querySelector('[role="dialog"][aria-modal="true"]') !== null
    ) {
      return true;
    }
    return false;
  }

  function outlineToggleElement(): HTMLButtonElement | null {
    return doc.querySelector<HTMLButtonElement>("[data-outline-toggle]");
  }

  function cancelPendingOutlineFocusSettlement() {
    const cancel = outlineFocusSettlement;
    outlineFocusSettlement = null;
    cancel?.();
  }

  function focusOutlineToggleIfInside() {
    const panel = doc.querySelector("[data-outline-panel]");
    if (panel?.contains(doc.activeElement)) {
      outlineToggleElement()?.focus();
    }
  }

  function closeOutlineOverlay(restoreFocus = false) {
    cancelPendingOutlineFocusSettlement();
    const origin = outlineFocus.take();
    if (!outlineOverlayOpen.value) {
      return;
    }
    outlineOverlayOpen.value = false;
    if (!restoreFocus) {
      return;
    }
    restoreElementOnNextTick(
      origin,
      {
        onlyIfUnfocused: false,
        fallback: () => outlineToggleElement()?.focus(),
      },
      doc,
    );
  }

  function closePopovers(spec: ClosePopoversSpec) {
    if (spec.linkImage) {
      options.closeLinkImageEditor({ restoreFocus: false });
    }
    if (spec.slash) {
      options.closeSlashMenu();
    }
    if (spec.modeMenu) {
      options.closeModeMenu();
    }
    if (spec.find === "keep-focus") {
      options.closeFind({ restoreFocus: false });
    }
    if (spec.formatToolbar) {
      options.closeFormatToolbarMenus();
    }
    if (spec.outline === "focus-toggle") {
      focusOutlineToggleIfInside();
      closeOutlineOverlay(false);
    } else if (spec.outline === true) {
      closeOutlineOverlay(false);
    }
    if (spec.palette) {
      options.closeCommandPalette();
    }
    if (spec.find === "restore-focus") {
      options.closeFind();
    }
    if (spec.overlaySidebar) {
      overlaySidebar.value = false;
    }
  }

  function closePopoverMenus() {
    closePopovers({
      linkImage: true,
      slash: true,
      modeMenu: true,
      formatToolbar: true,
      outline: "focus-toggle",
    });
  }

  function handleModeMenuWillOpen() {
    closePopovers({
      linkImage: true,
      find: "keep-focus",
      formatToolbar: true,
      outline: "focus-toggle",
    });
  }

  function handleFormatToolbarMenuWillOpen() {
    closePopovers({
      linkImage: true,
      slash: true,
      modeMenu: true,
      find: "keep-focus",
      outline: "focus-toggle",
    });
  }

  function handleFindOpened() {
    closePopovers({
      modeMenu: true,
      formatToolbar: true,
      outline: true,
    });
  }

  function closePalettePopovers() {
    closePopovers({
      linkImage: true,
      slash: true,
      modeMenu: true,
      formatToolbar: true,
      outline: "focus-toggle",
      find: "restore-focus",
      overlaySidebar: true,
    });
  }

  function askDialog(state: DialogState): Promise<string> {
    closePopoverMenus();
    if (dialogResolve !== null) {
      resolveDialog("cancel");
    }
    dialog.value = state;
    return new Promise<string>((resolve) => {
      dialogResolve = resolve;
    });
  }

  function resolveDialog(value: string) {
    const resolve = dialogResolve;
    dialogResolve = null;
    dialog.value = null;
    resolve?.(value);
  }

  function cancelOpenDialog() {
    if (dialog.value !== null) {
      resolveDialog("cancel");
    }
  }

  function toggleSidebar() {
    if (!options.hasWorkspace.value) {
      return;
    }
    if (options.isWide.value) {
      sidebarOpen.value = !sidebarOpen.value;
    } else {
      overlaySidebar.value = !overlaySidebar.value;
    }
  }

  function closeOverlaySidebar() {
    if (!options.isWide.value) {
      overlaySidebar.value = false;
    }
  }

  function dismissOverlaySidebar() {
    if (options.isWide.value) {
      overlaySidebar.value = false;
      return;
    }
    const dismissal = {
      origin: overlaySidebarFocus.peek(),
      removed: focusedControl(doc),
    };
    overlayDismissal = dismissal;
    overlaySidebar.value = false;
    void nextTick().then(() => {
      if (overlayDismissal !== dismissal) {
        return;
      }
      overlayDismissal = null;
      if (focusedControl(doc) !== null) {
        return;
      }
      if (dismissal.origin?.isConnected) {
        dismissal.origin.focus();
        return;
      }
      focusAfterRemovedSidebarControl(dismissal.removed, doc);
    });
  }

  function showSidebarForSearch() {
    if (options.isWide.value) {
      sidebarOpen.value = true;
    } else {
      overlaySidebar.value = true;
    }
  }

  function handleContentPointerDown(event: PointerEvent) {
    if (!overlaySidebar.value || options.isWide.value) {
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest("[data-sidebar-toggle]")
    ) {
      return;
    }
    dismissOverlaySidebar();
  }

  function toggleOutline() {
    if (!options.isMarkdownOpen.value) {
      return;
    }
    cancelPendingOutlineFocusSettlement();
    closePopovers({
      formatToolbar: true,
      modeMenu: true,
      slash: true,
      linkImage: true,
    });
    if (options.outlineWide.value) {
      const next = !options.outlineVisible.value;
      const panelElement = doc.querySelector<HTMLElement>(
        "[data-outline-panel]",
      );
      const focusWasInside = panelElement?.contains(doc.activeElement) ?? false;
      options.setOutlineVisiblePreference(next);
      if (!next && focusWasInside) {
        void nextTick().then(() => outlineToggleElement()?.focus());
      }
      return;
    }
    if (outlineOverlayOpen.value) {
      closeOutlineOverlay(true);
      return;
    }
    options.closeFind();
    outlineFocus.capture();
    outlineOverlayOpen.value = true;
    void nextTick().then(() => {
      if (!outlineOverlayOpen.value) {
        return;
      }
      const captured = outlineFocus.peek();
      if (captured !== null && !captured.isConnected) {
        outlineFocus.set(outlineToggleElement());
      }
      options.focusOutlineActiveHeading();
    });
  }

  function openRightPanel(focusTarget?: () => void) {
    if (!options.isMarkdownOpen.value) {
      return;
    }
    cancelPendingOutlineFocusSettlement();
    closePopovers({
      formatToolbar: true,
      modeMenu: true,
      slash: true,
      linkImage: true,
    });
    if (options.outlineWide.value) {
      if (!options.outlineVisible.value) {
        options.setOutlineVisiblePreference(true);
      }
      return;
    }
    const focusInside = focusTarget ?? options.focusOutlineActiveHeading;
    if (outlineOverlayOpen.value) {
      void nextTick().then(() => {
        if (outlineOverlayOpen.value) {
          focusInside();
        }
      });
      return;
    }
    options.closeFind();
    outlineFocus.capture();
    outlineOverlayOpen.value = true;
    void nextTick().then(() => {
      if (!outlineOverlayOpen.value) {
        return;
      }
      const captured = outlineFocus.peek();
      if (captured !== null && !captured.isConnected) {
        outlineFocus.set(outlineToggleElement());
      }
      focusInside();
    });
  }

  function closeRightPanel() {
    cancelPendingOutlineFocusSettlement();
    if (options.outlineWide.value) {
      if (!options.outlineVisible.value) {
        return;
      }
      const panelElement = doc.querySelector<HTMLElement>(
        "[data-outline-panel]",
      );
      const focusWasInside = panelElement?.contains(doc.activeElement) ?? false;
      options.setOutlineVisiblePreference(false);
      if (focusWasInside) {
        void nextTick().then(() => outlineToggleElement()?.focus());
      }
      return;
    }
    if (outlineOverlayOpen.value) {
      closeOutlineOverlay(true);
    }
  }

  function handleOutlineNavigate() {
    cancelPendingOutlineFocusSettlement();
    outlineOverlayOpen.value = false;
    outlineFocus.clear();
  }

  function closeOutlineOverlayAfterPointer() {
    const origin = outlineFocus.take();
    if (!outlineOverlayOpen.value) {
      return;
    }
    cancelPendingOutlineFocusSettlement();
    outlineOverlayOpen.value = false;

    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    function cleanup() {
      doc.removeEventListener("mousedown", settleLater, true);
      doc.removeEventListener("pointerup", settleLater, true);
      doc.removeEventListener("pointercancel", settleLater, true);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (outlineFocusSettlement === cleanup) {
        outlineFocusSettlement = null;
      }
    }

    function finish() {
      if (finished) {
        return;
      }
      finished = true;
      cleanup();
      if (focusedControl(doc) !== null) {
        return;
      }
      if (origin?.isConnected) {
        origin.focus();
        return;
      }
      outlineToggleElement()?.focus();
    }

    function settleLater() {
      if (timer !== null || finished) {
        return;
      }
      timer = setTimeout(finish, 0);
    }

    outlineFocusSettlement = cleanup;
    doc.addEventListener("mousedown", settleLater, true);
    doc.addEventListener("pointerup", settleLater, true);
    doc.addEventListener("pointercancel", settleLater, true);
  }

  function handleOutlinePointerDown(event: PointerEvent) {
    if (!outlineOverlayOpen.value) {
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest("[data-outline-panel], [data-outline-toggle]")
    ) {
      return;
    }
    closeOutlineOverlayAfterPointer();
  }

  function openWorkspaceSearch() {
    if (
      !options.hasWorkspace.value ||
      isAnyModalBlocking({ includeRecoveryChecking: true })
    ) {
      return;
    }
    if (!searchOpen.value) {
      searchFocus.capture();
      searchOpen.value = true;
    }
    options.closeFormatToolbarMenus();
    showSidebarForSearch();
    void nextTick(() => options.focusSearchInput());
  }

  function closeWorkspaceSearch(
    closeOptions: { restoreFocus?: boolean } = {},
  ) {
    if (!searchOpen.value) return;
    const origin = searchFocus.take();
    searchOpen.value = false;
    if (closeOptions.restoreFocus === false) return;
    restoreElementOnNextTick(
      origin,
      {
        onlyIfUnfocused: true,
        beforeOrigin: () => {
          if (overlaySidebar.value) {
            options.focusSearchButton();
            return true;
          }
          return false;
        },
        fallback: () => {
          options.focusSearchButton();
          if (focusedControl(doc) === null) {
            doc.querySelector<HTMLElement>("[data-sidebar-toggle]")?.focus();
          }
        },
      },
      doc,
    );
  }

  const stopOverlayWatch = watch(overlaySidebar, (open) => {
    if (open) {
      overlaySidebarFocus.capture();
      focusOutlineToggleIfInside();
      closeOutlineOverlay(false);
    }
  });

  const stopSidebarShownWatch = watch(sidebarShown, () => {
    const removed = focusedControl(doc);
    void nextTick().then(() => {
      if (overlayDismissal !== null || options.isPaletteOpen.value) {
        return;
      }
      if (focusedControl(doc) !== null) {
        return;
      }
      focusAfterRemovedSidebarControl(removed, doc);
    });
  });

  const stopOutlineWideWatch = watch(options.outlineWide, () => {
    focusOutlineToggleIfInside();
    closeOutlineOverlay(false);
  });

  const stopMarkdownOpenWatch = watch(options.isMarkdownOpen, (enabled) => {
    if (!enabled) {
      focusOutlineToggleIfInside();
      closeOutlineOverlay(false);
    }
  });

  const stopSlashOpenWatch = watch(options.isSlashOpen, (open) => {
    if (open) {
      closePopovers({ linkImage: true, outline: true });
    }
  });

  const stopPaletteOpenWatch = watch(options.isPaletteOpen, (open, wasOpen) => {
    if (open || !wasOpen) {
      return;
    }
    paletteFocus.restoreOnNextTick({
      onlyIfUnfocused: true,
      skipOriginFocus: true,
      fallback: (origin) => {
        focusAfterRemovedSidebarControl(origin, doc);
      },
    });
  });

  function mount() {
    if (mounted) return;
    mounted = true;
    doc.addEventListener("pointerdown", handleOutlinePointerDown, true);
  }

  function dispose() {
    cancelPendingOutlineFocusSettlement();
    if (mounted) {
      mounted = false;
      doc.removeEventListener("pointerdown", handleOutlinePointerDown, true);
    }
    stopOverlayWatch();
    stopSidebarShownWatch();
    stopOutlineWideWatch();
    stopMarkdownOpenWatch();
    stopSlashOpenWatch();
    stopPaletteOpenWatch();
  }

  return {
    sidebarOpen,
    overlaySidebar,
    sidebarShown,
    showSidebarToggle,
    outlineOverlayOpen,
    searchOpen,
    dialog,
    paletteFocus,
    searchFocus,
    outlineFocus,
    linkImageFocus,
    overlaySidebarFocus,
    isAppModalOpen,
    isDocumentDialogOpen,
    isAnyModalBlocking,
    askDialog,
    resolveDialog,
    cancelOpenDialog,
    closePopovers,
    closePopoverMenus,
    closePalettePopovers,
    handleModeMenuWillOpen,
    handleFormatToolbarMenuWillOpen,
    handleFindOpened,
    toggleSidebar,
    closeOverlaySidebar,
    dismissOverlaySidebar,
    showSidebarForSearch,
    handleContentPointerDown,
    cancelPendingOutlineFocusSettlement,
    closeOutlineOverlay,
    closeOutlineOverlayAfterPointer,
    focusOutlineToggleIfInside,
    toggleOutline,
    openRightPanel,
    closeRightPanel,
    handleOutlineNavigate,
    handleOutlinePointerDown,
    openWorkspaceSearch,
    closeWorkspaceSearch,
    mount,
    dispose,
  };
}
