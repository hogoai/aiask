/** Column widths in proportion to their text. Wide characters count twice. */
export function columnWidths(columns: string[], rows: string[][], available: number) {
  const wide = (value: string) => [...value].reduce((sum, character) => sum + (/[\u2e80-\uffef]/.test(character) ? 2 : 1), 0);
  const weights = columns.map((column, index) =>
    Math.min(60, Math.max(8, wide(column), ...rows.map(row => Math.max(...row[index].split("\n").map(wide))))));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const widths = weights.map(weight => Math.floor(available * weight / total));
  widths[widths.length - 1] += available - widths.reduce((sum, width) => sum + width, 0);
  return widths;
}

const numeric = /^[-+−]?[€$£¥]?\s?\d[\d.,' ]*\s?(?:%|€|\$|£|¥|EUR|USD|CNY|CHF|GBP|元)?$/;

/** Columns that contain only numbers or amounts. */
export function rightAlignedColumns({ columns, rows }: { columns: string[]; rows: string[][] }) {
  return columns.map((_, index) => {
    const values = rows.map(row => row[index].trim()).filter(Boolean);
    return values.length > 0 && values.every(value => numeric.test(value));
  });
}
