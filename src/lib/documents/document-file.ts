import "server-only";
import { generatePdfFile } from "./pdf-file";
import { generateWordFile, validateWordBytes } from "./word-file";
import { wordFormat, type WordSnapshot } from "./word-contracts";

/** The file for a saved document, in the format it was requested in. */
export async function generateDocumentFile(snapshot: WordSnapshot): Promise<{ bytes: Buffer; omitted: string[] }> {
  if (wordFormat(snapshot) === "pdf") return generatePdfFile(snapshot.content);
  const bytes = await generateWordFile(snapshot.content, snapshot.artifact.createdAt);
  await validateWordBytes(snapshot.content, bytes);
  return { bytes, omitted: [] };
}
