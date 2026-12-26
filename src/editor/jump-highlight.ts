import {
  type Extension,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
} from "@codemirror/view";

const JUMP_FLASH_DURATION_MS = 600;

interface JumpFlashPayload {
  from: number;
  seq: number;
}

const setJumpFlash = StateEffect.define<JumpFlashPayload | null>();

let nextFlashSeq = 1;
const activeCleanups = new WeakMap<EditorView, () => void>();

function cancelPendingCleanup(view: EditorView): void {
  const cancel = activeCleanups.get(view);
  if (cancel !== undefined) {
    cancel();
    activeCleanups.delete(view);
  }
}

function clearJumpFlashIfReady(view: EditorView): void {
  if (!view.dom.isConnected) return;
  const current = view.state.field(jumpFlashField, false);
  if (!current || current === Decoration.none) return;
  if (view.compositionStarted || view.composing) {
    const onCompositionEnd = () => {
      activeCleanups.delete(view);
      queueMicrotask(() => clearJumpFlashIfReady(view));
    };
    view.contentDOM.addEventListener("compositionend", onCompositionEnd, {
      once: true,
    });
    activeCleanups.set(view, () => {
      view.contentDOM.removeEventListener("compositionend", onCompositionEnd);
    });
    return;
  }
  view.dispatch({ effects: setJumpFlash.of(null) });
}

const jumpFlashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) {
      value = Decoration.none;
    }
    for (const effect of tr.effects) {
      if (effect.is(setJumpFlash)) {
        if (effect.value === null) return Decoration.none;
        const clamped = Math.max(0, Math.min(effect.value.from, tr.state.doc.length));
        const lineFrom = tr.state.doc.lineAt(clamped).from;
        const variant =
          effect.value.seq % 2 === 0
            ? "cm-nicole-jump-flash-a"
            : "cm-nicole-jump-flash-b";
        return Decoration.set([
          Decoration.line({
            class: `cm-nicole-jump-flash ${variant}`,
            attributes: { "data-jump-flash": String(effect.value.seq) },
          }).range(lineFrom),
        ]);
      }
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const jumpFlashCleanup = ViewPlugin.fromClass(
  class {
    constructor(private readonly view: EditorView) {}
    destroy() {
      cancelPendingCleanup(this.view);
    }
  },
);

const jumpFlashTheme = EditorView.theme({
  ".cm-nicole-jump-flash": {
    borderRadius: "var(--radius-xs)",
  },
  ".cm-nicole-jump-flash-a": {
    animation: `nicole-jump-flash-a ${JUMP_FLASH_DURATION_MS}ms var(--ease-out-soft)`,
  },
  ".cm-nicole-jump-flash-b": {
    animation: `nicole-jump-flash-b ${JUMP_FLASH_DURATION_MS}ms var(--ease-out-soft)`,
  },
  "@keyframes nicole-jump-flash-a": {
    "0%": { backgroundColor: "var(--accent-soft)" },
    "65%": { backgroundColor: "var(--accent-soft)" },
    "100%": { backgroundColor: "transparent" },
  },
  "@keyframes nicole-jump-flash-b": {
    "0%": { backgroundColor: "var(--accent-soft)" },
    "65%": { backgroundColor: "var(--accent-soft)" },
    "100%": { backgroundColor: "transparent" },
  },
  "@media (prefers-reduced-motion: reduce)": {
    ".cm-nicole-jump-flash-a, .cm-nicole-jump-flash-b": { animation: "none" },
  },
});

export function jumpHighlightExtension(): Extension {
  return [jumpFlashField, jumpFlashCleanup, jumpFlashTheme];
}

export function flashJumpLine(view: EditorView, pos: number): void {
  cancelPendingCleanup(view);
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    return;
  }
  const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
  const seq = nextFlashSeq++;
  view.dispatch({ effects: setJumpFlash.of({ from: clamped, seq }) });
  const timer = setTimeout(() => {
    activeCleanups.delete(view);
    clearJumpFlashIfReady(view);
  }, JUMP_FLASH_DURATION_MS + 20);
  activeCleanups.set(view, () => clearTimeout(timer));
}
