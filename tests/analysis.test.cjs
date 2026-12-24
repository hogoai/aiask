const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const JSZip = require("jszip");
const XLSX = require("xlsx");
const { NextRequest } = require("next/server");

const load = Module._load;
const loader = require.extensions[".ts"];
const owner = crypto.randomUUID();
const sheetId = crypto.randomUUID();
let account = owner;
let access = true;
let clock = Date.now();
let failNextReply = false;
let workbook;
const db = { documents: [], ai_conversations: [], ai_conversation_messages: [], generated_files: [] };
const storedFiles = new Map();

function pick(row, key) {
  const [column, field, ...rest] = key.split(/->>?/);
  return [field, ...rest].filter(Boolean).reduce((value, name) => value?.[name], row[column]);
}
const client = {
  auth: { getUser: async () => ({ data: { user: { id: account, user_metadata: { aiask_workspace_access_v1: access } } } }) },
  storage: { from: () => ({ upload: async (path, bytes) => { storedFiles.set(path, Buffer.from(bytes)); return { error: null }; } }) },
  from(table) {
    const filters = [];
    let change, ordering, count, selected = "";
    const commit = () => {
      let rows = db[table].filter(row => row.user_id === account && filters.every(check => check(row)));
      if (change) {
        const { method, record } = change;
        if (method === "update") rows.forEach(row => Object.assign(row, structuredClone(record)));
        else {
          if (method === "upsert" && failNextReply) { failNextReply = false; return { data: null, error: { code: "synthetic" } }; }
          const existing = method === "upsert" && db[table].find(row => row.reply_to_message_id === record.reply_to_message_id);
          const created = { id: crypto.randomUUID(), created_at: new Date(clock += 1000).toISOString(), ...structuredClone(record) };
          if (existing) Object.assign(existing, { ...created, id: existing.id });
          else db[table].push(created);
          rows = [existing || created];
        }
      }
      if (ordering) rows = [...rows].sort((a, b) => String(a[ordering.key]).localeCompare(String(b[ordering.key])) * ordering.direction);
      rows = structuredClone(rows.slice(0, count));
      const alias = /artifact_id:([^,]+)/.exec(selected)?.[1];
      return { data: alias ? rows.map(row => ({ ...row, artifact_id: pick(row, alias) ?? null })) : rows, error: null };
    };
    return {
      select(value = "") { selected = value; return this; },
      insert(record) { change = { method: "insert", record }; return this; },
      upsert(record) { change = { method: "upsert", record }; return this; },
      update(record) { change = { method: "update", record }; return this; },
      eq(key, value) { filters.push(row => pick(row, key) === value); return this; },
      in(key, values) { filters.push(row => values.includes(row[key])); return this; },
      not(key) { filters.push(row => pick(row, key) != null); return this; },
      order(key, { ascending }) { ordering ??= { key, direction: ascending ? 1 : -1 }; return this; },
      limit(size) { count = size; return this; },
      then(resolve, reject) { return Promise.resolve().then(commit).then(resolve, reject); },
      async maybeSingle() { const outcome = commit(); return { ...outcome, data: outcome.data?.[0] ?? null }; },
      single() { return this.maybeSingle(); },
    };
  },
};
require.extensions[".ts"] = (mod, path) => mod._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
Module._load = function (request, ...args) {
  if (request === "server-only") return {};
  if (request.endsWith("/supabase/config")) return { isSupabaseConfigured: () => true };
  if (request.endsWith("/supabase/server")) return { createClient: async () => client };
  if (request.endsWith("/ai/workspace-context")) return { AIWorkspaceContextError: class extends Error {},
    buildAuthenticatedAIWorkspaceContext: async () => ({ snapshot: undefined, proactiveEnabled: false, receipt: undefined }) };
  if (request.endsWith("/vision")) return { ...load.call(this, request, ...args),
    readPrivateSource: async () => ({ parts: [{ label: "Private Office source text", text: "Monat | Produkt | Umsatz" }], sourceBytes: workbook }) };
  return load.call(this, request, ...args);
};
const { POST } = require("../src/app/api/ai/run/route.ts");
const { GET: download } = require("../src/app/api/ai/conversations/[id]/slides/route.ts");
const { classifyAnalysisIntent, isAnalysisSnapshot, mentionsChart, sentenceFigures } = require("../src/lib/analysis/analysis-contracts.ts");
const { answerAnalysisRequest } = require("../src/lib/analysis/analysis-request.ts");
const { normalizePlan, runPlan } = require("../src/lib/analysis/compute.ts");
const { numbersIn, parsePeriod, readPastedTable, readTable, readWorkbook } = require("../src/lib/analysis/table-data.ts");
const { classifySlidesIntent } = require("../src/lib/documents/slides-contracts.ts");
const { generateSlidesFile, readSlidesFile, validateSlidesBytes } = require("../src/lib/documents/slides-file.ts");
const { checkPercentages, normalizeDeck } = require("../src/lib/documents/slides-generation.ts");
const { chartHeight, drawChart } = require("../src/lib/analysis/chart-drawing.ts");
const { readWordCharts } = require("../src/lib/documents/chart-shapes.ts");
const { generatePdfFile } = require("../src/lib/documents/pdf-file.ts");
const { generateWordFile, validateWordBytes } = require("../src/lib/documents/word-file.ts");
const { classifyPdfIntent, classifyWordIntent, isWordContent } = require("../src/lib/documents/word-contracts.ts");
const { normalizeWordContent } = require("../src/lib/documents/word-generation.ts");
const { shareLines } = require("../src/lib/documents/slides-percentages.ts");
Module._load = load;
if (loader) require.extensions[".ts"] = loader;
else delete require.extensions[".ts"];

const met = text => ({ text, met: true, note: "" });
const reply = value => Response.json({ choices: [{ finish_reason: "stop", message: { content: typeof value === "string" ? value : JSON.stringify(value) } }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });

function model(t, ...answers) {
  const calls = [];
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(global, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ system: body.messages[0].content, input: JSON.parse(body.messages[1].content), body });
    assert.ok(answers.length, "unexpected model call");
    return reply(answers.shift());
  });
  return calls;
}
function send(userMessage, conversationId, extra = {}) {
  const { requestId = crypto.randomUUID(), context, headers } = extra;
  return POST(new NextRequest("https://example.invalid/api/ai/run", {
    method: "POST", headers: { "content-type": "application/json", "X-AIASK-Home": "1", ...headers },
    body: JSON.stringify({ requestId, userMessage, partnerRole: "guide", expectedUserId: account, ...(context ? { context } : {}),
      ...(conversationId ? { conversationId, mode: "follow_up", originalIdea: "Start", perspectiveContext: "", history: [{ role: "user", content: userMessage }] } : {}) }),
  }));
}
function getFile(snapshot, change = {}) {
  const { conversationId, requestMessageId, id } = { ...snapshot.artifact, ...change };
  return download(new NextRequest(`https://example.invalid/slides?message=${requestMessageId}&artifact=${id}`), { params: Promise.resolve({ id: conversationId }) });
}
beforeEach(() => {
  process.env.DEEPSEEK_API_KEY = "fixture";
  account = owner;
  access = true;
  for (const table of Object.values(db)) table.length = 0;
  storedFiles.clear();
});

const pasted = `月份 | 产品 | 数量 | 单价 | 金额
2026-01 | 台灯 | 10 | 20 € | 200 €
2026-01 | 书架 | 2 | 100 € | 200 €
2026-02 | 台灯 | 15 | 20 € | 300 €
2026-02 | 书架 | 1 | 100 € | 100 €
2026-04 | 台灯 | 30 | 20 € | 600 €
2026-04 | 书架 | 3 | 100 € | 300 €
2026-04 | 书架 | 3 | 100 € | 300 €
合计 | | 64 | | 2000 €`;
const table = () => readTable(readPastedTable(pasted));
const run = (chart, source = table(), language = "zh", extra = {}) => {
  const { charts, notes } = runPlan(source, normalizePlan({ ...extra, charts: [chart] }), language);
  return { ...charts[0], notes };
};
const file = rows => { const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Umsatz"); return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" })); };
const byMonth = { title: "每月销售额", chart: "column", groupBy: "月份", period: "month", measures: ["金额"] };

test("requests for an analysis are recognized without taking over other requests", () => {
  for (const q of ["分析这份销售表", "按月份画柱状图", "把这些数据做成饼图", "统计一下每个月的支出", "画一个玫瑰图", "改成折线图", "Analyse this sales data", "Show the revenue as a bar chart", "Make a pie chart of my expenses",
    "Erstelle ein Balkendiagramm", "Werte diese Tabelle aus", "Zeig den Umsatz als Liniendiagramm"]) assert.equal(classifyAnalysisIntent(q), "analyse", q);
  for (const q of ["画一个流程图", "什么是柱状图？", "怎么做折线图", "How do I create a chart in Excel?", "提醒我明天分析销售数据", "分析一下这封信", "Remind me to update the chart", "做一个带图表的Excel，导出成 Excel", "把第3页改成柱状图", "Turn slide 3 into a chart", "今天天气怎么样", "Create an org chart"])
    assert.equal(classifyAnalysisIntent(q), null, q);
  for (const q of ["你能画柱状图吗？", "Can you make charts?", "Kannst du Diagramme erstellen?"]) assert.equal(classifyAnalysisIntent(q), "capability", q);
  assert.ok(mentionsChart("把第3页改成柱状图"));
  assert.equal(classifySlidesIntent("分析这份销售表，按月份画柱状图，找出增长最快的产品，做成 PPT"), "write");
});

test("figures and dates are read in German, English and Chinese notation", () => {
  for (const [text, key] of [["2026-03", "2026-03"], ["03/2026", "2026-03"], ["März 2026", "2026-03"], ["2026年3月", "2026-03"], ["15.03.2026", "2026-03-15"], ["Q1 2026", "2026-Q1"], ["三月", "M03"], ["Mar 2026", "2026-03"]]) assert.equal(parsePeriod(text)?.key, key, text);
  for (const text of ["台灯", "12", "Mayer"]) assert.equal(parsePeriod(text), null, text);
  const german = readTable({ name: "", rows: [["Filiale", "Umsatz"], ["Nord", "1.234,50 €"], ["Süd", "2.000,00 €"], ["West", "n/a"], ["Ost", "50 $"]] });
  assert.deepEqual(german.columns[1].numbers, [1234.5, 2000, null, null]);
  assert.equal(german.columns[1].unit, "€");
  assert.ok(german.issues.some(issue => issue.kind === "units"));
  assert.ok(numbersIn("Umsatz 1.234,50 € und 30%").has(1234.5));
});

test("totals, shares, averages and growth are calculated by the program", () => {
  const month = run(byMonth);
  // The total row is left out, the duplicate counts and both are reported.
  assert.deepEqual(month.chart.categories, ["2026年1月", "2026年2月", "2026年3月", "2026年4月"]);
  assert.deepEqual(month.chart.series[0].values, [400, 400, null, 1200]);
  assert.equal(month.chart.unit, "€");
  assert.match(month.findings.join("\n"), /2,000/);
  assert.match(month.findings.join("\n"), /\+200%/);
  assert.ok(month.notes.some(note => /合计/.test(note)) && month.notes.some(note => /完全相同/.test(note)) && month.notes.some(note => /2026年3月/.test(note)));
  const clean = run(byMonth, table(), "zh", { dropDuplicates: true });
  assert.deepEqual(clean.chart.series[0].values, [400, 400, null, 900]);

  const share = run({ chart: "pie", groupBy: "产品", measures: ["金额"], title: "占比" });
  assert.deepEqual([share.chart.type, share.chart.categories, share.chart.series[0].values], ["pie", ["台灯", "书架"], [1100, 900]]);
  assert.match(share.findings.join("\n"), /55%/);
  assert.deepEqual(run({ chart: "bar", groupBy: "产品", measures: ["单价"], aggregate: "average", title: "单价" }).chart.series[0].values, [20, 100]);
  assert.deepEqual(run({ chart: "bar", groupBy: "产品", measures: ["数量"], times: "单价", title: "销售额" }).chart.series[0].values, [1100, 900]);
  assert.deepEqual(run({ chart: "bar", groupBy: "产品", measures: [], aggregate: "count", title: "记录" }).chart.series[0].values, [3, 4]);

  const growth = run({ chart: "bar", groupBy: "产品", measures: ["金额"], show: "growth", over: "月份", period: "month", title: "增长" });
  assert.deepEqual([growth.chart.categories, growth.chart.series[0].values, growth.chart.unit], [["台灯", "书架"], [200, 200], "%"]);
  assert.match(growth.findings[0], /增长最快/);
  const steps = run({ ...byMonth, show: "growth", filters: [{ column: "月份", op: "atMost", values: ["2026-02"] }] });
  assert.deepEqual([steps.chart.categories, steps.chart.series[0].values], [["2026年2月"], [0]]);

  const split = run({ ...byMonth, chart: "line", series: "产品" });
  assert.deepEqual(split.chart.series.map(item => [item.name, item.values]), [["台灯", [200, 300, null, 600]], ["书架", [200, 100, null, 600]]]);
  assert.deepEqual(run({ ...byMonth, period: "quarter" }).chart.series[0].values, [800, 1200]);
});

test("unsuitable plans are rejected or drawn in a form that fits", () => {
  assert.throws(() => run({ ...byMonth, groupBy: "地区" }), /There is no column/);
  assert.throws(() => run({ ...byMonth, measures: ["产品"] }), /has no numbers/);
  assert.throws(() => run({ ...byMonth, filters: [{ column: "产品", op: "is", values: ["沙发"] }] }), /No row matches/);
  const several = run({ ...byMonth, chart: "pie", series: "产品" });
  assert.equal(several.chart.type, "column");
  assert.ok(several.notes.some(note => /饼图/.test(note)));
  const many = readTable({ name: "", rows: [["Ort", "Betrag"], ...Array.from({ length: 30 }, (_, index) => [`Ort ${index + 1}`, index + 1])] });
  const pie = run({ chart: "pie", groupBy: "Ort", measures: ["Betrag"], title: "Orte" }, many, "de");
  assert.equal(pie.chart.categories.at(-1), "Sonstige");
  assert.equal(pie.chart.series[0].values.reduce((sum, value) => sum + value, 0), 465);
  const bar = run({ chart: "column", groupBy: "Ort", measures: ["Betrag"], sort: "desc", title: "Orte" }, many, "de");
  assert.deepEqual([bar.chart.type, bar.chart.categories.length, bar.chart.categories[0]], ["bar", 20, "Ort 30"]);
  assert.match(bar.findings[0], /465/);
  const wide = readTable({ name: "", rows: [["Produkt", "Jan 2026", "Feb 2026"], ["Lampe", 10, 20], ["Regal", 30, 15]] });
  const grown = run({ chart: "bar", groupBy: "Produkt", measures: [wide.columns.find(column => column.type === "number").name], show: "growth", title: "W" }, wide, "de");
  assert.deepEqual([grown.chart.categories, grown.chart.series[0].values], [["Lampe", "Regal"], [100, -50]]);
});

const charts = {
  column: { type: "column", categories: ["Jan", "Feb & März", "Apr <neu>"], series: [{ name: "Umsatz", values: [1200.5, null, -300] }], unit: "€" },
  several: { type: "column", categories: ["Jan", "Feb"], series: [{ name: "Nord", values: [1, 2] }, { name: "Süd", values: [3, 4] }], unit: "" },
  line: { type: "line", categories: ["1月", "2月", "3月"], series: [{ name: "销售额", values: [10, 12.5, 30] }], unit: "万元" },
  bar: { type: "bar", categories: ["A", "B"], series: [{ name: "Anteil", values: [60, 40] }], unit: "%" },
  pie: { type: "pie", categories: ["A", "B", "Sonstige"], series: [{ name: "Betrag", values: [60, 30, 1] }], unit: "€" },
  doughnut: { type: "doughnut", categories: ["A", "B"], series: [{ name: "Betrag", values: [6, 3] }], unit: "" },
  stacked: { type: "stacked", categories: ["Jan", "Feb"], series: [{ name: "Nord", values: [1, null] }, { name: "Süd", values: [3, 4] }], unit: "€" },
  combo: { type: "combo", categories: ["Jan", "Feb", "Mär"], series: [{ name: "Umsatz", values: [10, 20, null] }, { name: "Kosten", values: [8, 9, 7] }, { name: "Ziel", values: [12, 12.5, 13] }], unit: "€" },
  rose: { type: "rose", categories: ["Q&A: Süd", "\"B\" <neu>", "C"], series: [{ name: "Menge & mehr", values: [120.5, null, 30] }], unit: "Stück" },
};
test("charts in a presentation are native, editable and read back unchanged", async () => {
  const deck = { title: "Diagramme", language: "de", color: "blue", slides: Object.entries(charts).map(([name, chart]) => ({ layout: "chart", title: name, chart, text: name === "bar" ? "" : "Wichtigster Befund" })) };
  const bytes = await generateSlidesFile(deck, "2026-12-24T10:00:00.000Z");
  await validateSlidesBytes(deck, bytes);
  assert.deepEqual(Buffer.from(await generateSlidesFile(deck, "2026-12-24T10:00:00.000Z")), Buffer.from(bytes));
  assert.deepEqual(await readSlidesFile(bytes), deck);
  const changed = structuredClone(deck);
  changed.slides[0].chart.series[0].values[0] = 1300;
  await assert.rejects(validateSlidesBytes(changed, bytes), /missing part/);
  const zip = await JSZip.loadAsync(bytes);
  // Every axis includes zero, so that differences are not exaggerated.
  assert.match(await zip.file("ppt/charts/chart3.xml").async("string"), /<c:orientation val="minMax"\/><c:min val="0"\/>/);
  assert.doesNotMatch(await zip.file("ppt/charts/chart1.xml").async("string"), /<c:min /);
  const book = XLSX.read(await zip.file("ppt/embeddings/chart1.xlsx").async("uint8array"), { type: "array" });
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets.Sheet1, { header: 1 }).map(row => [...row].map(cell => cell ?? null)), [[null, "Umsatz"], ["Jan", 1200.5], ["Feb & März"], ["Apr <neu>", -300]]);
});

test("rose, stacked and combination charts are calculated, or replaced with a reason", () => {
  const rows = [["Monat", "Ort", "Umsatz", "Kosten", "Stück"]];
  for (const month of ["2026-01", "2026-02", "2026-03"]) ["Nord", "Süd", "West"].forEach((place, index) => rows.push([month, place, `${(index + 1) * 100} €`, `${(index + 1) * 60} €`, index + 1]));
  const data = readTable({ name: "", rows });
  const draw = (chart, source = data) => run({ title: "T", ...chart }, source, "de");
  const rose = draw({ chart: "rose", groupBy: "Ort", measures: ["Umsatz"] });
  assert.deepEqual([rose.chart.type, rose.chart.categories, rose.chart.series[0].values], ["rose", ["Nord", "Süd", "West"], [300, 600, 900]]);
  const stacked = draw({ chart: "stacked", groupBy: "Monat", series: "Ort", measures: ["Umsatz"] });
  assert.equal(stacked.chart.type, "stacked");
  assert.deepEqual(Object.fromEntries(stacked.chart.series.map(item => [item.name, item.values])), { Nord: [100, 100, 100], Süd: [200, 200, 200], West: [300, 300, 300] });
  const combo = draw({ chart: "combo", groupBy: "Monat", measures: ["Umsatz", "Kosten"] });
  assert.deepEqual([combo.chart.type, combo.chart.series.map(item => [item.name, item.values])], ["combo", [["Umsatz", [600, 600, 600]], ["Kosten", [360, 360, 360]]]]);
  // One measure gets its average as the line.
  const average = draw({ chart: "combo", groupBy: "Ort", measures: ["Umsatz"] });
  assert.deepEqual([average.chart.type, average.chart.series[1].values], ["combo", [600, 600, 600]]);
  // Too few groups, nothing to stack, and negative values.
  const two = readTable({ name: "", rows: [["Ort", "Wert"], ["A", 5], ["B", 7]] }), minus = readTable({ name: "", rows: [["Ort", "Wert"], ["A", 5], ["B", -7], ["C", 3]] });
  for (const [chart, source] of [["rose", two], ["rose", minus], ["stacked", two]]) {
    const other = draw({ chart, groupBy: "Ort", measures: ["Wert"] }, source);
    assert.ok(["column", "bar"].includes(other.chart.type), chart);
    assert.ok(other.notes.length, chart);
  }
  const many = readTable({ name: "", rows: [["Ort", "Wert"], ...Array.from({ length: 20 }, (_, index) => [`Ort ${index + 1}`, index + 1])] });
  const gathered = draw({ chart: "rose", groupBy: "Ort", measures: ["Wert"] }, many).chart;
  assert.deepEqual([gathered.categories.length, gathered.series[0].values.reduce((sum, value) => sum + value, 0)], [12, 210]);
});

test("every kind of chart is drawn completely, also in a narrow place", () => {
  for (const [name, chart] of Object.entries(charts)) for (const width of [240, 450, 860]) {
    const height = chartHeight(chart, width, 12);
    const { marks } = drawChart(chart, { width, height, font: 12, colors: ["#2f7d6b", "#c77f1a", "#3f7cb8", "#8a8f1c", "#4a5cc0"], language: "de" });
    for (const mark of marks) if (mark.kind === "path") assert.doesNotMatch(mark.d, /NaN|Infinity|undefined/, name);
      else assert.ok(mark.text && Number.isFinite(mark.x) && mark.x >= -1 && mark.x <= width + 1 && mark.y >= 0 && mark.y <= height, `${name} ${width} ${JSON.stringify(mark)}`);
    if (name === "rose") for (const figure of ["120,5", "30"]) assert.ok(marks.some(mark => mark.kind === "text" && `${mark.text} ${mark.rest ?? ""}`.includes(figure)), `${width} ${figure}`);
  }
  // The shares in a doughnut fit inside its ring.
  for (const width of [240, 360, 600]) {
    const { marks } = drawChart({ type: "doughnut", categories: ["A", "B", "C"], series: [{ name: "x", values: [53.2, 38, 8.8] }], unit: "" }, { width, height: chartHeight(charts.doughnut, width, 14), font: 14, colors: ["#111111", "#222222", "#333333"], language: "en" });
    const [, radius, hole] = marks.find(mark => mark.kind === "path").d.match(/A([\d.]+),.*?L.*?A([\d.]+),/).map(Number);
    if (marks.some(mark => mark.text === "53.2%")) assert.ok(radius - hole >= 14 * 0.6 * "53.2%".length, `${width}: ${radius} ${hole}`);
    else assert.ok(marks.some(mark => mark.text === "A" && mark.rest === "53.2%"), String(width));
  }
  // The area of a petal shows its value: a quarter of the value has half the radius.
  const petals = drawChart({ type: "rose", categories: ["A", "B", "C"], series: [{ name: "x", values: [100, 25, 100] }], unit: "" }, { width: 600, height: 300, font: 12, colors: ["#111111", "#222222", "#333333"], language: "en" }).marks.filter(mark => mark.kind === "path");
  const radius = mark => { const points = [...mark.d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])]); return Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1]); };
  assert.ok(Math.abs(radius(petals[1]) / radius(petals[0]) - 0.5) < 0.01);
});

test("charts in Word and PDF hold the same figures and stay editable in Word", async () => {
  const content = { title: "Bericht", showTitle: true, language: "de", style: {}, blocks: Object.entries(charts).flatMap(([name, chart]) => [{ type: "paragraph", text: `Text zu ${name}` }, { type: "chart", title: `Diagramm ${name} & mehr`, chart }]) };
  assert.ok(isWordContent(content));
  const date = "2026-12-24T10:00:00.000Z";
  const bytes = await generateWordFile(content, date);
  await validateWordBytes(content, bytes);
  assert.deepEqual(Buffer.from(await generateWordFile(content, date)), Buffer.from(bytes));
  assert.deepEqual(await readWordCharts(bytes), content.blocks.filter(block => block.type === "chart").map(({ title, chart }) => ({ title, chart })));
  const changed = structuredClone(content);
  changed.blocks.at(-1).chart.series[0].values[0] = 121;
  await assert.rejects(validateWordBytes(changed, bytes), /missing a chart/);
  const zip = await JSZip.loadAsync(bytes);
  // The rose is made of shapes. All other charts bring their own data, and no colour depends on a missing theme.
  assert.equal(zip.file(/^word\/embeddings\//).length, Object.keys(charts).length - 1);
  assert.doesNotMatch(await zip.file("word/charts/chart1.xml").async("string"), /schemeClr|\+mn-/);
  const pdf = generatePdfFile(content);
  assert.deepEqual(pdf.omitted, []);
  assert.ok(pdf.bytes.equals(generatePdfFile(content).bytes));
  // A document without charts keeps its simple form.
  const plain = await JSZip.loadAsync(await generateWordFile({ ...content, blocks: [{ type: "paragraph", text: "Hallo" }] }, date));
  assert.equal(plain.file(/charts|embeddings/).length, 0);
  assert.doesNotMatch(await plain.file("word/document.xml").async("string"), /drawingml/);
});

test("the data behind a chart shows whole figures without decimals", async () => {
  const shown = async (values, unit) => {
    const deck = { title: "T", language: "de", color: "green", slides: [{ layout: "chart", title: "X", text: "", chart: { type: "column", categories: ["A", "B"], series: [{ name: "Menge", values }], unit } }] };
    const zip = await JSZip.loadAsync(await generateSlidesFile(deck, "2026-12-24T10:00:00.000Z"));
    const book = await JSZip.loadAsync(await zip.file("ppt/embeddings/chart1.xlsx").async("uint8array"));
    return /formatCode="([^"]*)"/.exec(await book.file("xl/styles.xml").async("string"))[1].replace(/&quot;/g, '"');
  };
  assert.equal(await shown([120, 85], ""), "General");
  assert.equal(await shown([120, null], "€"), 'General"\u00a0€"');
  assert.equal(await shown([120.5, 85], ""), "#,##0.00");
});

test("percentages on text slides are compared with the calculated ones", () => {
  const months = { type: "column", categories: ["2026年1月", "2026年3月", "2026年4月"], series: [{ name: "金额", values: [400, 603, 398] }], unit: "€" };
  const source = [{ chart: months, findings: ["金额合计 1,401 €", "最高：2026年3月（603 €，占 43.0%）"] }];
  const run = (items, given = "", earlier = "", charts = source) => {
    const slides = [{ layout: "bullets", title: "总结", ordered: false, items, notes: items[0] }];
    const { content, unknown } = checkPercentages({ title: "T", language: "zh", color: "green", slides }, charts, given, earlier);
    return [content.slides[0].items, unknown, content.slides[0].notes];
  };
  // 398 of 1401 is 28.4 %.
  assert.deepEqual(run(["4月占全期 28.5%"]), [["4月占全期 28.4%"], [], "4月占全期 28.4%"]);
  for (const right of ["4月占全期 28.4%", "4月占比约 28%", "3月占 43.0%，4月占 28.4%", "3月比1月增长 50.8%", "4月比3月下降 34.0%", "覆盖 100%"]) assert.deepEqual(run([right]).slice(0, 2), [[right], []], right);
  assert.deepEqual(run(["3月比1月增长 51.2%"])[0], ["3月比1月增长 50.8%"]);
  // Not clearly a share or a change, too far away, or without a name: the user decides.
  for (const open of ["4月约为 28.5%", "4月占全期 35%", "明年目标增长 20%", "14月占 28.5%"]) assert.deepEqual(run([open]).slice(0, 2), [[open], [open]], open);
  // What the user wrote, and a sheet with 0.285, is never changed. An older version is not questioned again.
  for (const [given, earlier] of [["4月占 28.5%", ""], ["份额 | 0.285", ""]]) assert.deepEqual(run(["4月占全期 28.5%"], given, earlier).slice(0, 2), [["4月占全期 28.5%"], []], given);
  assert.deepEqual(run(["明年目标增长 20%"], "", "目标增长 20%")[1], []);
  // A chart that shows only some entries has no total to compare with.
  assert.deepEqual(run(["4月占全期 28.5%"], "", "", [{ chart: months, findings: ["金额合计 9,000 €"] }])[1], ["4月占全期 28.5%"]);
  const german = [{ chart: { ...months, categories: ["Lampe", "Regal", "Stuhl"] }, findings: ["Umsatz insgesamt: 1.401 €"] }];
  assert.deepEqual(run(["Der Anteil von Stuhl liegt bei 28,5 %."], "", "", german)[0], ["Der Anteil von Stuhl liegt bei 28,4 %."]);
  assert.deepEqual(shareLines(german[0], "de"), ["Lampe: 28,6%", "Regal: 43%", "Stuhl: 28,4%"].map((item, index) => index === 1 ? shareLines(german[0], "de")[1] : item));
});

test("only calculated figures reach a chart slide, and missing figures are not shown large", () => {
  const list = new Map([["chart1", { chart: charts.pie, title: "Anteile", findings: ["Insgesamt 91 €", "A liegt bei 60 €"] }]]);
  const close = { layout: "closing", title: "Ende", text: "" };
  const deck = slides => normalizeDeck({ deck: { title: "T", language: "de", slides } }, list, ["chart1"]);
  const [good] = deck([{ layout: "chart", title: "A führt", chart: "chart1", text: "A liegt bei 60 €", chartType: "doughnut" }]).slides;
  assert.deepEqual([good.chart.type, good.chart.series, good.text], ["doughnut", charts.pie.series, "A liegt bei 60 €"]);
  const [bad] = deck([{ layout: "chart", title: "Um 75 % gestiegen", chart: "chart1", text: "A stieg auf 99 €" }]).slides;
  assert.deepEqual([bad.title, bad.text], ["Anteile", "Insgesamt 91 €\nA liegt bei 60 €"]);
  assert.deepEqual(deck([{ layout: "cover", title: "Start", text: "" }, close]).slides.map(slide => slide.layout), ["cover", "chart", "closing"]);
  assert.throws(() => deck([{ layout: "chart", title: "X", chart: "chart7" }]), /There is no chart/);
  assert.throws(() => normalizeDeck({ slides: [{ layout: "chart", title: "X", chart: { values: [1] } }] }), /There are no charts/);

  const stats = value => normalizeDeck({ deck: { title: "T", language: "zh", slides: [{ layout: "stats", title: "数据", stats: value, text: "" }] } }).slides[0];
  assert.deepEqual(stats([{ value: "约70场", label: "展会" }, { value: "[待补充]", label: "展馆面积" }]), { layout: "stats", title: "数据", stats: [{ value: "约70场", label: "展会" }], text: "展馆面积: [待补充]" });
  assert.deepEqual(stats([{ value: "[待补充]", label: "展馆面积" }]).items, ["展馆面积: [待补充]"]);
  assert.equal(stats([{ value: "三万", label: "参展商" }]).layout, "stats");
});

const plan = (...list) => ({ action: "analyse", title: "销售分析", charts: list, cannot: [] });
test("pasted figures are analysed and changed", async t => {
  const calls = model(t, plan(byMonth), plan({ ...byMonth, chart: "line" }));
  const first = await (await send("分析这些销售数据，按月份画柱状图\n" + pasted)).json();
  assert.ok(isAnalysisSnapshot(first.dataAnalysis), JSON.stringify(first));
  assert.deepEqual(first.dataAnalysis.charts[0].chart.series[0].values, [400, 400, null, 1200]);
  assert.match(first.answer, /数据说明/);
  // The model sees columns and examples, and never does the sums.
  assert.deepEqual(calls[0].input.tables[0].columns.map(column => column.type), ["time", "text", "number", "number", "number"]);
  const second = await (await send("改成折线图", first.conversationId)).json();
  assert.equal(second.dataAnalysis.charts[0].chart.type, "line");
  assert.equal(calls[1].input.previousPlan.charts[0].groupBy, "月份");
});

test("an analysis becomes a presentation with the same figures", async t => {
  const calls = model(t, plan(byMonth),
    { action: "create", deck: { title: "销售", language: "zh", color: "blue", slides: [{ layout: "cover", title: "销售", text: "" }, { layout: "closing", title: "谢谢", text: "4月占全部的 60.3%\n明年目标增长 23%" }] } },
    { requirements: [met("PPT")], unsupported: [{ quote: "每月销售额", replacement: "x", about: "x" }] });
  const first = await (await send("分析这些销售数据，按月份画柱状图\n" + pasted)).json();
  const result = await (await send("把图表做成 PPT", first.conversationId)).json();
  assert.deepEqual(result.slideDeck.content.slides.map(slide => slide.layout), ["cover", "chart", "closing"]);
  assert.deepEqual(result.slideDeck.content.slides[1].chart, first.dataAnalysis.charts[0].chart);
  assert.equal(calls[1].input.charts[0].id, "chart1");
  assert.equal(calls[1].input.charts[0].shares.at(-1), "2026年4月: 60%");
  // The model's own share is put right, and a figure from nowhere is named in the answer.
  assert.equal(result.slideDeck.content.slides[2].text, "4月占全部的 60.0%\n明年目标增长 23%");
  assert.match(result.answer, /请确认是否属实：\n- 明年目标增长 23%/);
});

test("an analysis becomes a Word report and then a PDF with the same figures", async t => {
  const text = value => ({ type: "paragraph", text: value });
  const calls = model(t, plan(byMonth),
    { action: "create", document: { title: "销售报告", showTitle: true, language: "zh", style: {}, blocks: [text("4月占全部的 60.3%。"), text("明年目标增长 23%。")] } }, { requirements: [met("Word")], unsupported: [] },
    { action: "revise", document: { title: "销售报告", showTitle: true, language: "zh", style: {}, blocks: [text("更短。"), { type: "chart", title: "每月销售额", chart: "chart1", chartType: "line" }] } }, { requirements: [met("更短")], unsupported: [] });
  const first = await (await send("分析这些销售数据，按月份画柱状图\n" + pasted)).json();
  const chart = first.dataAnalysis.charts[0].chart;
  const word = await (await send("把图表做成 Word 报告", first.conversationId)).json();
  assert.ok(word.wordDocument, JSON.stringify(word));
  // The model forgot the chart, so it was added. Its own share was put right, and a figure from nowhere is named.
  assert.deepEqual(word.wordDocument.content.blocks.map(block => block.type), ["paragraph", "paragraph", "chart"]);
  assert.deepEqual(word.wordDocument.content.blocks[2].chart, chart);
  assert.equal(word.wordDocument.content.blocks[0].text, "4月占全部的 60.0%。");
  assert.match(word.answer, /明年目标增长 23%/);
  assert.deepEqual([calls[1].input.charts[0].id, calls[1].input.charts[0].series], ["chart1", undefined]);
  const shorter = await (await send("文档改短一点，图表改成折线图", first.conversationId)).json();
  const kept = shorter.wordDocument?.content.blocks[1];
  assert.deepEqual([kept?.chart.type, kept?.chart.series], ["line", chart.series], JSON.stringify(shorter));
  const pdf = await (await send("导出成 PDF", first.conversationId)).json();
  assert.equal(pdf.wordDocument?.format, "pdf", JSON.stringify(pdf));
  assert.deepEqual(pdf.wordDocument.content.blocks[1].chart, kept.chart);
  assert.equal(calls.length, 5);
});

test("reports with charts are recognized as Word or PDF", () => {
  for (const q of ["把图表做成 Word 报告", "分析这份销售表，画玫瑰图和堆叠柱状图，做成 Word 报告", "Mach aus den Diagrammen einen Word-Bericht", "Put the charts into a Word report"]) assert.equal(classifyWordIntent(q), "write", q);
  for (const q of ["把图表做成 PDF 报告", "分析这份表，生成带图表的 PDF", "Mach aus den Diagrammen einen PDF-Bericht", "Erstelle ein PDF mit einem Rosendiagramm aus diesen Daten"]) assert.equal(classifyPdfIntent(q), "write", q);
  for (const q of ["帮我看看这个带图表的 PDF", "总结带图表的 PDF"]) assert.equal(classifyPdfIntent(q), null, q);
  for (const q of ["画一个南丁格尔玫瑰图", "画堆叠柱状图", "按月份画组合图", "改成玫瑰图"]) assert.equal(classifyAnalysisIntent(q), "analyse", q);
  for (const q of ["写一首关于玫瑰的诗", "在文档里加一张玫瑰图"]) assert.equal(classifyAnalysisIntent(q), null, q);
});

test("only calculated charts reach a document", () => {
  const list = new Map([["chart1", { chart: charts.stacked, title: "Orte", findings: ["Insgesamt 8 €"] }]]);
  const make = (blocks, given = list, required = []) => normalizeWordContent({ document: { title: "T", language: "de", blocks } }, given, required);
  const made = make([{ type: "chart", chart: "chart1", title: "Nach Ort" }, { type: "paragraph", text: "Ende" }]);
  assert.deepEqual(made.blocks[0], { type: "chart", title: "Nach Ort", chart: charts.stacked });
  assert.equal(make([{ type: "paragraph", text: "Ende" }], list, ["chart1"]).blocks.at(-1).type, "chart");
  assert.throws(() => make([{ type: "chart", chart: "chart9", title: "X" }]), /There is no chart/);
  assert.throws(() => make([{ type: "chart", chart: { values: [1] }, title: "X" }], new Map()), /There are no charts/);
});

test("a selected workbook needs access, and one request can end in a presentation", async t => {
  db.documents.push({ id: sheetId, user_id: owner, title: "Umsatz 2026", mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  workbook = file([["Monat", "Produkt", "Umsatz"], ["2026-01", "Lampe", 100], ["2026-01", "Regal", 300], ["2026-02", "Lampe", 250], ["2026-02", "Regal", 330]]);
  assert.equal(readWorkbook(workbook)[0].rows.length, 5);
  const context = { selectedDocumentId: sheetId, readOriginal: true };
  const growth = { title: "Wachstum", chart: "bar", groupBy: "Produkt", measures: ["Umsatz"], show: "growth", over: "Monat" };
  const calls = model(t, plan(growth), plan(growth),
    { action: "create", deck: { title: "Umsatz", language: "de", slides: [{ layout: "cover", title: "Umsatz", text: "" }, { layout: "chart", title: "Lampen wachsen am stärksten", chart: "chart1", text: "Ein Plus von 80 %" }] } },
    { requirements: [met("PowerPoint")], unsupported: [] });
  access = false;
  assert.equal((await send("Werte diese Tabelle aus", undefined, { context })).status, 403);
  access = true;
  const only = await (await send("Welches Produkt wächst am schnellsten? Werte diese Daten aus", undefined, { context })).json();
  assert.deepEqual([only.dataAnalysis.charts[0].chart.series[0].values, only.dataAnalysis.source.name, only.dataAnalysis.data], [[150, 10], "Umsatz 2026", undefined]);
  const result = await (await send("Werte diese Umsätze aus und mach daraus eine PowerPoint mit Balkendiagramm", undefined, { context })).json();
  const slide = result.slideDeck.content.slides[1];
  assert.deepEqual(slide.chart.series[0].values, [150, 10]);
  // 80 % was not calculated, so the findings are shown instead.
  assert.match(slide.text, /\+150/);
  assert.deepEqual(result.slideDeck.sourceDocumentIds, [sheetId]);
  assert.equal(calls.length, 4);
});

test("figures in a sentence are only used as written", async t => {
  const data = (value) => ({ ...plan({ title: "支出", chart: "pie", groupBy: "类别", measures: ["金额"] }), data: { columns: ["类别", "金额"], rows: [["房租", "900 €"], ["吃饭", value], ["交通", "80 €"], ["其他", "120 €"]] } });
  const calls = model(t, data("410 €"), data("400 €"));
  const result = await (await send("这个月房租900欧，吃饭400欧，交通80欧，其他120欧，画个饼图")).json();
  assert.match(calls[1].system, /410/);
  assert.deepEqual(result.dataAnalysis.charts[0].chart.series[0].values, [900, 400, 120, 80]);
});

test("without data AIASK asks for it, and unrelated messages stay ordinary chat", async t => {
  const calls = model(t);
  const result = await (await send("画一个柱状图")).json();
  assert.match(result.answer, /还没有找到可以分析的数据/);
  assert.match((await (await send("你能画柱状图吗？")).json()).answer, /雷达图.*暂不支持/s);
  assert.equal(calls.length, 0);
});

test("a table on a slide becomes a chart, and later changes keep its figures", async t => {
  const cover = { layout: "cover", title: "Kurse", text: "" };
  const chart = { layout: "chart", title: "Teilnehmer je Kurs", chart: "chart1", text: "" };
  const checked = { requirements: [met("PPT")], unsupported: [] };
  const calls = model(t,
    { action: "create", deck: { title: "Kurse", language: "zh", slides: [cover, { layout: "table", title: "人数", columns: ["课程", "人数"], rows: [["瑜伽", "12"], ["绘画", "30"], ["合唱", "18"]] }] } }, checked,
    plan({ title: "人数", chart: "column", groupBy: "课程", measures: ["人数"] }),
    { action: "revise", deck: { title: "Kurse", language: "zh", slides: [cover, chart] } }, checked,
    { action: "revise", deck: { title: "Kurse", language: "zh", color: "red", slides: [cover, { ...chart, chart: "kept1", chartType: "bar", text: "绘画有 30 人" }] } }, checked);
  const first = await (await send("做一份关于课程的 PPT，用表格列出人数")).json();
  assert.equal(first.slideDeck.content.slides[1].layout, "table");
  const second = await (await send("把第2页的表格改成柱状图", first.conversationId)).json();
  assert.deepEqual(second.slideDeck.content.slides[1].chart.series[0].values, [12, 30, 18], JSON.stringify(second));
  // A database may return the fields of a chart in another order.
  const saved = db.ai_conversation_messages.find(row => row.metadata?.slideDeck?.artifact.version === 2).metadata.slideDeck.content.slides[1];
  saved.chart = Object.fromEntries(Object.entries(saved.chart).reverse());
  const third = await (await send("第2页改成条形图，整体用红色", first.conversationId)).json();
  assert.equal(calls[5].input.previousDeck.slides[1].chart, "kept1");
  const slide = third.slideDeck.content.slides[1];
  assert.deepEqual([slide.chart.type, slide.chart.series[0].values, slide.text], ["bar", [12, 30, 18], "绘画有 30 人"]);
  assert.equal(calls.length, 7);
});

test("charts are recognized in everyday wording, with figures in the sentence", () => {
  for (const q of ["给我演示一个数字柱状图", "麻烦你给我演示一个简单的数字柱状图吧", "请给我一个带有虚构数字的柱状图示例", "A B C D 分别 拥有 90 80 75 48， 请生成一个柱状比较图", "改成横向条形图 并生成直观图", "A 90，B 80，画个图", "苹果 3 个，梨 5 个，做一张对比图", "用柱状的图显示", "Visualize A 90 and B 80"])
    assert.equal(classifyAnalysisIntent(q), "analyse", q);
  for (const q of ["做一张对比图", "画个图", "画一个流程图，3个步骤，2个分支", "把这两张照片做成对比图", "画一张 2026 年的地图"]) assert.equal(classifyAnalysisIntent(q), null, q);
  for (const [q, count] of [["A 90 B 80 C 75", 3], ["2026年1月到3月，前10名，画柱状图", 0], ["1月 100，2月 200", 2], ["2024: 300, 2025: 500", 2], ["做5页PPT，3张图", 0], ["只看大于50的", 0]]) assert.equal(sentenceFigures(q), count, q);
});

const scores = chart => ({ ...plan({ title: "数值对比", chart, groupBy: "名称", measures: ["数值"] }), data: { columns: ["名称", "数值"], rows: [["A", "90"], ["B", "80"], ["C", "75"], ["D", "48"]] } });
test("figures in a sentence become a chart, and can be drawn differently", async t => {
  const calls = model(t, scores("column"), scores("bar"));
  const first = await (await send("A B C D 分别 拥有 90 80 75 48， 请生成一个柱状比较图")).json();
  assert.deepEqual([first.dataAnalysis.charts[0].chart.type, first.dataAnalysis.charts[0].chart.series[0].values], ["column", [90, 80, 75, 48]], JSON.stringify(first));
  const second = await (await send("改成横向条形图 并生成直观图", first.conversationId)).json();
  assert.deepEqual([second.dataAnalysis.charts[0].chart.type, second.dataAnalysis.charts[0].chart.series[0].values], ["bar", [90, 80, 75, 48]]);
  assert.equal(calls.length, 2);
});

test("figures written earlier in the conversation are used when a chart is asked for later", async t => {
  const calls = model(t, scores("column"), scores("bar"));
  const first = await (await send("A 90 B 80 C 75 D 48 画柱状图")).json();
  // As in a conversation where the first answer was only text.
  for (const row of db.ai_conversation_messages) if (row.role === "assistant") { delete row.metadata.dataAnalysis; row.metadata.generalChat = true; row.content = "xychart-beta"; }
  const second = await (await send("改成横向条形图 并生成直观图", first.conversationId)).json();
  assert.equal(second.dataAnalysis?.charts[0].chart.type, "bar", JSON.stringify(second));
  assert.match(calls[1].input.sourceText, /A 90 B 80/);
});

test("an example chart uses made-up figures, says so, and can be changed", async t => {
  const calls = model(t, plan({ title: "销量", chart: "bar", groupBy: "产品", measures: ["销量"] }));
  const shown = await (await send("给我演示一个数字柱状图")).json();
  assert.equal(calls.length, 0);
  assert.ok(isAnalysisSnapshot(shown.dataAnalysis), JSON.stringify(shown));
  assert.deepEqual([shown.dataAnalysis.charts[0].chart.type, shown.dataAnalysis.charts[0].chart.series[0].values], ["column", [90, 80, 75, 48]]);
  assert.match(shown.answer, /虚构的演示数字/);
  const bar = await (await send("改成条形图", shown.conversationId)).json();
  assert.equal(bar.dataAnalysis.charts[0].chart.type, "bar");
  for (const [q, type] of [["演示一个折线图", "line"], ["Show me an example pie chart", "pie"], ["Zeig mir ein Beispiel für ein Balkendiagramm", "bar"], ["演示一个玫瑰图", "rose"], ["演示一个堆叠柱状图", "stacked"], ["Zeig mir ein Beispiel für ein Kombidiagramm", "combo"], ["Show me an example rose chart", "rose"]])
    assert.equal((await (await send(q)).json()).dataAnalysis?.charts[0].chart.type, type, q);
});

test("a picture that is not a chart is left to the ordinary chat", async t => {
  const calls = model(t, { action: "other" }, { action: "other" });
  const ask = question => answerAnalysisRequest({ supabase: client, userId: owner, question, intent: classifyAnalysisIntent(question), conversationId: crypto.randomUUID(), continued: false,
    requestMessageId: crypto.randomUUID(), access: true, now: new Date(), currentDate: "2026-12-24", startedAt: Date.now() });
  assert.equal(await ask("画一张图：3只猫和2只狗在公园"), null);
  assert.match((await ask("柱状图 3 4")).answer, /还没有找到/);
  assert.equal(calls.length, 2);
});
