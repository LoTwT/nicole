import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";

const DURATION_MS = 600;
const setJumpFlash = StateEffect.define<{ from: number; seq: number } | null>();
let nextFlashSeq = 1;
const activeCleanups = new WeakMap<EditorView, () => void>();

function cancelCleanup(view: EditorView): void {
  activeCleanups.get(view)?.();
  activeCleanups.delete(view);
}

function clearJumpFlash(view: EditorView): void {
  if (!view.dom.isConnected) return;
  const current = view.state.field(jumpFlashField, false);
  if (!current || current === Decoration.none) return;
  if (view.compositionStarted || view.composing) {
    const onEnd = () => { activeCleanups.delete(view); queueMicrotask(() => clearJumpFlash(view)); };
    view.contentDOM.addEventListener("compositionend", onEnd, { once: true });
    activeCleanups.set(view, () => view.contentDOM.removeEventListener("compositionend", onEnd));
    return;
  }
  view.dispatch({ effects: setJumpFlash.of(null) });
}

const jumpFlashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) value = Decoration.none;
    for (const e of tr.effects) {
      if (!e.is(setJumpFlash)) continue;
      if (e.value === null) return Decoration.none;
      const clamped = Math.max(0, Math.min(e.value.from, tr.state.doc.length));
      const variant = e.value.seq % 2 === 0 ? "cm-nicole-jump-flash-a" : "cm-nicole-jump-flash-b";
      return Decoration.set([
        Decoration.line({ class: `cm-nicole-jump-flash ${variant}`, attributes: { "data-jump-flash": String(e.value.seq) } })
          .range(tr.state.doc.lineAt(clamped).from),
      ]);
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const flashKeyframes = { "0%, 65%": { backgroundColor: "var(--accent-soft)" }, "100%": { backgroundColor: "transparent" } };

const jumpFlashTheme = EditorView.theme({
  ".cm-nicole-jump-flash": { borderRadius: "var(--radius-xs)" },
  ".cm-nicole-jump-flash-a": { animation: `nicole-jump-flash-a ${DURATION_MS}ms var(--ease-out-soft)` },
  ".cm-nicole-jump-flash-b": { animation: `nicole-jump-flash-b ${DURATION_MS}ms var(--ease-out-soft)` },
  "@keyframes nicole-jump-flash-a": flashKeyframes,
  "@keyframes nicole-jump-flash-b": flashKeyframes,
  "@media (prefers-reduced-motion: reduce)": { ".cm-nicole-jump-flash-a, .cm-nicole-jump-flash-b": { animation: "none" } },
});

export const jumpHighlightExtension = (): Extension => [
  jumpFlashField,
  ViewPlugin.fromClass(class { constructor(readonly view: EditorView) {} destroy() { cancelCleanup(this.view); } }),
  jumpFlashTheme,
];

export function flashJumpLine(view: EditorView, pos: number): void {
  cancelCleanup(view);
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  view.dispatch({ effects: setJumpFlash.of({ from: Math.max(0, Math.min(pos, view.state.doc.length)), seq: nextFlashSeq++ }) });
  const timer = setTimeout(() => { activeCleanups.delete(view); clearJumpFlash(view); }, DURATION_MS + 20);
  activeCleanups.set(view, () => clearTimeout(timer));
}
