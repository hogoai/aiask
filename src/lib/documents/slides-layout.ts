// Positions and text sizes, in points on a 960 x 540 slide. The .pptx and the
// preview use the same values, so what the user sees is what the file contains.
import { MAX_SLIDE_STATS, type Slide, type SlideStat } from "./slides-contracts";
import { columnWidths } from "./table-layout";

export const SLIDE_WIDTH = 960;
export const SLIDE_HEIGHT = 540;
export type Box = { x: number; y: number; w: number; h: number };
export const BOX = {
  coverTitle: { x: 64, y: 130, w: 640, h: 170 }, coverText: { x: 64, y: 318, w: 640, h: 120 },
  title: { x: 48, y: 32, w: 800, h: 76 }, body: { x: 48, y: 124, w: 864, h: 356 },
  leftCard: { x: 48, y: 124, w: 420, h: 360 }, rightCard: { x: 492, y: 124, w: 420, h: 360 },
  leftHeading: { x: 70, y: 136, w: 376, h: 50 }, rightHeading: { x: 514, y: 136, w: 376, h: 50 },
  leftBody: { x: 70, y: 194, w: 376, h: 278 }, rightBody: { x: 514, y: 194, w: 376, h: 278 },
  stats: { x: 48, y: 136, w: 864, h: 280 }, statsText: { x: 48, y: 434, w: 864, h: 50 },
  chart: { x: 48, y: 122, w: 864, h: 306 }, chartText: { x: 48, y: 438, w: 864, h: 52 }, chartOnly: { x: 48, y: 122, w: 864, h: 362 },
  number: { x: 852, y: 500, w: 60, h: 22 },
} satisfies Record<string, Box>;
/** Circles that decorate the slides: x, y, diameter. */
export const COVER_CIRCLES = [[740, -90, 380], [812, 330, 230]] as const;
export const CONTENT_CIRCLE = [872, -56, 124] as const;
export const BULLET_INDENT = 24;
/** Size of the names and figures in a chart. */
export const CHART_FONT = 14;
export const CELL_PADDING = { x: 9, y: 6 };
/** Space after a list item, as a share of the text size. */
export const ITEM_GAP = 0.5;
/** Short lists spread out up to this much instead of leaving the slide half empty. */
const WIDEST_GAP = 1.2;
const WIDEST_COLUMN_GAP = 2.2;
export const CARD_PADDING = 24;
/** The circle with the number of a step, inside its card. */
export const STEP_CIRCLE = 40;
export const STEP_SPACE = STEP_CIRCLE + 16;

const SIZES = {
  cover: [48, 44, 40, 36, 32, 28], coverText: [24, 22, 20, 18, 16], title: [34, 32, 28, 24],
  body: [26, 24, 22, 20, 18, 16], card: [26, 24, 22, 20], heading: [24, 22, 20, 18, 16], column: [24, 22, 20, 18, 16, 14], table: [22, 20, 18, 16, 14],
  value: [80, 72, 64, 56, 48, 40, 32, 28], label: [24, 22, 20, 18, 16], statsText: [16, 14], chartText: [20, 18, 16, 14],
};
export const DEFAULT_SIZE = { cover: 48, coverText: 24, title: 34, body: 26, heading: 24, column: 24 };

const wide = /[\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\uffef]/;
/** A deliberately generous character width, as a share of the text size. */
function characterWidth(character: string) {
  if (wide.test(character)) return 1;
  if (/\p{Extended_Pictographic}/u.test(character)) return 1.3;
  if (/[iljt.,:;'|!()[\] ]/.test(character)) return 0.32;
  if (/[MWmw@%]/.test(character)) return 0.86;
  return /[\p{Lu}\d]/u.test(character) ? 0.62 : 0.53;
}

/** How many lines a text needs. Words wrap whole, Chinese characters one by one. */
export function lineCount(value: string, width: number, size: number, bold = false) {
  const scale = size * (bold ? 1.06 : 1);
  return value.replace(/\*\*/g, "").split("\n").reduce((total, line) => {
    let lines = 1;
    let used = 0;
    for (const token of line.match(/[\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\uffef]|\s+|[^\s\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\uffef]+/gu) ?? []) {
      const length = [...token].reduce((sum, character) => sum + characterWidth(character), 0) * scale;
      if (used + length <= width) { used += length; continue; }
      if (!token.trim()) { lines += 1; used = 0; continue; }
      // A word longer than the line is broken.
      const extra = Math.ceil(length / width);
      lines += used ? extra : extra - 1;
      used = length - (extra - 1) * width;
    }
    return total + lines;
  }, 0);
}
export const lineHeight = (value: string) => wide.test(value) ? 1.36 : 1.24;
const textHeight = (value: string, width: number, size: number, bold = false) => lineCount(value, width, size, bold) * size * lineHeight(value);
const linesHeight = (values: string[], width: number, size: number) => values.reduce((sum, value) => sum + textHeight(value, width, size), 0);
const listHeight = (values: string[], width: number, size: number) => linesHeight(values, width, size) + (values.length - 1) * size * ITEM_GAP;
/** The space between items that fills the box, within limits. */
function spread(values: string[], width: number, size: number, height: number, widest = WIDEST_GAP) {
  if (values.length < 2) return widest;
  const free = (height * 0.96 - linesHeight(values, width, size)) / ((values.length - 1) * size);
  return Math.round(Math.min(widest, Math.max(ITEM_GAP, free)) * 100) / 100;
}

function largest(sizes: number[], fits: (size: number) => boolean) {
  const size = sizes.find(fits);
  return { size: size ?? sizes[sizes.length - 1], fits: size !== undefined };
}
const inBox = (sizes: number[], value: string, box: Box, bold = false) => largest(sizes, size => textHeight(value, box.w, size, bold) <= box.h);

export type SlideFit = {
  /** False when some text does not fit even at the smallest size. */
  fits: boolean; titleFits: boolean; title: number; text: number; heading: number;
  /** Size of the words below a figure. */
  label?: number;
  widths: number[]; heights: number[];
  /** Space after a list item, as a share of the text size. */
  gap: number;
  /** Boxes for the figures, or for the items of a short list. Without them a list is drawn as one text. */
  cards: Box[];
};

/** Two to five short items, each in a box of its own, so that the slide is filled. */
function itemCards(items: string[], ordered: boolean) {
  // A heading between the items belongs to a list.
  if (items.length < 2 || items.length > 5 || items.some(item => /^\*\*[^*]+\*\*$/.test(item.trim()))) return null;
  const space = items.length > 3 ? 12 : 18;
  const height = Math.min(112, Math.floor((BOX.body.h - space * (items.length - 1)) / items.length));
  const width = BOX.body.w - 2 * CARD_PADDING - (ordered ? STEP_SPACE : 0);
  const text = largest(SIZES.card, size => items.every(item => textHeight(item, width, size) <= height - 16));
  return text.fits ? { size: text.size, cards: items.map((_, index): Box => ({ ...BOX.body, y: BOX.body.y + index * (height + space), h: height })) } : null;
}

function statsFit(stats: SlideStat[], note: string) {
  const space = 24;
  // Four figures form two rows of two.
  const across = stats.length === 4 ? 2 : stats.length;
  const width = Math.floor((BOX.stats.w - space * (across - 1)) / across);
  const height = stats.length === 4 ? (BOX.stats.h - space) / 2 : BOX.stats.h;
  const inner = width - 2 * CARD_PADDING;
  const room = height - (stats.length === 4 ? 16 : 48);
  const tall = (stat: SlideStat, size: number, label: number) => textHeight(stat.value, inner, size, true) + textHeight(stat.label || " ", inner, label);
  // A figure stays on one line whenever a readable size allows it.
  const valueFor = (smallest: number) => largest(SIZES.value, size => stats.every(stat => lineCount(stat.value, inner, size, true) === 1 && tall(stat, size, smallest) <= room));
  const roomy = valueFor(20);
  const value = roomy.fits ? roomy : valueFor(16);
  const label = largest(SIZES.label, size => stats.every(stat => tall(stat, value.size, size) <= room));
  const text = inBox(SIZES.statsText, note, BOX.statsText);
  return { fits: value.fits && label.fits && text.fits && stats.length <= MAX_SLIDE_STATS, value: value.size, label: label.size, text: text.size,
    cards: stats.map((_, index): Box => ({ x: BOX.stats.x + index % across * (width + space), y: BOX.stats.y + Math.floor(index / across) * (height + space), w: width, h: height })) };
}

function tableFit(columns: string[], rows: string[][]) {
  const widths = columnWidths(columns, rows, BOX.body.w);
  const all = columns.some(cell => cell.trim()) ? [columns, ...rows] : rows;
  const heights = (size: number) => all.map((row, index) => Math.ceil(Math.max(...row.map((cell, at) =>
    textHeight(cell || " ", widths[at] - 2 * CELL_PADDING.x, size, all !== rows && index === 0))) + 2 * CELL_PADDING.y));
  const total = (values: number[]) => values.reduce((sum, height) => sum + height, 0);
  const result = largest(SIZES.table, size => total(heights(size)) <= BOX.body.h);
  const needed = heights(result.size);
  // Taller rows for a short table.
  const extra = Math.max(0, Math.min(result.size * 1.5, Math.floor((BOX.body.h - total(needed)) / needed.length)));
  return { ...result, widths, heights: needed.map(height => height + extra) };
}

/** The largest text sizes at which a slide's text stays inside its boxes. */
export function fitSlide(slide: Slide): SlideFit {
  const base = { heading: DEFAULT_SIZE.heading, widths: [], heights: [], gap: ITEM_GAP, cards: [] };
  if (slide.layout === "cover" || slide.layout === "closing") {
    const title = inBox(SIZES.cover, slide.title, BOX.coverTitle, true);
    const text = inBox(SIZES.coverText, slide.text, BOX.coverText);
    return { ...base, fits: title.fits && text.fits, titleFits: title.fits, title: title.size, text: text.size };
  }
  const title = inBox(SIZES.title, slide.title, BOX.title, true);
  if (slide.layout === "bullets") {
    const short = itemCards(slide.items, slide.ordered);
    if (short) return { ...base, fits: title.fits, titleFits: title.fits, title: title.size, text: short.size, cards: short.cards };
    const width = BOX.body.w - BULLET_INDENT;
    const text = largest(SIZES.body, size => listHeight(slide.items, width, size) <= BOX.body.h);
    return { ...base, fits: title.fits && text.fits, titleFits: title.fits, title: title.size, text: text.size, gap: spread(slide.items, width, text.size, BOX.body.h) };
  }
  if (slide.layout === "columns") {
    const width = BOX.leftBody.w - BULLET_INDENT;
    const text = largest(SIZES.column, size => [slide.left, slide.right].every(side => listHeight(side.items, width, size) <= BOX.leftBody.h));
    const heading = largest(SIZES.heading, size => [slide.left, slide.right].every(side => textHeight(side.heading, BOX.leftHeading.w, size, true) <= BOX.leftHeading.h));
    return { ...base, fits: title.fits && text.fits && heading.fits, titleFits: title.fits && heading.fits, title: title.size, text: text.size, heading: heading.size,
      gap: Math.min(...[slide.left, slide.right].map(side => spread(side.items, width, text.size, BOX.leftBody.h, WIDEST_COLUMN_GAP))) };
  }
  if (slide.layout === "stats") {
    const stats = statsFit(slide.stats, slide.text);
    return { ...base, fits: title.fits && stats.fits, titleFits: title.fits, title: title.size, text: stats.text, heading: stats.value, label: stats.label, cards: stats.cards };
  }
  if (slide.layout === "chart") {
    const text = inBox(SIZES.chartText, slide.text, BOX.chartText);
    return { ...base, fits: title.fits && text.fits, titleFits: title.fits, title: title.size, text: text.size };
  }
  const table = tableFit(slide.columns, slide.rows);
  return { ...base, fits: title.fits && table.fits, titleFits: title.fits, title: title.size, text: table.size, widths: table.widths, heights: table.heights };
}

/** Fill one slide after another. Null when a single entry is too long for a slide. */
function pages<T>(values: T[], fits: (part: T[]) => boolean): T[][] | null {
  const result: T[][] = [];
  for (const value of values) {
    const last = result.at(-1);
    if (last && fits([...last, value])) { last.push(value); continue; }
    if (!fits([value])) return null;
    result.push([value]);
  }
  // Even pages look better than a full one followed by a single line.
  const each = Math.ceil(values.length / result.length);
  const even = result.map((_, index) => values.slice(index * each, (index + 1) * each));
  return even.every(part => part.length && fits(part)) ? even : result;
}

/** Continue a slide with too much text on further slides instead of shrinking or dropping it. Null when that is impossible. */
export function splitSlide(slide: Slide): Slide[] | null {
  if (fitSlide(slide).fits) return [slide];
  if (slide.layout === "cover" || slide.layout === "closing" || !fitSlide(slide).titleFits) return null;
  const titled = <T extends Slide>(part: T, index: number): T => {
    const { notes, ...rest } = part;
    return { ...rest, title: index ? `${slide.title} (${index + 1})` : slide.title, ...(index || !notes ? {} : { notes }) } as T;
  };
  let parts: Slide[] | null = null;
  if (slide.layout === "bullets") {
    let next = slide.start ?? 1;
    parts = pages(slide.items, items => fitSlide({ ...slide, items }).fits)?.map(items => {
      const start = next;
      next += items.length;
      return { ...slide, items, ...(slide.ordered && start > 1 ? { start } : {}) };
    }) ?? null;
  } else if (slide.layout === "stats") {
    // Figures with long texts read better as a list.
    parts = pages(slide.stats, stats => fitSlide({ ...slide, stats }).fits)?.map(stats => ({ ...slide, stats }))
      ?? splitSlide({ layout: "bullets", title: slide.title, ordered: false, ...(slide.notes ? { notes: slide.notes } : {}),
        items: [...slide.stats.map(({ value, label }) => label.trim() ? `**${value.replace(/\*\*/g, "")}** ${label}` : value), ...(slide.text.trim() ? [slide.text] : [])] });
    if (parts?.[0]?.layout === "bullets") return parts;
  } else if (slide.layout === "chart") {
    // A long explanation follows on a slide of its own.
    const rest = splitSlide({ layout: "bullets", title: slide.title, ordered: false, items: slide.text.split("\n").filter(item => item.trim()) });
    parts = rest && [{ ...slide, text: "" }, ...rest];
  } else if (slide.layout === "table") {
    parts = pages(slide.rows, rows => fitSlide({ ...slide, rows }).fits)?.map(rows => ({ ...slide, rows })) ?? null;
  } else {
    const side = (items: string[]) => pages(items, part => listHeight(part, BOX.leftBody.w - BULLET_INDENT, 14) <= BOX.leftBody.h);
    const left = side(slide.left.items);
    const right = side(slide.right.items);
    if (left && right) parts = Array.from({ length: Math.max(left.length, right.length) }, (_, index): Slide => {
      const [a, b] = [left[index], right[index]];
      if (a && b) return { ...slide, left: { ...slide.left, items: a }, right: { ...slide.right, items: b } };
      const { heading } = a ? slide.left : slide.right;
      return { layout: "bullets", title: slide.title, ordered: false, items: [...(heading.trim() ? [`**${heading}**`] : []), ...(a ?? b)] };
    });
  }
  const result = parts?.map(titled) ?? null;
  return result?.every(part => fitSlide(part).fits) ? result : null;
}
