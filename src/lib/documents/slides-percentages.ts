// Percentages written into slides beside charts are compared with the figures
// that the program calculated. The model's own arithmetic is not trusted.
import { chartRows, exactFigure, isRound, type Chart } from "../analysis/chart-contracts";
import { numbersIn } from "../analysis/table-data";

type Fact = { kind: "share" | "growth"; names: string[]; value: number };
export type PercentageSource = { chart: Chart; findings: string[] };

/** The total of a chart, unless the chart shows only a part of the data or its values cannot be added up. */
function wholeOf({ chart, findings }: PercentageSource) {
  const values = chart.series.flatMap(item => item.values).flatMap(value => value === null ? [] : [value]);
  if (chart.unit === "%" || values.some(value => value < 0)) return null;
  const sum = values.reduce((total, value) => total + value, 0);
  if (sum <= 0) return null;
  const rounded = Math.round(sum * 100) / 100;
  return isRound(chart.type) || numbersIn((findings[0] ?? "").replace(/(\d)[\u00a0\u202f ](?=\d{3})/g, "$1")).has(rounded) ? sum : null;
}

function factsOf(source: PercentageSource): Fact[] {
  const { categories, series, unit } = source.chart;
  if (unit === "%") return [];
  const facts: Fact[] = [];
  const whole = wholeOf(source);
  if (whole) {
    categories.forEach((name, index) => facts.push({ kind: "share", names: [name], value: series.reduce((sum, item) => sum + (item.values[index] ?? 0), 0) / whole * 100 }));
    if (series.length > 1) series.forEach(item => facts.push({ kind: "share", names: [item.name], value: item.values.reduce<number>((sum, value) => sum + (value ?? 0), 0) / whole * 100 }));
  }
  for (const item of series) item.values.forEach((to, end) => item.values.slice(0, end).forEach((from, start) => {
    if (to !== null && from !== null && from > 0) facts.push({ kind: "growth", names: [categories[start], categories[end], ...(series.length > 1 ? [item.name] : [])], value: (to / from - 1) * 100 });
  }));
  return facts;
}

/** Finished shares for the model, so that it has no reason to calculate them. */
export function shareLines(source: PercentageSource, language: string) {
  return factsOf(source).filter(fact => fact.kind === "share").slice(0, 24).map(fact => `${fact.names[0]}: ${exactFigure(fact.value, "%", language)}`);
}

const PERCENT = /(\d+(?:[.,]\d+)?)(\s*(?:[%％]|prozent\b|per\s?cent\b))/giu;
const parse = (figure: string) => Number(figure.replace(",", "."));
const decimals = (figure: string) => /[.,](\d+)$/.exec(figure)?.[1].length ?? 0;
const percentages = (text: string) => new Set([...text.matchAll(PERCENT)].map(match => parse(match[1])));
const SHARE = /占|份额|比重|\bshares?\b|\baccounts?\b|\bmakes? up\b|anteil|\bentf(?:ällt|allen)\b|\b(?:macht|machen)\b/iu;
const GROWTH = /增|涨|升|降|减|跌|变化|\b(?:grew|grow\w*|increas\w*|rose|rise\w*|fell|fall\w*|declin\w*|drop\w*|up|down|chang\w*)\b|wachs|wuchs|gestiegen|steig|stieg|gesunken|sink|sank|zunahme|zugenommen|abnahme|rückgang|veränder|\bplus\b|\bminus\b/iu;

/** "4月" stands for "2026年4月", but not in "14月". */
function mentions(text: string, name: string) {
  const plain = text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  return [name, name.replace(/^\d{4}年/, ""), name.replace(/^(\p{L}{3,}) \d{4}$/u, "$1")].some(item => {
    const wanted = item.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    if (!wanted) return false;
    for (let at = plain.indexOf(wanted); at >= 0; at = plain.indexOf(wanted, at + 1))
      if (!(/^\d/.test(wanted) && /\d/.test(plain[at - 1] ?? "")) && !(/\d$/.test(wanted) && /\d/.test(plain[at + wanted.length] ?? ""))) return true;
    return false;
  });
}

/** The part of a sentence around one figure. A decimal comma does not end it. */
function clauseAt(text: string, at: number) {
  const ends = [...text.matchAll(/[，。；;！？!?\n]|[,.](?!\d)/g)].map(match => match.index);
  return text.slice((ends.filter(end => end < at).at(-1) ?? -1) + 1, ends.find(end => end > at) ?? text.length).trim();
}

/**
 * Check the percentages of one text. context is the whole slide, given what the user wrote,
 * earlier the version before this change. A slip in a clearly named share or change is put
 * right; any other figure that cannot be found is returned for the user to check.
 */
export function percentageChecker(sources: PercentageSource[], given: string, earlier = "") {
  const facts = sources.flatMap(factsOf);
  const known = percentages([given, ...sources.flatMap(item => [...item.findings, ...chartRows(item.chart)])].join("\n"));
  // A spreadsheet may hold 28.4 % as 0.284.
  const ratios = [...numbersIn(given)].filter(value => value > 0 && value < 1).map(value => value * 100);
  const before = percentages(earlier);
  return (text: string, context: string) => {
    const unknown: string[] = [];
    const checked = text.replace(PERCENT, (whole: string, figure: string, sign: string, at: number) => {
      const amount = parse(figure);
      const digits = decimals(figure);
      const equal = (value: number) => Math.abs(Number(Math.abs(value).toFixed(digits)) - amount) < 1e-9;
      if (amount === 0 || amount === 100 || known.has(amount) || [...known, ...ratios].some(equal)) return whole;
      if (facts.some(fact => equal(fact.value) && fact.names.every(name => mentions(context, name)))) return whole;
      const clause = clauseAt(text, at);
      const kind = SHARE.test(clause) === GROWTH.test(clause) ? null : SHARE.test(clause) ? "share" : "growth";
      // Two figures in one clause leave open which name belongs to which.
      const near = percentages(clause).size > 1 ? [] : facts.filter(fact => fact.kind === kind && fact.names.every(name => mentions(clause, name)));
      const values = [...new Set(near.map(fact => Math.abs(fact.value).toFixed(digits)))];
      if (values.length === 1 && Math.abs(Number(values[0]) - amount) <= 1) return (figure.includes(",") ? values[0].replace(".", ",") : values[0]) + sign;
      if (!before.has(amount)) unknown.push(clause.replace(/\*\*/g, "").slice(0, 120));
      return whole;
    });
    return { text: checked, unknown };
  };
}
