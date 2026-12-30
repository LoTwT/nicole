export interface ParsedDelimitedTable {
  headers: string[]; rows: string[][]; totalRows: number; totalCols: number;
  renderedCols: number; truncatedRows: boolean; truncatedCols: boolean; empty: boolean;
}
export interface DelimitedTableOptions { maxRows?: number; maxCols?: number; maxCells?: number }

export function parseDelimitedTable(
  source: string, delimiter: "," | "\t", options: DelimitedTableOptions = {},
): ParsedDelimitedTable {
  const maxRows = options.maxRows ?? 5_000, maxCols = options.maxCols ?? 200, maxCells = options.maxCells ?? 30_000;
  const startOffset = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  let length = source.length;
  if (length > startOffset) {
    const last = source.charCodeAt(length - 1);
    if (last === 10) length -= length - 1 > startOffset && source.charCodeAt(length - 2) === 13 ? 2 : 1;
    else if (last === 13) length -= 1;
  }
  if (length <= startOffset) {
    return {
      headers: [], rows: [], totalRows: 0, totalCols: 0, renderedCols: 0,
      truncatedRows: false, truncatedCols: false, empty: true,
    };
  }

  const materialized: string[][] = [];
  let totalRows = 0, totalCols = 0, currentColCount = 0;
  let currentRow: string[] = [], fieldChunks: string[] | null = null;
  let fieldStart = startOffset, inQuotes = false, atFieldStart = true;
  const delimCode = delimiter.charCodeAt(0);

  const commitField = (endIndex: number, keepRow: boolean) => {
    currentColCount += 1;
    if (keepRow && currentRow.length < maxCols) {
      const tail = source.slice(fieldStart, endIndex);
      if (fieldChunks === null) currentRow.push(tail);
      else { fieldChunks.push(tail); currentRow.push(fieldChunks.join("")); }
    }
    fieldChunks = null; fieldStart = endIndex + 1; atFieldStart = true;
  };
  const commitRow = (endIndex: number) => {
    const keepRow = materialized.length <= maxRows;
    commitField(endIndex, keepRow);
    totalRows += 1;
    if (currentColCount > totalCols) totalCols = currentColCount;
    if (keepRow) materialized.push(currentRow);
    currentRow = []; currentColCount = 0; inQuotes = false; atFieldStart = true;
  };

  for (let i = startOffset; i < length; i++) {
    const code = source.charCodeAt(i);
    const keepField = materialized.length <= maxRows && currentRow.length < maxCols;
    if (inQuotes) {
      if (code === 34) {
        const escaped = i + 1 < length && source.charCodeAt(i + 1) === 34;
        if (keepField) (fieldChunks ??= []).push(source.slice(fieldStart, escaped ? i + 1 : i));
        if (escaped) i += 1; else inQuotes = false;
        fieldStart = i + 1;
      } else if (code === 13) {
        if (keepField) (fieldChunks ??= []).push(source.slice(fieldStart, i), "\n");
        if (i + 1 < length && source.charCodeAt(i + 1) === 10) i += 1;
        fieldStart = i + 1;
      }
    } else if (atFieldStart && code === 34) {
      inQuotes = true; atFieldStart = false; fieldStart = i + 1;
    } else if (code === delimCode) {
      commitField(i, materialized.length <= maxRows);
    } else if (code === 10) {
      commitRow(i);
    } else if (code === 13) {
      commitRow(i);
      if (i + 1 < length && source.charCodeAt(i + 1) === 10) { i += 1; fieldStart = i + 1; }
    } else atFieldStart = false;
  }
  commitRow(length);

  const renderedCols = Math.min(totalCols, maxCols);
  const maxDataRows = Math.min(maxRows, Math.max(1, Math.floor(maxCells / Math.max(1, renderedCols))));
  const normalizeRow = (row: string[]): string[] =>
    row.length === renderedCols ? row : row.length > renderedCols
      ? row.slice(0, renderedCols)
      : [...row, ...Array<string>(renderedCols - row.length).fill("")];
  const headers = normalizeRow(materialized[0] ?? []);
  const rows = materialized.slice(1, 1 + maxDataRows).map(normalizeRow);
  return {
    headers, rows, totalRows, totalCols, renderedCols,
    truncatedRows: Math.max(0, totalRows - 1) > rows.length,
    truncatedCols: totalCols > renderedCols, empty: false,
  };
}
