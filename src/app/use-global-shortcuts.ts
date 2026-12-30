import type { ComputedRef } from "vue";
import { matchCommand, matchesRetiredAppShortcut } from "../commands/keybinding";
import { commandRegistry } from "../commands/registry";
import { ESCAPE_HELP } from "../commands/shortcuts";
import type { CommandContext, CommandDefinition } from "../commands/types";
import { paletteModeForCommandId, type CommandPaletteMode } from "./command-palette";
import type { AppPlatform } from "./platform";

const SETTINGS_GLOBAL_COMMANDS = new Set(["tab.next", "tab.previous", "tab.close"]);
const isTextInput = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
const isShortcutRecording = (t: EventTarget | null, doc: Document): boolean =>
  (t instanceof HTMLElement && t.closest('[data-shortcut-recording="true"]') !== null) ||
  doc.querySelector('[data-shortcut-recording="true"]') !== null;

export interface LinkImageShortcutState { readonly preserveEditorFocus: boolean }
export type GlobalShortcutsController = ReturnType<typeof useGlobalShortcuts>;

export function useGlobalShortcuts(options: {
  platform: ComputedRef<AppPlatform>; commands?: readonly CommandDefinition[];
  isAppModalOpen: () => boolean; isDocumentDialogOpen: () => boolean; isPaletteOpen: () => boolean;
  isSlashOpen: () => boolean; isFindOpen: () => boolean; isOutlineOverlayOpen: () => boolean;
  isOverlaySidebarOpen: () => boolean; isSearchOpen: () => boolean; isSettingsActive: () => boolean;
  hasActiveExport: () => boolean;
  getLinkImageEditor: () => LinkImageShortcutState | null;
  getEditorDom: () => HTMLElement | null; getEditorContentDom: () => HTMLElement | null;
  commandContextAllows: (command: CommandDefinition) => boolean; getCommandContext: () => CommandContext;
  noteCompositionEndKey: (event: KeyboardEvent) => void;
  abortDocumentExport: () => void; closeLinkImageEditor: () => void; focusLinkImageFirstField: () => void;
  closeCommandPalette: () => void; switchPaletteMode: (mode: CommandPaletteMode) => void;
  closeFind: () => void; closeOutlineOverlay: () => void; dismissOverlaySidebar: () => void; closeWorkspaceSearch: () => void;
  windowTarget?: Pick<Window, "addEventListener" | "removeEventListener">; documentTarget?: Document;
}) {
  const win = options.windowTarget ?? window, doc = options.documentTarget ?? document;
  const registry = options.commands ?? commandRegistry;
  const handledAppEvents = new WeakSet<KeyboardEvent>(), slashEscapes = new WeakSet<KeyboardEvent>();
  let mounted = false;

  const isComposing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
  const insideLinkImage = (t: EventTarget | null): boolean =>
    t instanceof Node && doc.querySelector<HTMLElement>("[data-link-image-editor]")?.contains(t) === true;
  const editorOwnsFocus = (): boolean => {
    const contentDom = options.getEditorContentDom(), active = doc.activeElement;
    return contentDom !== null && (active === contentDom || contentDom.contains(active));
  };

  const noteSlashEscape = (e: KeyboardEvent) => {
    if (e.key === ESCAPE_HELP.eventKey && options.isSlashOpen() && !isComposing(e)) slashEscapes.add(e);
  };

  function handleLinkImageCapture(e: KeyboardEvent) {
    const linkImage = options.getLinkImageEditor();
    if (options.isDocumentDialogOpen() || !linkImage || isComposing(e) || options.isAppModalOpen() || options.isPaletteOpen()) return;
    if (e.key === ESCAPE_HELP.eventKey) {
      if (!insideLinkImage(e.target) && editorOwnsFocus()) { e.preventDefault(); e.stopPropagation(); options.closeLinkImageEditor(); }
    } else if (
      e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
      linkImage.preserveEditorFocus && !insideLinkImage(e.target) && editorOwnsFocus()
    ) { e.preventDefault(); e.stopPropagation(); options.focusLinkImageFirstField(); }
  }

  function runAppShortcutEvent(event: KeyboardEvent): boolean {
    if (handledAppEvents.has(event)) return true;
    if (event.defaultPrevented) return false;
    const command = matchCommand(event, options.platform.value, registry, "app");
    if (command === null) {
      const inEditor = event.target instanceof Node && options.getEditorDom()?.contains(event.target) === true;
      const inTree = event.target instanceof HTMLElement && event.target.closest('[role="tree"]') !== null;
      if ((inEditor && matchCommand(event, options.platform.value, registry, "editor")) || (inTree && matchCommand(event, options.platform.value, registry, "file-tree"))) {
        return false;
      }
      if (matchesRetiredAppShortcut(event, options.platform.value, registry)) { event.preventDefault(); return true; }
      return false;
    }
    const settingsOwns = options.isSettingsActive() && event.target instanceof HTMLElement &&
      event.target.closest("[data-settings-view]") !== null && SETTINGS_GLOBAL_COMMANDS.has(command.id);
    if (isTextInput(event.target) && !settingsOwns) return false;
    handledAppEvents.add(event);
    if (!options.commandContextAllows(command) || command.run(options.getCommandContext())) event.preventDefault();
    return true;
  }

  function handleGlobalKeydown(event: KeyboardEvent) {
    const handledBySlash = slashEscapes.delete(event);
    if (isShortcutRecording(event.target, doc) || options.isDocumentDialogOpen()) return;
    options.noteCompositionEndKey(event);
    if (isComposing(event) || options.isAppModalOpen()) return;
    if (options.isPaletteOpen()) {
      if (event.key === ESCAPE_HELP.eventKey) { event.preventDefault(); options.closeCommandPalette(); return; }
      const nextMode = paletteModeForCommandId(matchCommand(event, options.platform.value, registry, "app")?.id);
      if (nextMode !== null) { event.preventDefault(); options.switchPaletteMode(nextMode); }
      return;
    }
    if (event.key === ESCAPE_HELP.eventKey) {
      if (handledBySlash) return;
      if (options.isFindOpen()) {
        if (!isTextInput(event.target) || (event.target instanceof HTMLElement && event.target.matches("[data-search-panel] [data-search-input]"))) {
          event.preventDefault(); options.closeFind();
        }
      } else if (options.hasActiveExport()) { options.abortDocumentExport(); event.preventDefault(); }
      else if (options.isOutlineOverlayOpen()) { event.preventDefault(); options.closeOutlineOverlay(); }
      else if (options.isOverlaySidebarOpen()) { event.preventDefault(); options.dismissOverlaySidebar(); }
      else if (options.isSearchOpen()) { event.preventDefault(); options.closeWorkspaceSearch(); }
      return;
    }
    runAppShortcutEvent(event);
  }

  function handleAppShortcutCapture(event: KeyboardEvent) {
    if (isShortcutRecording(event.target, doc)) return;
    if (options.isDocumentDialogOpen()) {
      if (matchCommand(event, options.platform.value, registry, "app")) event.preventDefault();
    } else if (event.key !== ESCAPE_HELP.eventKey && !isComposing(event) && !options.isAppModalOpen() && !options.isPaletteOpen()) {
      runAppShortcutEvent(event);
    }
  }

  const listeners: readonly [(e: KeyboardEvent) => void, boolean][] = [
    [noteSlashEscape, true], [handleLinkImageCapture, true], [handleGlobalKeydown, false], [handleAppShortcutCapture, true],
  ];

  return {
    mount() { if (!mounted) { mounted = true; for (const [fn, cap] of listeners) win.addEventListener("keydown", fn as EventListener, cap); } },
    dispose() { if (mounted) { mounted = false; for (const [fn, cap] of listeners) win.removeEventListener("keydown", fn as EventListener, cap); } },
  };
}
