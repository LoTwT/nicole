import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  RectangleMarker,
  ViewPlugin,
  layer,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

import { frontmatterEnd } from "./markdown-context";
import { richContentReplaces } from "./rendering";

interface CodeBlockChunk {
  from: number;
  to: number;
  startsBlock: boolean;
  endsBlock: boolean;
}

const CODE_BLOCK_SIDE_MARGIN = 16;

export function collectCodeBlocks(
  view: EditorView,
  tree = syntaxTree(view.state),
): {
  decorations: DecorationSet;
  chunks: readonly CodeBlockChunk[];
} {
  const { state } = view;
  const metadataEnd = frontmatterEnd(state) ?? 0;
  const treeComplete = tree.length >= state.doc.length;
  const lines: { from: number; decoration: Decoration }[] = [];
  const chunks: CodeBlockChunk[] = [];
  const codeLine = Decoration.line({ class: "cm-nicole-code-line" });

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
          node.name === "FencedCode" &&
          node.node.getChildren("CodeMark").length >= 2 &&
          info &&
          state.doc.sliceString(info.from, info.to).trim().toLowerCase() ===
            "mermaid" &&
          richContentReplaces(state, node.from, node.to)
        ) {
          return false;
        }
        const blockFirst = state.doc.lineAt(node.from).number;
        const blockLast = state.doc.lineAt(
          Math.max(node.from, node.to - 1),
        ).number;
        const first = Math.max(blockFirst, visibleFirst);
        const last = Math.min(blockLast, visibleLast);
        if (last < first) return false;

        for (let number = first; number <= last; number++) {
          const line = state.doc.line(number);
          lines.push({ from: line.from, decoration: codeLine });
        }
        chunks.push({
          from: state.doc.line(first).from,
          to: state.doc.line(last).to,
          startsBlock: first === blockFirst,
          endsBlock:
            last === blockLast && (node.to < tree.length || treeComplete),
        });
        return false;
      },
    });
  }

  lines.sort((a, b) => a.from - b.from);
  const builder = new RangeSetBuilder<Decoration>();
  for (const line of lines) {
    builder.add(line.from, line.from, line.decoration);
  }
  return { decorations: builder.finish(), chunks };
}

export const codeBlockPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    chunks: readonly CodeBlockChunk[];
    private stale = false;

    constructor(view: EditorView) {
      const built = collectCodeBlocks(view);
      this.decorations = built.decorations;
      this.chunks = built.chunks;
    }

    update(update: ViewUpdate) {
      const treeChanged =
        syntaxTree(update.startState) !== syntaxTree(update.state);
      const rebuild =
        update.docChanged || update.viewportChanged || treeChanged;

      if (update.view.compositionStarted) {
        if (update.docChanged) {
          this.decorations = this.decorations.map(update.changes);
          this.chunks = this.chunks
            .map((chunk) => ({
              ...chunk,
              from: update.changes.mapPos(chunk.from, 1),
              to: update.changes.mapPos(chunk.to, -1),
            }))
            .filter((chunk) => chunk.from <= chunk.to);
        }
        this.stale ||= rebuild;
        return;
      }

      if (this.stale || rebuild) {
        this.stale = false;
        const built = collectCodeBlocks(update.view);
        this.decorations = built.decorations;
        this.chunks = built.chunks;
      }
    }
  },
  { decorations: (value) => value.decorations },
);

export const codeBlockBackground = layer({
  above: false,
  class: "cm-nicole-code-bg-layer",
  update(update) {
    return (
      update.docChanged ||
      update.viewportChanged ||
      syntaxTree(update.startState) !== syntaxTree(update.state)
    );
  },
  markers(view) {
    const chunks = view.plugin(codeBlockPlugin)?.chunks ?? [];
    if (chunks.length === 0) return [];
    const content = view.contentDOM.getBoundingClientRect();
    const scroller = view.scrollDOM.getBoundingClientRect();
    const baseLeft = scroller.left - view.scrollDOM.scrollLeft * view.scaleX;
    const baseTop = scroller.top - view.scrollDOM.scrollTop * view.scaleY;
    const contentTop = content.top + view.documentPadding.top;
    const right = content.right - CODE_BLOCK_SIDE_MARGIN;
    const markers: RectangleMarker[] = [];

    for (const chunk of chunks) {
      const first = view.lineBlockAt(chunk.from);
      const last = view.lineBlockAt(chunk.to);
      const textLeft =
        view.coordsAtPos(chunk.from, 1)?.left ?? content.left + 32;
      const left = textLeft - CODE_BLOCK_SIDE_MARGIN;
      const className = [
        "cm-nicole-code-bg",
        chunk.startsBlock ? "cm-nicole-code-bg-start" : "",
        chunk.endsBlock ? "cm-nicole-code-bg-end" : "",
      ]
        .filter(Boolean)
        .join(" ");
      markers.push(
        new RectangleMarker(
          className,
          left - baseLeft,
          contentTop + first.top - baseTop,
          Math.max(0, right - left),
          last.bottom - first.top,
        ),
      );
    }
    return markers;
  },
});

interface SelectionClipGeometry {
  left: number;
  right: number;
}

export const selectionLayerClip = ViewPlugin.fromClass(
  class {
    private readonly request = {
      read: (view: EditorView): SelectionClipGeometry | null => {
        const layerElement =
          view.scrollDOM.querySelector<HTMLElement>(".cm-selectionLayer");
        if (!layerElement) return null;
        const content = view.contentDOM.getBoundingClientRect();
        const scroller = view.scrollDOM.getBoundingClientRect();
        const baseLeft = scroller.left - view.scrollDOM.scrollLeft * view.scaleX;
        if (content.width <= 0) return null;
        return {
          left: content.left - baseLeft + CODE_BLOCK_SIDE_MARGIN,
          right: content.right - baseLeft - CODE_BLOCK_SIDE_MARGIN,
        };
      },
      write: (geometry: SelectionClipGeometry | null, view: EditorView) => {
        if (!geometry) return;
        const layerElement =
          view.scrollDOM.querySelector<HTMLElement>(".cm-selectionLayer");
        if (!layerElement) return;
        const left = geometry.left;
        const right = Math.max(left, geometry.right);
        const clip = `polygon(${left}px -1e7px, ${right}px -1e7px, ${right}px 1e7px, ${left}px 1e7px)`;
        if (layerElement.style.clipPath !== clip) {
          layerElement.style.clipPath = clip;
        }
      },
    };

    constructor(view: EditorView) {
      view.requestMeasure(this.request);
    }

    update(update: ViewUpdate) {
      if (update.geometryChanged || update.viewportChanged) {
        update.view.requestMeasure(this.request);
      }
    }
  },
);
