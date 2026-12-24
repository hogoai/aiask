"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SLIDE_COLORS, type Slide, type SlideDeck } from "../../lib/documents/slides-contracts";
import { BOX, BULLET_INDENT, CARD_PADDING, CELL_PADDING, CHART_FONT, CONTENT_CIRCLE, COVER_CIRCLES, SLIDE_WIDTH, STEP_CIRCLE, STEP_SPACE, fitSlide, lineHeight, type Box } from "../../lib/documents/slides-layout";
import ChartView from "./ChartView";
import { rightAlignedColumns } from "../../lib/documents/table-layout";
import { wordRuns } from "../../lib/documents/word-contracts";
import styles from "./slides-view.module.css";

/** Points on the slide, relative to the width of the preview. */
const at = (points: number) => `${points / SLIDE_WIDTH * 100}cqw`;
const place = ({ x, y, w, h }: Box): CSSProperties => ({ left: at(x), top: at(y), width: at(w), height: at(h) });

function Runs({ text }: { text: string }): ReactNode {
  return wordRuns(text).map((run, index) => run.bold ? <strong key={index}>{run.text}</strong> : <span key={index}>{run.text}</span>);
}
function Text({ box, size, color, bold, align = "start", children }: { box: Box; size: number; color: string; bold?: boolean; align?: "start" | "center" | "end"; children: string }) {
  return <div className={styles.text} style={{ ...place(box), fontSize: at(size), color, fontWeight: bold ? 700 : 400, justifyContent: align, lineHeight: lineHeight(children) }}>
    <div>{bold ? children.replace(/\*\*/g, "") : <Runs text={children}/>}</div></div>;
}
function List({ box, size, gap, color, items, ordered, start = 1 }: { box: Box; size: number; gap: number; color: string; items: string[]; ordered?: boolean; start?: number }) {
  return <div role="list" className={styles.list} style={{ ...place(box), fontSize: at(size), gap: `${gap}em` }}>{items.map((item, index) =>
    <div role="listitem" key={index} style={{ paddingLeft: at(BULLET_INDENT), lineHeight: lineHeight(item) }}><i style={{ color }} aria-hidden={!ordered}>{ordered ? `${start + index}.` : "•"}</i><Runs text={item}/></div>)}</div>;
}
const circle = ([x, y, w]: readonly [number, number, number], background: string, key: number) =>
  <span key={key} className={styles.circle} aria-hidden="true" style={{ ...place({ x, y, w, h: w }), background }}/>;

function SlidePage({ slide, color, language, number }: { slide: Slide; color: SlideDeck["color"]; language: string; number: number }) {
  const [dark, main, tint, soft] = SLIDE_COLORS[color].map(value => `#${value}`);
  const fit = fitSlide(slide);
  if (slide.layout === "cover" || slide.layout === "closing") return <div className={styles.slide} style={{ background: dark }}>
    {circle(COVER_CIRCLES[0], main, 0)}{circle(COVER_CIRCLES[1], soft, 1)}
    <Text box={BOX.coverTitle} size={fit.title} color="#fff" bold align="end">{slide.title}</Text>
    {slide.text.trim() && <Text box={BOX.coverText} size={fit.text} color={tint}>{slide.text}</Text>}
  </div>;
  const right = slide.layout === "table" ? rightAlignedColumns(slide) : [];
  return <div className={styles.slide}>
    {circle(CONTENT_CIRCLE, tint, 0)}
    <Text box={BOX.title} size={fit.title} color={dark} bold align="center">{slide.title}</Text>
    {slide.layout === "bullets" && fit.cards.length > 0 && <div role="list">{slide.items.map((item, index) =>
      <div role="listitem" key={index} className={styles.item} style={{ ...place(fit.cards[index]), background: tint, padding: `0 ${at(CARD_PADDING)} 0 ${at(CARD_PADDING + (slide.ordered ? STEP_SPACE : 0))}`, fontSize: at(fit.text), lineHeight: lineHeight(item) }}>
        {slide.ordered && <b className={styles.step} style={{ left: at(CARD_PADDING - 4), width: at(STEP_CIRCLE), height: at(STEP_CIRCLE), background: main }}>{(slide.start ?? 1) + index}</b>}
        <div><Runs text={item}/></div></div>)}</div>}
    {slide.layout === "stats" && <>
      {slide.stats.map((stat, index) => <div key={index} className={styles.item} style={{ ...place(fit.cards[index]), background: tint, padding: `0 ${at(CARD_PADDING)}` }}>
        <strong style={{ color: main, fontSize: at(fit.heading), lineHeight: lineHeight(stat.value) }}>{stat.value.replace(/\*\*/g, "")}</strong>
        <div style={{ fontSize: at(fit.label ?? 16), lineHeight: lineHeight(stat.label) }}><Runs text={stat.label}/></div></div>)}
      {slide.text.trim() && <Text box={BOX.statsText} size={fit.text} color="#22302c">{slide.text}</Text>}
    </>}
    {slide.layout === "chart" && <>
      <div style={{ position: "absolute", ...place(slide.text.trim() ? BOX.chart : BOX.chartOnly) }}><ChartView chart={slide.chart} width={BOX.chart.w} height={slide.text.trim() ? BOX.chart.h : BOX.chartOnly.h} font={CHART_FONT} color={color} language={language} label={slide.title}/></div>
      {slide.text.trim() && <Text box={BOX.chartText} size={fit.text} color="#22302c" align="center">{slide.text}</Text>}
    </>}
    {slide.layout === "bullets" && !fit.cards.length && <List box={BOX.body} gap={fit.gap} size={fit.text} color={main} items={slide.items} ordered={slide.ordered} start={slide.start}/>}
    {slide.layout === "columns" && (["left", "right"] as const).map(side => <div key={side}>
      <span className={styles.card} style={{ ...place(BOX[`${side}Card`]), background: tint }} aria-hidden="true"/>
      {slide[side].heading.trim() && <Text box={BOX[`${side}Heading`]} size={fit.heading} color={main} bold align="center">{slide[side].heading}</Text>}
      <List box={BOX[`${side}Body`]} gap={fit.gap} size={fit.text} color={main} items={slide[side].items}/>
    </div>)}
    {slide.layout === "table" && <table className={styles.table} style={{ left: at(BOX.body.x), top: at(BOX.body.y), width: at(BOX.body.w), fontSize: at(fit.text) }}>
      <colgroup>{fit.widths.map((width, index) => <col key={index} style={{ width: at(width) }}/>)}</colgroup>
      {(["head", "body"] as const).map(part => {
        const headed = slide.columns.some(cell => cell.trim());
        if (part === "head" && !headed) return null;
        const Part = part === "head" ? "thead" : "tbody";
        const Cell = part === "head" ? "th" : "td";
        return <Part key={part}>{(part === "head" ? [slide.columns] : slide.rows).map((row, index) => <tr key={index} style={{ height: at(fit.heights[part === "head" ? 0 : index + Number(headed)]) }}>
          {row.map((cell, column) => <Cell key={column} style={{ padding: `0 ${at(CELL_PADDING.x)}`, textAlign: right[column] ? "right" : "left", borderColor: soft, lineHeight: lineHeight(cell),
            ...(part === "head" ? { background: main, color: "#fff" } : { color: "#22302c", background: index % 2 ? tint : "transparent" }) }}><Runs text={cell}/></Cell>)}</tr>)}</Part>;
      })}
    </table>}
    <span className={styles.number} style={{ ...place(BOX.number), color: main }}>{number}</span>
  </div>;
}

/** Page through a presentation. The slides look like those in the downloaded file. */
export default function SlidesView({ deck }: { deck: SlideDeck }) {
  const [index, setIndex] = useState(0);
  const slide = deck.slides[index];
  const total = deck.slides.length;
  const go = (step: number) => setIndex(current => Math.min(total - 1, Math.max(0, current + step)));
  return <div className={styles.view} role="group" aria-roledescription="slide preview" aria-label={deck.title} tabIndex={0}
    onKeyDown={event => { if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); go(event.key === "ArrowRight" ? 1 : -1); } }}>
    <div className={styles.frame} lang={deck.language}><SlidePage slide={slide} color={deck.color} language={deck.language} number={index + 1}/></div>
    <div className={styles.pager}>
      <button type="button" onClick={() => go(-1)} disabled={index === 0} aria-label="Previous slide"><ChevronLeft size={18}/></button>
      <span role="status">Slide {index + 1} of {total}</span>
      <button type="button" onClick={() => go(1)} disabled={index === total - 1} aria-label="Next slide"><ChevronRight size={18}/></button>
    </div>
    {slide.notes && <details className={styles.notes}><summary>Speaker notes</summary><p>{slide.notes.replace(/\*\*/g, "")}</p></details>}
  </div>;
}
