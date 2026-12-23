import type { GENERATED_FILE_MIME_TYPES } from "./generated-file-types";
import type { DocumentMimeType } from "./types";

async function zipContainsEntry(file: File, expectedEntry: string) {
  const tailOffset = Math.max(0, file.size - 65_557);
  const tail = new Uint8Array(await file.slice(tailOffset).arrayBuffer());
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let endOffset = -1;

  for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
    if (tailView.getUint32(offset, true) !== 0x06054b50) continue;
    if (offset + 22 + tailView.getUint16(offset + 20, true) === tail.length) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0 || tailView.getUint16(endOffset + 4, true) !== 0 || tailView.getUint16(endOffset + 6, true) !== 0) return false;

  const entryCount = tailView.getUint16(endOffset + 10, true);
  const directorySize = tailView.getUint32(endOffset + 12, true);
  const directoryOffset = tailView.getUint32(endOffset + 16, true);
  if (!entryCount || directoryOffset + directorySize > file.size) return false;

  const directory = new Uint8Array(await file.slice(directoryOffset, directoryOffset + directorySize).arrayBuffer());
  const directoryView = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  let offset = 0;
  for (let entry = 0; entry < entryCount; entry += 1) {
    if (offset + 46 > directory.length || directoryView.getUint32(offset, true) !== 0x02014b50) return false;
    const nameLength = directoryView.getUint16(offset + 28, true);
    const extraLength = directoryView.getUint16(offset + 30, true);
    const commentLength = directoryView.getUint16(offset + 32, true);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > directory.length) return false;
    if (new TextDecoder().decode(directory.subarray(nameStart, nameEnd)) === expectedEntry) return true;
    offset = nameEnd + extraLength + commentLength;
  }
  return false;
}

export async function hasValidSignature(file: File, mimeType: DocumentMimeType | typeof GENERATED_FILE_MIME_TYPES.pptx) {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (mimeType === "application/pdf") return new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
  if (mimeType === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === "image/png") return [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  if (mimeType === "image/webp") return new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP";
  if (mimeType === "application/msword" || mimeType === "application/vnd.ms-excel") {
    return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((value, index) => bytes[index] === value);
  }
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return bytes[0] === 0x50 && bytes[1] === 0x4b && await zipContainsEntry(file, "word/document.xml");
  if (mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return bytes[0] === 0x50 && bytes[1] === 0x4b && await zipContainsEntry(file, "xl/workbook.xml");
  if (mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation") return bytes[0] === 0x50 && bytes[1] === 0x4b && await zipContainsEntry(file, "ppt/presentation.xml");
  return false;
}
