const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const loader = require.extensions[".ts"];
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
after(() => { if (loader) require.extensions[".ts"] = loader; else delete require.extensions[".ts"]; });
const tour = require("../src/app/tour/tour-data.ts");
const { isSlideDeck } = require("../src/lib/documents/slides-contracts.ts");
const { isChart } = require("../src/lib/analysis/chart-contracts.ts");
const read = file => readFileSync(path.join(__dirname, "..", file), "utf8");

test("the examples for visitors are valid and their figures add up", () => {
  assert.ok(isSlideDeck(tour.DECK));
  assert.ok(isChart(tour.SALES));
  const values = tour.SALES.series[0].values;
  const total = values.reduce((sum, value) => sum + value, 0);
  assert.equal(total, 56200);
  assert.equal(total / values.length, 14050);
  assert.equal((Math.max(...values) / total * 100).toFixed(1), "28.1");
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
  const code = read("src/app/tour/TourExperience.tsx") + read("src/app/tour/tour-data.ts") + read("src/app/tour/page.tsx");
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
  assert.match(read("src/app/page.tsx"), /\/home\?ideaId=/);
  assert.match(read("src/app/workspace/page.tsx"), /\/home\?conversationId=/);
  assert.match(read("src/app/partners/page.tsx"), /redirect\("\/home"\)/);
  assert.match(read("src/app/home/Home.tsx"), /get\("ideaId"\)/);
});
