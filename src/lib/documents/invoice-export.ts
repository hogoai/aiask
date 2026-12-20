import "server-only";
import * as XLSX from "xlsx";
import type { PersistedDocumentAnalysis } from "./conversation-context";
import { isSpreadsheetExportSnapshot, type InvoiceExportField, type InvoiceExportLine, type InvoiceExportRecord, type SpreadsheetExportSnapshot, type SpreadsheetPreview } from "./spreadsheet-contracts";
export type { InvoiceExportField, InvoiceExportLine, InvoiceExportRecord, SpreadsheetExportSnapshot, SpreadsheetPreview } from "./spreadsheet-contracts";

function value(fields: Record<string, string>, ...keys: string[]) {
  const index = new Map(Object.entries(fields).map(([key, item]) => [key.normalize("NFKC").toLocaleLowerCase().replace(/[_\s-]+/g, " ").trim(), item.trim()]));
  for (const key of keys) {
    const found = index.get(key.normalize("NFKC").toLocaleLowerCase().replace(/[_\s-]+/g, " ").trim());
    if (found && !/^(?:unknown|n\/a|not applicable|null|-|none)$/i.test(found)) return found.slice(0, 500);
  }
  return "";
}

export function parseDocumentAmount(raw: string) {
  let text = raw.normalize("NFKC").trim();
  if (!text || text.length > 100) return null;
  const negative = /^\s*\(.*\)\s*$/.test(text) || /^\s*-/.test(text);
  text = text.replace(/[()]/g, "").replace(/[^\d.,]/g, "");
  if (!/\d/.test(text)) return null;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? "," : ".";
    const group = decimal === "," ? "." : ",";
    text = text.split(group).join("");
    if (decimal === ",") text = text.replace(",", ".");
  } else if (comma >= 0) {
    const tail = text.length - comma - 1;
    text = tail === 3 && comma > 0 ? text.replace(/,/g, "") : text.replace(",", ".");
  } else if (dot >= 0) {
    const tail = text.length - dot - 1;
    if (tail === 3 && dot > 0) text = text.replace(/\./g, "");
  }
  const number = Number(text);
  return Number.isFinite(number) ? (negative ? -Math.abs(number) : number) : null;
}

function parseQuantity(raw?: string) {
  if (!raw) return null;
  const result = parseDocumentAmount(raw);
  return result !== null && result >= 0 ? result : null;
}

function isIsoDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function normalizeDocumentDate(rawValue: string) {
  const raw = rawValue.trim();
  if (isIsoDate(raw)) return raw;
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(raw);
  if (!match) return raw.slice(0, 100);
  const [, dayText, monthText, yearText] = match;
  const day = Number(dayText), month = Number(monthText), year = Number(yearText);
  const iso = `${yearText}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const date = new Date(Date.UTC(year, month - 1, day));
  return day >= 1 && day <= 31 && month >= 1 && month <= 12 && date.getUTCFullYear() === year && isIsoDate(iso)
    ? iso : raw.slice(0, 100);
}

const labels = {
  en: { document: "Document", type: "Document type", issuer: "Issuer", number: "Invoice number", date: "Invoice date", description: "Description", quantity: "Quantity", unitPrice: "Unit price", net: "Net amount", vat: "VAT", gross: "Gross amount", currency: "Currency", payment: "Payment status", outstanding: "Outstanding amount", field: "Field", value: "Value", origin: "Origin", review: "Review", amount: "Amount", lineItems: "Line items", arithmetic: "Arithmetic or coverage review" },
  de: { document: "Dokument", type: "Dokumenttyp", issuer: "Aussteller", number: "Rechnungsnummer", date: "Rechnungsdatum", description: "Beschreibung", quantity: "Menge", unitPrice: "Stückpreis", net: "Nettobetrag", vat: "MwSt.", gross: "Bruttobetrag", currency: "Währung", payment: "Zahlungsstatus", outstanding: "Offener Betrag", field: "Feld", value: "Wert", origin: "Quelle", review: "Prüfung", amount: "Betrag", lineItems: "Positionen", arithmetic: "Prüfung von Summen und Seiten" },
  zh: { document: "文件", type: "文件类型", issuer: "开具方", number: "发票号码", date: "开票日期", description: "说明", quantity: "数量", unitPrice: "单价", net: "未税金额", vat: "增值税", gross: "总金额", currency: "币种", payment: "付款状态", outstanding: "未付金额", field: "字段", value: "内容", origin: "来源", review: "核对", amount: "金额", lineItems: "明细", arithmetic: "金额或页数核对" },
} as const;

function warningsFor(document: PersistedDocumentAnalysis, record: InvoiceExportRecord, lineItems: InvoiceExportLine[]) {
  const warnings = [...document.risks.slice(0, 4)];
  const pageRefs = Array.from(document.coverage.matchAll(/Page\s+(\d+)\/(\d+)/gi), match => ({ page: Number(match[1]), total: Number(match[2]) }));
  if (pageRefs.length) {
    const total = Math.max(...pageRefs.map(item => item.total));
    const covered = new Set(pageRefs.map(item => item.page));
    if (covered.size < total) warnings.push(`Only ${covered.size} of ${total} document pages were analyzed.`);
  }
  if (record.netAmount !== null && record.vat !== null && record.grossAmount !== null &&
    Math.abs(record.netAmount + record.vat - record.grossAmount) > 0.02) {
    warnings.push("AIASK arithmetic check: net amount plus VAT does not match the extracted gross amount. Values were not changed.");
  }
  for (const line of lineItems.filter(item => item.quantity !== null && item.unitPrice !== null && item.amount !== null)) {
    if (Math.abs(line.quantity! * line.unitPrice! - line.amount!) > 0.02) {
      warnings.push(`AIASK arithmetic check: quantity × unit price does not match an extracted line amount in ${document.title}.`);
      break;
    }
  }
  if (record.outstandingAmount !== null && record.grossAmount !== null && record.outstandingAmount > record.grossAmount + 0.02) {
    warnings.push("AIASK arithmetic check: outstanding amount is greater than gross amount. Values were not changed.");
  }
  const missing = [
    ["issuer", record.issuer], ["invoice number", record.invoiceNumber], ["invoice date", record.invoiceDate],
    ["description", record.description], ["gross amount", record.grossAmount], ["currency", record.currency],
  ].filter(([, item]) => item === "" || item === null).map(([key]) => key);
  if (missing.length) warnings.push(`Not present in the analysis and left blank: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}.`);
  return warnings;
}

export function buildInvoiceExport(documents: readonly PersistedDocumentAnalysis[], now = new Date(), language: "en" | "zh" | "de" = "en"): SpreadsheetExportSnapshot | null {
  if (!documents.length || documents.some(document => !document.exists || !document.id || !Object.keys(document.fields).length)) return null;
  const records: InvoiceExportRecord[] = [];
  const lines: InvoiceExportLine[] = [];
  const fields: InvoiceExportField[] = [];
  const warnings: string[] = [];

  for (const document of documents) {
    const type = value(document.fields, "document type", "type");
    const invoiceNumber = value(document.fields, "invoice number", "reference number", "receipt number");
    const grossText = value(document.fields, "gross amount", "total", "amount");
    const invoiceLike = /invoice|bill|rechnung|receipt|quittung|kassenbon|expense|账单|发票|收据|小票/i.test(type) || Boolean(invoiceNumber || grossText);
    if (!invoiceLike) return null;
    const dateText = value(document.fields, "invoice date", "date");
    const record: InvoiceExportRecord = {
      document: document.title.slice(0, 180), documentType: type,
      issuer: value(document.fields, "issuer", "merchant", "vendor"), invoiceNumber,
      invoiceDate: normalizeDocumentDate(dateText),
      description: value(document.fields, "description", "product", "required action"),
      quantity: parseQuantity(value(document.fields, "quantity")),
      unitPrice: parseDocumentAmount(value(document.fields, "unit price")),
      netAmount: parseDocumentAmount(value(document.fields, "net amount", "subtotal")),
      vat: parseDocumentAmount(value(document.fields, "vat", "tax", "sales tax")),
      grossAmount: parseDocumentAmount(grossText),
      currency: value(document.fields, "currency"),
      paymentStatus: value(document.fields, "payment status", "payment"),
      outstandingAmount: parseDocumentAmount(value(document.fields, "outstanding amount", "balance due")),
    };
    records.push(record);
    const docLines = document.lineItems.length ? document.lineItems.map(item => ({
      document: record.document, invoiceNumber: record.invoiceNumber, description: item.description.slice(0, 240),
      quantity: parseQuantity(item.quantity), unitPrice: parseDocumentAmount(item.unitPrice ?? ""), amount: parseDocumentAmount(item.amount ?? ""),
    })) : record.description ? [{ document: record.document, invoiceNumber: record.invoiceNumber,
      description: record.description, quantity: record.quantity, unitPrice: record.unitPrice, amount: record.netAmount ?? record.grossAmount }] : [];
    lines.push(...docLines);
    for (const [label, raw] of Object.entries(document.fields)) {
      fields.push({ document: record.document, field: label.slice(0, 100), value: raw.slice(0, 500),
        origin: "AI-extracted from source", review: "Verify against the original document." });
    }
    const documentWarnings = warningsFor(document, record, docLines);
    warnings.push(...documentWarnings.map(item => `${record.document}: ${item}`));
  }

  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  return { version: 1, kind: "invoice", language, fileName: `AIASK-invoice-summary-${date}.xlsx`,
    sourceDocumentIds: [...new Set(documents.map(document => document.id))], records, lineItems: lines,
    fields, warnings: [...new Set(warnings)].slice(0, 20) };
}

export function previewInvoiceExport(snapshot: SpreadsheetExportSnapshot, requestMessageId: string): SpreadsheetPreview {
  if (snapshot.kind === "table" && snapshot.table) {
    return { kind: "table", totalRows: snapshot.table.rows.length, fileName: snapshot.fileName, requestMessageId,
      columns: snapshot.table.columns, rows: snapshot.table.rows.slice(0, 5), warnings: snapshot.warnings };
  }
  const label = labels[snapshot.language];
  const columns = [label.document, label.number, label.date, label.issuer, label.gross, label.currency];
  const rows = snapshot.records.map(record => [record.document, record.invoiceNumber, record.invoiceDate,
    record.issuer, record.grossAmount === null ? "" : record.grossAmount.toFixed(2), record.currency]);
  return { kind: "invoice", totalRows: rows.length, fileName: snapshot.fileName, requestMessageId, columns, rows, warnings: snapshot.warnings };
}

function markdownCells(line: string) {
  const text = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  let escaped = false;
  for (const character of text) {
    if (escaped) { cell += character; escaped = false; }
    else if (character === "\\") escaped = true;
    else if (character === "|") { cells.push(cell.trim()); cell = ""; }
    else cell += character;
  }
  cells.push(cell.trim());
  return cells.map(value => value.replace(/<br\s*\/?\s*>/gi, " / ").replace(/\\([*_`])/g, "$1").replace(/\*\*(.*?)\*\*/g, "$1").slice(0, 500));
}

function markdownSeparator(line: string, columns: number) {
  const cells = markdownCells(line);
  return cells.length === columns && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

function numberedRows(content: string, language: "en" | "zh" | "de") {
  const rows = content.split(/\r?\n/).flatMap(line => {
    const match = /^\s*(\d{1,3})[.)、）]\s*(.+?)\s*$/.exec(line);
    if (!match) return [];
    const body = match[2].replace(/\*\*(.*?)\*\*/g, "$1");
    const split = /^(.{1,120}?)(?:\s*[:：—–]\s*)(.{1,380})$/.exec(body);
    return [{ number: match[1], item: (split?.[1] ?? body).trim().slice(0, 500), detail: split?.[2]?.trim().slice(0, 500) ?? "" }];
  }).slice(0, 100);
  if (rows.length < 2) return null;
  const detailed = rows.some(row => row.detail);
  const columns = language === "zh" ? (detailed ? ["序号", "事项", "简要说明"] : ["序号", "事项"])
    : language === "de" ? (detailed ? ["Nr.", "Punkt", "Beschreibung"] : ["Nr.", "Punkt"])
      : (detailed ? ["No.", "Item", "Description"] : ["No.", "Item"]);
  return { name: "Conversation table", columns,
    rows: rows.map(row => detailed ? [row.number, row.item, row.detail] : [row.number, row.item]) };
}

/** Convert an already-present conversation table or numbered list without changing its facts. */
export function buildConversationTableExport(content: string, now = new Date(), language: "en" | "zh" | "de" = "en",
  sourceDocumentIds: string[] = []): SpreadsheetExportSnapshot | null {
  const lines = content.slice(0, 30_000).split(/\r?\n/);
  let table: { name: string; columns: string[]; rows: string[][] } | null = null;
  for (let index = 0; index < lines.length - 2 && !table; index++) {
    if (!lines[index].includes("|") || !markdownSeparator(lines[index + 1], markdownCells(lines[index]).length)) continue;
    const columns = markdownCells(lines[index]);
    if (columns.length < 2 || columns.length > 12 || columns.some(item => !item)) continue;
    const rows: string[][] = [];
    for (let rowIndex = index + 2; rowIndex < lines.length && rows.length < 100; rowIndex++) {
      const line = lines[rowIndex].trim();
      if (!line.includes("|")) break;
      const row = markdownCells(line);
      if (row.length !== columns.length) break;
      rows.push(row);
    }
    if (rows.length) table = { name: "Conversation table", columns, rows };
  }
  table ??= numberedRows(content, language);
  if (!table || !table.rows.length || sourceDocumentIds.length > 4) return null;
  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  return { version: 1, kind: "table", language, fileName: `AIASK-table-${date}.xlsx`,
    sourceDocumentIds: [...new Set(sourceDocumentIds)], records: [], lineItems: [], fields: [], table,
    warnings: ["Converted from the previous conversation response. Check the original content before relying on or sharing the spreadsheet."] };
}

function excelSerial(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match || !isIsoDate(value)) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000 + 25_569;
}

function safeText(value: string) {
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").slice(0, 500);
  return /^[\s]*[=+@\-]/u.test(text) ? `'${text}` : text;
}

function worksheet(rows: Array<Array<string | number | null>>, dateColumn?: number) {
  const sheet: XLSX.WorkSheet = {};
  let width = 0;
  rows.forEach((row, r) => {
    width = Math.max(width, row.length);
    row.forEach((value, c) => {
      const address = XLSX.utils.encode_cell({ r, c });
      if (typeof value === "number" && Number.isFinite(value)) sheet[address] = { t: "n", v: value, ...(c === dateColumn ? { z: "yyyy-mm-dd" } : {}) };
      else if (typeof value === "string" && c === dateColumn && excelSerial(value) !== null) sheet[address] = { t: "n", v: excelSerial(value)!, z: "yyyy-mm-dd" };
      else sheet[address] = { t: "s", v: typeof value === "string" ? safeText(value) : "" };
    });
  });
  if (rows.length && width) sheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: width - 1 } });
  return sheet;
}

export function generateInvoiceWorkbook(snapshot: SpreadsheetExportSnapshot) {
  if (!isSpreadsheetExportSnapshot(snapshot)) throw new Error("This spreadsheet export is invalid.");
  if (snapshot.kind === "table" && snapshot.table) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet([snapshot.table.columns, ...snapshot.table.rows]), "Conversation data");
    return XLSX.write(workbook, { bookType: "xlsx", type: "buffer", compression: true }) as Buffer;
  }
  const label = labels[snapshot.language];
  const workbook = XLSX.utils.book_new();
  const summaryRows: Array<Array<string | number | null>> = [[label.document, label.type, label.issuer, label.number, label.date, label.description, label.quantity, label.unitPrice, label.net, label.vat, label.gross, label.currency, label.payment, label.outstanding]];
  for (const record of snapshot.records) summaryRows.push([record.document, record.documentType, record.issuer, record.invoiceNumber,
    record.invoiceDate, record.description, record.quantity, record.unitPrice, record.netAmount, record.vat,
    record.grossAmount, record.currency, record.paymentStatus, record.outstandingAmount]);
  XLSX.utils.book_append_sheet(workbook, worksheet(summaryRows, 4), "Invoice summary");
  const itemRows: Array<Array<string | number | null>> = [[label.document, label.number, label.description, label.quantity, label.unitPrice, label.amount]];
  for (const item of snapshot.lineItems) itemRows.push([item.document, item.invoiceNumber, item.description, item.quantity, item.unitPrice, item.amount]);
  XLSX.utils.book_append_sheet(workbook, worksheet(itemRows), "Line items");
  const reviewRows: Array<Array<string | number | null>> = [[label.document, label.field, label.value, label.origin, label.review]];
  for (const item of snapshot.fields) reviewRows.push([item.document, item.field, item.value, item.origin, item.review]);
  for (const warning of snapshot.warnings) reviewRows.push(["", label.arithmetic, warning, "AIASK", "Review against the original before relying on values."]);
  XLSX.utils.book_append_sheet(workbook, worksheet(reviewRows), "Field review");
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer", compression: true }) as Buffer;
  return buffer;
}
