import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import {
  scanFrontmatterLines,
  type FrontmatterLineDocument,
} from "./frontmatter";

const POINT_BLOCK_NODES = new Set(["FencedCode", "CodeBlock", "HTMLBlock"]);

const RANGE_EXCLUDED_NODES = new Set([
  "FencedCode",
  "CodeBlock",
  "HTMLBlock",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "InlineCode",
  "HTMLTag",
  "Comment",
  "ProcessingInstruction",
]);

type CachedFrontmatter = ReturnType<typeof scanFrontmatterLines>;

const frontmatterBlockCache = new WeakMap<
  FrontmatterLineDocument,
  CachedFrontmatter
>();

export function cachedFrontmatterLines(
  doc: FrontmatterLineDocument,
): CachedFrontmatter {
  const cached = frontmatterBlockCache.get(doc);
  if (cached !== undefined) return cached;
  const block = scanFrontmatterLines(doc);
  frontmatterBlockCache.set(doc, block);
  return block;
}

export function frontmatterEnd(state: EditorState): number | null {
  const block = cachedFrontmatterLines(state.doc);
  return block?.closed ? block.closingEnd : null;
}

function inExcludedNode(
  state: EditorState,
  position: number,
  bias: -1 | 1,
): boolean {
  let node = syntaxTree(state).resolveInner(position, bias);
  for (;;) {
    if (node.name === "InlineCode") {
      if (node.from < position && position < node.to) return true;
    } else if (
      POINT_BLOCK_NODES.has(node.name) &&
      node.from <= position &&
      (position < node.to ||
        (position === state.doc.length && node.to === position))
    ) {
      return true;
    }
    if (!node.parent) return false;
    node = node.parent;
  }
}

export function inExcludedContext(
  state: EditorState,
  position: number,
): boolean {
  const frontmatter = frontmatterEnd(state);
  if (frontmatter !== null && position < frontmatter) return true;

  if (inExcludedNode(state, position, 1)) return true;
  return position === state.doc.length
    ? inExcludedNode(state, position, -1)
    : false;
}

export function rangeInOrdinaryBody(
  state: EditorState,
  from: number,
  to: number,
  options: { allowInlineCode?: boolean } = {},
): boolean {
  const frontmatter = frontmatterEnd(state);
  if (frontmatter !== null && from < frontmatter) return false;

  const tree = ensureSyntaxTree(state, to, 20);
  if (tree === null) return false;
  let ordinary = true;
  tree.iterate({
    from,
    to,
    enter: (node) => {
      if (!ordinary) return false;
      if (options.allowInlineCode && node.name === "InlineCode") return;
      if (!RANGE_EXCLUDED_NODES.has(node.name)) return;
      if (node.from < to && node.to > from) {
        ordinary = false;
        return false;
      }
    },
  });
  return ordinary;
}
