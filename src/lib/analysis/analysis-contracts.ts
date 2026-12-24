// Shared by the server and the browser. A finished analysis is saved with its
// answer; the figures are never calculated again when it is shown.
import { isChart } from "./chart-contracts";
import type { AnalysisChart, AnalysisPlan } from "./compute";

export type AnalysisSource = { kind: "document" | "workbook" | "text"; id?: string; name: string };
export type AnalysisSnapshot = {
  version: 1; title: string; language: string; charts: AnalysisChart[]; notes: string[]; plan: AnalysisPlan; source: AnalysisSource;
  /** Data written in the chat is kept for later changes. Files are read again instead. */
  data?: { columns: string[]; rows: string[][] };
  sourceDocumentIds: string[];
  artifact: { id: string; ownerId: string; conversationId: string; requestMessageId: string; createdAt: string };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, limit: number, empty = false): value is string => typeof value === "string" && value.length <= limit && (empty || value.trim().length > 0);
const texts = (value: unknown, count: number, limit: number, empty = false) => Array.isArray(value) && value.length <= count && value.every(item => text(item, limit, empty));

export function isAnalysisSnapshot(value: unknown): value is AnalysisSnapshot {
  if (!record(value) || value.version !== 1 || !record(value.artifact) || !record(value.source) || !record(value.plan)) return false;
  const { artifact, source, data } = value;
  return text(value.title, 200) && text(value.language, 20) && texts(value.notes, 20, 600) &&
    Array.isArray(value.charts) && value.charts.length > 0 && value.charts.length <= 4 && value.charts.every(item => record(item) && text(item.title, 200) &&
      text(item.description, 400, true) && texts(item.findings, 10, 600) && isChart(item.chart)) &&
    Array.isArray(value.plan.charts) && ["document", "workbook", "text"].includes(source.kind as string) && text(source.name, 240, true) &&
    (source.id === undefined || (typeof source.id === "string" && UUID.test(source.id))) &&
    (data === undefined || (record(data) && texts(data.columns, 50, 200, true) && Array.isArray(data.rows) && data.rows.length <= 400 && data.rows.every(row => texts(row, 50, 400, true)))) &&
    Array.isArray(value.sourceDocumentIds) && value.sourceDocumentIds.length <= 8 && value.sourceDocumentIds.every(id => typeof id === "string" && UUID.test(id)) &&
    [artifact.id, artifact.ownerId, artifact.conversationId, artifact.requestMessageId].every(id => typeof id === "string" && UUID.test(id)) &&
    typeof artifact.createdAt === "string" && Number.isFinite(Date.parse(artifact.createdAt));
}

export type AnalysisIntent = "analyse" | "capability";
// Flow charts and organisation charts show no figures.
const CHART = String.raw`(?:(?:柱状?|柱形|条形|横条|直方|折线|曲线|走势|趋势|饼状?|环形|圆环|玫瑰|堆叠|堆积|雷达|散点|面积|统计|数据)(?:的|型|式)?(?:比较|对比|分析|统计|数据|堆叠|堆积|走势|趋势|直观)?图表?|(?:组合|混合|复合|双轴|南丁格尔)图表?(?!片|像)|图表(?!示)|\b(?:bar|column|line|pie|donut|doughnut|rose|radar|scatter|area|stacked|combo|combination|mixed|nightingale)[ -]?(?:charts?|graphs?|plots?|diagrams?)\b|\bcharts?\b|\bgraphs?\b|\b(?:balken|säulen|linien|kreis|torten|ring|kuchen|rosen|stapel|kombi|kombinations|streu|netz)[ -]?diagramm(?:e|en|s)?\b|\bdiagramm(?:e|en|s)?\b)`;
const DATA = String.raw`(?:数据|表格|报表|工作表|excel|xlsx?|csv|销售|销量|销售额|营业额|收入|支出|开支|费用|业绩|订单|流水|库存|\bdata\b|\bdataset\b|\bspreadsheet\b|\bworksheet\b|\bsales\b|\brevenue\b|\bexpenses?\b|\bfigures\b|\bdaten\b|\btabelle\b|\bumsatz\w*|\bumsätze\b|\bverkaufs\w*|\bausgaben\b|\bzahlen\b)`;

const drawn = (q: string) => new RegExp(CHART, "iu").test(q.replace(/(?:流程|组织|架构|结构|思维导|甘特)图表?|\b(?:flow|org|organi[sz]ation|gantt)[ -]?charts?\b|\b(?:fluss|ablauf|organisations)diagramm\w*/giu, " "));
export const mentionsChart = (message: string) => drawn(message.normalize("NFKC"));

/** How many figures a sentence gives as data. Years, months, ranks, pages and limits of a filter are not data. */
export function sentenceFigures(message: string) {
  const q = message.normalize("NFKC");
  if (/大于|小于|超过|低于|高于|不足|至少|最多|以上|以下|\b(?:over|above|below|under|more than|less than|at least|at most|über|unter|mindestens|höchstens)\b/iu.test(q) && (q.match(/\d[\d.,]*/g) ?? []).length < 4) return 0;
  return (q.replace(/(?:前|第|top|q|slide|folie)\s*\d+/giu, " ").replace(/\d+\s*(?:年|月|日|号|季度|页|张|幅|种颜色|slides?\b|pages?\b|folien\b|seiten\b)/giu, " ")
    .replace(/\b20[0-3]\d(?:[-/.]\d{1,2}){0,2}\b(?!\s*[€$£¥%元万千个台人件])/gu, " ").match(/\d[\d.,]*/g) ?? []).length;
}
/** "Draw a comparison of A 90 and B 80": a picture is asked for, and there are figures for it. */
const implied = (q: string) => sentenceFigures(q) >= 2 && !/流程图|组织图|架构图|结构图|导图|地图|平面图|图片|照片|截图/u.test(q) &&
  /(?:比较|对比|直观|可视化)图|画[^，。,.;；\n]{0,8}图(?!片|像|标|书|纸|案)|可视化|\bvisuali[sz]e\b|\bvisualisier\w*/iu.test(q);
/** The figures may be for something else, so an answer without a chart is left to the ordinary chat. */
export const onlyImpliesChart = (message: string) => { const q = message.normalize("NFKC"); return !drawn(q) && implied(q); };
/** A chart that only shows what one looks like. */
export const asksForExample = (message: string) => /演示(?!文稿|文档)|示范|示例|样例|范例|举个?例|例子|虚构|随便|\b(?:demo|sample|example|dummy|beispiel\w*|muster)\b/iu.test(message.normalize("NFKC"));

/** A request to calculate with a table or to draw a chart from figures. */
/** "Make the chart a line chart" names no new data: it changes a chart that is already there. */
export const restylesChart = (question: string) => question.length <= 120 && !question.includes("\n") && mentionsChart(question) && sentenceFigures(question) === 0
  && /改|换|变成|\b(?:change|turn|switch|instead)\b|\bmake (?:it|the chart|this)\b|\b(?:änder\w*|wandle|statt)\b/iu.test(question);

export function classifyAnalysisIntent(message: string): AnalysisIntent | null {
  const q = message.normalize("NFKC").trim();
  const chart = drawn(q) || implied(q);
  const analyse = /(?:分析|统计|对比分析|数据透视)(?!师|学|报告的)|\b(?:analy[sz]e|analysis of|evaluate|break down)\b|\b(?:analysier\w*|auswert\w*|werte)\b/iu.test(q);
  if (!chart && !(analyse && new RegExp(DATA, "iu").test(q))) return null;
  if (/^(?:你|您|aiask)?.{0,6}(?:能|可以|会|支持).{0,8}(?:画|做|生成|制作|分析).{0,12}(?:吗|么)\s*[?？]*$/iu.test(q) && !/这|把|我的|按|\d/.test(q) ||
    /^(?:can|could|does|do) (?:you|aiask) (?:also )?(?:draw|make|create|analy[sz]e|support) [\w ,]{0,40}\?*$/i.test(q) && !/\b(?:this|these|my|the)\b|\d/i.test(q) ||
    /^kann(?:st du| aiask) (?:auch )?[\wäöü ,]{0,40}(?:erstellen|zeichnen|machen|analysieren|auswerten)\s*\?*$/i.test(q) && !/\b(?:diese\w*|meine\w*)\b/i.test(q)) return "capability";
  if (/提醒|待办|日程|日历|\bremind|\bto-?do\b|\bcalendar\b|\berinner|\bkalender/iu.test(q)) return null;
  if (/如何|怎么(?!样变)|怎样|为什么|是什么|什么是|有什么区别|^(?:how (?:do|can|to|does)|what is|what are|why|which chart|wie (?:kann|erstell|mach)|was ist|warum)\b/iu.test(q)) return null;
  // "Turn slide 3 into a chart" changes the presentation of this conversation.
  if (/第\s*[\d一二三四五六七八九十]+\s*[页张]|\b(?:slide|folie)\s*\d/iu.test(q)) return null;
  // "Add a chart to the document" changes the document of this conversation.
  if (/(?:在|往|给)(?:这(?:份|个|篇))?(?:文档|报告|正文)(?:里|中|内|后面|最后|末尾)?[^，。,]{0,4}(?:加|插|放|补|画)|(?:放|加|插)(?:进|入|到)(?:这(?:份|个|篇))?(?:文档|报告|正文)|\b(?:in|into|to) (?:the|this) (?:document|report)\b|\b(?:in|ins|im) (?:(?:das|dem|den|dieses|diesem) )?(?:dokument|bericht)\b/iu.test(q)) return null;
  // A chart inside another kind of file is handled, or declined, there.
  if (/(?:成|为|到|用|在)\s*(?:一份|一个|个)?\s*(?:excel|xlsx)|\b(?:in|to|into|as|als)\s+(?:an?\s+|eine?[nmr]?\s+)?(?:excel|xlsx|spreadsheet)\b/iu.test(q)) return null;
  if (chart) return /演示(?!文稿|文档)|示范|示例|样例|举个?例|画|绘|做|生成|制作|创建|用|换|改|变|展示|显示|看|转|来|要|加|分析|统计|呈现|比较|对比|\b(?:draw|make|create|show|plot|as|with|into|to|a|need|want|use|change|turn|compare|analy[sz]e|generate|mach\w*|erstell\w*|zeig\w*|zeichne\w*|als|mit|ein\w*|vergleich\w*|stell\w*)\b/iu.test(q) || q.length <= 12 ? "analyse" : null;
  return "analyse";
}
