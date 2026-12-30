import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, StateEffect, type EditorState, type SelectionRange } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { formatImageDestination, formatMarkdownDestination, parseMarkdownDestination } from "../image-url";
import { escapeMarkdownLinkText } from "./paste";
import { splitEdgeWhitespace } from "./whitespace";

export const openLinkEditorEffect = StateEffect.define<null>();
type LinkImageKind = "link" | "image";
export const LINK_IMAGE_POPOVER_WIDTH = 340;
export const LINK_IMAGE_POPOVER_MARGIN = 8;

export interface PopoverAnchor { left: number; right: number; top: number; bottom: number }
export interface PopoverPlacement { left: number; top: number; placement: "above" | "below" }

export function intersectPopoverBounds(host: PopoverAnchor, viewport: { width: number; height: number }): PopoverAnchor | null {
  const left = Math.max(host.left, 0), top = Math.max(host.top, 0);
  const right = Math.min(host.right, viewport.width), bottom = Math.min(host.bottom, viewport.height);
  return right <= left || bottom <= top ? null : { left, right, top, bottom };
}

export function placePopover(
  anchor: Pick<PopoverAnchor, "left" | "top" | "bottom">,
  size: { width: number; height: number },
  bounds: PopoverAnchor,
  options: { margin?: number; gap?: number } = {},
): PopoverPlacement {
  const margin = options.margin ?? LINK_IMAGE_POPOVER_MARGIN, gap = options.gap ?? 4;
  const leftLimit = bounds.left + margin, rightLimit = bounds.right - margin;
  const topLimit = bounds.top + margin, bottomLimit = bounds.bottom - margin;
  const width = Math.min(size.width, Math.max(0, rightLimit - leftLimit));
  const left = Math.min(Math.max(anchor.left, leftLimit), Math.max(leftLimit, rightLimit - width));
  const below = anchor.bottom + gap, above = anchor.top - gap - size.height;
  const flip = below + size.height > bottomLimit && above >= topLimit;
  const top = flip ? above : below + size.height > bottomLimit ? Math.max(topLimit, bottomLimit - size.height) : below;
  return { left, top: Math.max(topLimit, top), placement: flip ? "above" : "below" };
}

export const placeLinkImagePopover = (
  anchor: PopoverAnchor,
  size: { width: number; height: number },
  bounds: PopoverAnchor,
  margin = LINK_IMAGE_POPOVER_MARGIN,
): PopoverPlacement => placePopover(anchor, size, bounds, { margin, gap: 4 });

interface InlineTarget<K extends LinkImageKind = LinkImageKind> {
  kind: K;
  from: number; to: number;
  textFrom: number; textTo: number;
  urlFrom: number; urlTo: number;
  text: string; url: string; urlSource: string;
  hasTitle: boolean;
}

function inlineTarget(state: EditorState, node: { name: string; from: number; to: number; node: any }): InlineTarget | null {
  if (node.name !== "Link" && node.name !== "Image") return null;
  const [open, close, parenOpen, parenClose] = node.node.getChildren("LinkMark");
  if (!open || !close || !parenOpen || !parenClose) return null;
  if (state.sliceDoc(parenOpen.from, parenOpen.to) !== "(" || state.sliceDoc(parenClose.from, parenClose.to) !== ")") return null;
  const url = node.node.getChild("URL");
  const urlFrom = url ? url.from : parenOpen.to, urlTo = url ? url.to : parenClose.from;
  const urlSource = state.sliceDoc(urlFrom, urlTo).trim();
  return {
    kind: node.name === "Image" ? "image" : "link",
    from: node.from, to: node.to, textFrom: open.to, textTo: close.from, urlFrom, urlTo,
    text: state.sliceDoc(open.to, close.from), url: parseMarkdownDestination(urlSource),
    urlSource, hasTitle: node.node.getChild("LinkTitle") !== null,
  };
}

function targetAtBias(state: EditorState, tree: ReturnType<typeof syntaxTree>, pos: number, bias: -1 | 1): InlineTarget | null {
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, bias); node; node = node.parent) {
    const target = inlineTarget(state, node);
    if (target) return target;
  }
  return null;
}

export function inlineTargetAt(state: EditorState, position: number): InlineTarget | null {
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, state.doc.lineAt(position).to), 20) ?? syntaxTree(state);
  return targetAtBias(state, tree, position, 1) ?? targetAtBias(state, tree, position, -1);
}

function inlineTargetInSelection(state: EditorState, range: SelectionRange): InlineTarget | null {
  const start = inlineTargetAt(state, range.from);
  if (start && range.from >= start.from && range.to <= start.to && (!range.empty || (range.head > start.from && range.head < start.to))) {
    return start;
  }
  if (!range.empty) {
    const end = inlineTargetAt(state, Math.max(range.from, range.to - 1));
    if (end && range.from >= end.from && range.to <= end.to) return end;
  }
  return null;
}

interface NewLinkDraft { from: number; to: number; text: string; leading: string; trailing: string }

export function newLinkDraft(state: EditorState, range = state.selection.main): NewLinkDraft {
  const { leading, trailing, core } = splitEdgeWhitespace(state.sliceDoc(range.from, range.to));
  return { from: range.from, to: range.to, text: core.replace(/\s*\n\s*/g, " "), leading, trailing };
}

export function linkEditorTarget(state: EditorState): InlineTarget<"link"> | NewLinkDraft {
  const range = state.selection.main;
  const existing = inlineTargetInSelection(state, range);
  if (existing?.kind === "link") return existing as InlineTarget<"link">;
  return existing?.kind === "image" && range.empty ? newLinkDraft(state, EditorSelection.cursor(existing.to)) : newLinkDraft(state);
}

export interface LinkImageFieldValues { text: string; url: string }

export interface LinkImageEditorSession {
  readonly kind: LinkImageKind;
  readonly isNew: boolean;
  readonly fields: readonly LinkImageFieldValues[];
  readonly initialText: string;
  readonly initialUrl: string;
  readonly preserveEditorFocus: boolean;
  readonly canRemove: boolean;
  readonly valid: boolean;
  anchor(): PopoverAnchor | null;
  hostBounds(): PopoverAnchor | null;
  update(update: ViewUpdate): void;
  complete(values: readonly LinkImageFieldValues[]): boolean;
  remove(): boolean;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

interface SessionTarget extends InlineTarget { isNew: boolean; leading: string; trailing: string; preserveEditorFocus: boolean }

const newSessionTarget = (d: NewLinkDraft, preserveEditorFocus: boolean): SessionTarget => ({
  kind: "link", isNew: true, from: d.from, to: d.to, textFrom: d.from, textTo: d.to,
  urlFrom: d.from, urlTo: d.to, text: d.text, url: "", urlSource: "", hasTitle: false,
  leading: d.leading, trailing: d.trailing, preserveEditorFocus,
});

function sessionTargets(target: InlineTarget | NewLinkDraft | readonly NewLinkDraft[], preserveEditorFocus: boolean): SessionTarget[] {
  if (Array.isArray(target)) return target.map((d) => newSessionTarget(d, preserveEditorFocus));
  return "kind" in target
    ? [{ ...(target as InlineTarget), isNew: false, leading: "", trailing: "", preserveEditorFocus }]
    : [newSessionTarget(target as NewLinkDraft, preserveEditorFocus)];
}

function destinationForTarget(target: SessionTarget, value: string): string {
  const address = parseMarkdownDestination(value);
  return formatMarkdownDestination(target.kind === "image" ? formatImageDestination(address) : address, {
    explicitEmpty: address === "" && target.hasTitle,
  });
}

class EditorLinkImageSession implements LinkImageEditorSession {
  private disposed = false;
  private stillValid = true;
  private listeners = new Set<() => void>();
  private anchorIndex: number;
  private hostObserver: ResizeObserver | null = null;

  constructor(private view: EditorView, private targets: SessionTarget[], anchorIndex: number, private onInvalidate: (s: LinkImageEditorSession) => void) {
    this.anchorIndex = Math.min(Math.max(0, anchorIndex), Math.max(0, targets.length - 1));
    if (typeof ResizeObserver !== "undefined") {
      this.hostObserver = new ResizeObserver(() => { if (this.valid) this.notifyGeometry(); });
      this.hostObserver.observe(view.dom);
    }
  }

  get kind() { return this.targets[0]?.kind ?? "link"; }
  get isNew() { return this.targets.every((t) => t.isNew); }
  get fields(): readonly LinkImageFieldValues[] { return this.targets.map((t) => ({ text: t.text, url: t.url })); }
  get initialText() { return this.targets[0]?.text ?? ""; }
  get initialUrl() { return this.targets[0]?.url ?? ""; }
  get preserveEditorFocus() { return this.targets[0]?.preserveEditorFocus ?? false; }
  get canRemove() { const f = this.targets[0]; return this.targets.length === 1 && Boolean(f && !f.isNew && f.kind === "link"); }
  get valid() { return this.stillValid && !this.disposed; }

  anchor(): PopoverAnchor | null {
    const target = this.valid && this.view.dom.isConnected ? this.targets[this.anchorIndex] : undefined;
    if (!target) return null;
    const from = this.view.coordsAtPos(target.from, 1);
    const to = this.view.coordsAtPos(Math.max(target.from, target.to - 1), -1) ?? from;
    if (!from && !to) return null;
    const a = from ?? to!, b = to ?? from!;
    return { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
  }

  hostBounds(): PopoverAnchor | null {
    if (!this.valid || !this.view.dom.isConnected) return null;
    const r = this.view.dom.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    const docEl = this.view.dom.ownerDocument.documentElement;
    const win = this.view.dom.ownerDocument.defaultView;
    return docEl.clientWidth === 0 && docEl.clientHeight === 0 && win && win.innerWidth > 0 && win.innerHeight > 0
      ? { left: 0, right: win.innerWidth, top: 0, bottom: win.innerHeight }
      : null;
  }

  subscribe(fn: () => void): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notifyGeometry() { for (const fn of [...this.listeners]) fn(); }

  update(update: ViewUpdate) {
    if (!this.valid) return;
    if (update.docChanged) {
      let touched = false;
      update.changes.iterChangedRanges((from, to) => {
        if (this.targets.some((t) => (t.from === t.to ? from <= t.from && t.from <= to : from < t.to && to > t.from))) touched = true;
      });
      if (touched) { this.finish(); this.onInvalidate(this); return; }
      const { changes } = update;
      this.targets = this.targets.map((t) => ({
        ...t,
        from: changes.mapPos(t.from, 1), to: changes.mapPos(t.to, -1),
        textFrom: changes.mapPos(t.textFrom, 1), textTo: changes.mapPos(t.textTo, -1),
        urlFrom: changes.mapPos(t.urlFrom, 1), urlTo: changes.mapPos(t.urlTo, -1),
      }));
    }
    if (update.docChanged || update.viewportChanged || update.geometryChanged) this.notifyGeometry();
  }

  private finish() {
    this.disposed = true;
    this.stillValid = false;
    this.listeners.clear();
    this.hostObserver?.disconnect();
    this.hostObserver = null;
  }

  complete(values: readonly LinkImageFieldValues[]): boolean {
    if (!this.valid || this.view.state.readOnly || values.length !== this.targets.length) return false;
    const { state } = this.view;
    const changes: { from: number; to: number; insert: string }[] = [];
    this.targets.forEach((target, i) => {
      const value = values[i]!;
      const safeText = escapeMarkdownLinkText(value.text);
      if (target.isNew) {
        const replacement = `${target.leading}[${safeText}](${destinationForTarget(target, value.url)})${target.trailing}`;
        if (state.sliceDoc(target.from, target.to) !== replacement) changes.push({ from: target.from, to: target.to, insert: replacement });
        return;
      }
      if (value.text !== target.text && safeText !== target.text) changes.push({ from: target.textFrom, to: target.textTo, insert: safeText });
      if (value.url !== target.url) {
        const url = destinationForTarget(target, value.url);
        if (url !== target.urlSource) changes.push({ from: target.urlFrom, to: target.urlTo, insert: url });
      }
    });
    this.finish();
    if (!changes.length) return true;
    changes.sort((a, b) => a.from - b.from || a.to - b.to);
    const changeSet = state.changes(changes);
    this.view.dispatch({
      changes: changeSet, selection: state.selection.map(changeSet, 1),
      userEvent: "input.format", annotations: isolateHistory.of("full"),
    });
    return true;
  }

  remove(): boolean {
    if (!this.valid || !this.canRemove || this.view.state.readOnly) return false;
    const target = this.targets[0]!;
    const text = this.view.state.sliceDoc(target.textFrom, target.textTo);
    this.finish();
    this.view.dispatch({
      changes: { from: target.from, to: target.to, insert: text },
      selection: { anchor: target.from + text.length },
      userEvent: "input.format", annotations: isolateHistory.of("full"),
    });
    return true;
  }

  dispose() { if (!this.disposed) this.finish(); }
}

export const createLinkImageEditorSession = (
  view: EditorView,
  target: InlineTarget | NewLinkDraft | readonly NewLinkDraft[],
  preserveEditorFocus: boolean,
  onInvalidate: (session: LinkImageEditorSession) => void,
): LinkImageEditorSession =>
  new EditorLinkImageSession(view, sessionTargets(target, preserveEditorFocus), Array.isArray(target) ? view.state.selection.mainIndex : 0, onInvalidate);
