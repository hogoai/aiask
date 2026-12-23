"use client";

import { useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";
import type { SpreadsheetPreview } from "../../lib/documents/spreadsheet-contracts";

export default function SpreadsheetExportCard({ preview, conversationId }: { preview: SpreadsheetPreview; conversationId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ message: preview.requestMessageId });
      if (preview.artifactId && preview.artifactVersion) {
        query.set("artifact", preview.artifactId);
        query.set("version", String(preview.artifactVersion));
      }
      const response = await fetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}/spreadsheet?${query}`, {
        cache: "no-store",
        headers: { "X-Request-Id": preview.requestMessageId },
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(typeof payload?.error?.message === "string" ? payload.error.message : "The spreadsheet could not be downloaded.");
      }
      const blob = await response.blob();
      const signature = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
      if (signature[0] !== 0x50 || signature[1] !== 0x4b) throw new Error("The downloaded file was incomplete. Please retry.");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = preview.fileName;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The spreadsheet could not be downloaded.");
    } finally { setBusy(false); }
  }

  const isConversationTable = preview.kind === "table";
  const detail = preview.details;
  const isTemplate = preview.kind === "template";
  const rowCount = preview.totalRows ?? preview.rows.length;
  const size = preview.sizeBytes < 1024 ? `${preview.sizeBytes} B` : `${(preview.sizeBytes / 1024).toFixed(preview.sizeBytes < 10 * 1024 ? 1 : 0)} KB`;
  const rowSummary = isTemplate ? `${rowCount} blank rows` : isConversationTable || preview.kind === "custom" ? `${rowCount} rows` : `${rowCount} ${rowCount === 1 ? "document" : "documents"}`;
  const financialColumn = (column: string) => /\b(?:amount|price|rate|vat|tax|total|cost|currency|quantity|difference|eur|usd|gbp|chf|(?:netto|brutto|gesamt|positions)?betrag|(?:stück|einzel|gesamt)?preis|mwst|währung|menge|differenz|netto|brutto)\b|(?:金额|价格|单价|数量|差额|税率|增值税|币种|未税|总额)/iu.test(column);
  const stableColumn = (column: string) => /\b(?:document|invoice number|date|reference|number)\b|(?:号码|日期)/iu.test(column);
  const cellClass = (column: string) => financialColumn(column) ? "ch-export-cell--financial" :
    stableColumn(column) ? "ch-export-cell--nowrap" : undefined;
  return <section className="ch-export" aria-label="Excel workbook preview">
    <header><FileSpreadsheet size={18}/><strong>Spreadsheet preview</strong><span>{rowSummary}</span></header>
    <p className="ch-export-note">{isConversationTable ? "Converted from the previous reply. Review the content before downloading." :
      isTemplate ? "Blank workbook template. No business records were added." : preview.kind === "custom" ? "Generated workbook. Review the content before downloading." :
        "AI-extracted values. Check the original document before relying on them."}</p>
    <p className="ch-export-file"><strong>{preview.fileName}</strong><span>Excel workbook · .xlsx · {size}</span></p>
    <div className={"ch-export-table" + (isConversationTable && preview.columns.length <= 4 ? " ch-export-table--compact" : "")}><table><thead><tr>{preview.columns.map(column => <th className={stableColumn(column) ? "ch-export-cell--nowrap" : undefined} key={column}>{column}</th>)}</tr></thead>
      <tbody>{preview.rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td className={cellClass(preview.columns[cellIndex])} key={cellIndex}>{cell || "—"}</td>)}</tr>)}</tbody>
    </table></div>
    {detail && <>
      <p className="ch-export-detail-heading">Line items · {detail.totalRows} rows{detail.rows.length < detail.totalRows ? ` · showing ${detail.rows.length}` : ""}</p>
      <div className="ch-export-table ch-export-table--details" aria-label="Line item verification preview"><table><thead><tr>{detail.columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>{detail.rows.map((row, index) => <tr className={detail.validationStatuses?.[index] === "discrepancy" || detail.validationStatuses?.[index] === "conflict" ? "ch-export-row--review" : undefined} key={index}>
          {row.map((cell, cellIndex) => <td className={cellClass(detail.columns[cellIndex])} key={cellIndex}>{cell || "—"}</td>)}
        </tr>)}</tbody>
      </table></div>
    </>}
    {!!preview.warnings.length && <ul aria-label="Review notes">{preview.warnings.slice(0, 4).map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
    {error && <p role="alert">{error}</p>}
    <button type="button" onClick={() => void download()} disabled={busy}><Download size={16}/>{busy ? "Preparing…" : "Download Excel"}</button>
  </section>;
}
