// Office programs have no rose chart, so it is drawn from shapes that stay sharp
// and can be recoloured. The figures are in the description of the drawing, for
// screen readers and to read the chart back.
import JSZip from "jszip";
import { CHART_ACCENTS, chartRows, isChart, type Chart } from "../analysis/chart-contracts";
import { drawChart, type Mark } from "../analysis/chart-drawing";
import { SLIDE_COLORS, type SlideColor } from "./slides-contracts";
import { readChartXml, unescape, xml } from "./slides-chart";

export const chartColors = (color: SlideColor) => [SLIDE_COLORS[color][1], ...CHART_ACCENTS[color]].map(value => `#${value}`);
const line = (value: string) => value.replace(/\s+/g, " ").trim();
/** Title, name of the series of a rose, and one line for each entry, as the value of an XML attribute. */
export const describeChart = (title: string, chart: Chart) =>
  [title, ...(chart.type === "rose" ? [chart.series[0].name] : []), ...chartRows(chart)].map(item => xml(line(item))).join("&#10;");
const described = (value: string) => value.split(/&#10;|&#xA;|\n/i).map(unescape);

export function readRose(description: string): Chart {
  const [, name = "", ...rows] = described(description);
  const entries = rows.map(row => /^(.*): (?:(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)(.*)|–)$/.exec(row));
  const chart = { type: "rose" as const, categories: entries.map(entry => entry?.[1] ?? ""), unit: entries.find(entry => entry?.[2])?.[3] ?? "",
    series: [{ name, values: entries.map(entry => entry?.[2] ? Number(entry[2]) : null) }] };
  if (!isChart(chart)) throw new Error("This file has a chart that could not be read.");
  return chart;
}

const emu = (points: number) => Math.round(points * 12700);
const solid = (color: string) => `<a:solidFill><a:srgbClr val="${color.slice(1).toUpperCase()}"/></a:solidFill>`;
export const groupTransform = (w: number, h: number, x = 0, y = 0) =>
  `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/><a:chOff x="0" y="0"/><a:chExt cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>`;

/** The marks of a rose as shapes of one group, for PowerPoint or Word. The colours follow the theme only through the palette. */
export function roseShapes(chart: Chart, options: { width: number; height: number; font: number; color: SlideColor; colors?: string[]; language: string; format: "pptx" | "docx" }) {
  const { font, format, language } = options;
  const { marks } = drawChart(chart, { ...options, colors: options.colors ?? chartColors(options.color) });
  const transform = (x: number, y: number, w: number, h: number) => `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>`;
  const wrap = (id: number, name: string, properties: string, text = "", box = false) => format === "pptx"
    ? `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr${box ? ' txBox="1"' : ""}/><p:nvPr/></p:nvSpPr><p:spPr>${properties}</p:spPr>${text}</p:sp>`
    : `<wps:wsp><wps:cNvPr id="${id}" name="${name}"/><wps:cNvSpPr${box ? ' txBox="1"' : ""}/><wps:spPr>${properties}</wps:spPr>${text || "<wps:bodyPr/>"}</wps:wsp>`;
  const shape = (mark: Mark, index: number) => {
    const id = 200 + index;
    if (mark.kind === "path") {
      const points = [...mark.d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])]);
      const [left, top] = [0, 1].map(axis => Math.min(...points.map(point => point[axis])));
      const [w, h] = [0, 1].map(axis => Math.max(0.1, Math.max(...points.map(point => point[axis])) - [left, top][axis]));
      const path = points.map(([x, y], at) => { const tag = at ? "lnTo" : "moveTo"; return `<a:${tag}><a:pt x="${emu(x - left)}" y="${emu(y - top)}"/></a:${tag}>`; }).join("");
      return wrap(id, `Petal ${index + 1}`, `${transform(left, top, w, h)}<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${emu(w)}" h="${emu(h)}">${path}<a:close/></a:path></a:pathLst></a:custGeom>${solid(mark.fill ?? "#ffffff")}<a:ln w="${emu(mark.width ?? 1)}">${solid(mark.stroke ?? "#ffffff")}</a:ln>`);
    }
    const parts = [{ text: mark.text, color: mark.color }, ...(mark.rest ? [{ text: `  ${mark.rest}`, color: "#5c6b66" }] : [])];
    // Generous, because the fonts of the reader are not known here.
    const wanted = [...parts.map(part => part.text).join("")].reduce((sum, character) => sum + (/[\u2e80-\uffef]/.test(character) ? 1.05 : 0.68), 1) * font;
    const h = font * 1.7;
    const x = Math.max(0, mark.anchor === "end" ? mark.x - wanted : mark.anchor === "middle" ? mark.x - wanted / 2 : mark.x);
    const w = Math.min(wanted, (mark.anchor === "end" ? mark.x : options.width) - x);
    const align = mark.anchor === "end" ? "r" : mark.anchor === "middle" ? "ctr" : "l";
    // Word aligns text only inside a box that wraps.
    const body = `wrap="${format === "pptx" ? "none" : "square"}" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"`;
    const text = format === "pptx"
      ? `<p:txBody><a:bodyPr ${body}/><a:lstStyle/><a:p><a:pPr algn="${align}"/>${parts.map(part => `<a:r><a:rPr lang="${language}" sz="${Math.round(font * 100)}" dirty="0">${solid(part.color)}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${xml(part.text)}</a:t></a:r>`).join("")}</a:p></p:txBody>`
      : `<wps:txbx><w:txbxContent><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="${{ r: "right", ctr: "center", l: "left" }[align]}"/></w:pPr>${parts.map(part => `<w:r><w:rPr><w:color w:val="${part.color.slice(1).toUpperCase()}"/><w:sz w:val="${Math.round(font * 2)}"/><w:szCs w:val="${Math.round(font * 2)}"/></w:rPr><w:t xml:space="preserve">${xml(part.text)}</w:t></w:r>`).join("")}</w:p></w:txbxContent></wps:txbx><wps:bodyPr ${body}><a:noAutofit/></wps:bodyPr>`;
    return wrap(id, `Label ${index + 1}`, `${transform(x, mark.y - h / 2, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln>`, text, true);
  };
  // An empty frame keeps the group at its full size, also when the outer labels are short.
  const frame = wrap(199, "Frame", `${transform(0, 0, options.width, options.height)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln>`);
  return frame + marks.map(shape).join("");
}

/** The charts of a Word file made by AIASK, in their order. */
export async function readWordCharts(bytes: Uint8Array | ArrayBuffer): Promise<Array<{ title: string; chart: Chart }>> {
  const zip = await JSZip.loadAsync(bytes);
  const source = await zip.file("word/document.xml")?.async("string") ?? "";
  return Promise.all([...source.matchAll(/<wp:docPr id="\d+" name="AIASK chart (\d+)" descr="([^"]*)"\/>/g)].map(async ([, id, description]) => {
    const part = await zip.file(`word/charts/chart${id}.xml`)?.async("string");
    return { title: described(description)[0], chart: part ? readChartXml(part) : readRose(description) };
  }));
}
