"use client";

import { useEffect, useRef, useState } from "react";
import { CHART_ACCENTS, exactFigure, type Chart } from "../../lib/analysis/chart-contracts";
import { CHART_MUTED, chartHeight, drawChart } from "../../lib/analysis/chart-drawing";
import { SLIDE_COLORS, type SlideColor } from "../../lib/documents/slides-contracts";
import styles from "./chart-view.module.css";

/** One chart, drawn from finished figures. Width and height are in the units of the text size. */
export default function ChartView({ chart, width, height, font, color, colors: chosen, language, label, interactive = false }: {
  chart: Chart; width: number; height: number; font: number; color: SlideColor; /** Instead of the usual colours of color. */ colors?: string[]; language: string; label: string; interactive?: boolean;
}) {
  const [active, setActive] = useState<number>();
  const { categories, series, unit } = chart;
  const { marks, zones, anchors, colors } = drawChart(chart, { width, height, font, language, colors: chosen ?? [SLIDE_COLORS[color][1], ...CHART_ACCENTS[color]].map(value => `#${value}`) });
  const svg = <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className={styles.svg} fontSize={font}>
    {marks.map((mark, index) => mark.kind === "path"
      ? <path key={index} d={mark.d} fill={mark.fill ?? "none"} stroke={mark.stroke} strokeWidth={mark.width} strokeLinejoin="round" strokeLinecap={mark.fill ? undefined : "round"}/>
      : <text key={index} x={mark.x} y={mark.y} fill={mark.color} fontWeight={mark.bold ? 700 : undefined} textAnchor={mark.anchor} dominantBaseline={mark.middle ? "central" : undefined}
        {...(mark.halo ? { stroke: "#fff", strokeWidth: 3, paintOrder: "stroke" } : {})}>{mark.text}{mark.rest && <tspan fill={CHART_MUTED} dx={font * 0.6}>{mark.rest}</tspan>}</text>)}
    {interactive && zones.map((zone, index) => <rect key={index} x={zone.x} y={zone.y} width={zone.w} height={zone.h} fill={active === index ? "#22302c" : "transparent"} fillOpacity={0.05}
      onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)}/>)}
  </svg>;
  if (!interactive) return svg;
  return <div className={styles.plot} onPointerLeave={() => setActive(undefined)}>{svg}
    {active !== undefined && categories[active] && <div className={styles.tip} style={{ left: `${Math.min(78, Math.max(22, anchors[active].x / width * 100))}%`, top: `${Math.max(0, anchors[active].y / height * 100)}%` }}>
      <strong>{categories[active]}</strong>{series.map((item, index) => <span key={index}>{series.length > 1 && <i style={{ background: colors[index] }}/>}{series.length > 1 ? `${item.name}: ` : ""}{item.values[active] === null ? "–" : exactFigure(item.values[active]!, unit, language)}</span>)}
    </div>}</div>;
}

/** Drawn at its real width, so that the text stays readable on a phone. */
export function SizedChart({ chart, language, label }: { chart: Chart; language: string; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const height = chartHeight(chart, width, 12);
  return <div ref={box} className="ch-analysis-chart" style={{ height }}>
    {width > 0 && <ChartView chart={chart} width={width} height={height} font={12} color="green" language={language} label={label} interactive/>}</div>;
}
