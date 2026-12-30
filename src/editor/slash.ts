import { isolateHistory } from "@codemirror/commands";
import { Compartment, Prec, StateEffect, Transaction, type ChangeSet } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";

import type { AppPlatform } from "../app/platform";
import { formatCommandShortcut, slashCommands as registeredSlashCommands } from "../commands/registry";
import { filterCommands, loadPinyinMatcher, readRecentCommandIds, rememberRecentCommandId, type CommandStorage, type PinyinMatcher } from "../commands/search";
import type { CommandDefinition, CommandTarget } from "../commands/types";
import { placePopover, type PopoverPlacement } from "./link-editor";
import { inExcludedContext } from "./markdown-context";

export const SLASH_MENU_WIDTH = 260;
const SLASH_MENU_MAX_ITEMS = 8;

type SlashTrigger = "/" | "、";
interface SlashAnchor { left: number; top: number; bottom: number }
interface SlashMenuItem { id: string; label: string; glyph: string; shortcut: string | null }

export interface SlashMenuState {
  trigger: SlashTrigger;
  query: string;
  anchor: SlashAnchor;
  readAnchor?: () => SlashAnchor;
  subscribe?: (listener: () => void) => () => void;
  items: readonly SlashMenuItem[];
  selectedIndex: number;
  loading: boolean;
}

export type SlashMenuSnapshot = SlashMenuState | null;
export type SlashMenuPlacement = PopoverPlacement;

interface SlashMenuOptions {
  view: EditorView;
  commands?: readonly CommandDefinition[] | (() => readonly CommandDefinition[]);
  platform: AppPlatform;
  onChange: (state: SlashMenuSnapshot) => void;
  enabled?: () => boolean;
  onOpen?: () => void;
  onClose?: () => void;
  loadPinyin?: () => Promise<PinyinMatcher>;
  storage?: CommandStorage | null;
}

export interface SlashMenuController {
  execute(index?: number): void;
  highlight(index: number): void;
  refreshCommands(): void;
  setCommandLoading(loading: boolean): void;
  close(): void;
  destroy(): void;
}

export const placeSlashMenu = (
  anchor: SlashAnchor,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): SlashMenuPlacement => placePopover(anchor, menu, { left: 0, top: 0, right: viewport.width, bottom: viewport.height }, { margin, gap: 4 });

export function createSlashMenu(options: SlashMenuOptions): SlashMenuController {
  const { view, platform, onChange, storage } = options;
  const cmdOpt = options.commands;
  const readCommands = typeof cmdOpt === "function" ? cmdOpt : () => cmdOpt ?? registeredSlashCommands();
  const loadPinyin = options.loadPinyin ?? loadPinyinMatcher;
  const compartment = new Compartment();

  let open = false, triggerPosition = -1, queryEnd = -1, selectedIndex = 0;
  let triggerCharacter: SlashTrigger = "/", query = "";
  let matches: readonly CommandDefinition[] = [], items: readonly SlashMenuItem[] = [];
  let pinyinMatcher: PinyinMatcher | null = null, pinyinLoading = false;
  let recentIds = readRecentCommandIds(storage);
  let destroyed = false, commandsLoading = false, imeKeyPending = false;
  let imeKeyTimer: ReturnType<typeof setTimeout> | null = null;
  const geometryListeners = new Set<() => void>();
  let hostObserver: ResizeObserver | null = null;

  const notifyGeometry = () => { if (open && !destroyed) for (const fn of geometryListeners) fn(); };
  const subscribe = (fn: () => void) => { geometryListeners.add(fn); return () => geometryListeners.delete(fn); };
  if (typeof ResizeObserver !== "undefined") {
    hostObserver = new ResizeObserver(notifyGeometry);
    hostObserver.observe(view.dom);
  }

  const anchorAtCursor = (): SlashAnchor => {
    const coords = view.coordsAtPos(view.state.selection.main.head);
    if (coords) return { left: coords.left, top: coords.top, bottom: coords.bottom };
    const r = view.dom.getBoundingClientRect();
    return { left: r.left, top: r.bottom, bottom: r.bottom };
  };

  const emit = () => {
    if (!open) { onChange(null); return; }
    const currentAnchor = anchorAtCursor();
    onChange({
      trigger: triggerCharacter, query, anchor: currentAnchor,
      readAnchor: () => (open && !destroyed ? anchorAtCursor() : currentAnchor),
      subscribe, items, selectedIndex, loading: commandsLoading,
    });
  };

  const resetState = () => {
    open = false; triggerPosition = queryEnd = -1; triggerCharacter = "/";
    query = ""; selectedIndex = 0; matches = []; items = [];
  };

  const close = () => {
    if (!open) return;
    resetState();
    onChange(null);
    options.onClose?.();
  };

  const composing = () => imeKeyPending || view.compositionStarted || view.composing;

  const refresh = () => {
    if (!open || destroyed || composing()) return;
    matches = filterCommands(readCommands(), query, { matcher: pinyinMatcher, recentIds }).slice(0, SLASH_MENU_MAX_ITEMS);
    items = matches.map((cmd) => ({
      id: cmd.id, label: cmd.label, glyph: cmd.glyph ?? cmd.label.slice(0, 2), shortcut: formatCommandShortcut(cmd, platform),
    }));
    if (!matches.length && !(query !== "" && pinyinMatcher === null && pinyinLoading) && !commandsLoading) { close(); return; }
    if (selectedIndex >= items.length) selectedIndex = Math.max(0, items.length - 1);
    emit();
  };

  const openAt = (position: number, character: SlashTrigger) => {
    if (destroyed || view.state.readOnly) return;
    open = true; triggerPosition = position; queryEnd = position + 1;
    triggerCharacter = character; query = ""; selectedIndex = 0; matches = []; items = [];
    refresh();
    if (!open) return;
    options.onOpen?.();
    if (!pinyinMatcher && !pinyinLoading) {
      pinyinLoading = true;
      void loadPinyin()
        .then((m) => { pinyinMatcher = m; })
        .catch(() => {})
        .finally(() => { pinyinLoading = false; if (open) refresh(); });
    }
  };

  const maybeOpen = (update: ViewUpdate) => {
    if (
      update.state.readOnly || view.state.readOnly || (options.enabled && !options.enabled()) ||
      !update.transactions.some((tr) => tr.isUserEvent("input.type"))
    ) {
      return;
    }
    let changes = 0;
    let candidate: { position: number; character: SlashTrigger } | null = null;
    update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      changes++;
      const t = fromA === toA && toB - fromB === 1 ? inserted.toString() : "";
      if (t === "/" || t === "、") candidate = { position: fromA, character: t };
    });
    if (changes !== 1 || !candidate) return;
    const { position, character } = candidate as { position: number; character: SlashTrigger };
    const state = update.startState;
    if ((position === state.doc.lineAt(position).from || (position > 0 && state.sliceDoc(position - 1, position) === " ")) && !inExcludedContext(state, position)) {
      openAt(position, character);
    }
  };

  const syncFromView = (update?: ViewUpdate) => {
    if (!open) return;
    if (view.state.readOnly) { close(); return; }
    const { state } = view;
    const range = state.selection.main, head = range.head;
    if (
      !range.empty || (update && !update.docChanged && head !== queryEnd) || triggerPosition < 0 ||
      head <= triggerPosition || state.sliceDoc(triggerPosition, triggerPosition + 1) !== triggerCharacter ||
      state.doc.lineAt(head).number !== state.doc.lineAt(triggerPosition).number
    ) {
      if (!composing()) close();
      return;
    }
    const nextQuery = state.sliceDoc(triggerPosition + 1, head);
    if (/\s/.test(nextQuery)) { if (!composing()) close(); return; }
    if (nextQuery !== query) { query = nextQuery; selectedIndex = 0; }
    queryEnd = head;
    refresh();
  };

  function execute(index = selectedIndex) {
    if (!open || destroyed || composing()) return;
    const { state } = view;
    const range = state.selection.main;
    if (
      state.readOnly || !range.empty || range.head <= triggerPosition || range.head !== queryEnd ||
      state.sliceDoc(triggerPosition, triggerPosition + 1) !== triggerCharacter
    ) {
      close();
      return;
    }
    const command = matches[index];
    if (!command) return;

    const from = triggerPosition;
    const deletion = state.update({ changes: { from, to: queryEnd, insert: "" }, selection: { anchor: from } });
    let targetState = deletion.state;
    let capturedChanges: ChangeSet | null = null;
    const effects: StateEffect<unknown>[] = [];
    const target: CommandTarget = {
      get state() { return targetState; },
      dispatch(...specs) {
        for (const spec of specs) {
          const tr = targetState.update(spec);
          if (!tr.changes.empty) capturedChanges = capturedChanges ? capturedChanges.compose(tr.changes) : tr.changes;
          effects.push(...tr.effects);
          targetState = tr.state;
        }
      },
    };
    command.run({ view: target, platform });
    close();
    view.dispatch({
      changes: capturedChanges ? deletion.changes.compose(capturedChanges) : deletion.changes,
      selection: targetState.selection,
      ...(effects.length ? { effects } : {}),
      userEvent: "input.format",
      annotations: isolateHistory.of("full"),
    });
    recentIds = rememberRecentCommandId(command.id, storage);
    view.focus();
  }

  const clearImeTimer = () => {
    if (imeKeyTimer !== null) clearTimeout(imeKeyTimer);
    imeKeyTimer = null;
    imeKeyPending = false;
  };

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.state.readOnly) { if (open) close(); return; }
    if (update.docChanged) {
      if (!open) { maybeOpen(update); return; }
      triggerPosition = update.changes.mapPos(triggerPosition, -1);
      queryEnd = update.changes.mapPos(queryEnd, 1);
      if (!composing() && update.transactions.some((tr) => {
        const ev = tr.annotation(Transaction.userEvent);
        return !ev || ev.startsWith("undo") || ev.startsWith("redo");
      })) {
        close();
        return;
      }
      syncFromView(update);
    } else if (update.selectionSet) syncFromView(update);
    else if (open && (update.geometryChanged || update.viewportChanged)) notifyGeometry();
  });

  const menuKeys = Prec.highest(
    EditorView.domEventHandlers({
      keydown(event) {
        if (!open) return false;
        if (view.state.readOnly) { close(); return false; }
        if (event.keyCode === 229) {
          imeKeyPending = true;
          if (imeKeyTimer !== null) clearTimeout(imeKeyTimer);
          imeKeyTimer = setTimeout(() => { imeKeyTimer = null; imeKeyPending = false; if (open) syncFromView(); }, 0);
          return false;
        }
        if (event.isComposing || composing()) return false;
        if (event.key === "Escape") { close(); return true; }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (items.length) {
            selectedIndex = (selectedIndex + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            emit();
          }
          return true;
        }
        if (event.key === "Enter") {
          if (items.length) { execute(selectedIndex); return true; }
          close();
        }
        return false;
      },
    }),
  );

  view.dispatch({ effects: StateEffect.appendConfig.of(compartment.of([updateListener, menuKeys])) });

  const compositionEnd = () => { clearImeTimer(); queueMicrotask(() => { if (open) syncFromView(); }); };
  const blur = () => { if (open) close(); };
  view.contentDOM.addEventListener("compositionend", compositionEnd);
  view.contentDOM.addEventListener("blur", blur);

  return {
    execute,
    highlight(index) { if (open && items.length) { selectedIndex = Math.min(Math.max(index, 0), items.length - 1); emit(); } },
    refreshCommands() { if (open && !destroyed && !composing()) refresh(); },
    setCommandLoading(loading) {
      if (commandsLoading !== loading) { commandsLoading = loading; if (open && !destroyed && !composing()) refresh(); }
    },
    close,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (open) close();
      resetState();
      clearImeTimer();
      hostObserver?.disconnect();
      hostObserver = null;
      geometryListeners.clear();
      view.contentDOM.removeEventListener("compositionend", compositionEnd);
      view.contentDOM.removeEventListener("blur", blur);
      view.dispatch({ effects: compartment.reconfigure([]) });
    },
  };
}
