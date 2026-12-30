import {
  SearchCursor, SearchQuery, closeSearchPanel, findNext, findPrevious,
  getSearchQuery, replaceAll, replaceNext, search, searchPanelOpen, setSearchQuery,
} from "@codemirror/search";
import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { CommandTarget } from "../commands/types";
import { composingDecorationPlugin } from "./composition-state";
import { flashJumpLine } from "./jump-highlight";

export interface FindReplaceOptions {
  query: string;
  replacement: string;
  caseSensitive: boolean;
  regexp: boolean;
}

export const EMPTY_FIND_OPTIONS: FindReplaceOptions = { query: "", replacement: "", caseSensitive: false, regexp: false };

export interface FindReplaceState extends FindReplaceOptions {
  open: boolean;
  replaceVisible: boolean;
  current: number;
  total: number;
  error: "invalid-regexp" | null;
  focusToken: number;
}

export interface FindReplaceController {
  snapshot(): FindReplaceState;
  subscribe(listener: (state: FindReplaceState) => void): () => void;
  open(replaceVisible?: boolean): void;
  close(options?: { restoreFocus?: boolean }): void;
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
  update(value, tr) {
    for (const e of tr.effects) if (e.is(findPanelOpen)) value = e.value;
    return value;
  },
});

const matchMark = Decoration.mark({ class: "cm-searchMatch" });
const selectedMatchMark = Decoration.mark({ class: "cm-searchMatch cm-searchMatch-selected" });

const searchSupport = search({
  createPanel: () => {
    const dom = Object.assign(document.createElement("div"), { hidden: true });
    dom.setAttribute("aria-hidden", "true");
    return { dom };
  },
});

const queryUsable = (q: SearchQuery) => q.search !== "" && q.valid;
const ESCAPE_MAP: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", "\\": "\\" };
const unquotedSearch = (q: SearchQuery) => q.search.replace(/\\([nrt\\])/g, (_m, ch: string) => ESCAPE_MAP[ch] ?? "\\");

function forEachMatch(q: SearchQuery, state: EditorState, from: number, to: number, visit: (m: { from: number; to: number }) => void) {
  if (!q.regexp) {
    const cursor = new SearchCursor(state.doc, unquotedSearch(q), from, to, q.caseSensitive ? undefined : (t) => t.toLowerCase());
    while (!cursor.nextOverlapping().done) visit(cursor.value);
    return;
  }
  const cursor = q.getCursor(state, from, to);
  for (let next = cursor.next(); !next.done; next = cursor.next()) visit(next.value);
}

function firstMatchEndingAfter(matches: readonly { from: number; to: number }[], pos: number): number {
  let low = 0, high = matches.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (matches[mid]!.to < pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

function buildDecorations(view: EditorView): DecorationSet {
  if (!view.state.field(findPanelOpenField)) return Decoration.none;
  const query = getSearchQuery(view.state);
  const matches = query.valid ? controllers.get(view)?.getMatches(view.state, query) : undefined;
  if (!matches?.length) return Decoration.none;

  const selection = view.state.selection.ranges;
  const builder = new RangeSetBuilder<Decoration>();
  let lastAdded = -1;
  for (const visible of view.visibleRanges) {
    for (let i = Math.max(lastAdded + 1, firstMatchEndingAfter(matches, visible.from)); i < matches.length; i++) {
      const m = matches[i]!;
      if (m.from > visible.to) break;
      if (m.to <= m.from || m.to < visible.from) continue;
      builder.add(m.from, m.to, selection.some((r) => r.from === m.from && r.to === m.to) ? selectedMatchMark : matchMark);
      lastAdded = i;
    }
  }
  return builder.finish();
}

const findHighlighter = composingDecorationPlugin({
  create: (view) => ({ decorations: buildDecorations(view), state: undefined }),
  shouldRebuild: (u) =>
    u.state.field(findPanelOpenField) !== u.startState.field(findPanelOpenField) ||
    getSearchQuery(u.state) !== getSearchQuery(u.startState) ||
    u.docChanged || u.selectionSet || u.viewportChanged,
  rebuild: (u) => {
    if (u.docChanged) controllers.get(u.view)?.onBeforeDecorations(u);
    return { decorations: buildDecorations(u.view), state: undefined };
  },
});

const controllers = new WeakMap<EditorView, {
  controller: FindReplaceController;
  onBeforeDecorations: (update: ViewUpdate) => void;
  onUpdate: (update: ViewUpdate) => void;
  getMatches: (state: EditorState, query: SearchQuery) => readonly { from: number; to: number }[] | undefined;
}>();

export const findSearchExtension: Extension = [
  searchSupport, findPanelOpenField, findHighlighter,
  EditorView.updateListener.of((update) => controllers.get(update.view)?.onUpdate(update)),
];

interface CachedMatchScan {
  doc: EditorState["doc"];
  search: string;
  caseSensitive: boolean;
  regexp: boolean;
  matches: readonly { from: number; to: number }[];
  error: "invalid-regexp" | null;
}

function findMatchNumber(matches: readonly { from: number; to: number }[], from: number, to: number): number {
  let low = 0, high = matches.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const cand = matches[mid]!;
    if (cand.from < from) low = mid + 1;
    else if (cand.from > from) high = mid - 1;
    else {
      let i = mid;
      while (i > 0 && matches[i - 1]!.from === from) i--;
      for (; i < matches.length && matches[i]!.from === from; i++) if (matches[i]!.to === to) return i + 1;
      return 0;
    }
  }
  return 0;
}

function scanMatches(state: EditorState, q: SearchQuery): CachedMatchScan {
  const matches: { from: number; to: number }[] = [];
  let error: "invalid-regexp" | null = null;
  if (q.search !== "") {
    if (!q.valid) error = "invalid-regexp";
    else forEachMatch(q, state, 0, state.doc.length, (m) => matches.push({ from: m.from, to: m.to }));
  }
  return { doc: state.doc, search: q.search, caseSensitive: q.caseSensitive, regexp: q.regexp, matches, error };
}

const STATE_KEYS: readonly (keyof FindReplaceState)[] = [
  "open", "replaceVisible", "query", "replacement", "caseSensitive", "regexp", "current", "total", "error", "focusToken",
];

export function createFindReplaceController(view: EditorView, initial: FindReplaceOptions = EMPTY_FIND_OPTIONS): FindReplaceController {
  const s: FindReplaceState = {
    open: false, replaceVisible: false, ...initial, current: 0, total: 0, error: null, focusToken: 0,
  };
  let destroyed = false;
  let opener: HTMLElement | null = null;
  const listeners = new Set<(state: FindReplaceState) => void>();
  let lastState: FindReplaceState | null = null;
  let matchCache: CachedMatchScan | null = null;
  let cachedQuery: SearchQuery | null = null;

  const snapshot = (): FindReplaceState => ({ ...s });
  const emit = () => {
    const next = snapshot();
    if (lastState && STATE_KEYS.every((k) => lastState![k] === next[k])) return;
    lastState = next;
    for (const listener of listeners) listener(next);
  };

  const buildQuery = (): SearchQuery => {
    if (
      !cachedQuery || cachedQuery.search !== s.query || cachedQuery.caseSensitive !== s.caseSensitive ||
      cachedQuery.regexp !== s.regexp || cachedQuery.replace !== s.replacement
    ) {
      cachedQuery = new SearchQuery({ search: s.query, caseSensitive: s.caseSensitive, regexp: s.regexp, replace: s.replacement });
    }
    return cachedQuery;
  };

  const ensureMatchCache = (state: EditorState, q: SearchQuery): CachedMatchScan => {
    if (
      !matchCache || matchCache.doc !== state.doc || matchCache.search !== q.search ||
      matchCache.caseSensitive !== q.caseSensitive || matchCache.regexp !== q.regexp
    ) {
      matchCache = scanMatches(state, q);
    }
    return matchCache;
  };

  const queryInSync = (state = view.state): boolean => {
    const active = getSearchQuery(state);
    const desired = buildQuery();
    return active === desired || active.eq(desired);
  };

  const syncSearchState = (force = false) => {
    if (destroyed) return;
    if (searchPanelOpen(view.state)) closeSearchPanel(view);
    if (force || !queryInSync()) view.dispatch({ effects: setSearchQuery.of(buildQuery()) });
  };

  function updateMatchCacheIncrementally(update: ViewUpdate) {
    if (
      !s.open || !matchCache || matchCache.doc !== update.startState.doc ||
      matchCache.search !== s.query || matchCache.caseSensitive !== s.caseSensitive ||
      matchCache.regexp !== s.regexp || s.regexp || s.query === ""
    ) {
      return;
    }
    const q = buildQuery();
    if (!q.valid) return;
    const needle = unquotedSearch(q);
    if (!needle || needle.includes("\n") || needle.includes("\r")) return;
    const norm = s.caseSensitive ? needle.normalize("NFKD") : needle.normalize("NFKD").toLowerCase();
    const span = Math.max(needle.length, norm.length * 2);
    const docLen = update.state.doc.length;

    const snapSurrogate = (pos: number, delta: -1 | 1): number => {
      const c = Math.max(0, Math.min(docLen, pos));
      if (c <= 0 || c >= docLen) return c;
      const pair = update.state.sliceDoc(c - 1, c + 1);
      const hi = pair.charCodeAt(0), lo = pair.charCodeAt(1);
      return pair.length === 2 && hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff ? c + delta : c;
    };

    const windows: { oldFrom: number; oldTo: number; newFrom: number; newTo: number; scanFrom: number; scanTo: number }[] = [];
    update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      const scanFrom = snapSurrogate(fromB - span, -1);
      const scanTo = snapSurrogate(toB + span, 1);
      const prevWin = windows[windows.length - 1];
      if (prevWin && scanFrom <= prevWin.scanTo) {
        prevWin.oldTo = toA;
        prevWin.newTo = toB;
        prevWin.scanTo = Math.max(prevWin.scanTo, scanTo);
      } else windows.push({ oldFrom: fromA, oldTo: toA, newFrom: fromB, newTo: toB, scanFrom, scanTo });
    });
    if (!windows.length) return;

    const prev = matchCache.matches;
    const next: { from: number; to: number }[] = [];
    let needsSort = false;
    const pushUnique = (from: number, to: number) => {
      const last = next[next.length - 1];
      if (last) {
        if (from === last.from && to === last.to) return;
        if (from < last.from || (from === last.from && to < last.to)) needsSort = true;
      }
      next.push({ from, to });
    };

    let prevIdx = 0, delta = 0;
    for (const win of windows) {
      while (prevIdx < prev.length) {
        const m = prev[prevIdx]!;
        if (m.to <= win.oldFrom) { pushUnique(m.from + delta, m.to + delta); prevIdx++; }
        else if (m.from < win.oldTo) prevIdx++;
        else break;
      }
      forEachMatch(q, update.state, win.scanFrom, win.scanTo, (m) => {
        if (m.to > win.newFrom && m.from < win.newTo) pushUnique(m.from, m.to);
      });
      delta = win.newTo - win.oldTo;
      while (prevIdx < prev.length && prev[prevIdx]!.from < win.oldTo) prevIdx++;
    }
    for (; prevIdx < prev.length; prevIdx++) pushUnique(prev[prevIdx]!.from + delta, prev[prevIdx]!.to + delta);
    if (needsSort) next.sort((a, b) => a.from - b.from || a.to - b.to);
    matchCache = { doc: update.state.doc, search: s.query, caseSensitive: s.caseSensitive, regexp: s.regexp, matches: next, error: null };
  }

  const refresh = () => {
    if (s.open) {
      const cached = ensureMatchCache(view.state, buildQuery());
      s.error = cached.error;
      s.total = cached.matches.length;
      const main = view.state.selection.main;
      s.current = s.total > 0 ? findMatchNumber(cached.matches, main.from, main.to) : 0;
    } else {
      matchCache = null;
      s.current = s.total = 0;
      s.error = null;
    }
    emit();
  };

  const focus = () => { if (s.open && !destroyed) { s.focusToken += 1; emit(); } };

  const openPanel = (revealReplace = false) => {
    if (destroyed) return;
    if (!s.open) {
      const active = view.root.activeElement;
      const rootDoc = view.root as Document;
      opener = active instanceof HTMLElement && active !== rootDoc.body && active !== rootDoc.documentElement ? active : null;
      const range = view.state.selection.main;
      if (!range.empty && view.state.doc.lineAt(range.from).number === view.state.doc.lineAt(range.to).number) {
        s.query = view.state.sliceDoc(range.from, range.to);
      }
    }
    s.open = true;
    s.replaceVisible = revealReplace;
    s.focusToken += 1;
    if (searchPanelOpen(view.state)) closeSearchPanel(view);
    view.dispatch({ effects: [findPanelOpen.of(true), setSearchQuery.of(buildQuery())] });
    refresh();
  };

  const close = (options: { restoreFocus?: boolean } = {}) => {
    if (destroyed || !s.open) return;
    const target = opener;
    opener = null;
    s.open = s.replaceVisible = false;
    view.dispatch({ effects: findPanelOpen.of(false) });
    refresh();
    if (options.restoreFocus ?? true) {
      if (target?.isConnected) target.focus();
      if (!target || view.root.activeElement !== target) view.focus();
    }
  };

  const move = (dir: 1 | -1): boolean => {
    if (destroyed) return false;
    syncSearchState();
    if (!queryUsable(buildQuery())) {
      if (!s.open) openPanel(false);
      else focus();
      return true;
    }
    if (dir === 1 ? findNext(view) : findPrevious(view)) flashJumpLine(view, view.state.selection.main.from);
    if (s.open) refresh();
    return true;
  };

  const runReplace = (cmd: (v: EditorView) => boolean): boolean => {
    if (destroyed || !s.open) return false;
    syncSearchState();
    if (!queryUsable(buildQuery())) return false;
    const changed = cmd(view);
    if (changed) refresh();
    return changed;
  };

  const setOpt = <K extends keyof FindReplaceOptions>(key: K, val: FindReplaceOptions[K]) => {
    if (s[key] !== val) {
      (s as FindReplaceOptions)[key] = val;
      syncSearchState(true);
      if (s.open) refresh();
    }
  };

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
    setQuery: (v) => setOpt("query", v),
    setReplacement: (v) => setOpt("replacement", v),
    setCaseSensitive: (v) => setOpt("caseSensitive", v),
    setRegexp: (v) => setOpt("regexp", v),
    next: () => move(1),
    previous: () => move(-1),
    replace: () => runReplace(replaceNext),
    replaceAll: () => runReplace(replaceAll),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      matchCache = opener = null;
      listeners.clear();
      controllers.delete(view);
    },
  };

  controllers.set(view, {
    controller,
    onBeforeDecorations: (u) => {
      if (!destroyed && !searchPanelOpen(u.state) && queryInSync(u.state)) updateMatchCacheIncrementally(u);
    },
    onUpdate(u) {
      if (destroyed) return;
      if (searchPanelOpen(u.state) || !queryInSync(u.state)) { syncSearchState(); return; }
      if (!s.open) return;
      if (u.docChanged && u.view.compositionStarted) updateMatchCacheIncrementally(u);
      if (u.docChanged || u.selectionSet || getSearchQuery(u.state) !== getSearchQuery(u.startState)) refresh();
    },
    getMatches: (state, q) => (s.open ? ensureMatchCache(state, q).matches : undefined),
  });
  view.dispatch({ effects: setSearchQuery.of(buildQuery()) });
  return controller;
}

export const findControllerForTarget = (target: CommandTarget | null | undefined): FindReplaceController | null =>
  target instanceof EditorView ? (controllers.get(target)?.controller ?? null) : null;
