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
  version: 1; fileName: string; language: "en" | "zh" | "de"; sourceDocumentIds: string[]; records: InvoiceExportRecord[];
  lineItems: InvoiceExportLine[]; fields: InvoiceExportField[]; warnings: string[];
};
export type SpreadsheetPreview = {
  fileName: string; requestMessageId: string; columns: string[]; rows: string[][]; warnings: string[];
};

export function isSpreadsheetPreview(value: unknown): value is SpreadsheetPreview {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const preview = value as Record<string, unknown>;
  const columns = preview.columns;
  const rows = preview.rows;
  const warnings = preview.warnings;
  return typeof preview.fileName === "string" && /^AIASK-invoice-summary-\d{8}\.xlsx$/.test(preview.fileName) &&
    typeof preview.requestMessageId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(preview.requestMessageId) &&
    Array.isArray(columns) && columns.length > 0 && columns.length <= 12 && columns.every(item => typeof item === "string" && item.length <= 80) &&
    Array.isArray(rows) && rows.length > 0 && rows.length <= 4 && rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(item => typeof item === "string" && item.length <= 500)) &&
    Array.isArray(warnings) && warnings.length <= 20 && warnings.every(item => typeof item === "string" && item.length <= 500);
}

export function isSpreadsheetExportSnapshot(value: unknown): value is SpreadsheetExportSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  const strings = (row: unknown, keys: string[]) => !!row && typeof row === "object" && !Array.isArray(row) && keys.every(key => typeof (row as Record<string, unknown>)[key] === "string");
  const numeric = (row: unknown, keys: string[]) => !!row && typeof row === "object" && !Array.isArray(row) && keys.every(key => (row as Record<string, unknown>)[key] === null || (typeof (row as Record<string, unknown>)[key] === "number" && Number.isFinite((row as Record<string, number>)[key])));
  return snapshot.version === 1 && typeof snapshot.fileName === "string" && /^AIASK-invoice-summary-\d{8}\.xlsx$/.test(snapshot.fileName) &&
    ["en", "zh", "de"].includes(String(snapshot.language)) &&
    Array.isArray(snapshot.sourceDocumentIds) && snapshot.sourceDocumentIds.length > 0 && snapshot.sourceDocumentIds.length <= 4 &&
    snapshot.sourceDocumentIds.every(id => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) &&
    Array.isArray(snapshot.records) && snapshot.records.length > 0 && snapshot.records.length <= 4 &&
    snapshot.records.every(row => strings(row, ["document", "documentType", "issuer", "invoiceNumber", "invoiceDate", "description", "currency", "paymentStatus"]) && numeric(row, ["quantity", "unitPrice", "netAmount", "vat", "grossAmount", "outstandingAmount"])) &&
    Array.isArray(snapshot.lineItems) && snapshot.lineItems.length <= 120 && snapshot.lineItems.every(row => strings(row, ["document", "invoiceNumber", "description"]) && numeric(row, ["quantity", "unitPrice", "amount"])) &&
    Array.isArray(snapshot.fields) && snapshot.fields.length <= 400 && snapshot.fields.every(row => strings(row, ["document", "field", "value", "review"]) && !!row && typeof row === "object" && ["AI-extracted from source", "Calculated by AIASK"].includes(String((row as Record<string, unknown>).origin))) &&
    Array.isArray(snapshot.warnings) && snapshot.warnings.length <= 20 && snapshot.warnings.every(item => typeof item === "string" && item.length <= 500);
}
