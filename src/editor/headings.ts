import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import type { ResumableScanState } from "./headings-scanner";
import { frontmatterEnd } from "./markdown-context";

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** The subset of a Lezer syntax node that heading extraction needs. */
interface HeadingNode {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly firstChild: HeadingNode | null;
  readonly nextSibling: HeadingNode | null;
}

/** One Markdown heading in document order. */
export interface DocumentHeading {
  level: HeadingLevel;
  /** Heading text without the ATX/Setext markers or container prefixes. */
  text: string;
  /** Start of the heading line; jumping to a heading puts the caret here. */
  position: number;
  line: number;
}

export interface HeadingExtraction {
  headings: DocumentHeading[];
  /**
   * False when parsing hit the time budget before reaching the end of the
   * document (or while the large-document scanner chunk is still loading),
   * so headings near the end may still be missing.
   */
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

/**
 * Loads the resumable large-document heading scanner chunk on demand.
 * Concurrent callers share one dynamic import, and a failed load resets the
 * in-flight promise so a subsequent attempt can retry.
 */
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

/**
 * Returns the active scanner load promise while the large-document scanner
 * chunk is in flight, or `null` when it is already loaded or not requested.
 */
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

function setextText(state: EditorState, node: HeadingNode): string {
  const underline = headerMarks(node)[0];
  const end = underline?.from ?? node.to;
  return state.doc
    .sliceString(node.from, end)
    .split("\n")
    .map((line) => line.replace(/^(?:[ \t]*>[ \t]?)+/, "").trim())
    .join(" ")
    .trim();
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

/**
 * Reads ATX and Setext headings from the document.
 *
 * - Reuses cached final headings per immutable CodeMirror `Text` (shallow copy
 *   in O(headings)), preferring an already-complete `syntaxTree(state)` when
 *   available so authoritative parse results always supersede scan caches.
 * - Uses `syntaxTree(state)` directly when it already covers the full document
 *   or when `timeoutMs <= 0`.
 * - For large unparsed documents with a positive budget, lazily loads the
 *   incremental, resumable line-based CommonMark/GFM/BlockMath heading scanner
 *   (`headings-scanner.ts`) without building temporary Lezer trees or expanding
 *   EditorState's syntaxTree, preserving scan progress in a WeakMap across
 *   retries.
 */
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
