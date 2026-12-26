// Shared by the server and the browser. A Word or PDF document is saved as this
// plain structure in its conversation; the file is generated from it.
import { chartRows, isChart, type Chart } from "../analysis/chart-contracts";

export type WordBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string; align?: "center" }
  | { type: "paragraph"; text: string; align?: "left" | "center" | "right" | "justify" }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "chart"; title: string; chart: Chart }
  | { type: "pagebreak" };

export type WordStyle = { font?: string; fontSize?: number; lineSpacing?: number; pageNumbers?: boolean };
export type WordContent = { title: string; showTitle: boolean; language: string; style: WordStyle; blocks: WordBlock[] };
export type WordRequirement = { text: string; status: "met" | "unmet" | "unchecked"; note?: string };
export type WordArtifact = {
  id: string; ownerId: string; conversationId: string; requestMessageId: string;
  version: number; parentArtifactId?: string; createdAt: string;
};
export type DocumentFormat = "docx" | "pdf";
export type WordSnapshot = {
  /** Only PDF is named. Documents without a format are Word files. */
  format?: "pdf";
  version: 1; content: WordContent; fileName: string; requirements: WordRequirement[];
  sourceDocumentIds: string[]; artifact: WordArtifact;
};

export const MAX_WORD_BLOCKS = 400;
export const MAX_WORD_CHARACTERS = 60_000;
const MAX_TEXT = 8000;
const MAX_CELL = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text(value: unknown, limit: number, empty = false): value is string {
  return typeof value === "string" && value.length <= limit && (empty || value.trim().length > 0);
}

function isWordBlock(value: unknown): value is WordBlock {
  if (!record(value)) return false;
  if (value.type === "pagebreak") return true;
  if (value.type === "heading") return [1, 2, 3].includes(value.level as number) && text(value.text, 400) && (value.align === undefined || value.align === "center");
  if (value.type === "paragraph") return text(value.text, MAX_TEXT) &&
    (value.align === undefined || ["left", "center", "right", "justify"].includes(value.align as string));
  if (value.type === "list") return typeof value.ordered === "boolean" && Array.isArray(value.items) &&
    value.items.length > 0 && value.items.length <= 200 && value.items.every(item => text(item, MAX_TEXT));
  if (value.type === "chart") return text(value.title, 200) && isChart(value.chart);
  if (value.type !== "table" || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return false;
  const { columns, rows } = value;
  return columns.length > 0 && columns.length <= 12 && columns.every(cell => text(cell, 200, true)) && rows.length <= 300 &&
    rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(cell => text(cell, MAX_CELL, true)));
}

export function wordBlockTexts(block: WordBlock): string[] {
  if (block.type === "pagebreak") return [];
  if (block.type === "list") return block.items;
  if (block.type === "table") return [...block.columns, ...block.rows.flat()];
  return [block.type === "chart" ? block.title : block.text];
}

export function wordPlainText(content: WordContent) {
  return [...(content.showTitle ? [content.title] : []), ...content.blocks.flatMap(block => [...wordBlockTexts(block), ...(block.type === "chart" ? chartRows(block.chart) : [])])].join("\n").replace(/\*\*/g, "");
}

export function isWordContent(value: unknown): value is WordContent {
  if (!record(value) || !text(value.title, 180) || typeof value.showTitle !== "boolean" || !text(value.language, 20) || !record(value.style)) return false;
  const { font, fontSize, lineSpacing, pageNumbers } = value.style;
  if (font !== undefined && !(text(font, 40) && /^[\p{L}\p{N} -]+$/u.test(font))) return false;
  if (fontSize !== undefined && !(typeof fontSize === "number" && fontSize >= 8 && fontSize <= 24)) return false;
  if (lineSpacing !== undefined && !(typeof lineSpacing === "number" && lineSpacing >= 1 && lineSpacing <= 3)) return false;
  if (pageNumbers !== undefined && typeof pageNumbers !== "boolean") return false;
  if (!Array.isArray(value.blocks) || !value.blocks.length || value.blocks.length > MAX_WORD_BLOCKS || !value.blocks.every(isWordBlock)) return false;
  const length = value.blocks.flatMap(wordBlockTexts).reduce((sum, item) => sum + item.length, 0);
  return length > 0 && length <= MAX_WORD_CHARACTERS;
}

export function isWordSnapshot(value: unknown): value is WordSnapshot {
  if (!record(value) || value.version !== 1 || !isWordContent(value.content) || !record(value.artifact)) return false;
  const { artifact } = value;
  if (value.format !== undefined && value.format !== "pdf") return false;
  return text(value.fileName, 240) && value.fileName.endsWith(value.format === "pdf" ? ".pdf" : ".docx") && !/[\\/]/.test(value.fileName) &&
    Array.isArray(value.requirements) && value.requirements.length <= 20 && value.requirements.every(item => record(item) &&
      text(item.text, 300) && ["met", "unmet", "unchecked"].includes(item.status as string) && (item.note === undefined || text(item.note, 400))) &&
    Array.isArray(value.sourceDocumentIds) && value.sourceDocumentIds.length <= 8 &&
    value.sourceDocumentIds.every(id => typeof id === "string" && UUID.test(id)) &&
    [artifact.id, artifact.ownerId, artifact.conversationId, artifact.requestMessageId].every(id => typeof id === "string" && UUID.test(id)) &&
    (artifact.parentArtifactId === undefined || (typeof artifact.parentArtifactId === "string" && UUID.test(artifact.parentArtifactId))) &&
    Number.isSafeInteger(artifact.version) && (artifact.version as number) >= 1 && (artifact.version as number) <= 10_000 &&
    typeof artifact.createdAt === "string" && Number.isFinite(Date.parse(artifact.createdAt));
}

export function wordFormat(snapshot: Pick<WordSnapshot, "format">): DocumentFormat {
  return snapshot.format ?? "docx";
}

/** Details the user still has to fill in, written as [Name] or 【姓名】. */
export function wordPlaceholders(content: WordContent) {
  const found = wordPlainText(content).match(/\[[^[\]\n]{2,160}\]|【[^【】\n]{1,160}】/g) ?? [];
  return [...new Set(found)].filter(item => /\p{L}/u.test(item)).slice(0, 40);
}

/** Split **bold** marks into runs. */
export function wordRuns(value: string): Array<{ text: string; bold: boolean }> {
  return value.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map(part => /^\*\*[^*]+\*\*$/.test(part)
    ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false });
}

export type WordIntent = "capability" | "retrieve" | "write";

const OTHER_FORMAT = /\b(?:excel|xlsx|spreadsheet|pdf|powerpoint|pptx?|slides?|folien|jpe?g|png)\b|幻灯片|演示文稿|表格/iu;

/** "Make a poster of this" without a named format: a Word page the user can print and change. */
export function requestsPoster(message: string) {
  const q = message.normalize("NFKC").trim();
  if (/邮件|邮箱|提醒|待办|日程|\be-?mail\b|\bremind|\berinner/iu.test(q) || /^(?:how|what|why|when|which|who|wie|was|warum|wann)\b|如何|怎么|怎样|为什么|是什么/iu.test(q)) return false;
  return /(?:做|制作|设计|生成|写|创建|整理|改|变|弄|排|转|要|需要|来)(?!的|过|好|完|了)[^，。；！？\n]{0,16}(?:海报|宣传单|宣传页|传单)/u.test(q) ||
    /\b(?:make|create|design|turn|write|prepare|need|want)\b[^.;!?\n]{0,60}\b(?:poster|flyer|leaflet)\b/i.test(q) ||
    /\b(?:mach\w*|erstell\w*|gestalte\w*|entwirf|schreib\w*|brauche|möchte)\b[^.;!?\n]{0,60}\b(?:plakat|poster|flyer|aushang|handzettel)\b/iu.test(q);
}

/** An explicit request about a Word file. Later changes to an existing document do not need to name Word. */
export function classifyWordIntent(message: string): WordIntent | null {
  // A file name such as report.docx names a source, not the requested format.
  const q = message.normalize("NFKC").trim().replace(/[^\s，。,]+\.docx?\b/gi, " ");
  const han = /\p{Script=Han}/u.test(q);
  const target = /(?:成|为|到|用|\bto|\binto|\bas|\bals|\bin|\bzu)\s*(?:an?\s+|eine?n?\s+|一份|一个|个)?(?:ms\s+|microsoft\s+)?(?:word\b|docx\b)/iu.test(q);
  const named = target || /\bdocx\b|\b(?:ms|microsoft)[ -]?word\b|\bword[ -]?(?:documents?|docs?|files?|dokumente?n?s?|dateien?|datei|format|version|template|vorlage|reports?|berichte?n?)\b/i.test(q) ||
    (han && /\bword\b/i.test(q));
  if (!named && requestsPoster(q) && !OTHER_FORMAT.test(q)) return "write";
  // "Make it a text I can download" or "a letter to print": written text belongs in a document, not in a table.
  if (!named && !OTHER_FORMAT.test(q) && !/邮件|邮箱|\be-?mail|如何|怎么|怎样|为什么|\.txt|markdown/iu.test(q) &&
    (/(?:做|制作|整理|转|变|改|弄|生成|导出|输出|排版|保存)(?:成|为|出)?[^，。；！？\n]{0,8}(?:可以|可|能|能够|供)?(?:直接)?(?:下载|打印)[^，。；！？\n]{0,6}(?:文本|文档|信件|书信|信函|信)/u.test(q) ||
      /\b(?:make|turn|convert|save|export)\b[^.;!?\n]{0,40}\b(?:downloadable|printable)\s+(?:text|document|letter)\b/iu.test(q) ||
      /(?<!\p{L})(?:mach\w*|erstell\w*|wandle)[^.;!?\n]{0,40}(?:herunterladbar|druckbar|druckfertig)\w*\s+(?:text|dokument|brief)/iu.test(q))) return "write";
  if (!named || /\bin a word\b|\bin other words\b/i.test(q)) return null;
  // "Turn this Word file into Excel" asks for the other format.
  if (/\b(?:excel|xlsx|spreadsheet|pdf|powerpoint|pptx?)\b/i.test(q) && !target) return null;
  if (/^(?:can|could|do|does|will) (?:you|aiask) (?:also )?(?:create|make|write|generate|support|export) (?:an? )?(?:ms |microsoft )?word(?: documents?| docs?| files?)?\s*\?*$/i.test(q) ||
    /^(?:你|您|aiask)?.{0,6}(?:能|可以|会|支持).{0,8}(?:生成|创建|制作|写|做|导出).{0,4}word.{0,4}(?:吗|么)?\s*[?？]*$/iu.test(q) && !/一份|一封|关于|帮我|请/.test(q) ||
    /^kann(?:st du| aiask) (?:auch )?word(?:[ -]?(?:dokumente|dateien))? (?:erstellen|schreiben|exportieren)\s*\?*$/i.test(q)) return "capability";
  const writing = /\b(?:write|create|make|draft|generate|prepare|produce|compose|turn|convert|put|design|build|update|change|revise|edit|add|remove|translate|shorten|rewrite|schreib\w*|erstell\w*|mach\w*|verfass\w*|entwirf|entwerf\w*|generier\w*|wandle|umwandeln|übersetz\w*|änder\w*|füge|ergänz\w*|kürz\w*)\b|写|生成|创建|制作|做|起草|拟|整理|转|修改|改|加|删|翻译|换|准备|设计|新建|润色|缩短/iu.test(q);
  const retrieving = /\b(?:download|open|find|show|where|locate|lade|herunterladen|öffne|finde|suche|zeig\w*|wo)\b|下载|打开|找|在哪|显示|发给我/iu.test(q);
  // "Describe the picture and show it as Word": the format is the wanted result, whatever the verb is.
  const reshaping = target && !/\b(?:download|open|find|where|locate|lade|herunterladen|öffne|finde|suche|wo)\b|下载|打开|找|在哪|发给我/iu.test(q) &&
    /打印|印成|展示|呈现|表现|列出|列成|陈述|描述|说明|解释|总结|概括|归纳|汇总|记录|排版|形式|版式|\b(?:print|druck\w*|ausdruck\w*|describe|summari[sz]e|explain|list|present|show|collect|beschreib\w*|erklär\w*|fass\w*|zusammenfass\w*|liste|zeig\w*|darstell\w*)\b/iu.test(q);
  if (retrieving && !writing && !reshaping) return "retrieve";
  if (/^(?:how|what|why|when|which|who|wie|was|warum|wann)\b|如何|怎么|怎样|为什么|是什么/iu.test(q)) return null;
  return writing || reshaping || /\b(?:export|save|format|need|want|give me|exportier\w*|speicher\w*|brauche|möchte|gib mir)\b|导出|保存|输出|需要|想要|要一份|给我|来一份|出一份/iu.test(q) ? "write" : null;
}

const PDF_WRITING = /\b(?:write|create|make|draft|generate|prepare|produce|compose|turn|convert|put|design|export|save|format|print|need|want|give|send|schreib\w*|erstell\w*|mach\w*|verfass\w*|entwirf|entwerf\w*|generier\w*|wandle|umwandeln|konvertier\w*|exportier\w*|speicher\w*|brauche|möchte|gib)\b|写|生成|创建|制作|做|起草|拟|整理|转|导出|保存|存|输出|需要|想要|要|给我|来|出|翻译|换|变|展示|呈现|列出|列成|陈述|描述|总结|概括|归纳|汇总|形式/iu;

/**
 * An explicit request for a new PDF. Unlike Word, a PDF is usually something the
 * user already has, so naming one is not enough: it must be the wanted result.
 */
export function classifyPdfIntent(message: string): Exclude<WordIntent, "retrieve"> | null {
  const q = message.normalize("NFKC").trim().replace(/[^\s，。,]+\.(?:pdf|docx?)\b/gi, " ");
  if (!/\bpdfs?\b/i.test(q)) return null;
  if (/^(?:can|could|do|does|will) (?:you|aiask) (?:also )?(?:create|make|write|generate|support|export) (?:an? )?pdfs?(?: documents?| files?)?\s*\?*$/i.test(q) ||
    /^(?:你|您|aiask)?.{0,6}(?:能|可以|会|支持).{0,8}(?:生成|创建|制作|写|做|导出).{0,4}pdf.{0,4}(?:吗|么)?\s*[?？]*$/iu.test(q) && !/一份|一封|关于|帮我|请|这|把/.test(q) ||
    /^kann(?:st du| aiask) (?:auch )?pdfs?(?:[ -]?(?:dokumente|dateien))? (?:erstellen|schreiben|exportieren)\s*\?*$/i.test(q)) return "capability";
  if (/^(?:how|what|why|when|which|who|wie|was|warum|wann)\b|如何|怎么|怎样|为什么|是什么|\bremind me\b|\berinner\w*|提醒我/iu.test(q)) return null;
  const article = String.raw`(?:an?\s+|eine?[nmr]?\s+|一份|一个|个)?`;
  const into = String.raw`(?:成|为|到|以|用|\bto|\binto|\bas|\bals|\bin|\bzu)\s*`;
  // "Turn this PDF into Word" asks for the other format. With both, the Word file comes first: it can be exported to PDF afterwards.
  if (new RegExp(into + article + String.raw`(?:ms\s+|microsoft\s+)?(?:word|docx|excel|xlsx|spreadsheet|powerpoint|pptx?|markdown|text|jpe?g|png|图片|文本)`, "iu").test(q)) return null;
  // "I received the contract as a PDF" describes a file that already exists.
  const received = /\b(?:received|got|sent me|attached|uploaded|habe|bekommen|erhalten|hochgeladen)\b[^.,;!?]*\bpdf|\bpdf\b[^.,;!?]*\b(?:bekommen|erhalten|hochgeladen)\b|(?:收到|上传|发来|寄来|给我发)[^，。；]*pdf|pdf\s*了/iu.test(q);
  const target = !received && new RegExp(into + article + String.raw`pdf\b`, "iu").test(q);
  const created = /(?:生成|创建|制作|做|写|导出|保存|输出|要|来|给我)\s*(?:一份|一个|一封|个|份)?\s*(?:(?!这|那|该|此|上传|我的|总结|摘要|看|读)[^，。,\s]){0,12}pdf(?!\s*(?:里|中|内|上|的?(?:总结|摘要|概要|内容|重点|翻译|分析|意思)))/iu.test(q) ||
    /\b(?:create|make|write|generate|draft|prepare|produce|export|save|build|erstell\w*|schreib\w*|mach\w*|generier\w*|exportier\w*)\s+(?:(?!of\b|from\b|about\b|this\b|that\b|the\b|my\b|your\b|to\b|von\b|aus\b|über\b|zu[mr]?\b|diese[nmrs]?\b|da[sz]\b|de[nmr]\b|die\b|mein\w*\b)[\p{L}-]+\s+){0,4}pdfs?\b/iu.test(q) ||
    /(?:生成|创建|制作|做|导出|输出|要|来|给我)[^，。,]{0,6}[带含][^，。,]{0,8}图[^，。,]{0,6}pdf|\b(?:eine[nmr]?|an?)\s+pdf[ -]?(?:bericht|report)\b/iu.test(q) ||
    /\bpdf[ -]?(?:格式|版本|版|形式|format|version|datei)/iu.test(q) && !/(?:这|那|该|此)[^，。]{0,4}pdf|\b(?:this|the|my|diese[nmrs]?|die|meine)\s+pdf/iu.test(q);
  return (target || created) && !(received && !created) && PDF_WRITING.test(q) || (target && q.length <= 40) ? "write" : null;
}

const EXPORT_WORDS = [
  /请|帮我|麻烦|可以|能不能|能|我|需要|想要|想|要|给|把|将|这个|这份|这封|这|上面|刚才|当前|最新|的|它|文档|文件|信件|信|报告|合同|内容|格式|版本|版|一份|一个|一下|也|再|直接|现在|重新|导出|转换|转|换|变|另存|保存|存|输出|生成|制作|创建|做|下载|打开|发|成|为|到|用|出|吧|吗|么|谢谢|份|个/gu,
  /\b(?:please|can|could|you|i|we|want|need|would|like|give|me|us|make|create|export|save|convert|turn|change|download|open|generate|get|it|this|that|the|an?|as|to|into|in|of|file|document|letter|report|contract|version|copy|format|also|now|again|current|latest|same|and|thanks?)\b/giu,
  /\b(?:bitte|kannst|du|mir|das|den|die|der|diese[nmrs]?|es|als|ein|eine[nmr]?|auch|noch|jetzt|exportier\w*|speicher\w*|umwandeln|wandle|um|mach\w*|erstell\w*|lade|herunter|herunterladen|konvertier\w*|datei|dokument|brief|bericht|vertrag|zu|danke)\b/giu,
];

/** The format, when a message only asks for the current document as a Word or PDF file and changes nothing else. */
export function requestsExport(message: string): DocumentFormat | null {
  const q = message.normalize("NFKC").trim();
  if (q.length > 80 || /(?:一份|一封|一个)(?:信|报告|合同)|\ban?\s+(?:letter|report|contract)\b|\beine?n?\s+(?:brief|bericht|vertrag)\b/iu.test(q)) return null;
  const pdf = /\bpdf\b/i.test(q);
  const word = /\bword\b|\bdocx\b/i.test(q);
  if (!pdf && !word) return null;
  const rest = EXPORT_WORDS.reduce((value, words) => value.replace(words, " "), q.replace(/\b(?:ms|microsoft|word|docx|pdf)\b/gi, " "));
  if (/[\p{L}\p{N}]/u.test(rest)) return null;
  if (pdf && word) return classifyPdfIntent(q) ? "pdf" : classifyWordIntent(q) && /(?:成|为|到|\bto|\binto|\bas|\bals|\bin)\s*(?:an?\s+)?(?:word|docx)/iu.test(q) && !/[和与及]|\b(?:and|und)\b/iu.test(q) ? "docx" : null;
  return pdf ? "pdf" : "docx";
}

/** A short request for the file itself inside a conversation that already has one. */
export function requestsCurrentFile(message: string) {
  const q = message.normalize("NFKC").trim();
  return q.length <= 60 && /^(?:请|帮我|麻烦|我要|我想|please |bitte |can i |let me )*(?:重新)?(?:下载|导出|打开|download\b|export\b|open\b|lade\b|öffne\b|exportiere\b)/iu.test(q) &&
    !/(?:并|然后|再|改|加|删|翻译)|\b(?:and|then|und|change|add|translate)\b|\b(?:excel|xlsx|pdf|pptx?)\b/iu.test(q);
}
