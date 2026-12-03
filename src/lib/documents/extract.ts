import { MAX_EXTRACTED_CHARACTERS } from "./types";

export type ExtractionProgress = (message: string) => void;

const LEGACY_WORD_CONVERSION_MESSAGE = "This legacy .doc file can’t be read here. Save it as .docx or PDF, then try again.";

function limitedText(chunks: string[]) {
  return chunks.join("\n\n").replace(/[\t ]+\n/g, "\n").trim().slice(0, MAX_EXTRACTED_CHARACTERS);
}

function textFromPdfItems(items: unknown[]) {
  return items.flatMap(item => item && typeof item === "object" && "str" in item && typeof item.str === "string" ? [item.str] : []).join(" ");
}

export async function extractDocumentText(file: File, onProgress: ExtractionProgress = () => {}) {
  if (typeof window === "undefined") throw new Error("Document text extraction runs in your browser only.");
  const extension = file.name.toLowerCase().split(".").pop();
  const isLegacyWord = extension === "doc" || file.type === "application/msword";
  if (isLegacyWord) throw new Error(LEGACY_WORD_CONVERSION_MESSAGE);

  const isDocx = extension === "docx" || file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const isSpreadsheet = extension === "xls" || extension === "xlsx"
    || file.type === "application/vnd.ms-excel"
    || file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  if (isDocx) {
    onProgress("Reading Word document…");
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    const text = limitedText([result.value]);
    if (!text) throw new Error("No readable text was found in this Word document.");
    return { text, method: "Word text extraction" as const };
  }

  if (isSpreadsheet) {
    onProgress("Opening spreadsheet…");
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const sheetNames = workbook.SheetNames;
    if (sheetNames.length === 0) throw new Error("This spreadsheet has no worksheets.");

    const sheetHeaders = sheetNames.map(name => `Sheet: ${name}\n`);
    const separatorCharacters = Math.max(0, sheetNames.length - 1) * 2;
    const csvCharacters = MAX_EXTRACTED_CHARACTERS - separatorCharacters - sheetHeaders.reduce((total, header) => total + header.length, 0);
    if (csvCharacters < 0) throw new Error("This workbook has too many worksheets to fit in the text preview.");
    const perSheetCharacters = Math.floor(csvCharacters / sheetNames.length);
    const sheetTexts = sheetNames.map((name, index) => {
      onProgress(`Reading worksheet ${index + 1} of ${sheetNames.length}…`);
      const sheet = workbook.Sheets[name];
      if (!sheet) return `Sheet: ${name}\n[Worksheet could not be read]`;
      const rangeRef = sheet["!ref"];
      const sourceRange = rangeRef ? XLSX.utils.decode_range(rangeRef) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
      const boundedRange = {
        s: sourceRange.s,
        e: {
          r: Math.min(sourceRange.e.r, sourceRange.s.r + 499),
          c: Math.min(sourceRange.e.c, sourceRange.s.c + 49),
        },
      };
      const rows: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
        header: 1,
        raw: false,
        range: boundedRange,
        blankrows: false,
        defval: "",
      });
      const csv = rows.map(row => row.map(cell => {
        const value = cell === null || cell === undefined ? "" : String(cell);
        return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
      }).join(",")).join("\n");
      const bounded = sourceRange.e.r - sourceRange.s.r >= 500 || sourceRange.e.c - sourceRange.s.c >= 50;
      const needsNotice = bounded || csv.length > perSheetCharacters;
      const previewNotice = needsNotice && perSheetCharacters >= 20 ? "\n[Preview truncated]" : "";
      const csvText = (csv || "[Empty worksheet]").slice(0, Math.max(0, perSheetCharacters - previewNotice.length));
      return `${sheetHeaders[index]}${csvText}${previewNotice}`;
    });
    const text = limitedText(sheetTexts);
    if (!text) throw new Error("No readable cell content was found in this spreadsheet.");
    return { text, method: "Spreadsheet CSV extraction" as const };
  }

  async function createOcrWorker() {
    const { createWorker } = await import("tesseract.js");
    return createWorker("eng+deu+chi_sim", 1, {
      logger: message => {
        if (message.status === "recognizing text" && typeof message.progress === "number") {
          onProgress(`Reading text… ${Math.round(message.progress * 100)}%`);
        }
      },
    });
  }

  if (file.type !== "application/pdf") {
    const worker = await createOcrWorker();
    try {
      onProgress("Reading text from image…");
      const result = await worker.recognize(file);
      const text = limitedText([result.data.text]);
      if (!text) throw new Error("No readable text was found in this image.");
      return { text, method: "OCR" as const };
    } finally {
      await worker.terminate();
    }
  }

  onProgress("Reading PDF pages…");
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  if (pdf.numPages > 20) throw new Error("This PDF has more than 20 pages. Split it into smaller files and try again.");

  const textPages: string[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    onProgress(`Reading PDF page ${pageNumber} of ${pdf.numPages}…`);
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    textPages.push(textFromPdfItems(content.items));
  }
  const embeddedText = limitedText(textPages);
  if (embeddedText.length > 80) return { text: embeddedText, method: "PDF text extraction" as const };

  const worker = await createOcrWorker();
  try {
    const ocrPages = Math.min(pdf.numPages, 6);
    const imagePages: string[] = [];
    for (let pageNumber = 1; pageNumber <= ocrPages; pageNumber += 1) {
      onProgress(`Scanning PDF page ${pageNumber} of ${ocrPages}…`);
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser could not prepare the PDF page for scanning.");
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const result = await worker.recognize(canvas);
      imagePages.push(result.data.text);
      canvas.width = 0;
      canvas.height = 0;
    }
    const text = limitedText(imagePages);
    if (!text) throw new Error("No readable text was found in the first six scanned PDF pages.");
    return { text, method: "PDF OCR" as const };
  } finally {
    await worker.terminate();
  }
}
