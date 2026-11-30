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

/** Returns whether an active IME composition is freezing block decorations. */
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
    // Let CodeMirror's measurement pass reconcile pending DOM input before
    // dispatching decorations, including text typed immediately after the IME.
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

/**
 * Shared IME composition bridge for state-provided block decorations.
 * CodeMirror deduplicates this constant when multiple extensions include it,
 * so each composition emits only one state transition.
 */
export const editorCompositionBridge: Extension = [
  compositionStateField,
  compositionLifecycle,
];
