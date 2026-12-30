export function layoutRecentRows<T>(
  items: readonly T[],
  widths: readonly number[],
  availableWidth: number,
  gap: number,
): T[][] {
  if (items.length === 0) return [];
  const usable = Math.max(0, availableWidth);
  const gapSize = Math.max(0, gap);
  const measured = items.map((item, i) => ({ item, width: Math.max(0, widths[i] ?? 0) }));
  for (let rowCount = 1; rowCount <= measured.length; rowCount++) {
    for (const counts of balancedRowCounts(measured.length, rowCount)) {
      const rows: (typeof measured)[] = [];
      let start = 0;
      for (const count of counts) {
        rows.push(measured.slice(start, start + count));
        start += count;
      }
      const fits = rows.every(
        (row) =>
          row.reduce((sum, e) => sum + e.width, 0) + Math.max(0, row.length - 1) * gapSize <=
          usable,
      );
      if (fits) return rows.map((row) => row.map((e) => e.item));
    }
  }
  return measured.map((e) => [e.item]);
}

function balancedRowCounts(total: number, rowCount: number): number[][] {
  const base = Math.floor(total / rowCount);
  const allocations: number[][] = [];
  const chosen = new Set<number>();
  const choose = (start: number, remaining: number) => {
    if (remaining === 0) {
      allocations.push(Array.from({ length: rowCount }, (_, i) => base + (chosen.has(i) ? 1 : 0)));
      return;
    }
    for (let i = start; i <= rowCount - remaining; i++) {
      chosen.add(i);
      choose(i + 1, remaining - 1);
      chosen.delete(i);
    }
  };
  choose(0, total % rowCount);
  return allocations;
}
