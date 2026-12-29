import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import type { ResumableScanState } from "./headings-scanner";
import { frontmatterEnd } from "./markdown-context";

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

interface HeadingNode {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly firstChild: HeadingNode | null;
  readonly nextSibling: HeadingNode | null;
}

export interface DocumentHeading {
  level: HeadingLevel;
  text: string;
  position: number;
  line: number;
}

export interface HeadingExtraction {
  headings: DocumentHeading[];
  complete: boolean;
}

const HEADING_NODE = /^(?:ATXHeading|SetextHeading)([1-6])$/;
const SYNTAX_TREE_TIMEOUT_MS = 250;

type HeadingCacheEntry =
  | {
      readonly complete: true;
      readonly source: "tree" | "scan";
      readonly headings: readonly DocumentHeading[];
    }
  | { readonly complete: false; readonly scan: ResumableScanState };

const headingCache = new WeakMap<Text, HeadingCacheEntry>();

type HeadingScannerModule = typeof import("./headings-scanner");

let scannerModule: HeadingScannerModule | null = null;
let scannerPromise: Promise<void> | null = null;

export function loadHeadingScanner(): Promise<void> {
  if (scannerModule !== null) {
    return Promise.resolve();
  }
  if (scannerPromise === null) {
    scannerPromise = import("./headings-scanner")
      .then((mod) => {
        scannerModule = mod;
        scannerPromise = null;
      })
      .catch((error) => {
        scannerPromise = null;
        throw error;
      });
  }
  return scannerPromise;
}

export function pendingHeadingScanner(): Promise<void> | null {
  return scannerModule === null ? scannerPromise : null;
}

function headerMarks(node: HeadingNode): HeadingNode[] {
  const marks: HeadingNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "HeaderMark") {
      marks.push(child);
    }
  }
  return marks;
}

function atxText(state: EditorState, node: HeadingNode): string {
  const marks = headerMarks(node);
  const start = marks[0]?.to ?? node.from;
  const end = marks.length > 1 ? marks[marks.length - 1]!.from : node.to;
  return state.doc.sliceString(start, end).trim();
}

function collectQuoteMarkEndsByLine(
  doc: Text,
  root: HeadingNode,
  quoteEndByLine: Map<number, number>,
): void {
  const stack: HeadingNode[] = [];
  for (let child = root.firstChild; child; child = child.nextSibling) {
    stack.push(child);
  }
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.name === "QuoteMark") {
      const lineNo = doc.lineAt(current.from).number;
      const prev = quoteEndByLine.get(lineNo) ?? 0;
      if (current.to > prev) quoteEndByLine.set(lineNo, current.to);
    }
    for (let child = current.firstChild; child; child = child.nextSibling) {
      stack.push(child);
    }
  }
}

function setextText(state: EditorState, node: HeadingNode): string {
  const doc = state.doc;
  const underline = headerMarks(node)[0];
  const firstLine = doc.lineAt(node.from);
  const lastContentLine = underline
    ? doc.lineAt(underline.from).number - 1
    : doc.lineAt(node.to).number;
  const quoteEndByLine = new Map<number, number>();
  if (lastContentLine > firstLine.number) {
    collectQuoteMarkEndsByLine(doc, node, quoteEndByLine);
  }
  const parts: string[] = [];
  for (let lineNo = firstLine.number; lineNo <= lastContentLine; lineNo++) {
    const line = lineNo === firstLine.number ? firstLine : doc.line(lineNo);
    const start =
      lineNo === firstLine.number
        ? node.from
        : (quoteEndByLine.get(lineNo) ?? line.from);
    parts.push(doc.sliceString(start, line.to).trim());
  }
  return parts.join(" ").trim();
}

function readHeadingsFromTree(
  state: EditorState,
  tree: Tree,
): DocumentHeading[] {
  const headings: DocumentHeading[] = [];
  const metadataEnd = frontmatterEnd(state) ?? 0;

  tree.iterate({
    enter(node) {
      if (node.name !== "Document" && node.from < metadataEnd) return false;
      const match = HEADING_NODE.exec(node.name);
      if (!match) {
        return;
      }
      const line = state.doc.lineAt(node.from);
      const level = Number(match[1]) as HeadingLevel;
      headings.push({
        level,
        text: node.name.startsWith("ATX")
          ? atxText(state, node.node)
          : setextText(state, node.node),
        position: line.from,
        line: line.number,
      });
      return false;
    },
  });

  return headings;
}

export function extractHeadingsWithStatus(
  state: EditorState,
  timeoutMs = SYNTAX_TREE_TIMEOUT_MS,
): HeadingExtraction {
  const cached = headingCache.get(state.doc);
  if (cached?.complete && cached.source === "tree") {
    return { headings: [...cached.headings], complete: true };
  }

  const existing = syntaxTree(state);
  const docLength = state.doc.length;
  if (existing.length >= docLength && syntaxTreeAvailable(state, docLength)) {
    const headings = readHeadingsFromTree(state, existing);
    headingCache.set(state.doc, { complete: true, source: "tree", headings });
    return { headings: [...headings], complete: true };
  }

  if (cached?.complete) {
    return { headings: [...cached.headings], complete: true };
  }
  if (timeoutMs <= 0) {
    return { headings: readHeadingsFromTree(state, existing), complete: false };
  }

  if (scannerModule === null) {
    void loadHeadingScanner().catch(() => {});
    return { headings: readHeadingsFromTree(state, existing), complete: false };
  }

  const scan: ResumableScanState =
    cached !== undefined
      ? cached.scan
      : scannerModule.createHeadingScanState(state.doc);

  const done = scannerModule.advanceHeadingScan(state.doc, scan, timeoutMs);
  if (done) {
    headingCache.set(state.doc, {
      complete: true,
      source: "scan",
      headings: scan.headings,
    });
    return { headings: [...scan.headings], complete: true };
  }
  headingCache.set(state.doc, { complete: false, scan });
  return { headings: [...scan.headings], complete: false };
}
