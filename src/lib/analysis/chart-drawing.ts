// One drawing of a chart for every place that has no native chart: the chat, the
// previews, the PDF, and rose charts in Word and PowerPoint. It returns plain
// marks, and each place only paints them.
import { OTHER_COLOR, axisTicks, chartDecimals, exactFigure, formatNumber, isRound, withUnit, type Chart } from "./chart-contracts";

export type PathMark = { kind: "path"; d: string; fill?: string; stroke?: string; width?: number };
export type TextMark = {
  kind: "text"; x: number; y: number; text: string; color: string; bold?: boolean; anchor?: "middle" | "end";
  /** y is the middle of the text instead of its base line. */ middle?: boolean;
  /** Follows the text in the quiet colour. */ rest?: string;
  /** A light edge keeps the text readable on a line. */ halo?: boolean;
};
export type Mark = PathMark | TextMark;
export type Zone = { x: number; y: number; w: number; h: number };
export type Drawing = { marks: Mark[]; zones: Zone[]; anchors: Array<{ x: number; y: number }>; colors: string[] };
export type Measure = (text: string, font: number, bold?: boolean) => number;

export const CHART_INK = "#22302c";
export const CHART_MUTED = "#5c6b66";
const GRID = "#e1e7e4";
const isWide = (character: string) => /[\u2e80-\uffef]/.test(character);
const estimate: Measure = (text, font) => [...text].reduce((sum, character) => sum + (isWide(character) ? 1 : 0.56), 0) * font;
const at = (value: number) => Number(value.toFixed(2));

/** A bar with a rounded end that starts square at the zero line. */
function barPath(x: number, y: number, w: number, h: number, end: "top" | "bottom" | "left" | "right" | "none") {
  const r = Math.min(4, w / 2, h / 2);
  const [a, b, c, d] = { top: [r, r, 0, 0], bottom: [0, 0, r, r], right: [0, r, r, 0], left: [r, 0, 0, r], none: [0, 0, 0, 0] }[end].map(at);
  const [left, top, right, bottom] = [x, y, x + w, y + h].map(at);
  return `M${at(left + a)},${top}L${at(right - b)},${top}Q${right},${top} ${right},${at(top + b)}L${right},${at(bottom - c)}Q${right},${bottom} ${at(right - c)},${bottom}L${at(left + d)},${bottom}Q${left},${bottom} ${left},${at(bottom - d)}L${left},${at(top + a)}Q${left},${top} ${at(left + a)},${top}Z`;
}
const dot = (x: number, y: number, r: number) => `M${at(x - r)},${at(y)}A${at(r)},${at(r)} 0 1 1 ${at(x + r)},${at(y)}A${at(r)},${at(r)} 0 1 1 ${at(x - r)},${at(y)}Z`;
/** A lighter step of one colour. */
function tint(color: string, strength: number) {
  const part = (from: number) => Math.round(255 + (parseInt(color.slice(from, from + 2), 16) - 255) * strength).toString(16).padStart(2, "0");
  return `#${part(1)}${part(3)}${part(5)}`;
}

/** The height that suits a chart of this width. */
export function chartHeight(chart: Chart, width: number, font: number) {
  const { type, categories, series } = chart;
  if (type === "bar") return Math.max(font * 10, categories.length * font * (series.length > 1 ? 1.2 + series.length * 1.25 : 2.7) + font * (series.length > 1 ? 5 : 0.8));
  const [share, low, high] = isRound(type) ? [0.42, 15, 22] : type === "rose" ? [0.7, 21, 27] : [0.5, 18, 27];
  return Math.max(low * font, Math.min(high * font, width * share));
}

/**
 * Draw one chart from finished figures. Width and height are in the units of the text size.
 * colors are the main colour and its accents, as #rrggbb.
 */
export function drawChart(chart: Chart, options: { width: number; height: number; font: number; colors: string[]; language: string; measure?: Measure }): Drawing {
  const { width, height, font, colors, language, measure = estimate } = options;
  const { categories, series, unit, type } = chart;
  const decimals = chartDecimals(chart);
  const figure = (value: number) => withUnit(formatNumber(value, decimals, language), unit);
  const marks: Mark[] = [];
  const zones: Zone[] = [];
  const anchors: Drawing["anchors"] = [];
  const line = font * 1.35;
  const several = series.length > 1;
  const path = (d: string, look: Omit<PathMark, "kind" | "d">) => marks.push({ kind: "path", d, ...look });
  const write = (x: number, y: number, text: string, look: Partial<TextMark> = {}) => { if (text) marks.push({ kind: "text", x: at(x), y: at(y), text, color: CHART_INK, ...look }); };
  const rule = (x1: number, y1: number, x2: number, y2: number, stroke: string) => path(`M${at(x1)},${at(y1)}L${at(x2)},${at(y2)}`, { stroke, width: 1 });
  const shorten = (text: string, room: number) => {
    if (measure(text, font) <= room) return text;
    let result = "";
    for (const character of text) {
      if (measure(result + character + "…", font) > room) break;
      result += character;
    }
    return result ? result.trimEnd() + "…" : "";
  };
  /** Break a label into at most two lines. */
  const twoLines = (text: string, room: number) => {
    if (measure(text, font) <= room) return [text];
    let first = "";
    for (const token of text.match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+\s*|\s+/g) ?? []) {
      if (measure((first + token).trimEnd(), font) > room) break;
      first += token;
    }
    return first ? [first.trimEnd(), shorten(text.slice(first.length).trimStart(), room)] : [shorten(text, room)];
  };
  const done = (used = colors) => ({ marks, zones, anchors, colors: used });

  if (type === "rose") {
    const values = series[0].values.map(value => value ?? 0);
    const highest = Math.max(...values);
    const step = Math.PI * 2 / values.length;
    // Up to five petals have a colour each. More are steps of one colour, dark for large, and every petal is named.
    const fills = values.map((value, index) => values.length <= colors.length ? colors[index] : tint(colors[0], 0.4 + 0.6 * value / highest));
    const labels = categories.map((name, index) => ({ name, value: series[0].values[index] === null ? "–" : figure(values[index]) }));
    const fit = (widest: number, extra: number, most: number) => Math.max(font * 4, Math.min(height / 2 - line * 1.4 - extra, width / 2 - Math.min(widest, width * most) - font));
    const beside = fit(Math.max(...labels.map(({ name, value }) => measure(`${name}  ${value}`, font))), 0, 0.32);
    const below = fit(Math.max(...labels.flatMap(({ name, value }) => [measure(name, font), measure(value, font)])), line, 0.26);
    // In a narrow place the figure goes below the name, if neighbouring labels stay apart.
    const stackedLabels = below > beside * 1.15 && below * Math.sin(step / 2) * 2 >= line * 2.1;
    const radius = stackedLabels ? below : beside;
    const [cx, cy] = [width / 2, height / 2];
    values.forEach((value, index) => {
      // The area shows the value, so the radius grows with its root.
      const r = radius * Math.sqrt(value / highest);
      const points = Array.from({ length: 25 }, (_, part) => { const angle = step * (index + part / 24); return `${at(cx + Math.sin(angle) * r)},${at(cy - Math.cos(angle) * r)}`; });
      if (r > 0) path(`M${at(cx)},${at(cy)}L${points.join("L")}Z`, { fill: fills[index], stroke: "#ffffff", width: Math.max(1, font / 8) });
      const angle = step * (index + 0.5);
      const [x, y] = [cx + Math.sin(angle) * (radius + font * 0.95), cy - Math.cos(angle) * (radius + font * 1.05 + (stackedLabels ? line / 2 : 0))];
      const side = Math.sin(angle);
      const anchor = side > 0.2 ? undefined : side < -0.2 ? "end" as const : "middle" as const;
      const room = anchor === "middle" ? width * 0.8 : anchor ? x : width - x;
      const { name, value: amount } = labels[index];
      const look = { middle: true, ...(anchor ? { anchor } : {}) };
      if (stackedLabels) {
        write(x, y - line / 2, shorten(name, room) || "…", look);
        write(x, y + line / 2, amount, { ...look, color: CHART_MUTED });
      } else write(x, y, shorten(name, room - measure(`  ${amount}`, font)) || "…", { ...look, rest: amount });
    });
    // No zones: the name and the figure of every petal are already beside it.
    return done(fills);
  }

  if (isRound(type)) {
    const values = series[0].values.map(value => value ?? 0);
    const whole = values.reduce((sum, value) => sum + value, 0);
    const shares = values.map(value => exactFigure(value / whole * 100, "%", language));
    const size = (notes: string[]) => {
      const legend = Math.min(width * 0.56, Math.max(...categories.map((name, index) => measure(name, font) + measure(notes[index], font))) + font * 4);
      return { notes, legend, radius: Math.min(height / 2 - font * 0.6, (width - legend - font * 2) / 2) };
    };
    const HOLE = 0.48;
    const usual = size(values.map(figure));
    // In a narrow place the ring is thinner than its labels, so the list shows the shares. The figures are in the table below the chart.
    const inRing = type !== "doughnut" || usual.radius * (1 - HOLE) >= Math.max(...shares.map(share => measure(share, font))) * 1.1;
    const { notes, legend, radius } = inRing ? usual : size(shares);
    const cx = (width - legend - radius * 2 - font * 2) / 2 + radius;
    const cy = height / 2;
    const inner = type === "doughnut" ? radius * HOLE : 0;
    const point = (angle: number, r: number) => `${at(cx + Math.sin(angle) * r)},${at(cy - Math.cos(angle) * r)}`;
    const [outer, hole] = [at(radius), at(inner)];
    const row = Math.min(line * 1.5, height / categories.length);
    const top = cy - row * categories.length / 2;
    const left = cx + radius + font * 2;
    // The gathered rest is always last and gray.
    const fill = (index: number) => index === colors.length ? `#${OTHER_COLOR}` : colors[index];
    let from = 0;
    values.forEach((value, index) => {
      const share = value / whole;
      const to = from + share * Math.PI * 2;
      const middle = (from + to) / 2;
      const half = `${point(middle, radius)}`;
      const back = inner ? `L${point(to, inner)}A${hole},${hole} 0 0 0 ${point(middle, inner)}A${hole},${hole} 0 0 0 ${point(from, inner)}Z` : `L${at(cx)},${at(cy)}Z`;
      // Two arcs each, so that a whole circle needs no special case.
      path(`M${point(from, radius)}A${outer},${outer} 0 0 1 ${half}A${outer},${outer} 0 0 1 ${point(to, radius)}${share > 0.9999 && !inner ? "Z" : back}`, { fill: fill(index), stroke: "#ffffff", width: 2 });
      const reach = inner ? (radius + inner) / 2 : radius * 0.66;
      if (inRing && share >= 0.06) write(cx + Math.sin(middle) * reach, cy - Math.cos(middle) * reach, shares[index], { color: "#ffffff", bold: true, anchor: "middle", middle: true });
      path(barPath(left, top + row * index + row / 2 - font * 0.4, font * 0.8, font * 0.8, "none"), { fill: fill(index) });
      write(left + font * 1.3, top + row * (index + 0.5), shorten(categories[index], legend - font * 2 - measure(notes[index], font)), { middle: true, rest: notes[index] });
      zones.push({ x: left, y: top + row * index, w: width - left, h: row });
      anchors.push({ x: left, y: top + row * index });
      from = to;
    });
    return done();
  }

  const isLine = (index: number) => type === "line" || (type === "combo" && index === series.length - 1);
  let top = font * 0.4;
  if (several) {
    let x = 0;
    series.forEach((item, index) => {
      const name = shorten(item.name, width * 0.4);
      const needed = font * 2.6 + measure(name, font);
      if (x && x + needed > width) { x = 0; top += line * 1.1; }
      path(isLine(index) ? barPath(x, top + line / 2 - 1.5, font * 0.8, 3, "none") : barPath(x, top + line / 2 - font * 0.4, font * 0.8, font * 0.8, "none"), { fill: colors[index] });
      write(x + font * 1.15, top + line / 2, name, { middle: true });
      x += needed;
    });
    top += line * 1.8;
  }
  const ticks = axisTicks(chart);
  const step = ticks[1] - ticks[0];
  const tickDecimals = Math.min(3, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) + (/\.\d*5$/.test(String(step)) && step < 10 && !Number.isInteger(step * 10) ? 1 : 0));
  const tick = (value: number) => withUnit(formatNumber(value, tickDecimals, language), unit);
  const [low, high] = [ticks[0], ticks[ticks.length - 1]];
  const horizontal = type === "bar";
  const labelled = !several && categories.length <= (horizontal ? 20 : 12) && type !== "line"
    && (horizontal || series[0].values.every(value => value === null || measure(figure(value), font) <= (width - font) / categories.length));

  if (horizontal) {
    const left = Math.min(width * 0.36, Math.max(...categories.map(name => measure(name, font))) + font * 0.8);
    const right = labelled ? Math.max(...series[0].values.map(value => value === null ? 0 : measure(figure(value), font))) + font * 0.8 : measure(tick(high), font) / 2;
    const negative = labelled && low < 0 ? right : 0;
    const bottom = labelled ? 0 : line * 1.3;
    const inner = width - left - right - negative;
    const x = (value: number) => left + negative + (value - low) / (high - low) * inner;
    const band = (height - top - bottom) / categories.length;
    if (!labelled) ticks.forEach((value, index) => {
      rule(x(value), top, x(value), height - bottom, GRID);
      if (index % Math.ceil(measure(tick(high), font) * 1.3 / (inner / ticks.length)) === 0) write(x(value), height - line * 0.5, tick(value), { color: CHART_MUTED, anchor: "middle" });
    });
    const thick = Math.min(band * 0.76 / series.length, font * (several ? 1.4 : 2));
    categories.forEach((name, group) => {
      const middle = top + band * (group + 0.5);
      write(left - font * 0.6, middle, shorten(name, left - font * 0.6), { anchor: "end", middle: true });
      series.forEach((item, index) => {
        const value = item.values[group];
        if (value === null) return;
        const y = middle - thick * series.length / 2 + thick * index;
        const [a, b] = [x(Math.min(0, value)), x(Math.max(0, value))];
        path(barPath(a, y + 1, Math.max(b - a, 0.5), Math.max(thick - 2, 1), value < 0 ? "left" : "right"), { fill: colors[index] });
        if (labelled) write(value < 0 ? a - font * 0.4 : b + font * 0.4, middle, figure(value), { middle: true, ...(value < 0 ? { anchor: "end" as const } : {}) });
      });
      zones.push({ x: 0, y: top + band * group, w: width, h: band });
      anchors.push({ x: x(Math.max(0, ...series.map(item => item.values[group] ?? 0))), y: middle });
    });
    rule(x(0), top, x(0), height - bottom, CHART_MUTED);
    return done();
  }

  const left = labelled ? 0 : Math.max(...ticks.map(value => measure(tick(value), font))) + font * 0.7;
  const band = (width - left) / categories.length;
  const names = categories.map(name => twoLines(name, band - font * 0.4));
  // Periods can be left out between others. Every other name has to be shown, even if it is shortened.
  const every = categories.length > 12 || categories.every(name => /\d/.test(name)) ? Math.max(1, Math.ceil(Math.max(...categories.map(name => measure(name, font))) / 1.6 / Math.max(1, band - font * 0.4))) : 1;
  const rows = every === 1 && names.some(item => item.length > 1) ? 2 : 1;
  const bottom = line * (rows + 0.35);
  if (labelled) top += line;
  const lowest = labelled && low < 0 ? line : 0;
  const position = (value: number) => top + (high - value) / (high - low) * (height - top - bottom - lowest);
  if (!labelled) ticks.forEach(value => {
    rule(left, position(value), width, position(value), GRID);
    write(left - font * 0.5, position(value), tick(value), { color: CHART_MUTED, anchor: "end", middle: true });
  });
  rule(left, position(0), width, position(0), CHART_MUTED);
  categories.forEach((name, group) => {
    const middle = left + band * (group + 0.5);
    if (group % every === 0) (every > 1 ? [shorten(name, band * every)] : names[group]).forEach((text, row) => {
      // A wide first or last name stays clear of the axis and inside the drawing.
      const half = every > 1 ? measure(text, font) / 2 : 0;
      write(Math.min(width - half, Math.max(left + half - font * 0.5, middle)), height - bottom + line * (row + 0.95), text, { anchor: "middle" });
    });
    zones.push({ x: left + band * group, y: 0, w: band, h: height });
    const values = series.map(item => Math.max(0, item.values[group] ?? 0));
    anchors.push({ x: middle, y: position(type === "stacked" ? values.reduce((sum, value) => sum + value, 0) : Math.max(...values)) });
  });

  if (type === "stacked") {
    const thick = Math.min(band * 0.66, font * 4);
    categories.forEach((_, group) => {
      const present = series.flatMap((item, index) => (item.values[group] ?? 0) > 0 ? [index] : []);
      let sum = 0;
      for (const index of present) {
        const from = sum;
        sum += series[index].values[group]!;
        const [a, b] = [position(sum), position(from)];
        // Two units of white separate the parts.
        path(barPath(left + band * (group + 0.5) - thick / 2, a, thick, Math.max(b - a - (from ? 2 : 0), 0.5), index === present.at(-1) ? "top" : "none"), { fill: colors[index] });
      }
    });
    return done();
  }
  const columns = series.map((_, index) => index).filter(index => !isLine(index));
  if (columns.length) {
    const thick = Math.min(band * 0.72 / columns.length, font * (columns.length > 1 ? 2 : 4));
    categories.forEach((_, group) => columns.forEach((index, place) => {
      const value = series[index].values[group];
      if (value === null) return;
      const x = left + band * (group + 0.5) - thick * columns.length / 2 + thick * place;
      const [a, b] = [position(Math.max(0, value)), position(Math.min(0, value))];
      path(barPath(x + 1, a, Math.max(thick - 2, 1), Math.max(b - a, 0.5), value < 0 ? "bottom" : "top"), { fill: colors[index] });
      if (labelled) write(x + thick / 2, value < 0 ? b + font : a - font * 0.45, figure(value), { anchor: "middle" });
    }));
  }
  series.forEach((item, index) => {
    if (!isLine(index)) return;
    const points = item.values.map((value, group) => value === null ? null : [left + band * (group + 0.5), position(value)] as const);
    path(points.map((point, group) => point ? `${group && points[group - 1] ? "L" : "M"}${at(point[0])},${at(point[1])}` : "").join(""), { stroke: colors[index], width: Math.max(2, font / 6) });
    points.forEach((point, group) => {
      if (!point || (points.length > 31 && points[group - 1] && points[group + 1])) return;
      path(dot(point[0], point[1], font / 3), { fill: colors[index], stroke: "#ffffff", width: font / 7 });
    });
    if (several) return;
    // The first and last value name the change; the rest is on the axis.
    const known = points.flatMap((point, group) => point ? [group] : []);
    [...new Set([known[0], known[known.length - 1]])].forEach(group => {
      const [x, y] = points[group]!;
      const text = figure(item.values[group]!);
      const half = measure(text, font, true) / 2;
      write(Math.min(width - half, Math.max(left + half, x)), y - font < top ? y + font * 1.7 : y - font * 0.9, text, { bold: true, anchor: "middle", halo: true });
    });
  });
  return done();
}
