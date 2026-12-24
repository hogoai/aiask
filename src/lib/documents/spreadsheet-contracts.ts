import { MAX_ATTACHED_FILES } from "./attachments";
export type InvoiceExportRecord = {
  document: string; documentType: string; issuer: string; invoiceNumber: string; invoiceDate: string; description: string;
  quantity: number | null; unitPrice: number | null; netAmount: number | null; vatRate: number | null; vat: number | null; grossAmount: number | null;
  currency: string; paymentMethod?: string; paymentStatus: string; outstandingAmount: number | null;
};
export type InvoiceExportLine = {
  document: string; invoiceNumber: string; description: string; quantity: number | null; unitPrice: number | null; amount: number | null;
  userAdded?: true;
  calculatedAmount?: number | null; difference?: number | null;
  validationStatus?: "matches" | "discrepancy" | "rounding" | "possible-adjustment" | "incomplete" | "conflict"; reviewNote?: string;
};
export type InvoiceExportField = {
  document: string; field: string; value: string; origin: "AI-extracted from source" | "Calculated by AIASK"; review: string; sourceReference?: string;
};
export type SpreadsheetColumnType = "text" | "date" | "number" | "currency" | "percentage";
export type SpreadsheetColumnSpec = {
  header: string;
  type: SpreadsheetColumnType;
  width?: number;
  total?: boolean;
  calculation?: { operation: "multiply" | "add"; inputs: [string, string] };
};
export type SpreadsheetWorkbookSpec = {
  title: string;
  sheetName: string;
  columns: SpreadsheetColumnSpec[];
  rows: Array<Array<string | number | null>>;
  blankRows?: number;
};
export type SpreadsheetArtifactMetadata = {
  id: string;
  conversationId: string;
  ownerId: string;
  artifactType: "xlsx";
  createdAt: string;
  modifiedAt?: string;
  version: number;
  parentArtifactId?: string;
  sourceDocumentIds?: string[];
  worksheetNames: string[];
  storageRef?: { kind: "conversation-message"; conversationId: string; requestMessageId: string };
  availability: "available";
};
export type SpreadsheetArtifactReference = {
  artifactId: string;
  ownerId: string;
  fileName: string;
  version: number;
  sourceConversationId: string;
  requestMessageId: string;
  sourceDocumentIds: string[];
  worksheetNames: string[];
};
export type SpreadsheetLineItemColumn = { header: string; values: Array<string | number | null>; type: SpreadsheetColumnType };
export type SpreadsheetExportSnapshot = {
  version: 1; kind?: "invoice" | "table" | "custom" | "template"; fileName: string; language: "en" | "zh" | "de"; sourceDocumentIds: string[]; records: InvoiceExportRecord[];
  lineItems: InvoiceExportLine[]; fields: InvoiceExportField[]; warnings: string[];
  table?: { name: string; columns: string[]; rows: string[][] };
  workbook?: SpreadsheetWorkbookSpec;
  artifact?: SpreadsheetArtifactMetadata;
  lineItemColumns?: SpreadsheetLineItemColumn[];
  lineItemColumnOrder?: string[];
  lineItemHeaderOverrides?: Record<string, string>;
};
export type SpreadsheetPreview = {
  fileName: string; requestMessageId: string; columns: string[]; rows: string[][]; warnings: string[];
  kind?: "invoice" | "table" | "custom" | "template"; totalRows?: number; sizeBytes: number;
  artifactId?: string; artifactVersion?: number;
  details?: { totalRows: number; columns: string[]; rows: string[][]; validationStatuses?: Array<InvoiceExportLine["validationStatus"]> };
};

const isUuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function isSpreadsheetArtifactReference(value: unknown): value is SpreadsheetArtifactReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return isUuid(ref.artifactId) && isUuid(ref.ownerId) && isUuid(ref.sourceConversationId) && isUuid(ref.requestMessageId) &&
    typeof ref.fileName === "string" && /^AIASK-(?:invoice-summary|table)-\d{8}(?:-v\d+)?\.xlsx$|^AIASK-workbook-\d{8}-[0-9a-f]{8}(?:-v\d+)?\.xlsx$/i.test(ref.fileName) &&
    Number.isInteger(ref.version) && Number(ref.version) >= 1 && Number(ref.version) <= 10000 &&
    Array.isArray(ref.sourceDocumentIds) && ref.sourceDocumentIds.length <= MAX_ATTACHED_FILES && ref.sourceDocumentIds.every(isUuid) &&
    Array.isArray(ref.worksheetNames) && ref.worksheetNames.length > 0 && ref.worksheetNames.length <= 8 &&
    ref.worksheetNames.every(name => typeof name === "string" && name.length <= 31 && !/[\\/?*\[\]:]/.test(name));
}

export function isSpreadsheetPreview(value: unknown): value is SpreadsheetPreview {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const preview = value as Record<string, unknown>;
  const columns = preview.columns;
  const rows = preview.rows;
  const warnings = preview.warnings;
  const rawDetails = preview.details;
  const details = rawDetails && typeof rawDetails === "object" && !Array.isArray(rawDetails) ? rawDetails as Record<string, unknown> : undefined;
  const fileNameValid = typeof preview.fileName === "string" &&
      (preview.kind === "table" ? /^AIASK-table-\d{8}(?:-v\d+)?\.xlsx$/.test(preview.fileName) :
      preview.kind === "invoice" ? /^AIASK-invoice-summary-\d{8}(?:-v\d+)?\.xlsx$/.test(preview.fileName) :
        preview.kind === "custom" || preview.kind === "template" ? /^AIASK-workbook-\d{8}-[0-9a-f]{8}(?:-v\d+)?\.xlsx$/.test(preview.fileName) :
          /^AIASK-(?:invoice-summary|table)-\d{8}(?:-v\d+)?\.xlsx$/.test(preview.fileName));
  const detailColumns = details?.columns;
  const detailRows = details?.rows;
  const validationStatuses = details?.validationStatuses;
  const detailsValid = rawDetails === undefined || (!!details && Number.isInteger(details.totalRows) && Number(details.totalRows) >= 0 && Number(details.totalRows) <= 120 &&
    Array.isArray(detailColumns) && detailColumns.length >= 2 && detailColumns.length <= 24 && detailColumns.every(item => typeof item === "string" && item.length <= 80) &&
    Array.isArray(detailRows) && detailRows.length <= 5 && detailRows.every(row => Array.isArray(row) && row.length === detailColumns.length && row.every(item => typeof item === "string" && item.length <= 500)) &&
    (validationStatuses === undefined || (Array.isArray(validationStatuses) && validationStatuses.length === detailRows.length &&
      validationStatuses.every(status => ["matches", "discrepancy", "rounding", "possible-adjustment", "incomplete", "conflict"].includes(String(status))))));
  return fileNameValid && detailsValid &&
    typeof preview.requestMessageId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(preview.requestMessageId) &&
    (preview.kind === undefined || preview.kind === "invoice" || preview.kind === "table" || preview.kind === "custom" || preview.kind === "template") &&
    Number.isInteger(preview.sizeBytes) && Number(preview.sizeBytes) > 0 && Number(preview.sizeBytes) <= 10 * 1024 * 1024 &&
    (preview.artifactId === undefined || (typeof preview.artifactId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(preview.artifactId))) &&
    (preview.artifactVersion === undefined || (Number.isInteger(preview.artifactVersion) && Number(preview.artifactVersion) >= 1 && Number(preview.artifactVersion) <= 10000)) &&
    (preview.totalRows === undefined || (Number.isInteger(preview.totalRows) && Number(preview.totalRows) >= 0 && Number(preview.totalRows) <= 500)) &&
    Array.isArray(columns) && columns.length > 0 && columns.length <= 12 && columns.every(item => typeof item === "string" && item.length <= 80) &&
    Array.isArray(rows) && rows.length > 0 && rows.length <= 6 && rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(item => typeof item === "string" && item.length <= 500)) &&
    Array.isArray(warnings) && warnings.length <= 20 && warnings.every(item => typeof item === "string" && item.length <= 500);
}

export function isSpreadsheetExportSnapshot(value: unknown): value is SpreadsheetExportSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  const artifactValue = snapshot.artifact;
  const artifact = artifactValue && typeof artifactValue === "object" && !Array.isArray(artifactValue)
    ? artifactValue as Record<string, unknown> : undefined;
  const artifactValid = artifactValue === undefined || (!!artifact &&
    typeof artifact.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(artifact.id) &&
    typeof artifact.conversationId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(artifact.conversationId) &&
    typeof artifact.ownerId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(artifact.ownerId) &&
    artifact.artifactType === "xlsx" && typeof artifact.createdAt === "string" && Number.isFinite(Date.parse(artifact.createdAt)) &&
    (artifact.modifiedAt === undefined || (typeof artifact.modifiedAt === "string" && Number.isFinite(Date.parse(artifact.modifiedAt)))) &&
    (artifact.sourceDocumentIds === undefined || (Array.isArray(artifact.sourceDocumentIds) && artifact.sourceDocumentIds.length <= MAX_ATTACHED_FILES && artifact.sourceDocumentIds.every(isUuid))) &&
    (artifact.storageRef === undefined || (!!artifact.storageRef && typeof artifact.storageRef === "object" && !Array.isArray(artifact.storageRef) &&
      (artifact.storageRef as Record<string, unknown>).kind === "conversation-message" &&
      (artifact.storageRef as Record<string, unknown>).conversationId === artifact.conversationId &&
      isUuid((artifact.storageRef as Record<string, unknown>).conversationId) && isUuid((artifact.storageRef as Record<string, unknown>).requestMessageId))) &&
    Number.isInteger(artifact.version) && Number(artifact.version) >= 1 && Number(artifact.version) <= 10000 &&
    (artifact.parentArtifactId === undefined || (typeof artifact.parentArtifactId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(artifact.parentArtifactId))) &&
    (Number(artifact.version) === 1 ? artifact.parentArtifactId === undefined : typeof artifact.parentArtifactId === "string") &&
    artifact.availability === "available" && Array.isArray(artifact.worksheetNames) && artifact.worksheetNames.length > 0 &&
    artifact.worksheetNames.length <= 8 && artifact.worksheetNames.every(name => typeof name === "string" && name.length <= 31 && !/[\\/?*\[\]:]/.test(name)) &&
    new Set(artifact.worksheetNames).size === artifact.worksheetNames.length);
  const strings = (row: unknown, keys: string[]) => !!row && typeof row === "object" && !Array.isArray(row) && keys.every(key => typeof (row as Record<string, unknown>)[key] === "string");
  const numeric = (row: unknown, keys: string[]) => !!row && typeof row === "object" && !Array.isArray(row) && keys.every(key => (row as Record<string, unknown>)[key] === null || (typeof (row as Record<string, unknown>)[key] === "number" && Number.isFinite((row as Record<string, number>)[key])));
  if (snapshot.version !== 1 || !artifactValid || typeof snapshot.fileName !== "string" ||
    !/^AIASK-(?:invoice-summary|table)-\d{8}(?:-v\d+)?\.xlsx$|^AIASK-workbook-\d{8}-[0-9a-f]{8}(?:-v\d+)?\.xlsx$/i.test(snapshot.fileName) ||
      !["en", "zh", "de"].includes(String(snapshot.language)) ||
      !Array.isArray(snapshot.sourceDocumentIds) || snapshot.sourceDocumentIds.length > MAX_ATTACHED_FILES ||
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
      snapshot.lineItemColumns === undefined && snapshot.lineItemColumnOrder === undefined && snapshot.lineItemHeaderOverrides === undefined &&
      Array.isArray(rows) && rows.length >= 1 && rows.length <= 100 &&
      rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(item => typeof item === "string" && item.length <= 500));
  }
  if (snapshot.kind === "custom" || snapshot.kind === "template") {
    const workbookValue: unknown = snapshot.workbook;
    if (!workbookValue || typeof workbookValue !== "object" || Array.isArray(workbookValue) || (snapshot.records as unknown[]).length !== 0 ||
      (snapshot.lineItems as unknown[]).length !== 0 || (snapshot.fields as unknown[]).length !== 0) return false;
    if (snapshot.lineItemColumns !== undefined || snapshot.lineItemColumnOrder !== undefined || snapshot.lineItemHeaderOverrides !== undefined) return false;
    const workbook = workbookValue as Record<string, unknown>;
    const title = workbook.title;
    const sheetName = workbook.sheetName;
    const columns = workbook.columns;
    const rows = workbook.rows;
    const blankRowsValue = workbook.blankRows ?? 0;
    if (typeof title !== "string" || !title.trim() || title.length > 120 || typeof sheetName !== "string" ||
      !sheetName.trim() || sheetName.length > 31 || /[\\/?*\[\]:]/.test(sheetName) ||
      !Array.isArray(columns) || columns.length < 1 || columns.length > 24 || !Array.isArray(rows) || rows.length > 100 ||
      !Number.isInteger(blankRowsValue) || Number(blankRowsValue) < 0 || Number(blankRowsValue) > 500 || rows.length + Number(blankRowsValue) > 500) return false;
    const headers = columns.map(column => column && typeof column === "object" && !Array.isArray(column)
      ? (column as Record<string, unknown>).header : "");
    if (headers.some(header => typeof header !== "string" || !header.trim() || header.length > 80) ||
      new Set(headers.map(header => (header as string).trim().toLowerCase())).size !== headers.length) return false;
    const numericHeaders = new Set(columns.flatMap(column => column && typeof column === "object" && !Array.isArray(column) &&
      ["number", "currency", "percentage"].includes(String((column as Record<string, unknown>).type))
      ? [String((column as Record<string, unknown>).header)] : []));
    const types = new Set(["text", "date", "number", "currency", "percentage"]);
    for (const rawColumn of columns) {
      if (!rawColumn || typeof rawColumn !== "object" || Array.isArray(rawColumn)) return false;
      const column = rawColumn as Record<string, unknown>;
      const type = column.type;
      if (typeof type !== "string" || !types.has(type) ||
        (column.width !== undefined && (!Number.isInteger(column.width) || Number(column.width) < 8 || Number(column.width) > 48)) ||
        (column.total !== undefined && typeof column.total !== "boolean") ||
        (column.total && !["number", "currency", "percentage"].includes(type))) return false;
      if (column.calculation !== undefined) {
        if (!column.calculation || typeof column.calculation !== "object" || Array.isArray(column.calculation)) return false;
        const calculation = column.calculation as Record<string, unknown>;
        const inputs = calculation.inputs;
        if (!(calculation.operation === "multiply" || calculation.operation === "add") ||
          !Array.isArray(inputs) || inputs.length !== 2 ||
          !["number", "currency", "percentage"].includes(type) ||
          !inputs.every((input: unknown) => typeof input === "string" && numericHeaders.has(input)) ||
          inputs.some((input: unknown) => input === column.header)) return false;
      }
    }
    if (!rows.every(row => Array.isArray(row) && row.length === columns.length && row.every((cell, index) => {
      if (cell === null) return true;
      const type = (columns[index] as Record<string, unknown>).type;
      if (type === "date") {
        if (typeof cell !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(cell)) return false;
        const date = new Date(cell + "T00:00:00Z");
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === cell;
      }
      if (type === "text") return typeof cell === "string" && cell.length <= 500;
      return typeof cell === "number" && Number.isFinite(cell) && Math.abs(cell) <= 1_000_000_000_000;
    }))) return false;
    return snapshot.fileName.startsWith("AIASK-workbook-") && (snapshot.kind === "template" ? rows.length === 0 : true);
  }
  if (snapshot.kind !== undefined && snapshot.kind !== "invoice") return false;
  const fileName = snapshot.fileName as string;
  const sourceDocumentIds = snapshot.sourceDocumentIds as unknown[];
  const records = snapshot.records as unknown[];
  const lineItems = snapshot.lineItems as unknown[];
  const fields = snapshot.fields as unknown[];
  const lineItemColumns = snapshot.lineItemColumns;
  const lineItemColumnOrder = snapshot.lineItemColumnOrder;
  const lineItemHeaderOverrides = snapshot.lineItemHeaderOverrides;
  if (lineItemColumns !== undefined && (!Array.isArray(lineItemColumns) || lineItemColumns.length > 12 ||
      !lineItemColumns.every(column => {
        if (!column || typeof column !== "object" || Array.isArray(column)) return false;
        const item = column as Record<string, unknown>;
        const validType = ["text", "date", "number", "currency", "percentage"].includes(String(item.type));
        const validValues = Array.isArray(item.values) && item.values.length === lineItems.length && item.values.every(value => {
          if (value === null) return true;
          if (item.type === "text") return typeof value === "string" && value.length <= 500;
          if (item.type === "date") return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
            Number.isFinite(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
          return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1_000_000_000_000;
        });
        return typeof item.header === "string" && item.header.length > 0 && item.header.length <= 80 && validType && validValues;
      }))) return false;
  if (lineItemColumnOrder !== undefined && (!Array.isArray(lineItemColumnOrder) || lineItemColumnOrder.length > 24 ||
      lineItemColumnOrder.some(item => typeof item !== "string" || item.length > 120) || new Set(lineItemColumnOrder).size !== lineItemColumnOrder.length)) return false;
  if (lineItemHeaderOverrides !== undefined && (!lineItemHeaderOverrides || typeof lineItemHeaderOverrides !== "object" || Array.isArray(lineItemHeaderOverrides) ||
      Object.entries(lineItemHeaderOverrides as Record<string, unknown>).length > 24 ||
      Object.entries(lineItemHeaderOverrides as Record<string, unknown>).some(([key, header]) => key.length > 120 || typeof header !== "string" || !header.trim() || header.length > 80))) return false;
  return fileName.startsWith("AIASK-invoice-summary-") && sourceDocumentIds.length > 0 &&
    records.length > 0 && records.length <= 4 &&
    records.every(row => strings(row, ["document", "documentType", "issuer", "invoiceNumber", "invoiceDate", "description", "currency", "paymentStatus"]) &&
      ((row as Record<string, unknown>).paymentMethod === undefined || typeof (row as Record<string, unknown>).paymentMethod === "string") &&
      numeric(row, ["quantity", "unitPrice", "netAmount", "vat", "grossAmount", "outstandingAmount"]) &&
      ((row as Record<string, unknown>).vatRate === undefined || numeric(row, ["vatRate"]))) &&
    lineItems.length <= 120 && lineItems.every(row => strings(row, ["document", "invoiceNumber", "description"]) && numeric(row, ["quantity", "unitPrice", "amount"]) &&
      ((row as Record<string, unknown>).userAdded === undefined || ((row as Record<string, unknown>).userAdded === true && (row as Record<string, unknown>).amount === null)) &&
      ((row as Record<string, unknown>).calculatedAmount === undefined || numeric(row, ["calculatedAmount"])) &&
      ((row as Record<string, unknown>).difference === undefined || numeric(row, ["difference"])) &&
      ((row as Record<string, unknown>).validationStatus === undefined || ["matches", "discrepancy", "rounding", "possible-adjustment", "incomplete", "conflict"].includes(String((row as Record<string, unknown>).validationStatus))) &&
      ((row as Record<string, unknown>).reviewNote === undefined || (typeof (row as Record<string, unknown>).reviewNote === "string" && String((row as Record<string, unknown>).reviewNote).length <= 500))) &&
    fields.length <= 400 && fields.every(row => strings(row, ["document", "field", "value", "review"]) && !!row && typeof row === "object" &&
      ["AI-extracted from source", "Calculated by AIASK"].includes(String((row as Record<string, unknown>).origin)) &&
      ((row as Record<string, unknown>).sourceReference === undefined || (typeof (row as Record<string, unknown>).sourceReference === "string" && String((row as Record<string, unknown>).sourceReference).length <= 120))) &&
    fileName.startsWith("AIASK-invoice-summary-");
}
