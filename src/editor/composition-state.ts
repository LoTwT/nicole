import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";

const setEditorComposing = StateEffect.define<boolean>();
const compositionStateField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setEditorComposing)) value = e.value;
    return value;
  },
});

export const isEditorComposing = (state: EditorState): boolean => state.field(compositionStateField, false) ?? false;
export const isViewComposing = (view: EditorView): boolean =>
  view.compositionStarted || view.composing || isEditorComposing(view.state);

const compositionLifecycle = ViewPlugin.fromClass(
  class {
    private destroyed = false;
    private pending = false;
    constructor(readonly view: EditorView) {}
    finishComposition() {
      if (this.pending) return;
      this.pending = true;
      this.view.requestMeasure({
        key: this,
        read: () => queueMicrotask(() => {
          this.pending = false;
          if (!this.destroyed && !this.view.compositionStarted && !this.view.composing && isEditorComposing(this.view.state)) {
            this.view.dispatch({ effects: setEditorComposing.of(false) });
          }
        }),
      });
    }
    update(u: ViewUpdate) { if (isEditorComposing(u.state) && !u.view.compositionStarted && !u.view.composing) this.finishComposition(); }
    destroy() { this.destroyed = true; }
  },
  {
    eventHandlers: {
      compositionstart(_e, view) {
        if (!isEditorComposing(view.state)) view.dispatch({ effects: setEditorComposing.of(true) });
        return false;
      },
      compositionend() { this.finishComposition(); return false; },
    },
  },
);

export const editorCompositionBridge: Extension = [compositionStateField, compositionLifecycle];

export function composingDecorationPlugin<T = void>(spec: {
  create(view: EditorView): { decorations: DecorationSet; state: T };
  shouldRebuild(update: ViewUpdate, state: T, stale: boolean): boolean;
  rebuild(update: ViewUpdate, state: T, stale: boolean): { decorations: DecorationSet; state: T };
  mapOnCompose?(update: ViewUpdate, state: T): T;
  shouldMarkStale?(update: ViewUpdate, state: T): boolean;
  isComposing?(view: EditorView): boolean;
}) {
  const checkComposing = spec.isComposing ?? ((view) => view.compositionStarted);
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      state: T;
      private stale = false;
      constructor(view: EditorView) {
        ({ decorations: this.decorations, state: this.state } = spec.create(view));
      }
      update(u: ViewUpdate) {
        if (checkComposing(u.view)) {
          if (u.docChanged) {
            this.decorations = this.decorations.map(u.changes);
            if (spec.mapOnCompose) this.state = spec.mapOnCompose(u, this.state);
          }
          this.stale ||= spec.shouldMarkStale ? spec.shouldMarkStale(u, this.state) : spec.shouldRebuild(u, this.state, this.stale);
          return;
        }
        if (this.stale || spec.shouldRebuild(u, this.state, this.stale)) {
          const wasStale = this.stale;
          this.stale = false;
          ({ decorations: this.decorations, state: this.state } = spec.rebuild(u, this.state, wasStale));
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}
