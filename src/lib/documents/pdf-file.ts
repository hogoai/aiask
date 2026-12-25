import { readFileSync } from "node:fs";
import path from "node:path";
import { createCanvas, GlobalFonts, Path2D, PDFDocument, type SKRSContext2D } from "@napi-rs/canvas";
import { CHART_MUTED, chartHeight, drawChart } from "../analysis/chart-drawing";
import { chartColors } from "./chart-shapes";
import { rightAlignedColumns } from "./table-layout";
import { isWordContent, wordBlockTexts, wordRuns, type WordBlock, type WordContent } from "./word-contracts";

// A4 in points, with the same margins, sizes and colours as the Word file.
const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 70.9;
const WIDTH = PAGE.width - 2 * MARGIN;
const BOTTOM = PAGE.height - MARGIN;
const INK = "#1f3a34";
const TEXT = "#111111";
const RULE = "#b8c7c1";

type Script = "latin" | "cjk";
const FILES: Record<Script, { regular: string; bold: string }> = {
  latin: { regular: "NotoSans-Regular.ttf", bold: "NotoSans-Bold.ttf" },
  cjk: { regular: "NotoSansSC-Regular.otf", bold: "NotoSansSC-Bold.otf" },
};
const family = (script: Script, bold: boolean) => `AIASK PDF ${script}${bold ? " bold" : ""}`;

// The PDF has to say which character a glyph stands for. These rare characters
// share a glyph with a common one (⼥ with 女, ‒ with –), and the rare one would
// win, so copied or searched text would be wrong. They are never drawn.
const RARE: Array<[number, number]> = [[0x2012, 0x2012], [0x2e80, 0x2fdf]];

/** Read which characters a font contains, and unmap the rare duplicates in this in-memory copy. */
function prepareCharacterMap(font: Buffer) {
  const tables = font.readUInt16BE(4);
  let cmap = 0;
  for (let index = 0; index < tables; index += 1)
    if (font.toString("latin1", 12 + index * 16, 16 + index * 16) === "cmap") cmap = font.readUInt32BE(12 + index * 16 + 8);
  const groups: Array<[number, number]> = [];
  for (let index = 0; cmap && index < font.readUInt16BE(cmap + 2); index += 1) {
    const table = cmap + font.readUInt32BE(cmap + 4 + index * 8 + 4);
    if (font.readUInt16BE(table) !== 12) continue;
    const first = groups.length === 0;
    for (let group = 0; group < font.readUInt32BE(table + 12); group += 1) {
      const at = table + 16 + group * 12;
      const start = font.readUInt32BE(at);
      const end = font.readUInt32BE(at + 4);
      if (RARE.some(([low, high]) => start >= low && end <= high)) {
        font.writeUInt32BE(start, at + 4);
        font.writeUInt32BE(0, at + 8);
      } else if (first) groups.push([start, end]);
    }
  }
  if (!groups.length) throw new Error("A PDF font has no usable character map.");
  return groups;
}

let coverage: Record<Script, Array<[number, number]>> | undefined;
function fonts() {
  if (coverage) return coverage;
  const load = (script: Script) => {
    const [regular] = [false, true].map(bold => {
      const font = readFileSync(path.join(process.cwd(), "assets", "fonts", FILES[script][bold ? "bold" : "regular"]));
      const groups = prepareCharacterMap(font);
      if (!GlobalFonts.register(font, family(script, bold))) throw new Error("A PDF font could not be loaded.");
      return groups;
    });
    return regular;
  };
  coverage = { latin: load("latin"), cjk: load("cjk") };
  return coverage;
}
function covers(groups: Array<[number, number]>, character: string) {
  const code = character.codePointAt(0)!;
  let low = 0;
  let high = groups.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (code < groups[middle][0]) high = middle - 1;
    else if (code > groups[middle][1]) low = middle + 1;
    else return true;
  }
  return false;
}

/** The text uses a script the PDF fonts do not contain. */
export class PdfTextError extends Error {
  override name = "PdfTextError";
  constructor(readonly characters: string) { super(`These characters cannot be shown in a PDF: ${characters}`); }
}

const WIDE = /[\u3000-\u30ff\u3100-\u312f\u3200-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u{20000}-\u{323af}]/u;
// These marks exist in both fonts. In Chinese text they take a full square.
const SHARED = /[“”‘’…—·]/;
const NO_START = /[，。、；：？！）》」』】〕〉…—·”’,.;:?!)\]}%‰°々ー％～]/;
const NO_END = /[（《「『【〔〈“‘([{¥￥$€£]/;
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g;

function clean(value: string) {
  return value.normalize("NFC").replace(/\r\n?/g, "\n").replace(HIDDEN, "").replace(/\t/g, "    ")
    .replace(/[\u2e80-\u2fdf]/g, character => character.normalize("NFKC")).replace(/\u2012/g, "–")
    // Check boxes and ticks the fonts lack have a close equivalent.
    .replace(/[☐❏❑]/g, "□").replace(/[✓✔☑]/g, "√").replace(/[✗✘☒]/g, "×");
}

type Glyph = { text: string; bold: boolean; script: Script };
type Piece = { text: string; font: string; width: number };
/** Text that stays together on a line, and the spaces after it. */
type Unit = { glyphs: Glyph[]; pieces: Piece[]; width: number; spaces: string; spaceWidth: number; wide: boolean };
type Line = { units: Unit[]; width: number; ends: boolean };
type Align = "left" | "center" | "right" | "justify";

function layout(content: WordContent) {
  const available = fonts();
  const measure = createCanvas(1, 1).getContext("2d");
  measure.lang = "en";
  const omitted = new Set<string>();
  const pdf = new PDFDocument({ title: content.title, creator: "AIASK", producer: "AIASK" });
  const base = content.style.fontSize ?? 11;
  const spacing = (content.style.lineSpacing ?? 1.15) / 1.15;
  let page: SKRSContext2D | undefined;
  let pages = 0;
  let y = MARGIN;
  let drawn = "";

  function finishPage() {
    if (!page) return;
    if (content.style.pageNumbers) {
      page.font = `9px "${family("latin", false)}"`;
      page.fillStyle = "#6b7a75";
      const label = String(pages);
      page.fillText(label, (PAGE.width - page.measureText(label).width) / 2, PAGE.height - 36);
    }
    pdf.endPage();
    page = undefined;
  }
  function open(): SKRSContext2D {
    if (!page) {
      page = pdf.beginPage(PAGE.width, PAGE.height) as unknown as SKRSContext2D;
      page.lang = "en";
      pages += 1;
      y = MARGIN;
    }
    return page;
  }
  const atTop = () => !page || y <= MARGIN + 0.01;
  const nextPage = () => { finishPage(); open(); };
  const room = () => BOTTOM - (page ? y : MARGIN) + 0.01;

  function glyphs(value: string, bold: boolean): Glyph[] {
    const characters = [...value];
    const result: Glyph[] = [];
    characters.forEach((text, index) => {
      const previous = result.at(-1);
      let script: Script | undefined;
      if (/\p{M}/u.test(text) && previous && covers(available[previous.script], text)) script = previous.script;
      else if (SHARED.test(text)) script = [characters[index - 1], characters[index + 1]].some(item => item && (WIDE.test(item) || (SHARED.test(item) && result.at(-1)?.script === "cjk"))) ? "cjk" : "latin";
      else if (WIDE.test(text)) script = covers(available.cjk, text) ? "cjk" : undefined;
      else script = covers(available.latin, text) ? "latin" : covers(available.cjk, text) ? "cjk" : undefined;
      if (script) result.push({ text, bold, script });
      else omitted.add(text);
    });
    return result;
  }

  function unit(items: Glyph[], spaces: string, size: number): Unit {
    const pieces: Piece[] = [];
    const width = (text: string, font: string) => { measure.font = font; return measure.measureText(text).width; };
    for (const item of items) {
      const font = `${size}px "${family(item.script, item.bold)}"`;
      const last = pieces.at(-1);
      if (last?.font === font) last.text += item.text;
      else pieces.push({ text: item.text, font, width: 0 });
    }
    for (const piece of pieces) piece.width = width(piece.text, piece.font);
    return { glyphs: items, pieces, width: pieces.reduce((sum, piece) => sum + piece.width, 0), spaces,
      spaceWidth: spaces ? width(spaces, `${size}px "${family("latin", false)}"`) : 0,
      wide: items.length > 0 && WIDE.test(items.at(-1)!.text) };
  }

  /** Break one text into lines. Line breaks written in the text are kept. */
  function lines(value: string, width: number, size: number, bold = false): Line[] {
    const rows: Glyph[][] = [[]];
    for (const run of wordRuns(clean(value))) run.text.split("\n").forEach((part, index) => {
      if (index) rows.push([]);
      rows.at(-1)!.push(...glyphs(part, bold || run.bold));
    });
    return rows.flatMap(row => {
      const units: Unit[] = [];
      let current: Glyph[] = [];
      row.forEach((item, index) => {
        if (item.text === " " || item.text === "\u3000") {
          const last = units.at(-1);
          if (!current.length && last) units[units.length - 1] = unit(last.glyphs, last.spaces + item.text, size);
          else { units.push(unit(current, item.text, size)); current = []; }
          return;
        }
        current.push(item);
        const next = row[index + 1];
        if (!next || next.text === " " || next.text === "\u3000") return;
        const before = row[index - 1];
        const breakable = WIDE.test(item.text) || WIDE.test(next.text) ? !NO_END.test(item.text) && !NO_START.test(next.text)
          : /[-–/]/.test(item.text) && Boolean(before && /\p{L}/u.test(before.text)) && /\p{L}/u.test(next.text);
        if (breakable) { units.push(unit(current, "", size)); current = []; }
      });
      if (current.length) units.push(unit(current, "", size));

      const result: Line[] = [];
      let line: Unit[] = [];
      let used = 0;
      const finish = (ends: boolean) => {
        const last = line.at(-1);
        result.push({ units: line, width: used - (last?.spaceWidth ?? 0), ends });
        line = [];
        used = 0;
      };
      const place = (item: Unit) => {
        if (line.length && used + item.width > width + 0.01) finish(false);
        if (item.width > width + 0.01 && item.glyphs.length > 1) {
          // One word is wider than the line, for example a long web address.
          item.glyphs.forEach((glyph, index) => place(unit([glyph], index === item.glyphs.length - 1 ? item.spaces : "", size)));
          return;
        }
        line.push(item);
        used += item.width + item.spaceWidth;
      };
      units.forEach(place);
      finish(true);
      return result;
    });
  }

  function drawLine(line: Line, x: number, top: number, width: number, height: number, size: number, align: Align, color: string) {
    const target = open();
    target.fillStyle = color;
    const baseline = top + height / 2 + size * 0.36;
    const free = width - line.width;
    let left = align === "right" ? x + free : align === "center" ? x + free / 2 : x;
    const gaps = line.units.slice(0, -1);
    const spaced = gaps.filter(item => item.spaces).length;
    const wide = gaps.filter(item => item.wide).length;
    // Stretch the spaces of a word-based text and the characters of a Chinese one.
    const stretches = (item: Unit) => wide > spaced ? item.wide || Boolean(item.spaces) : Boolean(item.spaces);
    const count = gaps.filter(stretches).length;
    const extra = align === "justify" && !line.ends && count && free > 0 && free < width * 0.35 ? free / count : 0;
    let pending: { text: string; font: string; x: number } | undefined;
    const flush = () => {
      if (!pending) return;
      target.font = pending.font;
      target.fillText(pending.text, pending.x, baseline);
      drawn += pending.text;
      pending = undefined;
    };
    line.units.forEach((item, index) => {
      for (const piece of item.pieces) {
        if (pending?.font === piece.font) pending.text += piece.text;
        else { flush(); pending = { text: piece.text, font: piece.font, x: left }; }
        left += piece.width;
      }
      if (index === line.units.length - 1) return;
      if (item.spaces) {
        const font = `${size}px "${family("latin", false)}"`;
        const text = item.spaces.replace(/\u3000/g, "  ");
        // A real space keeps the words apart when the text is copied.
        if (pending?.font === font && text === item.spaces) pending.text += text;
        else { flush(); pending = { text, font, x: left }; }
        if (text !== item.spaces) flush();
        left += item.spaceWidth;
      }
      if (extra && stretches(item)) { flush(); left += extra; }
    });
    flush();
  }

  const lineHeight = (value: string, size: number) => size * (WIDE.test(value) ? 1.5 : 1.38) * spacing;

  function flow(value: string, options: { size?: number; bold?: boolean; align?: Align; color?: string; indent?: number; marker?: string; before?: number; after?: number; keep?: number }) {
    const { size = base, bold = false, align = "left", color = TEXT, indent = 0, marker, before = 0, after = 7, keep = 0 } = options;
    const height = lineHeight(value, size);
    let rest = lines(value, WIDTH - indent, size, bold);
    if (!atTop() && before + (keep ? rest.length * height + keep : height) > room()) nextPage();
    open();
    if (!atTop()) y += before;
    let first = true;
    while (rest.length) {
      let count = Math.min(rest.length, Math.floor(room() / height));
      if (count < rest.length) {
        // Never leave one line of a paragraph alone on a page.
        if (rest.length - count === 1) count -= 1;
        if (count === 1 && first && !atTop()) count = 0;
        if (count <= 0) {
          if (atTop()) count = 1;
          else { nextPage(); continue; }
        }
      }
      rest.slice(0, count).forEach((line, index) => {
        if (marker && first && index === 0) {
          const target = open();
          target.fillStyle = color;
          target.font = `${size}px "${family("latin", false)}"`;
          target.fillText(marker, MARGIN + indent - 17, y + height / 2 + size * 0.36);
        }
        drawLine(line, MARGIN + indent, y, WIDTH - indent, height, size, align, color);
        y += height;
      });
      first = false;
      rest = rest.slice(count);
      if (rest.length) nextPage();
    }
    y += after;
  }

  /** Share the page width so that words and amounts stay whole whenever they fit. */
  function tableWidths(block: Extract<WordBlock, { type: "table" }>, numbers: boolean[], padding: number) {
    const sizes = block.columns.map((column, index) => {
      let natural = 0;
      let word = 0;
      [column, ...block.rows.map(row => row[index])].forEach((cell, row) => {
        for (const line of lines(cell, Number.MAX_SAFE_INTEGER, base, row === 0)) {
          natural = Math.max(natural, line.width);
          word = Math.max(word, ...line.units.map(item => item.width));
        }
      });
      return { natural: natural + padding, least: (numbers[index] ? natural : Math.max(word, Math.min(natural, 60))) + padding };
    });
    const total = (key: "natural" | "least") => sizes.reduce((sum, size) => sum + size[key], 0);
    const [natural, least] = [total("natural"), total("least")];
    if (least >= WIDTH) return sizes.map(size => size.least * WIDTH / least);
    if (natural <= WIDTH) return sizes.map(size => size.natural + (WIDTH - natural) * size.natural / natural);
    return sizes.map(size => size.least + (WIDTH - least) * (size.natural - size.least) / (natural - least));
  }

  function table(block: Extract<WordBlock, { type: "table" }>) {
    const right = rightAlignedColumns(block);
    const height = lineHeight([...block.columns, ...block.rows.flat()].join(""), base);
    const padding = { x: 5.4, y: 2.5 };
    const widths = tableWidths(block, right, 2 * padding.x + 0.1);
    const layoutRow = (cells: string[], header = false) => cells.map((cell, index) => lines(cell, widths[index] - 2 * padding.x, base, header));
    const rowHeight = (cells: Line[][]) => Math.max(1, ...cells.map(cell => cell.length)) * height + 2 * padding.y;
    const drawRow = (cells: Line[][], header = false) => {
      const target = open();
      const total = rowHeight(cells);
      let left = MARGIN;
      cells.forEach((cell, index) => {
        if (header) { target.fillStyle = "#e8f0ed"; target.fillRect(left, y, widths[index], total); }
        target.strokeStyle = RULE;
        target.lineWidth = 0.5;
        target.strokeRect(left, y, widths[index], total);
        cell.forEach((line, row) => drawLine(line, left + padding.x, y + padding.y + row * height, widths[index] - 2 * padding.x, height, base, right[index] ? "right" : "left", TEXT));
        left += widths[index];
      });
      y += total;
    };
    const header = block.columns.some(column => column.trim()) ? layoutRow(block.columns, true) : undefined;
    const headerHeight = header ? rowHeight(header) : 0;
    const repeats = headerHeight < (BOTTOM - MARGIN) / 2;
    const full = BOTTOM - MARGIN - (repeats ? headerHeight : 0);
    const rows = block.rows.map(row => layoutRow(row));
    const firstRow = rows.length ? Math.min(rowHeight(rows[0]), 3 * height + 2 * padding.y) : 0;
    open();
    if (!atTop() && headerHeight + firstRow > room()) nextPage();
    const continuePage = () => {
      const text = drawn;
      nextPage();
      // A repeated heading row is not new text.
      if (header && repeats) { drawRow(header, true); drawn = text; }
    };
    if (header) drawRow(header, true);
    for (let cells of rows) {
      while (rowHeight(cells) > room()) {
        const fit = Math.floor((room() - 2 * padding.y) / height);
        if (rowHeight(cells) <= full || fit < 1) { continuePage(); continue; }
        drawRow(cells.map(cell => cell.slice(0, fit)));
        cells = cells.map(cell => cell.slice(fit));
        continuePage();
      }
      drawRow(cells);
    }
    y += 9;
  }

  /** The same drawing as in the chat, as lines and areas. Its labels repeat the figures and are not part of the running text. */
  function chart(block: Extract<WordBlock, { type: "chart" }>) {
    const font = Math.max(8, base * 0.86);
    const height = Math.min(chartHeight(block.chart, WIDTH, font), (BOTTOM - MARGIN) * 0.82);
    const label = (text: string, size: number, bold = false) => unit(glyphs(clean(text), bold), "", size);
    flow(block.title, { bold: true, color: INK, before: 6, after: 6, keep: height + 6 });
    const { marks } = drawChart(block.chart, { width: WIDTH, height, font, colors: chartColors("green"), language: content.language, measure: (text, size, bold) => label(text, size, bold).width });
    if (height > room()) nextPage();
    const target = open();
    const write = (text: string, x: number, baseline: number, color: string, bold = false) => {
      target.fillStyle = color;
      for (const piece of label(text, font, bold).pieces) {
        target.font = piece.font;
        target.fillText(piece.text, x, baseline);
        x += piece.width;
      }
      return x;
    };
    for (const mark of marks) {
      if (mark.kind === "path") {
        const shape = new Path2D(mark.d);
        target.save();
        target.translate(MARGIN, y);
        target.lineJoin = "round";
        if (mark.fill) { target.fillStyle = mark.fill; target.fill(shape); }
        if (mark.stroke) { target.strokeStyle = mark.stroke; target.lineWidth = mark.width ?? 1; target.stroke(shape); }
        target.restore();
        continue;
      }
      const gap = mark.rest ? font * 0.6 : 0;
      const width = label(mark.text, font, mark.bold).width + (mark.rest ? gap + label(mark.rest, font).width : 0);
      const x = MARGIN + mark.x - (mark.anchor === "end" ? width : mark.anchor === "middle" ? width / 2 : 0);
      const baseline = y + mark.y + (mark.middle ? font * 0.36 : 0);
      const end = write(mark.text, x, baseline, mark.color, mark.bold);
      if (mark.rest) write(mark.rest, end + gap, baseline, CHART_MUTED);
    }
    y += height + 12;
  }

  if (content.showTitle) flow(content.title, { size: base + 9, bold: true, color: INK, after: 12, keep: 2 * base });
  for (const block of content.blocks) {
    if (block.type === "pagebreak") { if (page && !atTop()) finishPage(); }
    else if (block.type === "heading") flow(block.text, { size: base + [5, 2.5, 1][block.level - 1], bold: true, color: INK, align: block.align,
      before: [16, 12, 9][block.level - 1], after: 4, keep: 3 * base });
    else if (block.type === "paragraph") flow(block.text, { align: block.align });
    else if (block.type === "table") table(block);
    else if (block.type === "chart") chart(block);
    else block.items.forEach((item, index) => flow(item, { indent: 28.35, marker: block.ordered ? `${index + 1}.` : "•", after: 3 }));
  }
  open();
  finishPage();

  const missing = [...omitted];
  if (missing.some(item => /[\p{L}\p{N}]/u.test(item))) throw new PdfTextError(missing.filter(item => /[\p{L}\p{N}]/u.test(item)).slice(0, 12).join(" "));
  // Every character that was requested must have been drawn.
  const compact = (value: string) => value.replace(/\s+/gu, "");
  const expected = compact(clean([...(content.showTitle ? [content.title] : []), ...content.blocks.flatMap(wordBlockTexts)]
    .flatMap(value => wordRuns(clean(value)).map(run => run.text)).join(""))).length;
  const lost = [...compact([...(content.showTitle ? [content.title] : []), ...content.blocks.flatMap(wordBlockTexts)].map(clean).join(""))]
    .filter(item => omitted.has(item)).join("").length;
  if (compact(drawn).length !== expected - lost) throw new Error("The PDF is missing part of its text.");
  return { bytes: pdf.close(), pages, omitted: missing };
}

/** Build a PDF from the same content as the Word file. The same content always gives the same bytes. */
export function generatePdfFile(content: WordContent) {
  if (!isWordContent(content)) throw new Error("This document is invalid.");
  const result = layout(content);
  if (result.bytes.length < 500 || result.bytes.length > 10 * 1024 * 1024 || result.bytes.toString("latin1", 0, 5) !== "%PDF-")
    throw new Error("The PDF file could not be validated.");
  return result;
}
