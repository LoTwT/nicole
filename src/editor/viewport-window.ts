import {
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Transaction,
} from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

export const VIEWPORT_CLIP_THRESHOLD = 16_384;

export const VIEWPORT_OVERSCAN = 6_000;

const VIEWPORT_MAX_SPAN = VIEWPORT_OVERSCAN * 2 + 4_000;

const VIEWPORT_RECENTER_MARGIN = 1_500;

export interface ViewportWindow {
  readonly from: number;
  readonly to: number;
}

export const setViewportWindow = StateEffect.define<ViewportWindow | null>();

function clampWindow(
  from: number,
  to: number,
  docLength: number,
): ViewportWindow {
  const clampedFrom = Math.max(0, Math.min(from, docLength));
  const clampedTo = Math.max(clampedFrom, Math.min(to, docLength));
  return { from: clampedFrom, to: clampedTo };
}

function initialWindowForState(state: EditorState): ViewportWindow | null {
  const docLength = state.doc.length;
  if (docLength <= VIEWPORT_CLIP_THRESHOLD) {
    return null;
  }
  const head = state.selection.main.head;
  return clampWindow(
    head - VIEWPORT_OVERSCAN,
    head + VIEWPORT_OVERSCAN,
    docLength,
  );
}

export const viewportWindowField = StateField.define<ViewportWindow | null>({
  create: initialWindowForState,
  update(value, transaction) {
    const docLength = transaction.state.doc.length;
    for (const effect of transaction.effects) {
      if (effect.is(setViewportWindow)) {
        return effect.value === null
          ? null
          : clampWindow(effect.value.from, effect.value.to, docLength);
      }
    }
    if (docLength <= VIEWPORT_CLIP_THRESHOLD) {
      return null;
    }
    if (value === null) {
      return initialWindowForState(transaction.state);
    }
    if (transaction.docChanged) {
      const mappedFrom = transaction.changes.mapPos(value.from, -1);
      const mappedTo = transaction.changes.mapPos(value.to, 1);
      if (mappedTo - mappedFrom > VIEWPORT_MAX_SPAN) {
        const head = transaction.state.selection.main.head;
        return clampWindow(
          head - VIEWPORT_OVERSCAN,
          head + VIEWPORT_OVERSCAN,
          docLength,
        );
      }
      return clampWindow(mappedFrom, mappedTo, docLength);
    }
    return value;
  },
});

export function getViewportWindow(state: EditorState): ViewportWindow | null {
  return state.field(viewportWindowField, false) ?? null;
}

export function viewportWindowChanged(transaction: Transaction): boolean {
  const prev = getViewportWindow(transaction.startState);
  const next = getViewportWindow(transaction.state);
  if (prev === next) return false;
  if (prev === null || next === null) return true;
  return prev.from !== next.from || prev.to !== next.to;
}

function needsWindowUpdate(
  current: ViewportWindow | null,
  viewport: { readonly from: number; readonly to: number },
  docLength: number,
): ViewportWindow | null | undefined {
  if (docLength <= VIEWPORT_CLIP_THRESHOLD) {
    return current === null ? undefined : null;
  }
  const desired = clampWindow(
    viewport.from - VIEWPORT_OVERSCAN,
    viewport.to + VIEWPORT_OVERSCAN,
    docLength,
  );
  if (current === null) {
    return desired;
  }
  const nearTopEdge =
    current.from > 0 && viewport.from < current.from + VIEWPORT_RECENTER_MARGIN;
  const nearBottomEdge =
    current.to < docLength &&
    viewport.to > current.to - VIEWPORT_RECENTER_MARGIN;
  const outside = viewport.from < current.from || viewport.to > current.to;
  const oversized =
    current.to - current.from > viewport.to - viewport.from + VIEWPORT_MAX_SPAN;
  if (nearTopEdge || nearBottomEdge || outside || oversized) {
    return desired;
  }
  return undefined;
}

const viewportWindowSync = ViewPlugin.fromClass(
  class {
    private destroyed = false;
    private scheduled = false;
    private deferredWhileComposing = false;

    constructor(readonly view: EditorView) {
      this.scheduleCheck();
    }

    update(update: ViewUpdate) {
      if (
        this.deferredWhileComposing &&
        !this.view.compositionStarted &&
        !this.view.composing
      ) {
        this.deferredWhileComposing = false;
        this.scheduleCheck();
        return;
      }
      if (
        update.viewportChanged ||
        update.docChanged ||
        update.heightChanged
      ) {
        this.scheduleCheck();
      }
    }

    private scheduleCheck() {
      if (this.destroyed || this.scheduled) return;
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        if (this.destroyed) {
          return;
        }
        if (this.view.compositionStarted || this.view.composing) {
          this.deferredWhileComposing = true;
          return;
        }
        const current = getViewportWindow(this.view.state);
        const next = needsWindowUpdate(
          current,
          this.view.viewport,
          this.view.state.doc.length,
        );
        if (next === undefined) {
          return;
        }
        this.view.dispatch({
          effects: setViewportWindow.of(next),
        });
      });
    }

    destroy() {
      this.destroyed = true;
    }
  },
);

export const viewportWindowExtension: Extension = [
  viewportWindowField,
  viewportWindowSync,
];
