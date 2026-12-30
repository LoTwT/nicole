import type { EditorView } from "@codemirror/view";

export interface ScrollAnchor { source: number; target: number }

function interpolateBy(
  anchors: readonly ScrollAnchor[], value: number, fromKey: "source" | "target", toKey: "source" | "target",
): number {
  const len = anchors.length;
  if (!len) return 0;
  if (value <= anchors[0]![fromKey]) return anchors[0]![toKey];
  const last = anchors[len - 1]!;
  if (value >= last[fromKey]) return last[toKey];
  let low = 1, high = len - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (anchors[mid]![fromKey] < value) low = mid + 1;
    else high = mid;
  }
  const right = anchors[low]!, left = anchors[low - 1]!;
  const dist = right[fromKey] - left[fromKey];
  return left[toKey] + (right[toKey] - left[toKey]) * (dist > 0 ? (value - left[fromKey]) / dist : 0);
}

export const interpolateScroll = (anchors: readonly ScrollAnchor[], source: number): number =>
  interpolateBy(anchors, source, "source", "target");

export function synchronizeReadingScroll(view: EditorView, preview: HTMLElement, sameDocument: boolean): () => void {
  const editor = view.scrollDOM;
  let frame = 0, disposed = false;
  let expected: { element: HTMLElement; top: number } | null = null;
  let anchors: ScrollAnchor[] | null = null;
  let firstChild: Element | null = preview.firstElementChild;
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { anchors = null; });
  observer?.observe(preview);
  if (firstChild) observer?.observe(firstChild);
  const invalidate = () => {
    anchors = null;
    if (observer && preview.firstElementChild !== firstChild) {
      if (firstChild) observer.unobserve(firstChild);
      firstChild = preview.firstElementChild;
      if (firstChild) observer.observe(firstChild);
    }
  };
  const mutations = typeof MutationObserver === "undefined" ? null : new MutationObserver(invalidate);
  mutations?.observe(preview, { subtree: true, childList: true, attributes: true });

  function sourceAnchors(): ScrollAnchor[] {
    if (anchors) return anchors;
    const top = preview.getBoundingClientRect().top, maxLine = view.state.doc.lines;
    const byLine = new Map<number, number>([[1, 0]]);
    for (const el of preview.querySelectorAll<HTMLElement>("[data-source-line]")) {
      const line = Number(el.dataset.sourceLine);
      if (!Number.isFinite(line) || line < 1 || line > maxLine || byLine.has(line) || !el.getClientRects().length) continue;
      byLine.set(line, el.getBoundingClientRect().top - top + preview.scrollTop);
    }
    byLine.set(maxLine + 1, preview.scrollHeight);
    let highTarget = 0;
    return (anchors = [...byLine].sort((a, b) => a[0] - b[0]).map(([source, raw]) => ({
      source, target: (highTarget = Math.max(highTarget, raw)),
    })));
  }

  const blockSpan = (block: { from: number; to: number }) => {
    const first = view.state.doc.lineAt(block.from).number;
    return { first, span: Math.max(1, view.state.doc.lineAt(block.to).number - first + 1) };
  };

  function editorSourceLine(): number {
    const height = editor.scrollTop - view.documentPadding.top;
    if (height < 0) return 1;
    const block = view.lineBlockAtHeight(height), { first, span } = blockSpan(block);
    return first + Math.max(0, Math.min(1, (height - block.top) / Math.max(1, block.height))) * span;
  }

  function editorTop(line: number): number {
    const number = Math.min(view.state.doc.lines, Math.max(1, Math.floor(line)));
    const block = view.lineBlockAt(view.state.doc.line(number).from), { first, span } = blockSpan(block);
    return view.documentPadding.top + block.top + ((line - first) / span) * block.height;
  }

  function scroll(event: Event) {
    const from = event.currentTarget as HTMLElement;
    if (expected?.element === from && Math.abs(from.scrollTop - expected.top) < 1) { expected = null; return; }
    expected = null;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (disposed || !view.dom.isConnected) return;
      const to = from === editor ? preview : editor;
      const positions = sameDocument ? sourceAnchors() : [];
      let top = positions.length > 2
        ? (from === editor ? interpolateScroll(positions, editorSourceLine()) : editorTop(interpolateBy(positions, preview.scrollTop, "target", "source")))
        : (from.scrollHeight > from.clientHeight ? (from.scrollTop / (from.scrollHeight - from.clientHeight)) * (to.scrollHeight - to.clientHeight) : 0);
      top = Math.max(0, Math.min(to.scrollHeight - to.clientHeight, top));
      if (Math.abs(to.scrollTop - top) < 1) return;
      to.scrollTop = top;
      expected = { element: to, top: to.scrollTop };
    });
  }

  const win = typeof window === "undefined" ? null : window;
  editor.addEventListener("scroll", scroll, { passive: true });
  preview.addEventListener("scroll", scroll, { passive: true });
  preview.addEventListener("load", invalidate, true);
  preview.addEventListener("toggle", invalidate, true);
  win?.addEventListener("resize", invalidate);
  return () => {
    disposed = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    mutations?.disconnect();
    editor.removeEventListener("scroll", scroll);
    preview.removeEventListener("scroll", scroll);
    preview.removeEventListener("load", invalidate, true);
    preview.removeEventListener("toggle", invalidate, true);
    win?.removeEventListener("resize", invalidate);
  };
}
