import { MAX_EXTRACTED_CHARACTERS } from "./types";
import type { DocumentMimeType } from "./types";

const MAX_SHEETS = 20;

function limitedText(text: string) {
  return text.replace(/[\t ]+\n/g, "\n").trim().slice(0, MAX_EXTRACTED_CHARACTERS);
}

/** Extract only supported private Office formats from bytes already read through the owner's RLS path. */
export async function extractPrivateOfficeText(bytes: Buffer, mimeType: DocumentMimeType) {
  if (mimeType === "application/msword") {
    throw new Error("This legacy Word document cannot be reopened for analysis. Save it as .docx or PDF first.");
  }
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ buffer: bytes });
    const text = limitedText(result.value);
    if (!text) throw new Error("No readable text was found in the private Word document.");
    return text;
  }
  if (mimeType !== "application/vnd.ms-excel" && mimeType !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    throw new Error("This Office file type is not supported for analysis.");

  const XLSX = await import("xlsx");
  const workbook = XLSX.read(bytes, { type: "buffer" });
  if (!workbook.SheetNames.length || workbook.SheetNames.length > MAX_SHEETS)
    throw new Error("The workbook has no worksheets or too many worksheets to analyze safely.");
  const output: string[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const range = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const boundedRange = { s: range.s, e: { r: Math.min(range.e.r, range.s.r + 499), c: Math.min(range.e.c, range.s.c + 49) } };
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, range: boundedRange, blankrows: false, defval: "" }) as unknown[][];
    const content = rows.map(row => row.map(value => String(value ?? "").replace(/[\r\n]+/g, " ")).join(" | ")).join("\n");
    output.push(`Sheet: ${name}\n${content || "[Empty worksheet]"}${range.e.r - range.s.r >= 500 || range.e.c - range.s.c >= 50 ? "\n[Preview truncated]" : ""}`);
  }
  const text = limitedText(output.join("\n\n"));
  if (!text) throw new Error("No readable cell content was found in the private spreadsheet.");
  return text;
}
