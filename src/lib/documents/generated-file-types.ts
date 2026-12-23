export const GENERATED_FILE_BUCKET = "aiask-generated-files";

export const GENERATED_FILE_MIME_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
} as const;
export type GeneratedFileKind = keyof typeof GENERATED_FILE_MIME_TYPES;
export const GENERATED_FILE_LABELS: Record<GeneratedFileKind, string> = { xlsx: "Excel", docx: "Word", pdf: "PDF" };

export type GeneratedFile = {
  id: string;
  /** The first version's id. All versions of one file share it. */
  familyId: string;
  version: number;
  kind: GeneratedFileKind;
  title: string;
  sourceLabel: string | null;
  fileName: string;
  byteSize: number;
  storagePath: string;
  conversationId: string | null;
  createdAt: string;
};
export type GeneratedFileGroup = { latest: GeneratedFile; versions: GeneratedFile[] };

/** One entry per file, newest version first. */
export function groupGeneratedFiles(files: GeneratedFile[]): GeneratedFileGroup[] {
  const families = new Map<string, GeneratedFile[]>();
  for (const file of files) families.set(file.familyId, [...(families.get(file.familyId) ?? []), file]);
  const newest = (a: GeneratedFile, b: GeneratedFile) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.version - a.version;
  return [...families.values()].map(items => {
    const versions = [...items].sort(newest);
    return { latest: versions[0], versions };
  }).sort((a, b) => newest(a.latest, b.latest));
}
