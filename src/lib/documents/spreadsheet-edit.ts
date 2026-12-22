import type { SpreadsheetColumnSpec, SpreadsheetExportSnapshot } from "./spreadsheet-contracts";
import type { InvoiceExportLine } from "./invoice-export";
import { add, decimalNumber, parseCurrencyAmount, roundCurrency } from "../tools/calculator";

export type SpreadsheetEditPlan =
  | { kind: "add-column"; header: string; source?: "product-description"; translateTo?: "zh" | "en" | "de" }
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

function parseSortPlan(q: string): SpreadsheetEditPlan | null {
  const descending = /(?:highest\s+to\s+lowest|largest\s+to\s+smallest|descending|desc\b|from\s+high\s+to\s+low|降序|倒序|从高到低|由高到低|absteigend|größten\s+zum\s+kleinsten|von\s+hoch\s+nach\s+niedrig)/iu.test(q);
  const ascending = /(?:lowest\s+to\s+highest|smallest\s+to\s+largest|ascending|asc\b|from\s+low\s+to\s+high|升序|正序|从低到高|由低到高|aufsteigend|von\s+niedrig\s+nach\s+hoch)/iu.test(q);
  const explicitUnit = /(?:unit\s+price|price\s+per\s+(?:item|unit)|per-item\s+price|single-item\s+price|einzelpreis|stückpreis|单价|每件价格)/iu.test(q);
  const explicitLineAmount = /(?:line[- ](?:item\s+)?amount|printed\s+amount|calculated\s+amount|line\s+total|item\s+total|total\s+price|gross\s+line|gesamtpreis|positionsbetrag|zeilensumme|原文金额|计算金额|行金额|商品总价|总价)/iu.test(q);
  const genericSort = /(?:sort|order|rank|排序|排列|sortiere|ordne)/iu.test(q);
  if (!genericSort) return null;
  let column: string | undefined;
  if (explicitUnit) column = "Unit price";
  else if (explicitLineAmount) column = "Printed amount";
  else if (/(?:product|item|商品|产品|物品|produkt|artikel).{0,30}(?:price|prices|preis|preise|cost|价格|价钱)|(?:price|prices|preis|preise|cost|价格|价钱).{0,30}(?:product|item|商品|产品|物品|produkt|artikel)/iu.test(q)) column = "Unit price";
  else {
    const match = /(?:sort|order|rank)\s+(?:the\s+)?(?:rows|items|products|table)?\s*(?:by|using|on)\s+["'“]?(.+?)["'”]?(?:\s+(?:from\s+highest\s+to\s+lowest|from\s+lowest\s+to\s+highest|highest\s+to\s+lowest|lowest\s+to\s+highest|descending|ascending|desc|asc))?(?:[.!?]|$)/iu.exec(q) ??
      /(?:按|根据)["'“]?(.+?)["'”]?(?:列)?(?:排序|排列)/u.exec(q) ??
      /(?:sortiere|ordne)\s+(?:die\s+)?(?:zeilen|einträge)?\s*(?:nach|anhand)\s+["'“]?(.+?)["'”]?(?:\s+(?:aufsteigend|absteigend))?(?:[.!?]|$)/iu.exec(q);
    column = match?.[1]?.trim();
  }
  if (!column || column.length > 80) return null;
  return { kind: "sort-rows", column, direction: descending && !ascending ? "desc" : "asc" };
}

function detectedLanguage(q: string): "zh" | "de" | "en" {
  if (/\p{Script=Han}/u.test(q)) return "zh";
  if (/\b(?:bitte|spalte|arbeitsmappe|tabelle|produkt|hinzu|übersetz|sortier|umbenenn)\b|[äöüß]/iu.test(q)) return "de";
  return "en";
}

export function parseSpreadsheetEditPlan(message: string): SpreadsheetEditPlan | null {
  const q = norm(message);
  const language = detectedLanguage(q);
  const targetLanguage = /(?:chinese|中文|中国语|中国語|chinesisch|auf chinesisch)/iu.test(q) ? "zh" as const
    : /(?:german|deutsch|德语)/iu.test(q) ? "de" as const
      : /(?:english|英文|英语|englisch)/iu.test(q) ? "en" as const : undefined;
  const product = /(?:product|item|description|name|商品|产品|物品|名称|produkt|artikel|bezeichnung)/iu.test(q);
  const translate = /(?:translate|translation|translated|chinese|中文名称|中文名|翻译|chinesisch|übertragen|übersetz|übersetzung)/iu.test(q);
  const addColumn = /(?:add|insert|append|create).{0,80}(?:column|field)|(?:column|field).{0,80}(?:add|insert|append|create)|(?:增加|添加|插入|新增|补充).{0,32}(?:列|字段)|(?:列|字段).{0,32}(?:增加|添加|插入|新增)|(?:füge|füg|ergänze|hinzufügen).{0,80}(?:spalte|feld)|(?:spalte|feld).{0,80}(?:hinzu|ergänzen)/iu.test(q);
  if (targetLanguage && product && translate && (addColumn || /(?:add|create|translate|翻译|增加|添加|新增|übersetz)/iu.test(q))) {
    const header = targetLanguage === "zh" ? (language === "zh" ? "商品中文名称" : "Chinese product name")
      : targetLanguage === "de" ? "German product name" : "English product name";
    return { kind: "add-column", header, source: "product-description", translateTo: targetLanguage };
  }
  if (addColumn) {
    const patterns = [
      /(?:add|insert|append|create)(?:\s+(?:a|an|another|one|new|additional|extra))*\s+(?:column|field)(?:\s+(?:named|called|for|with))?\s+["'“]?(.+?)["'”]?(?:\s+(?:to|after|before|in|into)\b|\s*$|[.!?。！？])/iu,
      /(?:增加|添加|插入|新增|补充)(?:一|一个|一个新的)?(?:列|字段)(?:名为|叫做|名称为|用于)?["'“]?(.+?)["'”]?(?:到|至|并|，|。|$)/u,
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
  const total = /(?:add|calculate|include|show|sum).{0,60}(?:total|sum)\s+(?:for|of|in)\s+["'“]?(.+?)["'”]?(?:[.!?]|$)|(?:total|sum)\s+(?:the|all)?\s*["'“]?(.+?)["'”]?\s*(?:column)?/iu.exec(q) ??
    /(?:对|把)["'“]?(.+?)["'”]?(?:列)?(?:求和|加总|合计)/u.exec(q) ??
    /(?:summe|gesamt|addiere).{0,50}["'“]?(.+?)["'”]?(?:spalte|feld)?(?:[.!?]|$)/iu.exec(q);
  if (total) return { kind: "add-total", column: (total[1] ?? total[2]).trim() };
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

/** Parse a bounded compound request into application-supported operations. */
export function parseSpreadsheetEditPlans(message: string): SpreadsheetEditPlan[] {
  const first = parseSpreadsheetEditPlan(message);
  if (!first) return [];
  const plans = [first];
  if (first.kind === "add-column") {
    const sort = parseSortPlan(norm(message));
    if (sort) plans.push(sort);
  }
  return plans;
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

function compareNumericCell(left: string | number | null, right: string | number | null) {
  const leftNumber = typeof left === "number" ? left : typeof left === "string" ? numberValue(left) : null;
  const rightNumber = typeof right === "number" ? right : typeof right === "string" ? numberValue(right) : null;
  if (leftNumber === null || rightNumber === null) throw new SpreadsheetEditError("invalid_values", "Some values in the requested numeric column could not be sorted safely.");
  return leftNumber - rightNumber;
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

export function applySpreadsheetEdit(snapshot: SpreadsheetExportSnapshot, plan: SpreadsheetEditPlan, values: string[] = []) {
  if (plan.kind === "add-column") {
    if (snapshot.kind === "invoice" || snapshot.kind === undefined) {
      const current = snapshot.lineItemColumns ?? [];
      if (current.some(column => lower(column.header) === lower(plan.header))) throw new SpreadsheetEditError("duplicate_column", "That workbook column already exists.");
      if (plan.source && values.length !== snapshot.lineItems.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved receipt rows.");
      return { ...snapshot, lineItemColumns: [...current, { header: plan.header, values: snapshot.lineItems.map((_row, index) => values[index] ?? ""), type: "text" as const }] };
    }
    if (snapshot.kind === "table" && snapshot.table) {
      if (snapshot.table.columns.some(header => lower(header) === lower(plan.header))) throw new SpreadsheetEditError("duplicate_column", "That workbook column already exists.");
      if (plan.source && values.length !== snapshot.table.rows.length) throw new SpreadsheetEditError("invalid_values", "The translated values did not match the saved workbook rows.");
      return { ...snapshot, table: { ...snapshot.table, columns: [...snapshot.table.columns, plan.header], rows: snapshot.table.rows.map((row, index) => [...row, values[index] ?? ""]) } };
    }
    if ((snapshot.kind === "custom" || snapshot.kind === "template") && snapshot.workbook) {
      const workbook = snapshot.workbook;
      const headers = workbook.columns.map(column => column.header);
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
      const index = headerIndex(columns, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const numeric = isNumericColumn(columns[index]);
      const detail = rows.filter(row => !/^(?:total|sum|summe|合计|总计)$/iu.test(String(row[0] ?? "").trim()));
      const totals = rows.filter(row => /^(?:total|sum|summe|合计|总计)$/iu.test(String(row[0] ?? "").trim()));
      const sorted = detail.map((row, position) => ({ row, position })).sort((a, b) =>
        (numeric ? compareNumericCell(a.row[index] ?? null, b.row[index] ?? null) : compareCell(a.row[index] ?? "", b.row[index] ?? "")) *
        (plan.direction === "asc" ? 1 : -1) || a.position - b.position).map(item => item.row);
      return { ...snapshot, table: { ...snapshot.table, rows: [...sorted, ...totals] } };
    }
    if (plan.kind === "add-total") {
      const index = headerIndex(columns, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const values = rows.map(row => parseCurrencyAmount(String(row[index] ?? "")));
      const validValues = values.filter((value): value is NonNullable<typeof value> => value !== null);
      if (!validValues.length || validValues.length !== values.length) throw new SpreadsheetEditError("invalid_values", "I couldn't calculate a complete total from that column.");
      const sum = decimalNumber(roundCurrency(validValues.reduce((total, value) => add(total, value), { coefficient: BigInt(0), scale: 0 })));
      return { ...snapshot, table: { ...snapshot.table, rows: [...rows, columns.map((_column, i) => i === index ? sum.toFixed(2) : i === 0 ? "Total" : "")] } };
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
      return { ...snapshot, workbook: { ...workbook, columns: workbook.columns.map((column, i) => i === index ? { ...column, header: plan.to } : column) } };
    }
    if (plan.kind === "reorder-column") {
      const from = headerIndex(headers, plan.column); const target = headerIndex(headers, plan.reference);
      if (from < 0 || target < 0) throw new SpreadsheetEditError("missing_column", "I couldn't match both requested columns.");
      const order = headers.map((_header, index) => index).filter(index => index !== from);
      order.splice(Math.max(0, order.indexOf(target) + (plan.position === "after" ? 1 : 0)), 0, from);
      return { ...snapshot, workbook: { ...workbook, columns: order.map(index => workbook.columns[index]), rows: rows.map(row => order.map(index => row[index] ?? null)) } };
    }
    if (plan.kind === "sort-rows") {
      const index = headerIndex(headers, plan.column);
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const numeric = isNumericColumn(headers[index]);
      const sorted = rows.map((row, position) => ({ row, position })).sort((a, b) =>
        (numeric ? compareNumericCell(a.row[index] ?? null, b.row[index] ?? null) : compareCell(a.row[index] ?? "", b.row[index] ?? "")) *
        (plan.direction === "asc" ? 1 : -1) || a.position - b.position).map(item => item.row);
      return { ...snapshot, workbook: { ...workbook, rows: sorted } };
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
    const baseKeys = ["document", "invoiceNumber", "description", "quantity", "unitPrice", "amount", "calculatedAmount", "difference", "validationStatus", "reviewNote"];
    const baseHeaders: Record<string, string[]> = {
      document: ["Document", "文件", "Dokument"], invoiceNumber: ["Invoice number", "发票号码", "Belegnummer"], description: ["Description", "说明", "Beschreibung"],
      quantity: ["Quantity", "数量", "Menge"], unitPrice: ["Unit price", "单价", "Einzelpreis"], amount: ["Printed amount", "原文金额", "Betrag"],
      calculatedAmount: ["Calculated amount", "计算金额", "Berechneter Betrag"], difference: ["Difference", "差额", "Differenz"],
      validationStatus: ["Validation status", "核验状态", "Prüfstatus"], reviewNote: ["Review notes", "核对说明", "Prüfhinweis"],
    };
    const displayed = (key: string) => snapshot.lineItemHeaderOverrides?.[key] ?? (extras[Number(key.slice(6))]?.header ??
      (baseHeaders[key] ?? [key])[snapshot.language === "en" ? 0 : snapshot.language === "zh" ? 1 : 2]);
    const allKeys = [...baseKeys, ...extras.map((_column, index) => `extra:${index}`)];
    const keyFor = (name: string) => {
      const exact = allKeys.find(key => lower(displayed(key)) === lower(name) || lower(key) === lower(name));
      if (exact) return exact;
      const normalized = lower(name);
      if (/(?:unit\s*price|price\s+per\s+(?:item|unit)|einzelpreis|stückpreis|单价|每件价格)/iu.test(normalized)) return "unitPrice";
      if (/(?:printed\s*amount|line\s*amount|line\s*total|item\s*total|total\s*price|gesamtpreis|positionsbetrag|zeilensumme|原文金额|行金额|商品总价|总价)/iu.test(normalized)) return "amount";
      if (/(?:calculated\s*amount|计算金额)/iu.test(normalized)) return "calculatedAmount";
      if (/(?:quantity|menge|数量)/iu.test(normalized)) return "quantity";
      if (/(?:product|item|description|produkt|artikel|商品|产品|物品|说明)/iu.test(normalized)) return "description";
      if (/^(?:price|prices|preis|preise|价格)$/iu.test(normalized)) return "unitPrice";
      if (/^(?:amount|betrag|金额)$/iu.test(normalized)) return "amount";
      return undefined;
    };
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
      const order = [...(snapshot.lineItemColumnOrder?.length ? snapshot.lineItemColumnOrder : allKeys)].filter(item => item !== key);
      order.splice(Math.max(0, order.indexOf(reference) + (plan.position === "after" ? 1 : 0)), 0, key);
      return { ...snapshot, lineItemColumnOrder: order };
    }
    if (plan.kind === "sort-rows") {
      if (/^(?:amount|betrag|金额)$/iu.test(lower(plan.column)) && snapshot.lineItems.some(item => item.calculatedAmount !== undefined))
        throw new SpreadsheetEditError("ambiguous_column", "This workbook has both printed and calculated amounts. Should I sort by the printed amount or the calculated amount?");
      const key = keyFor(plan.column);
      if (!key) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const lineField = key === "quantity" ? "quantity" : key === "unitPrice" ? "unitPrice" : key === "amount" ? "amount" :
        key === "calculatedAmount" ? "calculatedAmount" : key === "difference" ? "difference" :
          key === "invoiceNumber" ? "invoiceNumber" : key === "description" ? "description" : null;
      const index = key.startsWith("extra:") ? Number(key.slice(6)) : -1;
      const numeric = index >= 0 ? extras[index]?.type !== "text" || isNumericColumn(extras[index]?.header ?? "") :
        !!lineField && lineField !== "invoiceNumber" && lineField !== "description";
      const order = snapshot.lineItems.map((_line, position) => position).sort((a, b) => {
        const left = index >= 0 ? extras[index]?.values[a] ?? "" : lineField ? snapshot.lineItems[a][lineField as keyof InvoiceExportLine] as string | number | null : "";
        const right = index >= 0 ? extras[index]?.values[b] ?? "" : lineField ? snapshot.lineItems[b][lineField as keyof InvoiceExportLine] as string | number | null : "";
        return (numeric ? compareNumericCell(left, right) : compareCell(left, right)) * (plan.direction === "asc" ? 1 : -1) || a - b;
      });
      return { ...snapshot, lineItems: order.map(index => snapshot.lineItems[index]), lineItemColumns: extras.map(column => ({ ...column, values: order.map(index => column.values[index] ?? "") })) };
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

function financialSignature(line: InvoiceExportLine) {
  return JSON.stringify([line.description, line.quantity, line.unitPrice, line.amount, line.calculatedAmount ?? null,
    line.difference ?? null, line.validationStatus ?? null, line.reviewNote ?? null, line.document, line.invoiceNumber]);
}

function invoiceSortValue(snapshot: SpreadsheetExportSnapshot, name: string, index: number) {
  const q = lower(name);
  if (/(?:unit\s*price|price\s+per|einzelpreis|stückpreis|单价|每件价格|^price$|^prices$)/iu.test(q)) return snapshot.lineItems[index].unitPrice;
  if (/(?:calculated\s*amount|计算金额)/iu.test(q)) return snapshot.lineItems[index].calculatedAmount ?? null;
  if (/(?:difference|差额|differenz)/iu.test(q)) return snapshot.lineItems[index].difference ?? null;
  if (/(?:printed\s*amount|line\s*amount|line\s*total|item\s*total|total\s*price|gesamtpreis|positionsbetrag|zeilensumme|原文金额|行金额|商品总价|总价|^amount$|^betrag$)/iu.test(q)) return snapshot.lineItems[index].amount;
  if (/(?:quantity|menge|数量)/iu.test(q)) return snapshot.lineItems[index].quantity;
  const extra = snapshot.lineItemColumns?.find(column => lower(column.header) === q);
  if (extra) return extra.values[index] ?? null;
  const line = snapshot.lineItems[index];
  if (lower(name) === "description" || lower(name) === "product") return line.description;
  return null;
}

function rowCells(snapshot: SpreadsheetExportSnapshot) {
  if (snapshot.kind === "table" && snapshot.table) return { columns: snapshot.table.columns, rows: snapshot.table.rows };
  if ((snapshot.kind === "custom" || snapshot.kind === "template") && snapshot.workbook)
    return { columns: snapshot.workbook.columns.map(column => column.header), rows: snapshot.workbook.rows.map(row => row.map(value => value === null ? "" : String(value))) };
  return null;
}

/** Fail closed unless the requested edit is visibly represented in the validated snapshot. */
export function validateSpreadsheetEdit(before: SpreadsheetExportSnapshot, after: SpreadsheetExportSnapshot, plans: SpreadsheetEditPlan[]) {
  if (!plans.length || before.kind !== after.kind || before.sourceDocumentIds.join(",") !== after.sourceDocumentIds.join(","))
    throw new SpreadsheetEditError("invalid_values", "The workbook change did not preserve its source and structure.");
  const isInvoice = before.kind === "invoice" || before.kind === undefined;
  if (isInvoice) {
    if (JSON.stringify(before.records) !== JSON.stringify(after.records) || JSON.stringify(before.fields) !== JSON.stringify(after.fields) ||
        before.lineItems.length !== after.lineItems.length)
      throw new SpreadsheetEditError("invalid_values", "The edit changed saved receipt evidence or row count.");
    const sortedRequested = plans.some(plan => plan.kind === "sort-rows");
    if (sortedRequested) {
      const priorColumns = before.lineItemColumns ?? [];
      const columnMap = priorColumns.map(column => {
        const rename = plans.find(plan => plan.kind === "rename-column" && lower(plan.from) === lower(column.header));
        const desired = rename?.kind === "rename-column" ? rename.to : column.header;
        return after.lineItemColumns?.findIndex(item => lower(item.header) === lower(desired)) ?? -1;
      });
      if (columnMap.some(index => index < 0)) throw new SpreadsheetEditError("invalid_values", "A saved workbook column was lost during sorting.");
      const beforeRows = before.lineItems.map((line, index) => JSON.stringify([financialSignature(line), ...priorColumns.map(column => column.values[index] ?? null)]));
      const afterRows = after.lineItems.map((line, index) => JSON.stringify([financialSignature(line), ...columnMap.map(columnIndex => after.lineItemColumns?.[columnIndex]?.values[index] ?? null)]));
      if ([...beforeRows].sort().join("\n") !== [...afterRows].sort().join("\n"))
        throw new SpreadsheetEditError("invalid_values", "Sorting changed or detached saved product values.");
    } else if (JSON.stringify(before.lineItems) !== JSON.stringify(after.lineItems)) {
      throw new SpreadsheetEditError("invalid_values", "The edit changed saved receipt line items.");
    }
    for (const plan of plans) {
      if (plan.kind === "add-column") {
        const column = after.lineItemColumns?.find(item => lower(item.header) === lower(plan.header));
        if (!column || column.values.length !== after.lineItems.length || (plan.source &&
          after.lineItems.some((line, index) => line.description.trim() && !(column.values[index] ?? "").toString().trim())))
          throw new SpreadsheetEditError("invalid_values", "The requested product-name column was not populated for every saved product row.");
      }
      if (plan.kind === "sort-rows") {
        for (let index = 1; index < after.lineItems.length; index++) {
          const previous = invoiceSortValue(after, plan.column, index - 1);
          const current = invoiceSortValue(after, plan.column, index);
          if (previous === null || current === null || typeof previous === "string" || typeof current === "string")
            throw new SpreadsheetEditError("invalid_values", "The requested invoice sort field is not a complete numeric column.");
          if (plan.direction === "asc" ? previous > current : previous < current)
            throw new SpreadsheetEditError("invalid_values", "The requested invoice rows are not sorted in the requested direction.");
        }
      }
    }
    return true;
  }
  const prior = rowCells(before);
  const next = rowCells(after);
  if (!prior || !next) throw new SpreadsheetEditError("invalid_values", "The edited workbook structure could not be verified.");
  if (prior.rows.length !== next.rows.length) throw new SpreadsheetEditError("invalid_values", "The edit changed the number of saved product rows.");
  const hasSort = plans.some(plan => plan.kind === "sort-rows");
  const priorRows = prior.rows.map(row => JSON.stringify(row));
  const nextRows = next.rows.map(row => JSON.stringify(row));
  if (!hasSort && plans.every(plan => plan.kind !== "add-column") && priorRows.join("\n") !== nextRows.join("\n"))
    throw new SpreadsheetEditError("invalid_values", "The edit changed saved workbook rows.");
  for (const plan of plans) {
    if (plan.kind === "add-column") {
      const columnIndex = next.columns.findIndex(header => lower(header) === lower(plan.header));
      if (columnIndex < 0 || (plan.source && next.rows.some(row => String(row[columnIndex] ?? "").trim() === "")))
        throw new SpreadsheetEditError("invalid_values", "The requested column or translated values are missing.");
      const projected = next.rows.map(row => row.filter((_value, index) => index !== columnIndex).map(String));
      const originalRows = prior.rows.map(row => row.map(String));
      if ([...projected.map(row => JSON.stringify(row))].sort().join("\n") !== [...originalRows.map(row => JSON.stringify(row))].sort().join("\n"))
        throw new SpreadsheetEditError("invalid_values", "The new column edit changed existing workbook values.");
    }
    if (plan.kind === "sort-rows") {
      const index = next.columns.findIndex(header => lower(header) === lower(plan.column));
      if (index < 0) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const sortedRows = next.rows.filter(row => !/^(?:total|sum|summe|合计|总计)$/iu.test(String(row[0] ?? "").trim()));
      for (let row = 1; row < sortedRows.length; row++) {
        const left = isNumericColumn(next.columns[index]) ? numberValue(String(sortedRows[row - 1][index] ?? "")) : String(sortedRows[row - 1][index] ?? "");
        const right = isNumericColumn(next.columns[index]) ? numberValue(String(sortedRows[row][index] ?? "")) : String(sortedRows[row][index] ?? "");
        if (typeof left === "number" && typeof right === "number" && (plan.direction === "asc" ? left > right : left < right))
          throw new SpreadsheetEditError("invalid_values", "The requested workbook rows are not sorted in the requested direction.");
        if (typeof left === "string" && typeof right === "string" && (plan.direction === "asc" ? left.localeCompare(right) > 0 : left.localeCompare(right) < 0))
          throw new SpreadsheetEditError("invalid_values", "The requested workbook rows are not sorted in the requested direction.");
      }
      const priorColumnIndices = prior.columns.map(header => next.columns.findIndex(candidate => lower(candidate) === lower(header)));
      if (priorColumnIndices.some(columnIndex => columnIndex < 0)) throw new SpreadsheetEditError("invalid_values", "A saved workbook column was lost during sorting.");
      const beforeSorted = [...prior.rows.map(row => JSON.stringify(row.map(String)))].sort().join("\n");
      const afterSorted = [...next.rows.map(row => JSON.stringify(priorColumnIndices.map(columnIndex => String(row[columnIndex] ?? ""))))].sort().join("\n");
      if (beforeSorted !== afterSorted) throw new SpreadsheetEditError("invalid_values", "Sorting changed or removed saved workbook rows.");
    }
  }
  return true;
}
