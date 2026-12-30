import { syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { EditorSelection, Facet, MapMode, StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { classHighlighter } from "@lezer/highlight";
import { editorCompositionBridge, isEditorComposing } from "../composition-state";
import { frontmatterEnd } from "../markdown-context";
import type { EditorMode } from "../types";
import { getViewportWindow, viewportWindowChanged, type ViewportWindow } from "../viewport-window";
import { renderMath, renderMermaid } from "./engines";
import "./rendering.css";
import { calloutHeading } from "./syntax";
import { extraCodeHighlighter } from "./text-utils";

export { frontmatterMarkdown, mathMarkdown } from "./syntax";

export const codeLanguageHighlighting = [syntaxHighlighting(extraCodeHighlighter), syntaxHighlighting(classHighlighter)];

const richMode = Facet.define<EditorMode, EditorMode>({ combine: (values) => values[0] ?? "source" });

export const selectionTouchesRange = (state: EditorState, from: number, to: number): boolean =>
  state.selection.ranges.some((r) => r.from <= to && r.to >= from);

interface ResolvedCalloutHeader {
  readonly blockquoteFrom: number;
  readonly line: { readonly from: number; readonly to: number; readonly number: number };
  readonly markerFrom: number;
  readonly markerTo: number;
  readonly heading: NonNullable<ReturnType<typeof calloutHeading>>;
}

export function resolveCalloutBlockquote(state: EditorState, blockquote: SyntaxNode): ResolvedCalloutHeader | null {
  const quote = blockquote.getChild("QuoteMark");
  const paragraph = quote?.nextSibling;
  if (!quote || paragraph?.name !== "Paragraph") return null;
  const line = state.doc.lineAt(quote.from);
  const markerFrom = paragraph.from;
  if (markerFrom > line.to || state.doc.sliceString(markerFrom, markerFrom + 2) !== "[!") return null;
  const heading = calloutHeading(state.doc.sliceString(markerFrom, line.to));
  return heading ? { blockquoteFrom: blockquote.from, line, markerFrom, markerTo: markerFrom + heading.markerLength, heading } : null;
}

export function resolveCalloutAt(state: EditorState, start: SyntaxNode | null): ResolvedCalloutHeader | null {
  for (let node = start; node; node = node.parent) {
    if (node.name === "Blockquote") {
      const resolved = resolveCalloutBlockquote(state, node);
      if (resolved) return resolved;
    }
  }
  return null;
}

export const richContentReplaces = (state: EditorState, from: number, to: number): boolean =>
  state.facet(richMode) !== "source" && !selectionTouchesRange(state, state.doc.lineAt(from).from, to);

const calloutToggle = StateEffect.define<{ from: number; expanded: boolean; sign: "+" | "-" }>();
type CalloutFolds = ReadonlyMap<number, { expanded: boolean; sign: "+" | "-" }>;
interface FoldedCalloutRange { readonly headerFrom: number; readonly from: number; readonly to: number }
interface RichState {
  decorations: DecorationSet;
  folds: CalloutFolds;
  foldedRanges: readonly FoldedCalloutRange[];
  sensitive: readonly { readonly from: number; readonly to: number; readonly touched: boolean }[];
}

const widgetControllers = new WeakMap<HTMLElement, AbortController>();
const safePosAtDOM = (view: EditorView, dom: HTMLElement): number | null => {
  try { return view.posAtDOM(dom); } catch { return null; }
};

abstract class AbortableWidget extends WidgetType {
  override ignoreEvent() { return true; }
  override destroy(dom: HTMLElement) { widgetControllers.get(dom)?.abort(); widgetControllers.delete(dom); }
}

class RichWidget extends AbortableWidget {
  constructor(
    readonly kind: "math" | "mermaid",
    readonly source: string,
    readonly editOffset: number,
    readonly block: boolean,
    readonly containerPrefix = "",
  ) { super(); }

  override eq(other: RichWidget) {
    return this.kind === other.kind && this.source === other.source && this.editOffset === other.editOffset &&
      this.block === other.block && this.containerPrefix === other.containerPrefix;
  }

  toDOM(view: EditorView): HTMLElement {
    const tag = this.block ? "div" : "span";
    const wrapper = Object.assign(document.createElement(tag), { className: this.block ? "cm-nicole-rich-block" : "cm-nicole-rich-inline" });
    wrapper.setAttribute("data-rich-kind", this.kind);
    if (this.block && this.containerPrefix) {
      wrapper.classList.add("cm-nicole-rich-nested");
      wrapper.style.marginInlineStart = `${this.containerPrefix.replace(/\t/g, "    ").length}ch`;
      if (this.containerPrefix.includes(">")) wrapper.classList.add("cm-nicole-rich-quote");
      const list = /(?:^|[> \t])([-+*]|\d+[.)])[ \t]*$/.exec(this.containerPrefix);
      if (list) {
        const marker = Object.assign(document.createElement("span"), {
          className: "cm-nicole-rich-list-mark", textContent: /^\d/.test(list[1]!) ? list[1]! : "•",
        });
        marker.setAttribute("aria-hidden", "true");
        wrapper.append(marker);
      }
    }
    const preview = Object.assign(document.createElement(tag), { className: "cm-nicole-rich-preview", textContent: this.source });
    const edit = Object.assign(document.createElement("button"), {
      type: "button" as const, className: "cm-nicole-rich-edit", textContent: this.kind === "math" ? "编辑公式" : "编辑图表",
    });
    edit.addEventListener("mousedown", (e) => e.preventDefault());
    edit.addEventListener("click", (e) => {
      e.preventDefault();
      if (widgetControllers.get(wrapper)?.signal.aborted || !wrapper.isConnected) return;
      const pos = safePosAtDOM(view, wrapper);
      if (pos === null) return;
      view.dispatch({
        selection: EditorSelection.cursor(Math.min(view.state.doc.length, Math.max(0, pos + this.editOffset))),
        scrollIntoView: true,
      });
      view.focus();
    });
    wrapper.append(preview, edit);
    const controller = new AbortController();
    widgetControllers.set(wrapper, controller);
    let livePreview: HTMLElement | null = preview, liveView: EditorView | null = view;
    controller.signal.addEventListener("abort", () => { livePreview = liveView = null; }, { once: true });
    const job = this.kind === "math" ? renderMath(this.source, this.block, controller.signal) : renderMermaid(this.source, controller.signal);
    void job.then((html) => {
      if (!controller.signal.aborted && livePreview && liveView) { livePreview.innerHTML = html; liveView.requestMeasure(); }
    }).catch(() => {});
    return wrapper;
  }
}

class CalloutLabel extends WidgetType {
  constructor(readonly label: string) { super(); }
  override eq(other: CalloutLabel) { return this.label === other.label; }
  toDOM() { return Object.assign(document.createElement("span"), { className: "cm-nicole-callout-label", textContent: this.label }); }
}

class CalloutToggle extends AbortableWidget {
  constructor(readonly expanded: boolean, readonly sign: "+" | "-", readonly label: string, readonly showLabel: boolean) { super(); }
  override eq(other: CalloutToggle) {
    return this.expanded === other.expanded && this.sign === other.sign && this.label === other.label && this.showLabel === other.showLabel;
  }
  toDOM(view: EditorView) {
    const button = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: `cm-nicole-callout-toggle${this.showLabel ? " cm-nicole-callout-label" : ""}`,
      textContent: `${this.expanded ? "▾" : "▸"}${this.showLabel ? ` ${this.label}` : ""}`,
    });
    button.setAttribute("aria-expanded", String(this.expanded));
    button.setAttribute("aria-label", `${this.expanded ? "折叠" : "展开"}${this.label}`);
    const controller = new AbortController();
    widgetControllers.set(button, controller);
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", (e) => {
      e.preventDefault();
      if (view.compositionStarted || view.composing) return;
      const doc = view.state.doc;
      view.requestMeasure({
        key: button,
        read: () => {
          if (controller.signal.aborted || !button.isConnected || view.state.doc !== doc) return;
          const pos = safePosAtDOM(view, button);
          if (pos === null) return;
          const resolved = resolveCalloutAt(view.state, syntaxTree(view.state).resolveInner(pos, 1));
          const from = resolved?.markerFrom === pos ? resolved.blockquoteFrom : null;
          if (from === null) return;
          queueMicrotask(() => {
            if (controller.signal.aborted || view.state.doc !== doc || view.compositionStarted || view.composing) return;
            view.dispatch({
              effects: calloutToggle.of({ from, expanded: !this.expanded, sign: this.sign }),
              ...(this.expanded ? { selection: EditorSelection.cursor(from) } : {}),
            });
            view.focus();
          });
        },
      });
    });
    return button;
  }
}

const calloutLineDecorationCache = new Map<string, Decoration>();
function calloutLineDecoration(type: string, isStart: boolean, isEnd: boolean): Decoration {
  const key = `${type}:${isStart ? 1 : 0}:${isEnd ? 1 : 0}`;
  let deco = calloutLineDecorationCache.get(key);
  if (!deco) {
    const cls = [`cm-nicole-callout cm-nicole-callout-${type}`, isStart ? "cm-nicole-callout-start" : "", isEnd ? "cm-nicole-callout-end" : ""].filter(Boolean).join(" ");
    calloutLineDecorationCache.set(key, (deco = Decoration.line({ class: cls })));
  }
  return deco;
}

function buildRichDecorations(
  state: EditorState,
  folds: CalloutFolds,
  window: ViewportWindow | null = getViewportWindow(state),
  previousFoldedRanges: readonly FoldedCalloutRange[] = [],
) {
  const ranges: Range<Decoration>[] = [];
  const foldedRanges: FoldedCalloutRange[] = [];
  const sensitive: { from: number; to: number; touched: boolean }[] = [];
  const recordSensitive = (from: number, to: number): boolean => {
    const touched = selectionTouchesRange(state, from, to);
    sensitive.push({ from, to, touched });
    return touched;
  };
  const joinNodes = (nodes: readonly { from: number; to: number }[]) => nodes.map((b) => state.doc.sliceString(b.from, b.to)).join("");
  const metadataEnd = frontmatterEnd(state) ?? 0;
  const windowStartLine = window === null ? 1 : state.doc.lineAt(window.from).number;
  const windowEndLine = window === null ? state.doc.lines : state.doc.lineAt(window.to).number;
  const tree = syntaxTree(state);
  tree.iterate({
    from: window?.from,
    to: window?.to,
    enter(node) {
      if (node.name !== "Document" && node.from < metadataEnd) return false;
      if (node.name === "InlineMath" || node.name === "BlockMath") {
        const marks = node.node.getChildren("MathMark");
        const bodies = node.node.getChildren("MathText");
        const block = node.name === "BlockMath";
        const from = block ? state.doc.lineAt(node.from).from : node.from;
        if (marks.length !== 2 || !bodies.length || recordSensitive(from, node.to)) return false;
        const content = bodies.find((b) => /\S/.test(state.doc.sliceString(b.from, b.to))) ?? bodies[0]!;
        const editAt = block ? content.from + Math.max(0, state.doc.sliceString(content.from, content.to).search(/\S/)) : content.from;
        ranges.push(Decoration.replace({
          block,
          widget: new RichWidget("math", joinNodes(bodies).trim(), editAt - from, block, block ? state.doc.sliceString(from, node.from) : ""),
        }).range(from, node.to));
        return false;
      }
      if (node.name === "FencedCode") {
        const info = node.node.getChild("CodeInfo");
        if (!info || state.doc.sliceString(info.from, info.to).trim().toLowerCase() !== "mermaid") return false;
        const marks = node.node.getChildren("CodeMark");
        const from = state.doc.lineAt(node.from).from;
        if (marks.length < 2 || recordSensitive(from, node.to)) return false;
        const bodies = node.node.getChildren("CodeText");
        const editAt = bodies.find((b) => /\S/.test(state.doc.sliceString(b.from, b.to)))?.from ?? marks[0]!.to;
        ranges.push(Decoration.replace({
          block: true,
          widget: new RichWidget("mermaid", joinNodes(bodies).trim(), editAt - from, true, state.doc.sliceString(from, node.from)),
        }).range(from, node.to));
        return false;
      }
      if (node.name !== "Blockquote") return;
      const resolved = resolveCalloutBlockquote(state, node.node);
      if (!resolved) return;
      const { line: first, markerFrom, markerTo, heading } = resolved;
      const saved = folds.get(node.from);
      const expanded = heading.fold === null || (saved?.sign === heading.fold ? saved.expanded : heading.fold === "+");
      const bodySelected = !expanded && first.to < node.to ? recordSensitive(first.to + 1, node.to) : false;
      const folded = !expanded && !bodySelected && first.to < node.to;
      const last = state.doc.lineAt(Math.max(node.from, node.to - 1)).number;
      const blockEndsHere = node.to < tree.length || tree.length >= state.doc.length;
      for (let n = Math.max(first.number, windowStartLine); n <= Math.min(folded ? first.number : last, windowEndLine); n++) {
        ranges.push(calloutLineDecoration(heading.type, n === first.number, folded || (n === last && blockEndsHere)).range(state.doc.line(n).from));
      }
      if (window === null || (first.to >= window.from && first.from <= window.to)) {
        const headerSelected = recordSensitive(first.from, first.to);
        if (heading.fold !== null) {
          const widget = new CalloutToggle(!folded, heading.fold, heading.label, !headerSelected);
          ranges.push(headerSelected ? Decoration.widget({ widget, side: -1 }).range(markerFrom) : Decoration.replace({ widget }).range(markerFrom, markerTo));
        } else if (!headerSelected) {
          ranges.push(Decoration.replace({ widget: new CalloutLabel(heading.label) }).range(markerFrom, markerTo));
        }
      }
      if (folded) {
        foldedRanges.push({ headerFrom: first.from, from: first.to, to: node.to });
        ranges.push(Decoration.replace({ block: true }).range(first.to, node.to));
        return false;
      }
    },
  });
  if (window !== null) {
    for (const carried of previousFoldedRanges) {
      if (
        (carried.to < window.from || carried.headerFrom > window.to) &&
        carried.from < carried.to && carried.to <= state.doc.length &&
        !recordSensitive(carried.from + 1, carried.to)
      ) {
        foldedRanges.push(carried);
        ranges.push(Decoration.replace({ block: true }).range(carried.from, carried.to));
      }
    }
  }
  return { decorations: Decoration.set(ranges, true), foldedRanges, sensitive };
}

export function createRichRenderingExtensions(options: { mode: EditorMode }): Extension {
  if (options.mode === "source") return [];
  const field = StateField.define<RichState>({
    create: (state) => {
      const folds = new Map();
      return { folds, ...buildRichDecorations(state, folds) };
    },
    update(value, tr) {
      const wasComposing = isEditorComposing(tr.startState), composing = isEditorComposing(tr.state);
      let refresh = false;
      let { folds, foldedRanges } = value;
      if (tr.docChanged) {
        const mapped = new Map<number, { expanded: boolean; sign: "+" | "-" }>();
        for (const [from, saved] of folds) {
          const at = tr.changes.mapPos(from, 1, MapMode.TrackDel);
          if (at !== null) mapped.set(at, saved);
        }
        folds = mapped;
        foldedRanges = foldedRanges.flatMap((range) => {
          let touched = false;
          tr.changes.iterChangedRanges((fromA, toA) => { if (fromA <= range.to && toA >= range.headerFrom) touched = true; });
          if (touched) return [];
          const headerFrom = tr.changes.mapPos(range.headerFrom, 1, MapMode.TrackDel);
          const from = tr.changes.mapPos(range.from, 1, MapMode.TrackDel);
          const to = tr.changes.mapPos(range.to, -1, MapMode.TrackDel);
          return headerFrom !== null && from !== null && to !== null && from < to ? [{ headerFrom, from, to }] : [];
        });
      }
      for (const effect of tr.effects) {
        if (effect.is(calloutToggle)) { folds = new Map(folds).set(effect.value.from, effect.value); refresh = true; }
      }
      if (composing) return { ...value, folds, foldedRanges, decorations: tr.docChanged ? value.decorations.map(tr.changes) : value.decorations };
      const touchChanged = tr.selection !== undefined && value.sensitive.some((s) => selectionTouchesRange(tr.state, s.from, s.to) !== s.touched);
      if (wasComposing || refresh || tr.docChanged || viewportWindowChanged(tr) || syntaxTree(tr.startState) !== syntaxTree(tr.state) || touchChanged) {
        return { folds, ...buildRichDecorations(tr.state, folds, getViewportWindow(tr.state), foldedRanges) };
      }
      return folds === value.folds && foldedRanges === value.foldedRanges ? value : { ...value, folds, foldedRanges };
    },
    provide: (f) => EditorView.decorations.from(f, (state) => state.decorations),
  });
  return [editorCompositionBridge, richMode.of(options.mode), field];
}
