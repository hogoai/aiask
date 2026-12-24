"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle } from "lucide-react";
import type { Chart } from "../../lib/analysis/chart-contracts";
import { SizedChart } from "./ChartView";

const PREVIEW_MAX_ROWS = 100;
const PREVIEW_MAX_COLUMNS = 30;

type Props = {
  file: File;
  fileName: string;
  mimeType: string;
  onFailure: (message: string) => void;
};

type RenderedSheet = {
  index: number;
  html: string;
  truncatedRows: boolean;
  truncatedColumns: boolean;
};

function nextPaint() {
  return new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
}

export default function OfficeDocumentPreview({ file, fileName, mimeType, onFailure }: Props) {
  const isWord = mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    || fileName.toLowerCase().endsWith(".docx");
  const wordContainer = useRef<HTMLDivElement>(null);
  const workbookRef = useRef<import("xlsx").WorkBook | null>(null);
  const sheetJsRef = useRef<typeof import("xlsx") | null>(null);
  const onFailureRef = useRef(onFailure);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const [renderedSheet, setRenderedSheet] = useState<RenderedSheet | null>(null);
  const [wordReady, setWordReady] = useState(false);
  const [charts, setCharts] = useState<Array<{ title: string; chart: Chart; place: Element }>>([]);
  const [stage, setStage] = useState("preparing");
  const largeFile = file.size > 5 * 1024 * 1024;

  useEffect(() => {
    onFailureRef.current = onFailure;
  }, [onFailure]);

  useEffect(() => {
    let active = true;
    const wordElement = wordContainer.current;
    workbookRef.current = null;
    sheetJsRef.current = null;

    const readOrRender = async () => {
      try {
        await nextPaint();
        if (!active) return;

        if (isWord) {
          if (!wordElement) throw new Error("The Word preview area is not available.");
          setStage("loading-word-renderer");
          const { renderAsync } = await import("docx-preview");
          if (!active) return;
          setStage("rendering-word");
          await renderAsync(file, wordElement, undefined, {
            className: "aiask-docx-preview",
            inWrapper: true,
            useBase64URL: true,
            renderAltChunks: false,
          });
          // The Word renderer leaves charts out. Those that AIASK made are drawn in their places.
          const places = [...wordElement.querySelectorAll("p")].filter(item => item.classList.contains("aiask-docx-preview_chart"));
          if (active && places.length) {
            const { readWordCharts } = await import("../../lib/documents/chart-shapes");
            const found = await file.arrayBuffer().then(readWordCharts).catch(() => []);
            if (active && found.length === places.length) {
              places.forEach(place => place.replaceChildren());
              setCharts(found.map((item, index) => ({ ...item, place: places[index] })));
            }
          }
          if (active) setWordReady(true);
          return;
        }

        setStage("reading-workbook");
        const XLSX = await import("xlsx");
        const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
        if (!active) return;
        if (workbook.SheetNames.length === 0) throw new Error("This workbook has no worksheets to preview.");
        workbookRef.current = workbook;
        sheetJsRef.current = XLSX;
        setSheetNames(workbook.SheetNames);
        setStage("rendering-worksheet");
      } catch (previewError) {
        if (active) onFailureRef.current(previewError instanceof Error ? previewError.message : "The Office preview could not be rendered.");
      }
    };

    void readOrRender();
    return () => {
      active = false;
      setCharts([]);
      workbookRef.current = null;
      sheetJsRef.current = null;
      wordElement?.replaceChildren();
    };
  }, [file, isWord]);

  useEffect(() => {
    if (isWord || sheetNames.length === 0) return;
    let active = true;

    const renderSheet = async () => {
      try {
        await nextPaint();
        const workbook = workbookRef.current;
        const XLSX = sheetJsRef.current;
        const name = sheetNames[activeSheet];
        const sheet = workbook?.Sheets[name];
        if (!XLSX || !sheet) throw new Error("This worksheet could not be read.");

        const fullRange = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : null;
        const sourceRows = fullRange ? fullRange.e.r - fullRange.s.r + 1 : 0;
        const sourceColumns = fullRange ? fullRange.e.c - fullRange.s.c + 1 : 0;
        const rowCount = Math.max(1, Math.min(PREVIEW_MAX_ROWS, sourceRows));
        const columnCount = Math.max(1, Math.min(PREVIEW_MAX_COLUMNS, sourceColumns));
        const boundedRange = fullRange
          ? {
              s: { r: fullRange.s.r, c: fullRange.s.c },
              e: {
                r: Math.min(fullRange.e.r, fullRange.s.r + rowCount - 1),
                c: Math.min(fullRange.e.c, fullRange.s.c + columnCount - 1),
              },
            }
          : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };

        // Convert only the bounded preview range before HTML is generated.
        const boundedRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          range: boundedRange,
          raw: false,
          defval: "",
          blankrows: true,
        });
        const boundedSheet = XLSX.utils.aoa_to_sheet(boundedRows.length > 0 ? boundedRows : [[""]]);
        const html = XLSX.utils.sheet_to_html(boundedSheet, { header: "", footer: "" });
        const DOMPurify = (await import("dompurify")).default;
        const cleanHtml = DOMPurify.sanitize(html);
        if (active) {
          setRenderedSheet({
            index: activeSheet,
            html: cleanHtml,
            truncatedRows: sourceRows > PREVIEW_MAX_ROWS,
            truncatedColumns: sourceColumns > PREVIEW_MAX_COLUMNS,
          });
        }
      } catch (previewError) {
        if (active) onFailureRef.current(previewError instanceof Error ? previewError.message : "The worksheet could not be rendered.");
      }
    };

    void renderSheet();
    return () => { active = false; };
  }, [activeSheet, isWord, sheetNames]);

  const sheetIsReady = renderedSheet?.index === activeSheet;
  const loading = isWord ? !wordReady : sheetNames.length === 0 || !sheetIsReady;
  const loadingMessage = stage === "loading-word-renderer"
    ? "Loading the local Word renderer…"
    : stage === "rendering-word"
      ? "Rendering the Word document on this device…"
      : stage === "reading-workbook"
        ? "Reading the workbook on this device…"
        : stage === "rendering-worksheet" && sheetNames.length > 0
          ? `Rendering worksheet ${activeSheet + 1} of ${sheetNames.length} locally…`
          : "Preparing the local preview…";

  return <div className="document-local-office-preview">
    {loading && <div className="document-local-preview-status" role="status"><LoaderCircle className="documents-spinner" size={17}/><span>{largeFile ? `Large file over 5 MB. ${loadingMessage}` : loadingMessage}</span></div>}
    {isWord
      ? <><div ref={wordContainer} className="document-local-word-content" />{charts.map(({ title, chart, place }, index) => createPortal(<SizedChart chart={chart} language="" label={title}/>, place, String(index)))}</>
      : <>
        {sheetNames.length > 0 && <div className="document-sheet-tabs" role="tablist" aria-label="Workbook worksheets">
          {sheetNames.map((name, index) => <button
            key={`${index}-${name}`}
            type="button"
            role="tab"
            aria-selected={activeSheet === index}
            className={activeSheet === index ? "active" : ""}
            onClick={() => setActiveSheet(index)}
          >{name}</button>)}
        </div>}
        {sheetIsReady && renderedSheet && <>
          {(renderedSheet.truncatedRows || renderedSheet.truncatedColumns) && <div className="document-preview-truncation" role="note">
            Preview limited to {renderedSheet.truncatedRows && `the first ${PREVIEW_MAX_ROWS} rows`}{renderedSheet.truncatedRows && renderedSheet.truncatedColumns && " and "}{renderedSheet.truncatedColumns && `the first ${PREVIEW_MAX_COLUMNS} columns`} of this worksheet. The original workbook is unchanged; download it to view all data.
          </div>}
          {!loading && <div className="document-local-spreadsheet-content" dangerouslySetInnerHTML={{ __html: renderedSheet.html }} />}
        </>}
      </>}
  </div>;
}
