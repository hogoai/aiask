"use client";

import { useState, type ReactNode } from "react";
import { CHART_ACCENTS, OTHER_COLOR, axisTicks, chartDecimals, exactFigure, formatNumber, isRound, withUnit, type Chart } from "../../lib/analysis/chart-contracts";
import { SLIDE_COLORS, type SlideColor } from "../../lib/documents/slides-contracts";
import styles from "./chart-view.module.css";

const INK = "#22302c";
const MUTED = "#5c6b66";
const GRID = "#e1e7e4";
const isWide = (character: string) => /[\u2e80-\uffef]/.test(character);
const textWidth = (text: string, font: number) => [...text].reduce((sum, character) => sum + (isWide(character) ? 1 : 0.56), 0) * font;
function shorten(text: string, width: number, font: number) {
  if (textWidth(text, font) <= width) return text;
  let result = "";
  for (const character of text) {
    if (textWidth(result + character + "…", font) > width) break;
    result += character;
  }
  return result ? result.trimEnd() + "…" : "";
}
/** Break a label into at most two lines. */
function twoLines(text: string, width: number, font: number) {
  if (textWidth(text, font) <= width) return [text];
  let first = "";
  for (const token of text.match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+\s*|\s+/g) ?? []) {
    if (textWidth((first + token).trimEnd(), font) > width) break;
    first += token;
  }
  return first ? [first.trimEnd(), shorten(text.slice(first.length).trimStart(), width, font)] : [shorten(text, width, font)];
}
/** A bar with a rounded end that starts square at the zero line. */
function barPath(x: number, y: number, w: number, h: number, end: "top" | "bottom" | "left" | "right") {
  const r = Math.min(4, w / 2, h / 2);
  const corners = { top: [r, r, 0, 0], bottom: [0, 0, r, r], right: [0, r, r, 0], left: [r, 0, 0, r] }[end];
  const [a, b, c, d] = corners;
  return `M${x + a},${y}H${x + w - b}Q${x + w},${y} ${x + w},${y + b}V${y + h - c}Q${x + w},${y + h} ${x + w - c},${y + h}H${x + d}Q${x},${y + h} ${x},${y + h - d}V${y + a}Q${x},${y} ${x + a},${y}Z`;
}

/** One chart, drawn from finished figures. Width and height are in the units of the text size. */
export default function ChartView({ chart, width, height, font, color, language, label, interactive = false }: {
  chart: Chart; width: number; height: number; font: number; color: SlideColor; language: string; label: string; interactive?: boolean;
}) {
  const [active, setActive] = useState<number>();
  const colors = [SLIDE_COLORS[color][1], ...CHART_ACCENTS[color]].map(value => `#${value}`);
  const { categories, series, unit, type } = chart;
  const decimals = chartDecimals(chart);
  const figure = (value: number) => withUnit(formatNumber(value, decimals, language), unit);
  const parts: ReactNode[] = [];
  const line = font * 1.35;
  const several = series.length > 1;
  const zones: Array<{ x: number; y: number; w: number; h: number }> = [];
  const anchor: Array<{ x: number; y: number }> = [];

  if (isRound(type)) {
    const values = series[0].values.map(value => value ?? 0);
    const whole = values.reduce((sum, value) => sum + value, 0);
    const legend = Math.min(width * 0.56, Math.max(...categories.map((name, index) => textWidth(name, font) + textWidth(figure(values[index]), font))) + font * 4);
    const radius = Math.min(height / 2 - font * 0.6, (width - legend - font * 2) / 2);
    const cx = (width - legend - radius * 2 - font * 2) / 2 + radius;
    const cy = height / 2;
    const inner = type === "doughnut" ? radius * 0.58 : 0;
    const point = (angle: number, r: number) => `${cx + Math.sin(angle) * r},${cy - Math.cos(angle) * r}`;
    let from = 0;
    const row = Math.min(line * 1.5, height / categories.length);
    const top = cy - row * categories.length / 2;
    const left = cx + radius + font * 2;
    // The gathered rest is always last and gray.
    const fill = (index: number) => index === colors.length ? `#${OTHER_COLOR}` : colors[index];
    values.forEach((value, index) => {
      const to = from + value / whole * Math.PI * 2;
      const middle = (from + to) / 2;
      const share = value / whole;
      const large = to - from > Math.PI ? 1 : 0;
      const path = share > 0.9999 ? `M${cx},${cy - radius}A${radius},${radius} 0 1 1 ${cx - 0.01},${cy - radius}Z${inner ? `M${cx},${cy - inner}A${inner},${inner} 0 1 0 ${cx - 0.01},${cy - inner}Z` : ""}`
        : `M${point(from, radius)}A${radius},${radius} 0 ${large} 1 ${point(to, radius)}L${inner ? point(to, inner) + `A${inner},${inner} 0 ${large} 0 ${point(from, inner)}` : `${cx},${cy}`}Z`;
      const at = inner ? (radius + inner) / 2 : radius * 0.66;
      const percent = exactFigure(share * 100, "%", language);
      parts.push(<g key={index}><path d={path} fill={fill(index)} stroke="#fff" strokeWidth={2} fillRule="evenodd"/>
        {share >= 0.06 && <text x={cx + Math.sin(middle) * at} y={cy - Math.cos(middle) * at} fill="#fff" fontWeight={700} textAnchor="middle" dominantBaseline="central">{percent}</text>}
        <rect x={left} y={top + row * index + row / 2 - font * 0.4} width={font * 0.8} height={font * 0.8} rx={2} fill={fill(index)}/>
        <text x={left + font * 1.3} y={top + row * (index + 0.5)} fill={INK} dominantBaseline="central">{shorten(categories[index], legend - font * 2 - textWidth(figure(value), font), font)}
          <tspan fill={MUTED} dx={font * 0.6}>{figure(value)}</tspan></text></g>);
      zones.push({ x: left, y: top + row * index, w: width - left, h: row });
      from = to;
    });
    anchor.push(...zones.map(zone => ({ x: zone.x, y: zone.y })));
  } else {
    let top = font * 0.4;
    if (several) {
      let x = 0;
      series.forEach((item, index) => {
        const name = shorten(item.name, width * 0.4, font);
        const needed = font * 1.2 + textWidth(name, font) + font * 1.4;
        if (x && x + needed > width) { x = 0; top += line * 1.1; }
        parts.push(<g key={`legend-${index}`}><rect x={x} y={top + line / 2 - (type === "line" ? 1.5 : font * 0.4)} width={font * 0.8} height={type === "line" ? 3 : font * 0.8} rx={type === "line" ? 1.5 : 2} fill={colors[index]}/>
          <text x={x + font * 1.15} y={top + line / 2} fill={INK} dominantBaseline="central">{name}</text></g>);
        x += needed;
      });
      top += line * 1.5;
    }
    const ticks = axisTicks(chart);
    const step = ticks[1] - ticks[0];
    const tickDecimals = Math.min(3, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) + (/\.\d*5$/.test(String(step)) && step < 10 && !Number.isInteger(step * 10) ? 1 : 0));
    const tick = (value: number) => withUnit(formatNumber(value, tickDecimals, language), unit);
    const [low, high] = [ticks[0], ticks[ticks.length - 1]];
    const horizontal = type === "bar";
    const labelled = !several && categories.length <= (horizontal ? 20 : 12) && type !== "line"
      && (horizontal || series[0].values.every(value => value === null || textWidth(figure(value), font) <= (width - font) / categories.length));
    if (horizontal) {
      const left = Math.min(width * 0.36, Math.max(...categories.map(name => textWidth(name, font))) + font * 0.8);
      const right = labelled ? Math.max(...series[0].values.map(value => value === null ? 0 : textWidth(figure(value), font))) + font * 0.8 : textWidth(tick(high), font) / 2;
      const negative = labelled && low < 0 ? right : 0;
      const bottom = labelled ? 0 : line * 1.3;
      const inner = width - left - right - negative;
      const x = (value: number) => left + negative + (value - low) / (high - low) * inner;
      const band = (height - top - bottom) / categories.length;
      if (!labelled) ticks.forEach((value, index) => parts.push(<g key={`tick-${index}`}><line x1={x(value)} x2={x(value)} y1={top} y2={height - bottom} stroke={GRID}/>
        {(index % Math.ceil(textWidth(tick(high), font) * 1.3 / (inner / ticks.length)) === 0) && <text x={x(value)} y={height - line * 0.5} fill={MUTED} textAnchor="middle">{tick(value)}</text>}</g>));
      const thick = Math.min(band * 0.76 / series.length, font * (several ? 1.4 : 2));
      categories.forEach((name, at) => {
        const middle = top + band * (at + 0.5);
        parts.push(<text key={`name-${at}`} x={left - font * 0.6} y={middle} fill={INK} textAnchor="end" dominantBaseline="central">{shorten(name, left - font * 0.6, font)}</text>);
        series.forEach((item, index) => {
          const value = item.values[at];
          if (value === null) return;
          const y = middle - thick * series.length / 2 + thick * index;
          const [a, b] = [x(Math.min(0, value)), x(Math.max(0, value))];
          parts.push(<path key={`${at}-${index}`} d={barPath(a, y + 1, Math.max(b - a, 0.5), Math.max(thick - 2, 1), value < 0 ? "left" : "right")} fill={colors[index]}/>);
          if (labelled) parts.push(<text key={`value-${at}`} x={value < 0 ? a - font * 0.4 : b + font * 0.4} y={middle} fill={INK} textAnchor={value < 0 ? "end" : "start"} dominantBaseline="central">{figure(value)}</text>);
        });
        zones.push({ x: 0, y: top + band * at, w: width, h: band });
        anchor.push({ x: x(Math.max(0, ...series.map(item => item.values[at] ?? 0))), y: middle });
      });
      parts.push(<line key="zero" x1={x(0)} x2={x(0)} y1={top} y2={height - bottom} stroke={MUTED}/>);
    } else {
      const left = labelled ? 0 : Math.max(...ticks.map(value => textWidth(tick(value), font))) + font * 0.7;
      const band = (width - left) / categories.length;
      const names = categories.map(name => twoLines(name, band - font * 0.4, font));
      // Periods can be left out between others. Every other name has to be shown, even if it is shortened.
      const every = categories.length > 12 || categories.every(name => /\d/.test(name)) ? Math.max(1, Math.ceil(Math.max(...categories.map(name => textWidth(name, font))) / 1.6 / Math.max(1, band - font * 0.4))) : 1;
      const rows = every === 1 && names.some(item => item.length > 1) ? 2 : 1;
      const bottom = line * (rows + 0.35);
      if (labelled) top += line;
      const lowest = labelled && low < 0 ? line : 0;
      const position = (value: number) => top + (high - value) / (high - low) * (height - top - bottom - lowest);
      if (!labelled) ticks.forEach((value, index) => parts.push(<g key={`tick-${index}`}><line x1={left} x2={width} y1={position(value)} y2={position(value)} stroke={GRID}/>
        <text x={left - font * 0.5} y={position(value)} fill={MUTED} textAnchor="end" dominantBaseline="central">{tick(value)}</text></g>));
      parts.push(<line key="zero" x1={left} x2={width} y1={position(0)} y2={position(0)} stroke={MUTED}/>);
      categories.forEach((name, at) => {
        const middle = left + band * (at + 0.5);
        if (at % every === 0) (every > 1 ? [shorten(name, band * every, font)] : names[at]).forEach((text, row) =>
          parts.push(<text key={`name-${at}-${row}`} x={middle} y={height - bottom + line * (row + 0.95)} fill={INK} textAnchor="middle">{text}</text>));
        zones.push({ x: left + band * at, y: 0, w: band, h: height });
        anchor.push({ x: middle, y: Math.min(...series.map(item => position(Math.max(0, item.values[at] ?? 0)))) });
      });
      if (type === "column") {
        const thick = Math.min(band * 0.72 / series.length, font * (several ? 2 : 4));
        categories.forEach((_, at) => series.forEach((item, index) => {
          const value = item.values[at];
          if (value === null) return;
          const x = left + band * (at + 0.5) - thick * series.length / 2 + thick * index;
          const [a, b] = [position(Math.max(0, value)), position(Math.min(0, value))];
          parts.push(<path key={`${at}-${index}`} d={barPath(x + 1, a, Math.max(thick - 2, 1), Math.max(b - a, 0.5), value < 0 ? "bottom" : "top")} fill={colors[index]}/>);
          if (labelled) parts.push(<text key={`value-${at}`} x={x + thick / 2} y={value < 0 ? b + font : a - font * 0.45} fill={INK} textAnchor="middle">{figure(value)}</text>);
        }));
      } else series.forEach((item, index) => {
        const points = item.values.map((value, at) => value === null ? null : [left + band * (at + 0.5), position(value)] as const);
        const path = points.map((point, at) => point ? `${at && points[at - 1] ? "L" : "M"}${point[0]},${point[1]}` : "").join("");
        parts.push(<path key={`line-${index}`} d={path} fill="none" stroke={colors[index]} strokeWidth={Math.max(2, font / 6)} strokeLinejoin="round" strokeLinecap="round"/>);
        points.forEach((point, at) => {
          if (!point || (points.length > 31 && points[at - 1] && points[at + 1])) return;
          parts.push(<circle key={`dot-${index}-${at}`} cx={point[0]} cy={point[1]} r={Math.max(4, font / 3.6)} fill={colors[index]} stroke="#fff" strokeWidth={2}/>);
        });
        // The first and last value name the change; the rest is on the axis.
        const known = points.flatMap((point, at) => point ? [at] : []);
        if (!several) [...new Set([known[0], known[known.length - 1]])].forEach(at => {
          const [x, y] = points[at]!;
          const text = figure(item.values[at]!);
          const half = textWidth(text, font) / 2;
          parts.push(<text key={`value-${at}`} x={Math.min(width - half, Math.max(left + half, x))} y={y - font < top ? y + font * 1.7 : y - font * 0.9} fill={INK} fontWeight={700} textAnchor="middle" stroke="#fff" strokeWidth={3} paintOrder="stroke">{text}</text>);
        });
      });
    }
  }

  const svg = <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className={styles.svg} fontSize={font}>
    {parts}
    {interactive && zones.map((zone, index) => <rect key={index} x={zone.x} y={zone.y} width={zone.w} height={zone.h} fill={active === index ? "#22302c" : "transparent"} fillOpacity={0.05}
      onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)}/>)}
  </svg>;
  if (!interactive) return svg;
  return <div className={styles.plot} onPointerLeave={() => setActive(undefined)}>{svg}
    {active !== undefined && categories[active] && <div className={styles.tip} style={{ left: `${Math.min(78, Math.max(22, anchor[active].x / width * 100))}%`, top: `${Math.max(0, anchor[active].y / height * 100)}%` }}>
      <strong>{categories[active]}</strong>{series.map((item, index) => <span key={index}>{several && <i style={{ background: colors[index] }}/>}{several ? `${item.name}: ` : ""}{item.values[active] === null ? "–" : exactFigure(item.values[active]!, unit, language)}</span>)}
    </div>}</div>;
}
