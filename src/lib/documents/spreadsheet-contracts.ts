export type InvoiceExportRecord = {
  document: string; documentType: string; issuer: string; invoiceNumber: string; invoiceDate: string; description: string;
  quantity: number | null; unitPrice: number | null; netAmount: number | null; vat: number | null; grossAmount: number | null;
  currency: string; paymentStatus: string; outstandingAmount: number | null;
};
export type InvoiceExportLine = {
  document: string; invoiceNumber: string; description: string; quantity: number | null; unitPrice: number | null; amount: number | null;
};
export type InvoiceExportField = {
  document: string; field: string; value: string; origin: "AI-extracted from source" | "Calculated by AIASK"; review: string;
};
export type SpreadsheetExportSnapshot = {
  version: 1; kind?: "invoice" | "table"; fileName: string; language: "en" | "zh" | "de"; sourceDocumentIds: string[]; records: InvoiceExportRecord[];
  lineItems: InvoiceExportLine[]; fields: InvoiceExportField[]; warnings: string[];
  table?: { name: string; columns: string[]; rows: string[][] };
};
export type SpreadsheetPreview = {
  fileName: string; requestMessageId: string; columns: string[]; rows: string[][]; warnings: string[];
  kind?: "invoice" | "table"; totalRows?: number;
};

export function isSpreadsheetPreview(value: unknown): value is SpreadsheetPreview {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const preview = value as Record<string, unknown>;
  const columns = preview.columns;
  const rows = preview.rows;
  const warnings = preview.warnings;
  const fileNameValid = typeof preview.fileName === "string" &&
    (preview.kind === "table" ? /^AIASK-table-\d{8}\.xlsx$/.test(preview.fileName) :
      preview.kind === "invoice" ? /^AIASK-invoice-summary-\d{8}\.xlsx$/.test(preview.fileName) : /^AIASK-(?:invoice-summary|table)-\d{8}\.xlsx$/.test(preview.fileName));
  return fileNameValid &&
    typeof preview.requestMessageId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(preview.requestMessageId) &&
    (preview.kind === undefined || preview.kind === "invoice" || preview.kind === "table") &&
    (preview.totalRows === undefined || (Number.isInteger(preview.totalRows) && Number(preview.totalRows) >= 1 && Number(preview.totalRows) <= 100)) &&
    Array.isArray(columns) && columns.length > 0 && columns.length <= 12 && columns.every(item => typeof item === "string" && item.length <= 80) &&
    Array.isArray(rows) && rows.length > 0 && rows.length <= 6 && rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(item => typeof item === "string" && item.length <= 500)) &&
    Array.isArray(warnings) && warnings.length <= 20 && warnings.every(item => typeof item === "string" && item.length <= 500);
}

export function isSpreadsheetExportSnapshot(value: unknown): value is SpreadsheetExportSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  const strings = (row: unknown, keys: string[]) => !!row && typeof row === "object" && !Array.isArray(row) && keys.every(key => typeof (row as Record<string, unknown>)[key] === "string");
  const numeric = (row: unknown, keys: string[]) => !!row && typeof row === "object" && !Array.isArray(row) && keys.every(key => (row as Record<string, unknown>)[key] === null || (typeof (row as Record<string, unknown>)[key] === "number" && Number.isFinite((row as Record<string, number>)[key])));
  if (snapshot.version !== 1 || typeof snapshot.fileName !== "string" ||
      !/^AIASK-(?:invoice-summary|table)-\d{8}\.xlsx$/.test(snapshot.fileName) ||
      !["en", "zh", "de"].includes(String(snapshot.language)) ||
      !Array.isArray(snapshot.sourceDocumentIds) || snapshot.sourceDocumentIds.length > 4 ||
      !snapshot.sourceDocumentIds.every(id => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) ||
      !Array.isArray(snapshot.records) || !Array.isArray(snapshot.lineItems) || !Array.isArray(snapshot.fields) ||
      !Array.isArray(snapshot.warnings) || snapshot.warnings.length > 20 || !snapshot.warnings.every(item => typeof item === "string" && item.length <= 500)) return false;
  if (snapshot.kind === "table") {
    const table = snapshot.table;
    if (!table || typeof table !== "object" || Array.isArray(table)) return false;
    const tableRecord = table as Record<string, unknown>;
    const columns = tableRecord.columns;
    const rows = tableRecord.rows;
    return snapshot.fileName.startsWith("AIASK-table-") && (snapshot.records as unknown[]).length === 0 && (snapshot.lineItems as unknown[]).length === 0 &&
      (snapshot.fields as unknown[]).length === 0 && typeof tableRecord.name === "string" && tableRecord.name.length <= 31 &&
      Array.isArray(columns) && columns.length >= 2 && columns.length <= 12 && columns.every(item => typeof item === "string" && item.length <= 80) &&
      Array.isArray(rows) && rows.length >= 1 && rows.length <= 100 &&
      rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(item => typeof item === "string" && item.length <= 500));
  }
  if (snapshot.kind !== undefined && snapshot.kind !== "invoice") return false;
  const fileName = snapshot.fileName as string;
  const sourceDocumentIds = snapshot.sourceDocumentIds as unknown[];
  const records = snapshot.records as unknown[];
  const lineItems = snapshot.lineItems as unknown[];
  const fields = snapshot.fields as unknown[];
  return fileName.startsWith("AIASK-invoice-summary-") && sourceDocumentIds.length > 0 &&
    records.length > 0 && records.length <= 4 &&
    records.every(row => strings(row, ["document", "documentType", "issuer", "invoiceNumber", "invoiceDate", "description", "currency", "paymentStatus"]) && numeric(row, ["quantity", "unitPrice", "netAmount", "vat", "grossAmount", "outstandingAmount"])) &&
    lineItems.length <= 120 && lineItems.every(row => strings(row, ["document", "invoiceNumber", "description"]) && numeric(row, ["quantity", "unitPrice", "amount"])) &&
    fields.length <= 400 && fields.every(row => strings(row, ["document", "field", "value", "review"]) && !!row && typeof row === "object" && ["AI-extracted from source", "Calculated by AIASK"].includes(String((row as Record<string, unknown>).origin))) &&
    fileName.startsWith("AIASK-invoice-summary-");
}
