import { isSpreadsheetExportSnapshot, type SpreadsheetColumnSpec, type SpreadsheetExportSnapshot } from "./spreadsheet-contracts";
import { invoiceLineColumns } from "./invoice-export";
import type { InvoiceExportLine } from "./invoice-export";
import { add, decimalNumber, multiply, parseCurrencyAmount, roundCurrency } from "../tools/calculator";

type CellValue = string | number | null;
type CellInput = { column: string; value: CellValue };

export type SpreadsheetEditPlan =
  | { kind: "insert-row"; position: "before" | "after" | "before-total"; row?: number; cells: CellInput[] }
  | { kind: "update-cells"; row: number; cells: CellInput[] }
  | { kind: "add-column"; header: string; source?: "product-description"; sourceColumn?: string; placement?: "before-source" | "after-source"; translateTo?: "zh" | "en" | "de" }
  | { kind: "rename-column"; from: string; to: string }
  | { kind: "reorder-column"; column: string; reference: string; position: "before" | "after" }
  | { kind: "sort-rows"; column: string; direction: "asc" | "desc" }
  | { kind: "add-total"; column: string }
  | { kind: "format-column"; column: string; format: SpreadsheetColumnSpec["type"] };

export class SpreadsheetEditError extends Error {
  constructor(readonly code: "unsupported_edit" | "missing_column" | "duplicate_column" | "invalid_values" | "ambiguous_column", message: string) {
    super(message);
    this.name = "SpreadsheetEditError";
  }
}
const norm = (value: string) => value.normalize("NFKC").trim();
const lower = (value: string) => norm(value).toLocaleLowerCase();

export function isSpreadsheetEditLanguage(message: string) {
  const q = norm(message);
  return /\b(?:add|insert|rename|reorder|move|sort|total|sum|format|translate|change|update|edit)\b|(?:增加|添加|插入|重命名|改名|改为|调整|移动|排序|合计|求和|设置为|格式化|翻译|新增|补充)|\b(?:hinzufügen|einfügen|umbenennen|verschieben|sortieren|summieren|formatieren|übersetzen|ändern)\b/iu.test(q);
}

const descendingSort = /(?:highest\s+to\s+lowest|largest\s+to\s+smallest|descending|\bdesc\b|from\s+high\s+to\s+low|降序|倒序|[从由]高到低|absteigend|größten\s+zum\s+kleinsten|von\s+hoch\s+nach\s+niedrig)/iu;
const ascendingSort = /(?:lowest\s+to\s+highest|smallest\s+to\s+largest|ascending|\basc\b|from\s+low\s+to\s+high|升序|正序|[从由]低到高|aufsteigend|von\s+niedrig\s+nach\s+hoch)/iu;

function parseSortPlan(q: string): SpreadsheetEditPlan | null {
  if (!/(?:\b(?:sort|order|rank|sortiere|sortieren|ordne)\b|排序|排列)/iu.test(q)) return null;
  const descending = descendingSort.test(q);
  const ascending = ascendingSort.test(q);
  if (descending && ascending) return null;
  // Remove direction before finding the column. German "von hoch nach niedrig" also contains the column introducer "nach".
  const sortSentence = q.replace(descendingSort, "").replace(ascendingSort, "").replace(/\bfrom\s*$/iu, "").trim();
  const target = /(?:按照|根据|依据|按)\s*([^,，;；。]+?)(?:排序|排列)/u.exec(sortSentence)?.[1] ??
    /\b(?:by|using|on|nach|anhand)\s+([^,;.!?]+)/iu.exec(sortSentence)?.[1];
  const field = (target ?? sortSentence).trim().replace(/^["'“„]|["'”]$/gu, "").replace(/列$/u, "").trim();
  const normalized = sortLabel(field);
  const matches = Object.entries(sortColumns).filter(([key]) =>
    columnAliases[key]?.some(alias => matchesSortAlias(normalized, alias)));
  let column = matches.length === 1 ? matches[0][1] : matches.length === 0 && target ? field : undefined;
  if (!column && !matches.length &&
      /(?:product|item|商品|产品|物品|produkt|artikel).{0,30}(?:price|prices|preis|preise|cost|价格|价钱)/iu.test(field)) column = "Unit price";
  if (!column || column.length > 80) return null;
  return { kind: "sort-rows", column, direction: descending ? "desc" : "asc" };
}

function sortLabel(value: string) {
  return lower(value).replace(/[-–—]/gu, " ").replace(/\s+/gu, " ");
}

function matchesSortAlias(field: string, alias: string) {
  const name = sortLabel(alias);
  if (field === name) return true;
  if (/\p{Script=Han}/u.test(name)) return name.length >= 2 && !["商品", "产品", "说明"].includes(name) && field.includes(name);
  if (["price", "prices", "preis", "preise", "item", "product", "artikel"].includes(name)) return false;
  return (" " + field.replace(/[^\p{L}\p{N}]+/gu, " ") + " ").includes(" " + name + " ");
}

function detectedLanguage(q: string): "zh" | "de" | "en" {
  if (/\p{Script=Han}/u.test(q)) return "zh";
  if (/\b(?:bitte|spalte|arbeitsmappe|tabelle|produkt|hinzu|übersetz|sortier|umbenenn)\b|[äöüß]/iu.test(q)) return "de";
  return "en";
}

export function parseSpreadsheetEditPlan(message: string): SpreadsheetEditPlan | null {
  const q = norm(message);
  const language = detectedLanguage(q);
  const blankRow = /(?:insert|add)\s+(?:a\s+)?(?:blank|empty)\s+row|(?:插入|添加|增加|新增)(?:一)?(?:个)?空白?行|(?:füge|einfügen).{0,30}leere\s+zeile/iu.test(q);
  if (blankRow) {
    const anchor = /\b(before|after)\s+(?:row\s+)?(\d+)\b/iu.exec(q);
    if (anchor) return { kind: "insert-row", position: anchor[1].toLowerCase() as "before" | "after", row: Number(anchor[2]), cells: [] };
    const beforeTotal = /(?:before (?:the )?total|vor (?:der )?summe|(?:合计|总计|汇总)前)/iu.test(q);
    const specifiedPosition = /\b(?:before|after|above|below|vor|nach|hinter)\b|(?:之前|之后|前面|后面|第.{1,8}行)/iu.test(q);
    const suppliedContent = /\b(?:with|containing|mit)\b|(?:填写|填入)/iu.test(q);
    if (!suppliedContent && (beforeTotal || (!specifiedPosition && !/\d/u.test(q))))
      return { kind: "insert-row", position: "before-total", cells: [] };
    return null;
  }
  const targetLanguage = /(?:chinese|中文|中国语|中国語|chinesisch|auf chinesisch)/iu.test(q) ? "zh" as const
    : /(?:german|deutsch|德语)/iu.test(q) ? "de" as const
      : /(?:english|英文|英语|englisch)/iu.test(q) ? "en" as const : undefined;
  const product = /(?:product|item|description|name|商品|产品|物品|名称|produkt|artikel|bezeichnung)/iu.test(q);
  const translate = /(?:translate|translation|translated|chinese|中文名称|中文名|翻译|chinesisch|übertragen|übersetz|übersetzung)/iu.test(q);
  const addColumn = /(?:add|insert|append|create).{0,80}(?:column|field)|(?:column|field).{0,80}(?:add|insert|append|create)|(?:增加|添加|插入|新增|补充).{0,32}(?:列|字段)|(?:列|字段).{0,32}(?:增加|添加|插入|新增)|(?:füge|füg|ergänze|hinzufügen).{0,80}(?:spalte|feld)|(?:spalte|feld).{0,80}(?:hinzu|ergänzen)/iu.test(q);
  const informalAdd = /(?:加上|加入|加个|加一|附上|补上|标上|标注)/u.test(q) && /(?:excel|xlsx|表格|工作簿|列|明细)/iu.test(q);
  if (targetLanguage && product && translate && (addColumn || informalAdd || /(?:add|create|translate|翻译|增加|添加|新增|übersetz)/iu.test(q))) {
    const header = targetLanguage === "zh" ? (language === "zh" ? "商品中文名称" : "Chinese product name")
      : targetLanguage === "de" ? "German product name" : "English product name";
    const placement = /(?:原文名称|原始名称|商品名称|产品名称).{0,8}(?:左侧|之前)|\bbefore\b.{0,50}(?:name|description)|\blinks neben\b/iu.test(q)
      ? "before-source" : /旁边|右侧|紧邻|\b(?:next to|beside)\b|\bafter\b.{0,50}(?:name|description)|\bneben\b/iu.test(q) ? "after-source" : undefined;
    return { kind: "add-column", header, source: "product-description", translateTo: targetLanguage, ...(placement ? { placement } : {}) };
  }
  if (addColumn) {
    const patterns = [
      /(?:add|insert|append|create)(?:\s+(?:a|an|another|one|new|additional|extra))*\s+(?:column|field)(?:\s+(?:named|called|for|with))?\s+["'“]?(.+?)["'”]?(?:\s+(?:to|after|before|in|into)\b|\s*$|[.!?。！？])/iu,
      // NFKC has already turned full-width punctuation into its ASCII form.
      /(?:增加|添加|插入|新增|补充)(?:一个新的|一个|一)?新?(?:列|字段)[\s,:]*(?:(?:列名|字段名|名称|名字|标题)(?:为|叫做|叫|是|:)?|名为|叫做|叫|用于)?[\s:]*["'“”‘「]?([^"'“”’」,。;]+?)["'“”’」]?(?:(?:到|至)(?=表|最|末|右|左|第|文件|工作)|并(?=且|把|将|在|计算|填|按|翻译|排序|删除|添加|增加)|[,。;]|$)/u,
      /(?:增加|添加|插入|新增|补充)(?:一个|一)?["'“”‘「]?(?!新的?(?:列|字段)|空白?(?:列|字段)|(?:[两二三四五六七八九十几]|\d+)个?(?:列|字段))([^"'“”’」,。;]{1,30}?)["'“”’」]?(?:列|字段)/u,
      /(?:füge|füg|ergänze)(?:\s+eine|\s+eine neue)?\s+(?:spalte|feld)(?:\s+namens|\s+für)?\s+["'“]?(.+?)["'”]?(?:\s+hinzu|\s*$|[.!?])/iu,
    ];
    const header = patterns.map(pattern => pattern.exec(q)?.[1]?.trim()).find(Boolean)?.slice(0, 80);
    return { kind: "add-column", header: header || (language === "zh" ? "新增字段" : language === "de" ? "Zusätzliche Spalte" : "New column") };
  }
  const rename = /(?:rename|change|update)\s+(?:the\s+)?(?:column\s+)?["'“]?(.+?)["'”]?\s+(?:column\s+)?(?:to|as)\s+["'“]?(.+?)["'”]?(?:[.!?]|$)/iu.exec(q) ??
    /(?:把|将)["'“]?(.+?)["'”]?(?:列|字段)(?:名)?(?:改成|改为|重命名为)["'“]?(.+?)["'”]?(?:[。！？]|$)/u.exec(q) ??
    /(?:benenne|ändere)\s+(?:die\s+)?(?:spalte\s+)?["'“]?(.+?)["'”]?\s+(?:spalte\s+)?(?:in|zu)\s+["'“]?(.+?)["'”]?(?:\s+um)?(?:[.!?]|$)/iu.exec(q);
  if (rename) return { kind: "rename-column", from: rename[1].trim(), to: rename[2].trim().slice(0, 80) };
  const move = /(?:move|place|reorder)\s+(?:the\s+)?(?:column\s+)?["'“]?(.+?)["'”]?\s+(before|after)\s+(?:the\s+)?(?:column\s+)?["'“]?(.+?)["'”]?(?:[.!?]|$)/iu.exec(q) ??
    /(?:把|将)["'“]?(.+?)["'”]?(?:列)?(?:移到|放到|移动到)["'“]?(.+?)["'”]?(?:列)?(前面|后面)/u.exec(q) ??
    /(?:verschiebe|ordne)\s+(?:die\s+)?(?:spalte\s+)?["'“]?(.+?)["'”]?\s+(?:vor|hinter)\s+(?:die\s+)?(?:spalte\s+)?["'“]?(.+?)["'”]?(?:[.!?]|$)/iu.exec(q);
  if (move) {
    const zh = language === "zh";
    const de = language === "de";
    const position = zh ? (/后面/u.test(move[3] ?? "") ? "after" : "before") : de ? (/hinter/iu.test(q) ? "after" : "before") : move[2].toLocaleLowerCase() as "before" | "after";
    return { kind: "reorder-column", column: move[1].trim(), reference: (zh ? move[2] : move[3]).trim(), position };
  }
  const sort = parseSortPlan(q);
  if (sort) return sort;
  const total = /^(?:please\s+)?(?:(?:add|calculate|include)\s+(?:a\s+|the\s+)?(?:total|sum)\s+(?:for|of|in)\s+|(?:total|sum)\s+(?:(?:the|all)\s+)?)["'“]?(.+?)["'”]?(?:\s+column)?[.!?]?$/iu.exec(q) ??
    /^(?:请)?(?:对|把)["'“]?(.+?)["'”]?(?:列)?(?:求和|加总|合计)[。！？]?$/u.exec(q) ??
    /^(?:bitte\s+)?(?:summiere|addiere|berechne die summe für)\s+(?:die\s+spalte\s+)?["'“]?(.+?)["'”]?[.!?]?$/iu.exec(q);
  if (total) return { kind: "add-total", column: total[1].trim() };
  const format = /(?:format|set)\s+["'“]?(.+?)["'”]?\s+(?:as|to)\s+(currency|money|percentage|percent|date|number|text)(?:[.!?]|$)/iu.exec(q) ??
    /(?:把|将)["'“]?(.+?)["'”]?(?:列)?(?:设置为|格式化为)(货币|金额|百分比|日期|数字|文本)/u.exec(q) ??
    /(?:formatiere|setze)\s+["'“]?(.+?)["'”]?(?:\s+als|\s+auf)\s+(währung|prozent|datum|zahl|text)(?:[.!?]|$)/iu.exec(q);
  if (format) {
    const raw = format[2].toLocaleLowerCase();
    const type: SpreadsheetColumnSpec["type"] = /currency|money|货币|金额|währung/iu.test(raw) ? "currency" :
      /percent|percentage|百分比|prozent/iu.test(raw) ? "percentage" : /date|日期|datum/iu.test(raw) ? "date" : /number|数字|zahl/iu.test(raw) ? "number" : "text";
    return { kind: "format-column", column: format[1].trim(), format: type };
  }
  return null;
}

const languageNames = {
  zh: "中文|汉语|chinese|chinesisch(?:e[nrs]?)?", en: "英文|英语|english|englisch(?:e[nrs]?)?", de: "德文|德语|german|deutsch(?:e[nrs]?)?",
} as const;

/**
 * A receipt or invoice conversion can also ask for translated item names. The names are added to the
 * extracted rows, so this must be explicit: "convert this Chinese receipt" is not a translation request.
 */
export function documentTranslationPlan(message: string): Extract<SpreadsheetEditPlan, { kind: "add-column" }> | null {
  const q = norm(message);
  if (/(?:不要|不用|不需要|无需|别|不必).{0,8}(?:翻译|译|中文|英文|德文)|\b(?:do not|don't|without)\b.{0,20}\btranslat|\b(?:nicht|ohne)\b.{0,20}übersetz/iu.test(q)) return null;
  const languages = Object.keys(languageNames) as Array<keyof typeof languageNames>;
  const match = (build: (names: string) => string) => languages.find(language => new RegExp(build(languageNames[language]), "iu").test(q));
  const target = match(names => "(?:翻译|译)(?:成|为|到)\\s*(?:" + names + ")|\\btranslat\\w*\\b.{0,60}\\b(?:in)?to\\s+(?:" + names + ")|\\b(?:ins|auf)\\s+(?:" + names + ")") ??
    match(names => "(?:" + names + ")\\s*(?:的)?\\s*(?:商品|产品|物品|product|item|artikel|produkt)?\\s*(?:名称|名字|品名|名|译名|翻译|说明|描述|names?|descriptions?|translations?|namen|bezeichnung(?:en)?|übersetzung(?:en)?)");
  if (!target) return null;
  const language = detectedLanguage(q);
  const header = target === "zh" ? (language === "zh" ? "商品中文名称" : "Chinese product name")
    : target === "de" ? (language === "zh" ? "商品德文名称" : "German product name")
      : language === "zh" ? "商品英文名称" : "English product name";
  return { kind: "add-column", header, source: "product-description", translateTo: target, placement: "after-source" };
}

function spreadsheetEditClauses(message: string) {
  const operationStart = String.raw`(?:add|insert|sort|order|rename|format|write|update|set|delete|remove|merge|calculate|translate|füge|sortiere|schreibe|lösche|添加|增加|插入|新增|排序|按|写入|修改|删除|合并|翻译)`;
  const clauses = message.split(new RegExp(String.raw`(?:\s+(?:and|then|und|danach)\s+|[,，;；]\s*(?:(?:and|then|und)\s+)?|(?:然后|并且|并|再))(?=${operationStart})`, "iu"));
  return clauses.reduce<string[]>((result, clause) => {
    const previous = result.at(-1);
    // "Translate all product names" specifies how to populate the requested adjacent column.
    if (previous && /(?:chinese|中文|chinesisch|英文|英语|德语|german|english|deutsch|englisch)/iu.test(previous) &&
        /(?:column|spalte|一列|新增列)/iu.test(previous) &&
        /^(?:translate\s+(?:(?:all|the)\s+)*(?:product|item)\s+(?:names|descriptions)|翻译(?:所有|全部)?(?:商品|产品)(?:名称|名)|übersetze\s+(?:alle\s+)?(?:produktnamen|artikelbezeichnungen))/iu.test(clause.trim())) {
      result[result.length - 1] = previous + "，" + clause;
    } else result.push(clause);
    return result;
  }, []);
}

export function minimumSpreadsheetOperations(message: string) {
  return spreadsheetEditClauses(message).length;
}

/** Resolve only unambiguous clauses locally. All other edit requests use a validated intent plan. */
export function parseSpreadsheetEditPlans(message: string): SpreadsheetEditPlan[] {
  const clauses = spreadsheetEditClauses(message);
  if (clauses.length > 8 || clauses.some(clause => /^(?:delete|remove|merge|lösche|删除|合并)/iu.test(clause))) return [];
  const plans = clauses.map(clause => parseSpreadsheetEditPlan(clause));
  return plans.every((plan): plan is SpreadsheetEditPlan => plan !== null) ? plans : [];
}

function sortNumeric(value: CellValue) {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.normalize("NFKC").trim();
  if (!/^(?:[A-Z]{3}\s*|[€$£]\s*)?[+-]?\d[\d.,\s]*\s*(?:[A-Z]{3}|[€$£%])?$/iu.test(text))
    throw new SpreadsheetEditError("invalid_values", "The requested numeric column contains a value that could not be read as a number.");
  return numberValue(text);
}

function subtotal(value: CellValue) {
  return /^(?:(?:sub)?total|sum|summe|zwischensumme|小计|合计|总计)\s*[:：]?$/iu.test(String(value ?? "").trim());
}

/** Sort populated rows within each group. Blank/missing rows and subtotals stay in place. */
function sortedOrder(count: number, value: (index: number) => CellValue, fixed: (index: number) => boolean, numeric: boolean, direction: "asc" | "desc") {
  const order = Array.from({ length: count }, (_item, index) => index);
  let group: Array<{ index: number; key: CellValue }> = [];
  const flush = () => {
    const sorted = [...group].sort((a, b) => compareCell(a.key, b.key) * (direction === "asc" ? 1 : -1) || a.index - b.index);
    group.forEach((row, index) => { order[row.index] = sorted[index].index; });
    group = [];
  };
  for (let index = 0; index < count; index++) {
    if (fixed(index)) { flush(); continue; }
    const raw = value(index);
    const key = numeric ? sortNumeric(raw) : raw;
    if (key !== null && key !== "") group.push({ index, key });
  }
  flush();
  return order;
}

function headerIndex(headers: string[], name: string) {
  return headers.findIndex(header => lower(header) === lower(name));
}

function ensureUnique(headers: string[], from: string, to: string) {
  const source = headerIndex(headers, from);
  if (headers.some((header, index) => index !== source && lower(header) === lower(to)))
    throw new SpreadsheetEditError("duplicate_column", "A column with that name already exists.");
}

function numberValue(value: string) {
  let text = value.normalize("NFKC").trim().replace(/[^\d,.-]/g, "");
  if (!text || text === "-" || text === "." || text === ",") return null;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) text = comma > dot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  else if (comma >= 0 && /,\d{1,2}$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
  else if (comma >= 0) text = text.replace(/,/g, "");
  const valueNumber = Number(text);
  return Number.isFinite(valueNumber) && Math.abs(valueNumber) <= 1_000_000_000_000 ? valueNumber : null;
}

function compareCell(left: string | number | null, right: string | number | null) {
  if (typeof left === "number" && typeof right === "number") return left - right;
  return String(left ?? "").localeCompare(String(right ?? ""), undefined, { numeric: true, sensitivity: "base" });
}

function isNumericColumn(header: string) {
  return /(?:quantity|unit\s*price|printed\s*amount|calculated\s*amount|difference|amount|price|cost|total|vat|tax|betrag|preis|menge|mwst|netto|brutto|单价|金额|价格|数量|总价|增值税)/iu.test(header);
}

function customFromTable(snapshot: SpreadsheetExportSnapshot, columns: string[], rows: Array<Array<string | number | null>>, typedColumn?: { index: number; type: SpreadsheetColumnSpec["type"] }): SpreadsheetExportSnapshot {
  const table = snapshot.table!;
  return { ...snapshot, kind: "custom", table: undefined, workbook: {
    title: table.name, sheetName: table.name,
    columns: columns.map((header, index) => ({ header, type: typedColumn?.index === index ? typedColumn.type : "text" })),
    rows,
  } };
}

function existingTranslationIndex(headers: string[], plan: Extract<SpreadsheetEditPlan, { kind: "add-column" }>) {
  if (!plan.source) return -1;
  const exact = headerIndex(headers, plan.header);
  if (exact >= 0) return exact;
  const language = plan.translateTo ?? "zh";
  return headers.findIndex(header => {
    const name = lower(header);
    const localized = language === "zh" ? /中文|chinese/iu.test(name)
      : language === "de" ? /德语|德文|german|deutsch/iu.test(name) : /英文|english|englisch/iu.test(name);
    return localized && /商品|产品|product|item|artikel|produkt/iu.test(name) &&
      /名称|名字|name|description|bezeichnung/iu.test(name);
  });
}

function existingTranslationValues(snapshot: SpreadsheetExportSnapshot, plan: Extract<SpreadsheetEditPlan, { kind: "add-column" }>) {
  if (snapshot.kind === "invoice" || snapshot.kind === undefined) {
    const columns = snapshot.lineItemColumns ?? [];
    const index = existingTranslationIndex(columns.map(column => column.header), plan);
    return index < 0 ? null : columns[index].values;
  }
  const headers = snapshot.workbook?.columns.map(column => column.header) ?? snapshot.table?.columns ?? [];
  const index = existingTranslationIndex(headers, plan);
  const rows = snapshot.workbook?.rows ?? snapshot.table?.rows ?? [];
  return index < 0 ? null : rows.map(row => row[index] ?? "");
}

function existingTranslationHeader(snapshot: SpreadsheetExportSnapshot, plan: Extract<SpreadsheetEditPlan, { kind: "add-column" }>) {
  const headers = snapshot.kind === "invoice" || snapshot.kind === undefined
    ? (snapshot.lineItemColumns ?? []).map(column => column.header)
    : snapshot.workbook?.columns.map(column => column.header) ?? snapshot.table?.columns ?? [];
  const index = existingTranslationIndex(headers, plan);
  return index < 0 ? plan.header : headers[index];
}

export function applySpreadsheetEdit(snapshot: SpreadsheetExportSnapshot, plan: SpreadsheetEditPlan, values: string[] = []): SpreadsheetExportSnapshot {
  if (plan.kind === "add-column" && plan.placement) {
    const { placement, ...addition } = plan;
    const source = translationColumnHeader(snapshot, plan.sourceColumn);
    if (!source) throw new SpreadsheetEditError("missing_column", "I couldn't locate the original product-name column.");
    const withColumn = applySpreadsheetEdit(snapshot, addition, values);
    return applySpreadsheetEdit(withColumn, { kind: "reorder-column", column: existingTranslationHeader(withColumn, plan), reference: source,
      position: placement === "before-source" ? "before" : "after" });
  }
  if (plan.kind === "insert-row" || plan.kind === "update-cells") return applyRowEdit(snapshot, plan);
  if (plan.kind === "add-column") {
    if (snapshot.kind === "invoice" || snapshot.kind === undefined) {
      const current = snapshot.lineItemColumns ?? [];
      const existing = existingTranslationIndex(current.map(column => column.header), plan);
      if (existing >= 0) {
        if (!values.length) return snapshot;
        if (values.length !== snapshot.lineItems.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved receipt rows.");
        return { ...snapshot, lineItemColumns: current.map((column, index) => index === existing
          ? { ...column, values: column.values.map((value, row) => String(value ?? "").trim() ? value : values[row] ?? "") } : column) };
      }
      if (invoiceLineColumns(snapshot).some(column => lower(column.header) === lower(plan.header))) throw new SpreadsheetEditError("duplicate_column", "That workbook column already exists.");
      if (plan.source && values.length !== snapshot.lineItems.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved receipt rows.");
      return { ...snapshot, lineItemColumns: [...current, { header: plan.header, values: snapshot.lineItems.map((_row, index) => values[index] ?? ""), type: "text" as const }] };
    }
    if (snapshot.kind === "table" && snapshot.table) {
      const existing = existingTranslationIndex(snapshot.table.columns, plan);
      if (existing >= 0) {
        if (!values.length) return snapshot;
        if (values.length !== snapshot.table.rows.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved workbook rows.");
        return { ...snapshot, table: { ...snapshot.table, rows: snapshot.table.rows.map((row, index) =>
          row.map((cell, column) => column === existing && !String(cell ?? "").trim() ? values[index] ?? "" : cell)) } };
      }
      if (snapshot.table.columns.some(header => lower(header) === lower(plan.header))) throw new SpreadsheetEditError("duplicate_column", "That workbook column already exists.");
      if (plan.source && values.length !== snapshot.table.rows.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved workbook rows.");
      return { ...snapshot, table: { ...snapshot.table, columns: [...snapshot.table.columns, plan.header], rows: snapshot.table.rows.map((row, index) => [...row, values[index] ?? ""]) } };
    }
    if ((snapshot.kind === "custom" || snapshot.kind === "template") && snapshot.workbook) {
      const workbook = snapshot.workbook;
      const headers = workbook.columns.map(column => column.header);
      const existing = existingTranslationIndex(headers, plan);
      if (existing >= 0) {
        if (!values.length) return snapshot;
        if (values.length !== workbook.rows.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved workbook rows.");
        return { ...snapshot, workbook: { ...workbook, rows: workbook.rows.map((row, index) =>
          row.map((cell, column) => column === existing && !String(cell ?? "").trim() ? values[index] ?? null : cell)) } };
      }
      if (headers.some(header => lower(header) === lower(plan.header))) throw new SpreadsheetEditError("duplicate_column", "That workbook column already exists.");
      if (plan.source && values.length !== workbook.rows.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved workbook rows.");
      return { ...snapshot, workbook: { ...workbook, columns: [...workbook.columns, { header: plan.header, type: "text" as const }], rows: workbook.rows.map((row, index) => [...row, values[index] ?? null]) } };
    }
    throw new SpreadsheetEditError("unsupported_edit", "This workbook cannot be edited safely.");
  }

  if (snapshot.kind === "table" && snapshot.table) {
    const { columns, rows, name } = snapshot.table;
    if (plan.kind === "rename-column") {
      const index = headerIndex(columns, plan.from);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.from}”.`);
      ensureUnique(columns, plan.from, plan.to);
      return { ...snapshot, table: { ...snapshot.table, columns: columns.map((column, i) => i === index ? plan.to : column) } };
    }
    if (plan.kind === "reorder-column") {
      const from = headerIndex(columns, plan.column); const target = headerIndex(columns, plan.reference);
      if (from < 0 || target < 0) throw new SpreadsheetEditError("missing_column", "I couldn't match both requested columns.");
      const order = columns.map((_column, index) => index).filter(index => index !== from);
      order.splice(Math.max(0, order.indexOf(target) + (plan.position === "after" ? 1 : 0)), 0, from);
      return { ...snapshot, table: { ...snapshot.table, columns: order.map(index => columns[index]), rows: rows.map(row => order.map(index => row[index] ?? "")) } };
    }
    if (plan.kind === "sort-rows") {
      const index = numericColumnIndex(columns, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const numeric = isNumericColumn(columns[index]);
      const order = sortedOrder(rows.length, row => rows[row][index], row => rows[row].some(subtotal), numeric, plan.direction);
      return { ...snapshot, table: { ...snapshot.table, rows: order.map(row => rows[row]) } };
    }
    if (plan.kind === "add-total") {
      const index = headerIndex(columns, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const values = rows.filter(row => !row.some(subtotal) && row.some(Boolean)).map(row => parseCurrencyAmount(String(row[index] ?? "")));
      const validValues = values.filter((value): value is NonNullable<typeof value> => value !== null);
      if (!validValues.length || validValues.length !== values.length) throw new SpreadsheetEditError("invalid_values", "I couldn't calculate a complete total from that column.");
      const sum = decimalNumber(roundCurrency(validValues.reduce((total, value) => add(total, value), { coefficient: BigInt(0), scale: 0 })));
      const totalRow = columns.map((_column, i) => i === index ? sum.toFixed(2) : i === (index === 0 ? 1 : 0) ? "Total" : "");
      const existing = rows.findLastIndex(row => row.some(value => /^(?:total|sum|summe|合计|总计)$/iu.test(value.trim())));
      const updated = [...rows];
      if (existing < 0) updated.push(totalRow);
      else updated[existing] = updated[existing].map((value, i) => i === index ? sum.toFixed(2) : value);
      return { ...snapshot, table: { ...snapshot.table, rows: updated } };
    }
    if (plan.kind === "format-column") {
      const index = headerIndex(columns, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      if (plan.format === "text") return customFromTable(snapshot, columns, rows, { index, type: "text" });
      if (plan.format === "date") {
        const valid = rows.every(row => !row[index] || /^\d{4}-\d{2}-\d{2}$/.test(String(row[index])));
        if (!valid) throw new SpreadsheetEditError("invalid_values", "Some saved values are not valid ISO dates.");
        return customFromTable(snapshot, columns, rows, { index, type: "date" });
      }
      const parsed = rows.map(row => row[index] === "" || row[index] === null ? null : numberValue(String(row[index])));
      if (parsed.some((value, row) => rows[row][index] !== "" && rows[row][index] !== null && value === null)) throw new SpreadsheetEditError("invalid_values", "Some saved values do not match that number format.");
      const numericRows = rows.map((row, rowIndex) => row.map((cell, cellIndex) => cellIndex === index ? parsed[rowIndex] : cell));
      return customFromTable(snapshot, columns, numericRows, { index, type: plan.format });
    }
    void name;
  }

  if ((snapshot.kind === "custom" || snapshot.kind === "template") && snapshot.workbook) {
    const workbook = snapshot.workbook;
    const headers = workbook.columns.map(column => column.header);
    const rows = workbook.rows;
    if (plan.kind === "rename-column") {
      const index = headerIndex(headers, plan.from);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.from}”.`);
      ensureUnique(headers, plan.from, plan.to);
      return { ...snapshot, workbook: { ...workbook, columns: workbook.columns.map((column, i) => ({
        ...column, header: i === index ? plan.to : column.header,
        ...(column.calculation ? { calculation: { ...column.calculation,
          inputs: column.calculation.inputs.map(input => input === headers[index] ? plan.to : input) as [string, string] } } : {}),
      })) } };
    }
    if (plan.kind === "reorder-column") {
      const from = headerIndex(headers, plan.column); const target = headerIndex(headers, plan.reference);
      if (from < 0 || target < 0) throw new SpreadsheetEditError("missing_column", "I couldn't match both requested columns.");
      const order = headers.map((_header, index) => index).filter(index => index !== from);
      order.splice(Math.max(0, order.indexOf(target) + (plan.position === "after" ? 1 : 0)), 0, from);
      return { ...snapshot, workbook: { ...workbook, columns: order.map(index => workbook.columns[index]), rows: rows.map(row => order.map(index => row[index] ?? null)) } };
    }
    if (plan.kind === "sort-rows") {
      const index = numericColumnIndex(headers, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const column = workbook.columns[index];
      const order = sortedOrder(rows.length, row => evaluatedCell(workbook, rows[row], index), row => rows[row].some(subtotal),
        ["currency", "number", "percentage"].includes(column.type), plan.direction);
      return { ...snapshot, workbook: { ...workbook, rows: order.map(row => rows[row]) } };
    }
    if (plan.kind === "add-total") {
      const index = headerIndex(headers, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      if (!["number", "currency", "percentage"].includes(workbook.columns[index].type)) throw new SpreadsheetEditError("invalid_values", "A total can only be added to a numeric column.");
      return { ...snapshot, workbook: { ...workbook, columns: workbook.columns.map((column, i) => i === index ? { ...column, total: true } : column) } };
    }
    if (plan.kind === "format-column") {
      const index = headerIndex(headers, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const matches = (cell: string | number | null) => cell === null || (plan.format === "text" ? typeof cell === "string" :
        plan.format === "date" ? typeof cell === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cell) : typeof cell === "number");
      if (rows.some(row => !matches(row[index] ?? null))) throw new SpreadsheetEditError("invalid_values", "Some saved values do not match that number format.");
      return { ...snapshot, workbook: { ...workbook, columns: workbook.columns.map((column, i) => i === index ? { ...column, type: plan.format } : column) } };
    }
  }

  if (snapshot.kind === "invoice" || snapshot.kind === undefined) {
    const extras = snapshot.lineItemColumns ?? [];
    const columns = invoiceLineColumns(snapshot);
    const displayed = (key: string) => columns.find(column => column.key === key)?.header ?? key;
    const allKeys = columns.map(column => column.key);
    const keyFor = (name: string) => invoiceColumn(snapshot, name)?.key;
    if (plan.kind === "rename-column") {
      const key = keyFor(plan.from);
      if (!key) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.from}”.`);
      if (allKeys.some(other => other !== key && lower(displayed(other)) === lower(plan.to))) throw new SpreadsheetEditError("duplicate_column", "A column with that name already exists.");
      if (key.startsWith("extra:")) return { ...snapshot, lineItemColumns: extras.map((column, i) => `extra:${i}` === key ? { ...column, header: plan.to } : column) };
      return { ...snapshot, lineItemHeaderOverrides: { ...snapshot.lineItemHeaderOverrides, [key]: plan.to } };
    }
    if (plan.kind === "reorder-column") {
      const key = keyFor(plan.column); const reference = keyFor(plan.reference);
      if (!key || !reference) throw new SpreadsheetEditError("missing_column", "I couldn't match both requested columns.");
      const order = allKeys.filter(item => item !== key);
      order.splice(Math.max(0, order.indexOf(reference) + (plan.position === "after" ? 1 : 0)), 0, key);
      return { ...snapshot, lineItemColumnOrder: order };
    }
    if (plan.kind === "sort-rows") {
      if (/^(?:amount|betrag|金额)$/iu.test(lower(plan.column)) && snapshot.lineItems.some(item => item.calculatedAmount !== undefined))
        throw new SpreadsheetEditError("ambiguous_column", "This workbook has both printed and calculated amounts. Should I sort by the printed amount or the calculated amount?");
      const key = keyFor(plan.column);
      if (!key) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const column = columns.find(candidate => candidate.key === key)!;
      const order = sortedOrder(snapshot.lineItems.length, index => column.value(snapshot.lineItems[index], index),
        () => false, ["currency", "number", "percentage"].includes(column.type), plan.direction);
      return { ...snapshot, lineItems: order.map(index => snapshot.lineItems[index]), lineItemColumns: extras.map(column => ({ ...column, values: order.map(index => column.values[index] ?? null) })) };
    }
    if (plan.kind === "add-total") {
      const key = keyFor(plan.column);
      if (["amount", "calculatedAmount", "difference"].includes(key ?? "")) return snapshot;
      throw new SpreadsheetEditError("invalid_values", "The invoice workbook already includes a validated printed and calculated line-item total.");
    }
    if (plan.kind === "format-column") {
      const key = keyFor(plan.column);
      if (key?.startsWith("extra:")) {
        const index = Number(key.slice(6));
        const column = extras[index];
        if (!column) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
        const values = column.values.map(value => {
          if (value === null || value === "") return null;
          if (plan.format === "text") return String(value);
          if (plan.format === "date") {
            if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + "T00:00:00Z")))
              throw new SpreadsheetEditError("invalid_values", "Some saved values are not valid ISO dates.");
            return value;
          }
          if (plan.format === "percentage" && typeof value === "string" && /%/.test(value)) {
            const parsed = numberValue(value);
            if (parsed === null) throw new SpreadsheetEditError("invalid_values", "Some saved values are not valid percentages.");
            return parsed / 100;
          }
          const parsed = typeof value === "number" ? value : numberValue(value);
          if (parsed === null || (plan.format === "percentage" && parsed > 1))
            throw new SpreadsheetEditError("invalid_values", "Some saved values do not match that number format.");
          return parsed;
        });
        return { ...snapshot, lineItemColumns: extras.map((item, i) => `extra:${i}` === key ? { ...item, type: plan.format, values } : item) };
      }
      throw new SpreadsheetEditError("invalid_values", "The invoice's verified financial columns already use their source-appropriate formats.");
    }
  }
  throw new SpreadsheetEditError("unsupported_edit", "I couldn't safely match that edit to a supported workbook operation. Please name the column and requested change.");
}

const columnAliases: Record<string, string[]> = {
  description: ["description", "product", "product name", "original product name", "item", "beschreibung", "artikel", "produktname", "artikelbezeichnung", "说明", "商品", "商品名称", "商品原文名称", "原始商品名称", "原文名称"],
  quantity: ["quantity", "menge", "数量"],
  unitPrice: ["unit price", "price", "prices", "einzelpreis", "stückpreis", "preis", "单价", "价格", "每件价格"],
  amount: ["printed amount", "line amount", "line-item amount", "line total", "item total", "total price", "gross line", "positionsbetrag", "gedruckter betrag", "gesamtpreis", "gesamtbetrag", "zeilensumme", "原文金额", "行金额", "行总金额", "商品总金额", "商品行总金额", "采购金额", "总价"],
  calculatedAmount: ["calculated amount", "berechneter betrag", "计算金额"],
  difference: ["difference", "differenz", "差额"],
};

const sortColumns: Record<string, string> = {
  amount: "Printed amount", unitPrice: "Unit price", quantity: "Quantity",
  calculatedAmount: "Calculated amount", description: "Description", difference: "Difference",
};

export function spreadsheetSortDiagnostic(snapshot: SpreadsheetExportSnapshot, column: string) {
  const isInvoice = snapshot.kind === "invoice" || snapshot.kind === undefined;
  const key = isInvoice ? invoiceColumn(snapshot, column)?.key : undefined;
  if (key && Object.hasOwn(sortColumns, key)) return key;
  return Object.keys(sortColumns).find(name => columnAliases[name]?.some(alias => sortLabel(alias) === sortLabel(column))) ?? "custom";
}

function invoiceColumn(snapshot: SpreadsheetExportSnapshot, name: string) {
  const columns = invoiceLineColumns(snapshot);
  const target = lower(name);
  return columns.find(column => lower(column.header) === target || lower(column.key) === target) ??
    columns.find(column => columnAliases[column.key]?.some(alias => sortLabel(alias) === sortLabel(target)));
}

function numericColumnIndex(headers: string[], name: string) {
  const direct = headerIndex(headers, name);
  if (direct >= 0) return direct;
  const aliases = Object.values(columnAliases).find(group => group.some(alias => sortLabel(alias) === sortLabel(name)));
  const matches = aliases ? headers.flatMap((header, index) => aliases.some(alias => sortLabel(alias) === sortLabel(header)) ? [index] : []) : [];
  if (matches.length > 1) throw new SpreadsheetEditError("ambiguous_column", "More than one column matches that name. Specify the exact header.");
  return matches[0] ?? -1;
}

function evaluatedCell(workbook: NonNullable<SpreadsheetExportSnapshot["workbook"]>, row: CellValue[], index: number, depth = 0): CellValue {
  const column = workbook.columns[index];
  if (!column?.calculation) return row[index] ?? null;
  if (depth >= workbook.columns.length) throw new SpreadsheetEditError("invalid_values", "The workbook contains a circular calculation.");
  const [left, right] = column.calculation.inputs.map(input =>
    evaluatedCell(workbook, row, headerIndex(workbook.columns.map(item => item.header), input), depth + 1));
  if (typeof left !== "number" || (column.calculation.operation === "multiply" && typeof right !== "number")) return null;
  const a = parseCurrencyAmount(left)!;
  const b = parseCurrencyAmount(typeof right === "number" ? right : 0)!;
  return decimalNumber(roundCurrency(column.calculation.operation === "multiply" ? multiply(a, b) : add(a, b)));
}

type RowPlan = Extract<SpreadsheetEditPlan, { kind: "insert-row" | "update-cells" }>;

function rowIndex(plan: RowPlan, count: number, total: number) {
  if (plan.kind === "insert-row" && plan.position === "before-total") return total;
  if (!Number.isInteger(plan.row) || plan.row! < 2)
    throw new SpreadsheetEditError("invalid_values", "Enter an Excel data row number. Row 1 contains the headers.");
  const index = plan.row! - 2;
  if (plan.kind === "insert-row" && plan.position === "before" && index === count && total === count) return count;
  if (index >= count)
    throw new SpreadsheetEditError("invalid_values", "That Excel row is outside the editable data range.");
  return index + (plan.kind === "insert-row" && plan.position === "after" ? 1 : 0);
}

function writeValue(value: CellValue, type: SpreadsheetColumnSpec["type"]): CellValue {
  if (value === null) return value;
  if (type === "text") return String(value);
  if (type === "date") {
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value) return value;
  } else {
    const number = sortNumeric(value);
    if (number !== null) return type === "percentage" && typeof value === "string" && value.trim().endsWith("%") ? number / 100 : number;
  }
  throw new SpreadsheetEditError("invalid_values", "A supplied value does not match the column type.");
}

function applyRowEdit(snapshot: SpreadsheetExportSnapshot, plan: RowPlan): SpreadsheetExportSnapshot {
  if (snapshot.kind === "invoice" || snapshot.kind === undefined) {
    const index = rowIndex(plan, snapshot.lineItems.length, snapshot.lineItems.length);
    const inserting = plan.kind === "insert-row";
    const line: InvoiceExportLine = inserting
      ? { document: "", invoiceNumber: "", description: "", quantity: null, unitPrice: null, amount: null, userAdded: true }
      : { ...snapshot.lineItems[index] };
    const extras = (snapshot.lineItemColumns ?? []).map(column => {
      const values = [...column.values];
      if (inserting) values.splice(index, 0, null);
      return { ...column, values };
    });
    const used = new Set<string>();
    for (const cell of plan.cells) {
      const column = invoiceColumn(snapshot, cell.column);
      if (!column) throw new SpreadsheetEditError("missing_column", "I couldn't match a requested column in Line items.");
      if (used.has(column.key)) throw new SpreadsheetEditError("invalid_values", "A cell was specified more than once.");
      used.add(column.key);
      const value = writeValue(cell.value, column.type);
      if (column.key.startsWith("extra:")) extras[Number(column.key.slice(6))].values[index] = value;
      else if (column.key === "description") line.description = String(value ?? "");
      else if (line.userAdded && column.key === "amount") {
        const header = "User-entered amount";
        let entered = extras.find(item => lower(item.header) === lower(header));
        if (!entered) {
          entered = { header, type: "currency", values: Array.from({ length: snapshot.lineItems.length + (inserting ? 1 : 0) }, () => null) };
          extras.push(entered);
        }
        if (entered.type !== "currency") throw new SpreadsheetEditError("invalid_values", "The user-entered amount column has an incompatible format.");
        entered.values[index] = value;
      }
      else if (line.userAdded && (column.key === "quantity" || column.key === "unitPrice")) line[column.key] = value as number | null;
      else throw new SpreadsheetEditError("invalid_values", "Printed source values and verification fields are protected. Use an additional column for user-entered values.");
    }
    if (line.userAdded && plan.cells.length) {
      line.reviewNote = "User-entered item. Not part of the printed receipt subtotal.";
      if (line.quantity !== null && line.unitPrice !== null)
        line.calculatedAmount = decimalNumber(roundCurrency(multiply(parseCurrencyAmount(line.quantity)!, parseCurrencyAmount(line.unitPrice)!)));
      else line.calculatedAmount = null;
    }
    const lineItems = [...snapshot.lineItems];
    lineItems.splice(index, inserting ? 0 : 1, line);
    return { ...snapshot, lineItems, ...(extras.length ? { lineItemColumns: extras } : {}) };
  }
  const table = snapshot.table;
  const workbook = snapshot.workbook;
  if (!table && !workbook) throw new SpreadsheetEditError("unsupported_edit", "The saved worksheet could not be opened.");
  const columns = workbook?.columns ?? table!.columns.map(header => ({ header, type: "text" as const, calculation: undefined }));
  const rows: CellValue[][] = [...(workbook?.rows ?? table!.rows)];
  const count = rows.length + (workbook?.blankRows ?? 0);
  const last = rows.findLastIndex(row => row.some(subtotal));
  const index = rowIndex(plan, count, last < 0 ? count : last);
  if (plan.kind === "update-cells" && rows[index]?.some(subtotal))
    throw new SpreadsheetEditError("invalid_values", "Use a totals operation to change a subtotal or total.");
  if (workbook && index >= rows.length && plan.kind === "insert-row" && !plan.cells.length)
    return { ...snapshot, workbook: { ...workbook, blankRows: (workbook.blankRows ?? 0) + 1 } };
  const blank = () => columns.map(() => null);
  while (rows.length < index) rows.push(blank());
  const row = plan.kind === "update-cells" && rows[index] ? [...rows[index]] : blank();
  const used = new Set<number>();
  for (const cell of plan.cells) {
    const position = headerIndex(columns.map(column => column.header), cell.column);
    if (position < 0) throw new SpreadsheetEditError("missing_column", "I couldn't match a requested worksheet column.");
    if (used.has(position) || columns[position].calculation)
      throw new SpreadsheetEditError("invalid_values", "A cell was specified twice or uses a protected formula.");
    used.add(position);
    row[position] = writeValue(cell.value, columns[position].type);
  }
  if (snapshot.kind === "table" && table) {
    rows.splice(index, plan.kind === "insert-row" ? 0 : 1, row);
    return { ...snapshot, table: { ...table, rows: rows.map(cells => cells.map(value => String(value ?? ""))) } };
  }
  const previousCount = rows.length;
  rows.splice(index, plan.kind === "insert-row" ? 0 : 1, row);
  const blankRows = count + (plan.kind === "insert-row" ? 1 : 0) - rows.length;
  if (!workbook || blankRows < 0 || (plan.kind === "update-cells" && index > previousCount))
    throw new SpreadsheetEditError("invalid_values", "The row is outside the saved worksheet.");
  return { ...snapshot, kind: "custom", workbook: { ...workbook, rows, blankRows } };
}

function translationColumnHeader(snapshot: SpreadsheetExportSnapshot, requested?: string) {
  if (snapshot.kind === "invoice" || snapshot.kind === undefined) return invoiceColumn(snapshot, requested ?? "description")?.header;
  const headers = snapshot.workbook?.columns.map(column => column.header) ?? snapshot.table?.columns ?? [];
  if (requested) return headers[headerIndex(headers, requested)];
  return headers.find(header => columnAliases.description.includes(lower(header)));
}

/** Choose the saved source column. Original descriptions are used for translation. */
export function spreadsheetTranslationRows(snapshot: SpreadsheetExportSnapshot, sourceColumn?: string) {
  if (snapshot.kind === "invoice" || snapshot.kind === undefined) {
    const column = sourceColumn ? invoiceColumn(snapshot, sourceColumn) : invoiceColumn(snapshot, "description");
    return column ? snapshot.lineItems.map((line, index) => ({ id: `row_${index + 2}`, text: String(column.value(line, index) ?? "") })) : [];
  }
  const columns = snapshot.workbook?.columns.map(column => column.header) ?? snapshot.table?.columns ?? [];
  const rows = snapshot.workbook?.rows ?? snapshot.table?.rows ?? [];
  const index = sourceColumn ? headerIndex(columns, sourceColumn) :
    columns.findIndex(header => columnAliases.description.includes(lower(header)));
  if (index < 0) return [];
  return rows.map((row, position) => ({ id: `row_${position + 2}`, text: row.some(subtotal) ? "" : String(row[index] ?? "") }));
}

export function spreadsheetEditWorksheet(snapshot: SpreadsheetExportSnapshot) {
  const invoice = snapshot.kind === "invoice" || snapshot.kind === undefined;
  const columns = invoice ? invoiceLineColumns(snapshot).map(column => column.header) :
    snapshot.workbook?.columns.map(column => column.header) ?? snapshot.table?.columns ?? [];
  return {
    name: invoice ? "Line items" : snapshot.workbook?.sheetName ?? "Conversation data",
    columns,
    semanticColumns: columns.map(header => ({ header, field: spreadsheetSortDiagnostic(snapshot, header) })),
    rows: invoice ? snapshot.lineItems.length : snapshot.workbook
      ? snapshot.workbook.rows.length + (snapshot.workbook.blankRows ?? 0) : snapshot.table?.rows.length ?? 0,
    sortRange: "data rows; headers, totals and subtotals are protected",
  };
}

/** Apply and verify each bounded operation before the caller can persist the new version. */
export async function executeSpreadsheetEdits(
  source: SpreadsheetExportSnapshot,
  plans: SpreadsheetEditPlan[],
  translate: (rows: ReturnType<typeof spreadsheetTranslationRows>, language: "zh" | "en" | "de") => Promise<string[]>,
  applied?: (operation: SpreadsheetEditPlan["kind"]) => void,
) {
  if (!plans.length || plans.length > 8) throw new SpreadsheetEditError("unsupported_edit", "Specify up to eight supported worksheet changes.");
  let current = source;
  for (const plan of plans) {
    let translations: string[] = [];
    if (plan.kind === "add-column" && plan.source) {
      const rows = spreadsheetTranslationRows(current, plan.sourceColumn);
      const existing = existingTranslationValues(current, plan);
      const populated = rows.filter((row, index) => row.text.trim() && !String(existing?.[index] ?? "").trim());
      if (!rows.some(row => row.text.trim())) throw new SpreadsheetEditError("missing_column", "I couldn't identify any product text to translate.");
      const translated = populated.length ? await translate(populated, plan.translateTo ?? "zh") : [];
      if (translated.length !== populated.length || translated.some(value => !value.trim()) ||
          (translated.length > 0 && plan.translateTo === "zh" && !translated.some(value => /\p{Script=Han}/u.test(value))))
        throw new SpreadsheetEditError("invalid_values", "The translations were incomplete or did not contain the requested language.");
      const byId = new Map(populated.map((row, index) => [row.id, translated[index]]));
      translations = populated.length ? rows.map((row, index) => String(existing?.[index] ?? "").trim() || byId.get(row.id) || "") : [];
    }
    const edited = applySpreadsheetEdit(current, plan, translations);
    validateSpreadsheetEdit(current, edited, [plan], translations);
    current = edited;
    applied?.(plan.kind);
  }
  return current;
}

export function validateSpreadsheetEdit(before: SpreadsheetExportSnapshot, after: SpreadsheetExportSnapshot, plans: SpreadsheetEditPlan[], translations?: string[]) {
  if (!plans.length || !isSpreadsheetExportSnapshot(after) ||
      JSON.stringify(before.sourceDocumentIds) !== JSON.stringify(after.sourceDocumentIds) ||
      JSON.stringify(before.records) !== JSON.stringify(after.records) ||
      JSON.stringify(before.fields) !== JSON.stringify(after.fields))
    throw new SpreadsheetEditError("invalid_values", "The requested edit did not preserve the saved workbook structure or source evidence.");

  // Replay against the parent. Compare complete rows, including values outside the edited column.
  let expected = before;
  for (const plan of plans) {
    let translated = translations;
    if (plan.kind === "add-column" && plan.source && translated === undefined) {
      // Compatibility for callers validating an already populated column.
      const invoice = after.lineItemColumns?.find(column => lower(column.header) === lower(plan.header));
      const rows = after.workbook?.rows ?? after.table?.rows;
      const column = spreadsheetEditWorksheet(after).columns.findIndex(header => lower(header) === lower(plan.header));
      const source = spreadsheetTranslationRows(expected, plan.sourceColumn);
      const finalSource = spreadsheetTranslationRows(after, plan.sourceColumn);
      const localized = invoice?.values ?? rows?.map(row => row[column]);
      const byText = new Map(finalSource.map((row, index) => [row.text, String(localized?.[index] ?? "")]));
      translated = source.map(row => byText.get(row.text) ?? "");
      if (source.some((row, index) => row.text.trim() && !translated![index].trim()))
        throw new SpreadsheetEditError("invalid_values", "The requested translation column is incomplete.");
    }
    expected = applySpreadsheetEdit(expected, plan, translated);
  }
  if (JSON.stringify(expected) !== JSON.stringify(after))
    throw new SpreadsheetEditError("invalid_values", "The requested edit did not match the verified worksheet data.");
  return true;
}
