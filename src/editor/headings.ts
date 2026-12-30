import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import type { ResumableScanState } from "./headings-scanner";
import { frontmatterEnd } from "./markdown-context";

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
interface HeadingNode {
  readonly name: string; readonly from: number; readonly to: number;
  readonly firstChild: HeadingNode | null; readonly nextSibling: HeadingNode | null;
}
export interface DocumentHeading { level: HeadingLevel; text: string; position: number; line: number }
export interface HeadingExtraction { headings: DocumentHeading[]; complete: boolean }

const HEADING_NODE = /^(?:ATXHeading|SetextHeading)([1-6])$/;

type HeadingCacheEntry =
  | { readonly complete: true; readonly source: "tree" | "scan"; readonly headings: readonly DocumentHeading[] }
  | { readonly complete: false; readonly scan: ResumableScanState };

const headingCache = new WeakMap<Text, HeadingCacheEntry>();
let scannerModule: typeof import("./headings-scanner") | null = null;
let scannerPromise: Promise<void> | null = null;

export function loadHeadingScanner(): Promise<void> {
  if (scannerModule) return Promise.resolve();
  return (scannerPromise ??= import("./headings-scanner")
    .then((mod) => { scannerModule = mod; scannerPromise = null; })
    .catch((err) => { scannerPromise = null; throw err; }));
}

export const pendingHeadingScanner = (): Promise<void> | null => (scannerModule === null ? scannerPromise : null);

function headerMarks(node: HeadingNode): HeadingNode[] {
  const marks: HeadingNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) if (c.name === "HeaderMark") marks.push(c);
  return marks;
}

function atxText(state: EditorState, node: HeadingNode): string {
  const marks = headerMarks(node);
  return state.doc.sliceString(marks[0]?.to ?? node.from, marks.length > 1 ? marks[marks.length - 1]!.from : node.to).trim();
}

function setextText(state: EditorState, node: HeadingNode): string {
  const { doc } = state;
  const underline = headerMarks(node)[0];
  const firstLine = doc.lineAt(node.from);
  const lastLine = underline ? doc.lineAt(underline.from).number - 1 : doc.lineAt(node.to).number;
  const quoteEndByLine = new Map<number, number>();
  if (lastLine > firstLine.number) {
    const stack: HeadingNode[] = [];
    for (let c = node.firstChild; c; c = c.nextSibling) stack.push(c);
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur.name === "QuoteMark") {
        const ln = doc.lineAt(cur.from).number;
        if (cur.to > (quoteEndByLine.get(ln) ?? 0)) quoteEndByLine.set(ln, cur.to);
      }
      for (let c = cur.firstChild; c; c = c.nextSibling) stack.push(c);
    }
  }
  const parts: string[] = [];
  for (let ln = firstLine.number; ln <= lastLine; ln++) {
    const line = ln === firstLine.number ? firstLine : doc.line(ln);
    parts.push(doc.sliceString(ln === firstLine.number ? node.from : (quoteEndByLine.get(ln) ?? line.from), line.to).trim());
  }
  return parts.join(" ").trim();
}

export function readHeadingsFromTree(state: EditorState, tree: Tree): DocumentHeading[] {
  const headings: DocumentHeading[] = [];
  const metadataEnd = frontmatterEnd(state) ?? 0;
  tree.iterate({
    enter(node) {
      if (node.name !== "Document" && node.from < metadataEnd) return false;
      const match = HEADING_NODE.exec(node.name);
      if (!match) return;
      const line = state.doc.lineAt(node.from);
      headings.push({
        level: Number(match[1]) as HeadingLevel,
        text: node.name.startsWith("ATX") ? atxText(state, node.node) : setextText(state, node.node),
        position: line.from, line: line.number,
      });
      return false;
    },
  });
  return headings;
}

export function extractHeadingsWithStatus(state: EditorState, timeoutMs = 250): HeadingExtraction {
  const cached = headingCache.get(state.doc);
  if (cached?.complete && cached.source === "tree") return { headings: [...cached.headings], complete: true };
  const existing = syntaxTree(state), docLength = state.doc.length;
  if (existing.length >= docLength && syntaxTreeAvailable(state, docLength)) {
    const headings = readHeadingsFromTree(state, existing);
    headingCache.set(state.doc, { complete: true, source: "tree", headings });
    return { headings: [...headings], complete: true };
  }
  if (cached?.complete) return { headings: [...cached.headings], complete: true };
  if (timeoutMs <= 0 || !scannerModule) {
    if (timeoutMs > 0) void loadHeadingScanner().catch(() => {});
    return { headings: readHeadingsFromTree(state, existing), complete: false };
  }
  const scan = cached ? cached.scan : scannerModule.createHeadingScanState(state.doc);
  const complete = scannerModule.advanceHeadingScan(state.doc, scan, timeoutMs);
  headingCache.set(state.doc, complete ? { complete: true, source: "scan", headings: scan.headings } : { complete: false, scan });
  return { headings: [...scan.headings], complete };
}
