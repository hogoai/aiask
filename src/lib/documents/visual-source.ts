import sharp from "sharp";
import { createCanvas } from "@napi-rs/canvas";

export class DocumentError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type SourcePart = { label: string; jpeg?: Buffer; text?: string };

async function imageParts(bytes: Buffer, mime: string, highDetail = false): Promise<SourcePart[]> {
  const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: "warning" });
  const metadata = await image.metadata();
  if ("image/" + metadata.format !== mime || (metadata.pages ?? 1) !== 1) {
    throw new DocumentError(415, "Choose a single JPEG, PNG or WebP image matching its file type.");
  }
  const { width, height } = metadata.autoOrient;
  const vertical = height > width;
  const length = Math.max(width, height);
  const ratio = length / Math.min(width, height);
  const count = highDetail
    ? length > 4096 && ratio > 1.3 ? Math.min(4, Math.ceil(ratio / 1.25)) : 1
    : ratio > 2.2 ? Math.min(4, Math.ceil(ratio / 1.8)) : 1;
  const parts: SourcePart[] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.max(0, Math.floor(length * (i - 0.05) / count));
    const end = Math.min(length, Math.ceil(length * (i + 1.05) / count));
    const jpeg = await image.clone().autoOrient().extract(vertical
      ? { left: 0, top: start, width, height: end - start }
      : { left: start, top: 0, width: end - start, height })
      .resize(highDetail ? 3600 : 2560, highDetail ? 3600 : 2560, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "white" }).jpeg({ quality: highDetail ? 96 : 94, chromaSubsampling: "4:4:4" }).toBuffer();
    parts.push({ label: count === 1 ? "Image" : "Overlapping region " + (i + 1) + "/" + count, jpeg });
  }
  return parts;
}

/** Make the images of several files small enough to be sent together. */
export async function fitImages(parts: SourcePart[], budget = 5.5 * 1024 * 1024): Promise<SourcePart[]> {
  const images = parts.filter(part => part.jpeg).length;
  const total = (list: SourcePart[]) => list.reduce((sum, part) => sum + (part.jpeg?.length ?? 0), 0);
  let fitted = parts;
  for (const [size, quality] of [[2000, 84], [1600, 78], [1200, 70]]) {
    if (total(fitted) <= budget) break;
    fitted = await Promise.all(parts.map(async part => part.jpeg && part.jpeg.length > budget / images
      ? { ...part, jpeg: await sharp(part.jpeg).resize(size, size, { fit: "inside", withoutEnlargement: true }).jpeg({ quality }).toBuffer() } : part));
  }
  return fitted;
}

export async function visualSource(bytes: Buffer, mime: string, question: string, options: { highDetail?: boolean; maxPages?: number } = {}) {
  if (mime !== "application/pdf") return imageParts(bytes, mime, options.highDetail === true);
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new DocumentError(415, "Invalid PDF.");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, stopAtErrors: true,
    useWasm: false, maxImageSize: 40_000_000, isImageDecoderSupported: false });
  try {
    const pdf = await task.promise;
    const match = /(?:\bpage|\bseite)\s*(\d+)|第\s*(\d+)\s*页/i.exec(question);
    const first = match ? Number(match[1] ?? match[2]) : 1;
    if (first < 1 || first > pdf.numPages) throw new DocumentError(422, "That page is outside this PDF.");
    const parts: SourcePart[] = [];
    const last = match ? first : Math.min(options.maxPages ?? 4, pdf.numPages);
    for (let n = first; n <= last; n++) {
      const page = await pdf.getPage(n);
      try {
        const size = page.getViewport({ scale: 1 });
        const scale = Math.min(options.highDetail ? 4 : 3, (options.highDetail ? 3200 : 2400) / Math.max(size.width, size.height));
        const viewport = page.getViewport({ scale });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const content = await page.getTextContent().catch(() => null);
        const text = content?.items.flatMap(item => "str" in item ? [item.str] : []).join(" ").slice(0, 4000);
        await page.render({ canvas: canvas as unknown as HTMLCanvasElement,
          canvasContext: canvas.getContext("2d") as unknown as CanvasRenderingContext2D, viewport }).promise;
        parts.push({ label: "Page " + n + "/" + pdf.numPages, text, jpeg: canvas.toBuffer("image/jpeg", options.highDetail ? 96 : 93) });
      } finally { page.cleanup(); }
    }
    return parts;
  } finally { await task.destroy(); }
}
