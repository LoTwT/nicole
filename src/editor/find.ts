import {
  SearchCursor,
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  search,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

import type { CommandTarget } from "../commands/types";

export type FindReplaceError = "invalid-regexp";

/** Conditions shared by all tabs; the open state and counts stay per view. */
export interface FindReplaceOptions {
  query: string;
  replacement: string;
  caseSensitive: boolean;
  regexp: boolean;
}

export const EMPTY_FIND_OPTIONS: FindReplaceOptions = {
  query: "",
  replacement: "",
  caseSensitive: false,
  regexp: false,
};

/** What the Nicole find panel renders. The controller owns the open state. */
export interface FindReplaceState {
  open: boolean;
  replaceVisible: boolean;
  query: string;
  replacement: string;
  caseSensitive: boolean;
  regexp: boolean;
  /** One-based index of the main selection when it exactly matches a match. */
  current: number;
  total: number;
  error: FindReplaceError | null;
  /** Increments when a shortcut asks the panel to focus its input again. */
  focusToken: number;
}

export interface FindReplaceController {
  snapshot(): FindReplaceState;
  subscribe(listener: (state: FindReplaceState) => void): () => void;
  /** Opens the panel, optionally revealing the replace row. */
  open(replaceVisible?: boolean): void;
  /**
   * Closes the panel. The default restores the opener; overlays that take over
   * focus pass `restoreFocus: false`.
   */
  close(options?: { restoreFocus?: boolean }): void;
  /** Re-focuses the find input when the panel is already open. */
  focus(): void;
  setQuery(query: string): void;
  setReplacement(replacement: string): void;
  setCaseSensitive(caseSensitive: boolean): void;
  setRegexp(regexp: boolean): void;
  next(): boolean;
  previous(): boolean;
  replace(): boolean;
  replaceAll(): boolean;
  destroy(): void;
}

const findPanelOpen = StateEffect.define<boolean>();

const findPanelOpenField = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(findPanelOpen)) value = effect.value;
    }
    return value;
  },
});

const matchMark = Decoration.mark({ class: "cm-searchMatch" });
const selectedMatchMark = Decoration.mark({
  class: "cm-searchMatch cm-searchMatch-selected",
});

// CodeMirror's own search panel is never shown: the Vue panel is the only
// visible one. Keeping a panel factory means an old keymap or a test that
// calls openSearchPanel() still cannot create a second visible panel.
const inertSearchPanel = () => {
  const dom = document.createElement("div");
  dom.hidden = true;
  dom.setAttribute("aria-hidden", "true");
  return { dom };
};

const searchSupport = search({ createPanel: inertSearchPanel });

function queryUsable(query: SearchQuery): boolean {
  return query.search !== "" && query.valid;
}

/**
 * SearchQuery documents that non-literal string queries turn `\n`, `\r`,
 * `\t` and `\\` into their characters. SearchCursor itself is public; using
 * it directly keeps the overlapping string semantics of findNext/findPrevious.
 */
function unquotedSearch(query: SearchQuery): string {
  return query.search.replace(/\\([nrt\\])/g, (_match, character: string) =>
    character === "n"
      ? "\n"
      : character === "r"
        ? "\r"
        : character === "t"
          ? "\t"
          : "\\",
  );
}

function forEachMatch(
  query: SearchQuery,
  state: EditorState,
  from: number,
  to: number,
  visit: (match: { from: number; to: number }) => void,
) {
  if (!query.regexp) {
    const cursor = new SearchCursor(
      state.doc,
      unquotedSearch(query),
      from,
      to,
      query.caseSensitive ? undefined : (text) => text.toLowerCase(),
    );
    while (!cursor.nextOverlapping().done) visit(cursor.value);
    return;
  }

  const cursor = query.getCursor(state, from, to);
  for (;;) {
    const next = cursor.next();
    if (next.done) return;
    visit(next.value);
  }
}

/**
 * Reuses CodeMirror's query cursor rather than a second regular-expression
 * engine. The margin lets a match that crosses a viewport edge still appear.
 */
function buildDecorations(
  view: EditorView,
  isOpen: boolean,
): DecorationSet {
  if (!isOpen) return Decoration.none;
  const query = getSearchQuery(view.state);
  if (!query.valid) return Decoration.none;

  const matches = new Map<string, { from: number; to: number }>();
  const margin = 250;
  for (const visible of view.visibleRanges) {
    const from = Math.max(0, visible.from - margin);
    const to = Math.min(view.state.doc.length, visible.to + margin);
    forEachMatch(query, view.state, from, to, (match) => {
      if (match.to <= match.from) return;
      if (match.to < visible.from || match.from > visible.to) return;
      matches.set(`${match.from}:${match.to}`, match);
    });
  }

  const selection = view.state.selection.ranges;
  const sorted = [...matches.values()].sort(
    (left, right) => left.from - right.from || left.to - right.to,
  );
  const builder = new RangeSetBuilder<Decoration>();
  for (const match of sorted) {
    const current = selection.some(
      (range) => range.from === match.from && range.to === match.to,
    );
    builder.add(
      match.from,
      match.to,
      current ? selectedMatchMark : matchMark,
    );
  }
  return builder.finish();
}

class FindHighlighter {
  decorations: DecorationSet;
  // An IME composition must not have the decorated line rebuilt underneath
  // the candidate window. Map the existing set through the edit and rebuild
  // after the composition ends, matching preview()'s rule.
  private stale = false;

  constructor(view: EditorView) {
    this.decorations = buildDecorations(
      view,
      view.state.field(findPanelOpenField),
    );
  }

  update(update: ViewUpdate) {
    const openChanged =
      update.state.field(findPanelOpenField) !==
      update.startState.field(findPanelOpenField);
    const queryChanged =
      getSearchQuery(update.state) !== getSearchQuery(update.startState);
    const changed =
      openChanged ||
      queryChanged ||
      update.docChanged ||
      update.selectionSet ||
      update.viewportChanged;
    if (!changed && !this.stale) return;

    if (update.view.compositionStarted) {
      if (update.docChanged) {
        this.decorations = this.decorations.map(update.changes);
      }
      this.stale = true;
      return;
    }

    if (this.stale || changed) {
      this.stale = false;
      this.decorations = buildDecorations(
        update.view,
        update.state.field(findPanelOpenField),
      );
    }
  }
}

const findHighlighter = ViewPlugin.fromClass(FindHighlighter, {
  decorations: (value) => value.decorations,
});

interface RegisteredFindController {
  controller: FindReplaceController;
  onUpdate: (update: ViewUpdate) => void;
}

const controllers = new WeakMap<EditorView, RegisteredFindController>();

export const findSearchExtension: Extension = [
  searchSupport,
  findPanelOpenField,
  findHighlighter,
  EditorView.updateListener.of((update) => {
    controllers.get(update.view)?.onUpdate(update);
  }),
];

interface CachedMatchScan {
  doc: EditorState["doc"];
  search: string;
  caseSensitive: boolean;
  regexp: boolean;
  matches: readonly { from: number; to: number }[];
  error: FindReplaceError | null;
}

function findMatchNumber(
  matches: readonly { from: number; to: number }[],
  from: number,
  to: number,
): number {
  let low = 0;
  let high = matches.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const candidate = matches[mid]!;
    if (candidate.from < from) {
      low = mid + 1;
    } else if (candidate.from > from) {
      high = mid - 1;
    } else {
      let index = mid;
      while (index > 0 && matches[index - 1]!.from === from) index--;
      while (index < matches.length && matches[index]!.from === from) {
        if (matches[index]!.to === to) return index + 1;
        index++;
      }
      return 0;
    }
  }
  return 0;
}

function scanMatches(
  state: EditorState,
  query: SearchQuery,
): CachedMatchScan {
  if (query.search === "") {
    return {
      doc: state.doc,
      search: query.search,
      caseSensitive: query.caseSensitive,
      regexp: query.regexp,
      matches: [],
      error: null,
    };
  }
  if (!query.valid) {
    return {
      doc: state.doc,
      search: query.search,
      caseSensitive: query.caseSensitive,
      regexp: query.regexp,
      matches: [],
      error: "invalid-regexp",
    };
  }
  const matches: { from: number; to: number }[] = [];
  forEachMatch(query, state, 0, state.doc.length, (match) => {
    matches.push({ from: match.from, to: match.to });
  });
  return {
    doc: state.doc,
    search: query.search,
    caseSensitive: query.caseSensitive,
    regexp: query.regexp,
    matches,
    error: null,
  };
}

export function createFindReplaceController(
  view: EditorView,
  initial: FindReplaceOptions = EMPTY_FIND_OPTIONS,
): FindReplaceController {
  let open = false;
  let replaceVisible = false;
  let query = initial.query;
  let replacement = initial.replacement;
  let caseSensitive = initial.caseSensitive;
  let regexp = initial.regexp;
  let current = 0;
  let total = 0;
  let error: FindReplaceError | null = null;
  let focusToken = 0;
  let destroyed = false;
  let opener: HTMLElement | null = null;
  const listeners = new Set<(state: FindReplaceState) => void>();
  let lastState: FindReplaceState | null = null;
  let matchCache: CachedMatchScan | null = null;

  function snapshot(): FindReplaceState {
    return {
      open,
      replaceVisible,
      query,
      replacement,
      caseSensitive,
      regexp,
      current,
      total,
      error,
      focusToken,
    };
  }

  function emit() {
    const next = snapshot();
    const previous = lastState;
    if (
      previous !== null &&
      previous.open === next.open &&
      previous.replaceVisible === next.replaceVisible &&
      previous.query === next.query &&
      previous.replacement === next.replacement &&
      previous.caseSensitive === next.caseSensitive &&
      previous.regexp === next.regexp &&
      previous.current === next.current &&
      previous.total === next.total &&
      previous.error === next.error &&
      previous.focusToken === next.focusToken
    ) {
      return;
    }
    lastState = next;
    for (const listener of listeners) listener(next);
  }

  function buildQuery() {
    return new SearchQuery({
      search: query,
      caseSensitive,
      regexp,
      replace: replacement,
    });
  }

  function dispatchQuery() {
    if (destroyed) return;
    // A leftover search binding can still open CodeMirror's hidden panel.
    // Close its state so only Nicole's highlighter owns the match classes.
    if (searchPanelOpen(view.state)) closeSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(buildQuery()) });
  }

  function queryInSync(): boolean {
    return getSearchQuery(view.state).eq(buildQuery());
  }

  /**
   * Nicole's inputs are the source of truth. A stale default binding (for
   * example F3 on macOS) may open the hidden panel and replace the query from
   * the selection; restore both the closed panel and the displayed query
   * before any count, navigation or replacement uses the state.
   */
  function syncSearchState() {
    if (destroyed) return;
    if (searchPanelOpen(view.state)) closeSearchPanel(view);
    if (!queryInSync()) {
      view.dispatch({ effects: setSearchQuery.of(buildQuery()) });
    }
  }

  function refresh() {
    if (open) {
      const state = view.state;
      if (
        matchCache === null ||
        matchCache.doc !== state.doc ||
        matchCache.search !== query ||
        matchCache.caseSensitive !== caseSensitive ||
        matchCache.regexp !== regexp
      ) {
        matchCache = scanMatches(state, buildQuery());
      }
      error = matchCache.error;
      total = matchCache.matches.length;
      const main = state.selection.main;
      current =
        total > 0 ? findMatchNumber(matchCache.matches, main.from, main.to) : 0;
    } else {
      matchCache = null;
      current = 0;
      total = 0;
      error = null;
    }
    emit();
  }

  function focus() {
    if (!open || destroyed) return;
    focusToken += 1;
    emit();
  }

  function openPanel(revealReplace: boolean) {
    if (destroyed) return;
    if (!open) {
      const active = view.root.activeElement;
      const rootDocument = view.root as Document;
      opener =
        active instanceof HTMLElement &&
        active !== rootDocument.body &&
        active !== rootDocument.documentElement
          ? active
          : null;
      const range = view.state.selection.main;
      const singleLine =
        !range.empty &&
        view.state.doc.lineAt(range.from).number ===
          view.state.doc.lineAt(range.to).number;
      if (singleLine) {
        query = view.state.sliceDoc(range.from, range.to);
      }
    }
    open = true;
    replaceVisible = revealReplace;
    focusToken += 1;
    if (searchPanelOpen(view.state)) closeSearchPanel(view);
    view.dispatch({
      effects: [findPanelOpen.of(true), setSearchQuery.of(buildQuery())],
    });
    refresh();
  }

  function close(options: { restoreFocus?: boolean } = {}) {
    if (destroyed || !open) return;
    const restoreFocus = options.restoreFocus ?? true;
    const target = opener;
    opener = null;
    open = false;
    replaceVisible = false;
    view.dispatch({ effects: findPanelOpen.of(false) });
    refresh();
    if (!restoreFocus) return;
    if (target?.isConnected) target.focus();
    if (target === null || view.root.activeElement !== target) {
      view.focus();
    }
  }

  function handleUpdate(update: ViewUpdate) {
    if (destroyed) return;
    if (
      searchPanelOpen(update.state) ||
      !getSearchQuery(update.state).eq(buildQuery())
    ) {
      syncSearchState();
      return;
    }
    if (!open) return;
    if (
      update.docChanged ||
      update.selectionSet ||
      getSearchQuery(update.state) !== getSearchQuery(update.startState)
    ) {
      refresh();
    }
  }

  function move(direction: 1 | -1): boolean {
    if (destroyed) return false;
    syncSearchState();
    if (!queryUsable(buildQuery())) {
      if (!open) openPanel(false);
      else focus();
      return true;
    }
    if (direction === 1) findNext(view);
    else findPrevious(view);
    if (open) refresh();
    return true;
  }

  const controller: FindReplaceController = {
    snapshot,
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    open: openPanel,
    close,
    focus,
    setQuery(value) {
      if (query === value) return;
      query = value;
      dispatchQuery();
      if (open) refresh();
    },
    setReplacement(value) {
      if (replacement === value) return;
      replacement = value;
      dispatchQuery();
      if (open) refresh();
    },
    setCaseSensitive(value) {
      if (caseSensitive === value) return;
      caseSensitive = value;
      dispatchQuery();
      if (open) refresh();
    },
    setRegexp(value) {
      if (regexp === value) return;
      regexp = value;
      dispatchQuery();
      if (open) refresh();
    },
    next: () => move(1),
    previous: () => move(-1),
    replace() {
      if (destroyed || !open) return false;
      syncSearchState();
      if (!queryUsable(buildQuery())) return false;
      const changed = replaceNext(view);
      if (changed) refresh();
      return changed;
    },
    replaceAll() {
      if (destroyed || !open) return false;
      syncSearchState();
      if (!queryUsable(buildQuery())) return false;
      const changed = replaceAll(view);
      if (changed) refresh();
      return changed;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      matchCache = null;
      opener = null;
      listeners.clear();
      controllers.delete(view);
    },
  };

  controllers.set(view, { controller, onUpdate: handleUpdate });
  view.dispatch({ effects: setSearchQuery.of(buildQuery()) });
  return controller;
}

/** Looks up the controller a command was invoked against. */
export function findControllerForTarget(
  target: CommandTarget | null | undefined,
): FindReplaceController | null {
  if (!(target instanceof EditorView)) return null;
  return controllers.get(target)?.controller ?? null;
}
