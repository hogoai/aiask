// Shared by the server and the browser: a chart is only its finished figures.
export const CHART_TYPES = ["column", "bar", "line", "pie", "doughnut", "stacked", "combo", "rose"] as const;
export type ChartType = typeof CHART_TYPES[number];
export type ChartSeries = { name: string; values: Array<number | null> };
/** In a combination chart the last series is the line; the others are columns on the same axis. */
export type Chart = { type: ChartType; categories: string[]; series: ChartSeries[]; /** Written after each figure, such as € or %. */ unit: string };

export const MAX_CHART_CATEGORIES = 60;
export const MAX_CHART_SERIES = 5;
/** Four further colours for each presentation colour, after its main one. Neighbours stay distinct with colour vision deficiency. */
export const CHART_ACCENTS = {
  green: ["C77F1E", "3E7CB8", "8A8F1E", "4A5FC0"],
  blue: ["C77F1E", "4A5FC0", "C2557F", "8A8F1E"],
  red: ["3E7CB8", "C77F1E", "8A5AB0", "8A8F1E"],
  purple: ["C77F1E", "3E7CB8", "B0561A", "1F8FA3"],
  orange: ["3E7CB8", "8A8F1E", "C2557F", "4A5FC0"],
  gray: ["C77F1E", "4A5FC0", "C2557F", "8A8F1E"],
} as const;
/** The slice that gathers the small rest. */
export const OTHER_COLOR = "9AA5AB";
export const MAX_SLICES = 6;
export const MIN_PETALS = 3;
export const MAX_PETALS = 12;

export const isRound = (type: ChartType) => type === "pie" || type === "doughnut";

export function isChart(value: unknown): value is Chart {
  if (typeof value !== "object" || value === null) return false;
  const { type, categories, series, unit } = value as Record<string, unknown>;
  const name = (item: unknown, limit: number) => typeof item === "string" && item.trim().length > 0 && item.length <= limit;
  return CHART_TYPES.includes(type as ChartType) && typeof unit === "string" && unit.length <= 12 && !/["\\\n]/.test(unit) &&
    Array.isArray(categories) && categories.length > 0 && categories.length <= MAX_CHART_CATEGORIES && categories.every(item => name(item, 80)) &&
    Array.isArray(series) && series.length > 0 && series.length <= MAX_CHART_SERIES && series.every(item => typeof item === "object" && item !== null &&
      name(item.name, 80) && Array.isArray(item.values) && item.values.length === categories.length &&
      item.values.every((entry: unknown) => entry === null || Number.isFinite(entry)) && item.values.some((entry: unknown) => entry !== null)) &&
    (!isRound(type as ChartType) || (series.length === 1 && categories.length <= MAX_SLICES &&
      series[0].values.every((entry: number | null) => entry !== null && entry >= 0) && series[0].values.some((entry: number) => entry > 0))) &&
    (type !== "rose" || (series.length === 1 && categories.length >= MIN_PETALS && categories.length <= MAX_PETALS &&
      series[0].values.every((entry: number | null) => entry === null || entry >= 0) && series[0].values.some((entry: number | null) => entry !== null && entry > 0))) &&
    (type !== "combo" || series.length > 1) &&
    (type !== "stacked" || (series.length > 1 && series.every(item => item.values.every((entry: number | null) => entry === null || entry >= 0)) && series.some(item => item.values.some((entry: number | null) => entry !== null && entry > 0))));
}

/** Decimals for the labels: none for large or whole figures. */
export function chartDecimals(chart: Chart) {
  const values = chart.series.flatMap(item => item.values).filter((value): value is number => value !== null);
  if (values.every(value => Number.isInteger(value)) || values.some(value => Math.abs(value) >= 1000)) return 0;
  return values.some(value => Math.abs(value) >= 100) || chart.unit === "%" ? 1 : 2;
}
const LOCALES: Record<string, string> = { de: "de-DE", zh: "zh-CN", fr: "fr-FR", es: "es-ES", it: "it-IT" };
export function formatNumber(value: number, decimals: number, language: string) {
  return new Intl.NumberFormat(LOCALES[language.slice(0, 2)] ?? "en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: true }).format(Math.abs(value) < 0.5 / 10 ** decimals ? 0 : value);
}
/** A percent sign and Chinese units follow directly, other units after a space. */
export const withUnit = (figure: string, unit: string) => !unit ? figure : figure + (/^[%\u2e80-\u9fff]/.test(unit) ? "" : "\u00a0") + unit;
/** A figure for a sentence or a table: up to two decimals, never more than it has. */
export function exactFigure(value: number, unit: string, language: string) {
  const rounded = Math.round(value * 100) / 100;
  return withUnit(formatNumber(rounded, unit === "%" ? (Number.isInteger(rounded) ? 0 : 1) : Number.isInteger(rounded) ? 0 : 2, language), unit);
}

/** Round axis values around the data. The axis always contains zero, so that bar lengths can be compared. */
export function axisTicks(chart: Chart) {
  const values = chart.type === "stacked" ? chart.categories.map((_, index) => chart.series.reduce((sum, item) => sum + (item.values[index] ?? 0), 0))
    : chart.series.flatMap(item => item.values).filter((value): value is number => value !== null);
  const [low, high] = [Math.min(0, ...values), Math.max(0, ...values)];
  const raw = (high - low || 1) / 5;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(value => value >= raw * 0.999) ?? 10 * power;
  const first = Math.floor(low / step + 1e-9);
  const last = Math.max(first + 1, Math.ceil(high / step - 1e-9));
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
}

/** The figures of a chart as text, one line for each category. */
export const chartRows = ({ categories, series, unit }: Chart) => categories.map((name, index) =>
  `${name}: ${series.map(item => `${series.length > 1 ? `${item.name} ` : ""}${item.values[index] ?? "–"}${item.values[index] === null ? "" : unit}`).join(", ")}`);

/** The data of a chart in one fixed order. A database may return the fields in another one. */
export const chartKey = ({ categories, series, unit }: Chart) => JSON.stringify([categories, series.map(item => [item.name, item.values]), unit]).replace(/\\[nrtbf]|\\u00[01][0-9a-f]/g, " ");
