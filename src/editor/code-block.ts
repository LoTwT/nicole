import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, RectangleMarker, ViewPlugin, layer, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { composingDecorationPlugin } from "./composition-state";
import { frontmatterEnd } from "./markdown-context";
import { richContentReplaces } from "./rendering";

interface CodeBlockChunk { from: number; to: number; startsBlock: boolean; endsBlock: boolean }

const SIDE_MARGIN = 16;
const CODE_LINE_DECO = Decoration.line({ class: "cm-nicole-code-line" });

export function collectCodeBlocks(
  view: EditorView,
  tree = syntaxTree(view.state),
): { decorations: DecorationSet; chunks: readonly CodeBlockChunk[] } {
  const { state } = view;
  const metadataEnd = frontmatterEnd(state) ?? 0;
  const treeComplete = tree.length >= state.doc.length;
  const lines: number[] = [];
  const chunks: CodeBlockChunk[] = [];

  for (const visible of view.visibleRanges) {
    if (visible.from >= visible.to) continue;
    const visibleFirst = state.doc.lineAt(visible.from).number;
    const visibleLast = state.doc.lineAt(visible.to - 1).number;
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter: (node) => {
        if (node.name !== "Document" && node.from < metadataEnd) return false;
        if (node.name !== "FencedCode" && node.name !== "CodeBlock") return;
        const info = node.node.getChild("CodeInfo");
        if (
          node.name === "FencedCode" && node.node.getChildren("CodeMark").length >= 2 && info &&
          state.doc.sliceString(info.from, info.to).trim().toLowerCase() === "mermaid" &&
          richContentReplaces(state, node.from, node.to)
        ) {
          return false;
        }
        const blockFirst = state.doc.lineAt(node.from).number;
        const blockLast = state.doc.lineAt(Math.max(node.from, node.to - 1)).number;
        const first = Math.max(blockFirst, visibleFirst), last = Math.min(blockLast, visibleLast);
        if (last < first) return false;
        for (let n = first; n <= last; n++) lines.push(state.doc.line(n).from);
        chunks.push({
          from: state.doc.line(first).from, to: state.doc.line(last).to,
          startsBlock: first === blockFirst, endsBlock: last === blockLast && (node.to < tree.length || treeComplete),
        });
        return false;
      },
    });
  }

  lines.sort((a, b) => a - b);
  const builder = new RangeSetBuilder<Decoration>();
  for (const from of lines) builder.add(from, from, CODE_LINE_DECO);
  return { decorations: builder.finish(), chunks };
}

export const codeBlockPlugin = composingDecorationPlugin<readonly CodeBlockChunk[]>({
  create: (view) => { const b = collectCodeBlocks(view); return { decorations: b.decorations, state: b.chunks }; },
  mapOnCompose: (u, chunks) =>
    chunks.map((c) => ({ ...c, from: u.changes.mapPos(c.from, 1), to: u.changes.mapPos(c.to, -1) })).filter((c) => c.from <= c.to),
  shouldRebuild: (u) => u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state),
  rebuild: (u) => { const b = collectCodeBlocks(u.view); return { decorations: b.decorations, state: b.chunks }; },
});

export const codeBlockBackground = layer({
  above: false,
  class: "cm-nicole-code-bg-layer",
  update: (u) => u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state),
  markers(view) {
    const chunks = view.plugin(codeBlockPlugin)?.state ?? [];
    if (!chunks.length) return [];
    const content = view.contentDOM.getBoundingClientRect(), scroller = view.scrollDOM.getBoundingClientRect();
    const baseLeft = scroller.left - view.scrollDOM.scrollLeft * view.scaleX;
    const baseTop = scroller.top - view.scrollDOM.scrollTop * view.scaleY;
    const contentTop = content.top + view.documentPadding.top, right = content.right - SIDE_MARGIN;
    return chunks.map((chunk) => {
      const first = view.lineBlockAt(chunk.from), last = view.lineBlockAt(chunk.to);
      const left = (view.coordsAtPos(chunk.from, 1)?.left ?? content.left + 32) - SIDE_MARGIN;
      const cls = ["cm-nicole-code-bg", chunk.startsBlock ? "cm-nicole-code-bg-start" : "", chunk.endsBlock ? "cm-nicole-code-bg-end" : ""].filter(Boolean).join(" ");
      return new RectangleMarker(cls, left - baseLeft, contentTop + first.top - baseTop, Math.max(0, right - left), last.bottom - first.top);
    });
  },
});

export const selectionLayerClip = ViewPlugin.fromClass(
  class {
    private readonly req = {
      read: (view: EditorView): { left: number; right: number } | null => {
        if (!view.scrollDOM.querySelector(".cm-selectionLayer")) return null;
        const content = view.contentDOM.getBoundingClientRect();
        if (content.width <= 0) return null;
        const baseLeft = view.scrollDOM.getBoundingClientRect().left - view.scrollDOM.scrollLeft * view.scaleX;
        return { left: content.left - baseLeft + SIDE_MARGIN, right: content.right - baseLeft - SIDE_MARGIN };
      },
      write: (geom: { left: number; right: number } | null, view: EditorView) => {
        const layerEl = geom ? view.scrollDOM.querySelector<HTMLElement>(".cm-selectionLayer") : null;
        if (!geom || !layerEl) return;
        const left = geom.left, right = Math.max(left, geom.right);
        const clip = `polygon(${left}px -1e7px, ${right}px -1e7px, ${right}px 1e7px, ${left}px 1e7px)`;
        if (layerEl.style.clipPath !== clip) layerEl.style.clipPath = clip;
      },
    };
    constructor(view: EditorView) { view.requestMeasure(this.req); }
    update(u: ViewUpdate) { if (u.geometryChanged || u.viewportChanged) u.view.requestMeasure(this.req); }
  },
);
