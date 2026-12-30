import { markdownLanguage } from "@codemirror/lang-markdown";
import type { SyntaxNode } from "@lezer/common";

export type TableAlignment = "left" | "center" | "right" | null;
export const MAX_TABLE_CELLS = 2_000;
export const exceedsCellLimit = (columns: number, bodyRows: number): boolean => columns * (bodyRows + 1) > MAX_TABLE_CELLS;

export interface MarkdownTable {
  source: string;
  headers: string[];
  rows: string[][];
  alignments: TableAlignment[];
  headerPrefix: string;
  delimiterPrefix: string;
  rowPrefixes: string[];
}

export function splitTableRow(line: string): string[] {
  const parts: string[] = [];
  let start = 0, backslashes = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "|" && backslashes % 2 === 0) { parts.push(line.slice(start, i).trim()); start = i + 1; }
    backslashes = ch === "\\" ? backslashes + 1 : 0;
  }
  parts.push(line.slice(start).trim());
  const trimmedStart = line.trimStart(), trimmedEnd = line.trimEnd();
  const hasLeadingPipe = trimmedStart.startsWith("|");
  if (hasLeadingPipe) parts.shift();
  let trailingSlashes = 0;
  for (let i = trimmedEnd.length - 2; i >= 0 && line[i] === "\\"; i--) trailingSlashes++;
  if (trimmedEnd.endsWith("|") && trailingSlashes % 2 === 0 && (!hasLeadingPipe || trimmedEnd.length - 1 > line.length - trimmedStart.length)) {
    parts.pop();
  }
  return parts;
}

const linePrefix = (source: string, pos: number) => source.slice(source.lastIndexOf("\n", pos - 1) + 1, pos);

export function extractTableFromNode(node: SyntaxNode, source: string, baseOffset = 0): MarkdownTable | null {
  const from = node.from - baseOffset, to = node.to - baseOffset;
  if (from < 0 || to > source.length || source.slice(to).trim() !== "" || source.slice(0, from).includes("\n")) return null;
  const header = node.getChild("TableHeader"), delimiter = node.getChild("TableDelimiter");
  if (!header || !delimiter) return null;
  const headerFrom = header.from - baseOffset, delimiterFrom = delimiter.from - baseOffset;
  const headers = splitTableRow(source.slice(headerFrom, header.to - baseOffset));
  const separators = splitTableRow(source.slice(delimiterFrom, delimiter.to - baseOffset));
  if (!headers.length || headers.length !== separators.length) return null;
  const rows = node.getChildren("TableRow");
  return {
    source,
    headers,
    rows: rows.map((r) => splitTableRow(source.slice(r.from - baseOffset, r.to - baseOffset))),
    alignments: separators.map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.startsWith(":") ? "left" : c.endsWith(":") ? "right" : null)),
    headerPrefix: linePrefix(source, headerFrom),
    delimiterPrefix: linePrefix(source, delimiterFrom),
    rowPrefixes: rows.map((r) => linePrefix(source, r.from - baseOffset)),
  };
}

export function parseMarkdownTable(source: string): MarkdownTable | null {
  let table: SyntaxNode | null = null;
  markdownLanguage.parser.parse(source).iterate({
    enter(node) {
      if (node.name !== "Table" || table !== null) return;
      table = node.node;
      return false;
    },
  });
  return table ? extractTableFromNode(table, source, 0) : null;
}

export const cloneMarkdownTable = (t: MarkdownTable): MarkdownTable => ({
  ...t, headers: [...t.headers], rows: t.rows.map((r) => [...r]), alignments: [...t.alignments], rowPrefixes: [...t.rowPrefixes],
});

export function escapeCellPipes(cell: string): string {
  let result = "", backslashes = 0;
  for (const ch of cell.replace(/[\r\n]/g, " ")) {
    if (ch === "|" && backslashes % 2 === 0) result += "\\";
    result += ch;
    backslashes = ch === "\\" ? backslashes + 1 : 0;
  }
  return result;
}

export const alignmentCell = (a: TableAlignment): string => (a === "center" ? ":---:" : a === "left" ? ":---" : a === "right" ? "---:" : "---");
export const formatPipeRow = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
const sameList = <T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean = Object.is) =>
  a.length === b.length && a.every((v, i) => eq(v, b[i]!));

export function serializeMarkdownTable(table: MarkdownTable, original?: MarkdownTable): string {
  const baseline = original?.source === table.source ? original : parseMarkdownTable(table.source);
  if (
    baseline && sameList(table.headers, baseline.headers) &&
    sameList(table.alignments, baseline.alignments) && sameList(table.rows, baseline.rows, (a, b) => sameList(a, b))
  ) {
    return table.source;
  }
  const row = (cells: readonly string[]) => formatPipeRow(cells.map(escapeCellPipes));
  return [
    table.headerPrefix + row(table.headers),
    table.delimiterPrefix + formatPipeRow(table.alignments.map(alignmentCell)),
    ...table.rows.map((cells, i) => (table.rowPrefixes[i] ?? table.delimiterPrefix) + row(cells)),
  ].join("\n");
}
