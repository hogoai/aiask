// Turns a worksheet or a pasted table into typed columns. Nothing is guessed
// silently: everything left out or interpreted is reported as an issue.
import * as XLSX from "xlsx";

/** A raw cell. Dates arrive as { date: "2026-03-01" } so that no time zone is involved. */
export type RawCell = string | number | null | { date: string } | { amount: number; unit: string };
export type RawTable = { name: string; rows: RawCell[][]; truncated?: boolean };
export type Period = { /** Sorts in time order. */ key: string; grain: "day" | "month" | "quarter" | "year" | "month-of-year" | "quarter-of-year" };
export type Column = {
  name: string; type: "number" | "time" | "text";
  /** Parallel to the rows. */
  numbers?: Array<number | null>; periods?: Array<Period | null>; texts: string[];
  unit: string;
};
export type Issue =
  | { kind: "totals"; count: number; rows: number[] } | { kind: "duplicates"; count: number; rows: number[] }
  | { kind: "truncated"; count: number } | { kind: "notNumber"; column: string; count: number; rows: number[] }
  | { kind: "units"; column: string; unit: string; others: string[]; count: number; rows: number[] }
  | { kind: "notDate"; column: string; count: number; rows: number[] } | { kind: "dateOrder"; column: string }
  | { kind: "thousands"; column: string } | { kind: "totalColumn"; column: string };
export type DataTable = { name: string; columns: Column[]; rowCount: number; /** Row numbers in the source, for messages. */ rowNumbers: number[]; duplicateRows: number[]; issues: Issue[] };

export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 50;
const MONTHS: Record<string, number> = Object.fromEntries([
  ["jan", "january", "januar", "jän", "jänner"], ["feb", "february", "februar"], ["mar", "march", "märz", "mär", "maerz", "mrz"], ["apr", "april"], ["may", "mai"], ["jun", "june", "juni"],
  ["jul", "july", "juli"], ["aug", "august"], ["sep", "sept", "september"], ["oct", "okt", "october", "oktober"], ["nov", "november"], ["dec", "dez", "december", "dezember"],
].flatMap((names, index) => names.map(name => [name, index + 1])));
const CHINESE_MONTHS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];
const pad = (value: number) => String(value).padStart(2, "0");
const total = /^(?:合计|总计|小计|累计|总和|共计|汇总|(?:grand |sub ?)?totals?|sum|summe|gesamt(?:summe)?|zwischensumme|insgesamt)\s*[:：]?$/i;

function day(year: number, month: number, date: number): Period | null {
  const valid = new Date(Date.UTC(year, month - 1, date));
  return year >= 1900 && year <= 2200 && valid.getUTCMonth() === month - 1 && valid.getUTCDate() === date ? { key: `${year}-${pad(month)}-${pad(date)}`, grain: "day" } : null;
}
const month = (year: number, value: number): Period | null => year >= 1900 && year <= 2200 && value >= 1 && value <= 12 ? { key: `${year}-${pad(value)}`, grain: "month" } : null;

/** Read a date or period in the usual German, English and Chinese forms. */
export function parsePeriod(source: string, monthFirst = false): Period | null {
  const value = source.normalize("NFKC").trim().replace(/\s+/g, " ");
  let match = /^(\d{4})[-/.年 ](\d{1,2})(?:[-/.月 ](\d{1,2})日?|月)?(?:[T ]\d{1,2}:\d{2}(?::\d{2})?.*)?$/.exec(value);
  if (match) return match[3] ? day(+match[1], +match[2], +match[3]) : month(+match[1], +match[2]);
  match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?: \d{1,2}:\d{2}.*)?$/.exec(value);
  if (match) {
    const year = match[3].length === 2 ? 2000 + +match[3] : +match[3];
    return monthFirst && !value.includes(".") ? day(year, +match[1], +match[2]) : day(year, +match[2], +match[1]);
  }
  match = /^(\d{1,2})[./-](\d{4})$/.exec(value);
  if (match) return month(+match[2], +match[1]);
  match = /^(\d{4}) ?年$/.exec(value);
  if (match) return { key: match[1], grain: "year" };
  match = /^(?:(\d{4})(?:年| |-)?)? ?(?:q([1-4])|第?([一二三四1-4])季度|([1-4])\. ?quartal)(?:[ -/]*(\d{4}))?$/i.exec(value);
  if (match) {
    const quarter = +(match[2] ?? match[4] ?? ("一二三四".indexOf(match[3]) + 1 || match[3]));
    const year = match[1] ?? match[5];
    return year ? { key: `${year}-Q${quarter}`, grain: "quarter" } : { key: `Q${quarter}`, grain: "quarter-of-year" };
  }
  match = /^(\d{1,2}|[一二三四五六七八九十]{1,2})月份?$/.exec(value);
  if (match) {
    const number = +match[1] || CHINESE_MONTHS.indexOf(match[1]) + 1;
    return number >= 1 && number <= 12 ? { key: `M${pad(number)}`, grain: "month-of-year" } : null;
  }
  match = /^(?:(\d{1,2})\.? )?([a-zäöü]+)\.?,?(?: (\d{1,2}),)?(?:[ -']+(\d{4}|\d{2}))?$/i.exec(value);
  const named = match && MONTHS[match[2].toLowerCase()];
  if (match && named) {
    const year = match[4] ? (match[4].length === 2 ? 2000 + +match[4] : +match[4]) : 0;
    const date = +(match[1] ?? match[3] ?? 0);
    if (!year) return date ? null : { key: `M${pad(named)}`, grain: "month-of-year" };
    return date ? day(year, named, date) : month(year, named);
  }
  return null;
}

const currency: Record<string, string> = { eur: "€", euro: "€", usd: "$", gbp: "£", rmb: "元", cny: "元", "¥": "元", "￥": "元", 人民币: "元", 欧元: "€", 美元: "$" };
const normalUnit = (value: string) => currency[value.toLowerCase()] ?? value;
const scales: Record<string, number> = { 千: 1e3, 万: 1e4, 百万: 1e6, 千万: 1e7, 亿: 1e8, tsd: 1e3, mio: 1e6, mrd: 1e9, million: 1e6, billion: 1e9 };
type Amount = { digits: string; negative: boolean; scale: number; unit: string };

/** Split "1.234,50 €", "€12", "12万元" or "(300)" into digits, factor and unit. */
function splitAmount(source: string): Amount | null {
  const value = source.normalize("NFKC").trim().replace(/[\u2212\u2013]/g, "-").replace(/\u00a0/g, " ");
  const match = /^(\()?([-+])?\s*([€$£¥]|EUR|USD|GBP|CNY|CHF|RMB)?\s*([-+])?(\d[\d.,' ]*|\.\d+)\s*(千万|百万|千|万|亿|tsd\.?|mio\.?|mrd\.?|million|billion)?\s*([^\d\s()+-][^\d()]{0,11})?(\))?$/iu.exec(value);
  if (!match || Boolean(match[1]) !== Boolean(match[8])) return null;
  const scale = scales[(match[6] ?? "").replace(".", "").toLowerCase()] ?? 1;
  return { digits: match[5].replace(/[' ]/g, "").replace(/[.,]$/, ""), negative: Boolean(match[1]) || match[2] === "-" || match[4] === "-", scale, unit: normalUnit((match[3] ?? match[7] ?? "").trim()) };
}
function digitsToNumber(digits: string, decimal: "," | "."): number | null {
  const group = decimal === "," ? "." : ",";
  if (!new RegExp(`^(?:\\d{1,3}(?:\\${group}\\d{2,4})+|\\d+)?(?:\\${decimal}\\d+)?$`).test(digits)) return null;
  const number = Number(digits.replaceAll(group, "").replace(decimal, "."));
  return Number.isFinite(number) ? number : null;
}
/** Which sign separates decimals in this column? "1.234" alone is ambiguous and counts as thousands. */
function decimalSign(amounts: Amount[]): { sign: "," | "."; ambiguous: boolean } {
  let ambiguous: "," | "." | undefined;
  for (const { digits } of amounts) {
    const comma = digits.lastIndexOf(",");
    const dot = digits.lastIndexOf(".");
    if (comma >= 0 && dot >= 0) return { sign: comma > dot ? "," : ".", ambiguous: false };
    const at = Math.max(comma, dot);
    if (at < 0) continue;
    const sign = digits[at] as "," | ".";
    const other = sign === "," ? "." : ",";
    if (digits.indexOf(sign) !== at) return { sign: other, ambiguous: false };
    if (digits.length - at - 1 !== 3 || at > 3 || digits.startsWith("0")) return { sign, ambiguous: false };
    ambiguous ??= other;
  }
  return { sign: ambiguous ?? ".", ambiguous: ambiguous === "," };
}

const show = (cell: RawCell) => cell === null ? "" : typeof cell === "object" ? "date" in cell ? cell.date : `${cell.amount} ${cell.unit}`.trim() : String(cell).replace(/\s+/g, " ").trim();
const isYear = (cell: RawCell) => typeof cell === "number" && Number.isInteger(cell) && cell >= 1950 && cell <= 2100;
const headerUnit = (name: string) => {
  const inside = /[(（[]\s*(?:in |单位[:：]?\s*)?([^)）\]]{1,10}?)\s*[)）\]]/i.exec(name)?.[1]?.trim() ?? /\bin (€|\$|£|EUR|USD|CHF|%)/i.exec(name)?.[1] ?? "";
  const scaled = /^(百万|千万|千|万|亿|tsd\.?|mio\.?|mrd\.?)\s*(.*)$/i.exec(inside);
  const unit = scaled ? scaled[2].trim() : inside;
  return { scale: scaled ? scales[scaled[1].replace(".", "").toLowerCase()] : 1, unit: /^(?:[€$£¥%]|[\p{L}²³/%]{1,10})$/u.test(unit) ? normalUnit(unit) : "" };
};

function readColumn(name: string, cells: RawCell[], rows: number[], issues: Issue[]): Column {
  const texts = cells.map(show);
  const filled = cells.flatMap((cell, index) => texts[index] ? [index] : []);
  const base = { name, texts };
  if (!filled.length) return { ...base, type: "text", unit: "" };
  // Dates first, so that 2026 in a year column is not a quantity.
  const yearly = /年|year|jahr/i.test(name) && filled.every(index => isYear(cells[index]) || /^(?:19|20)\d{2}$/.test(texts[index]));
  const short = filled.map(index => /^(\d{1,2})[/-](\d{1,2})[/-]\d{2,4}/.exec(texts[index])).filter(match => match !== null);
  const monthFirst = short.some(match => +match[2] > 12) && !short.some(match => +match[1] > 12);
  const periods = cells.map((cell, index): Period | null => {
    if (cell !== null && typeof cell === "object" && "date" in cell) return { key: cell.date, grain: "day" };
    if (yearly && texts[index]) return { key: texts[index], grain: "year" };
    return typeof cell === "string" ? parsePeriod(cell, monthFirst) : null;
  });
  const dated = filled.filter(index => periods[index]);
  if (dated.length >= filled.length * 0.8) {
    // Mixing "March" and "March 2026" cannot be ordered, so only the usual form counts.
    const forms = dated.map(index => /-of-year$/.test(periods[index]!.grain));
    const yearless = forms.filter(Boolean).length > forms.length / 2;
    const usable = periods.map(period => period && /-of-year$/.test(period.grain) === yearless ? period : null);
    const wrong = filled.filter(index => !usable[index]);
    if (wrong.length) issues.push({ kind: "notDate", column: name, count: wrong.length, rows: wrong.slice(0, 5).map(index => rows[index]) });
    if (short.length && short.every(match => +match[1] <= 12 && +match[2] <= 12) && short.some(match => match[1] !== match[2])) issues.push({ kind: "dateOrder", column: name });
    return { ...base, type: "time", periods: usable, unit: "" };
  }
  const amounts = cells.map(cell => typeof cell === "string" ? splitAmount(cell) : null);
  const { sign, ambiguous } = decimalSign(amounts.filter(item => item !== null));
  const header = headerUnit(name);
  const units = amounts.map((item, index) => { const cell = cells[index]; return item?.unit || (cell !== null && typeof cell === "object" && "amount" in cell ? normalUnit(cell.unit) : ""); });
  const values = cells.map((cell, index) => {
    if (typeof cell === "number") return cell * header.scale;
    if (cell !== null && typeof cell === "object") return "amount" in cell ? cell.amount * header.scale : null;
    const amount = amounts[index];
    const number = amount && digitsToNumber(amount.digits, sign);
    return amount && number !== null ? Number((number * amount.scale * (amount.scale === 1 ? header.scale : 1) * (amount.negative ? -1 : 1)).toPrecision(15)) : null;
  });
  const numeric = filled.filter(index => values[index] !== null);
  // Codes such as 007 or article numbers are names, not quantities.
  const coded = filled.some(index => typeof cells[index] === "string" && /^0\d+$/.test(texts[index])) || /(?:编号|代码|单号|电话|邮编|\bid\b|\bnr\.?$|nummer|\bcode\b|\bsku\b|\bphone\b|\bplz\b|\bzip\b)/i.test(name);
  if (coded || numeric.length < Math.max(1, filled.length * 0.6)) return { ...base, type: "text", unit: "" };
  const wrong = filled.filter(index => values[index] === null);
  if (wrong.length) issues.push({ kind: "notNumber", column: name, count: wrong.length, rows: wrong.slice(0, 5).map(index => rows[index]) });
  const counts = new Map<string, number>();
  for (const index of numeric) if (units[index]) counts.set(units[index], (counts.get(units[index]) ?? 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const unit = ranked[0]?.[0] ?? header.unit;
  if (ranked.length > 1) {
    // Euros and dollars must not be added up.
    const other = numeric.filter(index => units[index] && units[index] !== unit);
    other.forEach(index => { values[index] = null; });
    issues.push({ kind: "units", column: name, unit, others: ranked.slice(1).map(([item]) => item).slice(0, 5), count: other.length, rows: other.slice(0, 5).map(index => rows[index]) });
  }
  if (ambiguous) issues.push({ kind: "thousands", column: name });
  return { ...base, type: "number", numbers: values, unit: unit.slice(0, 12).replace(/["\\\n]/g, "") };
}

/** Find the header, leave out total rows, and give every column a type. Null when there is no table. */
export function readTable({ name, rows: source, truncated }: RawTable): DataTable | null {
  const filled = (row: RawCell[]) => row.filter(cell => show(cell)).length;
  const widest = Math.max(0, ...source.slice(0, 50).map(filled));
  if (widest < 1) return null;
  const headerAt = source.slice(0, 15).findIndex((row, index) => filled(row) >= Math.max(1, Math.ceil(widest * 0.6)) && source.slice(index + 1).some(next => filled(next)) &&
    row.every(cell => !show(cell) || (typeof cell === "string" && !splitAmount(cell)) || isYear(cell) || /^(?:19|20)\d{2}$/.test(show(cell)) || (typeof cell === "object" && cell !== null && "date" in cell)));
  const start = headerAt < 0 ? source.findIndex(row => filled(row) >= Math.ceil(widest * 0.6)) : headerAt + 1;
  const width = Math.min(MAX_COLUMNS, Math.max(...source.slice(Math.max(0, headerAt)).map(row => row.length)));
  const issues: Issue[] = [];
  const kept: Array<{ cells: RawCell[]; number: number }> = [];
  const totals: number[] = [];
  source.slice(start).forEach((row, index) => {
    if (!filled(row)) return;
    const first = row.find(cell => show(cell)) ?? null;
    if (typeof first === "string" && total.test(first.trim()) && filled(row) > 1) totals.push(start + index + 1);
    else kept.push({ cells: Array.from({ length: width }, (_, at) => row[at] ?? null), number: start + index + 1 });
  });
  if (!kept.length) return null;
  if (totals.length) issues.push({ kind: "totals", count: totals.length, rows: totals.slice(0, 5) });
  if (truncated || kept.length > MAX_ROWS) { kept.length = Math.min(kept.length, MAX_ROWS); issues.push({ kind: "truncated", count: kept.length }); }
  const seen = new Set<string>();
  const duplicateRows: number[] = [];
  kept.forEach(({ cells }, index) => {
    const key = JSON.stringify(cells.map(show));
    if (seen.has(key)) duplicateRows.push(index);
    seen.add(key);
  });
  if (duplicateRows.length) issues.push({ kind: "duplicates", count: duplicateRows.length, rows: duplicateRows.slice(0, 5).map(index => kept[index].number) });
  const used = new Map<string, number>();
  const letter = (index: number) => XLSX.utils.encode_col(index);
  let columns = Array.from({ length: width }, (_, index) => {
    const label = (headerAt < 0 ? "" : show(source[headerAt][index] ?? null)).slice(0, 80) || letter(index);
    const count = (used.get(label) ?? 0) + 1;
    used.set(label, count);
    return { name: count > 1 ? `${label} (${count})` : label, cells: kept.map(row => row.cells[index]), named: headerAt >= 0 && Boolean(show(source[headerAt][index] ?? null)) };
  }).filter(column => column.named || column.cells.some(cell => show(cell)));
  let numbers = kept.map(row => row.number);
  let duplicates = duplicateRows;

  // Months or years side by side become one time column and one value column.
  const wide = columns.filter(column => column.named && (parsePeriod(column.name) || /^(?:19|20)\d{2}$/.test(column.name)));
  const isNumeric = (cells: RawCell[]) => cells.every(cell => !show(cell) || typeof cell === "number" || (typeof cell === "object" && cell !== null && "amount" in cell) || (typeof cell === "string" && splitAmount(cell)));
  if (wide.length >= 2 && wide.every(column => isNumeric(column.cells)) && columns.length - wide.length <= 8) {
    const others = columns.filter(column => !wide.includes(column) && !(total.test(column.name) && isNumeric(column.cells)));
    for (const column of columns) if (!wide.includes(column) && !others.includes(column)) issues.push({ kind: "totalColumn", column: column.name });
    const chinese = /\p{Script=Han}/u.test(columns.map(column => column.name).join(""));
    const free = (label: string) => others.some(column => column.name === label) ? `${label} (2)` : label;
    columns = [...others.map(column => ({ ...column, cells: column.cells.flatMap(cell => wide.map(() => cell)) })),
      { name: free(chinese ? "时间" : "Period"), named: true, cells: kept.flatMap(() => wide.map((column): RawCell => /^\d{4}$/.test(column.name) ? `${column.name}年` : column.name)) },
      { name: free(chinese ? "数值" : "Value"), named: true, cells: kept.flatMap((_, row) => wide.map(column => column.cells[row])) }];
    numbers = numbers.flatMap(number => wide.map(() => number));
    duplicates = duplicates.flatMap(row => wide.map((_, index) => row * wide.length + index));
  }
  return { name, columns: columns.map(column => readColumn(column.name, column.cells, numbers, issues)), rowCount: numbers.length, rowNumbers: numbers, duplicateRows: duplicates, issues };
}

/** Raw cells of every worksheet, with real dates and currency units instead of display text. */
export function readWorkbook(bytes: Uint8Array): RawTable[] {
  const workbook = XLSX.read(bytes, { type: "array", cellNF: true, sheetRows: MAX_ROWS + 20 });
  return workbook.SheetNames.slice(0, 20).flatMap((name, index): RawTable[] => {
    const sheet = workbook.Sheets[name];
    if (!sheet?.["!ref"] || workbook.Workbook?.Sheets?.[index]?.Hidden) return [];
    const range = XLSX.utils.decode_range(sheet["!ref"]);
    const full = sheet["!fullref"] ? XLSX.utils.decode_range(sheet["!fullref"]) : range;
    const rows: RawCell[][] = [];
    for (let row = 0; row <= range.e.r; row++) rows.push(Array.from({ length: Math.min(range.e.c + 1, MAX_COLUMNS) }, (_, column): RawCell => {
      const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })] as XLSX.CellObject | undefined;
      if (!cell || cell.v === undefined || cell.v === null || cell.t === "e") return cell?.t === "e" ? String(cell.w ?? "#ERROR") : null;
      if (cell.t !== "n") return String(cell.v);
      const format = String(cell.z ?? "");
      if (XLSX.SSF.is_date(format)) {
        const { y, m, d } = XLSX.SSF.parse_date_code(Number(cell.v)) ?? {};
        return y && m && d ? { date: `${y}-${pad(m)}-${pad(d)}` } : String(cell.w ?? cell.v);
      }
      if (/%/.test(format)) return { amount: Number((Number(cell.v) * 100).toPrecision(12)), unit: "%" };
      const unit = /\[\$([^\]-]+)/.exec(format)?.[1] ?? /[€$£¥]|(?<=")\s*(?:EUR|USD|CHF|元)\s*(?=")/.exec(format)?.[0] ?? "";
      return unit.trim() ? { amount: Number(cell.v), unit: unit.trim() } : Number(cell.v);
    }));
    return [{ name, rows, ...(full.e.r > range.e.r ? { truncated: true } : {}) }];
  });
}

/** A table pasted into the message: Markdown, copied from Excel, or separated by commas or semicolons. */
export function readPastedTable(text: string): RawTable | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let best: string[][] = [];
  for (const separator of ["\t", "|", ";", ",", "，"]) {
    let current: string[][] = [];
    for (const line of [...lines, ""]) {
      if (separator === "|" && /^[\s|:-]+$/.test(line) && line.includes("-")) continue;
      const cells = (separator === "|" ? line.trim().replace(/^\||\|$/g, "") : line.replace(/^ +| +$/g, "")).split(separator).map(cell => cell.trim().replace(/^"(.*)"$/, "$1"));
      if (cells.length >= 2 && (!current.length || cells.length === current[0].length)) { current.push(cells); continue; }
      if (current.length >= 3 && current.length * current[0].length > best.length * (best[0]?.length ?? 0)) best = current;
      current = cells.length >= 2 ? [cells] : [];
    }
  }
  return best.length ? { name: "", rows: best.map(row => row.map(cell => cell.replace(/\*\*/g, "") || null)) } : null;
}

/** All numbers written in a text, to confirm that extracted data was copied and not invented. */
export function numbersIn(text: string) {
  const found = new Set<number>();
  for (const [source, scale] of [...text.normalize("NFKC").matchAll(/(\d[\d.,']*)\s*(千万|百万|千|万|亿)?/g)].map(match => [match[1].replace(/[.,']+$/, ""), scales[match[2]] ?? 1] as const))
    for (const sign of [",", "."] as const) {
      const value = digitsToNumber(source.replaceAll("'", ""), sign);
      if (value !== null) { found.add(value); found.add(Number((value * scale).toPrecision(15))); }
    }
  return found;
}
