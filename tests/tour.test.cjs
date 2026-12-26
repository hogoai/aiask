const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const loader = require.extensions[".ts"];
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
after(() => { if (loader) require.extensions[".ts"] = loader; else delete require.extensions[".ts"]; });
const tour = require("../src/app/tour/tour-data.ts");
const { tourContent } = require("../src/app/tour/tour-content.ts");
const LANGUAGES = ["en", "de", "zh"];
const { isSlideDeck } = require("../src/lib/documents/slides-contracts.ts");
const { isChart } = require("../src/lib/analysis/chart-contracts.ts");
const read = file => readFileSync(path.join(__dirname, "..", file), "utf8");

test("the examples for visitors are valid and their figures add up", () => {
  for (const language of LANGUAGES) {
    const { sales, deck, examples } = tourContent(language);
    assert.ok(isSlideDeck(deck), language);
    assert.equal(deck.language, language);
    assert.ok(isChart(sales), language);
    const values = sales.series[0].values;
    const total = values.reduce((sum, value) => sum + value, 0);
    assert.equal(total, 56200);
    assert.equal(total / values.length, 14050);
    assert.equal((Math.max(...values) / total * 100).toFixed(1), "28.1");
    // German writes 56.200 and 28,1.
    const written = text => language === "de" ? text.replace(/[.,]/g, sign => sign === "." ? "," : ".") : text;
    const figures = deck.slides.find(slide => slide.layout === "stats").stats.map(stat => written(stat.value).replace(/\s/g, ""));
    assert.deepEqual(figures, ["56,200€", "14,050€", "28.1%"]);
    const answer = written(examples.find(item => item.id === "chart").answer);
    for (const figure of ["15,800", "56,200", "28.1"]) assert.ok(answer.includes(figure), language + figure);
  }
});

test("the examples have the same parts in every language", () => {
  const shape = language => {
    const content = tourContent(language);
    return { tasks: Object.keys(content.tasks), events: Object.keys(content.events), notes: content.notes.map(item => item.day), files: content.files.map(item => [item.day, item.made]),
      examples: content.examples.map(item => item.id), plan: content.dayPlan.map(([time]) => time), slides: content.deck.slides.map(slide => slide.layout) };
  };
  assert.deepEqual(shape("en").tasks, tour.TASKS.map(item => item.id));
  assert.deepEqual(shape("en").events, tour.EVENTS.map(item => item.id));
  for (const language of LANGUAGES) assert.deepEqual(shape(language), shape("en"), language);
});

test("example months start on Monday and dates follow the visitor's day", () => {
  const days = tour.monthDays(2026, 11);
  assert.equal(days.length % 7, 0);
  assert.equal(days[0].key, "2026-11-30");
  assert.equal(days.filter(day => day.inside).length, 31);
  assert.equal(tour.dayFrom("2026-12-31", 1), "2027-01-01");
  assert.equal(tour.dayFrom("2027-03-01", -1), "2027-02-28");
});

test("only known views open and each has its own address", () => {
  assert.equal(tour.isTourView("admin"), false);
  assert.equal(tour.isTourView(["home"]), false);
  assert.equal(new Set(tour.TOUR_VIEWS.map(tour.tourUrl)).size, 6);
});

test("the tour is public, never touches an account, and the private pages stay private", () => {
  const code = read("src/app/tour/TourExperience.tsx") + read("src/app/tour/tour-data.ts") + read("src/app/tour/tour-content.ts") + read("src/app/tour/page.tsx");
  assert.doesNotMatch(code, /fetch\(|supabase|localStorage|sessionStorage/);
  const proxy = read("src/proxy.ts");
  assert.doesNotMatch(proxy, /tour/);
  assert.match(proxy, /matcher: \["\/settings", "\/admin", "\/home", "\/workspace\/:path\*", "\/"\]/);
});

test("the visitor menu has no separate AI Partner entry and leads to the examples", () => {
  const menu = read("src/app/SiteNavigation.tsx");
  assert.doesNotMatch(menu + read("src/app/LandingPage.tsx").split("<footer")[1], /"\/partners"/);
  assert.match(menu, /visitor \? tourUrl\(view\) : home/);
  const words = JSON.parse(read("messages/en.json")).simple;
  for (const [, label] of menu.matchAll(/label: "(\w+)"/g)) assert.ok(words[label], label);
});

test("the app uses one name each for notes and files", () => {
  const { readdirSync } = require("node:fs");
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
  const files = [...walk(path.join(__dirname, "../src")), path.join(__dirname, "../messages/en.json")].filter(file => /\.(tsx?|json)$/.test(file));
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /Notes (&|&amp;) Ideas|Letters (&|&amp;) (<em>)?Documents/i, file);
});

test("every way to the AI opens the one chat on Home", () => {
  const read = name => readFileSync(path.join(__dirname, "..", name), "utf8");
  for (const name of ["src/app/page.tsx", "src/app/workspace/page.tsx", "src/app/workspace/ProactiveInsights.tsx"]) assert.doesNotMatch(read(name), /["`]\/partners[?"`]/, name);
  assert.equal(read("src/app/page.tsx").match(/\/home\?ideaId=/g).length, 2, "the note list and the note details");
  // Notes has one way to the AI: Home. No second chat and no second kind of analysis.
  const planner = read("src/app/page.tsx");
  assert.doesNotMatch(planner, /NotesAIChat|notes\.organize|notes\.daily/);
  assert.match(planner, /href="\/home\?ask=notes"/);
  assert.match(read("src/app/home/Home.tsx"), /get\("ask"\) !== "notes"/);
  assert.match(read("src/app/workspace/page.tsx"), /\/home\?conversationId=/);
  assert.match(read("src/app/partners/page.tsx"), /redirect\("\/home"\)/);
  assert.match(read("src/app/home/Home.tsx"), /get\("ideaId"\)/);
});
