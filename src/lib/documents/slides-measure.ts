// How much room text needs, in points. Deliberately generous, because the
// program that opens the file may use another font.
export type Box = { x: number; y: number; w: number; h: number };
/** Width of a font compared with the body font. "mono" gives every Latin character the same width. */
export type FontWidth = number | "mono";

const wide = /[\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\uffef]/;
/** A deliberately generous character width, as a share of the text size. */
function characterWidth(character: string, font: FontWidth) {
  if (wide.test(character)) return 1;
  if (/\p{Extended_Pictographic}/u.test(character)) return 1.3;
  if (font === "mono") return 0.602;
  if (/[iljt.,:;'|!()[\] ]/.test(character)) return 0.32 * font;
  if (/[MWmw@%]/.test(character)) return 0.86 * font;
  return (/[\p{Lu}\d]/u.test(character) ? 0.62 : 0.53) * font;
}
const scaled = (size: number, bold: boolean, font: FontWidth) => size * (bold && font !== "mono" ? 1.06 : 1);
export const textWidth = (value: string, size: number, bold = false, font: FontWidth = 1) =>
  [...value.replace(/\*\*/g, "")].reduce((sum, character) => sum + characterWidth(character, font), 0) * scaled(size, bold, font);

/** How many lines a text needs. Words wrap whole, Chinese characters one by one. */
export function lineCount(value: string, width: number, size: number, bold = false, font: FontWidth = 1) {
  const scale = scaled(size, bold, font);
  return value.replace(/\*\*/g, "").split("\n").reduce((total, line) => {
    let lines = 1;
    let used = 0;
    for (const token of line.match(/[\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\uffef]|\s+|[^\s\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\uffef]+/gu) ?? []) {
      const length = [...token].reduce((sum, character) => sum + characterWidth(character, font), 0) * scale;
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
/** Whether every word fits on a line of its own. */
export const wordsFit = (value: string, width: number, size: number, bold = false, font: FontWidth = 1) =>
  value.split(/\s+/).flatMap(word => wide.test(word) ? [] : [word]).every(word => textWidth(word, size, bold, font) <= width);
export const lineHeight = (value: string) => wide.test(value) ? 1.36 : 1.24;
export const textHeight = (value: string, width: number, size: number, bold = false, font: FontWidth = 1) => lineCount(value, width, size, bold, font) * size * lineHeight(value);

export function largest(sizes: readonly number[], fits: (size: number) => boolean) {
  const size = sizes.find(fits);
  return { size: size ?? sizes[sizes.length - 1], fits: size !== undefined };
}
