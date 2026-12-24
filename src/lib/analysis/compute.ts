// Every figure and every sentence with a figure is made here. The model only
// chooses what to calculate.
import { CHART_TYPES, MAX_CHART_CATEGORIES, MAX_CHART_SERIES, MAX_PETALS, MAX_SLICES, MIN_PETALS, exactFigure, isChart, isRound, type Chart, type ChartType } from "./chart-contracts";
import { parsePeriod, type Column, type DataTable, type Issue, type Period } from "./table-data";

export type Language = "en" | "zh" | "de";
export type Filter = { column: string; op: "is" | "not" | "contains" | "atLeast" | "atMost" | "above" | "below"; values: string[] };
export type ChartPlan = {
  title: string; chart: ChartType; groupBy: string; period?: "day" | "month" | "quarter" | "year"; series?: string;
  measures: string[]; /** Multiplied with the measure row by row, such as price with quantity. */ times?: string;
  aggregate: "sum" | "average" | "count" | "min" | "max"; show: "value" | "share" | "growth"; /** Time column for the growth of each group. */ over?: string;
  sort: "none" | "desc" | "asc"; top?: number; filters: Filter[];
};
export type AnalysisPlan = { table?: string; dropDuplicates: boolean; charts: ChartPlan[] };
export type AnalysisChart = { title: string; description: string; chart: Chart; findings: string[] };

export class PlanError extends Error {}

const round = (value: number) => Number(value.toFixed(6));
const pick = <T>(language: Language, zh: T, de: T, en: T) => language === "zh" ? zh : language === "de" ? de : en;
const same = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
const MONTH_NAMES = { de: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"], en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] };

export function periodLabel(key: string, language: Language) {
  const names = MONTH_NAMES[language === "de" ? "de" : "en"];
  const [year, rest, date] = key.split("-");
  if (key.startsWith("M")) return language === "zh" ? `${+key.slice(1)}月` : names[+key.slice(1) - 1];
  if (/^Q\d$/.test(key)) return language === "zh" ? `第${"一二三四"[+key[1] - 1]}季度` : key;
  if (!rest) return language === "zh" ? `${year}年` : year;
  if (rest.startsWith("Q")) return language === "zh" ? `${year}年${rest}` : `${rest} ${year}`;
  if (!date) return language === "zh" ? `${year}年${+rest}月` : `${names[+rest - 1]} ${year}`;
  return language === "zh" ? `${year}/${+rest}/${+date}` : language === "de" ? `${date}.${rest}.${year}` : `${names[+rest - 1]} ${+date}, ${year}`;
}
const GRAINS = ["day", "month", "quarter", "year"] as const;
type Grain = typeof GRAINS[number];
const quarterOf = (key: string) => key.length > 4 && !key.includes("Q") ? `${key.slice(0, 4)}-Q${Math.ceil(+key.slice(5, 7) / 3)}` : key;
const coarsen = (key: string, grain: Grain) => !/^\d/.test(key) ? key : grain === "year" ? key.slice(0, 4) : grain === "quarter" ? quarterOf(key) : grain === "month" ? key.slice(0, 7) : key;

/** One grain for the whole column: the requested one, but never finer than the data and never with too many points. */
function periodKeys(periods: Array<Period | null>, wanted?: Grain) {
  const present = periods.flatMap(period => period ? [period] : []);
  const at = Math.max(wanted ? GRAINS.indexOf(wanted) : 0, ...present.map(period => GRAINS.indexOf(period.grain as Grain)));
  let grain = GRAINS[at];
  const keys = () => periods.map(period => period && coarsen(period.key, grain));
  while (grain !== "year" && new Set(keys()).size > MAX_CHART_CATEGORIES) grain = GRAINS[GRAINS.indexOf(grain) + 1];
  return { keys: keys(), grain, changed: Boolean(wanted) && grain !== wanted && /^\d/.test(present[0]?.key ?? "") };
}
/** All periods from the first to the last, so that a month without data leaves a gap instead of vanishing. */
function everyPeriod(keys: string[], grain: Grain) {
  const sorted = [...new Set(keys)].sort();
  if (grain === "day" || sorted.length < 2) return sorted;
  const [first, last] = [sorted[0], sorted[sorted.length - 1]];
  const size = first.startsWith("M") || grain === "month" ? 12 : first.startsWith("Q") || grain === "quarter" ? 4 : 1;
  const index = (key: string) => /^\d/.test(key) ? +key.slice(0, 4) * size + (key.length > 4 ? +key.slice(5).replace("Q", "") - 1 : 0) : +key.slice(1) - 1;
  const name = (value: number) => {
    const part = value % size + 1;
    const text = size === 12 ? String(part).padStart(2, "0") : `Q${part}`;
    return !/^\d/.test(first) ? (size === 12 ? `M${text}` : text) : size === 1 ? String(value) : `${Math.floor(value / size)}-${text}`;
  };
  const count = index(last) - index(first) + 1;
  return count > MAX_CHART_CATEGORIES ? sorted : Array.from({ length: count }, (_, step) => name(index(first) + step));
}

function columnNamed(table: DataTable, name: string): Column {
  const wanted = same(name);
  const column = table.columns.find(item => item.name === name) ?? table.columns.find(item => same(item.name) === wanted);
  if (!column) throw new PlanError(`There is no column "${name}". Use one of: ${table.columns.map(item => item.name).join(", ")}.`);
  return column;
}

function matches(column: Column, row: number, { op, values }: Filter): boolean {
  if (column.type === "time") {
    const key = column.periods![row]?.key;
    if (!key) return false;
    return (op === "is" || op === "contains" ? values.some.bind(values) : values.every.bind(values))((value: string) => {
      const target = parsePeriod(value)?.key ?? (/^\d{4}$/.test(value) ? value : null);
      if (!target) throw new PlanError(`"${value}" is not a date for the column "${column.name}".`);
      const part = target.includes("Q") && target.length > 4 ? quarterOf(key) : key.slice(0, target.length);
      return op === "not" ? part !== target : op === "atLeast" ? part >= target : op === "atMost" ? part <= target : op === "above" ? part > target : op === "below" ? part < target : part === target;
    });
  }
  const number = column.numbers?.[row];
  if (column.type === "number" && (op !== "contains")) {
    if (number === null || number === undefined) return false;
    const limits = values.map(value => Number(value));
    if (limits.some(value => !Number.isFinite(value))) throw new PlanError(`The column "${column.name}" can only be compared with plain numbers.`);
    return op === "is" ? limits.includes(number) : op === "not" ? !limits.includes(number) : op === "atLeast" ? number >= limits[0] : op === "atMost" ? number <= limits[0] : op === "above" ? number > limits[0] : number < limits[0];
  }
  const text = same(column.texts[row]);
  const found = values.some(value => op === "contains" ? text.includes(same(value)) : text === same(value));
  return op === "not" ? !found : found;
}

type Cell = { sum: number; count: number; min: number; max: number };
const value = (cell: Cell | undefined, aggregate: ChartPlan["aggregate"]) => !cell ? null
  : aggregate === "count" ? cell.count : aggregate === "average" ? cell.sum / cell.count : aggregate === "min" ? cell.min : aggregate === "max" ? cell.max : cell.sum;

function runChart(table: DataTable, plan: ChartPlan, rows: number[], language: Language, note: (text: string) => void): AnalysisChart {
  const group = columnNamed(table, plan.groupBy);
  const split = plan.series && same(plan.series) !== same(plan.groupBy) ? columnNamed(table, plan.series) : undefined;
  const { show } = plan;
  let { aggregate } = plan;
  const measures = aggregate === "count" ? [] : plan.measures.map(name => columnNamed(table, name));
  if (aggregate !== "count" && !measures.length) throw new PlanError("measures needs at least one number column, or use aggregate count.");
  for (const column of measures) if (column.type !== "number") throw new PlanError(`The column "${column.name}" has no numbers. Number columns: ${table.columns.filter(item => item.type === "number").map(item => item.name).join(", ") || "none"}.`);
  if (measures.length > 1 && (split || plan.times)) throw new PlanError("Use either several measures or a series column, not both.");
  if (new Set(measures.map(column => column.unit)).size > 1) throw new PlanError("Measures with different units need separate charts.");
  const factor = plan.times ? columnNamed(table, plan.times) : undefined;
  if (factor && factor.type !== "number") throw new PlanError(`The column "${factor.name}" has no numbers.`);
  const unit = aggregate === "count" ? "" : [measures[0].unit, factor?.unit ?? ""].filter(Boolean).find(item => item !== "%") ?? measures[0].unit;
  if (unit === "%" && aggregate === "sum") {
    aggregate = "average";
    note(pick(language, `“${measures[0].name}”是百分比，相加没有意义，已改为平均值。`, `„${measures[0].name}“enthält Prozentwerte. Statt der Summe wird der Durchschnitt gezeigt.`, `“${measures[0].name}” holds percentages, so the average is shown instead of a sum.`));
  }
  const measure = aggregate === "count" ? pick(language, "记录数", "Anzahl", "Number of entries") : measures.map(column => column.name).join(" / ") + (factor ? ` × ${factor.name}` : "");

  const blank = pick(language, "（空白）", "(leer)", "(blank)");
  const other = pick(language, "其他", "Sonstige", "Other");
  let used = rows;
  for (const filter of plan.filters) {
    const column = columnNamed(table, filter.column);
    used = used.filter(row => matches(column, row, filter));
    if (!used.length) throw new PlanError(`No row matches ${filter.values.join(", ")} in "${column.name}". Some of its values: ${[...new Set(column.texts)].filter(Boolean).slice(0, 25).join(", ")}.`);
  }
  if (aggregate !== "count") {
    const empty = used.filter(row => measures.every(column => column.numbers![row] === null && !column.texts[row]) || (factor && factor.numbers![row] === null)).length;
    if (empty) note(pick(language, `有 ${empty} 行没有“${measure}”的数值，没有计入。`, `${empty} Zeilen ohne Wert für „${measure}“ sind nicht enthalten.`, `${empty} rows without a value for “${measure}” are not included.`));
  }

  // Growth of each group compares its first and last period.
  const growthOver = show === "growth" && group.type !== "time" ? plan.over ? columnNamed(table, plan.over) : table.columns.find(column => column.type === "time") : undefined;
  if (show === "growth" && group.type !== "time" && growthOver?.type !== "time") throw new PlanError("Growth needs a time column in over.");
  const time = group.type === "time" ? periodKeys(group.periods!, plan.period) : null;
  const overTime = growthOver ? periodKeys(growthOver.periods!, plan.period) : null;
  if (time?.changed || overTime?.changed) note(pick(language, "时间单位已按数据的精细程度调整。", "Der Zeitraum wurde an die Genauigkeit der Daten angepasst.", "The time unit was adapted to the detail of the data."));
  const groupKey = (row: number) => time ? time.keys[row] : group.texts[row] || blank;
  const undated = used.filter(row => (time && !time.keys[row]) || (overTime && !overTime.keys[row])).length;
  if (undated) note(pick(language, `有 ${undated} 行没有可识别的日期，没有计入。`, `${undated} Zeilen ohne erkennbares Datum sind nicht enthalten.`, `${undated} rows without a readable date are not included.`));

  const cells = new Map<string, Map<string, Cell>>();
  const put = (name: string, key: string, amount: number) => {
    const line = cells.get(name) ?? cells.set(name, new Map()).get(name)!;
    const cell = line.get(key);
    if (!cell) line.set(key, { sum: amount, count: 1, min: amount, max: amount });
    else { cell.sum += amount; cell.count += 1; cell.min = Math.min(cell.min, amount); cell.max = Math.max(cell.max, amount); }
  };
  const factorShare = factor?.unit === "%" || (factor && measures[0]?.unit === "%") ? 0.01 : 1;
  for (const row of used) {
    const key = groupKey(row);
    if (!key || (overTime && !overTime.keys[row])) continue;
    // With growth of groups, the periods take the place of the series.
    const line = overTime ? overTime.keys[row]! : split ? (split.type === "time" ? split.periods![row] && periodLabel(split.periods![row]!.key, language) : split.texts[row]) || blank : "";
    if (aggregate === "count") put(line || measure, key, 1);
    else for (const column of measures) {
      const amount = column.numbers![row];
      const times = factor ? factor.numbers![row] : 1;
      if (amount !== null && times !== null) put(line || (measures.length > 1 ? column.name : measure), key, amount * times * factorShare);
    }
  }
  if (!cells.size) throw new PlanError("The selected columns have no values together.");
  const read = (name: string, key: string) => { const result = value(cells.get(name)?.get(key), aggregate); return result === null ? null : round(result); };
  const all = [...new Set([...cells.values()].flatMap(line => [...line.keys()]))];
  let keys = time ? everyPeriod(all, time.grain) : all;
  let names = [...cells.keys()];
  // Several measures keep the order of the plan: in a combination chart the last one is the line.
  if (measures.length > 1) names = measures.map(column => column.name).filter(name => cells.has(name));
  const label = (key: string) => (time ? periodLabel(key, language) : key).slice(0, 80);
  let type = plan.chart;
  let shownUnit = unit;
  let series: Array<{ name: string; values: Array<number | null> }>;
  const figure = (amount: number) => exactFigure(amount, shownUnit, language);
  const signed = (amount: number) => (amount > 0 ? "+" : "") + exactFigure(amount, "%", language);
  const findings: string[] = [];
  let range = "";
  const additive = aggregate === "sum" || aggregate === "count";
  const joined = pick(language, "、", ", ", ", ");

  if (overTime) {
    const periods = names.sort();
    const [first, last] = [periods[0], periods[periods.length - 1]];
    if (first === last) throw new PlanError("Growth needs at least two periods. Choose a finer period or show value.");
    const usable = keys.filter(key => (read(first, key) ?? 0) > 0 && read(last, key) !== null);
    const skipped = keys.filter(key => !usable.includes(key));
    if (!usable.length) throw new PlanError("No group has a value in both the first and the last period. Show value instead.");
    const [from, to] = [periodLabel(first, language), periodLabel(last, language)];
    if (skipped.length) note(pick(language, `${skipped.slice(0, 5).join("、")}${skipped.length > 5 ? "等" : ""}在${from}或${to}没有可比较的数值，无法计算增长率。`, `Für ${skipped.slice(0, 5).join(", ")} fehlt ein vergleichbarer Wert in ${from} oder ${to}. Ein Wachstum ist dort nicht berechenbar.`, `${skipped.slice(0, 5).join(", ")} had no comparable value in ${from} or ${to}, so no growth can be calculated.`));
    range = pick(language, `${from} 与 ${to} 相比`, `${to} gegenüber ${from}`, `${to} compared with ${from}`);
    const growth = new Map(usable.map(key => [key, round((read(last, key)! / read(first, key)! - 1) * 100)]));
    const ranked = [...usable].sort((a, b) => growth.get(b)! - growth.get(a)!);
    const detail = (key: string) => pick(language, `${label(key)}（${signed(growth.get(key)!)}，从 ${figure(read(first, key)!)} 到 ${figure(read(last, key)!)}）`, `${label(key)} (${signed(growth.get(key)!)}, von ${figure(read(first, key)!)} auf ${figure(read(last, key)!)})`, `${label(key)} (${signed(growth.get(key)!)}, from ${figure(read(first, key)!)} to ${figure(read(last, key)!)})`);
    const best = growth.get(ranked[0])!;
    findings.push(best > 0 ? pick(language, "增长最快：", "Am stärksten gewachsen: ", "Fastest growing: ") + detail(ranked[0]) : pick(language, "没有任何一项增长，下降最少的是：", "Nichts ist gewachsen. Am wenigsten gesunken: ", "Nothing grew. The smallest decline: ") + detail(ranked[0]));
    const worst = ranked[ranked.length - 1];
    if (ranked.length > 1) findings.push((growth.get(worst)! < 0 ? pick(language, "下降最多：", "Am stärksten gesunken: ", "Largest decline: ") : pick(language, "增长最慢：", "Am schwächsten gewachsen: ", "Slowest growing: ")) + detail(worst));
    keys = plan.sort === "asc" ? ranked.reverse() : ranked;
    series = [{ name: pick(language, "增长率", "Wachstum", "Growth"), values: keys.map(key => growth.get(key)!) }];
    shownUnit = "%";
    if (type !== "column") type = "bar";
  } else {
    // Too many series: the largest stay, the rest is added up where that is meaningful.
    const size = (name: string) => keys.reduce((sum, key) => sum + Math.abs(read(name, key) ?? 0), 0);
    if (names.length > MAX_CHART_SERIES) {
      const ranked = [...names].sort((a, b) => size(b) - size(a));
      const kept = additive ? ranked.slice(0, MAX_CHART_SERIES - 1) : ranked.slice(0, MAX_CHART_SERIES);
      if (additive) {
        const rest = ranked.slice(kept.length);
        const line = new Map<string, Cell>();
        for (const key of keys) {
          const parts = rest.flatMap(name => { const cell = cells.get(name)?.get(key); return cell ? [cell] : []; });
          if (parts.length) line.set(key, { sum: parts.reduce((sum, cell) => sum + cell.sum, 0), count: parts.reduce((sum, cell) => sum + cell.count, 0), min: 0, max: 0 });
        }
        cells.set(other, line);
        kept.push(other);
      }
      note(pick(language, `“${split?.name ?? measure}”共有 ${names.length} 项，图中只单独显示最大的 ${additive ? kept.length - 1 : kept.length} 项${additive ? "，其余合并为“其他”" : ""}。`, `„${split?.name ?? measure}“ hat ${names.length} Einträge. Einzeln gezeigt werden die ${additive ? kept.length - 1 : kept.length} größten${additive ? ", der Rest als „Sonstige“" : ""}.`, `“${split?.name ?? measure}” has ${names.length} entries. The largest ${additive ? kept.length - 1 : kept.length} are shown separately${additive ? ", the rest as “Other”" : ""}.`));
      names = kept;
    }
    const sums = new Map(keys.map(key => [key, names.reduce((sum, name) => sum + (read(name, key) ?? 0), 0)]));
    // Actual and target, or income and expenses, are not parts of one total.
    const separate = measures.length > 1 && names.length > 1 && type !== "stacked";
    const whole = round([...sums.values()].reduce((sum, amount) => sum + amount, 0));
    const single = names.length === 1;
    const share = (amount: number) => whole > 0 && [...sums.values()].every(item => item >= 0) && additive ? exactFigure(amount / whole * 100, "%", language) : "";
    const withShare = (key: string) => { const part = single ? share(sums.get(key)!) : ""; return `${label(key)}${pick(language, "（", " (", " (")}${figure(sums.get(key)!)}${part ? pick(language, `，占 ${part}`, `, ${part}`, `, ${part}`) : ""}${pick(language, "）", ")", ")")}`; };
    if (additive && show !== "growth" && separate) for (const name of names) {
      const amount = figure(round(keys.reduce((sum, key) => sum + (read(name, key) ?? 0), 0)));
      findings.push(pick(language, `${name}合计 ${amount}`, `${name} insgesamt: ${amount}`, `Total ${name}: ${amount}`));
    } else if (additive && show !== "growth") findings.push(pick(language, `${measure}合计 ${figure(whole)}`, `${measure} insgesamt: ${figure(whole)}`, `Total ${measure}: ${figure(whole)}`));
    const present = keys.filter(key => names.some(name => read(name, key) !== null));
    const ranked = [...present].sort((a, b) => sums.get(b)! - sums.get(a)!);
    if (time) {
      range = present.length > 1 ? `${label(present[0])} – ${label(present[present.length - 1])}` : label(present[0]);
      const missing = keys.filter(key => !present.includes(key));
      if (missing.length) note(pick(language, `这些时间没有数据，图中留空：${missing.slice(0, 6).map(label).join("、")}${missing.length > 6 ? "等" : ""}。`, `Für diese Zeiträume gibt es keine Daten: ${missing.slice(0, 6).map(label).join(", ")}.`, `There is no data for: ${missing.slice(0, 6).map(label).join(", ")}.`));
      for (const name of single ? names : names.filter(item => item !== other)) {
        const line = present.filter(key => read(name, key) !== null);
        const [first, last] = [line[0], line[line.length - 1]];
        const [start, end] = [read(name, first)!, read(name, last)!];
        if (line.length < 2 || start <= 0) continue;
        const change = signed((end / start - 1) * 100);
        findings.push((single ? "" : name + pick(language, "：", ": ", ": ")) + pick(language, `从${label(first)}的 ${figure(start)} 到${label(last)}的 ${figure(end)}，变化 ${change}`, `von ${figure(start)} (${label(first)}) auf ${figure(end)} (${label(last)}), Veränderung ${change}`, `from ${figure(start)} (${label(first)}) to ${figure(end)} (${label(last)}), a change of ${change}`));
      }
    }
    if ((single || additive) && !separate && ranked.length > 1 && show !== "growth" && sums.get(ranked[0]) !== sums.get(ranked[ranked.length - 1])) {
      findings.push(pick(language, "最高：", "Höchster Wert: ", "Highest: ") + withShare(ranked[0]) + (ranked.length > 2 ? pick(language, "；最低：", "; niedrigster Wert: ", "; lowest: ") + withShare(ranked[ranked.length - 1]) : ""));
      if (!time && single && ranked.length > 4 && share(1)) findings.push(pick(language, `前三项（${ranked.slice(0, 3).map(label).join("、")}）合计占 `, `Die ersten drei (${ranked.slice(0, 3).map(label).join(", ")}) machen zusammen aus: `, `The top three (${ranked.slice(0, 3).map(label).join(", ")}) together make up `) + share(ranked.slice(0, 3).reduce((sum, key) => sum + sums.get(key)!, 0)));
    }
    if (!single && !time && additive && !separate) {
      const best = [...names].filter(name => name !== other).sort((a, b) => size(b) - size(a))[0];
      findings.push(pick(language, `合计最高的是${best}：`, `Insgesamt am höchsten ist ${best}: `, `Highest in total is ${best}: `) + figure(keys.reduce((sum, key) => sum + (read(best, key) ?? 0), 0)));
    }

    // The user sees the largest first unless the order itself has a meaning.
    if (!time) {
      if (plan.sort === "asc") keys = ranked.reverse();
      else if (plan.sort === "desc" || isRound(type)) keys = ranked;
      else keys = present;
    } else if (plan.sort !== "none" && type !== "line") keys = plan.sort === "asc" ? ranked.reverse() : ranked;
    const partsOfWhole = isRound(type) && single && additive && keys.every(key => (sums.get(key) ?? 0) >= 0) && whole > 0;
    if (isRound(type) && !partsOfWhole) {
      type = time ? "column" : "bar";
      note(pick(language, "饼图和环形图只能表示一个整体的各部分（不能有负数、平均值或多个系列），已改用柱状图或条形图。", "Kreisdiagramme zeigen nur Teile eines Ganzen. Deshalb wird hier ein Säulen- oder Balkendiagramm verwendet.", "Pie charts only show parts of one whole, so a bar or column chart is used here."));
    }
    if (type === "stacked" && (single || !additive || show === "growth" || names.some(name => keys.some(key => (read(name, key) ?? 0) < 0)))) {
      type = "column";
      note(pick(language, "堆叠图需要多个可以相加的系列（不能有负数、平均值或增长率），已改用普通柱状图。", "Ein Stapeldiagramm braucht mehrere Reihen, die sich addieren lassen. Deshalb wird hier ein einfaches Säulendiagramm verwendet.", "A stacked chart needs several series that can be added up, so a plain column chart is used here."));
    }
    if (type === "rose" && (!single || show === "growth" || present.length < MIN_PETALS || !present.some(key => sums.get(key)! > 0) || present.some(key => sums.get(key)! < 0))) {
      type = time ? "column" : "bar";
      note(pick(language, "玫瑰图需要一个系列、至少 3 项，并且不能有负数，已改用柱状图或条形图。", "Ein Rosendiagramm braucht eine Reihe mit mindestens 3 Einträgen ohne negative Werte. Deshalb wird hier ein Säulen- oder Balkendiagramm verwendet.", "A rose chart needs one series with at least 3 entries and no negative values, so a bar or column chart is used here."));
    }
    if (type === "combo" && (split || show === "growth")) {
      type = "column";
      note(pick(language, "组合图需要两个单位相同的数值列，已改用普通柱状图。", "Ein Kombidiagramm braucht zwei Zahlenspalten mit derselben Einheit. Deshalb wird hier ein Säulendiagramm verwendet.", "A combination chart needs two number columns with the same unit, so a column chart is used here."));
    }
    let gathered: number | undefined;
    // A rose shows the small rest as one petal, unless the petals are periods or cannot be added up.
    const gathers = isRound(type) || (type === "rose" && additive && !time && !plan.top);
    const most = isRound(type) ? MAX_SLICES : type === "rose" ? MAX_PETALS : time ? MAX_CHART_CATEGORIES : type === "stacked" || type === "combo" ? 12 : 20;
    const limit = isRound(type) ? most : Math.min(plan.top ?? MAX_CHART_CATEGORIES, most);
    if (isRound(type)) keys = keys.filter(key => sums.get(key)! > 0);
    if (keys.length > limit) {
      const count = keys.length;
      const keep = time ? keys.slice(-limit) : (plan.sort === "none" && !gathers ? ranked.slice(0, limit) : keys.slice(0, limit));
      if (gathers) {
        const large = [...keys].sort((a, b) => sums.get(b)! - sums.get(a)!).slice(0, limit - 1);
        keys = keys.filter(key => large.includes(key));
        gathered = round(whole - keys.reduce((sum, key) => sum + sums.get(key)!, 0));
        note(pick(language, `共有 ${count} 项，图中显示最大的 ${keys.length} 项，其余合并为“其他”。`, `Von ${count} Einträgen sind die ${keys.length} größten einzeln gezeigt, der Rest als „Sonstige“.`, `Of ${count} entries the largest ${keys.length} are shown, the rest as “Other”.`));
      } else {
        keys = keep;
        note(pick(language, `共有 ${count} 项，图中显示其中 ${limit} 项；合计和占比按全部数据计算。`, `Das Diagramm zeigt ${limit} von ${count} Einträgen. Summen und Anteile beziehen sich auf alle Daten.`, `The chart shows ${limit} of ${count} entries. Totals and shares refer to all data.`));
      }
    }
    if (show === "share" && !isRound(type) && share(1)) {
      shownUnit = "%";
      series = names.map(name => ({ name, values: keys.map(key => { const amount = read(name, key); return amount === null ? null : round(amount / whole * 100); }) }));
    } else if (show === "growth") {
      const order = everyPeriod(keys, time!.grain);
      keys = order.slice(1);
      if (!keys.length) throw new PlanError("Growth needs at least two periods. Choose a finer period or show value.");
      series = names.map(name => ({ name, values: keys.map((key, index) => {
        const [before, now] = [read(name, order[index]), read(name, key)];
        return before && before > 0 && now !== null ? round((now / before - 1) * 100) : null;
      }) })).filter(item => item.values.some(amount => amount !== null));
      if (!series.length) throw new PlanError("No growth can be calculated from these values. Show value instead.");
      if (series.length === 1) {
        const steps = keys.flatMap((key, index) => series[0].values[index] === null ? [] : [{ key, amount: series[0].values[index]! }]).sort((a, b) => b.amount - a.amount);
        findings.push(pick(language, `增长最多的是${label(steps[0].key)}（${signed(steps[0].amount)}）`, `Größter Anstieg: ${label(steps[0].key)} (${signed(steps[0].amount)})`, `Largest increase: ${label(steps[0].key)} (${signed(steps[0].amount)})`)
          + (steps.length > 1 ? pick(language, `，变化最低的是${label(steps[steps.length - 1].key)}（${signed(steps[steps.length - 1].amount)}）`, `, geringste Veränderung: ${label(steps[steps.length - 1].key)} (${signed(steps[steps.length - 1].amount)})`, `, lowest change: ${label(steps[steps.length - 1].key)} (${signed(steps[steps.length - 1].amount)})`) : ""));
      }
      range += pick(language, "，与上一期相比", ", gegenüber der Vorperiode", ", compared with the period before");
      shownUnit = "%";
      if (isRound(type)) type = "column";
    } else series = names.map(name => ({ name, values: keys.map(key => read(name, key)) }));
    if (type === "combo" && series.length === 1) {
      const known = series[0].values.filter((amount): amount is number => amount !== null);
      const average = round(known.reduce((sum, amount) => sum + amount, 0) / known.length);
      const name = pick(language, "平均值", "Durchschnitt", "Average");
      series.push({ name, values: keys.map(() => average) });
      findings.push(`${name}${pick(language, "：", ": ", ": ")}${figure(average)}`);
    }
    if (gathered !== undefined) { keys = [...keys, other]; series[0].values.push(gathered); }
  }

  const categories = keys.map(key => label(key));
  const width = (text: string) => [...text].reduce((sum, character) => sum + (/[\u2e80-\uffef]/.test(character) ? 2 : 1), 0);
  // Many or long names are readable only beside horizontal bars.
  if (type === "column" && !time && (categories.length > 12 || categories.reduce((sum, item) => sum + width(item) + 2, 0) > 70)) type = "bar";
  if (type === "line" && categories.length === 1) type = "column";
  const chart: Chart = { type, categories, unit: shownUnit, series: series.map(item => ({ name: item.name.slice(0, 80), values: item.values })) };
  if (!isChart(chart)) throw new PlanError("This selection has no values that can be drawn. Choose other columns.");
  const how = { sum: pick(language, "合计", "Summe", "sum"), average: pick(language, "平均值", "Durchschnitt", "average"), min: pick(language, "最小值", "Minimum", "minimum"), max: pick(language, "最大值", "Maximum", "maximum"), count: "" }[aggregate];
  const operators = { is: "=", not: "≠", contains: pick(language, "包含", "enthält", "contains"), atLeast: "≥", atMost: "≤", above: ">", below: "<" };
  const description = [measure + (how ? pick(language, `（${how}）`, ` (${how})`, ` (${how})`) : ""), pick(language, `按${group.name}`, `nach ${group.name}`, `by ${group.name}`) + (split ? pick(language, `和${split.name}`, ` und ${split.name}`, ` and ${split.name}`) : ""), range,
    ...plan.filters.map(filter => `${filter.column} ${operators[filter.op]} ${filter.values.join(joined)}`)].filter(Boolean).join(" · ");
  return { title: plan.title, description: description.slice(0, 400), chart, findings: findings.slice(0, 6) };
}

function issueText(issue: Issue, language: Language): string {
  const at = "rows" in issue && issue.rows.length ? pick(language, `（第 ${issue.rows.join("、")} 行${issue.count > issue.rows.length ? "等" : ""}）`, ` (Zeile ${issue.rows.join(", ")}${issue.count > issue.rows.length ? " …" : ""})`, ` (row ${issue.rows.join(", ")}${issue.count > issue.rows.length ? " …" : ""})`) : "";
  switch (issue.kind) {
    case "totals": return pick(language, `表里有 ${issue.count} 行合计${at}，为避免重复计算没有计入。`, `${issue.count} Summenzeilen${at} sind nicht enthalten, damit nichts doppelt zählt.`, `${issue.count} total rows${at} are not included, so that nothing counts twice.`);
    case "duplicates": return pick(language, `有 ${issue.count} 行与前面的行完全相同${at}，目前仍计算在内。如果是重复录入，可以说“去掉重复行”。`, `${issue.count} Zeilen sind doppelt${at} und zählen mit. Sag „ohne doppelte Zeilen“, falls das ein Versehen ist.`, `${issue.count} rows are exact duplicates${at} and still count. Say “remove duplicate rows” if they are a mistake.`);
    case "truncated": return pick(language, `表格太大，只分析了前 ${issue.count} 行，结果不代表全部数据。`, `Die Tabelle ist zu groß. Nur die ersten ${issue.count} Zeilen wurden ausgewertet.`, `The table is too large. Only the first ${issue.count} rows were analysed.`);
    case "notNumber": return pick(language, `“${issue.column}”有 ${issue.count} 个单元格不是数字${at}，没有计入。`, `„${issue.column}“ enthält ${issue.count} Zellen ohne Zahl${at}. Sie sind nicht enthalten.`, `“${issue.column}” has ${issue.count} cells that are not numbers${at}. They are not included.`);
    case "units": return pick(language, `“${issue.column}”单位不一致：按 ${issue.unit} 计算，${issue.count} 行单位为 ${issue.others.join("、")} 的数据${at}没有计入。`, `„${issue.column}“ hat verschiedene Einheiten: gerechnet wird in ${issue.unit}, ${issue.count} Zeilen in ${issue.others.join(", ")}${at} fehlen.`, `“${issue.column}” mixes units: ${issue.unit} is used, and ${issue.count} rows in ${issue.others.join(", ")}${at} are not included.`);
    case "notDate": return pick(language, `“${issue.column}”有 ${issue.count} 个日期无法识别${at}。`, `„${issue.column}“ enthält ${issue.count} nicht erkennbare Datumsangaben${at}.`, `“${issue.column}” has ${issue.count} dates that could not be read${at}.`);
    case "dateOrder": return pick(language, `“${issue.column}”的日期按“日/月/年”理解。如果应该是“月/日/年”，请告诉我。`, `Datumsangaben in „${issue.column}“ sind als Tag/Monat/Jahr gelesen.`, `Dates in “${issue.column}” were read as day/month/year.`);
    case "thousands": return pick(language, `“${issue.column}”里的“.”按千位分隔符理解（1.234 = 1234）。`, `Der Punkt in „${issue.column}“ ist als Tausenderpunkt gelesen (1.234 = 1234).`, `The dot in “${issue.column}” was read as a thousands separator (1.234 = 1234).`);
    case "totalColumn": return pick(language, `“${issue.column}”是合计列，为避免重复计算没有计入。`, `Die Summenspalte „${issue.column}“ ist nicht enthalten.`, `The total column “${issue.column}” is not included.`);
  }
}

/** Carry out a plan. Throws PlanError with a message the model can act on. */
export function runPlan(table: DataTable, plan: AnalysisPlan, language: Language): { charts: AnalysisChart[]; notes: string[] } {
  const notes: string[] = [];
  const add = (text: string) => { if (!notes.includes(text)) notes.push(text); };
  const drop = new Set(plan.dropDuplicates ? table.duplicateRows : []);
  const rows = Array.from({ length: table.rowCount }, (_, index) => index).filter(index => !drop.has(index));
  const charts = plan.charts.map(chart => runChart(table, chart, rows, language, add));
  const involved = new Set(plan.charts.flatMap(chart => [chart.groupBy, chart.series, chart.times, chart.over, ...chart.measures, ...chart.filters.map(filter => filter.column)]).filter(name => name !== undefined).map(same));
  const general = table.issues.filter(issue => !("column" in issue) || issue.kind === "totalColumn" || involved.has(same(issue.column)));
  for (const issue of general) {
    if (issue.kind === "duplicates" && plan.dropDuplicates) add(pick(language, `已去掉 ${issue.count} 行重复数据。`, `${issue.count} doppelte Zeilen wurden entfernt.`, `${issue.count} duplicate rows were removed.`));
    else add(issueText(issue, language));
  }
  return { charts, notes: notes.slice(0, 12) };
}

const text = (item: unknown, limit = 200) => typeof item === "string" ? item.replace(/\s+/g, " ").trim().slice(0, limit) : typeof item === "number" ? String(item) : "";
const one = <T extends string>(item: unknown, allowed: readonly T[], fallback: T) => allowed.includes(item as T) ? item as T : fallback;
const TYPE_NAMES: Record<string, ChartType> = { combination: "combo", mixed: "combo", nightingale: "rose", "stacked column": "stacked", "stacked bar": "stacked", donut: "doughnut" };
const object = (item: unknown): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item);
/** Accept small variations in the model's plan. */
export function normalizePlan(source: unknown): AnalysisPlan {
  if (!object(source) || !Array.isArray(source.charts)) throw new PlanError("charts is missing.");
  const charts = source.charts.filter(object).slice(0, 4).map((item): ChartPlan => {
    const groupBy = text(item.groupBy);
    if (!groupBy) throw new PlanError("Each chart needs groupBy.");
    const measures = (Array.isArray(item.measures) ? item.measures : [item.measure]).map(entry => text(entry)).filter(Boolean).slice(0, MAX_CHART_SERIES);
    const top = typeof item.top === "number" && Number.isSafeInteger(item.top) && item.top > 0 ? Math.min(item.top, MAX_CHART_CATEGORIES) : undefined;
    const period = GRAINS.find(grain => grain === item.period);
    return { title: text(item.title, 120) || measures.join(" / ") || groupBy, chart: one(TYPE_NAMES[text(item.chart).toLowerCase()] ?? item.chart, CHART_TYPES, "column"), groupBy, measures,
      ...(period ? { period } : {}), ...(text(item.series) ? { series: text(item.series) } : {}), ...(text(item.times) ? { times: text(item.times) } : {}), ...(text(item.over) ? { over: text(item.over) } : {}),
      aggregate: one(item.aggregate, ["sum", "average", "count", "min", "max"] as const, measures.length ? "sum" : "count"), show: one(item.show, ["value", "share", "growth"] as const, "value"),
      sort: one(item.sort, ["none", "desc", "asc"] as const, "none"), ...(top ? { top } : {}),
      filters: (Array.isArray(item.filters) ? item.filters : []).filter(object).slice(0, 6).flatMap((filter): Filter[] => {
        const values = (Array.isArray(filter.values) ? filter.values : [filter.value ?? filter.values]).map(entry => text(entry)).filter(Boolean).slice(0, 30);
        return text(filter.column) && values.length ? [{ column: text(filter.column), op: one(filter.op, ["is", "not", "contains", "atLeast", "atMost", "above", "below"] as const, "is"), values }] : [];
      }) };
  });
  if (!charts.length) throw new PlanError("The plan has no chart.");
  return { ...(text(source.table) ? { table: text(source.table) } : {}), dropDuplicates: source.dropDuplicates === true, charts };
}
