import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

export const VIEWPORT_CLIP_THRESHOLD = 16_384;
const OVERSCAN = 6_000;
const MAX_SPAN = OVERSCAN * 2 + 4_000;

export interface ViewportWindow { readonly from: number; readonly to: number }
export const setViewportWindow = StateEffect.define<ViewportWindow | null>();

function clampWindow(from: number, to: number, docLength: number): ViewportWindow {
  const f = Math.max(0, Math.min(from, docLength));
  return { from: f, to: Math.max(f, Math.min(to, docLength)) };
}

function initialWindow(state: EditorState): ViewportWindow | null {
  if (state.doc.length <= VIEWPORT_CLIP_THRESHOLD) return null;
  const head = state.selection.main.head;
  return clampWindow(head - OVERSCAN, head + OVERSCAN, state.doc.length);
}

export const viewportWindowField = StateField.define<ViewportWindow | null>({
  create: initialWindow,
  update(value, tr) {
    const len = tr.state.doc.length;
    for (const e of tr.effects) if (e.is(setViewportWindow)) return e.value ? clampWindow(e.value.from, e.value.to, len) : null;
    if (len <= VIEWPORT_CLIP_THRESHOLD) return null;
    if (value === null) return initialWindow(tr.state);
    if (!tr.docChanged) return value;
    const from = tr.changes.mapPos(value.from, -1), to = tr.changes.mapPos(value.to, 1);
    return to - from > MAX_SPAN ? initialWindow(tr.state) : clampWindow(from, to, len);
  },
});

export const getViewportWindow = (state: EditorState): ViewportWindow | null => state.field(viewportWindowField, false) ?? null;

export function viewportWindowChanged(tr: Transaction): boolean {
  const prev = getViewportWindow(tr.startState), next = getViewportWindow(tr.state);
  return prev !== next && (prev === null || next === null || prev.from !== next.from || prev.to !== next.to);
}

function needsWindowUpdate(cur: ViewportWindow | null, vp: { readonly from: number; readonly to: number }, len: number) {
  if (len <= VIEWPORT_CLIP_THRESHOLD) return cur === null ? undefined : null;
  const desired = clampWindow(vp.from - OVERSCAN, vp.to + OVERSCAN, len);
  if (cur === null) return desired;
  const stale =
    (cur.from > 0 && vp.from < cur.from + 1_500) || (cur.to < len && vp.to > cur.to - 1_500) ||
    vp.from < cur.from || vp.to > cur.to || cur.to - cur.from > vp.to - vp.from + MAX_SPAN;
  return stale ? desired : undefined;
}

const viewportWindowSync = ViewPlugin.fromClass(
  class {
    private destroyed = false;
    private scheduled = false;
    private deferred = false;
    constructor(readonly view: EditorView) { this.schedule(); }
    update(u: ViewUpdate) {
      if (this.deferred && !this.view.compositionStarted && !this.view.composing) { this.deferred = false; this.schedule(); }
      else if (u.viewportChanged || u.docChanged || u.heightChanged) this.schedule();
    }
    private schedule() {
      if (this.destroyed || this.scheduled) return;
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        if (this.destroyed) return;
        if (this.view.compositionStarted || this.view.composing) { this.deferred = true; return; }
        const next = needsWindowUpdate(getViewportWindow(this.view.state), this.view.viewport, this.view.state.doc.length);
        if (next !== undefined) this.view.dispatch({ effects: setViewportWindow.of(next) });
      });
    }
    destroy() { this.destroyed = true; }
  },
);

export const viewportWindowExtension: Extension = [viewportWindowField, viewportWindowSync];
