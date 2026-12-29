import { isolateHistory } from "@codemirror/commands";
import {
  Compartment,
  Prec,
  StateEffect,
  Transaction,
  type ChangeSet,
} from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";

import type { AppPlatform } from "../app/platform";
import {
  formatCommandShortcut,
  slashCommands as registeredSlashCommands,
} from "../commands/registry";
import {
  filterCommands,
  loadPinyinMatcher,
  readRecentCommandIds,
  rememberRecentCommandId,
  type CommandStorage,
  type PinyinMatcher,
} from "../commands/search";
import type {
  CommandDefinition,
  CommandTarget,
} from "../commands/types";
import { placePopover, type PopoverPlacement } from "./link-editor";
import { inExcludedContext } from "./markdown-context";

export const SLASH_MENU_WIDTH = 260;
const SLASH_MENU_MAX_ITEMS = 8;
const SLASH_MENU_MARGIN = 8;
const SLASH_MENU_GAP = 4;

type SlashTrigger = "/" | "、";

export interface SlashAnchor {
  left: number;
  top: number;
  bottom: number;
}

interface SlashMenuItem {
  id: string;
  label: string;
  glyph: string;
  shortcut: string | null;
}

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

interface SlashMenuOptions {
  view: EditorView;
  commands?:
    | readonly CommandDefinition[]
    | (() => readonly CommandDefinition[]);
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

export type SlashMenuPlacement = PopoverPlacement;

interface Size {
  width: number;
  height: number;
}

export function placeSlashMenu(
  anchor: SlashAnchor,
  menu: Size,
  viewport: Size,
  margin = SLASH_MENU_MARGIN,
): SlashMenuPlacement {
  return placePopover(
    anchor,
    menu,
    { left: 0, top: 0, right: viewport.width, bottom: viewport.height },
    { margin, gap: SLASH_MENU_GAP },
  );
}

function isTriggerCharacter(text: string): text is SlashTrigger {
  return text === "/" || text === "、";
}

export function createSlashMenu(options: SlashMenuOptions): SlashMenuController {
  const { view, platform, onChange, storage } = options;
  const commandOption = options.commands;
  const readCommands: () => readonly CommandDefinition[] =
    typeof commandOption === "function"
      ? commandOption
      : () => commandOption ?? registeredSlashCommands();
  const loadPinyin = options.loadPinyin ?? loadPinyinMatcher;
  const compartment = new Compartment();

  let open = false;
  let triggerPosition = -1;
  let queryEnd = -1;
  let triggerCharacter: SlashTrigger = "/";
  let query = "";
  let selectedIndex = 0;
  let matches: readonly CommandDefinition[] = [];
  let items: readonly SlashMenuItem[] = [];
  let pinyinMatcher: PinyinMatcher | null = null;
  let pinyinLoading = false;
  let recentIds = readRecentCommandIds(storage);
  let destroyed = false;
  let commandsLoading = false;
  let imeKeyPending = false;
  let imeKeyTimer: ReturnType<typeof setTimeout> | null = null;
  const geometryListeners = new Set<() => void>();
  let hostObserver: ResizeObserver | null = null;

  function notifyGeometry() {
    if (!open || destroyed) return;
    for (const listener of geometryListeners) listener();
  }

  function subscribe(listener: () => void): () => void {
    geometryListeners.add(listener);
    return () => {
      geometryListeners.delete(listener);
    };
  }

  if (typeof ResizeObserver !== "undefined") {
    hostObserver = new ResizeObserver(notifyGeometry);
    hostObserver.observe(view.dom);
  }

  function anchorAtCursor(): SlashAnchor {
    const position = view.state.selection.main.head;
    const coords = view.coordsAtPos(position);
    if (coords) {
      return { left: coords.left, top: coords.top, bottom: coords.bottom };
    }
    const fallback = view.dom.getBoundingClientRect();
    return { left: fallback.left, top: fallback.bottom, bottom: fallback.bottom };
  }

  function snapshot(): SlashMenuState | null {
    if (!open) return null;
    const currentAnchor = anchorAtCursor();
    return {
      trigger: triggerCharacter,
      query,
      anchor: currentAnchor,
      readAnchor: () => (open && !destroyed ? anchorAtCursor() : currentAnchor),
      subscribe,
      items,
      selectedIndex,
      loading: commandsLoading,
    };
  }

  function emit() {
    onChange(snapshot());
  }

  function clearMenuState() {
    open = false;
    triggerPosition = -1;
    queryEnd = -1;
    triggerCharacter = "/";
    query = "";
    selectedIndex = 0;
    matches = [];
    items = [];
  }

  function close() {
    if (!open) return;
    clearMenuState();
    onChange(null);
    options.onClose?.();
  }

  function composing(): boolean {
    return imeKeyPending || view.compositionStarted || view.composing;
  }

  function refresh() {
    if (!open || destroyed || composing()) return;
    const filtered = filterCommands(readCommands(), query, {
      matcher: pinyinMatcher,
      recentIds,
    });
    matches = filtered.slice(0, SLASH_MENU_MAX_ITEMS);
    items = matches.map((command) => ({
      id: command.id,
      label: command.label,
      glyph: command.glyph ?? command.label.slice(0, 2),
      shortcut: formatCommandShortcut(command, platform),
    }));

    if (matches.length === 0) {
      const waitingForPinyin =
        query !== "" && pinyinMatcher === null && pinyinLoading;
      if (!waitingForPinyin && !commandsLoading) {
        close();
        return;
      }
    }

    if (selectedIndex >= items.length) {
      selectedIndex = Math.max(0, items.length - 1);
    }
    emit();
  }

  function openAt(position: number, character: SlashTrigger) {
    if (destroyed || view.state.readOnly) return;
    open = true;
    triggerPosition = position;
    queryEnd = position + 1;
    triggerCharacter = character;
    query = "";
    selectedIndex = 0;
    matches = [];
    items = [];
    refresh();
    if (!open) return;
    options.onOpen?.();
    if (!pinyinMatcher && !pinyinLoading) {
      pinyinLoading = true;
      void loadPinyin()
        .then((matcher) => {
          pinyinMatcher = matcher;
        })
        .catch(() => {})
        .finally(() => {
          pinyinLoading = false;
          if (open) refresh();
        });
    }
  }

  function maybeOpen(update: ViewUpdate) {
    if (
      update.state.readOnly ||
      view.state.readOnly ||
      (options.enabled !== undefined && !options.enabled())
    ) {
      return;
    }
    if (!update.transactions.some((tr) => tr.isUserEvent("input.type"))) {
      return;
    }
    let changes = 0;
    const candidates: { position: number; character: SlashTrigger }[] = [];
    update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      changes++;
      if (fromA !== toA || toB - fromB !== 1) return;
      const text = inserted.toString();
      if (isTriggerCharacter(text)) {
        candidates.push({ position: fromA, character: text });
      }
    });
    const candidate = candidates[0];
    if (changes !== 1 || !candidate) return;

    const state = update.startState;
    const line = state.doc.lineAt(candidate.position);
    const previous =
      candidate.position > 0
        ? state.sliceDoc(candidate.position - 1, candidate.position)
        : "";
    if (candidate.position !== line.from && previous !== " ") return;
    if (inExcludedContext(state, candidate.position)) return;
    openAt(candidate.position, candidate.character);
  }

  function syncFromView(update?: ViewUpdate) {
    if (!open) return;
    if (view.state.readOnly) {
      close();
      return;
    }
    const state = view.state;
    const range = state.selection.main;
    if (!range.empty) {
      if (composing()) return;
      close();
      return;
    }
    const head = range.head;
    if (update && !update.docChanged && head !== queryEnd) {
      if (composing()) return;
      close();
      return;
    }
    const offTrigger =
      triggerPosition < 0 ||
      head <= triggerPosition ||
      state.sliceDoc(triggerPosition, triggerPosition + 1) !==
        triggerCharacter ||
      state.doc.lineAt(head).number !==
        state.doc.lineAt(triggerPosition).number;
    if (offTrigger) {
      if (composing()) return;
      close();
      return;
    }
    const nextQuery = state.sliceDoc(triggerPosition + 1, head);
    if (/\s/.test(nextQuery)) {
      if (composing()) return;
      close();
      return;
    }
    if (nextQuery !== query) {
      query = nextQuery;
      selectedIndex = 0;
    }
    queryEnd = head;
    refresh();
  }

  function execute(index = selectedIndex) {
    if (!open || destroyed || composing()) return;
    if (view.state.readOnly) {
      close();
      return;
    }
    const command = matches[index];
    if (!command) return;
    const state = view.state;
    const range = state.selection.main;
    if (
      !range.empty ||
      range.head <= triggerPosition ||
      range.head !== queryEnd
    ) {
      close();
      return;
    }
    if (
      state.sliceDoc(triggerPosition, triggerPosition + 1) !== triggerCharacter
    ) {
      close();
      return;
    }

    const from = triggerPosition;
    const deletion = state.update({
      changes: { from, to: queryEnd, insert: "" },
      selection: { anchor: from },
    });
    let targetState = deletion.state;
    const capture = {
      changes: null as ChangeSet | null,
      effects: [] as StateEffect<unknown>[],
    };
    const target: CommandTarget = {
      get state() {
        return targetState;
      },
      dispatch(...specs) {
        for (const spec of specs) {
          const transaction = targetState.update(spec);
          if (!transaction.changes.empty) {
            capture.changes = capture.changes
              ? capture.changes.compose(transaction.changes)
              : transaction.changes;
          }
          capture.effects.push(...transaction.effects);
          targetState = transaction.state;
        }
      },
    };

    command.run({ view: target, platform });
    close();

    const changes = capture.changes
      ? deletion.changes.compose(capture.changes)
      : deletion.changes;
    view.dispatch({
      changes,
      selection: targetState.selection,
      ...(capture.effects.length > 0 ? { effects: capture.effects } : {}),
      userEvent: "input.format",
      annotations: isolateHistory.of("full"),
    });
    recentIds = rememberRecentCommandId(command.id, storage);
    view.focus();
  }

  function handleMenuKey(
    key: "Escape" | "ArrowUp" | "ArrowDown" | "Enter",
  ): boolean {
    if (!open) return false;
    if (composing()) return false;
    if (key === "Escape") {
      close();
      return true;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (items.length > 0) {
        const direction = key === "ArrowDown" ? 1 : -1;
        selectedIndex =
          (selectedIndex + direction + items.length) % items.length;
        emit();
      }
      return true;
    }
    if (items.length > 0) {
      execute(selectedIndex);
      return true;
    }
    close();
    return false;
  }

  function markImeKey() {
    imeKeyPending = true;
    if (imeKeyTimer !== null) clearTimeout(imeKeyTimer);
    imeKeyTimer = setTimeout(() => {
      imeKeyTimer = null;
      imeKeyPending = false;
      if (open) syncFromView();
    }, 0);
  }

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.state.readOnly) {
      if (open) close();
      return;
    }
    if (update.docChanged) {
      if (open) {
        triggerPosition = update.changes.mapPos(triggerPosition, -1);
        queryEnd = update.changes.mapPos(queryEnd, 1);
        if (!composing()) {
          const userEvents = update.transactions.map((tr) =>
            tr.annotation(Transaction.userEvent),
          );
          if (
            userEvents.some(
              (event) =>
                !event ||
                event.startsWith("undo") ||
                event.startsWith("redo"),
            )
          ) {
            close();
            return;
          }
        }
        syncFromView(update);
      } else {
        maybeOpen(update);
      }
      return;
    }
    if (update.selectionSet) {
      syncFromView(update);
      return;
    }
    if (open && (update.geometryChanged || update.viewportChanged)) {
      notifyGeometry();
    }
  });

  const menuKeys = Prec.highest(
    EditorView.domEventHandlers({
      keydown(event) {
        if (!open) return false;
        if (view.state.readOnly) {
          close();
          return false;
        }
        if (event.keyCode === 229) {
          markImeKey();
          return false;
        }
        if (event.isComposing || composing()) {
          return false;
        }
        if (
          event.key === "Escape" ||
          event.key === "ArrowUp" ||
          event.key === "ArrowDown" ||
          event.key === "Enter"
        ) {
          return handleMenuKey(event.key);
        }
        return false;
      },
    }),
  );

  view.dispatch({
    effects: StateEffect.appendConfig.of(
      compartment.of([updateListener, menuKeys]),
    ),
  });

  const compositionEnd = () => {
    if (imeKeyTimer !== null) {
      clearTimeout(imeKeyTimer);
      imeKeyTimer = null;
    }
    imeKeyPending = false;
    queueMicrotask(() => {
      if (open) syncFromView();
    });
  };
  const blur = () => {
    if (open) close();
  };
  view.contentDOM.addEventListener("compositionend", compositionEnd);
  view.contentDOM.addEventListener("blur", blur);

  return {
    execute,
    highlight(index) {
      if (!open || items.length === 0) return;
      selectedIndex = Math.min(Math.max(index, 0), items.length - 1);
      emit();
    },
    refreshCommands() {
      if (!open || destroyed || composing()) return;
      refresh();
    },
    setCommandLoading(loading) {
      if (commandsLoading === loading) return;
      commandsLoading = loading;
      if (!open || destroyed || composing()) return;
      refresh();
    },
    close,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (open) close();
      clearMenuState();
      if (imeKeyTimer !== null) clearTimeout(imeKeyTimer);
      imeKeyTimer = null;
      imeKeyPending = false;
      hostObserver?.disconnect();
      hostObserver = null;
      geometryListeners.clear();
      view.contentDOM.removeEventListener("compositionend", compositionEnd);
      view.contentDOM.removeEventListener("blur", blur);
      view.dispatch({ effects: compartment.reconfigure([]) });
    },
  };
}
