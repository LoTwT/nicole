export interface ParsedDelimitedTable {
  headers: string[];
  rows: string[][];
  totalRows: number;
  totalCols: number;
  renderedCols: number;
  truncatedRows: boolean;
  truncatedCols: boolean;
  empty: boolean;
}

export interface DelimitedTableOptions {
  maxRows?: number;
  maxCols?: number;
  maxCells?: number;
}

const DEFAULT_MAX_ROWS = 5_000;
const DEFAULT_MAX_COLS = 200;
const DEFAULT_MAX_CELLS = 30_000;

export function parseDelimitedTable(
  source: string,
  delimiter: "," | "\t",
  options: DelimitedTableOptions = {},
): ParsedDelimitedTable {
  const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS;
  const maxCols = options.maxCols ?? DEFAULT_MAX_COLS;
  const maxCells = options.maxCells ?? DEFAULT_MAX_CELLS;

  const normalized = source.includes("\r") ? source.replace(/\r\n?/g, "\n") : source;
  const trimmedSource = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  if (trimmedSource === "") {
    return {
      headers: [],
      rows: [],
      totalRows: 0,
      totalCols: 0,
      renderedCols: 0,
      truncatedRows: false,
      truncatedCols: false,
      empty: true,
    };
  }

  const materialized: string[][] = [];
  let totalRows = 0;
  let totalCols = 0;

  let currentRow: string[] = [];
  let currentColCount = 0;
  let fieldChunks: string[] | null = null;
  let fieldStart = 0;
  let inQuotes = false;
  let atFieldStart = true;
  const delimCode = delimiter.charCodeAt(0);
  const length = trimmedSource.length;

  const commitField = (endIndex: number, keepRow: boolean) => {
    currentColCount += 1;
    if (keepRow && currentRow.length < maxCols) {
      const tail = trimmedSource.slice(fieldStart, endIndex);
      if (fieldChunks === null) {
        currentRow.push(tail);
      } else {
        fieldChunks.push(tail);
        currentRow.push(fieldChunks.join(""));
      }
    }
    fieldChunks = null;
    fieldStart = endIndex + 1;
    atFieldStart = true;
  };

  const commitRow = (endIndex: number) => {
    const keepRow = materialized.length <= maxRows;
    commitField(endIndex, keepRow);
    totalRows += 1;
    if (currentColCount > totalCols) {
      totalCols = currentColCount;
    }
    if (keepRow) {
      materialized.push(currentRow);
    }
    currentRow = [];
    currentColCount = 0;
    inQuotes = false;
    atFieldStart = true;
  };

  for (let index = 0; index < length; index += 1) {
    const code = trimmedSource.charCodeAt(index);
    const keepField =
      materialized.length <= maxRows && currentRow.length < maxCols;
    if (inQuotes) {
      if (code === 34) {
        if (index + 1 < length && trimmedSource.charCodeAt(index + 1) === 34) {
          if (keepField) {
            fieldChunks ??= [];
            fieldChunks.push(trimmedSource.slice(fieldStart, index + 1));
          }
          index += 1;
          fieldStart = index + 1;
        } else {
          if (keepField) {
            fieldChunks ??= [];
            fieldChunks.push(trimmedSource.slice(fieldStart, index));
          }
          fieldStart = index + 1;
          inQuotes = false;
        }
      }
      continue;
    }

    if (atFieldStart && code === 34) {
      inQuotes = true;
      atFieldStart = false;
      fieldStart = index + 1;
      continue;
    }

    if (code === delimCode) {
      commitField(index, materialized.length <= maxRows);
      continue;
    }

    if (code === 10) {
      commitRow(index);
      continue;
    }

    atFieldStart = false;
  }

  commitRow(length);

  const renderedCols = Math.min(totalCols, maxCols);
  const maxDataRowsByCells = Math.max(
    1,
    Math.floor(maxCells / Math.max(1, renderedCols)),
  );
  const maxDataRows = Math.min(maxRows, maxDataRowsByCells);

  const normalizeRow = (row: string[]): string[] => {
    if (row.length === renderedCols) return row;
    if (row.length > renderedCols) return row.slice(0, renderedCols);
    const padded = row.slice();
    while (padded.length < renderedCols) {
      padded.push("");
    }
    return padded;
  };

  const headers = normalizeRow(materialized[0] ?? []);
  const dataRowCount = Math.max(0, totalRows - 1);
  const rows = materialized
    .slice(1, 1 + maxDataRows)
    .map(normalizeRow);

  return {
    headers,
    rows,
    totalRows,
    totalCols,
    renderedCols,
    truncatedRows: dataRowCount > rows.length,
    truncatedCols: totalCols > renderedCols,
    empty: false,
  };
}
