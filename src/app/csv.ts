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

  const trimmedSource = source.endsWith("\n") ? source.slice(0, -1) : source;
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
  let field = "";
  let inQuotes = false;
  let atFieldStart = true;

  const commitField = (keepRow: boolean) => {
    currentColCount += 1;
    if (keepRow && currentRow.length < maxCols) {
      currentRow.push(field);
    }
    field = "";
    atFieldStart = true;
  };

  const commitRow = () => {
    const keepRow = materialized.length <= maxRows;
    commitField(keepRow);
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

  for (let index = 0; index < trimmedSource.length; index++) {
    const ch = trimmedSource[index]!;
    if (inQuotes) {
      if (ch === '"') {
        if (trimmedSource[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (atFieldStart && ch === '"') {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }

    if (ch === delimiter) {
      commitField(materialized.length <= maxRows);
      continue;
    }

    if (ch === "\n") {
      commitRow();
      continue;
    }

    field += ch;
    atFieldStart = false;
  }

  commitRow();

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
