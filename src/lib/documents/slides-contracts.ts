// Shared by the server and the browser. A presentation is saved as this plain
// structure in its conversation; the .pptx is generated from it.
import { chartRows, isChart, type Chart } from "../analysis/chart-contracts";
import type { WordArtifact, WordIntent, WordRequirement } from "./word-contracts";

export type SlideColumn = { heading: string; items: string[] };
/** One key figure, such as 180 with the label trade fairs per year. */
export type SlideStat = { value: string; label: string };
/** One entry of a timeline, a process or a set of cards. */
export type SlideItem = {
  title: string; text: string;
  /** Name of a lucide icon. An unknown one is not drawn. */
  icon?: string;
  /** Date or period in a timeline. */
  label?: string;
  /** Makes a step of a process a decision: what happens if the answer is no. */
  otherwise?: string;
};
export type SlideRow = { label: string; left: string; right: string };
export type Slide = { notes?: string } & (
  | { layout: "cover"; title: string; text: string; icon?: string }
  | { layout: "closing"; title: string; text: string; icon?: string }
  | { layout: "timeline"; title: string; items: SlideItem[] }
  | { layout: "process"; title: string; start?: number; items: SlideItem[] }
  | { layout: "cards"; title: string; items: SlideItem[] }
  /** Two sides, compared row by row. */
  | { layout: "compare"; title: string; left: string; right: string; rows: SlideRow[] }
  /** start is the first number when a numbered list continues from the slide before. */
  | { layout: "bullets"; title: string; ordered: boolean; start?: number; items: string[] }
  | { layout: "columns"; title: string; left: SlideColumn; right: SlideColumn }
  | { layout: "table"; title: string; columns: string[]; rows: string[][] }
  /** text is a line below the figures, such as their source. */
  | { layout: "stats"; title: string; stats: SlideStat[]; text: string }
  /** text is the finding below the chart. */
  | { layout: "chart"; title: string; chart: Chart; text: string }
);
export type SlideLayout = Slide["layout"];

/** dark, main, tint, soft */
export const SLIDE_COLORS = {
  green: ["17453B", "2F7D6B", "EAF3F0", "6FB7A4"],
  blue: ["16324F", "2A6F9E", "E9F1F7", "7FB3D5"],
  red: ["5A1A22", "A63A46", "F8ECEC", "D98C8C"],
  purple: ["3A2454", "6E4A9E", "F1ECF8", "AE93D1"],
  orange: ["5C2E0E", "B0561A", "FBEFE6", "E0A070"],
  gray: ["2B3238", "56636E", "EEF1F3", "9AA7B1"],
} as const;
export type SlideColor = keyof typeof SLIDE_COLORS;

/** classic is the look of presentations made before there were styles. */
export const SLIDE_STYLES = ["classic", "modern", "playful", "dark", "elegant", "pixel"] as const;
export type SlideStyle = (typeof SLIDE_STYLES)[number];

export type SlideDeck = { title: string; language: string; color: SlideColor; style?: SlideStyle; slides: Slide[] };
export type SlideSnapshot = {
  version: 1; content: SlideDeck; fileName: string; requirements: WordRequirement[];
  sourceDocumentIds: string[]; artifact: WordArtifact;
};

export const MAX_SLIDES = 40;
export const MAX_SLIDE_TEXT = 600;
export const MAX_SLIDE_TITLE = 180;
export const MAX_SLIDE_NOTES = 3000;
export const MAX_SLIDE_COLUMNS = 7;
export const MAX_SLIDE_STATS = 4;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text(value: unknown, limit: number, empty = false): value is string {
  return typeof value === "string" && value.length <= limit && (empty || value.trim().length > 0);
}
const items = (value: unknown) => Array.isArray(value) && value.length > 0 && value.length <= 30 && value.every(item => text(item, MAX_SLIDE_TEXT));
const icon = (value: unknown) => value === undefined || (typeof value === "string" && /^[a-z0-9-]{1,40}$/.test(value));
const entry = (value: unknown) => record(value) && text(value.title, MAX_SLIDE_TITLE) && text(value.text, MAX_SLIDE_TEXT, true) && icon(value.icon) &&
  (value.label === undefined || text(value.label, MAX_SLIDE_TITLE)) && (value.otherwise === undefined || text(value.otherwise, MAX_SLIDE_TEXT));
const starts = (value: unknown) => value === undefined || (Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 999);
const column = (value: unknown) => record(value) && text(value.heading, MAX_SLIDE_TITLE, true) && items(value.items);

function isSlide(value: unknown): value is Slide {
  if (!record(value) || !text(value.title, MAX_SLIDE_TITLE) || (value.notes !== undefined && !text(value.notes, MAX_SLIDE_NOTES))) return false;
  if (value.layout === "cover" || value.layout === "closing") return text(value.text, MAX_SLIDE_TEXT, true) && icon(value.icon);
  if (value.layout === "timeline" || value.layout === "process" || value.layout === "cards") return Array.isArray(value.items) && value.items.length > 0 && value.items.length <= 12 &&
    value.items.every(entry) && starts(value.start) && (value.layout !== "timeline" || value.items.every(item => text(item.label, MAX_SLIDE_TITLE)));
  if (value.layout === "compare") return text(value.left, MAX_SLIDE_TITLE) && text(value.right, MAX_SLIDE_TITLE) && Array.isArray(value.rows) && value.rows.length > 0 && value.rows.length <= 12 &&
    value.rows.every(row => record(row) && text(row.label, MAX_SLIDE_TITLE, true) && text(row.left, MAX_SLIDE_TEXT) && text(row.right, MAX_SLIDE_TEXT));
  if (value.layout === "bullets") return typeof value.ordered === "boolean" && items(value.items) && starts(value.start);
  if (value.layout === "columns") return column(value.left) && column(value.right);
  if (value.layout === "chart") return text(value.text, MAX_SLIDE_TEXT, true) && isChart(value.chart);
  if (value.layout === "stats") return text(value.text, MAX_SLIDE_TEXT, true) && Array.isArray(value.stats) && value.stats.length > 0 && value.stats.length <= MAX_SLIDE_STATS &&
    value.stats.every(stat => record(stat) && text(stat.value, MAX_SLIDE_TITLE) && text(stat.label, MAX_SLIDE_TEXT, true));
  if (value.layout !== "table" || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return false;
  const { columns, rows } = value;
  return columns.length > 0 && columns.length <= MAX_SLIDE_COLUMNS && columns.every(cell => text(cell, MAX_SLIDE_TEXT, true)) &&
    rows.length > 0 && rows.length <= 30 &&
    rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(cell => text(cell, MAX_SLIDE_TEXT, true)));
}

export function isSlideDeck(value: unknown): value is SlideDeck {
  return record(value) && text(value.title, MAX_SLIDE_TITLE) && text(value.language, 20) &&
    typeof value.color === "string" && Object.hasOwn(SLIDE_COLORS, value.color) && (value.style === undefined || SLIDE_STYLES.includes(value.style as SlideStyle)) &&
    Array.isArray(value.slides) && value.slides.length > 0 && value.slides.length <= MAX_SLIDES && value.slides.every(isSlide);
}

export function isSlideSnapshot(value: unknown): value is SlideSnapshot {
  if (!record(value) || value.version !== 1 || !isSlideDeck(value.content) || !record(value.artifact)) return false;
  const { artifact } = value;
  return text(value.fileName, 240) && value.fileName.endsWith(".pptx") && !/[\\/]/.test(value.fileName) &&
    Array.isArray(value.requirements) && value.requirements.length <= 20 && value.requirements.every(item => record(item) &&
      text(item.text, 300) && ["met", "unmet", "unchecked"].includes(item.status as string) && (item.note === undefined || text(item.note, 400))) &&
    Array.isArray(value.sourceDocumentIds) && value.sourceDocumentIds.length <= 8 &&
    value.sourceDocumentIds.every(id => typeof id === "string" && UUID.test(id)) &&
    [artifact.id, artifact.ownerId, artifact.conversationId, artifact.requestMessageId].every(id => typeof id === "string" && UUID.test(id)) &&
    (artifact.parentArtifactId === undefined || (typeof artifact.parentArtifactId === "string" && UUID.test(artifact.parentArtifactId))) &&
    Number.isSafeInteger(artifact.version) && (artifact.version as number) >= 1 && (artifact.version as number) <= 10_000 &&
    typeof artifact.createdAt === "string" && Number.isFinite(Date.parse(artifact.createdAt));
}

/** Every text on a slide in reading order, without its notes. */
export function slideTexts(slide: Slide): string[] {
  if (slide.layout === "cover" || slide.layout === "closing") return [slide.title, slide.text];
  if (slide.layout === "bullets") return [slide.title, ...slide.items];
  if (slide.layout === "columns") return [slide.title, slide.left.heading, ...slide.left.items, slide.right.heading, ...slide.right.items];
  if (slide.layout === "stats") return [slide.title, ...slide.stats.flatMap(stat => [stat.value, stat.label]), slide.text];
  if (slide.layout === "chart") return [slide.title, slide.text];
  if (slide.layout === "timeline" || slide.layout === "process" || slide.layout === "cards") return [slide.title, ...slide.items.flatMap(item => [...(item.label ? [item.label] : []), item.title, item.text, ...(item.otherwise ? [item.otherwise] : [])])];
  if (slide.layout === "compare") return [slide.title, slide.left, slide.right, ...slide.rows.flatMap(row => [row.label, row.left, row.right])];
  return [slide.title, ...slide.columns, ...slide.rows.flat()];
}

export function deckPlainText(deck: SlideDeck) {
  return deck.slides.map((slide, index) => [`${index + 1}. ${slide.title}`, ...slideTexts(slide).slice(1), ...(slide.layout === "chart" ? chartRows(slide.chart) : []), ...(slide.notes ? [slide.notes] : [])]
    .filter(line => line.trim()).join("\n")).join("\n\n").replace(/\*\*/g, "");
}

/** Details the user still has to fill in, written as [Name] or 【姓名】. */
export function deckPlaceholders(deck: SlideDeck) {
  const found = deckPlainText(deck).match(/\[[^[\]\n]{2,160}\]|【[^【】\n]{1,160}】/g) ?? [];
  return [...new Set(found)].filter(item => /\p{L}/u.test(item)).slice(0, 40);
}

const NOUN = String.raw`(?:power\s?points?|pptx?s?\b|幻灯片|演示文稿|演示文档|slide\s?(?:decks?|shows?)\b|slides\b|pitch\s?decks?\b|presentations?\b|präsentation(?:en)?\b|folien\b)`;
const INTO = String.raw`(?:成|为|到|用|以|\bto|\binto|\bas|\bals|\bin|\bzu)\s*(?:an?\s+|eine?[nmr]?\s+|一份|一个|一套|个)?(?:ms\s+|microsoft\s+)?`;
/** What follows makes it about something other than the slides themselves. */
const ABOUT = String.raw`(?!\s*(?:的?(?:计划|大纲|提纲|技巧|模板|步骤|建议|时间|软件|区别)|的(?:总结|摘要|内容|重点)|(?:outline|tips?|skills?|template|date|time|software|gliederung|tipps)\b))`;

/**
 * An explicit request for a new or changed PowerPoint file. Reading an existing
 * one, reminders, tasks and advice about presenting stay ordinary chat.
 */
export function classifySlidesIntent(message: string): WordIntent | null {
  // A file name such as plan.pptx names a source, not the requested format.
  const q = message.normalize("NFKC").trim().replace(/[^\s，。,]+\.(?:pptx?|docx?|pdf|xlsx?)\b/gi, " ");
  if (!new RegExp(NOUN, "iu").test(q)) return null;
  if (/^(?:can|could|do|does|will) (?:you|aiask) (?:also )?(?:create|make|write|generate|support|export) (?:an? )?(?:ms |microsoft )?(?:powerpoint|pptx?|slides?|slide decks?|presentations?)(?: (?:presentations?|files?|slides|decks?))?\s*\?*$/i.test(q) ||
    /^(?:你|您|aiask)?.{0,6}(?:能|可以|会|支持).{0,8}(?:生成|创建|制作|写|做|导出).{0,4}(?:ppt|powerpoint|幻灯片|演示文稿).{0,4}(?:吗|么)?\s*[?？]*$/iu.test(q) && !/一份|一个|一套|关于|帮我|请|这|把/.test(q) ||
    /^kann(?:st du| aiask) (?:auch )?(?:powerpoint|pptx?|präsentationen|folien)(?:[ -]?(?:präsentationen|dateien))? (?:erstellen|machen|exportieren)\s*\?*$/i.test(q)) return "capability";
  if (/提醒|待办|日程|日历|\bremind|\bto-?do\b|\btasks?\b|\bcalendar\b|\berinner|\baufgabe|\bkalender/iu.test(q)) return null;
  if (/^(?:how|what|why|when|which|who|where|did|has|have|is|are|was|wie|warum|wann|wo|wer|ist)\b|如何|怎么|怎样|为什么|是什么/iu.test(q) &&
    !/\bwhere(?: is|'s) my\b|\bwo ist (?:meine|die)\b/iu.test(q)) return null;
  const target = new RegExp(INTO + NOUN, "iu").test(q);
  // "Turn these slides into Word" asks for the other format, and "email him about the presentation" for an email.
  // Prices shown in a table on a slide, or a deck based on what a Word file says, are still slides.
  if (!target && (new RegExp(INTO + String.raw`(?:word|docx|pdf|文档|e-?mail|邮件)(?!\s*(?:文档|文件)?(?:的|里|中|内容))`, "iu").test(q) ||
    new RegExp(String.raw`(?:把|将|从)[^，。；！？\n]{0,20}` + NOUN + String.raw`(?!\s*的?第)[^，。；！？\n]{0,30}(?:成|为|到)\s*(?:一份|一个|个)?(?:excel|xlsx|表格)`, "iu").test(q) ||
    /\b(?:to|into|as|als|in|zu)\s+(?:an?\s+|eine?[nmr]?\s+)?(?:excel|xlsx|spreadsheet)\b/iu.test(q) ||
    /(?:写|起草|回复|发)[^，。；]{0,12}(?:邮件|电邮|e-?mail|信)|\b(?:write|draft|send|reply|schreib\w*|verfass\w*|sende?)\b[^.;!?]{0,30}\b(?:e-?mail|letter|message|brief|nachricht)\b/iu.test(q))) return null;
  const write = target && /写|生成|创建|制作|做|整理|转|导出|改|变|准备|输出|保存|设计|\b(?:turn|convert|make|put|create|export|save|need|want|prepare|generate|write|mach\w*|erstell\w*|wandle|umwandeln|exportier\w*|speicher\w*|brauche)\b/iu.test(q) ||
    new RegExp(String.raw`(?:写|生成|创建|制作|做|设计|起草|准备|新建|导出|输出|弄|来|要|出|改|修改|更新|翻译|加|删)(?!的|过|好|完|了)(?:(?!总结|这个|这份|那个|那份|我的|上传)[^，。；！？\n]){0,60}?` + NOUN + ABOUT, "iu").test(q) ||
    new RegExp(String.raw`\b(?:create|make|write|generate|draft|prepare|produce|build|design|need|want|give me|update|change|revise|edit|erstell\w*|schreib\w*|mach\w*|generier\w*|brauche|möchte|entwirf|entwerf\w*|änder\w*|überarbeite?)\s+(?:(?!(?:of|from|about|for|to|von|aus|über|für|zu[mr]?|before|after|during|vor|nach)\b)[\p{L}\p{N}-]+\s+){0,7}?` + NOUN + ABOUT, "iu").test(q) ||
    new RegExp(NOUN + String.raw`\s*的?第[^，。；！？\n]{1,6}[页张][^。；！？\n]{0,40}(?:改|换|变|加|删|调整|翻译)`, "iu").test(q) ||
    new RegExp(NOUN + String.raw`[^.;!?\n]{0,80}\b(?:erstellen|machen|generieren|vorbereiten)\b`, "iu").test(q);
  // An order without a verb: "5 min Vortrag über X als PPT", "PPT zum Thema X", "关于 X 的 PPT，8 页".
  const talk = /\b(?:vortrag|referat|talk|speech|lecture|pitch|homework|hausaufgabe)\b|演讲|汇报|报告|作业|课件/iu;
  const topic = /(?:^|\s)(?:über|zum thema|thema|about|topic)\s|关于|主题|介绍/iu;
  // A colon introduces what belongs on the slides, which may well be a question.
  const head = q.split(/[:：]/)[0], frame = new RegExp(NOUN, "iu").test(head) ? head : q;
  const ordered = !/\b(?:habe|hatte|hab|have|had|got|ist|sind|war|is|are|was|liegt|bekommen|received|attached|anbei|hier)\b|已经|收到|附件|这份|这个|那份|那个|上传|我有|总结|summar|zusammenfass|翻译|\?|？/iu.test(frame) &&
    ((target && (talk.test(q) || topic.test(q))) || new RegExp(String.raw`^(?:\d+\s*(?:页|张|seitige|slide)?\s*)?(?:eine?\s+|an?\s+|一份|一个)?` + NOUN + String.raw`\s*(?:[:：，,]\s*)?(?:über|zum thema|zu|about|on|关于|主题)`, "iu").test(q) ||
      new RegExp(String.raw`^(?:一份|一个)?关于[^，。；！？\n]{1,60}` + NOUN + ABOUT, "iu").test(q));
  if ((write || ordered) && !/^(?:下载|打开|找到?|download|open|find|show|lade|öffne|zeig\w*)/iu.test(q)) return "write";
  return /^(?:请|帮我|麻烦|please |bitte )*(?:下载|打开|找|显示|发给我|download\b|open\b|find\b|show\b|where\b|lade\b|öffne\b|finde\b|zeig\w*|wo\b)/iu.test(q) ? "retrieve" : null;
}
