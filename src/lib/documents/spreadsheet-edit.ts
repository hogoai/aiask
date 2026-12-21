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
  constructor(readonly code: "unsupported_edit" | "missing_column" | "duplicate_column" | "invalid_values", message: string) {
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
  const translate = /(?:translate|translation|翻译|中文名称|中文名|chinesisch|übertragen|übersetz|übersetzung)/iu.test(q);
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
  const sort = /(?:sort|order)\s+(?:the\s+)?(?:rows|items|products|table)?\s*(?:by|using)\s+["'“]?(.+?)["'”]?(?:\s+(ascending|descending|asc|desc))?(?:[.!?]|$)/iu.exec(q) ??
    /(?:按|根据)["'“]?(.+?)["'”]?(?:列)?(?:排序|排列)(?:.*?(降序|倒序|descending|desc|升序|正序|ascending|asc))?/u.exec(q) ??
    /(?:sortiere|ordne)\s+(?:die\s+)?(?:zeilen|einträge)?\s*(?:nach|anhand)\s+["'“]?(.+?)["'”]?(?:\s+(aufsteigend|absteigend))?(?:[.!?]|$)/iu.exec(q);
  if (sort) return { kind: "sort-rows", column: sort[1].trim(), direction: /(?:descending|desc|降序|倒序|absteigend)/iu.test(sort[2] ?? "") ? "desc" : "asc" };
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
      const sorted = rows.map((row, position) => ({ row, position })).sort((a, b) => compareCell(a.row[index] ?? "", b.row[index] ?? "") * (plan.direction === "asc" ? 1 : -1) || a.position - b.position).map(item => item.row);
      return { ...snapshot, table: { ...snapshot.table, rows: sorted } };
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
      const sorted = rows.map((row, position) => ({ row, position })).sort((a, b) => compareCell(a.row[index] ?? "", b.row[index] ?? "") * (plan.direction === "asc" ? 1 : -1) || a.position - b.position).map(item => item.row);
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
    const keyFor = (name: string) => allKeys.find(key => lower(displayed(key)) === lower(name) || lower(key) === lower(name));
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
      const key = keyFor(plan.column);
      if (!key) throw new SpreadsheetEditError("missing_column", `I couldn't find the column “${plan.column}”.`);
      const lineField = key === "quantity" ? "quantity" : key === "unitPrice" ? "unitPrice" : key === "amount" ? "amount" : key === "invoiceNumber" ? "invoiceNumber" : key === "description" ? "description" : null;
      const index = key.startsWith("extra:") ? Number(key.slice(6)) : -1;
      const order = snapshot.lineItems.map((_line, position) => position).sort((a, b) => {
        const left = index >= 0 ? extras[index]?.values[a] ?? "" : lineField ? snapshot.lineItems[a][lineField as keyof InvoiceExportLine] as string | number | null : "";
        const right = index >= 0 ? extras[index]?.values[b] ?? "" : lineField ? snapshot.lineItems[b][lineField as keyof InvoiceExportLine] as string | number | null : "";
        return compareCell(left, right) * (plan.direction === "asc" ? 1 : -1) || a - b;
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

