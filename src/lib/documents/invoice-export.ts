import { MAX_ATTACHED_FILES } from "./attachments";
import "server-only";
import * as XLSX from "xlsx";
import JSZip from "jszip";
import type { PersistedDocumentAnalysis } from "./conversation-context";
import { lineItemsGap, parseDocumentLineAmount as parseSourceLineAmount, settleQuantity, validateDocumentLineItems } from "./financial-consistency";
import { add, decimalNumber, formatDecimal, parseCurrencyAmount, roundCurrency, subtract, validateFinancialValues } from "../tools/calculator";
import { isSpreadsheetExportSnapshot, type InvoiceExportField, type InvoiceExportLine, type InvoiceExportRecord, type SpreadsheetColumnSpec,
  type SpreadsheetColumnType, type SpreadsheetExportSnapshot, type SpreadsheetPreview, type SpreadsheetWorkbookSpec } from "./spreadsheet-contracts";
export type { InvoiceExportField, InvoiceExportLine, InvoiceExportRecord, SpreadsheetExportSnapshot, SpreadsheetLineItemColumn, SpreadsheetPreview } from "./spreadsheet-contracts";

function value(fields: Record<string, string>, ...keys: string[]) {
  const index = new Map(Object.entries(fields).map(([key, item]) => [key.normalize("NFKC").toLocaleLowerCase().replace(/[_\s-]+/g, " ").trim(), item.trim()]));
  for (const key of keys) {
    const found = index.get(key.normalize("NFKC").toLocaleLowerCase().replace(/[_\s-]+/g, " ").trim());
    if (found && !/^(?:unknown|n\/a|not applicable|null|-|none)$/i.test(found)) return found.slice(0, 500);
  }
  return "";
}

export function parseDocumentAmount(raw: string) {
  const parsed = parseCurrencyAmount(raw);
  return parsed ? decimalNumber(parsed) : null;
}

/**
 * Receipt OCR can attach a one-digit superscript/footnote to a cents value
 * (for example, `9.40³` -> `9.403`). That shape is ambiguous with a grouped
 * thousands value, so only interpret it as a trailing source marker when the
 * two-decimal prefix independently agrees with quantity × unit price. Keep
 * the original text for review; otherwise retain the normal parser result.
 */
export const parseDocumentLineAmount = parseSourceLineAmount;

function parseQuantity(raw?: string) {
  if (!raw) return null;
  const result = parseDocumentAmount(raw);
  return result !== null && result >= 0 ? result : null;
}

function parseRate(raw: string) {
  if (!raw) return null;
  const parsed = parseDocumentAmount(raw);
  if (parsed === null) return null;
  return /%|percent|prozent/i.test(raw) || parsed > 1 ? parsed / 100 : parsed;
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
  en: { document: "Document", type: "Document type", issuer: "Issuer", number: "Invoice number", date: "Invoice date", description: "Description", quantity: "Quantity", unitPrice: "Unit price", net: "Net amount", vatRate: "VAT rate", vat: "VAT", gross: "Gross amount", currency: "Currency", paymentMethod: "Payment method", payment: "Payment status", outstanding: "Outstanding amount", field: "Field", value: "Value", origin: "Origin", review: "Review", source: "Source reference", sourceAmountText: "Source amount text", ambiguousAmount: "A trailing digit is ambiguous. The numeric amount matches quantity × unit price; verify the preserved source text against the original.", verified: "Verify against original.", absent: "Checked; not present in source.", unreadable: "Unreadable in source; check original.", uncertain: "Conflicting or uncertain; check original.", notExtracted: "Not extracted; check original.", accessDenied: "Source unavailable; check access.", amount: "Printed amount", calculated: "Calculated amount", difference: "Difference", validation: "Validation status", reviewNote: "Review note", matches: "Matches", discrepancy: "Review", rounding: "Rounding difference", adjustment: "Possible adjustment", incomplete: "Incomplete", totals: "Extracted lines subtotal", lineItems: "Line items", arithmetic: "Arithmetic or coverage review" },
  de: { document: "Dokument", type: "Dokumenttyp", issuer: "Aussteller", number: "Rechnungsnummer", date: "Rechnungsdatum", description: "Beschreibung", quantity: "Menge", unitPrice: "Stückpreis", net: "Nettobetrag", vatRate: "MwSt.-Satz", vat: "MwSt.", gross: "Bruttobetrag", currency: "Währung", paymentMethod: "Zahlungsart", payment: "Zahlungsstatus", outstanding: "Offener Betrag", field: "Feld", value: "Wert", origin: "Quelle", review: "Prüfung", source: "Quellenverweis", sourceAmountText: "Betragstext aus Quelle", ambiguousAmount: "Eine nachgestellte Ziffer ist mehrdeutig. Der Zahlenbetrag stimmt mit Menge × Stückpreis überein; bitte den erhaltenen Quelltext mit dem Original prüfen.", verified: "Mit dem Original prüfen.", absent: "Geprüft; in der Quelle nicht vorhanden.", unreadable: "In der Quelle unlesbar; Original prüfen.", uncertain: "Widersprüchlich oder unsicher; Original prüfen.", notExtracted: "Nicht extrahiert; Original prüfen.", accessDenied: "Quelle nicht verfügbar; Zugriff prüfen.", amount: "Gedruckter Betrag", calculated: "Berechneter Betrag", difference: "Differenz", validation: "Prüfstatus", reviewNote: "Prüfhinweis", matches: "Stimmt überein", discrepancy: "Prüfen", rounding: "Rundungsdifferenz", adjustment: "Möglicher Zu- oder Abschlag", incomplete: "Unvollständig", totals: "Zwischensumme der erfassten Positionen", lineItems: "Positionen", arithmetic: "Prüfung von Summen und Seiten" },
  zh: { document: "文件", type: "文件类型", issuer: "开具方", number: "发票号码", date: "开票日期", description: "说明", quantity: "数量", unitPrice: "单价", net: "未税金额", vatRate: "增值税率", vat: "增值税", gross: "总金额", currency: "币种", paymentMethod: "付款方式", payment: "付款状态", outstanding: "未付金额", field: "字段", value: "内容", origin: "来源", review: "核对", source: "来源位置", sourceAmountText: "原文金额文本", ambiguousAmount: "金额末尾有一位含义不明确的数字。数值部分与数量 × 单价相符；请对照原文件核实，并保留了原文供检查。", verified: "请对照原文件核验。", absent: "已检查，原文件中不存在。", unreadable: "原文件中无法辨认，请检查原件。", uncertain: "存在冲突或不确定，请检查原件。", notExtracted: "尚未提取，请检查原件。", accessDenied: "原文件不可用，请检查访问权限。", amount: "原文金额", calculated: "计算金额", difference: "差额", validation: "核验状态", reviewNote: "核对说明", matches: "一致", discrepancy: "需核对", rounding: "舍入差异", adjustment: "可能为调整项", incomplete: "信息不完整", totals: "已提取明细小计", lineItems: "明细", arithmetic: "金额或页数核对" },
} as const;

function evidenceReview(state: string | undefined, language: "en" | "zh" | "de") {
  const label = labels[language];
  if (state === "NOT_PRESENT") return label.absent;
  if (state === "UNREADABLE") return label.unreadable;
  if (state === "UNCERTAIN") return label.uncertain;
  if (state === "NOT_EXTRACTED") return label.notExtracted;
  if (state === "ACCESS_DENIED") return label.accessDenied;
  return label.verified;
}

function warningsFor(document: PersistedDocumentAnalysis, record: InvoiceExportRecord, lineItems: InvoiceExportLine[]) {
  const warnings = [...document.risks.slice(0, 4)];
  const pageRefs = Array.from(document.coverage.matchAll(/Page\s+(\d+)\/(\d+)/gi), match => ({ page: Number(match[1]), total: Number(match[2]) }));
  if (pageRefs.length) {
    const total = Math.max(...pageRefs.map(item => item.total));
    const covered = new Set(pageRefs.map(item => item.page));
    if (covered.size < total) warnings.push(`Only ${covered.size} of ${total} document pages were analyzed.`);
  }
  const validation = validateFinancialValues({
    lines: lineItems.map(item => ({ quantity: item.quantity, unitPrice: item.unitPrice, printedAmount: item.amount })),
    net: record.netAmount, vat: record.vat, gross: record.grossAmount,
    vatRatePercent: record.vatRate === null ? null : decimalNumber({ coefficient: BigInt(Math.round(record.vatRate * 100_000_000)), scale: 6 }),
  });
  if (validation.netVatGrossMatches === false) {
    warnings.push("AIASK arithmetic check: net amount plus VAT does not match the extracted gross amount. Values were not changed.");
  }
  if (validation.net !== null && validation.calculatedVat && validation.vat &&
    validation.calculatedVat.coefficient !== roundCurrency(validation.vat).coefficient) {
    warnings.push("AIASK arithmetic check: the extracted VAT rate and net amount do not match the printed VAT amount. Values were not changed.");
  }
  if (validation.lines.some(line => line.discrepancy)) {
    warnings.push(`AIASK arithmetic check: quantity × unit price does not match an extracted printed line amount in ${document.title}. Printed amounts were preserved.`);
  }
  if (validation.printedLineTotal) {
    const printed = formatDecimal(validation.printedLineTotal, 2);
    warnings.push(`Subtotal of the extracted printed line items (not asserted as the full document total): ${printed}${record.currency ? ` ${record.currency}` : ""}.`);
    if (validation.calculatedLineTotal) {
      const calculated = formatDecimal(validation.calculatedLineTotal, 2);
      warnings.push(`Calculated subtotal of extracted line items with complete quantity and unit-price values: ${calculated}${record.currency ? ` ${record.currency}` : ""}.`);
      if (validation.calculatedLineTotal.coefficient !== validation.printedLineTotal.coefficient)
        warnings.push("The calculated quantity × unit-price total differs from the sum of printed line amounts. Printed source values were preserved.");
    }
  }
  const outstanding = parseCurrencyAmount(record.outstandingAmount);
  const gross = parseCurrencyAmount(record.grossAmount);
  if (outstanding && gross && subtract(roundCurrency(outstanding), roundCurrency(gross)).coefficient > BigInt(0)) {
    warnings.push("AIASK arithmetic check: outstanding amount is greater than gross amount. Values were not changed.");
  }
  const missing = ([
    ["issuer", record.issuer], ["invoice number", record.invoiceNumber], ["invoice date", record.invoiceDate],
    ["description", record.description], ["net amount", record.netAmount], ["VAT rate", record.vatRate], ["VAT amount", record.vat],
    ["gross amount", record.grossAmount], ["currency", record.currency],
  ] as Array<[string, string | number | null]>).filter(([, item]) => item === "" || item === null).map(([key]) => key);
  const states = new Map(Object.entries(document.fieldStates ?? {}).map(([key, state]) => [key.toLocaleLowerCase().replace(/[_-]+/g, " "), state]));
  const stateForMissing = (field: string) => {
    const aliases: Record<string, string[]> = {
      "invoice date": ["invoice date", "date"], "VAT rate": ["vat rate", "tax rate", "mwst rate", "mwst satz"],
      "VAT amount": ["vat", "vat amount", "tax", "tax amount"], "gross amount": ["gross amount", "gross total", "total", "amount"],
      "net amount": ["net amount", "subtotal"],
    };
    return (aliases[field] ?? [field]).map(key => states.get(key)).find(Boolean);
  };
  const explicitlyAbsent = missing.filter(field => stateForMissing(field) === "NOT_PRESENT");
  const notConfirmed = missing.filter(field => stateForMissing(field) !== "NOT_PRESENT");
  if (explicitlyAbsent.length) warnings.push(`Confirmed not present in the source and left blank: ${explicitlyAbsent.slice(0, 5).join(", ")}${explicitlyAbsent.length > 5 ? ", …" : ""}.`);
  if (notConfirmed.length) warnings.push(`Not extracted or not confirmed and left blank: ${notConfirmed.slice(0, 5).join(", ")}${notConfirmed.length > 5 ? ", …" : ""}.`);
  const uncertain = Object.entries(document.fieldStates ?? {}).filter(([, state]) => state === "UNCERTAIN" || state === "UNREADABLE").map(([field]) => field);
  if (uncertain.length) warnings.push(`Needs source review: ${uncertain.slice(0, 5).join(", ")}${uncertain.length > 5 ? ", …" : ""}.`);
  return warnings;
}

const lineItemsNote = {
  missing: {
    en: (title: string) => `"${title}": the line items could not be read. Please add them from the original.`,
    zh: (title: string) => `“${title}”：没有读出商品明细，请对照原件补上。`,
    de: (title: string) => `„${title}“: Die Positionen konnten nicht gelesen werden. Bitte aus dem Original ergänzen.`,
  },
  difference: {
    en: (title: string) => `"${title}": the line items add up to neither the net nor the gross amount. A line may be missing or misread; please compare them with the original.`,
    zh: (title: string) => `“${title}”：商品明细的合计与未税金额、总金额都对不上，可能漏了行或读错了金额，请对照原件核对。`,
    de: (title: string) => `„${title}“: Die Summe der Positionen passt weder zum Netto- noch zum Bruttobetrag. Eventuell fehlt eine Position oder ein Betrag ist falsch gelesen; bitte mit dem Original vergleichen.`,
  },
};

/** The amount of a single row made from the invoice fields. A document total is no line amount unless it equals quantity × unit price. */
function singleRowAmount(record: InvoiceExportRecord) {
  const { quantity, unitPrice, netAmount, grossAmount } = record;
  if (quantity === null || unitPrice === null) return netAmount ?? grossAmount;
  return [netAmount, grossAmount].find(total => total !== null && Math.abs(total - quantity * unitPrice) < 0.005) ?? null;
}

export function buildInvoiceExport(documents: readonly PersistedDocumentAnalysis[], now = new Date(), language: "en" | "zh" | "de" = "en"): SpreadsheetExportSnapshot | null {
  if (!documents.length || documents.some(document => !document.exists || !document.id ||
    (!Object.keys(document.fields).length && !document.lineItems.length))) return null;
  const records: InvoiceExportRecord[] = [];
  const lines: InvoiceExportLine[] = [];
  const fields: InvoiceExportField[] = [];
  const warnings: string[] = [];
  const lineNotes: string[] = [];

  for (const document of documents) {
    const type = value(document.fields, "document type", "type");
    const invoiceNumber = value(document.fields, "invoice number", "reference number", "receipt number");
    const grossText = value(document.fields, "gross amount", "total", "amount");
    const financialType = /invoice|bill|rechnung|receipt|quittung|kassenbon|expense|账单|发票|收据|小票/i.test(type);
    // An offer, order confirmation or delivery note with priced lines goes into the same table.
    const priced = !/letter|brief|schreiben|contract|vertrag|statement|kontoauszug|信|合同|对账单/iu.test(type) && (document.lineItems.some(item => item.amount || item.unitPrice) ||
      Boolean(grossText && value(document.fields, "net amount", "subtotal", "vat", "vat amount")));
    const financialFields = Boolean(invoiceNumber || grossText ||
      value(document.fields, "merchant", "issuer", "vendor", "product", "unit price", "net amount", "vat", "vat amount", "payment method"));
    const invoiceLike = financialType || priced || (!type && (financialFields || document.lineItems.length > 0));
    if (!invoiceLike) return null;
    const dateText = value(document.fields, "invoice date", "date");
    const record: InvoiceExportRecord = {
      document: document.title.slice(0, 180), documentType: type,
      issuer: value(document.fields, "issuer", "merchant", "vendor"), invoiceNumber,
      invoiceDate: normalizeDocumentDate(dateText),
      description: value(document.fields, "description", "product", "required action"),
      quantity: parseQuantity(settleQuantity(value(document.fields, "quantity"), value(document.fields, "unit price"), value(document.fields, "net amount", "subtotal"))),
      unitPrice: parseDocumentAmount(value(document.fields, "unit price")),
      netAmount: parseDocumentAmount(value(document.fields, "net amount", "subtotal")),
      vatRate: parseRate(value(document.fields, "vat rate", "tax rate", "mwst rate", "mwst satz", "umsatzsteuersatz")),
      vat: parseDocumentAmount(value(document.fields, "vat", "tax", "sales tax")),
      grossAmount: parseDocumentAmount(grossText),
      currency: value(document.fields, "currency"),
      paymentMethod: value(document.fields, "payment method", "method of payment", "payment type", "financing", "payment option", "zahlungsart", "zahlungsmethode", "付款方式", "支付方式"),
      paymentStatus: value(document.fields, "payment status", "paid status", "settlement status", "payment state"),
      outstandingAmount: parseDocumentAmount(value(document.fields, "outstanding amount", "balance due")),
    };
    records.push(record);
    const rawLines = document.lineItems.length ? document.lineItems.map(item => {
      const parsedLineAmount = parseDocumentLineAmount(item.amount ?? "", item.quantity, item.unitPrice);
      return { document: record.document, invoiceNumber: record.invoiceNumber, description: item.description.slice(0, 240),
        quantity: parseQuantity(settleQuantity(item.quantity, item.unitPrice, item.amount)), unitPrice: parseDocumentAmount(item.unitPrice ?? ""),
        amount: parsedLineAmount.amount, ...(parsedLineAmount.ambiguousSourceText ? { ambiguousSourceText: parsedLineAmount.ambiguousSourceText } : {}) };
    }) : record.description ? [{ document: record.document, invoiceNumber: record.invoiceNumber,
      description: record.description, quantity: record.quantity, unitPrice: record.unitPrice, amount: singleRowAmount(record) }] : [];
    const calculations = validateFinancialValues({ lines: rawLines.map(item => ({ quantity: item.quantity, unitPrice: item.unitPrice, printedAmount: item.amount })) });
    const lineValidation = validateDocumentLineItems(rawLines.map(item => ({ description: item.description,
      ...(item.quantity === null ? {} : { quantity: String(item.quantity) }),
      ...(item.unitPrice === null ? {} : { unitPrice: String(item.unitPrice) }),
      ...(item.amount === null ? {} : { amount: String(item.amount) }) })));
    const docLines: InvoiceExportLine[] = rawLines.map((item, index) => {
      const check = lineValidation[index];
      const validationStatus = document.lineItemsState === "UNCERTAIN" && check.status === "matches" ? "conflict" : check.status;
      const reviewNote = validationStatus === "discrepancy" ? `Calculated amount differs from the printed amount by ${check.differenceText ?? "an unconfirmed amount"}.`
        : validationStatus === "rounding" ? "The calculated and printed amounts differ by one minor currency unit; check source rounding."
          : validationStatus === "possible-adjustment" ? "A discount, deposit, return or other adjustment may explain the difference."
            : validationStatus === "incomplete" ? "Quantity, unit price or printed amount is incomplete; no complete line comparison is available."
              : validationStatus === "conflict" ? "Different source reads conflict; verify this row against the original."
                : "Quantity × unit price matches the printed amount.";
      return { document: item.document, invoiceNumber: item.invoiceNumber, description: item.description,
        quantity: item.quantity, unitPrice: item.unitPrice, amount: item.amount,
        calculatedAmount: calculations.lines[index]?.calculatedAmount ? decimalNumber(calculations.lines[index].calculatedAmount!) : null,
        difference: check.difference === null ? null : check.difference === 0 ? 0 : -check.difference, validationStatus, reviewNote };
    });
    lines.push(...docLines);
    rawLines.forEach((item, index) => {
      if ("ambiguousSourceText" in item && item.ambiguousSourceText) fields.push({ document: record.document,
        field: `${labels[language].sourceAmountText} ${index + 1}`, value: item.ambiguousSourceText,
        origin: "AI-extracted from source", review: labels[language].ambiguousAmount });
    });
    for (const [label, raw] of Object.entries(document.fields)) {
      fields.push({ document: record.document, field: label.slice(0, 100), value: raw.slice(0, 500),
        origin: "AI-extracted from source", review: evidenceReview(document.fieldStates?.[label], language),
        ...(document.fieldReferences?.[label] ? { sourceReference: document.fieldReferences[label].slice(0, 120) } : {}) });
    }
    if (calculations.printedLineTotal) fields.push({ document: record.document, field: "Calculated line-item total",
      value: `${formatDecimal(calculations.printedLineTotal, 2)}${record.currency ? ` ${record.currency}` : ""}`,
      origin: "Calculated by AIASK", review: "Deterministic sum of printed line amounts. Printed source values were preserved." });
    const gap = lineItemsGap(document.lineItems, document.fields);
    if (gap === "missing" || gap === "difference") lineNotes.push(lineItemsNote[gap][language](document.title.slice(0, 120)));
    const documentWarnings = warningsFor(document, record, docLines);
    warnings.push(...documentWarnings.map(item => `${record.document}: ${item}`));
  }

  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  return { version: 1, kind: "invoice", language, fileName: `AIASK-invoice-summary-${date}.xlsx`,
    sourceDocumentIds: [...new Set(documents.map(document => document.id))], records, lineItems: lines,
    fields, warnings: [...new Set([...lineNotes, ...warnings])].slice(0, 20) };
}

const leftOutNote = {
  en: (title: string) => `Not included: "${title}". No invoice or receipt data could be read from it.`,
  zh: (title: string) => `未包含“${title}”：没有从中读出发票或收据信息。`,
  de: (title: string) => `Nicht enthalten: „${title}“. Darin waren keine Rechnungs- oder Belegdaten lesbar.`,
};

/** One workbook from several files. A file without invoice data is named instead of stopping the others. */
export function buildInvoiceBatch(documents: readonly PersistedDocumentAnalysis[], now = new Date(), language: "en" | "zh" | "de" = "en"): SpreadsheetExportSnapshot | null {
  const usable = documents.filter(document => buildInvoiceExport([document], now, language));
  const snapshot = buildInvoiceExport(usable, now, language);
  if (!snapshot || usable.length === documents.length) return snapshot;
  const notes = documents.filter(document => !usable.includes(document)).map(document => leftOutNote[language](document.title.slice(0, 120)));
  return { ...snapshot, warnings: [...notes, ...snapshot.warnings].slice(0, 20) };
}

export function previewInvoiceExport(snapshot: SpreadsheetExportSnapshot, requestMessageId: string, generatedBytes?: Buffer): SpreadsheetPreview {
  const sizeBytes = (generatedBytes ?? generateSpreadsheetWorkbook(snapshot)).length;
  if (snapshot.kind === "table" && snapshot.table) {
    return { kind: "table", totalRows: snapshot.table.rows.length, fileName: snapshot.fileName, requestMessageId,
      columns: snapshot.table.columns, rows: snapshot.table.rows.slice(0, 5), warnings: snapshot.warnings, sizeBytes,
      ...(snapshot.artifact ? { artifactId: snapshot.artifact.id, artifactVersion: snapshot.artifact.version } : {}) };
  }
  if ((snapshot.kind === "custom" || snapshot.kind === "template") && snapshot.workbook) {
    const workbook = snapshot.workbook;
    const totalRows = workbook.rows.length + (workbook.blankRows ?? 0);
    const rows = [...workbook.rows.slice(0, 5).map(row => calculatedRow(workbook.columns, row)), ...Array.from({ length: workbook.blankRows ?? 0 }, () => workbook.columns.map(() => ""))]
      .slice(0, 5).map(row => row.map(cell => cell === null ? "" : String(cell)));
    return { kind: snapshot.kind, totalRows, fileName: snapshot.fileName, requestMessageId,
      columns: workbook.columns.map(column => column.header), rows, warnings: snapshot.warnings, sizeBytes,
      ...(snapshot.artifact ? { artifactId: snapshot.artifact.id, artifactVersion: snapshot.artifact.version } : {}) };
  }
  const label = labels[snapshot.language];
  const columns = [label.document, label.number, label.date, label.issuer, label.net, label.vatRate, label.vat, label.gross, label.currency, label.paymentMethod, label.payment];
  const rows = snapshot.records.map(record => [record.document, record.invoiceNumber, record.invoiceDate,
    record.issuer, record.netAmount === null ? "" : record.netAmount.toFixed(2), record.vatRate === null || record.vatRate === undefined ? "" : `${(record.vatRate * 100).toFixed(2)}%`,
    record.vat === null ? "" : record.vat.toFixed(2), record.grossAmount === null ? "" : record.grossAmount.toFixed(2), record.currency,
    record.paymentMethod ?? "", record.paymentStatus]);
  const lineColumns = invoiceLineColumns(snapshot);
  const detailColumns = lineColumns.map(column => column.header);
  const details = snapshot.lineItems.length ? {
    totalRows: snapshot.lineItems.length,
    columns: detailColumns,
    rows: snapshot.lineItems.slice(0, 5).map((item, index) => lineColumns.map(column => {
      const value = column.value(item, index);
      return typeof value === "number" && column.type === "currency" ? value.toFixed(2)
        : typeof value === "number" && column.type === "percentage" ? `${(value * 100).toFixed(2)}%`
          : typeof value === "number" ? Number.isInteger(value) ? String(value) : value.toFixed(8).replace(/0+$/, "").replace(/\.$/, "")
          : value ?? "";
    })),
    validationStatuses: snapshot.lineItems.slice(0, 5).map(item => item.validationStatus),
  } : undefined;
  return { kind: "invoice", totalRows: rows.length, fileName: snapshot.fileName, requestMessageId, columns, rows, warnings: snapshot.warnings, sizeBytes,
    ...(snapshot.artifact ? { artifactId: snapshot.artifact.id, artifactVersion: snapshot.artifact.version } : {}),
    ...(details ? { details } : {}) };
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
  if (!table || !table.rows.length || sourceDocumentIds.length > MAX_ATTACHED_FILES) return null;
  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  return { version: 1, kind: "table", language, fileName: `AIASK-table-${date}.xlsx`,
    sourceDocumentIds: [...new Set(sourceDocumentIds)], records: [], lineItems: [], fields: [], table,
    warnings: [language === "zh" ? "表格内容来自之前的对话回复，使用或转发前请对照原件核对。"
      : language === "de" ? "Aus einer früheren Antwort übernommen. Bitte vor der Verwendung mit dem Original vergleichen."
        : "Converted from the previous conversation response. Check the original content before relying on or sharing the spreadsheet."] };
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

/** Fixed entry dates keep the file identical each time the same version is generated. */
function packWorkbook(zip: JSZip) {
  for (const entry of Object.values(zip.files)) entry.date = new Date("2026-01-01T00:00:00Z");
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

function worksheet(rows: Array<Array<string | number | null>>, dateColumn?: number,
  options: { widths?: number[]; currencyColumns?: number[]; percentageColumns?: number[]; numericColumns?: number[]; dateColumns?: number[] } = {}) {
  const sheet: XLSX.WorkSheet = {};
  let width = 0;
  rows.forEach((row, r) => {
    width = Math.max(width, row.length);
    row.forEach((value, c) => {
      const address = XLSX.utils.encode_cell({ r, c });
      if (typeof value === "number" && Number.isFinite(value)) {
        const format = c === dateColumn || options.dateColumns?.includes(c) ? "yyyy-mm-dd" : options.percentageColumns?.includes(c) ? "0.00%" :
          options.currencyColumns?.includes(c) ? "#,##0.00;[Red]-#,##0.00" : options.numericColumns?.includes(c) ? "General" : undefined;
        sheet[address] = { t: "n", v: value, ...(format ? { z: format } : {}) };
      }
      else if (typeof value === "string" && (c === dateColumn || options.dateColumns?.includes(c)) && excelSerial(value) !== null)
        sheet[address] = { t: "n", v: excelSerial(value)!, z: "yyyy-mm-dd" };
      else sheet[address] = { t: "s", v: typeof value === "string" ? safeText(value) : "" };
    });
  });
  if (options.widths) sheet["!cols"] = options.widths.map(width => ({ wch: width }));
  if (rows.length) sheet["!rows"] = [{ hpt: 26 }];
  if (rows.length && width) sheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: width - 1 } });
  return sheet;
}

type InvoiceLineColumn = { key: string; header: string; type: SpreadsheetColumnType; width: number; value: (item: InvoiceExportLine, index: number) => string | number | null };

export function invoiceLineColumns(snapshot: SpreadsheetExportSnapshot): InvoiceLineColumn[] {
  const label = labels[snapshot.language];
  const base: InvoiceLineColumn[] = [
    { key: "document", header: label.document, type: "text", width: 25, value: item => item.document },
    { key: "invoiceNumber", header: label.number, type: "text", width: 20, value: item => item.invoiceNumber },
    { key: "description", header: label.description, type: "text", width: 54, value: item => item.description },
    { key: "quantity", header: label.quantity, type: "number", width: 12, value: item => item.quantity },
    { key: "unitPrice", header: label.unitPrice, type: "currency", width: 18, value: item => item.unitPrice },
    { key: "amount", header: label.amount, type: "currency", width: 18, value: item => item.amount },
    { key: "calculatedAmount", header: label.calculated, type: "currency", width: 20, value: item => item.calculatedAmount ?? null },
    { key: "difference", header: label.difference, type: "currency", width: 18, value: item => item.difference ?? null },
    { key: "validationStatus", header: label.validation, type: "text", width: 22, value: item => item.validationStatus ? ({
      matches: label.matches, discrepancy: label.discrepancy, rounding: label.rounding,
      "possible-adjustment": label.adjustment, incomplete: label.incomplete, conflict: label.uncertain,
    } as const)[item.validationStatus] : "" },
    { key: "reviewNote", header: label.reviewNote, type: "text", width: 58, value: item => item.reviewNote ?? "" },
  ];
  const extra = (snapshot.lineItemColumns ?? []).map((column, index): InvoiceLineColumn => ({
    key: `extra:${index}`, header: column.header,
    type: column.type,
    width: Math.min(42, Math.max(14, column.header.length + 2)),
    value: (_item, rowIndex) => column.values[rowIndex] ?? "",
  }));
  const all = [...base, ...extra].map(column => ({ ...column,
    header: snapshot.lineItemHeaderOverrides?.[column.key] ?? column.header }));
  const order = snapshot.lineItemColumnOrder;
  if (!order?.length) return all;
  const byKey = new Map(all.map(column => [column.key, column]));
  return [...order.flatMap(key => byKey.has(key) ? [byKey.get(key)!] : []), ...all.filter(column => !order.includes(column.key))];
}

export function invoiceLineItemColumnHeaders(snapshot: SpreadsheetExportSnapshot) {
  return invoiceLineColumns(snapshot).map(column => column.header);
}

function generateInvoiceOrTableWorkbook(snapshot: SpreadsheetExportSnapshot) {
  if (!isSpreadsheetExportSnapshot(snapshot)) throw new Error("This spreadsheet export is invalid.");
  if (snapshot.kind === "table" && snapshot.table) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet([snapshot.table.columns, ...snapshot.table.rows]), "Conversation data");
    return XLSX.write(workbook, { bookType: "xlsx", type: "buffer", compression: true }) as Buffer;
  }
  const label = labels[snapshot.language];
  const workbook = XLSX.utils.book_new();
  const summaryRows: Array<Array<string | number | null>> = [[label.document, label.type, label.issuer, label.number, label.date, label.description, label.quantity, label.unitPrice, label.net, label.vatRate, label.vat, label.gross, label.currency, label.paymentMethod, label.payment, label.outstanding]];
  for (const record of snapshot.records) summaryRows.push([record.document, record.documentType, record.issuer, record.invoiceNumber,
    record.invoiceDate, record.description, record.quantity, record.unitPrice, record.netAmount, record.vatRate, record.vat,
    record.grossAmount, record.currency, record.paymentMethod ?? "", record.paymentStatus, record.outstandingAmount]);
  XLSX.utils.book_append_sheet(workbook, worksheet(summaryRows, 4, { widths: [25, 16, 24, 18, 15, 42, 12, 18, 18, 14, 18, 18, 12, 22, 20, 18],
    currencyColumns: [7, 8, 10, 11, 15], numericColumns: [6], percentageColumns: [9] }), "Invoice summary");
  const lineColumns = invoiceLineColumns(snapshot);
  const itemRows: Array<Array<string | number | null>> = [lineColumns.map(column => column.header)];
  for (let index = 0; index < snapshot.lineItems.length; index++) {
    const item = snapshot.lineItems[index];
    itemRows.push(lineColumns.map(column => column.value(item, index)));
  }
  if (snapshot.lineItems.length) {
    const sourceLines = snapshot.lineItems.filter(item => !item.userAdded);
    const printed = sourceLines.map(item => parseCurrencyAmount(item.amount));
    const calculated = sourceLines.map(item => parseCurrencyAmount(item.calculatedAmount));
    const printedTotal = printed.length && printed.every((item): item is NonNullable<typeof item> => item !== null)
      ? decimalNumber(roundCurrency(printed.reduce((total, item) => add(total, item), { coefficient: BigInt(0), scale: 0 }))) : null;
    const calculatedTotal = calculated.length && calculated.every((item): item is NonNullable<typeof item> => item !== null)
      ? decimalNumber(roundCurrency(calculated.reduce((total, item) => add(total, item), { coefficient: BigInt(0), scale: 0 }))) : null;
    itemRows.push(lineColumns.map(column => column.key === "description" ? label.totals : column.key === "amount" ? printedTotal
      : column.key === "calculatedAmount" ? calculatedTotal : column.type === "text" ? "" : null));
  }
  const currencyColumns = lineColumns.flatMap((column, index) => column.type === "currency" ? [index] : []);
  const numericColumns = lineColumns.flatMap((column, index) => column.type === "number" ? [index] : []);
  const percentageColumns = lineColumns.flatMap((column, index) => column.type === "percentage" ? [index] : []);
  const dateColumns = lineColumns.flatMap((column, index) => column.type === "date" ? [index] : []);
  XLSX.utils.book_append_sheet(workbook, worksheet(itemRows, undefined, { widths: lineColumns.map(column => column.width), currencyColumns, numericColumns, percentageColumns, dateColumns }), "Line items");
  const reviewRows: Array<Array<string | number | null>> = [[label.document, label.field, label.value, label.origin, label.review, label.source]];
  for (const item of snapshot.fields) reviewRows.push([item.document, item.field, item.value, item.origin, item.review, item.sourceReference ?? ""]);
  for (const warning of snapshot.warnings) reviewRows.push(["", label.arithmetic, warning, "AIASK", "Review against the original before relying on values.", ""]);
  XLSX.utils.book_append_sheet(workbook, worksheet(reviewRows, undefined, { widths: [25, 24, 48, 25, 45, 38] }), "Field review");
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer", compression: true }) as Buffer;
  return buffer;
}

function isoDateSerial(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value ? date.getTime() / 86_400_000 + 25_569 : null;
}

function customCell(value: string | number | null, column: SpreadsheetColumnSpec): XLSX.CellObject {
  if (value === null) return { t: "s", v: "" };
  if (column.type === "date" && typeof value === "string") {
    const serial = isoDateSerial(value);
    return serial === null ? { t: "s", v: safeText(value) } : { t: "n", v: serial, z: "yyyy-mm-dd" };
  }
  if (typeof value === "number") {
    const format = column.type === "percentage" ? "0.00%" : column.type === "currency" ? "#,##0.00;[Red]-#,##0.00" : "#,##0.00;[Red]-#,##0.00";
    return { t: "n", v: value, ...(column.type === "number" ? {} : { z: format }) };
  }
  return { t: "s", v: safeText(value) };
}

function trustedRowFormula(column: SpreadsheetColumnSpec, headerIndices: Map<string, number>, rowNumber: number) {
  const calculation = column.calculation!;
  const [left, right] = calculation.inputs.map(input => XLSX.utils.encode_col(headerIndices.get(input)!) + rowNumber);
  return calculation.operation === "multiply"
    ? `IF(OR(${left}="",${right}=""),"",ROUND(${left}*${right},2))`
    : `IF(${left}="","",ROUND(${left}+IF(${right}="",0,${right}),2))`;
}

/** Mirrors trustedRowFormula so previews and Protected View show results before Excel recalculates. */
function calculatedRow(columns: SpreadsheetColumnSpec[], row: Array<string | number | null>) {
  const indices = new Map(columns.map((column, index) => [column.header, index]));
  const visiting = new Set<number>();
  const evaluate = (index: number): number | null => {
    const { calculation } = columns[index];
    if (!calculation) return typeof row[index] === "number" ? row[index] as number : null;
    if (visiting.has(index)) return null;
    visiting.add(index);
    const [left, right] = calculation.inputs.map(input => evaluate(indices.get(input)!));
    visiting.delete(index);
    if (left === null || (calculation.operation === "multiply" && right === null)) return null;
    const value = calculation.operation === "multiply" ? left * right! : left + (right ?? 0);
    return Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100;
  };
  return columns.map((column, index) => column.calculation ? evaluate(index) : row[index] ?? null);
}

function customWorkbook(snapshot: SpreadsheetExportSnapshot) {
  if (!snapshot.workbook || !isSpreadsheetExportSnapshot(snapshot)) throw new Error("This spreadsheet specification is invalid.");
  const spec = snapshot.workbook;
  const workbook = XLSX.utils.book_new();
  workbook.Props = { Title: spec.title.slice(0, 120), Subject: "AIASK spreadsheet", Author: "AIASK" };
  const sheet: XLSX.WorkSheet = {};
  spec.columns.forEach((column, index) => {
    const address = XLSX.utils.encode_cell({ r: 0, c: index });
    sheet[address] = { t: "s", v: safeText(column.header), s: {
      font: { bold: true, color: { rgb: "FFFFFF" } }, fill: { patternType: "solid", fgColor: { rgb: "6D5CE8" } },
      alignment: { vertical: "center", wrapText: true },
    } };
  });
  sheet["!rows"] = [{ hpt: 26 }];
  sheet["!cols"] = spec.columns.map(column => ({ wch: column.width ?? Math.min(32, Math.max(12, column.header.length + 2)) }));

  const dataRows = spec.rows.length + (spec.blankRows ?? 0);
  const headerIndices = new Map(spec.columns.map((column, index) => [column.header, index]));
  const totals = spec.columns.map(() => 0);
  for (let rowIndex = 0; rowIndex < dataRows; rowIndex++) {
    const rowNumber = rowIndex + 2;
    const sourceRow = spec.rows[rowIndex] ?? spec.columns.map(() => null);
    const values = calculatedRow(spec.columns, sourceRow);
    spec.columns.forEach((column, columnIndex) => {
      const value = values[columnIndex];
      if (typeof value === "number") totals[columnIndex] += value;
      const address = XLSX.utils.encode_cell({ r: rowIndex + 1, c: columnIndex });
      if (column.calculation) {
        const formula = trustedRowFormula(column, headerIndices, rowNumber);
        const format = column.type === "percentage" ? "0.00%" : "#,##0.00;[Red]-#,##0.00";
        sheet[address] = typeof value === "number" ? { t: "n", v: value, f: formula, z: format } : { t: "str", v: "", f: formula, z: format };
      } else {
        sheet[address] = customCell(sourceRow[columnIndex] ?? null, column);
      }
    });
  }
  const totalColumns = spec.columns.flatMap((column, index) => column.total ? [index] : []);
  const hasTotal = totalColumns.length > 0;
  let finalRow = dataRows + 1;
  if (hasTotal) {
    const totalRow = dataRows + 1;
    const labelIndex = spec.columns.findIndex(column => !column.total);
    if (labelIndex >= 0) sheet[XLSX.utils.encode_cell({ r: totalRow, c: labelIndex })] = {
      t: "s", v: snapshot.language === "zh" ? "合计" : snapshot.language === "de" ? "Summe" : "Total", s: { font: { bold: true } },
    };
    for (const columnIndex of totalColumns) {
      const letter = XLSX.utils.encode_col(columnIndex);
      const first = letter + "2";
      const last = letter + Math.max(2, dataRows + 1);
      const column = spec.columns[columnIndex];
      sheet[XLSX.utils.encode_cell({ r: totalRow, c: columnIndex })] = { t: "n", v: Number(totals[columnIndex].toFixed(8)), f: `SUM(${first}:${last})`,
        z: column.type === "percentage" ? "0.00%" : "#,##0.00;[Red]-#,##0.00", s: { font: { bold: true } } };
    }
    finalRow = totalRow + 1;
  }
  sheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, finalRow - 1), c: spec.columns.length - 1 } });
  sheet["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, dataRows), c: spec.columns.length - 1 } }) };
  XLSX.utils.book_append_sheet(workbook, sheet, spec.sheetName);
  return XLSX.write(workbook, { bookType: "xlsx", type: "buffer", compression: true }) as Buffer;
}

export function generateSpreadsheetWorkbook(snapshot: SpreadsheetExportSnapshot) {
  if (!isSpreadsheetExportSnapshot(snapshot)) throw new Error("This spreadsheet export is invalid.");
  if (snapshot.kind === "custom" || snapshot.kind === "template") return customWorkbook(snapshot);
  return generateInvoiceOrTableWorkbook(snapshot);
}

function columnIndexFromLetters(letters: string) {
  let value = 0;
  for (const letter of letters) value = value * 26 + letter.charCodeAt(0) - 64;
  return value - 1;
}

const customStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="General"/><numFmt numFmtId="165" formatCode="#,##0.00;[Red]-#,##0.00"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd"/></numFmts>
<fonts count="3"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF6D5CE8"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF3D6"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFB9B0F5"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="16"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/><xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="166" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="165" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="10" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="164" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="166" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="165" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="10" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium9" defaultPivotStyle="PivotStyleMedium4"/></styleSheet>`;

async function applyCustomWorkbookStyles(bytes: Buffer, snapshot: SpreadsheetExportSnapshot) {
  if (!snapshot.workbook) throw new Error("This workbook has no validated columns.");
  const zip = await JSZip.loadAsync(bytes);
  const sheetFile = zip.file("xl/worksheets/sheet1.xml");
  if (!sheetFile) throw new Error("The workbook worksheet could not be styled.");
  let sheetXml = await sheetFile.async("string");
  const spec = snapshot.workbook;
  const dataRows = spec.rows.length + (spec.blankRows ?? 0);
  const totalRow = spec.columns.some(column => column.total) ? dataRows + 2 : -1;
  const typeStyles: Record<SpreadsheetColumnSpec["type"], number> = { text: 0, number: 1, date: 2, currency: 3, percentage: 4 };
  const totalStyles: Record<SpreadsheetColumnSpec["type"], number> = { text: 6, number: 7, date: 8, currency: 9, percentage: 10 };
  sheetXml = sheetXml.replace(/<c\b[^>]*>/g, tag => {
    const reference = /\br="([A-Z]+)(\d+)"/.exec(tag);
    if (!reference) return tag;
    const row = Number(reference[2]);
    const columnIndex = columnIndexFromLetters(reference[1]);
    const column = spec.columns[columnIndex];
    if (!column) return tag;
    let style: number | undefined;
    if (row === 1) style = 5;
    else if (row === totalRow) style = columnIndex === spec.columns.findIndex(item => !item.total) && !column.total
      ? 6 : totalStyles[column.type];
    else if (row >= 2 && row <= dataRows + 1) style = typeStyles[column.type];
    if (style === undefined) return tag;
    return tag.replace(/\s+s="\d+"/g, "").replace(/^<c\b/, `<c s="${style}"`);
  });
  zip.file("xl/styles.xml", customStyles);
  zip.file("xl/worksheets/sheet1.xml", sheetXml);
  return packWorkbook(zip);
}

async function applyInvoiceWorkbookStyles(bytes: Buffer, snapshot: SpreadsheetExportSnapshot) {
  const zip = await JSZip.loadAsync(bytes);
  zip.file("xl/styles.xml", customStyles);
  const reviewLineRows = new Set(snapshot.lineItems.flatMap((item, index) =>
    item.validationStatus === "discrepancy" || item.validationStatus === "conflict" ? [index + 2] : []));
  const invoiceLineDescriptors = invoiceLineColumns(snapshot);
  const plans = [
    { sheet: "xl/worksheets/sheet1.xml", currency: new Set([7, 8, 10, 11, 15]), percent: new Set([9]), date: new Set([4]), numeric: new Set([6]) },
    { sheet: "xl/worksheets/sheet2.xml", currency: new Set(invoiceLineDescriptors.flatMap((column, index) => column.type === "currency" ? [index] : [])),
      percent: new Set<number>(), date: new Set<number>(), numeric: new Set(invoiceLineDescriptors.flatMap((column, index) => column.type === "number" ? [index] : [])) },
    { sheet: "xl/worksheets/sheet3.xml", currency: new Set<number>(), percent: new Set<number>(), date: new Set<number>(), numeric: new Set<number>() },
  ];
  for (const plan of plans) {
    const file = zip.file(plan.sheet);
    if (!file) continue;
    let xml = await file.async("string");
    xml = xml.replace(/<c\b[^>]*>/g, tag => {
      const reference = /\br="([A-Z]+)(\d+)"/.exec(tag);
      if (!reference) return tag;
      const row = Number(reference[2]);
      const column = columnIndexFromLetters(reference[1]);
      const style = plan.sheet.endsWith("sheet2.xml") && reviewLineRows.has(row)
        ? plan.currency.has(column) ? 14 : plan.percent.has(column) ? 15 : plan.date.has(column) ? 13 : plan.numeric.has(column) ? 12 : 11
        : row === 1 ? 5 : plan.currency.has(column) ? 3 : plan.percent.has(column) ? 4 :
          plan.date.has(column) ? 2 : plan.numeric.has(column) ? 1 : 6;
      return tag.replace(/\s+s="\d+"/g, "").replace(/^<c\b/, `<c s="${style}"`);
    });
    const frozenView = '<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>';
    if (/<sheetView\b[^>]*\/>/.test(xml)) xml = xml.replace(/<sheetView\b[^>]*\/>/, frozenView);
    else if (/<sheetViews>/.test(xml)) xml = xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, `<sheetViews>${frozenView}</sheetViews>`);
    else xml = xml.replace(/<sheetFormatPr\b/, `<sheetViews>${frozenView}</sheetViews><sheetFormatPr`);
    zip.file(plan.sheet, xml);
  }
  return packWorkbook(zip);
}

export async function generateSpreadsheetFile(snapshot: SpreadsheetExportSnapshot) {
  const base = generateSpreadsheetWorkbook(snapshot);
  if (snapshot.kind === "custom" || snapshot.kind === "template") return applyCustomWorkbookStyles(base, snapshot);
  if (snapshot.kind === "invoice" || snapshot.kind === undefined) return applyInvoiceWorkbookStyles(base, snapshot);
  return base;
}

export function validateSpreadsheetBytes(snapshot: SpreadsheetExportSnapshot, bytes: Buffer) {
  if (!isSpreadsheetExportSnapshot(snapshot) || bytes.length < 100 || bytes.length > 10 * 1024 * 1024 || bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    throw new Error("The generated XLSX file failed its size or signature check.");
  const parsed = XLSX.read(bytes, { type: "buffer", cellFormula: true, cellNF: true, cellStyles: true });
  if (!parsed.SheetNames.length) throw new Error("The generated XLSX file has no worksheets.");
  const expected = snapshot.kind === "custom" || snapshot.kind === "template" ? snapshot.workbook?.sheetName
    : snapshot.kind === "table" ? "Conversation data" : "Invoice summary";
  if (!expected || !parsed.Sheets[expected]?.["!ref"]) throw new Error("The generated XLSX file could not be read back.");
  if (snapshot.artifact && (parsed.SheetNames.length !== snapshot.artifact.worksheetNames.length ||
      snapshot.artifact.worksheetNames.some(name => !parsed.Sheets[name]?.["!ref"])))
    throw new Error("The generated workbook does not contain its saved worksheet structure.");
  if ((snapshot.kind === "custom" || snapshot.kind === "template") && !/^(?:FF)?6D5CE8$/i.test(parsed.Sheets[expected].A1?.s?.fgColor?.rgb ?? ""))
    throw new Error("The generated XLSX header style could not be verified.");
  if ((snapshot.kind === "invoice" || snapshot.kind === undefined) &&
      (!/^(?:FF)?6D5CE8$/i.test(parsed.Sheets["Invoice summary"]?.A1?.s?.fgColor?.rgb ?? "") ||
       parsed.Sheets["Invoice summary"]?.J2?.z !== "0.00%" ||
       parsed.Sheets["Invoice summary"]?.I2?.z !== "#,##0.00;[Red]-#,##0.00" ||
       Number(parsed.Sheets["Invoice summary"]?.["!cols"]?.[0]?.wch ?? 0) < 20))
    throw new Error("The generated invoice workbook formatting could not be verified.");
  if ((snapshot.kind === "invoice" || snapshot.kind === undefined) && snapshot.lineItems.length) {
    const sheet = parsed.Sheets["Line items"];
    const columns = invoiceLineColumns(snapshot);
    if (!sheet || XLSX.utils.decode_range(sheet["!ref"] ?? "A1").e.r !== snapshot.lineItems.length + 1 || columns.some((column, index) => String(sheet[XLSX.utils.encode_cell({ r: 0, c: index })]?.v ?? "") !== safeText(column.header)))
      throw new Error("The generated workbook is missing a requested line-item column.");
    for (let rowIndex = 0; rowIndex < snapshot.lineItems.length; rowIndex++) {
      for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
        const expectedValue = columns[columnIndex].value(snapshot.lineItems[rowIndex], rowIndex);
        const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex + 1, c: columnIndex })];
        const actualValue = cell?.v;
        if (typeof expectedValue === "number" ? typeof actualValue !== "number" || Math.abs(actualValue - expectedValue) > 1e-8
          : String(actualValue ?? "") !== String(typeof expectedValue === "string" ? safeText(expectedValue) : ""))
          throw new Error("The generated workbook did not preserve the validated line-item values.");
      }
    }
  }
  if ((snapshot.kind === "invoice" || snapshot.kind === undefined) && snapshot.lineItems.length) {
    const sheet = parsed.Sheets["Line items"];
    const columns = invoiceLineColumns(snapshot);
    if (!sheet) throw new Error("The generated workbook is missing its line-item worksheet.");
    const sourceLines = snapshot.lineItems.filter(item => !item.userAdded);
    const completePrinted = sourceLines.length && sourceLines.every(item => parseCurrencyAmount(item.amount) !== null);
    const completeCalculated = sourceLines.length && sourceLines.every(item => parseCurrencyAmount(item.calculatedAmount) !== null);
    const totalRow = snapshot.lineItems.length + 1;
    const printedIndex = columns.findIndex(column => column.key === "amount");
    const calculatedIndex = columns.findIndex(column => column.key === "calculatedAmount");
    if (completePrinted && printedIndex >= 0) {
      const expected = decimalNumber(roundCurrency(sourceLines.map(item => parseCurrencyAmount(item.amount)!).reduce((total, item) => add(total, item), { coefficient: BigInt(0), scale: 0 })));
      if (Number(sheet[XLSX.utils.encode_cell({ r: totalRow, c: printedIndex })]?.v) !== expected)
        throw new Error("The generated workbook printed total does not match the validated source rows.");
    }
    if (completeCalculated && calculatedIndex >= 0) {
      const expected = decimalNumber(roundCurrency(sourceLines.map(item => parseCurrencyAmount(item.calculatedAmount)!).reduce((total, item) => add(total, item), { coefficient: BigInt(0), scale: 0 })));
      if (Number(sheet[XLSX.utils.encode_cell({ r: totalRow, c: calculatedIndex })]?.v) !== expected)
        throw new Error("The generated workbook calculated total does not match the validated source rows.");
    }
  }
  if (snapshot.kind === "table" && snapshot.table) {
    const sheet = parsed.Sheets["Conversation data"];
    if (!sheet) throw new Error("The generated workbook is missing its conversation table.");
    for (let rowIndex = 0; rowIndex <= snapshot.table.rows.length; rowIndex++) {
      const expectedRow = rowIndex === 0 ? snapshot.table.columns : snapshot.table.rows[rowIndex - 1];
      for (let columnIndex = 0; columnIndex < expectedRow.length; columnIndex++) {
        const expected = safeText(String(expectedRow[columnIndex] ?? ""));
        const actual = String(sheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })]?.v ?? "");
        if (actual !== expected) throw new Error("The generated workbook did not preserve the validated table values.");
      }
    }
  }
  if ((snapshot.kind === "custom" || snapshot.kind === "template") && snapshot.workbook) {
    const sheet = parsed.Sheets[snapshot.workbook.sheetName];
    if (!sheet) throw new Error("The generated workbook is missing its validated worksheet.");
    for (let columnIndex = 0; columnIndex < snapshot.workbook.columns.length; columnIndex++) {
      const actual = String(sheet[XLSX.utils.encode_cell({ r: 0, c: columnIndex })]?.v ?? "");
      if (actual !== safeText(snapshot.workbook.columns[columnIndex].header)) throw new Error("The generated workbook headers do not match the validated specification.");
    }
    const rowCount = snapshot.workbook.rows.length + (snapshot.workbook.blankRows ?? 0);
    const columns = snapshot.workbook.columns;
    const headerIndices = new Map(columns.map((column, index) => [column.header, index]));
    const hasTotal = columns.some(column => column.total);
    if (XLSX.utils.decode_range(sheet["!ref"] ?? "A1").e.r !== rowCount + (hasTotal ? 1 : 0))
      throw new Error("The generated workbook does not contain the intended row range.");
    for (const [index, column] of columns.entries()) {
      if (!column.total) continue;
      const letter = XLSX.utils.encode_col(index);
      const total = sheet[XLSX.utils.encode_cell({ r: rowCount + 1, c: index })];
      if (total?.f !== `SUM(${letter}2:${letter}${Math.max(2, rowCount + 1)})`)
        throw new Error("The total formula does not cover the intended data rows.");
    }
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
      const row = snapshot.workbook.rows[rowIndex] ?? snapshot.workbook.columns.map(() => null);
      for (let columnIndex = 0; columnIndex < snapshot.workbook.columns.length; columnIndex++) {
        const column = snapshot.workbook.columns[columnIndex];
        const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex + 1, c: columnIndex })];
        if (column.calculation) {
          if (cell?.f !== trustedRowFormula(column, headerIndices, rowIndex + 2))
            throw new Error("The generated workbook is missing a trusted application formula.");
          continue;
        }
        const expected = row[columnIndex] ?? null;
        const actual = cell?.v;
        if (typeof expected === "number" ? typeof actual !== "number" || Math.abs(actual - expected) > 1e-8
          : column.type === "date" && typeof expected === "string" ? actual !== excelSerial(expected)
            : String(actual ?? "") !== String(typeof expected === "string" ? safeText(expected) : ""))
          throw new Error("The generated workbook does not match the validated worksheet data.");
      }
    }
  }
  return { bytes: bytes.length, sheets: parsed.SheetNames.length };
}

/** Compatibility alias for existing callers while the export service is shared by all workbook types. */
export const generateInvoiceWorkbook = generateSpreadsheetWorkbook;

export function buildCustomSpreadsheetSnapshot(spec: SpreadsheetWorkbookSpec, now: Date, language: "en" | "zh" | "de",
  requestMessageId: string, options: { template?: boolean; sourceDocumentIds?: string[]; warnings?: string[] } = {}): SpreadsheetExportSnapshot {
  const suffix = requestMessageId.replace(/-/g, "").slice(0, 8).toLowerCase();
  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  const snapshot: SpreadsheetExportSnapshot = { version: 1, kind: options.template ? "template" : "custom",
    fileName: `AIASK-workbook-${date}-${suffix}.xlsx`, language,
    sourceDocumentIds: [...new Set(options.sourceDocumentIds ?? [])], records: [], lineItems: [], fields: [],
    warnings: (options.warnings ?? []).slice(0, 20), workbook: spec };
  if (!isSpreadsheetExportSnapshot(snapshot)) throw new Error("The workbook specification was invalid or exceeded the safe limits.");
  return snapshot;
}

export function buildDailyExpenseTemplate(now: Date, language: "en" | "zh" | "de", requestMessageId: string) {
  const header = language === "zh"
    ? ["日期", "费用类别", "说明", "供应商", "发票号码", "项目", "未税金额", "增值税率", "增值税金额", "含税总额", "付款方式", "备注"]
    : language === "de"
      ? ["Datum", "Ausgabenkategorie", "Beschreibung", "Lieferant", "Rechnungsnummer", "Projekt", "Nettobetrag", "MwSt.-Satz", "MwSt.-Betrag", "Bruttobetrag", "Zahlungsart", "Notizen"]
      : ["Date", "Expense category", "Description", "Supplier", "Invoice number", "Project", "Net amount", "VAT rate", "VAT amount", "Gross amount", "Payment method", "Notes"];
  const columns: SpreadsheetColumnSpec[] = header.map((name, index) => ({ header: name,
    type: index === 0 ? "date" : index === 6 || index === 8 || index === 9 ? "currency" : index === 7 ? "percentage" : "text",
    width: index === 0 ? 13 : index === 2 || index === 11 ? 24 : index === 6 || index === 8 || index === 9 ? 15 : 18,
    ...(index === 6 || index === 8 || index === 9 ? { total: true } : {}),
    ...(index === 8 ? { calculation: { operation: "multiply" as const, inputs: [header[6], header[7]] as [string, string] } } : {}),
    ...(index === 9 ? { calculation: { operation: "add" as const, inputs: [header[6], header[8]] as [string, string] } } : {}),
  }));
  return buildCustomSpreadsheetSnapshot({ title: language === "zh" ? "每日业务开支" : language === "de" ? "Tägliche Geschäftsausgaben" : "Daily business expenses",
    sheetName: language === "zh" ? "业务开支" : language === "de" ? "Expenses" : "Expenses", columns, rows: [], blankRows: 100 }, now, language, requestMessageId,
  { template: true, warnings: [language === "zh" ? "空白模板：未添加任何业务记录。金额列将保持空白，合计公式由 AIASK 生成。" :
    language === "de" ? "Leere Vorlage ohne Geschäftsdaten. Summenformeln werden von AIASK erstellt." :
      "Blank template. No business records were added; totals use AIASK-generated formulas."] });
}
