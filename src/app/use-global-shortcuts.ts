import type { ComputedRef } from "vue";

import { matchCommand, matchesRetiredAppShortcut } from "../commands/keybinding";
import { commandRegistry } from "../commands/registry";
import { ESCAPE_HELP } from "../commands/shortcuts";
import type { CommandContext, CommandDefinition } from "../commands/types";
import type { CommandPaletteMode } from "./command-palette";
import type { AppPlatform } from "./platform";

// The Settings page uses native controls, so their text-editing ownership must
// stay intact. Only tab navigation and closing are global even from those
// controls; every other command still yields to the focused input.
export const SETTINGS_GLOBAL_COMMANDS = new Set([
  "tab.next",
  "tab.previous",
  "tab.close",
]);

export function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/**
 * The workspace search field has no Escape handler of its own. It therefore
 * participates in the app-level overlay order even while the find panel is
 * open; other fields, such as the file-tree name editor, consume Escape before
 * it reaches the window listener.
 */
export function isWorkspaceSearchInput(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.matches("[data-search-panel] [data-search-input]")
  );
}

export function isShortcutRecordingTarget(
  target: EventTarget | null,
  doc: Document = document,
): boolean {
  if (
    target instanceof HTMLElement &&
    target.closest('[data-shortcut-recording="true"]') !== null
  ) {
    return true;
  }
  return doc.querySelector('[data-shortcut-recording="true"]') !== null;
}

export interface LinkImageShortcutState {
  readonly preserveEditorFocus: boolean;
}

export interface GlobalShortcutsOptions {
  platform: ComputedRef<AppPlatform>;
  commands?: readonly CommandDefinition[];
  isAppModalOpen: () => boolean;
  isDocumentDialogOpen: () => boolean;
  isPaletteOpen: () => boolean;
  isSlashOpen: () => boolean;
  isFindOpen: () => boolean;
  isOutlineOverlayOpen: () => boolean;
  isOverlaySidebarOpen: () => boolean;
  isSearchOpen: () => boolean;
  isSettingsActive: () => boolean;
  hasActiveExport: () => boolean;
  getLinkImageEditor: () => LinkImageShortcutState | null;
  getEditorDom: () => HTMLElement | null;
  getEditorContentDom: () => HTMLElement | null;
  commandContextAllows: (command: CommandDefinition) => boolean;
  getCommandContext: () => CommandContext;
  noteCompositionEndKey: (event: KeyboardEvent) => void;
  abortDocumentExport: () => void;
  closeLinkImageEditor: () => void;
  focusLinkImageFirstField: () => void;
  closeCommandPalette: () => void;
  switchPaletteMode: (mode: CommandPaletteMode) => void;
  closeFind: () => void;
  closeOutlineOverlay: () => void;
  dismissOverlaySidebar: () => void;
  closeWorkspaceSearch: () => void;
  windowTarget?: Pick<Window, "addEventListener" | "removeEventListener">;
  documentTarget?: Document;
}

export interface GlobalShortcutsController {
  mount: () => void;
  dispose: () => void;
}

/**
 * Registers the four window `keydown` listeners in their required phase and
 * priority order:
 * 1. `noteSlashEscape` (capture) — records whether slash menu owned Escape
 * 2. `handleLinkImageCapture` (capture) — Esc/Tab handoff for immersive link/image popup
 * 3. `handleGlobalKeydown` (bubble) — export cancel, IME key probe, palette & Escape cascade
 * 4. `handleAppShortcutCapture` (capture) — registry app commands ahead of CodeMirror
 */
export function useGlobalShortcuts(
  options: GlobalShortcutsOptions,
): GlobalShortcutsController {
  const win = options.windowTarget ?? window;
  const doc = options.documentTarget ?? document;
  const registry = options.commands ?? commandRegistry;

  const handledAppShortcutEvents = new WeakSet<KeyboardEvent>();
  let slashHandledEscape = false;
  let mounted = false;

  function settingsControlOwnsGlobalShortcut(
    target: EventTarget | null,
    commandId: string,
  ): boolean {
    return (
      options.isSettingsActive() &&
      target instanceof HTMLElement &&
      target.closest("[data-settings-view]") !== null &&
      SETTINGS_GLOBAL_COMMANDS.has(commandId)
    );
  }

  function paletteModeForShortcut(
    event: KeyboardEvent,
  ): CommandPaletteMode | null {
    const command = matchCommand(event, options.platform.value, registry, "app");
    switch (command?.id) {
      case "nav.quick-open":
        return "file";
      case "nav.command-palette":
        return "command";
      case "nav.goto-heading":
        return "heading";
      default:
        return null;
    }
  }

  function linkImageEditorElement(): HTMLElement | null {
    return doc.querySelector<HTMLElement>("[data-link-image-editor]");
  }

  function targetInsideLinkImageEditor(target: EventTarget | null): boolean {
    return (
      target instanceof Node &&
      linkImageEditorElement()?.contains(target) === true
    );
  }

  function editorOwnsKeyboardFocus(): boolean {
    const contentDom = options.getEditorContentDom();
    if (contentDom === null) return false;
    const active = doc.activeElement;
    return active === contentDom || contentDom.contains(active);
  }

  /**
   * Slash-menu Escape is handled inside CodeMirror before the window listener
   * runs and already changes `slashState`. Remember that it owned the key so the
   * same Escape does not also close the find panel or the overlay sidebar.
   */
  function noteSlashEscape(event: KeyboardEvent) {
    if (event.key !== ESCAPE_HELP.eventKey) return;
    slashHandledEscape =
      options.isSlashOpen() && !event.isComposing && event.keyCode !== 229;
  }

  /**
   * A plain click in immersive mode leaves focus in the document. Escape closes
   * the dialog from there, and Tab moves into its first field before CodeMirror
   * or the browser can move focus elsewhere.
   */
  function handleLinkImageCapture(event: KeyboardEvent) {
    const linkImage = options.getLinkImageEditor();
    if (
      options.isDocumentDialogOpen() ||
      linkImage === null ||
      event.isComposing ||
      event.keyCode === 229 ||
      options.isAppModalOpen() ||
      options.isPaletteOpen()
    ) {
      return;
    }
    if (event.key === ESCAPE_HELP.eventKey) {
      if (
        targetInsideLinkImageEditor(event.target) ||
        !editorOwnsKeyboardFocus()
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      options.closeLinkImageEditor();
      return;
    }
    if (
      event.key !== "Tab" ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      !linkImage.preserveEditorFocus ||
      targetInsideLinkImageEditor(event.target)
    ) {
      return;
    }
    if (!editorOwnsKeyboardFocus()) return;
    event.preventDefault();
    event.stopPropagation();
    options.focusLinkImageFirstField();
  }

  /**
   * Runs one application shortcut, swallowing it even when its runtime
   * requirements are not met so WebView and system defaults do not act on it.
   */
  function runAppShortcutEvent(event: KeyboardEvent): boolean {
    if (handledAppShortcutEvents.has(event)) {
      return true;
    }
    if (event.defaultPrevented) {
      return false;
    }
    const command = matchCommand(event, options.platform.value, registry, "app");
    if (command === null) {
      const editorDom = options.getEditorDom();
      const editorTarget =
        event.target instanceof Node &&
        editorDom !== null &&
        editorDom.contains(event.target);
      const treeTarget =
        event.target instanceof HTMLElement &&
        event.target.closest('[role="tree"]');
      if (
        (editorTarget &&
          matchCommand(event, options.platform.value, registry, "editor")) ||
        (treeTarget &&
          matchCommand(event, options.platform.value, registry, "file-tree"))
      ) {
        return false;
      }
      if (matchesRetiredAppShortcut(event, options.platform.value, registry)) {
        event.preventDefault();
        return true;
      }
      return false;
    }
    if (
      isTextInput(event.target) &&
      !settingsControlOwnsGlobalShortcut(event.target, command.id)
    ) {
      return false;
    }
    handledAppShortcutEvents.add(event);
    if (!options.commandContextAllows(command)) {
      event.preventDefault();
      return true;
    }
    const handled = command.run(options.getCommandContext());
    if (handled) {
      event.preventDefault();
    }
    return true;
  }

  function handleGlobalKeydown(event: KeyboardEvent) {
    if (isShortcutRecordingTarget(event.target, doc)) {
      return;
    }
    if (
      event.key === "Escape" &&
      !event.isComposing &&
      options.hasActiveExport()
    ) {
      options.abortDocumentExport();
      event.preventDefault();
      return;
    }
    if (options.isDocumentDialogOpen()) return;
    options.noteCompositionEndKey(event);
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    if (options.isAppModalOpen()) {
      return;
    }
    if (options.isPaletteOpen()) {
      if (event.key === ESCAPE_HELP.eventKey) {
        event.preventDefault();
        options.closeCommandPalette();
        return;
      }
      const nextMode = paletteModeForShortcut(event);
      if (nextMode !== null) {
        event.preventDefault();
        options.switchPaletteMode(nextMode);
      }
      return;
    }
    if (event.key === ESCAPE_HELP.eventKey) {
      const handledBySlash = slashHandledEscape;
      slashHandledEscape = false;
      if (handledBySlash) {
        return;
      }
      if (options.isFindOpen()) {
        // Another text field, such as a rename box, owns its own Escape. The
        // find panel stops propagation itself and does not reach this branch;
        // the workspace search field deliberately yields to this order.
        if (
          isTextInput(event.target) &&
          !isWorkspaceSearchInput(event.target)
        ) {
          return;
        }
        event.preventDefault();
        options.closeFind();
        return;
      }
      if (options.isOutlineOverlayOpen()) {
        event.preventDefault();
        options.closeOutlineOverlay();
        return;
      }
      if (options.isOverlaySidebarOpen()) {
        event.preventDefault();
        options.dismissOverlaySidebar();
      } else if (options.isSearchOpen()) {
        event.preventDefault();
        options.closeWorkspaceSearch();
      }
      return;
    }
    runAppShortcutEvent(event);
  }

  /**
   * Application shortcuts run in the capture phase so a registered binding such
   * as Windows Ctrl+Shift+L wins over CodeMirror's editor keymap instead of
   * selecting the same word first. Escape and panel keys stay in the bubble
   * handler, where their overlay order is decided.
   */
  function handleAppShortcutCapture(event: KeyboardEvent) {
    if (isShortcutRecordingTarget(event.target, doc)) {
      return;
    }
    if (options.isDocumentDialogOpen()) {
      if (matchCommand(event, options.platform.value, registry, "app")) {
        event.preventDefault();
      }
      return;
    }
    if (event.key === ESCAPE_HELP.eventKey) {
      return;
    }
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    if (options.isAppModalOpen() || options.isPaletteOpen()) {
      return;
    }
    runAppShortcutEvent(event);
  }

  function mount() {
    if (mounted) return;
    mounted = true;
    win.addEventListener("keydown", noteSlashEscape, true);
    win.addEventListener("keydown", handleLinkImageCapture, true);
    win.addEventListener("keydown", handleGlobalKeydown);
    win.addEventListener("keydown", handleAppShortcutCapture, true);
  }

  function dispose() {
    if (!mounted) return;
    mounted = false;
    slashHandledEscape = false;
    win.removeEventListener("keydown", noteSlashEscape, true);
    win.removeEventListener("keydown", handleLinkImageCapture, true);
    win.removeEventListener("keydown", handleGlobalKeydown);
    win.removeEventListener("keydown", handleAppShortcutCapture, true);
  }

  return {
    mount,
    dispose,
  };
}
