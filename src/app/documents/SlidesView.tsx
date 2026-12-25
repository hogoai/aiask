"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Slide, SlideDeck } from "../../lib/documents/slides-contracts";
import { columnCards, slideScene } from "../../lib/documents/slides-diagrams";
import { HEAD_FONT, chartPalette, coverBoxes, coverPaint, decoration, palette, steppedPath, type Paint, type Palette, type SceneItem } from "../../lib/documents/slides-style";
import { BOX, BULLET_INDENT, CARD_PADDING, CELL_PADDING, CHART_FONT, CONTENT_CIRCLE, COVER_CIRCLES, SLIDE_HEIGHT, SLIDE_WIDTH, STEP_CIRCLE, STEP_SPACE, fitSlide, lineHeight, type Box } from "../../lib/documents/slides-layout";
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
function Text({ box, size, color, bold, align = "start", font, children }: { box: Box; size: number; color: string; bold?: boolean; align?: "start" | "center" | "end"; font?: CSSProperties; children: string }) {
  return <div className={styles.text} style={{ ...place(box), fontSize: at(size), color, fontWeight: bold ? 700 : 400, justifyContent: align, lineHeight: lineHeight(children), ...font }}>
    <div>{bold ? children.replace(/\*\*/g, "") : <Runs text={children}/>}</div></div>;
}
function List({ box, size, gap, color, items, ordered, start = 1 }: { box: Box; size: number; gap: number; color: string; items: string[]; ordered?: boolean; start?: number }) {
  return <div role="list" className={styles.list} style={{ ...place(box), fontSize: at(size), gap: `${gap}em` }}>{items.map((item, index) =>
    <div role="listitem" key={index} style={{ paddingLeft: at(BULLET_INDENT), lineHeight: lineHeight(item) }}><i style={{ color }} aria-hidden={!ordered}>{ordered ? `${start + index}.` : "•"}</i><Runs text={item}/></div>)}</div>;
}
const circle = ([x, y, w]: readonly [number, number, number], background: string, key: number) =>
  <span key={key} className={styles.circle} aria-hidden="true" style={{ ...place({ x, y, w, h: w }), background }}/>;

const css = (colors: Palette, paint: Paint) => paint.startsWith("#") ? paint : `#${colors[paint as Exclude<Paint, `#${string}`>]}`;
/** The shapes and texts of a style, from the same description as the file. */
function Scene({ items, colors, style }: { items: SceneItem[]; colors: Palette; style: NonNullable<SlideDeck["style"]> }) {
  return <>
    <svg className={styles.scene} viewBox={`0 0 ${SLIDE_WIDTH} ${SLIDE_HEIGHT}`} aria-hidden="true">{items.map((item, index) => {
      if (item.kind === "text") return null;
      const { box } = item;
      const paint = { fill: item.fill ? css(colors, item.fill) : "none", stroke: item.line ? css(colors, item.line) : "none" };
      if (item.kind === "ellipse") return <ellipse key={index} cx={box.x + box.w / 2} cy={box.y + box.h / 2} rx={box.w / 2} ry={box.h / 2} {...paint} strokeWidth={item.width}/>;
      if (item.kind === "card" && style !== "pixel") return <rect key={index} x={box.x} y={box.y} width={box.w} height={box.h} rx={14} {...paint} strokeWidth={item.width}/>;
      const scale = item.kind === "path" && item.view ? box.w / item.view : 1;
      return <path key={index} d={item.kind === "path" ? item.d : steppedPath(box)} transform={`translate(${box.x} ${box.y}) scale(${scale})`} {...paint} strokeWidth={(item.width ?? 0) / scale} strokeLinecap="round" strokeLinejoin="round"/>;
    })}</svg>
    {items.map((item, index) => item.kind === "text" && <div key={index} className={styles.text} style={{ ...place(item.box), textAlign: item.align, justifyContent: item.anchor === "middle" ? "center" : item.anchor === "bottom" ? "end" : "start" }}>
      {item.parts.map((part, at_) => <div key={at_} style={{ fontSize: at(part.size), color: css(colors, part.color), fontWeight: part.bold ? 700 : 400, lineHeight: lineHeight(part.text), ...(part.head ? headFont(style) : {}) }}>{part.bold ? part.text : <Runs text={part.text}/>}</div>)}</div>)}
  </>;
}
const headFont = (style: NonNullable<SlideDeck["style"]>): CSSProperties => style === "classic" ? {} : { fontFamily: HEAD_FONT[style].css, ...(style === "pixel" ? { textTransform: "uppercase" } : {}) };

function SlidePage({ slide, color, style, language, number }: { slide: Slide; color: SlideDeck["color"]; style: NonNullable<SlideDeck["style"]>; language: string; number: number }) {
  const colors = palette(style, color);
  const classic = style === "classic";
  const [background, ink, dark, main, tint, soft] = ([colors.bg, colors.ink, colors.title, colors.main, colors.surface, colors.soft]).map(value => `#${value}`);
  const fit = fitSlide(slide, style, language);
  const scene = slideScene(slide, style, language, number, fit);
  const head = headFont(style);
  if (slide.layout === "cover" || slide.layout === "closing") {
    const paints = coverPaint(style);
    const boxes = coverBoxes(style);
    const drawn = scene.some(item => item.name.startsWith("Pixel title"));
    const centered: CSSProperties = style === "pixel" ? { textAlign: "center" } : {};
    return <div className={styles.slide} style={{ background: css(colors, paints.bg) }}>
      {classic ? <>{circle(COVER_CIRCLES[0], main, 0)}{circle(COVER_CIRCLES[1], soft, 1)}</> : <Scene items={[...decoration(style, true), ...scene]} colors={colors} style={style}/>}
      {drawn ? <span className={styles.spoken}>{slide.title}</span> : <Text box={boxes.title} size={fit.title} color={css(colors, paints.title)} bold align="end" font={{ ...head, ...centered }}>{slide.title}</Text>}
      {slide.text.trim() && <Text box={boxes.text} size={fit.text} color={css(colors, paints.text)} font={centered}>{slide.text}</Text>}
    </div>;
  }
  const right = slide.layout === "table" ? rightAlignedColumns(slide) : [];
  const chartBox = slide.layout === "chart" ? slide.text.trim() ? BOX.chart : BOX.chartOnly : BOX.chart;
  const panel = colors.dark ? 12 : 0;
  return <div className={styles.slide} style={{ background, color: ink }}>
    {classic && circle(CONTENT_CIRCLE, tint, 0)}
    <Text box={BOX.title} size={fit.title} color={dark} bold align="center" font={head}>{slide.title}</Text>
    <Scene items={[...decoration(style, false), ...(!classic && slide.layout === "columns" ? columnCards(style) : []), ...(panel && slide.layout === "chart" ? [{ kind: "card" as const, name: "Panel", box: chartBox, fill: "ink" as const }] : []), ...scene]} colors={colors} style={style}/>
    {classic && slide.layout === "bullets" && fit.cards.length > 0 && <div role="list">{slide.items.map((item, index) =>
      <div role="listitem" key={index} className={styles.item} style={{ ...place(fit.cards[index]), background: tint, padding: `0 ${at(CARD_PADDING)} 0 ${at(CARD_PADDING + (slide.ordered ? STEP_SPACE : 0))}`, fontSize: at(fit.text), lineHeight: lineHeight(item) }}>
        {slide.ordered && <b className={styles.step} style={{ left: at(CARD_PADDING - 4), width: at(STEP_CIRCLE), height: at(STEP_CIRCLE), background: main }}>{(slide.start ?? 1) + index}</b>}
        <div><Runs text={item}/></div></div>)}</div>}
    {classic && slide.layout === "stats" && <>
      {slide.stats.map((stat, index) => <div key={index} className={styles.item} style={{ ...place(fit.cards[index]), background: tint, padding: `0 ${at(CARD_PADDING)}` }}>
        <strong style={{ color: main, fontSize: at(fit.heading), lineHeight: lineHeight(stat.value) }}>{stat.value.replace(/\*\*/g, "")}</strong>
        <div style={{ fontSize: at(fit.label ?? 16), lineHeight: lineHeight(stat.label) }}><Runs text={stat.label}/></div></div>)}
      {slide.text.trim() && <Text box={BOX.statsText} size={fit.text} color="#22302c">{slide.text}</Text>}
    </>}
    {slide.layout === "chart" && <>
      <div style={{ position: "absolute", ...place({ x: chartBox.x + panel, y: chartBox.y + panel, w: chartBox.w - 2 * panel, h: chartBox.h - 2 * panel }) }}><ChartView chart={slide.chart} width={chartBox.w - 2 * panel} height={chartBox.h - 2 * panel} font={CHART_FONT} color={color} colors={chartPalette(style, color)} language={language} label={slide.title}/></div>
      {slide.text.trim() && <Text box={BOX.chartText} size={fit.text} color={ink} align="center">{slide.text}</Text>}
    </>}
    {slide.layout === "bullets" && !fit.cards.length && <List box={BOX.body} gap={fit.gap} size={fit.text} color={main} items={slide.items} ordered={slide.ordered} start={slide.start}/>}
    {slide.layout === "columns" && (["left", "right"] as const).map(side => <div key={side}>
      {classic && <span className={styles.card} style={{ ...place(BOX[`${side}Card`]), background: tint }} aria-hidden="true"/>}
      {slide[side].heading.trim() && <Text box={BOX[`${side}Heading`]} size={fit.heading} color={classic || side === "left" ? main : css(colors, "a1")} bold align="center" font={head}>{slide[side].heading}</Text>}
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
            ...(part === "head" ? { background: main, color: background } : { color: ink, background: index % 2 ? tint : "transparent" }) }}><Runs text={cell}/></Cell>)}</tr>)}</Part>;
      })}
    </table>}
    <span className={styles.number} style={{ ...place(BOX.number), color: main }}>{number}</span>
  </div>;
}

/** Page through a presentation. The slides look like those in the downloaded file. */
export default function SlidesView({ deck }: { deck: SlideDeck }) {
  const t = useTranslations("cards");
  const [index, setIndex] = useState(0);
  const slide = deck.slides[index];
  const total = deck.slides.length;
  const go = (step: number) => setIndex(current => Math.min(total - 1, Math.max(0, current + step)));
  return <div className={styles.view} role="group" aria-roledescription={t("slidesLabel")} aria-label={deck.title} tabIndex={0}
    onKeyDown={event => { if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); go(event.key === "ArrowRight" ? 1 : -1); } }}>
    <div className={styles.frame} lang={deck.language}><SlidePage slide={slide} color={deck.color} style={deck.style ?? "classic"} language={deck.language} number={index + 1}/></div>
    <div className={styles.pager}>
      <button type="button" onClick={() => go(-1)} disabled={index === 0} aria-label={t("previousSlide")}><ChevronLeft size={18}/></button>
      <span role="status">{t("slide", { number: index + 1, total })}</span>
      <button type="button" onClick={() => go(1)} disabled={index === total - 1} aria-label={t("nextSlide")}><ChevronRight size={18}/></button>
    </div>
    {slide.notes && <details className={styles.notes}><summary>{t("speakerNotes")}</summary><p>{slide.notes.replace(/\*\*/g, "")}</p></details>}
  </div>;
}
