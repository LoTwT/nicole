import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

const setEditorComposing = StateEffect.define<boolean>();

const compositionStateField = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setEditorComposing)) value = effect.value;
    }
    return value;
  },
});

export function isEditorComposing(state: EditorState): boolean {
  return state.field(compositionStateField, false) ?? false;
}

const compositionLifecycle = ViewPlugin.fromClass(class {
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
        if (
          this.destroyed ||
          this.view.compositionStarted ||
          this.view.composing ||
          !isEditorComposing(this.view.state)
        ) return;
        this.view.dispatch({ effects: setEditorComposing.of(false) });
      }),
    });
  }

  update(update: ViewUpdate) {
    if (
      isEditorComposing(update.state) &&
      !update.view.compositionStarted &&
      !update.view.composing
    ) {
      this.finishComposition();
    }
  }

  destroy() {
    this.destroyed = true;
  }
}, {
  eventHandlers: {
    compositionstart(_event, view) {
      if (!isEditorComposing(view.state)) {
        view.dispatch({ effects: setEditorComposing.of(true) });
      }
      return false;
    },
    compositionend() {
      this.finishComposition();
      return false;
    },
  },
});

export const editorCompositionBridge: Extension = [
  compositionStateField,
  compositionLifecycle,
];
