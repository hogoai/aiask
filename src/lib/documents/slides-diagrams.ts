// Timelines, process diagrams, cards and comparisons: where everything stands,
// in points on a 960 x 540 slide.
import type { Slide, SlideStyle } from "./slides-contracts";
import { largest, textHeight, wordsFit, type Box } from "./slides-measure";
import { HEAD_FONT, accent, coverIcon, iconItems, pixelTitle, coverBoxes, type Paint, type SceneItem, type ScenePart } from "./slides-style";

type Diagram = Extract<Slide, { layout: "timeline" | "process" | "cards" | "compare" }>;
type Fit = { fits: boolean; items: SceneItem[] };
const AREA: Box = { x: 48, y: 124, w: 864, h: 360 };
/** Sizes of a heading and of the text below it. */
const PAIRS = [[26, 22], [24, 20], [22, 18], [20, 16], [18, 16], [16, 14]] as const;
const plain = (value: string) => value.replace(/\*\*/g, "");
const isDark = (style: SlideStyle) => style === "dark" || style === "pixel";
/** Lines around boxes belong to the dark looks. */
const outline = (style: SlideStyle, line: Paint) => isDark(style) ? { line, width: style === "pixel" ? 3 : 1.25 } : {};
const text = (name: string, box: Box, parts: ScenePart[], more: Partial<Extract<SceneItem, { kind: "text" }>> = {}): SceneItem => ({ kind: "text", name, box, parts, ...more });

/** The largest pair of sizes at which every entry stays in its box and no word is broken. */
function pair(entries: Array<{ title: string; text: string; w: number; h: number }>, style: SlideStyle, sizes: ReadonlyArray<readonly [number, number]> = PAIRS) {
  const { width } = HEAD_FONT[style];
  const height = (entry: { title: string; text: string; w: number }, [head, body]: readonly [number, number]) =>
    textHeight(plain(entry.title), entry.w, head, true, width) + (entry.text.trim() ? textHeight(entry.text, entry.w, body) : 0);
  const best = sizes.find(size => entries.every(entry => wordsFit(plain(entry.title), entry.w, size[0], true, width) && wordsFit(entry.text, entry.w, size[1]) && height(entry, size) <= entry.h));
  const size = best ?? sizes[sizes.length - 1];
  return { fits: best !== undefined, head: size[0], body: size[1], tallest: Math.max(...entries.map(entry => height(entry, size))) };
}
const both = (item: { title: string; text: string }, size: { head: number; body: number }, color: Paint = "ink"): ScenePart[] =>
  [{ text: plain(item.title), size: size.head, color, bold: true, head: true }, ...(item.text.trim() ? [{ text: item.text, size: size.body, color: "ink" as const }] : [])];

/** A coloured disc with a sign or a number in it. */
function badge(index: number, box: Box, color: Paint, style: SlideStyle, icon?: string, number?: number): SceneItem[] {
  const base: SceneItem = { kind: style === "pixel" ? "card" : "ellipse", name: `Badge ${index + 1}`, box, fill: color };
  if (icon) {
    if (style === "pixel") return iconItems(icon, `Icon ${index + 1} ${icon}`, box, color, style);
    const inner = box.w * 0.54;
    return [base, ...iconItems(icon, `Icon ${index + 1} ${icon}`, { x: box.x + (box.w - inner) / 2, y: box.y + (box.h - inner) / 2, w: inner, h: inner }, "bg", style)];
  }
  return number === undefined ? [] : [base, text(`Step ${index + 1}`, box, [{ text: String(number), size: Math.round(box.w * 0.44), color: "bg", bold: true, head: true }], { align: "center", anchor: "middle" })];
}
const triangle = (name: string, x: number, y: number, size: number, fill: Paint, down = false): SceneItem =>
  ({ kind: "path", name, box: { x, y, w: size, h: size }, d: down ? `M0 ${size * 0.15}L${size} ${size * 0.15}L${size / 2} ${size * 0.85}Z` : `M${size * 0.15} 0L${size * 0.85} ${size / 2}L${size * 0.15} ${size}Z`, fill });
const bar = (name: string, box: Box, fill: Paint): SceneItem => ({ kind: "path", name, box, d: `M0 0L${box.w} 0L${box.w} ${box.h}L0 ${box.h}Z`, fill });

function cards({ items }: Extract<Slide, { layout: "cards" }>, style: SlideStyle): Fit {
  const gap = 20;
  const rows = items.length <= 3 ? [items.length] : items.length === 4 ? [2, 2] : [Math.ceil(items.length / 2), Math.floor(items.length / 2)];
  const signed = items.some(item => item.icon);
  const single = rows.length === 1;
  const h = single ? 330 : (AREA.h - gap) / 2;
  const tile = single ? 72 : 50;
  const boxes = rows.flatMap((count, row) => Array.from({ length: count }, (_, column): Box => {
    const w = (AREA.w - gap * (count - 1)) / count;
    return { x: AREA.x + column * (w + gap), y: AREA.y + row * (h + gap), w, h };
  }));
  const place = (box: Box): Box => single ? { x: box.x + 24, y: box.y + (signed ? 116 : 24), w: box.w - 48, h: box.h - (signed ? 136 : 48) }
    : { x: box.x + (signed ? 82 : 20), y: box.y + 14, w: box.w - (signed ? 98 : 40), h: box.h - 28 };
  const size = pair(items.map((item, index) => ({ ...item, ...place(boxes[index]) })), style);
  // Boxes that end shortly below their text look better than half empty ones.
  const tall = single ? Math.min(h, Math.max(220, size.tallest + (signed ? 148 : 60))) : h;
  // In low boxes the text stands in the middle, on one line across the row.
  const down = single ? 0 : Math.max(0, (h - 28 - Math.max(size.tallest, signed ? tile : 0)) / 2);
  return { fits: size.fits && items.length <= 6, items: items.flatMap((item, index) => {
    const box = { ...boxes[index], h: tall };
    const inside = place(boxes[index]);
    const color = accent(index);
    return [{ kind: "card" as const, name: `Card ${index + 1}`, box, fill: "surface" as const, ...outline(style, color) },
      ...badge(index, { x: box.x + (single ? 24 : 18), y: box.y + (single ? 26 : 14 + down), w: tile, h: tile }, color, style, item.icon ?? (signed ? "star" : undefined)).map(part => item.icon ? part : { ...part, name: part.name.replace(/^Icon.*/, "Sign") }),
      text(`Item ${index + 1}`, { ...inside, y: inside.y + down, h: inside.h - down - (h - tall) }, both(item, size, signed || single ? isDark(style) ? color : "title" : color))];
  }) };
}

function timeline({ items }: Extract<Slide, { layout: "timeline" }>, style: SlideStyle): Fit {
  const { width } = HEAD_FONT[style];
  if (items.length <= 5) {
    const gap = 16;
    const w = (AREA.w - gap * (items.length - 1)) / items.length;
    const inner = w - 32;
    const label = largest([26, 24, 22, 20, 18, 16], points => items.every(item => wordsFit(plain(item.label ?? ""), w - 8, points, true, width) && textHeight(plain(item.label ?? ""), w - 8, points, true, width) <= 44));
    const size = pair(items.map(item => ({ ...item, w: inner, h: 226 })), style, PAIRS.slice(0, 5));
    if (label.fits && size.fits) {
      const h = Math.min(258, Math.max(150, size.tallest + 40));
      const top = AREA.y + Math.min(24, (258 - h) / 2);
      return { fits: true, items: [bar("Line", { x: AREA.x, y: top + 61, w: AREA.w, h: 6 }, "soft"), ...items.flatMap((item, index): SceneItem[] => {
        const x = AREA.x + index * (w + gap);
        const color = accent(index);
        const mark = { x: x + 4, y: top + 46, w: 36, h: 36 };
        return [text(`Label ${index + 1}`, { x: x + 4, y: top - 4, w: w - 8, h: 44 }, [{ text: plain(item.label ?? ""), size: label.size, color, bold: true, head: true }], { anchor: "middle" }),
          ...(item.icon ? badge(index, mark, color, style, item.icon) : [{ kind: style === "pixel" ? "card" as const : "ellipse" as const, name: `Point ${index + 1}`, box: { x: mark.x + 5, y: mark.y + 5, w: 26, h: 26 }, fill: color, line: "bg" as const, width: 4 }]),
          { kind: "card", name: `Card ${index + 1}`, box: { x, y: top + 96, w, h }, fill: "surface", ...outline(style, color) },
          text(`Item ${index + 1}`, { x: x + 16, y: top + 110, w: inner, h: h - 28 }, both(item, size, isDark(style) ? color : "title"))];
      })] };
    }
  }
  const gap = 10;
  const h = Math.min(92, (AREA.h - gap * (items.length - 1)) / items.length);
  const label = largest([22, 20, 18, 16, 14], points => items.every(item => wordsFit(plain(item.label ?? ""), 150, points, true, width) && textHeight(plain(item.label ?? ""), 150, points, true, width) <= h));
  const size = pair(items.map(item => ({ ...item, w: 634, h: h - 10 })), style);
  return { fits: label.fits && size.fits, items: [bar("Line", { x: 219, y: AREA.y + h / 2, w: 6, h: (h + gap) * (items.length - 1) }, "soft"), ...items.flatMap((item, index): SceneItem[] => {
    const y = AREA.y + index * (h + gap);
    const color = accent(index);
    return [text(`Label ${index + 1}`, { x: 48, y, w: 150, h }, [{ text: plain(item.label ?? ""), size: label.size, color, bold: true, head: true }], { align: "right", anchor: "middle" }),
      ...(item.icon ? badge(index, { x: 206, y: y + h / 2 - 16, w: 32, h: 32 }, color, style, item.icon) : [{ kind: style === "pixel" ? "card" as const : "ellipse" as const, name: `Point ${index + 1}`, box: { x: 211, y: y + h / 2 - 11, w: 22, h: 22 }, fill: color }]),
      { kind: "card", name: `Card ${index + 1}`, box: { x: 252, y, w: 660, h }, fill: "surface", ...outline(style, color) },
      text(`Item ${index + 1}`, { x: 268, y: y + 5, w: 628, h: h - 10 }, both(item, size, isDark(style) ? color : "title"), { anchor: "middle" })];
  })] };
}

const ANSWERS: Record<string, [string, string]> = { de: ["Ja", "Nein"], zh: ["是", "否"], fr: ["Oui", "Non"], es: ["Sí", "No"], it: ["Sì", "No"] };
function process({ items, start = 1 }: Extract<Slide, { layout: "process" }>, style: SlideStyle, language: string): Fit {
  const decisions = items.some(item => item.otherwise);
  if (!decisions && items.length <= 5) {
    const gap = 36;
    const w = (AREA.w - gap * (items.length - 1)) / items.length;
    const size = pair(items.map(item => ({ ...item, w: w - 32, h: 226 })), style, PAIRS.slice(0, 5));
    if (size.fits) {
      const h = Math.min(320, Math.max(210, size.tallest + 108));
      const y = AREA.y + Math.min(30, (AREA.h - h) / 2);
      return { fits: true, items: items.flatMap((item, index): SceneItem[] => {
        const x = AREA.x + index * (w + gap);
        const color = accent(index);
        return [{ kind: "card", name: `Card ${index + 1}`, box: { x, y, w, h }, fill: "surface", ...outline(style, color) },
          ...badge(index, { x: x + 16, y: y + 18, w: 52, h: 52 }, color, style, undefined, start + index),
          ...(item.icon && w >= 140 ? iconItems(item.icon, `Icon ${index + 1} ${item.icon}`, { x: x + w - 54, y: y + 26, w: 36, h: 36 }, color, style) : []),
          text(`Item ${index + 1}`, { x: x + 16, y: y + 84, w: w - 32, h: h - 98 }, both(item, size, isDark(style) ? color : "title")),
          ...(index < items.length - 1 ? [triangle(`Arrow ${index + 1}`, x + w + 7, y + h / 2 - 11, 22, "muted")] : [])];
      }) };
    }
  }
  const gap = decisions ? 24 : 18;
  const h = Math.min(92, (AREA.h - gap * (items.length - 1)) / items.length);
  const w = decisions ? 548 : AREA.w;
  const side = { x: 690, w: 222 };
  const slope = 22;
  const [yes, no] = ANSWERS[language.slice(0, 2).toLowerCase()] ?? ["Yes", "No"];
  const size = pair(items.map(item => ({ ...item, w: w - 84 - slope, h: h - 8 })), style);
  const other = largest([20, 18, 16, 14], points => items.every(item => !item.otherwise || (wordsFit(item.otherwise, side.w - 28, points) && textHeight(item.otherwise, side.w - 28, points) <= h - 6)));
  return { fits: size.fits && other.fits, items: items.flatMap((item, index): SceneItem[] => {
    const y = AREA.y + index * (h + gap);
    const color: Paint = decisions ? item.otherwise ? "a1" : "main" : accent(index);
    const box = { x: AREA.x, y, w, h };
    const arrow = AREA.x + w / 2 - 9;
    return [item.otherwise ? { kind: "path", name: `Decision ${index + 1}`, box, d: `M${slope} 0L${w - slope} 0L${w} ${h / 2}L${w - slope} ${h}L${slope} ${h}L0 ${h / 2}Z`, fill: "surface", line: color, width: 2.5 }
      : { kind: "card", name: `Card ${index + 1}`, box, fill: "surface", ...outline(style, color) },
    ...badge(index, { x: box.x + 24, y: y + h / 2 - 18, w: 36, h: 36 }, color, style, undefined, start + index),
    text(`Item ${index + 1}`, { x: box.x + 74, y: y + 4, w: w - 84 - slope, h: h - 8 }, both(item, size, isDark(style) ? color : "title"), { anchor: "middle" }),
    ...(index < items.length - 1 ? [triangle(`Arrow ${index + 1}`, arrow, y + h + gap / 2 - 9, 18, "muted", true),
      ...(item.otherwise ? [text(`Yes ${index + 1}`, { x: arrow + 24, y: y + h + 1, w: 70, h: gap - 2 }, [{ text: yes, size: 14, color: "muted", bold: true }], { anchor: "middle" })] : [])] : []),
    ...(item.otherwise ? [bar(`Branch ${index + 1}`, { x: box.x + w + 4, y: y + h / 2 - 1.5, w: 78, h: 3 }, "muted"), triangle(`Branch arrow ${index + 1}`, box.x + w + 78, y + h / 2 - 7, 14, "muted"),
      text(`No ${index + 1}`, { x: box.x + w + 6, y: y + h / 2 - 22, w: 68, h: 19 }, [{ text: no, size: 14, color: "muted", bold: true }], { align: "center", anchor: "middle" }),
      { kind: "card" as const, name: `Other card ${index + 1}`, box: { ...side, y, h }, fill: "surface" as const, line: "a2" as const, width: style === "pixel" ? 3 : 1.5 },
      text(`Otherwise ${index + 1}`, { x: side.x + 14, y: y + 3, w: side.w - 28, h: h - 6 }, [{ text: item.otherwise, size: other.size, color: "ink" }], { align: "center", anchor: "middle" })] : [])];
  }) };
}

function compare(slide: Extract<Slide, { layout: "compare" }>, style: SlideStyle): Fit {
  const { width } = HEAD_FONT[style];
  const center = 128;
  const w = (AREA.w - center) / 2;
  const inner = w - 40;
  const sides = [{ key: "Left", x: AREA.x, color: "main" as Paint, heading: slide.left, cell: (row: (typeof slide.rows)[number]) => row.left },
    { key: "Right", x: AREA.x + w + center, color: "a1" as Paint, heading: slide.right, cell: (row: (typeof slide.rows)[number]) => row.right }];
  const heading = largest([28, 26, 24, 22, 20, 18, 16], points => sides.every(side => wordsFit(plain(side.heading), inner, points, true, width) && textHeight(plain(side.heading), inner, points, true, width) <= 52));
  const label = largest([16, 14, 12], points => slide.rows.every(row => wordsFit(plain(row.label), center - 12, points, true)));
  const pad = 14;
  const needed = (points: number) => slide.rows.map(row => Math.max(textHeight(plain(row.label), center - 12, label.size, true), ...sides.map(side => textHeight(side.cell(row), inner, points))) + pad);
  const room = AREA.h - 78;
  const size = largest([24, 22, 20, 18, 16, 14], points => needed(points).reduce((sum, value) => sum + value, 0) <= room);
  const heights = needed(size.size);
  const extra = Math.min(26, Math.max(0, (room - heights.reduce((sum, value) => sum + value, 0)) / heights.length));
  const total = 78 + heights.reduce((sum, value) => sum + value + extra, 0);
  let y = AREA.y + 70;
  return { fits: heading.fits && label.fits && size.fits && slide.rows.length <= 7, items: [
    ...sides.flatMap(side => [{ kind: "card" as const, name: `${side.key} card`, box: { x: side.x, y: AREA.y, w, h: total }, fill: "surface" as const, line: side.color, width: style === "pixel" ? 3 : 2 },
      text(`${side.key} heading`, { x: side.x + 20, y: AREA.y + 10, w: inner, h: 54 }, [{ text: plain(side.heading), size: heading.size, color: side.color, bold: true, head: true }], { anchor: "middle" })]),
    { kind: style === "pixel" ? "card" : "ellipse", name: "Versus disc", box: { x: AREA.x + w + center / 2 - 27, y: AREA.y + 10, w: 54, h: 54 }, fill: "a2" },
    text("Versus", { x: AREA.x + w + center / 2 - 27, y: AREA.y + 10, w: 54, h: 54 }, [{ text: "VS", size: 20, color: "bg", bold: true, head: true }], { align: "center", anchor: "middle" }),
    ...slide.rows.flatMap((row, index) => {
      const h = heights[index] + extra;
      const top = y;
      y += h;
      return [...sides.map(side => text(`${side.key} ${index + 1}`, { x: side.x + 20, y: top, w: inner, h }, [{ text: side.cell(row), size: size.size, color: "ink" }], { anchor: "middle" })),
        ...(row.label.trim() ? [text(`Label ${index + 1}`, { x: AREA.x + w + 6, y: top, w: center - 12, h }, [{ text: plain(row.label), size: label.size, color: "muted", bold: true }], { align: "center", anchor: "middle" })] : [])];
    })] };
}

/** Where the parts of a diagram stand, and whether all of its text fits. */
export function diagram(slide: Diagram, style: SlideStyle, language = "en"): Fit {
  if (slide.layout === "cards") return cards(slide, style);
  if (slide.layout === "timeline") return timeline(slide, style);
  return slide.layout === "process" ? process(slide, style, language) : compare(slide, style);
}

/** Everything a slide shows apart from its title, native lists, tables and charts. */
export function slideScene(slide: Slide, style: SlideStyle, language: string, number: number, fit: { cards: Box[]; text: number; heading: number; label?: number }): SceneItem[] {
  if (style === "classic" && !["timeline", "process", "cards", "compare"].includes(slide.layout)) return [];
  if (slide.layout === "cover" || slide.layout === "closing") return [...(slide.icon ? coverIcon(slide.icon, style) : []), ...(style === "pixel" ? pixelTitle(slide.title, coverBoxes(style).title) ?? [] : [])];
  const kicker: SceneItem[] = style === "pixel" ? [triangle("Kicker sign", 48, 19, 11, "a1"), text("Kicker", { x: 64, y: 14, w: 300, h: 20 }, [{ text: `LEVEL ${number - 1 || 1}`, size: 13, color: "a1", bold: true, head: true }], { anchor: "middle" })] : [];
  if (slide.layout === "timeline" || slide.layout === "process" || slide.layout === "cards" || slide.layout === "compare") return [...kicker, ...diagram(slide, style, language).items];
  if (slide.layout === "bullets") return [...kicker, ...fit.cards.flatMap((box, index): SceneItem[] => {
    const color = accent(index);
    const mark = { x: box.x + 18, y: box.y + box.h / 2 - 20, w: 40, h: 40 };
    return [{ kind: "card", name: `Card ${index + 1}`, box, fill: "surface", ...outline(style, color) },
      ...(slide.ordered ? badge(index, mark, color, style, undefined, (slide.start ?? 1) + index)
        : [{ kind: style === "pixel" ? "card" as const : "ellipse" as const, name: `Point ${index + 1}`, box: { x: mark.x + 12, y: mark.y + 12, w: 16, h: 16 }, fill: color }]),
      text(`Item ${index + 1}`, { x: box.x + 74, y: box.y, w: box.w - 92, h: box.h }, [{ text: slide.items[index], size: fit.text, color: "ink" }], { anchor: "middle" })];
  })];
  // All figures stand on one line, also if one label is longer than the others.
  const figures = slide.layout !== "stats" ? 0 : Math.max(...slide.stats.map((stat, index) => textHeight(plain(stat.value), fit.cards[index].w - 48, fit.heading, true, HEAD_FONT[style].width) + (stat.label ? textHeight(stat.label, fit.cards[index].w - 48, fit.label ?? 16) : 0)));
  if (slide.layout === "stats") return [...kicker, ...slide.stats.flatMap((stat, index): SceneItem[] => {
    const box = fit.cards[index];
    const down = Math.max(0, (box.h - figures) / 2);
    const color = accent(index);
    return [{ kind: "card", name: `Card ${index + 1}`, box, fill: "surface", ...outline(style, color) },
      text(`Figure ${index + 1}`, { x: box.x + 24, y: box.y + down, w: box.w - 48, h: box.h - down }, [{ text: plain(stat.value), size: fit.heading, color, bold: true, head: true }, ...(stat.label ? [{ text: stat.label, size: fit.label ?? 16, color: "ink" as const }] : [])])];
  }), ...(slide.text.trim() ? [text("Text", { x: 48, y: 434, w: 864, h: 50 }, [{ text: slide.text, size: fit.text, color: "muted" }])] : [])];
  return kicker;
}

/** The boxes behind two columns. */
export const columnCards = (style: SlideStyle): SceneItem[] => (["left", "right"] as const).map(side => ({ kind: "card", name: side === "left" ? "Left card" : "Right card", box: { x: side === "left" ? 48 : 492, y: 124, w: 420, h: 360 }, fill: "surface",
  ...(style === "dark" || style === "pixel" ? { line: side === "left" ? "main" as const : "a1" as const, width: style === "pixel" ? 3 : 1.25 } : {}) }));
