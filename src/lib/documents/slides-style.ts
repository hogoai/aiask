// The looks of a presentation: colours, fonts and decoration. The .pptx and the
// preview draw the same shapes, in points on a 960 x 540 slide.
import { CHART_ACCENTS } from "../analysis/chart-contracts";
import { PIXEL_ICONS, SLIDE_ICONS } from "./slide-icons";
import { SLIDE_COLORS, type SlideColor, type SlideStyle } from "./slides-contracts";
import type { Box, FontWidth } from "./slides-measure";

/** Colours by their role, so that they follow the theme of the file. */
export type Paint = "bg" | "ink" | "surface" | "title" | "main" | "soft" | "a1" | "a2" | "a3" | "a4" | "muted" | `#${string}`;
export type Palette = Record<Exclude<Paint, `#${string}`>, string> & { dark: boolean };
export type ScenePart = { text: string; size: number; color: Paint; bold?: boolean; /** Drawn in the font of the headings. */ head?: boolean };
export type SceneItem =
  /** d uses only M, L, C and Z, in the points of its box or in the given view. */
  | { kind: "path"; name: string; box: Box; d: string; view?: number; fill?: Paint; line?: Paint; width?: number }
  | { kind: "ellipse"; name: string; box: Box; fill?: Paint; line?: Paint; width?: number }
  /** A box in the manner of the style: rounded, or with stepped corners. */
  | { kind: "card"; name: string; box: Box; fill?: Paint; line?: Paint; width?: number }
  | { kind: "text"; name: string; box: Box; parts: ScenePart[]; align?: "left" | "center" | "right"; anchor?: "top" | "middle" | "bottom" };

const VIVID = { green: "12805F", blue: "2563EB", red: "D0303F", purple: "7C3AED", orange: "C2500A", gray: "475569", teal: "0E7F8F", pink: "C92F72", gold: "A66A00" };
const BRIGHT = { green: "5BE68A", blue: "5CC8FF", red: "FF6B7A", purple: "B79CFF", orange: "FFA24D", gray: "C9D3DD", gold: "FFD24A", pink: "FF8AC8" };
const VIVID_ACCENTS: Record<SlideColor, Array<keyof typeof VIVID>> = {
  green: ["orange", "blue", "pink", "purple"], blue: ["orange", "pink", "green", "purple"], red: ["blue", "gold", "green", "purple"],
  purple: ["orange", "teal", "pink", "blue"], orange: ["blue", "green", "pink", "purple"], gray: ["blue", "orange", "green", "pink"],
};
const BRIGHT_ACCENTS: Record<SlideColor, Array<keyof typeof BRIGHT>> = {
  green: ["gold", "blue", "red", "purple"], blue: ["gold", "red", "green", "purple"], red: ["gold", "blue", "green", "purple"],
  purple: ["gold", "green", "pink", "blue"], orange: ["blue", "green", "pink", "purple"], gray: ["gold", "blue", "green", "red"],
};
/** Background, boxes and lines of the dark looks. */
const NIGHT: Record<SlideColor, readonly [string, string, string]> = {
  green: ["0E1A15", "183024", "2F5B44"], blue: ["0C1626", "172941", "33547C"], red: ["1D0F14", "351A22", "6B3541"],
  purple: ["160F26", "291D42", "54407F"], orange: ["1D130B", "352416", "6B4A2C"], gray: ["14171C", "252A33", "4A5361"],
};
const PASTEL: Record<SlideColor, readonly [string, string]> = {
  green: ["EAF7F0", "BFE3D2"], blue: ["EAF2FE", "BFD5FA"], red: ["FDEEEF", "F5C6CB"], purple: ["F3EEFE", "D6C6FA"], orange: ["FEF1E7", "F8CFB0"], gray: ["EFF2F6", "CBD3DD"],
};

export function palette(style: SlideStyle, color: SlideColor): Palette {
  const [dark, main, tint, soft] = SLIDE_COLORS[color];
  const accents = ([a1, a2, a3, a4]: readonly string[]) => ({ a1, a2, a3, a4 });
  if (style === "dark" || style === "pixel") {
    const [bg, surface, line] = NIGHT[color];
    return { dark: true, bg, surface, soft: line, ink: "EEF4F1", muted: "A9B8B2", title: style === "pixel" ? BRIGHT[color] : "FFFFFF", main: BRIGHT[color], ...accents(BRIGHT_ACCENTS[color].map(name => BRIGHT[name])) };
  }
  const vivid = accents(VIVID_ACCENTS[color].map(name => VIVID[name]));
  if (style === "modern") return { dark: false, bg: "FFFFFF", surface: "F3F5F9", soft: PASTEL[color][1], ink: "1F2937", muted: "5B6675", title: dark, main: VIVID[color], ...vivid };
  if (style === "playful") return { dark: false, bg: PASTEL[color][0], surface: "FFFFFF", soft: PASTEL[color][1], ink: "2B2B3A", muted: "5C6070", title: dark, main: VIVID[color], ...vivid };
  if (style === "elegant") return { dark: false, bg: "FFFFFF", surface: "F4F5F6", soft, ink: "2A2D33", muted: "646A73", title: dark, main, ...accents(CHART_ACCENTS[color]) };
  return { dark: false, bg: "FFFFFF", surface: tint, soft, ink: "22302C", muted: "5C6B66", title: dark, main, ...accents(CHART_ACCENTS[color]) };
}
/** Dark looks show charts on a light panel, where every colour of a chart stays readable. */
export const chartPalette = (style: SlideStyle, color: SlideColor) => {
  const colors = palette(style, color);
  return [colors.main, colors.a1, colors.a2, colors.a3, colors.a4].map(value => `#${value}`);
};
export const accent = (index: number): Paint => (["main", "a1", "a2", "a3", "a4"] as const)[index % 5];

export const HEAD_FONT: Record<SlideStyle, { name: string; width: FontWidth; css: string }> = {
  classic: { name: "Calibri", width: 1, css: "inherit" }, modern: { name: "Calibri", width: 1, css: "inherit" }, dark: { name: "Calibri", width: 1, css: "inherit" },
  playful: { name: "Trebuchet MS", width: 1.1, css: '"Trebuchet MS", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif' },
  elegant: { name: "Georgia", width: 1.12, css: 'Georgia, "Microsoft YaHei", "PingFang SC", "Noto Sans SC", serif' },
  pixel: { name: "Courier New", width: "mono", css: '"Courier New", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", monospace' },
};

/** The paints of cover and closing slides. */
export const coverPaint = (style: SlideStyle): { bg: Paint; title: Paint; text: Paint } =>
  style === "dark" || style === "pixel" ? { bg: "bg", title: "title", text: style === "pixel" ? "a1" : "ink" }
    : style === "playful" ? { bg: "main", title: "bg", text: "bg" } : { bg: "title", title: "bg", text: "surface" };
export function coverBoxes(style: SlideStyle): { title: Box; text: Box } {
  if (style === "classic") return { title: { x: 64, y: 130, w: 640, h: 170 }, text: { x: 64, y: 318, w: 640, h: 120 } };
  if (style === "pixel") return { title: { x: 64, y: 168, w: 832, h: 140 }, text: { x: 120, y: 326, w: 720, h: 100 } };
  return { title: { x: 64, y: 108, w: 540, h: 194 }, text: { x: 64, y: 320, w: 540, h: 130 } };
}

const at = (value: number) => String(Math.round(value * 100) / 100);
/** Corners that go down in one step, like in an old computer game. */
export function steppedPath({ w, h }: { w: number; h: number }, step = 6) {
  const s = Math.min(step, w / 4, h / 4);
  const points = [[s, 0], [w - s, 0], [w - s, s], [w, s], [w, h - s], [w - s, h - s], [w - s, h], [s, h], [s, h - s], [0, h - s], [0, s], [s, s]];
  return `M${points.map(point => point.map(at).join(" ")).join("L")}Z`;
}
/** Draw rows of cells. Neighbours in a row become one rectangle. */
function cells(rows: string[], cell: number, wanted: (value: string) => boolean, dx = 0, dy = 0) {
  let d = "";
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!wanted(row[x])) continue;
      let end = x;
      while (end + 1 < row.length && wanted(row[end + 1])) end += 1;
      const [left, top, right, bottom] = [x + dx, y + dy, end + 1 + dx, y + 1 + dy].map(value => at(value * cell));
      d += `M${left} ${top}L${right} ${top}L${right} ${bottom}L${left} ${bottom}Z`;
      x = end;
    }
  });
  return d;
}

const PIXEL_COLORS: Record<string, Paint> = { K: "#0B1210", R: "#FF5A6E", r: "#B8324A", W: "#FFFFFF", Y: "#FFD24A", y: "#C98F1E", G: "#5BE68A", g: "#2E9E5B", B: "#5CC8FF", b: "#2C7FB8", N: "#B0713A", n: "#7A4A22", S: "#CFD8DC", s: "#8796A0" };
const ART: Record<string, string> = {
  heart: "..KKK..KKK../.KRRRKKRRRK./KRWWRRRRRRrK/KRWRRRRRRRrK/KRRRRRRRRRrK/KRRRRRRRRRrK/.KRRRRRRRrK./..KRRRRRrK../...KRRRrK.../....KRrK..../.....KK.....",
  euro: "...KKKKKK.../..KYYYYYYK../.KYYWWWYYYK./KYYWKKKKYYyK/KYYKKYYYYYyK/KYKKKKKYYYyK/KYYKKYYYYYyK/KYKKKKKYYYyK/KYYKKYYYYyyK/.KYYKKKKYyK./..KyyyyyyK../...KKKKKK...",
  star: ".....KK...../....KYYK..../....KYYK..../KKKKKYYKKKKK/KYYYYWWYYYYK/.KYYYWYYYyK./..KYYYYYyK../..KYYYYYyK../.KYYYyyYYyK./.KYyKKKKyyK./.KKK....KKK.",
  shield: "KKKKKKKKKKKK/KGGGGGGGGggK/KGGGWWGGGggK/KGGGWWGGGggK/KGWWWWWWGggK/KGWWWWWWGggK/KGGGWWGGGggK/KGGGWWGGGggK/.KGGGGGGggK./..KGGGGggK../...KGGggK.../....KKKK....",
  "triangle-alert": ".....KK...../....KYYK..../....KYYK..../...KYYYYK.../...KYKKYK.../..KYYKKYYK../..KYYKKYYK../.KYYYKKYYYK./.KYYYYYYYyK./KYYYYKKYYYyK/KyyyyKKyyyyK/KKKKKKKKKKKK",
  "book-open": ".KKKKK.KKKKK/KBBBBBKWWWWK/KBWWWBKWssWK/KBBBBBKWWWWK/KBWWWBKWssWK/KBBBBBKWWWWK/KBWWWBKWssWK/KBBBBBKWWWWK/KbbbbbKSSSSK/.KKKKKKKKKK.",
  briefcase: "....KKKK..../...KnKKnK.../.KKKKKKKKKK./KNNNNNNNNNNK/KNNNNNNNNNNK/KNNNNYYNNNNK/KnnnnYYnnnnK/KNNNNKKNNNnK/KNNNNNNNNNnK/KNNNNNNNNNnK/KnnnnnnnnnnK/.KKKKKKKKKK.",
  clock: "...KKKKKK.../..KWWWWWWK../.KWWWKKWWWK./KWWWWKKWWWSK/KWWWWKKWWWSK/KWWWWKKWWWSK/KWWWWKKKKWSK/KWWWWWWWWWSK/KWWWWWWWWWSK/.KWWWWWWSSK./..KSSSSSSK../...KKKKKK...",
  "circle-check": "KKKKKKKKKKKK/KGGGGGGGGGgK/KGGGGGGGWWgK/KGGGGGGWWWgK/KGWGGGWWWGgK/KGWWGWWWGGgK/KGWWWWWGGGgK/KGGWWWGGGGgK/KGGGWGGGGGgK/KGGGGGGGGGgK/KggggggggggK/KKKKKKKKKKKK",
  trophy: ".KKKKKKKKKK./KKYYYYYYYyKK/KYKYWYYYyKyK/KYKYWYYYyKyK/KKYYWYYYYyKK/.KKYYYYYyKK./...KYYYyK.../....KYyK..../....KYyK..../..KKYYyyKK../..KnnnnnnK../..KKKKKKKK..",
  lightbulb: "...KKKKKK.../..KYYYYYYK../.KYWWYYYYyK./.KYWYYYYYyK./.KYYYYYYYyK./.KYYYYYYYyK./..KYYYYYyK../...KYYYyK.../...KSSSsK.../...KsSSsK.../...KSSSsK.../....KKKK....",
  users: "....KKKK..../...KNNNNK.../...KNKKNK.../...KNNNNK.../....KKKK..../..KKGGGGKK../.KGGGGGGGgK./.KGKGGGGKgK./.KGKGGGGKgK./.KKKbbbbKKK./...KbKKbK.../...KKKKKK...",
};
ART.coins = ART.euro; ART["hand-coins"] = ART.euro; ART["shield-check"] = ART.shield; ART.user = ART.users; ART.award = ART.trophy;

export const knownIcon = (name: string) => Object.hasOwn(SLIDE_ICONS, name);
/** A picture sign. In the pixel look a coloured drawing where there is one. */
export function iconItems(icon: string, name: string, box: Box, color: Paint, style: SlideStyle): SceneItem[] {
  if (!knownIcon(icon)) return [];
  if (style !== "pixel") return [{ kind: "path", name, box, d: SLIDE_ICONS[icon], view: 24, line: color, width: Math.max(1.5, box.w / 13) }];
  const art = Object.hasOwn(ART, icon) ? ART[icon].split("/") : undefined;
  if (!art) {
    const rows = (PIXEL_ICONS[icon].match(/.{4}/g) ?? []).map(row => Number.parseInt(row, 16).toString(2).padStart(16, "0"));
    return [{ kind: "path", name, box, d: cells(rows, box.w / 16, value => value === "1"), fill: color }];
  }
  const cell = box.w / 12;
  const top = (12 - art.length) / 2;
  return [...new Set(art.join(""))].filter(value => value !== ".").map((value, index): SceneItem =>
    ({ kind: "path", name: index ? `${name} part ${index + 1}` : name, box, d: cells(art, cell, other => other === value, 0, top), fill: PIXEL_COLORS[value] }));
}

/** Capital letters of 5 x 7 cells, one number for each row. */
const GLYPHS: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [30, 17, 17, 17, 17, 17, 30], E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 14], H: [17, 17, 17, 31, 17, 17, 17], I: [31, 4, 4, 4, 4, 4, 31], J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31], M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 27, 17], X: [17, 17, 10, 4, 10, 17, 17], Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 6, 8, 16, 31], 3: [30, 1, 1, 14, 1, 1, 30], 4: [2, 6, 10, 18, 31, 2, 2],
  5: [31, 16, 30, 1, 1, 17, 14], 6: [14, 16, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 1, 14],
  "-": [0, 0, 0, 31, 0, 0, 0], ".": [0, 0, 0, 0, 0, 12, 12], ",": [0, 0, 0, 0, 12, 4, 8], "!": [4, 4, 4, 4, 4, 0, 4], "?": [14, 17, 1, 6, 4, 0, 4], ":": [0, 12, 12, 0, 12, 12, 0],
  "%": [25, 25, 2, 4, 8, 19, 19], "&": [12, 18, 20, 8, 21, 18, 13], "/": [1, 1, 2, 4, 8, 16, 16], "(": [2, 4, 8, 8, 8, 4, 2], ")": [8, 4, 2, 2, 2, 4, 8], "'": [4, 4, 8, 0, 0, 0, 0],
  "+": [0, 4, 4, 31, 4, 4, 0], "€": [6, 9, 28, 8, 28, 9, 6],
};
/** A title made of pixels. Null when it has characters without a drawing, or is too long. */
export function pixelTitle(value: string, box: Box): SceneItem[] | null {
  const text = value.replace(/ß/g, "SS").toUpperCase().replace(/[–—]/g, "-").replace(/[’‘“”„"]/g, "'").replace(/\s+/g, " ").trim()
    .normalize("NFD").replace(/([^AOU])\u0308/g, "$1").replace(/[\u0300-\u0307\u0309-\u036f]/g, "").normalize("NFC");
  if (!text || [...text].some(character => character !== " " && !GLYPHS[character.normalize("NFD")[0]])) return null;
  const words = text.split(" ");
  let best: { lines: string[]; cell: number } | undefined;
  for (let width = Math.max(...words.map(word => word.length)); width <= text.length; width++) {
    const lines: string[] = [];
    for (const word of words) {
      const last = lines.at(-1);
      if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`; else lines.push(word);
    }
    const cell = Math.min(9, box.w / (6 * Math.max(...lines.map(line => line.length))), box.h / (11 * lines.length - 1));
    if (!best || cell > best.cell) best = { lines, cell };
  }
  if (!best || best.cell < 3.6) return null;
  const { lines } = best;
  const cell = Math.floor(best.cell * 2) / 2;
  const top = box.y + box.h - (11 * lines.length - 1) * cell;
  return lines.flatMap((line, index) => {
    const rows = Array.from({ length: 9 }, () => "");
    for (const character of line) {
      const dotted = /[ÄÖÜ]/.test(character);
      const glyph = GLYPHS[character.normalize("NFD")[0]] ?? [0, 0, 0, 0, 0, 0, 0];
      [dotted ? 10 : 0, 0, ...glyph].forEach((row, y) => { rows[y] += row.toString(2).padStart(5, "0") + "0"; });
    }
    const w = line.length * 6 * cell;
    const place = { x: box.x + (box.w - w + cell) / 2, y: top + index * 11 * cell, w, h: 9 * cell };
    const d = cells(rows, cell, bit => bit === "1");
    return [{ kind: "path" as const, name: `Pixel shadow ${index + 1}`, box: { ...place, x: place.x + cell * 0.8, y: place.y + cell * 0.8 }, d, fill: "soft" as const },
      { kind: "path" as const, name: `Pixel title ${index + 1}`, box: place, d, fill: "title" as const }];
  });
}

const dot = (name: string, x: number, y: number, d: number, fill?: Paint, line?: Paint, width?: number): SceneItem => ({ kind: "ellipse", name, box: { x, y, w: d, h: d }, ...(fill ? { fill } : {}), ...(line ? { line, width } : {}) });
/** Small stars. The same on every slide and in the preview. */
function stars(count: number, seed: number, paint: Paint, name: string, height = 540): SceneItem {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const d = Array.from({ length: count }, () => {
    const [x, y, s] = [Math.round(next() * 238) * 4, Math.round(next() * (height / 4 - 2)) * 4, next() > 0.8 ? 4 : 2.5];
    return `M${x} ${y}L${x + s} ${y}L${x + s} ${y + s}L${x} ${y + s}Z`;
  }).join("");
  return { kind: "path", name, box: { x: 0, y: 0, w: 960, h: 540 }, d, fill: paint };
}
function hills() {
  let d = "M0 540";
  for (let x = 0; x < 960; x += 12) { const y = Math.round((462 + 20 * Math.sin(x / 62) + 9 * Math.sin(x / 23)) / 6) * 6; d += `L${x} ${y}L${x + 12} ${y}`; }
  let grass = "M0 540";
  for (let x = 0; x < 960; x += 48) { const y = x / 48 % 3 === 1 ? 498 : 504; grass += `L${x} ${y}L${x + 48} ${y}`; }
  const box = { x: 0, y: 0, w: 960, h: 540 };
  return [{ kind: "path" as const, name: "Hills", box, d: `${d}L960 540Z`, fill: "surface" as const }, { kind: "path" as const, name: "Ground", box, d: `${grass}L960 540Z`, fill: "main" as const },
    { kind: "path" as const, name: "Earth", box: { x: 0, y: 510, w: 960, h: 30 }, d: "M0 0L960 0L960 30L0 30Z", fill: "soft" as const }];
}

/** Decoration of a cover or closing slide, or of the slides between them. On a cover it stays clear of coverBoxes. */
export function decoration(style: SlideStyle, cover: boolean): SceneItem[] {
  if (style === "classic") return [];
  if (style === "modern") return cover
    ? [dot("Circle 1", 640, 40, 460, "main"), dot("Circle 2", 612, 64, 96, "a1"), dot("Circle 3", 838, 388, 190, "a2"), dot("Circle 4", 640, 418, 64, "a3"), dot("Ring", 566, 464, 44, undefined, "soft", 5)]
    : [dot("Dot 1", 876, 28, 36, "main"), dot("Dot 2", 852, 58, 18, "a1"), dot("Dot 3", 908, 70, 12, "a2")];
  if (style === "playful") return cover
    ? [dot("Shape 1", 650, 60, 420, "soft"), dot("Shape 2", 846, -60, 190, "a1"), dot("Shape 3", 604, 420, 170, "a2"), dot("Shape 4", 876, 430, 130, "a3"), dot("Shape 5", 590, 60, 40, "a4"), dot("Shape 6", 30, 480, 26, "a1"), dot("Shape 7", 84, 40, 18, "a3"), dot("Shape 8", 470, 486, 16, "soft")]
    : [dot("Shape 1", 874, -46, 140, "a1"), dot("Shape 2", 846, 60, 26, "a2"), dot("Shape 3", -44, 492, 92, "a3"), dot("Shape 4", 60, 508, 16, "main")];
  if (style === "dark") return cover
    ? [dot("Glow", 640, 90, 360, "surface"), dot("Ring 1", 625, 75, 390, undefined, "soft", 1.5), dot("Ring 2", 670, 120, 300, undefined, "main", 3), dot("Ring 3", 612, 62, 416, undefined, "surface", 1.5), dot("Point 1", 664, 114, 18, "a1"), dot("Point 2", 912, 392, 24, "a2"), dot("Point 3", 616, 330, 12, "a3")]
    : [dot("Ring 1", 850, -70, 180, undefined, "soft", 1.5), dot("Ring 2", 880, -40, 120, undefined, "main", 2), dot("Point 1", 852, 48, 12, "a1"), dot("Point 2", 926, 98, 8, "a2")];
  if (style === "elegant") return cover
    ? [{ kind: "path", name: "Frame", box: { x: 24, y: 24, w: 912, h: 492 }, d: "M0 0L912 0L912 492L0 492Z", line: "soft", width: 1 }, dot("Medallion", 664, 158, 224, undefined, "soft", 1), dot("Medallion inside", 676, 170, 200, "main")]
    : [{ kind: "path", name: "Diamond 1", box: { x: 888, y: 44, w: 24, h: 24 }, d: "M12 0L24 12L12 24L0 12Z", fill: "main" }, { kind: "path", name: "Diamond 2", box: { x: 868, y: 50, w: 12, h: 12 }, d: "M6 0L12 6L6 12L0 6Z", fill: "soft" }];
  return cover ? [stars(70, 7, "muted", "Stars", 430), stars(16, 91, "a1", "Bright stars", 420), ...hills()]
    : [stars(26, 21, "soft", "Stars"), stars(5, 77, "a1", "Bright stars")];
}
/** Where the large sign of a cover stands, and its colour. */
export function coverIcon(icon: string, style: SlideStyle): SceneItem[] {
  const name = `Icon 0 ${icon}`;
  if (style === "pixel") return [...iconItems(icon, name, { x: 440, y: 64, w: 80, h: 80 }, "main", style), ...iconItems(/euro|coin|wallet|bank|percent/.test(icon) ? "star" : "euro", "Sign 1", { x: 150, y: 96, w: 40, h: 40 }, "a1", style), ...iconItems("star", "Sign 2", { x: 770, y: 88, w: 42, h: 42 }, "a1", style)];
  const box = { modern: { x: 752, y: 146, w: 168, h: 168 }, playful: { x: 756, y: 170, w: 180, h: 180 }, dark: { x: 750, y: 200, w: 140, h: 140 }, elegant: { x: 728, y: 222, w: 96, h: 96 }, classic: { x: 780, y: 60, w: 100, h: 100 } }[style];
  return iconItems(icon, name, box, style === "playful" || style === "dark" ? "main" : "bg", style);
}
