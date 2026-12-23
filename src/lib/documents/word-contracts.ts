// Shared by the server and the browser. A Word document is saved as this plain
// structure in its conversation; the .docx file is generated from it.

export type WordBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string; align?: "left" | "center" | "right" | "justify" }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "pagebreak" };

export type WordStyle = { font?: string; fontSize?: number; lineSpacing?: number; pageNumbers?: boolean };
export type WordContent = { title: string; showTitle: boolean; language: string; style: WordStyle; blocks: WordBlock[] };
export type WordRequirement = { text: string; status: "met" | "unmet" | "unchecked"; note?: string };
export type WordArtifact = {
  id: string; ownerId: string; conversationId: string; requestMessageId: string;
  version: number; parentArtifactId?: string; createdAt: string;
};
export type WordSnapshot = {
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
  if (value.type === "heading") return [1, 2, 3].includes(value.level as number) && text(value.text, 400);
  if (value.type === "paragraph") return text(value.text, MAX_TEXT) &&
    (value.align === undefined || ["left", "center", "right", "justify"].includes(value.align as string));
  if (value.type === "list") return typeof value.ordered === "boolean" && Array.isArray(value.items) &&
    value.items.length > 0 && value.items.length <= 200 && value.items.every(item => text(item, MAX_TEXT));
  if (value.type !== "table" || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return false;
  const { columns, rows } = value;
  return columns.length > 0 && columns.length <= 12 && columns.every(cell => text(cell, 200, true)) && rows.length <= 300 &&
    rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(cell => text(cell, MAX_CELL, true)));
}

export function wordBlockTexts(block: WordBlock): string[] {
  if (block.type === "pagebreak") return [];
  if (block.type === "list") return block.items;
  if (block.type === "table") return [...block.columns, ...block.rows.flat()];
  return [block.text];
}

export function wordPlainText(content: WordContent) {
  return [...(content.showTitle ? [content.title] : []), ...content.blocks.flatMap(wordBlockTexts)].join("\n").replace(/\*\*/g, "");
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
  return text(value.fileName, 240) && value.fileName.endsWith(".docx") && !/[\\/]/.test(value.fileName) &&
    Array.isArray(value.requirements) && value.requirements.length <= 20 && value.requirements.every(item => record(item) &&
      text(item.text, 300) && ["met", "unmet", "unchecked"].includes(item.status as string) && (item.note === undefined || text(item.note, 400))) &&
    Array.isArray(value.sourceDocumentIds) && value.sourceDocumentIds.length <= 8 &&
    value.sourceDocumentIds.every(id => typeof id === "string" && UUID.test(id)) &&
    [artifact.id, artifact.ownerId, artifact.conversationId, artifact.requestMessageId].every(id => typeof id === "string" && UUID.test(id)) &&
    (artifact.parentArtifactId === undefined || (typeof artifact.parentArtifactId === "string" && UUID.test(artifact.parentArtifactId))) &&
    Number.isSafeInteger(artifact.version) && (artifact.version as number) >= 1 && (artifact.version as number) <= 10_000 &&
    typeof artifact.createdAt === "string" && Number.isFinite(Date.parse(artifact.createdAt));
}

/** Details the user still has to fill in, written as [Name] or 【姓名】. */
export function wordPlaceholders(content: WordContent) {
  const found = wordPlainText(content).match(/\[[^[\]\n]{2,60}\]|【[^【】\n]{1,60}】/g) ?? [];
  return [...new Set(found)].filter(item => /\p{L}/u.test(item)).slice(0, 12);
}

/** Split **bold** marks into runs. */
export function wordRuns(value: string): Array<{ text: string; bold: boolean }> {
  return value.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map(part => /^\*\*[^*]+\*\*$/.test(part)
    ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false });
}

export type WordIntent = "capability" | "retrieve" | "write";

/** An explicit request about a Word file. Later changes to an existing document do not need to name Word. */
export function classifyWordIntent(message: string): WordIntent | null {
  // A file name such as report.docx names a source, not the requested format.
  const q = message.normalize("NFKC").trim().replace(/[^\s，。,]+\.docx?\b/gi, " ");
  const han = /\p{Script=Han}/u.test(q);
  const target = /(?:成|为|到|用|\bto|\binto|\bas|\bals|\bin|\bzu)\s*(?:an?\s+|eine?n?\s+|一份|一个|个)?(?:ms\s+|microsoft\s+)?(?:word\b|docx\b)/iu.test(q);
  const named = target || /\bdocx\b|\b(?:ms|microsoft)[ -]?word\b|\bword[ -]?(?:documents?|docs?|files?|dokumente?n?s?|dateien?|datei|format|version|template|vorlage)\b/i.test(q) ||
    (han && /\bword\b/i.test(q));
  if (!named || /\bin a word\b|\bin other words\b/i.test(q)) return null;
  // "Turn this Word file into Excel" asks for the other format.
  if (/\b(?:excel|xlsx|spreadsheet|pdf|powerpoint|pptx?)\b/i.test(q) && !target) return null;
  if (/^(?:can|could|do|does|will) (?:you|aiask) (?:also )?(?:create|make|write|generate|support|export) (?:an? )?(?:ms |microsoft )?word(?: documents?| docs?| files?)?\s*\?*$/i.test(q) ||
    /^(?:你|您|aiask)?.{0,6}(?:能|可以|会|支持).{0,8}(?:生成|创建|制作|写|做|导出).{0,4}word.{0,4}(?:吗|么)?\s*[?？]*$/iu.test(q) && !/一份|一封|关于|帮我|请/.test(q) ||
    /^kann(?:st du| aiask) (?:auch )?word(?:[ -]?(?:dokumente|dateien))? (?:erstellen|schreiben|exportieren)\s*\?*$/i.test(q)) return "capability";
  const writing = /\b(?:write|create|make|draft|generate|prepare|produce|compose|turn|convert|put|design|build|update|change|revise|edit|add|remove|translate|shorten|rewrite|schreib\w*|erstell\w*|mach\w*|verfass\w*|entwirf|entwerf\w*|generier\w*|wandle|umwandeln|übersetz\w*|änder\w*|füge|ergänz\w*|kürz\w*)\b|写|生成|创建|制作|做|起草|拟|整理|转|修改|改|加|删|翻译|换|准备|设计|新建|润色|缩短/iu.test(q);
  const retrieving = /\b(?:download|open|find|show|where|locate|lade|herunterladen|öffne|finde|suche|zeig\w*|wo)\b|下载|打开|找|在哪|显示|发给我/iu.test(q);
  if (retrieving && !writing) return "retrieve";
  if (/^(?:how|what|why|when|which|who|wie|was|warum|wann)\b|如何|怎么|怎样|为什么|是什么/iu.test(q)) return null;
  return writing || /\b(?:export|save|format|need|want|give me|exportier\w*|speicher\w*|brauche|möchte|gib mir)\b|导出|保存|输出|需要|想要|要一份|给我|来一份|出一份/iu.test(q) ? "write" : null;
}

/** A short request for the file itself inside a conversation that already has one. */
export function requestsCurrentFile(message: string) {
  const q = message.normalize("NFKC").trim();
  return q.length <= 60 && /^(?:请|帮我|麻烦|我要|我想|please |bitte |can i |let me )*(?:重新)?(?:下载|导出|打开|download\b|export\b|open\b|lade\b|öffne\b|exportiere\b)/iu.test(q) &&
    !/(?:并|然后|再|改|加|删|翻译)|\b(?:and|then|und|change|add|translate)\b|\b(?:excel|xlsx|pdf|pptx?)\b/iu.test(q);
}
