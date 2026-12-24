// Native charts for PowerPoint and Word. The figures are in the chart and in a small embedded
// workbook, so that "Edit data" works there. A rose is not native: see chart-shapes.
import JSZip from "jszip";
import { CHART_TYPES, OTHER_COLOR, axisTicks, chartDecimals, isChart, isRound, type Chart, type ChartType } from "../analysis/chart-contracts";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const ACCENTS = ["accent1", "accent3", "accent4", "accent5", "accent6"];
export const xml = (value: string) => value.replace(/[\u0000-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const unescape = (value: string) => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const letter = (index: number) => String.fromCharCode(65 + index);

/** A space before units such as €, none before % and Chinese units. */
function numberFormat(unit: string, decimals: number) {
  const digits = `#,##0${decimals ? "." + "0".repeat(decimals) : ""}`;
  return unit ? `${digits}"${/^[%\u2e80-\u9fff]/.test(unit) ? "" : "\u00a0"}${unit}"` : digits;
}

export function chartXml(chart: Chart, language: string, font: number) {
  const { type, categories, series, unit } = chart;
  const count = categories.length;
  const isLine = (index: number) => type === "line" || (type === "combo" && index === series.length - 1);
  const format = xml(numberFormat(unit, chartDecimals(chart)));
  const round = isRound(type);
  const several = series.length > 1;
  const solid = (name: string) => `<a:solidFill><a:schemeClr val="${name}"/></a:solidFill>`;
  const text = (color: string, bold = false, points = font) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${points * 100}" b="${bold ? 1 : 0}">${color}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:pPr><a:endParaRPr lang="${language}"/></a:p></c:txPr>`;
  const quiet = '<a:solidFill><a:srgbClr val="5C6B66"/></a:solidFill>';
  const shown = !several && (type === "bar" ? count <= 20 : type === "column" && count <= 12);
  const labels = (content: string) => `<c:dLbls>${content}</c:dLbls>`;
  const flags = (value: boolean, percent: boolean) => `<c:showLegendKey val="0"/><c:showVal val="${value ? 1 : 0}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${percent ? 1 : 0}"/><c:showBubbleSize val="0"/>`;
  const parts = series.map((item, index) => {
    const column = letter(index + 1);
    const known = item.values.flatMap((value, at) => value === null ? [] : [at]);
    const fill = round ? "" : isLine(index)
      ? `<c:spPr><a:ln w="31750" cap="rnd">${solid(ACCENTS[index])}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="8"/><c:spPr>${solid(ACCENTS[index])}<a:ln w="15875">${solid("bg1")}</a:ln></c:spPr></c:marker>`
      : `<c:spPr>${solid(ACCENTS[index])}${type === "stacked" ? `<a:ln w="15875">${solid("bg1")}</a:ln>` : ""}</c:spPr><c:invertIfNegative val="0"/>`;
    // The first and last value name the change; the rest is on the axis.
    const ends = type === "line" && !several ? [...new Set([known[0], known[known.length - 1]])].map(at =>
      `<c:dLbl><c:idx val="${at}"/><c:numFmt formatCode="${format}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text(solid("tx1"), true)}<c:dLblPos val="t"/>${flags(true, false)}</c:dLbl>`).join("") : "";
    const slices = round ? categories.map((_, at) => `<c:dPt><c:idx val="${at}"/><c:bubble3D val="0"/><c:spPr>${
      at < ACCENTS.length ? solid(ACCENTS[at]) : `<a:solidFill><a:srgbClr val="${OTHER_COLOR}"/></a:solidFill>`}<a:ln w="25400">${solid("bg1")}</a:ln></c:spPr></c:dPt>`).join("") : "";
    const whole = round ? item.values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : 0;
    const small = round ? item.values.flatMap((value, at) => (value ?? 0) / whole < 0.06 ? [`<c:dLbl><c:idx val="${at}"/><c:delete val="1"/></c:dLbl>`] : []).join("") : "";
    const label = round ? labels(`${small}<c:numFmt formatCode="0.0%" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text(solid("bg1"), true)}${flags(false, true)}<c:showLeaderLines val="0"/>`)
      : shown ? labels(`<c:numFmt formatCode="${format}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text(solid("tx1"))}<c:dLblPos val="outEnd"/>${flags(true, false)}`)
        : ends ? labels(ends + flags(false, false)) : "";
    return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx><c:strRef><c:f>Sheet1!$${column}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${xml(item.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>${fill}${slices}${label}<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${count + 1}</c:f><c:strCache><c:ptCount val="${count}"/>${
      categories.map((name, at) => `<c:pt idx="${at}"><c:v>${xml(name)}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$${column}$2:$${column}$${count + 1}</c:f><c:numCache><c:formatCode>${format}</c:formatCode><c:ptCount val="${count}"/>${
      known.map(at => `<c:pt idx="${at}"><c:v>${item.values[at]}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val>${isLine(index) ? '<c:smooth val="0"/>' : ""}</c:ser>`;
  });
  const lines = parts.join("");
  const ticks = axisTicks(chart);
  const step = ticks[1] - ticks[0];
  const tickDecimals = Number.isInteger(step) ? 0 : Math.min(3, (String(step).split(".")[1] ?? "").length);
  const axes = `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${type === "bar" ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/><c:axPos val="${type === "bar" ? "l" : "b"}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr><a:ln w="9525">${quiet}</a:ln></c:spPr>${text(solid("tx1"))}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="1"/></c:catAx><c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/>${
    // Without this, office programs may start the axis just below the smallest value, which exaggerates every difference.
    ticks[0] === 0 ? '<c:min val="0"/>' : ticks[ticks.length - 1] === 0 ? '<c:max val="0"/>' : ""}</c:scaling><c:delete val="${shown ? 1 : 0}"/><c:axPos val="${type === "bar" ? "t" : "l"}"/>${shown ? "" : '<c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="E1E7E4"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>'}<c:numFmt formatCode="${xml(numberFormat(unit, tickDecimals))}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="${type === "bar" ? "high" : "nextTo"}"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${text(quiet)}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
  const axisIds = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  const lineChart = (content: string) => `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${content}<c:marker val="1"/>${axisIds}</c:lineChart>`;
  const barChart = (content: string, gap: number, overlap?: number) => `<c:barChart><c:barDir val="${type === "bar" ? "bar" : "col"}"/><c:grouping val="${type === "stacked" ? "stacked" : "clustered"}"/><c:varyColors val="0"/>${content}<c:gapWidth val="${gap}"/>${overlap === undefined ? "" : `<c:overlap val="${overlap}"/>`}${axisIds}</c:barChart>`;
  const plot = type === "line" ? lineChart(lines) + axes
    // Columns and line share one axis, so that their heights can be compared.
    : type === "combo" ? barChart(parts.slice(0, -1).join(""), series.length > 2 ? 60 : 80, series.length > 2 ? -5 : undefined) + lineChart(parts[parts.length - 1]) + axes
    : round ? type === "pie" ? `<c:pieChart><c:varyColors val="1"/>${lines}<c:firstSliceAng val="0"/></c:pieChart>` : `<c:doughnutChart><c:varyColors val="1"/>${lines}<c:firstSliceAng val="0"/><c:holeSize val="58"/></c:doughnutChart>`
      : barChart(lines, type === "stacked" ? 55 : several ? 60 : count <= 4 ? 120 : 60, type === "stacked" ? 100 : several ? -5 : undefined) + axes;
  const legend = round || several ? `<c:legend><c:legendPos val="${round ? "r" : "t"}"/><c:overlay val="0"/>${text(solid("tx1"), false, round ? font + 2 : font)}</c:legend>` : "";
  return `${HEAD}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:date1904 val="0"/><c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${plot}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text(solid("tx1"))}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}

/** The workbook behind "Edit data". */
export async function chartWorkbook({ categories, series, unit }: Chart, date: Date) {
  const zip = new JSZip();
  const add = (path: string, value: string) => zip.file(path, HEAD + value, { date, createFolders: false });
  const relation = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  // Whole figures show no decimals, and still show those the user types in later.
  const whole = series.every(item => item.values.every(value => value === null || Number.isInteger(value)));
  const format = whole ? numberFormat(unit, 0).replace("#,##0", "General") : numberFormat(unit, 2);
  const words = (at: string, value: string) => `<c r="${at}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  add("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>');
  add("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relation}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  add("xl/workbook.xml", `<workbook xmlns="${main}" xmlns:r="${relation}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  add("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relation}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relation}/styles" Target="styles.xml"/></Relationships>`);
  add("xl/styles.xml", `<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="${xml(format)}"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`);
  add("xl/worksheets/sheet1.xml", `<worksheet xmlns="${main}"><cols><col min="1" max="1" width="26" customWidth="1"/><col min="2" max="${series.length + 1}" width="18" customWidth="1"/></cols><sheetData><row r="1">${series.map((item, index) => words(`${letter(index + 1)}1`, item.name)).join("")}</row>${
    categories.map((name, row) => `<row r="${row + 2}">${words(`A${row + 2}`, name)}${series.map((item, index) => item.values[row] === null ? "" : `<c r="${letter(index + 1)}${row + 2}" s="1"><v>${item.values[row]}</v></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** Read a chart written by chartXml. */
export function readChartXml(source: string): Chart {
  const kind = /<c:(bar|line|pie|doughnut)Chart>/.exec(source)?.[1];
  const type = (kind === "bar" ? source.includes("<c:lineChart>") ? "combo" : source.includes('<c:grouping val="stacked"/>') ? "stacked" : source.includes('<c:barDir val="bar"/>') ? "bar" : "column" : kind) as ChartType;
  const points = (part: string) => new Map([...part.matchAll(/<c:pt idx="(\d+)"><c:v>([^<]*)<\/c:v><\/c:pt>/g)].map(match => [Number(match[1]), unescape(match[2])]));
  const between = (part: string, tag: string) => new RegExp(`<c:${tag}>([\\s\\S]*?)</c:${tag}>`).exec(part)?.[1] ?? "";
  const parts = source.match(/<c:ser>[\s\S]*?<\/c:ser>/g) ?? [];
  const categories = [...points(between(parts[0] ?? "", "cat")).values()];
  const chart = { type, categories, series: parts.map(part => {
    const values = points(between(part, "val"));
    return { name: points(between(part, "tx")).get(0) ?? "", values: categories.map((_, index) => values.has(index) ? Number(values.get(index)) : null) };
  }), unit: /"([^"]*)"/.exec(unescape(/<c:formatCode>([^<]*)</.exec(source)?.[1] ?? ""))?.[1].replace(/^\u00a0/, "") ?? "" };
  if (!CHART_TYPES.includes(type) || !isChart(chart)) throw new Error("This presentation has a chart that could not be read.");
  return chart;
}
