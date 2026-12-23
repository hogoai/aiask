import JSZip from "jszip";
import { extractRawText } from "mammoth";
import { isWordContent, wordBlockTexts, wordRuns, type WordBlock, type WordContent } from "./word-contracts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const TYPES = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
// A4 with 2.5 cm margins, in twentieths of a point.
const PAGE_WIDTH = 11906;
const MARGIN = 1418;
const TEXT_WIDTH = PAGE_WIDTH - 2 * MARGIN;
const INK = "1F3A34";

function clean(value: string) {
  // XML 1.0 forbids these characters and unpaired surrogates.
  return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?:[^\ud800-\udbff]|^)[\udc00-\udfff]/g, match => match.length > 1 ? match[0] : "");
}
function xml(value: string) {
  return clean(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function runs(value: string, bold = false) {
  return wordRuns(clean(value)).map(run => {
    const properties = run.bold || bold ? "<w:rPr><w:b/><w:bCs/></w:rPr>" : "";
    return run.text.split("\n").map((line, index) =>
      `<w:r>${properties}${index ? "<w:br/>" : ""}${line.split("\t").map((part, tab) => `${tab ? "<w:tab/>" : ""}<w:t xml:space="preserve">${xml(part)}</w:t>`).join("")}</w:r>`).join("");
  }).join("");
}
function paragraph(value: string, properties = "", bold = false) {
  return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}${runs(value, bold)}</w:p>`;
}

/** Word stretches a justified line that ends with a line break, so each such line becomes its own paragraph. */
function justified(value: string) {
  const lines = clean(value).split("\n");
  // Bold text that continues over a break cannot be split. Left alignment never stretches.
  if (lines.some(line => line.split("**").length % 2 === 0)) return paragraph(value);
  return lines.map((line, index) => {
    if (!line.trim()) return "";
    const joined = index < lines.length - 1 && lines[index + 1].trim();
    return paragraph(line, `${joined ? '<w:spacing w:after="0"/>' : ""}<w:jc w:val="both"/>`);
  }).join("");
}

export function columnWidths(columns: string[], rows: string[][], available = TEXT_WIDTH) {
  const wide = (value: string) => [...value].reduce((sum, character) => sum + (/[\u2e80-\uffef]/.test(character) ? 2 : 1), 0);
  const weights = columns.map((column, index) =>
    Math.min(60, Math.max(8, wide(column), ...rows.map(row => Math.max(...row[index].split("\n").map(wide))))));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const widths = weights.map(weight => Math.floor(available * weight / total));
  widths[widths.length - 1] += available - widths.reduce((sum, width) => sum + width, 0);
  return widths;
}

const numeric = /^[-+−]?[€$£¥]?\s?\d[\d.,' ]*\s?(?:%|€|\$|£|¥|EUR|USD|CNY|CHF|GBP|元)?$/;

/** Columns that contain only numbers or amounts. */
export function rightAlignedColumns(block: Extract<WordBlock, { type: "table" }>) {
  return block.columns.map((_, index) => {
    const values = block.rows.map(row => row[index].trim()).filter(Boolean);
    return values.length > 0 && values.every(value => numeric.test(value));
  });
}

function table(block: Extract<WordBlock, { type: "table" }>) {
  const widths = columnWidths(block.columns, block.rows);
  const right = rightAlignedColumns(block);
  const cell = (value: string, index: number, header: boolean) => `<w:tc><w:tcPr><w:tcW w:w="${widths[index]}" w:type="dxa"/>${
    header ? '<w:shd w:val="clear" w:color="auto" w:fill="E8F0ED"/>' : ""}</w:tcPr>${
    paragraph(value, `<w:pStyle w:val="TableText"/>${right[index] ? '<w:jc w:val="right"/>' : ""}`, header)}</w:tc>`;
  const row = (cells: string[], header = false) => `<w:tr><w:trPr><w:cantSplit/>${header ? "<w:tblHeader/>" : ""}</w:trPr>${
    cells.map((value, index) => cell(value, index, header)).join("")}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${TEXT_WIDTH}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${
    widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${
    block.columns.some(column => column.trim()) ? row(block.columns, true) : ""}${block.rows.map(cells => row(cells)).join("")}</w:tbl>${
    // Word needs a paragraph after a table.
    '<w:p><w:pPr><w:spacing w:after="60" w:line="120" w:lineRule="exact"/></w:pPr></w:p>'}`;
}

function body(content: WordContent) {
  let orderedLists = 0;
  const parts = content.showTitle ? [paragraph(content.title, '<w:pStyle w:val="Title"/>')] : [];
  for (const block of content.blocks) {
    if (block.type === "pagebreak") parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    else if (block.type === "heading") parts.push(paragraph(block.text, `<w:pStyle w:val="Heading${block.level}"/>`));
    else if (block.type === "paragraph") parts.push(block.align === "justify" ? justified(block.text)
      : paragraph(block.text, block.align && block.align !== "left" ? `<w:jc w:val="${block.align}"/>` : ""));
    else if (block.type === "table") parts.push(table(block));
    else {
      // Each numbered list restarts at 1.
      const id = block.ordered ? 2 + orderedLists++ : 1;
      parts.push(...block.items.map(item => paragraph(item, `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>`)));
    }
  }
  return { xml: parts.join(""), orderedLists };
}

function styles(content: WordContent) {
  const font = xml(content.style.font ?? "Calibri");
  const eastAsia = content.style.font && /\p{Script=Han}/u.test(content.style.font) ? font : "Microsoft YaHei";
  const size = Math.round((content.style.fontSize ?? 11) * 2);
  const line = Math.round((content.style.lineSpacing ?? 1.15) * 240);
  const chinese = /^zh/i.test(content.language);
  const language = /^[a-z]{2}(?:-[A-Z]{2})?$/.test(content.language) ? content.language : "en-US";
  const tag = ({ de: "de-DE", en: "en-US", zh: "zh-CN", fr: "fr-FR", es: "es-ES", it: "it-IT" } as Record<string, string>)[language] ?? language;
  const heading = (level: number, grow: number, before: number) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="80" w:line="264" w:lineRule="auto"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val="${INK}"/><w:sz w:val="${size + grow}"/><w:szCs w:val="${size + grow}"/></w:rPr></w:style>`;
  return `${HEAD}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${eastAsia}" w:cs="${font}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/><w:lang w:val="${chinese ? "en-US" : tag}" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="${line}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:after="240" w:line="264" w:lineRule="auto"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val="${INK}"/><w:sz w:val="${size + 18}"/><w:szCs w:val="${size + 18}"/></w:rPr></w:style>`
    + heading(1, 10, 320) + heading(2, 5, 240) + heading(3, 2, 180)
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="50" w:after="50" w:line="252" w:lineRule="auto"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/><w:jc w:val="center"/></w:pPr><w:rPr><w:color w:val="6B7A75"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>'
    + `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>${
      ["top", "left", "bottom", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="B8C7C1"/>`).join("")}</w:tblBorders></w:tblPr></w:style></w:styles>`;
}

function numbering(orderedLists: number) {
  const level = (format: string, mark: string, extra = "") => `<w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${mark}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="567" w:hanging="340"/></w:pPr>${extra}</w:lvl>`;
  return `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${level("bullet", "•")}</w:abstractNum><w:abstractNum w:abstractNumId="1">${level("decimal", "%1.")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${
    Array.from({ length: orderedLists }, (_, index) => `<w:num w:numId="${index + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join("")}</w:numbering>`;
}

/** Build a .docx. The same content and date always give the same bytes. */
export async function generateWordFile(content: WordContent, createdAt: string) {
  if (!isWordContent(content)) throw new Error("This Word document is invalid.");
  const date = new Date(createdAt);
  const pageNumbers = content.style.pageNumbers === true;
  const main = body(content);
  const zip = new JSZip();
  const add = (path: string, value: string) => zip.file(path, value, { date, createFolders: false });
  add("[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPES}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${TYPES}styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${TYPES}numbering+xml"/><Override PartName="/word/settings.xml" ContentType="${TYPES}settings+xml"/>${
    pageNumbers ? `<Override PartName="/word/footer1.xml" ContentType="${TYPES}footer+xml"/>` : ""}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  add("_rels/.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  add("docProps/core.xml", `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(content.title)}</dc:title><dc:creator>AIASK</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${date.toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`);
  add("word/_rels/document.xml.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}styles" Target="styles.xml"/><Relationship Id="rId2" Type="${RELS}numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${RELS}settings" Target="settings.xml"/>${
    pageNumbers ? `<Relationship Id="rId4" Type="${RELS}footer" Target="footer1.xml"/>` : ""}</Relationships>`);
  add("word/styles.xml", styles(content));
  add("word/numbering.xml", numbering(main.orderedLists));
  add("word/settings.xml", `${HEAD}<w:settings ${W}><w:defaultTabStop w:val="708"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  if (pageNumbers) add("word/footer1.xml", `${HEAD}<w:ftr ${W}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`);
  add("word/document.xml", `${HEAD}<w:document ${W}><w:body>${main.xml}<w:sectPr>${pageNumbers ? '<w:footerReference w:type="default" r:id="rId4"/>' : ""}<w:pgSz w:w="${PAGE_WIDTH}" w:h="16838"/><w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** Reopen the finished file and confirm that every piece of text is really in it. */
export async function validateWordBytes(content: WordContent, bytes: Buffer) {
  if (bytes.length < 500 || bytes.length > 10 * 1024 * 1024 || bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    throw new Error("The Word file could not be validated.");
  const { value } = await extractRawText({ buffer: bytes });
  const plain = (text: string) => clean(text).replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\s+/g, "");
  const actual = plain(value);
  const expected = [...(content.showTitle ? [content.title] : []), ...content.blocks.flatMap(block =>
    block.type === "table" && !block.columns.some(column => column.trim()) ? block.rows.flat() : wordBlockTexts(block))];
  if (expected.some(text => !actual.includes(plain(text)))) throw new Error("The Word file is missing part of its text.");
}
