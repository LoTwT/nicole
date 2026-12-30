import { syntaxTree } from "@codemirror/language";
import { Facet, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { composingDecorationPlugin } from "./composition-state";

export interface WritingModeOptions { focusMode: boolean; typewriterMode: boolean }

const modes = Facet.define<WritingModeOptions, WritingModeOptions>({
  combine: (values) => values[0] ?? { focusMode: false, typewriterMode: false },
});

const FOCUS_NODE = /^(?:Paragraph|ATXHeading\d|SetextHeading\d|FencedCode|CodeBlock|ListItem|Table)$/;
const UNFOCUSED_LINE_DECO = Decoration.line({ class: "cm-nicole-unfocused" });

function activeParagraph(view: EditorView): { from: number; to: number } {
  const head = view.state.selection.main.head;
  for (let node = syntaxTree(view.state).resolveInner(head, -1); node; node = node.parent!) {
    if (FOCUS_NODE.test(node.name)) return { from: node.from, to: node.to };
  }
  const line = view.state.doc.lineAt(head);
  return { from: line.from, to: line.to };
}

const hasNonEmptySelection = (view: EditorView) => view.state.selection.ranges.some((r) => !r.empty);

function focusDecorations(view: EditorView, active: { from: number; to: number }): DecorationSet {
  const ranges = [];
  for (const visible of view.visibleRanges) {
    for (let line = view.state.doc.lineAt(visible.from); ; line = view.state.doc.line(line.number + 1)) {
      const selected = view.state.selection.ranges.some((r) => !r.empty && r.from <= line.to && r.to >= line.from);
      if (!selected && (line.to < active.from || line.from > active.to)) ranges.push(UNFOCUSED_LINE_DECO.range(line.from));
      if (line.to >= visible.to || line.number === view.state.doc.lines) break;
    }
  }
  return Decoration.set(ranges, true);
}

interface FocusState { active: { from: number; to: number }; nonEmpty: boolean }

function buildFocus(view: EditorView): { decorations: DecorationSet; state: FocusState | null } {
  if (!view.state.facet(modes).focusMode) return { decorations: Decoration.none, state: null };
  const active = activeParagraph(view);
  return { decorations: focusDecorations(view, active), state: { active, nonEmpty: hasNonEmptySelection(view) } };
}

const focusPlugin = composingDecorationPlugin<FocusState | null>({
  isComposing: (view) => view.compositionStarted && view.state.facet(modes).focusMode,
  create: buildFocus,
  shouldMarkStale: (u) =>
    u.startState.facet(modes) !== u.state.facet(modes) || u.docChanged || u.viewportChanged || u.selectionSet || syntaxTree(u.startState) !== syntaxTree(u.state),
  shouldRebuild: (u, state) => {
    const focusOn = u.state.facet(modes).focusMode;
    const changed = u.startState.facet(modes) !== u.state.facet(modes);
    if (!focusOn) return changed || state !== null;
    if (changed || !state || u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) return true;
    if (!u.selectionSet) return false;
    const next = activeParagraph(u.view);
    return hasNonEmptySelection(u.view) || state.nonEmpty || state.active.from !== next.from || state.active.to !== next.to;
  },
  rebuild: (u) => buildFocus(u.view),
});

const KEYBOARD_OR_EDIT_EVENTS = ["input", "delete", "select.keyboard", "undo", "redo"];
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

const typewriterPlugin = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | null = null;
    userScrollUntil = 0;
    pointerGlance = false;
    constructor(readonly view: EditorView) {}

    update(update: ViewUpdate) {
      const prev = update.startState.facet(modes), curr = update.state.facet(modes);
      if (!curr.typewriterMode) { this.pointerGlance = false; this.clearTimer(); return; }
      const turnedOn = curr !== prev && !prev.typewriterMode;
      if (turnedOn) this.pointerGlance = false;
      if (update.transactions.length > 0 && update.transactions.every((tr) => tr.isUserEvent("select.pointer"))) {
        this.pointerGlance = true;
        this.clearTimer();
        return;
      }
      if (update.transactions.some((tr) => KEYBOARD_OR_EDIT_EVENTS.some((e) => tr.isUserEvent(e)))) this.pointerGlance = false;
      else if (this.pointerGlance && !turnedOn) return;

      if (!(update.docChanged || update.selectionSet || turnedOn) || this.view.compositionStarted || this.view.composing || Date.now() < this.userScrollUntil) {
        return;
      }
      this.clearTimer();
      this.timer = setTimeout(() => {
        this.timer = null;
        if (!this.view.hasFocus || this.view.compositionStarted || this.view.composing || this.pointerGlance || Date.now() < this.userScrollUntil || !this.view.state.facet(modes).typewriterMode) {
          return;
        }
        this.view.dispatch({ effects: EditorView.scrollIntoView(this.view.state.selection.main.head, { y: "center" }) });
      }, 0);
    }

    clearTimer() { if (this.timer !== null) clearTimeout(this.timer); this.timer = null; }
    pauseScroll() { this.userScrollUntil = Date.now() + 800; this.clearTimer(); }
    destroy() { this.clearTimer(); }
  },
  {
    eventHandlers: {
      wheel() { this.pauseScroll(); },
      pointerdown() { this.pointerGlance = true; this.clearTimer(); },
      touchstart() { this.pauseScroll(); },
      keydown(event) { if (!MODIFIER_KEYS.has(event.key)) this.pointerGlance = false; },
    },
  },
);

const writingTheme = EditorView.theme({
  ".cm-nicole-unfocused": { opacity: "0.38", transition: "opacity var(--motion-duration-enter) var(--ease-out-soft)" },
  "&.cm-nicole-typewriter .cm-content": { paddingTop: "min(35vh, 300px)", paddingBottom: "min(35vh, 300px)" },
  "@media (prefers-reduced-motion: reduce)": { ".cm-nicole-unfocused": { transition: "none" } },
});

export const writingExtensions = (value: WritingModeOptions = { focusMode: false, typewriterMode: false }): Extension => [
  modes.of(value), focusPlugin, typewriterPlugin,
  EditorView.editorAttributes.of({ class: `${value.focusMode ? "cm-nicole-focus" : ""} ${value.typewriterMode ? "cm-nicole-typewriter" : ""}` }),
  writingTheme,
];
