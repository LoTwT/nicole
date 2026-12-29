import { Facet, type Extension } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

export interface WritingModeOptions {
  focusMode: boolean;
  typewriterMode: boolean;
}
const modes = Facet.define<WritingModeOptions, WritingModeOptions>({
  combine: (values) => values[0] ?? { focusMode: false, typewriterMode: false },
});

function activeParagraph(view: EditorView) {
  const head = view.state.selection.main.head;
  for (
    let node = syntaxTree(view.state).resolveInner(head, -1);
    node;
    node = node.parent!
  ) {
    if (
      /^(?:Paragraph|ATXHeading\d|SetextHeading\d|FencedCode|CodeBlock|ListItem|Table)$/.test(
        node.name,
      )
    )
      return { from: node.from, to: node.to };
  }
  const line = view.state.doc.lineAt(head);
  return { from: line.from, to: line.to };
}

const UNFOCUSED_LINE_DECO = Decoration.line({ class: "cm-nicole-unfocused" });

function hasNonEmptySelection(view: EditorView): boolean {
  for (const range of view.state.selection.ranges) {
    if (!range.empty) return true;
  }
  return false;
}

function focusDecorations(
  view: EditorView,
  active: { from: number; to: number },
): DecorationSet {
  if (!view.state.facet(modes).focusMode) return Decoration.none;
  const ranges = [];
  for (const visible of view.visibleRanges) {
    let line = view.state.doc.lineAt(visible.from);
    for (;;) {
      const selected = view.state.selection.ranges.some(
        (range) =>
          !range.empty && range.from <= line.to && range.to >= line.from,
      );
      if (!selected && (line.to < active.from || line.from > active.to))
        ranges.push(UNFOCUSED_LINE_DECO.range(line.from));
      if (line.to >= visible.to || line.number === view.state.doc.lines) break;
      line = view.state.doc.line(line.number + 1);
    }
  }
  return Decoration.set(ranges, true);
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    activeRange: { from: number; to: number } | null = null;
    hadNonEmptySelection = false;
    staleFocus = false;
    timer: ReturnType<typeof setTimeout> | null = null;
    userScrollUntil = 0;
    pointerGlance = false;
    constructor(readonly view: EditorView) {
      if (view.state.facet(modes).focusMode) {
        this.activeRange = activeParagraph(view);
        this.hadNonEmptySelection = hasNonEmptySelection(view);
        this.decorations = focusDecorations(view, this.activeRange);
      } else {
        this.decorations = Decoration.none;
      }
    }
    update(update: ViewUpdate) {
      const changed =
        update.startState.facet(modes) !== update.state.facet(modes);
      const focusOn = update.state.facet(modes).focusMode;
      const typewriterOn = update.state.facet(modes).typewriterMode;
      const turnedTypewriterOn =
        changed && typewriterOn && !update.startState.facet(modes).typewriterMode;
      if (!focusOn) {
        if (changed || this.staleFocus) {
          this.decorations = Decoration.none;
          this.activeRange = null;
          this.hadNonEmptySelection = false;
          this.staleFocus = false;
        }
      } else if (this.view.compositionStarted) {
        if (update.docChanged) {
          this.decorations = this.decorations.map(update.changes);
        }
        if (
          changed ||
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.staleFocus = true;
        }
      } else if (
        this.staleFocus ||
        update.docChanged ||
        update.viewportChanged ||
        changed ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.staleFocus = false;
        this.activeRange = activeParagraph(this.view);
        this.hadNonEmptySelection = hasNonEmptySelection(this.view);
        this.decorations = focusDecorations(this.view, this.activeRange);
      } else if (update.selectionSet) {
        const nextActive = activeParagraph(this.view);
        const nextNonEmpty = hasNonEmptySelection(this.view);
        if (
          nextNonEmpty ||
          this.hadNonEmptySelection ||
          !this.activeRange ||
          this.activeRange.from !== nextActive.from ||
          this.activeRange.to !== nextActive.to
        ) {
          this.activeRange = nextActive;
          this.hadNonEmptySelection = nextNonEmpty;
          this.decorations = focusDecorations(this.view, nextActive);
        }
      }
      if (!typewriterOn) {
        this.pointerGlance = false;
        this.clearTimer();
        return;
      }
      if (turnedTypewriterOn) {
        this.pointerGlance = false;
      }
      const isPointerSelect =
        update.transactions.length > 0 &&
        update.transactions.every((tr) => tr.isUserEvent("select.pointer"));
      const isKeyboardOrEdit = update.transactions.some(
        (tr) =>
          tr.isUserEvent("input") ||
          tr.isUserEvent("delete") ||
          tr.isUserEvent("select.keyboard") ||
          tr.isUserEvent("undo") ||
          tr.isUserEvent("redo"),
      );
      if (isPointerSelect) {
        this.pointerGlance = true;
        this.clearTimer();
        return;
      }
      if (isKeyboardOrEdit) {
        this.pointerGlance = false;
      } else if (this.pointerGlance && !turnedTypewriterOn) {
        return;
      }
      if (
        !(update.docChanged || update.selectionSet || turnedTypewriterOn) ||
        this.view.compositionStarted ||
        this.view.composing ||
        Date.now() < this.userScrollUntil
      )
        return;
      this.clearTimer();
      this.timer = setTimeout(() => {
        this.timer = null;
        if (
          !this.view.hasFocus ||
          this.view.compositionStarted ||
          this.view.composing ||
          this.pointerGlance ||
          Date.now() < this.userScrollUntil ||
          !this.view.state.facet(modes).typewriterMode
        )
          return;
        this.view.dispatch({
          effects: EditorView.scrollIntoView(
            this.view.state.selection.main.head,
            { y: "center" },
          ),
        });
      }, 0);
    }
    clearTimer() {
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = null;
    }
    pauseScroll() {
      this.userScrollUntil = Date.now() + 800;
      this.clearTimer();
    }
    beginPointerGlance() {
      this.pointerGlance = true;
      this.clearTimer();
    }
    endPointerGlance(event: KeyboardEvent) {
      if (
        event.key === "Shift" ||
        event.key === "Control" ||
        event.key === "Alt" ||
        event.key === "Meta"
      ) {
        return;
      }
      this.pointerGlance = false;
    }
    destroy() {
      this.clearTimer();
    }
  },
  {
    decorations: (value) => value.decorations,
    eventHandlers: {
      wheel() {
        this.pauseScroll();
      },
      pointerdown() {
        this.beginPointerGlance();
      },
      touchstart() {
        this.pauseScroll();
      },
      keydown(event) {
        this.endPointerGlance(event);
      },
    },
  },
);

const writingTheme = EditorView.theme({
  ".cm-nicole-unfocused": {
    opacity: "0.38",
    transition: "opacity var(--motion-duration-enter) var(--ease-out-soft)",
  },
  "&.cm-nicole-typewriter .cm-content": {
    paddingTop: "min(35vh, 300px)",
    paddingBottom: "min(35vh, 300px)",
  },
  "@media (prefers-reduced-motion: reduce)": {
    ".cm-nicole-unfocused": {
      transition: "none",
    },
  },
});

export function writingExtensions(
  value: WritingModeOptions = { focusMode: false, typewriterMode: false },
): Extension {
  return [
    modes.of(value),
    plugin,
    EditorView.editorAttributes.of({
      class: `${value.focusMode ? "cm-nicole-focus" : ""} ${value.typewriterMode ? "cm-nicole-typewriter" : ""}`,
    }),
    writingTheme,
  ];
}
