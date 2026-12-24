import JSZip from "jszip";
import { isSlideDeck, slideTexts, type Slide, type SlideColor, type SlideDeck, type SlideItem, type SlideLayout, type SlideStyle } from "./slides-contracts";
import { columnCards, slideScene } from "./slides-diagrams";
import { HEAD_FONT, chartPalette, coverBoxes, coverPaint, decoration, palette, steppedPath, type Paint, type SceneItem } from "./slides-style";
import { chartKey } from "../analysis/chart-contracts";
import { describeChart, groupTransform, readRose, roseShapes } from "./chart-shapes";
import { chartWorkbook, chartXml, readChartXml } from "./slides-chart";
import { BOX, BULLET_INDENT, CARD_PADDING, CELL_PADDING, CHART_FONT, CONTENT_CIRCLE, COVER_CIRCLES, DEFAULT_SIZE, ITEM_GAP, SLIDE_HEIGHT, SLIDE_WIDTH, STEP_CIRCLE, STEP_SPACE, fitSlide, lineHeight, type Box, type SlideFit } from "./slides-layout";
import { rightAlignedColumns } from "./table-layout";
import { wordRuns } from "./word-contracts";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const TYPES = "application/vnd.openxmlformats-officedocument.presentationml.";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
/** The master slides of the file. Diagrams stand on the one with only a title. */
type MasterLayout = Exclude<SlideLayout, "timeline" | "process" | "cards" | "compare">;
const LAYOUTS: MasterLayout[] = ["cover", "bullets", "columns", "table", "closing", "stats", "chart"];
const LAYOUT_NAMES: Record<MasterLayout, string> = { cover: "Cover", bullets: "Title and list", columns: "Two columns", table: "Title and table", closing: "Closing", stats: "Title only", chart: "Title and chart" };
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const BODY = '<a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0"';

const emu = (points: number) => Math.round(points * 12700);
const size = (points: number) => Math.round(points * 100);
const color = (name: string) => `<a:solidFill><a:schemeClr val="${name}"/></a:solidFill>`;
const transform = ({ x, y, w, h }: Box, tag = "a") => `<${tag}:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></${tag}:xfrm>`;

function clean(value: string) {
  // XML 1.0 forbids these characters and unpaired surrogates.
  return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?:[^\ud800-\udbff]|^)[\udc00-\udfff]/g, match => match.length > 1 ? match[0] : "");
}
function xml(value: string) {
  return clean(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

type TextStyle = { size?: number; bold?: boolean; color?: string; paragraph?: string };

/** One paragraph. Table cells carry their own style and font. Without a style everything comes from the layout, so the deck can be restyled in one place. */
function paragraph(value: string, language: string, style: TextStyle = {}) {
  const properties = (bold: boolean, tag: string) => `<a:${tag} lang="${language}"${style.size ? ` sz="${size(style.size)}"` : ""}${bold ? ' b="1"' : ""} dirty="0"${style.color ? `>${color(style.color)}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:${tag}>` : "/>"}`;
  const runs = wordRuns(clean(value)).map(run => run.text.split("\n").map((line, index) =>
    `${index ? `<a:br>${properties(false, "rPr")}</a:br>` : ""}${line ? `<a:r>${properties(run.bold || style.bold === true, "rPr")}<a:t>${xml(line)}</a:t></a:r>` : ""}`).join("")).join("");
  return `<a:p>${style.paragraph ?? ""}${runs}${runs.includes("<a:t>") ? "" : properties(false, "endParaRPr")}</a:p>`;
}

function placeholder(id: number, name: string, type: string, body: string, extra = "") {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr${extra}><p:ph ${type}/></p:nvPr></p:nvSpPr>${body}</p:sp>`;
}
const filled = (id: number, name: string, type: string, paragraphs: string) =>
  placeholder(id, name, type, `<p:spPr/><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody>`);
const prompt = (id: number, name: string, type: string, box: Box, anchor: string, style: string, sample = "Click to edit") =>
  placeholder(id, name, type, `<p:spPr>${transform(box)}</p:spPr><p:txBody>${BODY} anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle>${style}</a:lstStyle><a:p><a:r><a:rPr lang="en-US"/><a:t>${sample}</a:t></a:r></a:p></p:txBody>`);
function shape(id: number, name: string, kind: string, box: Box, fill: string) {
  const adjust = kind === "roundRect" ? '<a:avLst><a:gd name="adj" fmla="val 4500"/></a:avLst>' : "<a:avLst/>";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${transform(box)}<a:prstGeom prst="${kind}">${adjust}</a:prstGeom>${fill}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`;
}
/** A shape on a slide that holds its own text. */
function card(id: number, name: string, kind: "roundRect" | "ellipse" | "rect", box: Box, fill: string, inset: { left: number; right: number }, paragraphs: string, anchor = "ctr") {
  const adjust = kind === "roundRect" ? `<a:avLst><a:gd name="adj" fmla="val ${Math.round(16 / Math.min(box.w, box.h) * 100_000)}"/></a:avLst>` : "<a:avLst/>";
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr${kind === "rect" ? ' txBox="1"' : ""}/><p:nvPr/></p:nvSpPr><p:spPr>${transform(box)}<a:prstGeom prst="${kind}">${adjust}</a:prstGeom>${fill}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="${emu(inset.left)}" tIns="0" rIns="${emu(inset.right)}" bIns="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}
const SCHEME: Partial<Record<Paint, string>> = { bg: "bg1", ink: "tx1", surface: "bg2", title: "tx2", main: "accent1", soft: "accent2", a1: "accent3", a2: "accent4", a3: "accent5", a4: "accent6" };
/** Shapes and texts of a style, from the same description as the preview. */
function sceneXml(items: SceneItem[], from: number, look: { style: SlideStyle; color: SlideColor; language: string; drawn?: boolean }) {
  const { style, language } = look;
  const paint = (value: Paint) => SCHEME[value] ? color(SCHEME[value]) : `<a:solidFill><a:srgbClr val="${value === "muted" ? palette(style, look.color).muted : value.slice(1)}"/></a:solidFill>`;
  return items.map((item, index) => {
    const id = from + index;
    const { box, name } = item;
    if (item.kind === "text") {
      const body = item.parts.map(part => {
        const font = part.head ? "+mj" : "+mn";
        const properties = (tag: string, bold: boolean) => `<a:${tag} lang="${language}" sz="${size(part.size)}"${bold ? ' b="1"' : ""}${part.head && style === "pixel" ? ' cap="all"' : ""} dirty="0">${paint(part.color)}<a:latin typeface="${font}-lt"/><a:ea typeface="${font}-ea"/></a:${tag}>`;
        const runs = wordRuns(clean(part.text)).map(run => run.text.split("\n").map((line, at) => `${at ? `<a:br>${properties("rPr", false)}</a:br>` : ""}${line ? `<a:r>${properties("rPr", run.bold || part.bold === true)}<a:t>${xml(line)}</a:t></a:r>` : ""}`).join("")).join("");
        return `<a:p><a:pPr algn="${{ left: "l", center: "ctr", right: "r" }[item.align ?? "left"]}"/>${runs}</a:p>`;
      }).join("");
      return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${transform(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${{ top: "t", middle: "ctr", bottom: "b" }[item.anchor ?? "top"]}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
    }
    const d = item.kind === "path" ? item.d : item.kind === "card" && style === "pixel" ? steppedPath(box) : "";
    const [w, h] = item.kind === "path" && item.view ? [item.view, item.view] : [box.w, box.h];
    const point = (x: string, y: string) => `<a:pt x="${emu(Number(x))}" y="${emu(Number(y))}"/>`;
    const geometry = d ? `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${emu(w)}" h="${emu(h)}">${[...d.matchAll(/([MLCZ])([^MLCZ]*)/g)].map(([, command, values]) => {
      const v = values.trim().split(/\s+/);
      return command === "Z" ? "<a:close/>" : command === "C" ? `<a:cubicBezTo>${point(v[0], v[1])}${point(v[2], v[3])}${point(v[4], v[5])}</a:cubicBezTo>` : command === "M" ? `<a:moveTo>${point(v[0], v[1])}</a:moveTo>` : `<a:lnTo>${point(v[0], v[1])}</a:lnTo>`;
    }).join("")}</a:path></a:pathLst></a:custGeom>`
      : item.kind === "ellipse" ? '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>'
        : `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${Math.round(14 / Math.min(box.w, box.h) * 100_000)}"/></a:avLst></a:prstGeom>`;
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr${look.drawn ? ' userDrawn="1"' : ""}/></p:nvSpPr><p:spPr>${transform(box)}${geometry}${item.fill ? paint(item.fill) : "<a:noFill/>"}<a:ln${item.line ? ` w="${emu(item.width ?? 1)}" cap="rnd">${paint(item.line)}<a:round/>` : "><a:noFill/>"}</a:ln></p:spPr></p:sp>`;
  }).join("");
}
const circle = (id: number, [x, y, w]: readonly [number, number, number], fill: string) => shape(id, `Circle ${id}`, "ellipse", { x, y, w, h: w }, fill);

const level = (points: number, text: string, bold: boolean, extra = 'marL="0" indent="0"', bullet = "<a:buNone/>") =>
  `<a:lvl1pPr ${extra}>${bullet}<a:defRPr sz="${size(points)}" b="${bold ? 1 : 0}">${color(text)}</a:defRPr></a:lvl1pPr>`;
const list = (points: number) => level(points, "tx1", false, `marL="${emu(BULLET_INDENT)}" indent="-${emu(BULLET_INDENT)}"`,
  `<a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPct val="${ITEM_GAP * 100_000}"/></a:spcAft><a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="•"/>`);
const number = (id: number) => placeholder(id, "Slide number", 'type="sldNum" sz="quarter" idx="12"', `<p:spPr>${transform(BOX.number)}</p:spPr><p:txBody>${BODY} anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="1100">${color("accent1")}</a:defRPr></a:lvl1pPr></a:lstStyle>${NUMBER}</p:txBody>`);
const NUMBER = '<a:p><a:fld id="{6B1F3C52-7A0E-4D7B-9C61-2F5D8E4A9B10}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p>';

function background(fill: string) {
  return `<p:bg><p:bgPr>${color(fill)}<a:effectLst/></p:bgPr></p:bg>`;
}

function layoutXml(layout: MasterLayout, style: SlideStyle, theme: SlideColor) {
  const dark = layout === "cover" || layout === "closing";
  const type = { cover: "title", bullets: "obj", columns: "twoTxTwoObj", table: "titleOnly", closing: "", stats: "titleOnly", chart: "titleOnly" }[layout];
  const classic = style === "classic";
  const paints = coverPaint(style);
  const boxes = coverBoxes(style);
  const scene = (items: SceneItem[], from: number) => sceneXml(items, from, { style, color: theme, language: "en-US", drawn: true });
  const middle = style === "pixel" ? 'marL="0" indent="0" algn="ctr"' : undefined;
  const parts = dark ? [
    ...(classic ? [circle(10, COVER_CIRCLES[0], color("accent1")), circle(11, COVER_CIRCLES[1], color("accent2"))] : [scene(decoration(style, true), 100)]),
    prompt(2, "Title", 'type="ctrTitle"', boxes.title, "b", capitals(level(DEFAULT_SIZE.cover, SCHEME[paints.title]!, true, middle), style)),
    prompt(3, "Text", 'type="subTitle" idx="1"', boxes.text, "t", level(DEFAULT_SIZE.coverText, SCHEME[paints.text]!, false, middle)),
  ] : [classic ? circle(10, CONTENT_CIRCLE, color("bg2")) : scene(decoration(style, false), 100), prompt(2, "Title", 'type="title"', BOX.title, "ctr", capitals(level(DEFAULT_SIZE.title, "tx2", true), style))];
  if (layout === "bullets") parts.push(prompt(3, "List", 'idx="1"', BOX.body, "t", list(DEFAULT_SIZE.body)));
  if (layout === "columns") parts.push(
    ...(classic ? [shape(11, "Left card", "roundRect", BOX.leftCard, color("bg2")), shape(12, "Right card", "roundRect", BOX.rightCard, color("bg2"))]
      : [scene(columnCards(style), 60)]),
    prompt(3, "Left heading", 'type="body" idx="1"', BOX.leftHeading, "ctr", headline(level(DEFAULT_SIZE.heading, "accent1", true), style)),
    prompt(4, "Left list", 'sz="half" idx="2"', BOX.leftBody, "t", list(DEFAULT_SIZE.column)),
    prompt(5, "Right heading", 'type="body" sz="quarter" idx="3"', BOX.rightHeading, "ctr", headline(level(DEFAULT_SIZE.heading, classic ? "accent1" : "accent3", true), style)),
    prompt(6, "Right list", 'sz="quarter" idx="4"', BOX.rightBody, "t", list(DEFAULT_SIZE.column)));
  if (!dark) parts.push(number(20));
  return `${HEAD}<p:sldLayout ${NS}${type ? ` type="${type}"` : ""} preserve="1"><p:cSld name="${LAYOUT_NAMES[layout]}">${dark ? background(SCHEME[paints.bg]!) : ""}<p:spTree>${GROUP}${parts.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

/** Column headings are body placeholders, so the heading font has to be named. */
const headline = (source: string, style: SlideStyle) => style === "classic" ? source : capitals(source, style).replace("</a:defRPr>", '<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/></a:defRPr>');
const capitals = (source: string, style: SlideStyle) => style === "pixel" ? source.replace("<a:defRPr ", '<a:defRPr cap="all" ') : source;

const COLOR_MAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
/** On a dark background the light colour of the theme is the text colour. */
const DARK_MAP = COLOR_MAP.replace('bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"', 'bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2"');
function masterXml(dark: boolean) {
  const levels = Array.from({ length: 9 }, (_, index) => {
    const points = [20, 18, 16, 14][Math.min(index, 3)];
    return `<a:lvl${index + 1}pPr marL="${emu(BULLET_INDENT * (index + 1))}" indent="-${emu(BULLET_INDENT)}"><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="${size(points)}">${color("tx1")}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${index + 1}pPr>`;
  }).join("");
  return `${HEAD}<p:sldMaster ${NS}><p:cSld>${background("bg1")}<p:spTree>${GROUP}${prompt(2, "Title", 'type="title"', BOX.title, "ctr", "")}${
    prompt(3, "Text", 'type="body" idx="1"', BOX.body, "t", "")}${number(4).replace('idx="12"', 'idx="4"')}</p:spTree></p:cSld>${dark ? DARK_MAP : COLOR_MAP}<p:sldLayoutIdLst>${
    LAYOUTS.map((_, index) => `<p:sldLayoutId id="${2147483649 + index}" r:id="rId${index + 1}"/>`).join("")}</p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:buNone/><a:defRPr sz="${size(DEFAULT_SIZE.title)}" b="1">${color("tx2")}<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${levels}</p:bodyStyle><p:otherStyle/></p:txStyles></p:sldMaster>`;
}

function themeXml(name: SlideColor, style: SlideStyle, notes = false) {
  const colors = palette(style, name);
  // Notes are printed on white paper.
  const night = colors.dark && !notes;
  const paper = notes ? palette("classic", name) : colors;
  const full = `AIASK ${name}${style === "classic" ? "" : ` ${style}`}`;
  const plain = (tag: string, value: string) => `<a:${tag}><a:srgbClr val="${value}"/></a:${tag}>`;
  const fonts = (latin: string) => `<a:latin typeface="${latin}"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface=""/>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = `<a:ln w="9525">${fill}</a:ln>`;
  const effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
  return `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${full}"><a:themeElements><a:clrScheme name="${full}">${
    plain("dk1", night ? paper.bg : paper.ink)}${plain("lt1", night ? paper.ink : paper.bg)}${plain("dk2", night ? paper.surface : paper.title)}${plain("lt2", night ? paper.title : paper.surface)}${plain("accent1", colors.main)}${plain("accent2", colors.soft)}${
    [colors.a1, colors.a2, colors.a3, colors.a4].map((value, index) => plain(`accent${index + 3}`, value)).join("")}${plain("hlink", colors.main)}${plain("folHlink", colors.dark ? colors.main : colors.title)}</a:clrScheme><a:fontScheme name="AIASK"><a:majorFont>${fonts(HEAD_FONT[style].name)}</a:majorFont><a:minorFont>${fonts("Calibri")}</a:minorFont></a:fontScheme><a:fmtScheme name="AIASK"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

function table(slide: Extract<Slide, { layout: "table" }>, fit: SlideFit, language: string) {
  const right = rightAlignedColumns(slide);
  const headed = slide.columns.some(cell => cell.trim());
  const line = (side: string) => `<a:${side} w="6350">${color("accent2")}</a:${side}>`;
  const none = (side: string) => `<a:${side} w="0"><a:noFill/></a:${side}>`;
  const cell = (value: string, index: number, header: boolean, shaded: boolean) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${
    paragraph(value, language, { size: fit.text, bold: header, color: header ? "bg1" : "tx1", paragraph: right[index] ? '<a:pPr algn="r"/>' : "" })}</a:txBody><a:tcPr marL="${emu(CELL_PADDING.x)}" marR="${emu(CELL_PADDING.x)}" marT="${emu(CELL_PADDING.y)}" marB="${emu(CELL_PADDING.y)}" anchor="ctr">${none("lnL")}${none("lnR")}${line("lnT")}${line("lnB")}${
    header ? color("accent1") : shaded ? color("bg2") : "<a:noFill/>"}</a:tcPr></a:tc>`;
  const rows = (headed ? [slide.columns, ...slide.rows] : slide.rows).map((cells, index) => `<a:tr h="${emu(fit.heights[index])}">${
    cells.map((value, at) => cell(value, at, headed && index === 0, (index - (headed ? 1 : 0)) % 2 === 1)).join("")}</a:tr>`);
  const box = { ...BOX.body, h: fit.heights.reduce((sum, height) => sum + height, 0) };
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Table" descr="${xml(slide.title).replace(/\s+/g, " ")}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${transform(box, "p")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr${headed ? ' firstRow="1"' : ""} bandRow="1"/><a:tblGrid>${
    fit.widths.map(width => `<a:gridCol w="${emu(width)}"/>`).join("")}</a:tblGrid>${rows.join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

const chartFrame = ({ title, chart }: Extract<Slide, { layout: "chart" }>, box: Box) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Chart" descr="${describeChart(title, chart)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${transform(box, "p")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>`;
/** A rose has no native form. Its shapes are one group. */
const roseGroup = ({ title, chart }: Extract<Slide, { layout: "chart" }>, { x, y, w, h }: Box, language: string, theme: SlideColor, style: SlideStyle) =>
  `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="Rose chart" descr="${describeChart(title, chart)}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${groupTransform(w, h, x, y)}</p:grpSpPr>${roseShapes(chart, { width: w, height: h, font: CHART_FONT, color: theme, colors: chartPalette(style, theme), language, format: "pptx" })}</p:grpSp>`;

/** The light panel behind a chart in a dark style. */
const PANEL = 12;
function slideXml(slide: Slide, language: string, theme: SlideColor, style: SlideStyle, position: number) {
  const fit = fitSlide(slide, style, language);
  const look = { style, color: theme, language };
  const scene = slideScene(slide, style, language, position, fit);
  const drawn = sceneXml(scene, 300, look);
  // The pixel letters are a drawing. The real title stands above the slide, for screen readers and the outline.
  const hidden = scene.some(item => item.name.startsWith("Pixel title"));
  // The usual size comes from the layout. Only a smaller one is written on the slide.
  const at = (points: number, usual: number): TextStyle => points === usual ? {} : { size: points };
  const after = fit.gap === ITEM_GAP ? "" : `<a:spcAft><a:spcPts val="${size(fit.gap * fit.text)}"/></a:spcAft>`;
  const listed = (values: string[], points: number, usual: number, ordered = false, start = 1) => values.map(value => paragraph(value, language, { ...at(points, usual),
    ...(ordered || after ? { paragraph: `<a:pPr>${after}${ordered ? `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"${start > 1 ? ` startAt="${start}"` : ""}/>` : ""}</a:pPr>` } : {}) })).join("");
  const plain = (value: string) => value.replace(/\*\*/g, "");
  const parts: string[] = [];
  if (slide.layout === "cover" || slide.layout === "closing") {
    const title = filled(2, "Title", 'type="ctrTitle"', paragraph(plain(slide.title), language, at(fit.title, DEFAULT_SIZE.cover)));
    parts.push(hidden ? title.replace("<p:spPr/>", `<p:spPr>${transform({ ...coverBoxes(style).title, y: -180 })}</p:spPr>`) : title, drawn);
    if (slide.text.trim()) parts.push(filled(3, "Text", 'type="subTitle" idx="1"', paragraph(slide.text, language, at(fit.text, DEFAULT_SIZE.coverText))));
  } else {
    parts.push(filled(2, "Title", 'type="title"', paragraph(plain(slide.title), language, at(fit.title, DEFAULT_SIZE.title))));
    parts.push(drawn);
    const native = style === "classic";
    if (slide.layout === "timeline" || slide.layout === "process" || slide.layout === "cards" || slide.layout === "compare" || (!native && (slide.layout === "stats" || (slide.layout === "bullets" && fit.cards.length)))) { /* drawn above */ }
    else if (slide.layout === "bullets" && fit.cards.length) slide.items.forEach((item, index) => {
      const box = fit.cards[index];
      parts.push(card(30 + index, `Item ${index + 1}`, "roundRect", box, color("bg2"), { left: CARD_PADDING + (slide.ordered ? STEP_SPACE : 0), right: CARD_PADDING }, paragraph(item, language, { size: fit.text, color: "tx1", paragraph: '<a:pPr algn="l"/>' })));
      if (slide.ordered) parts.push(card(40 + index, `Step ${index + 1}`, "ellipse", { x: box.x + CARD_PADDING - 4, y: box.y + (box.h - STEP_CIRCLE) / 2, w: STEP_CIRCLE, h: STEP_CIRCLE }, color("accent1"), { left: 0, right: 0 },
        paragraph(String((slide.start ?? 1) + index), language, { size: 18, bold: true, color: "bg1", paragraph: '<a:pPr algn="ctr"/>' })));
    });
    else if (slide.layout === "stats") {
      slide.stats.forEach((stat, index) => parts.push(card(30 + index, `Figure ${index + 1}`, "roundRect", fit.cards[index], color("bg2"), { left: CARD_PADDING, right: CARD_PADDING },
        paragraph(plain(stat.value), language, { size: fit.heading, bold: true, color: "accent1", paragraph: '<a:pPr algn="l"/>' }) + paragraph(stat.label, language, { size: fit.label, color: "tx1", paragraph: '<a:pPr algn="l"/>' }))));
      if (slide.text.trim()) parts.push(card(40, "Text", "rect", BOX.statsText, "<a:noFill/>", { left: 0, right: 0 }, paragraph(slide.text, language, { size: fit.text, color: "tx1", paragraph: '<a:pPr algn="l"/>' }), "t"));
    } else if (slide.layout === "bullets") parts.push(filled(3, "List", 'idx="1"', listed(slide.items, fit.text, DEFAULT_SIZE.body, slide.ordered, slide.start)));
    else if (slide.layout === "table") parts.push(table(slide, fit, language));
    else if (slide.layout === "chart") {
      const text = slide.text.trim();
      const box = text ? BOX.chart : BOX.chartOnly;
      if (palette(style, theme).dark) parts.push(sceneXml([{ kind: "card", name: "Panel", box, fill: "ink" }], 50, look));
      const inside = palette(style, theme).dark ? { x: box.x + PANEL, y: box.y + PANEL, w: box.w - 2 * PANEL, h: box.h - 2 * PANEL } : box;
      parts.push(slide.chart.type === "rose" ? roseGroup(slide, inside, language, theme, style) : chartFrame(slide, inside));
      if (text) parts.push(card(4, "Text", "rect", BOX.chartText, "<a:noFill/>", { left: 0, right: 0 }, paragraph(slide.text, language, { size: fit.text, color: "tx1", paragraph: '<a:pPr algn="l"/>' })));
    }
    else {
      const heading = (value: string) => paragraph(plain(value), language, at(fit.heading, DEFAULT_SIZE.heading));
      parts.push(filled(3, "Left heading", 'type="body" idx="1"', heading(slide.left.heading)), filled(4, "Left list", 'sz="half" idx="2"', listed(slide.left.items, fit.text, DEFAULT_SIZE.column)),
        filled(5, "Right heading", 'type="body" sz="quarter" idx="3"', heading(slide.right.heading)), filled(6, "Right list", 'sz="quarter" idx="4"', listed(slide.right.items, fit.text, DEFAULT_SIZE.column)));
    }
    parts.push(placeholder(20, "Slide number", 'type="sldNum" sz="quarter" idx="12"', `<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${NUMBER}</p:txBody>`));
  }
  return `${HEAD}<p:sld ${NS}><p:cSld name="${slide.layout}"><p:spTree>${GROUP}${parts.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

const NOTES_IMAGE = { x: 54, y: 60, w: 432, h: 243 };
const NOTES_TEXT = { x: 54, y: 330, w: 432, h: 570 };
const notesPlaceholders = (body: string) => placeholder(2, "Slide", 'type="sldImg"', `<p:spPr>${transform(NOTES_IMAGE)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`).replace('<a:spLocks noGrp="1"/>', '<a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/>')
  + placeholder(3, "Notes", 'type="body" idx="1"', `<p:spPr>${transform(NOTES_TEXT)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody>`);

/** On its light panel a chart keeps dark text, although the slide around it is dark. */
const onPanel = (source: string) => source.replace(/schemeClr val="(tx1|bg1)"/g, (_, name) => `schemeClr val="${name === "tx1" ? "dk1" : "lt1"}"`);

/** Build a .pptx. The same content and date always give the same bytes. */
export async function generateSlidesFile(deck: SlideDeck, createdAt: string) {
  if (!isSlideDeck(deck)) throw new Error("This presentation is invalid.");
  const date = new Date(createdAt);
  const language = ({ de: "de-DE", en: "en-US", zh: "zh-CN", fr: "fr-FR", es: "es-ES", it: "it-IT" } as Record<string, string>)[deck.language.slice(0, 2).toLowerCase()] ?? "en-US";
  const zip = new JSZip();
  const add = (path: string, value: string) => zip.file(path, value, { date, createFolders: false });
  const relations = (path: string, targets: Array<[string, string]>) => add(path, `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
    targets.map(([type, target], index) => `<Relationship Id="rId${index + 1}" Type="${type.startsWith("http") ? type : RELS + type}" Target="${target}"/>`).join("")}</Relationships>`);
  const noted = deck.slides.flatMap((slide, index) => slide.notes?.trim() ? [index + 1] : []);
  const style = deck.style ?? "classic";
  const { dark } = palette(style, deck.color);
  const charts = deck.slides.flatMap((slide, index) => slide.layout === "chart" && slide.chart.type !== "rose" ? [index + 1] : []);
  const count = deck.slides.length;
  const override = (path: string, type: string) => `<Override PartName="/${path}" ContentType="${type.includes("/") ? type : TYPES + type}+xml"/>`;
  const theme = "application/vnd.openxmlformats-officedocument.theme";
  add("[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${charts.length ? '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' : ""}${[
    ...charts.map(index => override(`ppt/charts/chart${index}.xml`, "application/vnd.openxmlformats-officedocument.drawingml.chart")),
    override("ppt/presentation.xml", "presentation.main"), override("ppt/slideMasters/slideMaster1.xml", "slideMaster"), override("ppt/theme/theme1.xml", theme),
    ...LAYOUTS.map((_, index) => override(`ppt/slideLayouts/slideLayout${index + 1}.xml`, "slideLayout")),
    ...deck.slides.map((_, index) => override(`ppt/slides/slide${index + 1}.xml`, "slide")),
    ...(noted.length ? [override("ppt/notesMasters/notesMaster1.xml", "notesMaster"), override("ppt/theme/theme2.xml", theme)] : []),
    ...noted.map(index => override(`ppt/notesSlides/notesSlide${index}.xml`, "notesSlide")),
    override("docProps/core.xml", "application/vnd.openxmlformats-package.core-properties"), override("docProps/app.xml", "application/vnd.openxmlformats-officedocument.extended-properties"),
  ].join("")}</Types>`);
  relations("_rels/.rels", [["officeDocument", "ppt/presentation.xml"], ["http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"], ["extended-properties", "docProps/app.xml"]]);
  add("docProps/core.xml", `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(deck.title)}</dc:title><dc:creator>AIASK</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${date.toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`);
  add("docProps/app.xml", `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>AIASK</Application><Slides>${count}</Slides></Properties>`);
  relations("ppt/_rels/presentation.xml.rels", [["slideMaster", "slideMasters/slideMaster1.xml"], ...deck.slides.map((_, index): [string, string] => ["slide", `slides/slide${index + 1}.xml`]),
    ["theme", "theme/theme1.xml"], ...(noted.length ? [["notesMaster", "notesMasters/notesMaster1.xml"] as [string, string]] : [])]);
  add("ppt/presentation.xml", `${HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${
    noted.length ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId${count + 3}"/></p:notesMasterIdLst>` : ""}<p:sldIdLst>${
    deck.slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${emu(SLIDE_WIDTH)}" cy="${emu(SLIDE_HEIGHT)}"/><p:notesSz cx="6858000" cy="12192000"/></p:presentation>`);
  add("ppt/theme/theme1.xml", themeXml(deck.color, style));
  add("ppt/slideMasters/slideMaster1.xml", masterXml(dark));
  relations("ppt/slideMasters/_rels/slideMaster1.xml.rels", [...LAYOUTS.map((_, index): [string, string] => ["slideLayout", `../slideLayouts/slideLayout${index + 1}.xml`]), ["theme", "../theme/theme1.xml"]]);
  LAYOUTS.forEach((layout, index) => {
    add(`ppt/slideLayouts/slideLayout${index + 1}.xml`, layoutXml(layout, style, deck.color));
    relations(`ppt/slideLayouts/_rels/slideLayout${index + 1}.xml.rels`, [["slideMaster", "../slideMasters/slideMaster1.xml"]]);
  });
  if (noted.length) {
    add("ppt/theme/theme2.xml", themeXml(deck.color, style, true));
    add("ppt/notesMasters/notesMaster1.xml", `${HEAD}<p:notesMaster ${NS}><p:cSld>${background("bg1")}<p:spTree>${GROUP}${notesPlaceholders('<a:p><a:r><a:rPr lang="en-US"/><a:t>Notes</a:t></a:r></a:p>')}</p:spTree></p:cSld>${COLOR_MAP}<p:notesStyle><a:lvl1pPr><a:defRPr sz="1200">${color("tx1")}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr></p:notesStyle></p:notesMaster>`);
    relations("ppt/notesMasters/_rels/notesMaster1.xml.rels", [["theme", "../theme/theme2.xml"]]);
  }
  for (const id of charts) {
    const slide = deck.slides[id - 1];
    if (slide.layout !== "chart") continue;
    add(`ppt/charts/chart${id}.xml`, dark ? onPanel(chartXml(slide.chart, language, CHART_FONT)) : chartXml(slide.chart, language, CHART_FONT));
    relations(`ppt/charts/_rels/chart${id}.xml.rels`, [["package", `../embeddings/chart${id}.xlsx`]]);
    zip.file(`ppt/embeddings/chart${id}.xlsx`, await chartWorkbook(slide.chart, date), { date, createFolders: false });
  }
  deck.slides.forEach((slide, index) => {
    const id = index + 1;
    const notes = slide.notes?.trim();
    add(`ppt/slides/slide${id}.xml`, slideXml(slide, language, deck.color, style, id));
    relations(`ppt/slides/_rels/slide${id}.xml.rels`, [["slideLayout", `../slideLayouts/slideLayout${LAYOUTS.indexOf(slide.layout === "timeline" || slide.layout === "process" || slide.layout === "cards" || slide.layout === "compare" || (slide.layout === "bullets" && fitSlide(slide, style).cards.length) ? "stats" : slide.layout) + 1}.xml`], ...(charts.includes(id) ? [["chart", `../charts/chart${id}.xml`] as [string, string]] : []), ...(notes ? [["notesSlide", `../notesSlides/notesSlide${id}.xml`] as [string, string]] : [])]);
    if (!notes) return;
    add(`ppt/notesSlides/notesSlide${id}.xml`, `${HEAD}<p:notes ${NS}><p:cSld><p:spTree>${GROUP}${notesPlaceholders(notes.replace(/\*\*/g, "").split("\n").map(line => paragraph(line, language)).join(""))}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`);
    relations(`ppt/notesSlides/_rels/notesSlide${id}.xml.rels`, [["notesMaster", "../notesMasters/notesMaster1.xml"], ["slide", `../slides/slide${id}.xml`]]);
  });
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const unescape = (value: string) => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** Text of the paragraphs in one piece of a slide, with **bold** marks where asked. */
function readParagraphs(source: string, marks = false) {
  return (source.match(/<a:p>[\s\S]*?<\/a:p>/g) ?? []).map(item => [...item.matchAll(/<a:br>[\s\S]*?<\/a:br>|<a:r><a:rPr([^>]*)>(?:<a:solidFill>[\s\S]*?<\/a:rPr>)?<a:t>([^<]*)<\/a:t><\/a:r>/g)]
    .map(([whole, properties, text]) => whole.startsWith("<a:br>") ? "\n" : marks && / b="1"/.test(properties) ? `**${unescape(text)}**` : unescape(text)).join(""));
}

const shapeNamed = (source: string, name: string) => (source.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? []).find(item => item.includes(` name="${name}"`)) ?? "";

/** Read a presentation made by generateSlidesFile. Used to check a finished file and to preview it in Files. */
export async function readSlidesFile(bytes: Uint8Array | ArrayBuffer): Promise<SlideDeck> {
  const zip = await JSZip.loadAsync(bytes);
  const part = async (path: string) => await zip.file(path)?.async("string") ?? "";
  const slides: Slide[] = [];
  for (let id = 1; zip.file(`ppt/slides/slide${id}.xml`) && id <= 200; id++) {
    const source = await part(`ppt/slides/slide${id}.xml`);
    const layout = /<p:cSld name="(\w+)"/.exec(source)?.[1] as SlideLayout;
    const named = (name: string, marks = false) => readParagraphs(shapeNamed(source, name), marks);
    const notes = readParagraphs(shapeNamed(await part(`ppt/notesSlides/notesSlide${id}.xml`), "Notes")).join("\n");
    const title = named("Title").join("\n");
    const extra = notes ? { notes } : {};
    const icon = (index: number) => { const found = new RegExp(` name="Icon ${index} ([a-z0-9-]+)"`).exec(source)?.[1]; return found ? { icon: found } : {}; };
    if (layout === "cover" || layout === "closing") slides.push({ layout, title, text: named("Text", true).join("\n"), ...icon(0), ...extra });
    else if (layout === "timeline" || layout === "process" || layout === "cards") {
      const items = Array.from({ length: 12 }, (_, index): SlideItem[] => {
        const [heading, ...rest] = named(`Item ${index + 1}`, true);
        const [label] = named(`Label ${index + 1}`);
        const [otherwise] = named(`Otherwise ${index + 1}`, true);
        return heading ? [{ ...(label ? { label } : {}), title: heading.replace(/\*\*/g, ""), text: rest.join("\n"), ...icon(index + 1), ...(otherwise ? { otherwise } : {}) }] : [];
      }).flat();
      const start = Number(named("Step 1")[0] || 1);
      slides.push({ layout, title, ...(layout === "process" && start > 1 ? { start } : {}), items, ...extra } as Slide);
    } else if (layout === "compare") slides.push({ layout, title, left: named("Left heading").join("\n"), right: named("Right heading").join("\n"), ...extra,
      rows: Array.from({ length: 12 }, (_, index) => ({ label: named(`Label ${index + 1}`).join("\n"), left: named(`Left ${index + 1}`, true).join("\n"), right: named(`Right ${index + 1}`, true).join("\n") })).filter(row => row.left || row.right) });
    else if (layout === "bullets") {
      const cards = source.includes(' name="Item 1"');
      const start = Number(cards ? named("Step 1")[0] || 1 : / startAt="(\d+)"/.exec(source)?.[1] ?? 1);
      const items = cards ? Array.from({ length: 5 }, (_, index) => named(`Item ${index + 1}`, true)).flat() : named("List", true);
      slides.push({ layout, title, ordered: source.includes("<a:buAutoNum") || source.includes(' name="Step 1"'), ...(start > 1 ? { start } : {}), items, ...extra });
    } else if (layout === "stats") {
      const stats = Array.from({ length: 4 }, (_, index) => {
        const name = `Figure ${index + 1}`;
        const [value] = named(name);
        return value ? [{ value, label: named(name, true).slice(1).join("\n") }] : [];
      }).flat();
      slides.push({ layout, title, stats, text: named("Text", true).join("\n"), ...extra });
    } else if (layout === "chart") slides.push({ layout, title, chart: zip.file(`ppt/charts/chart${id}.xml`) ? readChartXml(await part(`ppt/charts/chart${id}.xml`)) : readRose(/ name="Rose chart" descr="([^"]*)"/.exec(source)?.[1] ?? ""), text: named("Text", true).join("\n"), ...extra });
    else if (layout === "columns") {
      const side = (name: string) => ({ heading: named(`${name} heading`).join("\n"), items: named(`${name} list`, true) });
      slides.push({ layout, title, left: side("Left"), right: side("Right"), ...extra });
    } else if (layout === "table") {
      const headed = source.includes(' firstRow="1"');
      const rows = (source.match(/<a:tr [\s\S]*?<\/a:tr>/g) ?? []).map((row, index) => (row.match(/<a:tc>[\s\S]*?<\/a:tc>/g) ?? []).map(cell => readParagraphs(cell, !headed || index > 0).join("\n")));
      slides.push({ layout, title, columns: headed ? rows[0] : rows[0].map(() => ""), rows: headed ? rows.slice(1) : rows, ...extra });
    } else throw new Error("This presentation has an unknown slide.");
  }
  const [, themeColor, themeStyle] = /name="AIASK (\w+)(?: (\w+))?"/.exec(await part("ppt/theme/theme1.xml")) ?? [];
  const deck = { title: unescape(/<dc:title>([^<]*)</.exec(await part("docProps/core.xml"))?.[1] ?? ""), slides,
    language: / lang="([a-z]{2})/.exec(await part("ppt/slides/slide1.xml"))?.[1] ?? "en", color: themeColor, ...(themeStyle ? { style: themeStyle } : {}) };
  if (!isSlideDeck(deck)) throw new Error("This presentation could not be read.");
  return deck;
}

/** Reopen the finished file and confirm that every piece of text is on its slide. */
export async function validateSlidesBytes(deck: SlideDeck, bytes: Uint8Array) {
  if (bytes.length < 500 || bytes.length > 10 * 1024 * 1024 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("The presentation could not be validated.");
  const actual = await readSlidesFile(bytes);
  const plain = (slides: Slide[]) => slides.map(slide => [slide.layout, ...(slide.layout === "bullets" ? [slide.ordered, slide.start ?? 1] : []), ...(slide.layout === "chart" ? [slide.chart.type, chartKey(slide.chart)] : []), ...slideTexts(slide), slide.notes ?? ""]
    .map(value => clean(String(value)).replace(/\*\*|\s+/g, "")).join("\n"));
  const [expected, found] = [plain(deck.slides), plain(actual.slides)];
  if (expected.length !== found.length || expected.some((slide, index) => slide !== found[index])) throw new Error("The presentation is missing part of its content.");
}
