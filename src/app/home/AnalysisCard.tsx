"use client";

import { useEffect, useRef, useState } from "react";
import { BarChart3 } from "lucide-react";
import type { AnalysisSnapshot } from "../../lib/analysis/analysis-contracts";
import { exactFigure, isRound, type Chart } from "../../lib/analysis/chart-contracts";
import ChartView from "../documents/ChartView";

const words = {
  zh: { data: "查看图中数据", share: "占比", name: "项目" }, de: { data: "Daten im Diagramm", share: "Anteil", name: "Eintrag" }, en: { data: "Data in this chart", share: "Share", name: "Entry" },
};

/** Drawn at its real width, so that the text stays readable on a phone. */
function SizedChart({ chart, language, label }: { chart: Chart; language: string; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const several = chart.series.length > 1;
  const height = chart.type === "bar" ? Math.max(120, chart.categories.length * (several ? 14 + chart.series.length * 15 : 32) + (several ? 60 : 10))
    : isRound(chart.type) ? Math.max(180, Math.min(260, width * 0.42)) : Math.max(220, Math.min(320, width * 0.5));
  return <div ref={box} className="ch-analysis-chart" style={{ height }}>
    {width > 0 && <ChartView chart={chart} width={width} height={height} font={12} color="green" language={language} label={label} interactive/>}</div>;
}

export default function AnalysisCard({ analysis }: { analysis: AnalysisSnapshot }) {
  const { language } = analysis;
  const text = words[language as keyof typeof words] ?? words.en;
  return <section className="ch-export ch-word ch-analysis" aria-label={analysis.title}>
    <header><BarChart3 size={18}/><strong>{analysis.title}</strong>{analysis.source.name && <span>{analysis.source.name}</span>}</header>
    {analysis.charts.map(({ title, description, chart }, index) => {
      const whole = isRound(chart.type) ? chart.series[0].values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : 0;
      return <figure key={index}>
        <figcaption><strong>{title}</strong><span>{description}</span></figcaption>
        <SizedChart chart={chart} language={language} label={`${title}. ${description}`}/>
        <details><summary>{text.data}</summary><div className="ch-export-table ch-export-table--compact"><table>
          <thead><tr><th>{text.name}</th>{chart.series.map((item, at) => <th key={at} className="ch-export-cell--financial">{item.name}</th>)}{whole > 0 && <th className="ch-export-cell--financial">{text.share}</th>}</tr></thead>
          <tbody>{chart.categories.map((name, row) => <tr key={row}><td>{name}</td>{chart.series.map((item, at) => <td key={at} className="ch-export-cell--financial">{item.values[row] === null ? "–" : exactFigure(item.values[row]!, chart.unit, language)}</td>)}
            {whole > 0 && <td className="ch-export-cell--financial">{exactFigure((chart.series[0].values[row] ?? 0) / whole * 100, "%", language)}</td>}</tr>)}</tbody>
        </table></div></details>
      </figure>;
    })}
  </section>;
}
