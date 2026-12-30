import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { scanFrontmatterLines, type FrontmatterLineDocument } from "./frontmatter";

const POINT_BLOCK_NODES = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock", "ProcessingInstructionBlock", "BlockMath"]);
const RANGE_EXCLUDED_NODES = new Set([...POINT_BLOCK_NODES, "InlineCode", "InlineMath", "HTMLTag", "Comment", "ProcessingInstruction"]);

const frontmatterCache = new WeakMap<FrontmatterLineDocument, ReturnType<typeof scanFrontmatterLines>>();

export function cachedFrontmatterLines(doc: FrontmatterLineDocument) {
  let block = frontmatterCache.get(doc);
  if (block === undefined) frontmatterCache.set(doc, (block = scanFrontmatterLines(doc)));
  return block;
}

export const frontmatterEnd = (state: EditorState): number | null => {
  const block = cachedFrontmatterLines(state.doc);
  return block?.closed ? block.closingEnd : null;
};

function inExcludedNode(state: EditorState, pos: number, bias: -1 | 1): boolean {
  for (let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, bias); node; node = node.parent) {
    if (node.name === "InlineCode" || node.name === "InlineMath") {
      if (node.from < pos && pos < node.to) return true;
    } else if (POINT_BLOCK_NODES.has(node.name) && node.from <= pos && (pos < node.to || (pos === state.doc.length && node.to === pos))) {
      return true;
    }
  }
  return false;
}

export function inExcludedContext(state: EditorState, pos: number): boolean {
  const end = frontmatterEnd(state);
  return (end !== null && pos < end) || inExcludedNode(state, pos, 1) || (pos === state.doc.length && inExcludedNode(state, pos, -1));
}

export function rangeInOrdinaryBody(state: EditorState, from: number, to: number, options: { allowInlineCode?: boolean } = {}): boolean {
  const end = frontmatterEnd(state);
  if (end !== null && from < end) return false;
  const tree = ensureSyntaxTree(state, to, 20);
  if (!tree) return false;
  let ordinary = true;
  tree.iterate({
    from,
    to,
    enter: (node) => {
      if (!ordinary) return false;
      if (options.allowInlineCode && node.name === "InlineCode") return;
      if (RANGE_EXCLUDED_NODES.has(node.name) && node.from < to && node.to > from) { ordinary = false; return false; }
    },
  });
  return ordinary;
}
