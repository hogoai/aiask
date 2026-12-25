const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const { readFileSync, readdirSync } = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const loader = require.extensions[".ts"];
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
after(() => { if (loader) require.extensions[".ts"] = loader; else delete require.extensions[".ts"]; });

const { appLocales, pickLocale } = require("../src/i18n/config.ts");
const { phrase } = require("../src/i18n/phrases.ts");
const read = file => readFileSync(path.join(__dirname, "..", file), "utf8");
const leaves = (value, prefix = "") => Object.entries(value).flatMap(([key, item]) =>
  typeof item === "string" ? [[prefix + key, item]] : leaves(item, `${prefix}${key}.`));
const words = Object.fromEntries(appLocales.map(locale => [locale, new Map(leaves(JSON.parse(read(`messages/${locale}.json`))))]));
/** The names of the values and tags inside a text. Plural branches repeat them. */
const inserts = text => [...new Set([...text.matchAll(/\{(\w+)(?=[,}])|<(\w+)>/g)].map(match => match[1] ?? `<${match[2]}>`))].sort();

test("every interface text exists in English, German and Chinese with the same values inside", () => {
  assert.deepEqual([...appLocales], ["en", "de", "zh"]);
  for (const locale of ["de", "zh"]) {
    assert.deepEqual([...words[locale].keys()], [...words.en.keys()], locale);
    for (const [key, text] of words[locale]) {
      assert.ok(text.trim(), `${locale} ${key}`);
      assert.deepEqual(inserts(text), inserts(words.en.get(key)), `${locale} ${key}`);
    }
  }
});

test("German addresses the user with Sie, and Chinese with 你", () => {
  // Prompts are written by the user to the AI, so they use the informal form.
  const prompts = /^(home\.explain|overview\.ask|simple\.(planPrompt|actionPrompt|checkPrompt|help)$)/;
  for (const [key, text] of words.de) if (!prompts.test(key)) assert.doesNotMatch(text, /\b(du|dich|dir|deine?[mnrs]?)\b/i, key);
  // The example letters to a customer use the polite form.
  for (const [key, text] of words.zh) if (!["simple.greet", "simple.hi"].includes(key)) assert.doesNotMatch(text, /您/, key);
});

test("the menu uses the agreed names", () => {
  const names = locale => ["shell.home", "simple.navWorkspace", "simple.calendarTitle", "simple.todosTitle", "simple.inboxTitle", "simple.documentsTitle"].map(key => words[locale].get(key));
  assert.deepEqual(names("de"), ["Start", "Workspace", "Kalender", "To-do", "Notizen", "Dateien"]);
  assert.deepEqual(names("zh"), ["首页", "工作台", "日历", "待办", "笔记", "文件"]);
});

test("the language follows the own choice, then the browser, then English", () => {
  assert.equal(pickLocale("zh", "de-DE,de;q=0.9"), "zh");
  assert.equal(pickLocale(undefined, "de-AT,de;q=0.9,en;q=0.8"), "de");
  assert.equal(pickLocale("xx", "fr-FR, zh-CN;q=0.7, en;q=0.4"), "zh");
  assert.equal(pickLocale(undefined, "en;q=0.4, de;q=0.9"), "de");
  assert.equal(pickLocale(undefined, "de;q=0, fr"), "en");
  assert.equal(pickLocale(undefined, "*"), "en");
  assert.equal(pickLocale(undefined, null), "en");
  assert.match(read("src/i18n/request.ts"), /cookies\(\)[\s\S]*accept-language/);
});

test("the choice is kept in the browser and in the user's own account only", () => {
  const code = read("src/app/LanguageSwitcher.tsx");
  assert.match(code, /document\.cookie = /);
  assert.match(code, /auth\.updateUser\(\{ data: \{ \[localeKey\]: next \} \}\)/);
  assert.match(code, /data\.user\?\.id !== owner/);
  assert.match(read("src/app/ApplicationShell.tsx"), /owner && <AccountLanguage owner=\{owner\}\/>/);
});

test("messages from the server are translated when they are shown", () => {
  const points = "You've used all AI points for this month. New points are added on the 1st. You can see your points in Settings.";
  assert.equal(phrase(points, "en"), points);
  assert.match(phrase(points, "de"), /^Ihre KI-Punkte/);
  assert.match(phrase(points, "zh"), /点数已用完/);
  assert.equal(phrase("This task is overdue (due 2026-12-24). Review the next step.", "zh"), "这项任务已过期（截止 2026年12月24日），请看看下一步。");
  assert.equal(phrase("No Notes records found", "de"), "Notizen: keine Einträge gefunden");
  assert.equal(phrase("Calendar: 3; selection limited", "zh"), "日历：3（只选了一部分）");
  assert.equal(phrase("brief.pdf: Select a file up to 10 MB.", "de"), "brief.pdf: Wählen Sie eine Datei bis 10 MB.");
  assert.equal(phrase("Something new", "zh"), "Something new");
  assert.equal(phrase("constructor", "de"), "constructor");
});

test("a file is explained in the language of the interface", () => {
  const route = read("src/app/api/documents/explain/route.ts");
  assert.match(route, /EXPLAIN\[await getLocale\(\)\]/);
  for (const locale of appLocales) assert.match(route, new RegExp(`^  ${locale}: ".+",$`, "m"));
});

test("the details of an explained file have names in every language", () => {
  const { FIELD_NAMES, fieldName, documentKind, explanationText } = require("../src/i18n/document-fields.ts");
  const groups = read("src/lib/documents/vision.ts").split("const fieldGroups = {")[1].split("};")[0];
  const fields = [...groups.matchAll(/"(\w+)"/g)].map(match => match[1].replace(/[A-Z]/g, letter => " " + letter.toLowerCase()));
  assert.ok(fields.length > 40);
  for (const field of ["document type", ...fields]) assert.ok(Object.hasOwn(FIELD_NAMES, field), field);
  assert.equal(fieldName("deadline", "de"), "Frist");
  assert.equal(fieldName("deadline", "en"), "deadline");
  assert.equal(documentKind("Letter", "zh"), "信件");
  assert.equal(documentKind("Mietbrief", "zh"), "Mietbrief");
  assert.equal(explanationText("Kurz.\n\nPage 1/3 · Page 2/3", "de"), "Kurz.\n\nSeite 1/3 · Seite 2/3");
  assert.equal(explanationText("一封信。\n\nImage", "zh"), "一封信。\n\n图片");
  assert.equal(explanationText("Short.\n\nImage", "en"), "Short.\n\nImage");
});

test("every translated sentence is still used in the code", () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
  const code = walk(path.join(__dirname, "../src")).filter(file => /\.tsx?$/.test(file) && !file.endsWith("phrases.ts")).map(file => readFileSync(file, "utf8")).join("\n");
  const list = read("src/i18n/phrases.ts").split("const PATTERNS")[0];
  // The plan name comes from the database.
  for (const [, text] of list.matchAll(/^ {2}"(.+?)": \[/gm)) if (text !== "Free") assert.ok(code.includes(text), text);
});

test("the prepared prompts do not start a file, an email or a chart by accident", () => {
  const { classifyWordIntent, classifyPdfIntent } = require("../src/lib/documents/word-contracts.ts");
  const { classifySlidesIntent } = require("../src/lib/documents/slides-contracts.ts");
  const { classifyEmailIntent } = require("../src/lib/email/email-contracts.ts");
  const { classifyAnalysisIntent } = require("../src/lib/analysis/analysis-contracts.ts");
  for (const locale of appLocales) for (const [key, text] of words[locale]) {
    if (!/^(home\.explain|overview\.ask|simple\.(planPrompt|actionPrompt|checkPrompt)$)/.test(key)) continue;
    const prompt = text.replace("{title}", "Steuerberatung").replace("{on}", "");
    for (const classify of [classifyWordIntent, classifyPdfIntent, classifySlidesIntent, classifyEmailIntent]) assert.notEqual(classify(prompt), "write", `${locale} ${key}`);
    assert.notEqual(classifyAnalysisIntent(prompt), "analyse", `${locale} ${key}`);
    // These words would stop the suggestion that the prompt asks for.
    if (/askTask|askPrepare/.test(key)) assert.doesNotMatch(prompt, /不要|别帮|不用|\bnicht\b|\bkein/, `${locale} ${key}`);
  }
});
