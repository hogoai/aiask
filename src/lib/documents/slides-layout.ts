// Positions and text sizes, in points on a 960 x 540 slide. The .pptx and the
// preview use the same values, so what the user sees is what the file contains.
import type { Slide } from "./slides-contracts";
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
  number: { x: 852, y: 500, w: 60, h: 22 },
} satisfies Record<string, Box>;
/** Circles that decorate the slides: x, y, diameter. */
export const COVER_CIRCLES = [[740, -90, 380], [812, 330, 230]] as const;
export const CONTENT_CIRCLE = [872, -56, 124] as const;
export const BULLET_INDENT = 24;
export const CELL_PADDING = { x: 9, y: 6 };
/** Space after a list item, as a share of the text size. */
export const ITEM_GAP = 0.5;

const SIZES = {
  cover: [48, 44, 40, 36, 32, 28], coverText: [22, 20, 18, 16], title: [32, 28, 24],
  body: [24, 22, 20, 18, 16], heading: [20, 18, 16], column: [20, 18, 16, 14], table: [18, 16, 14],
};
export const DEFAULT_SIZE = { cover: 48, coverText: 22, title: 32, body: 24, heading: 20, column: 20, table: 18 };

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
const listHeight = (values: string[], width: number, size: number) =>
  values.reduce((sum, value) => sum + textHeight(value, width, size), 0) + (values.length - 1) * size * ITEM_GAP;

function largest(sizes: number[], fits: (size: number) => boolean) {
  const size = sizes.find(fits);
  return { size: size ?? sizes[sizes.length - 1], fits: size !== undefined };
}
const inBox = (sizes: number[], value: string, box: Box, bold = false) => largest(sizes, size => textHeight(value, box.w, size, bold) <= box.h);

export type SlideFit = {
  /** False when some text does not fit even at the smallest size. */
  fits: boolean; titleFits: boolean; title: number; text: number; heading: number;
  widths: number[]; heights: number[];
};

function tableFit(columns: string[], rows: string[][]) {
  const widths = columnWidths(columns, rows, BOX.body.w);
  const all = columns.some(cell => cell.trim()) ? [columns, ...rows] : rows;
  const heights = (size: number) => all.map((row, index) => Math.ceil(Math.max(...row.map((cell, at) =>
    textHeight(cell || " ", widths[at] - 2 * CELL_PADDING.x, size, all !== rows && index === 0))) + 2 * CELL_PADDING.y));
  const result = largest(SIZES.table, size => heights(size).reduce((sum, height) => sum + height, 0) <= BOX.body.h);
  return { ...result, widths, heights: heights(result.size) };
}

/** The largest text sizes at which a slide's text stays inside its boxes. */
export function fitSlide(slide: Slide): SlideFit {
  const base = { heading: DEFAULT_SIZE.heading, widths: [], heights: [] };
  if (slide.layout === "cover" || slide.layout === "closing") {
    const title = inBox(SIZES.cover, slide.title, BOX.coverTitle, true);
    const text = inBox(SIZES.coverText, slide.text, BOX.coverText);
    return { ...base, fits: title.fits && text.fits, titleFits: title.fits, title: title.size, text: text.size };
  }
  const title = inBox(SIZES.title, slide.title, BOX.title, true);
  if (slide.layout === "bullets") {
    const text = largest(SIZES.body, size => listHeight(slide.items, BOX.body.w - BULLET_INDENT, size) <= BOX.body.h);
    return { ...base, fits: title.fits && text.fits, titleFits: title.fits, title: title.size, text: text.size };
  }
  if (slide.layout === "columns") {
    const width = BOX.leftBody.w - BULLET_INDENT;
    const text = largest(SIZES.column, size => [slide.left, slide.right].every(side => listHeight(side.items, width, size) <= BOX.leftBody.h));
    const heading = largest(SIZES.heading, size => [slide.left, slide.right].every(side => textHeight(side.heading, BOX.leftHeading.w, size, true) <= BOX.leftHeading.h));
    return { ...base, fits: title.fits && text.fits && heading.fits, titleFits: title.fits && heading.fits, title: title.size, text: text.size, heading: heading.size };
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
