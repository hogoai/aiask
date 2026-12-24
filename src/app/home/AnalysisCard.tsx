"use client";

import { BarChart3 } from "lucide-react";
import type { AnalysisSnapshot } from "../../lib/analysis/analysis-contracts";
import { exactFigure, isRound } from "../../lib/analysis/chart-contracts";
import { SizedChart } from "../documents/ChartView";

const words = {
  zh: { data: "查看图中数据", share: "占比", name: "项目" }, de: { data: "Daten im Diagramm", share: "Anteil", name: "Eintrag" }, en: { data: "Data in this chart", share: "Share", name: "Entry" },
};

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
