import "server-only";
import type { createClient } from "../supabase/server";
import type { AIASKContext, PartnerFollowUpMessage } from "../ai/contracts";
import { spreadsheetLanguage } from "./conversation-context";
import { DocumentError, fitImages, type SourcePart } from "./visual-source";
import { requestsPoster } from "./word-contracts";
import { analyzeParts, readPrivateSource } from "./vision";

type Supabase = Awaited<ReturnType<typeof createClient>>;
export type SourceReference = { id: string; title: string };

/** Characters and pages that all files of one message share. */
const TEXT_BUDGET = 48_000;
const PAGE_BUDGET = 12;

async function sourceTitles(supabase: Supabase, userId: string, ids: readonly string[]) {
  return Promise.all(ids.map(async (id): Promise<SourceReference> => {
    const { data: row, error } = await supabase.from("documents").select("id,title").eq("user_id", userId).eq("id", id).maybeSingle();
    if (error || !row) throw new DocumentError(404, "This private file is unavailable. Select it again.");
    return { id: row.id, title: typeof row.title === "string" && row.title ? row.title : "Selected document" };
  }));
}

/** Read every file, name each part after its file, and list what did not fit. */
export async function readSeveral(supabase: Supabase, userId: string, ids: readonly string[], question = "") {
  const sources = await sourceTitles(supabase, userId, ids);
  const pages = Math.min(4, Math.max(1, Math.floor(PAGE_BUDGET / ids.length)));
  const limit = Math.floor(TEXT_BUDGET / ids.length);
  const partial: string[] = [];
  const read = await Promise.all(sources.map(async ({ id, title }, index) => {
    // A page number in the question belongs to a single file. Several files are each read from their start.
    const { parts } = await readPrivateSource(supabase, userId, id, ids.length === 1 ? question : "", false, pages).catch((error: unknown) => {
      if (error instanceof DocumentError) throw new DocumentError(error.status, `${title}: ${error.message}`);
      throw error;
    });
    return parts.map((part): SourcePart => {
      if ((part.text?.length ?? 0) > limit) partial.push(title);
      return { ...part, ...(part.text ? { text: part.text.slice(0, limit) } : {}), label: `File ${index + 1} of ${ids.length}: ${title} · ${part.label}` };
    });
  }));
  read.forEach((parts, index) => {
    const last = /Page (\d+)\/(\d+)$/.exec(parts.at(-1)?.label ?? "");
    // A page the user asked for is not the beginning of a file that was cut short.
    if (last && Number(last[1]) < Number(last[2]) && /Page 1\/\d+$/.test(parts[0].label)) partial.push(sources[index].title);
  });
  return { sources, files: read, partial: [...new Set(partial)] };
}

/** Run one reading of private files, and once more if the model failed quickly. A timeout or a refused file is not repeated. */
export async function readTwice<T>(read: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try { return await read(); }
  catch (error) {
    if (!(error instanceof DocumentError) || ![422, 429, 502].includes(error.status) || Date.now() - started > 20_000) throw error;
    console.warn("ai.document.read_again", { status: error.status, durationMs: Date.now() - started });
    if (error.status === 429) await new Promise(resolve => setTimeout(resolve, 1500));
    return read();
  }
}

const copyRequest = (question: string) => [
  "Copy out the visible text of this original that is needed for the request below, literally and in its original language, including names, addresses, reference numbers, figures, dates and amounts. Mark unreadable text as unreadable.",
  "Copy formulas symbol for symbol. Look at every coefficient, sign and exponent on its own, and never make similar parts of a formula equal. If a formula does not agree with the results or labels in the same original, look again, and name the disagreement if it remains.",
  requestsPoster(question) ? "Do not describe photos, drawings, shapes, colours or the layout. Only the printed text is needed."
    : "If the original shows a plot, diagram, drawing or photo, also describe what it shows: axes, curves, marked points, labels, values and how they belong together.",
  "Report only what is there. Do not list what is absent, and do not comment on the background, the layout or the quality of the picture.",
  "Do not carry out the request itself, and never write about files, formats, previews or what can or cannot be created. Another step does that.",
  // The name of a file format would bring in help about making such files, and remarks about it ended up in documents.
  "Request: " + question.slice(0, 1200).replace(/\b(?:word|docx?|pdf|powerpoint|pptx?)\b/giu, "document"),
].join(" ");
async function partsText(parts: SourcePart[], question: string) {
  return parts.every(part => part.text && !part.jpeg) ? parts.map(part => part.text).join("\n\n")
    : (await readTwice(() => analyzeParts(parts, copyRequest(question), undefined, [], true))).answer;
}

/** The text of the selected files, as the source for a document, slides or an email. */
export async function originalsText(supabase: Supabase, userId: string, ids: readonly string[], question: string) {
  if (ids.length === 1) {
    const sources = await sourceTitles(supabase, userId, ids);
    const { parts } = await readPrivateSource(supabase, userId, ids[0], question);
    return { evidence: await partsText(parts, question), sources };
  }
  const { sources, files, partial } = await readSeveral(supabase, userId, ids);
  const texts = await Promise.all(files.map((parts, index) => partsText(parts, question).catch((error: unknown) => {
    if (error instanceof DocumentError) throw new DocumentError(error.status, `${sources[index].title}: ${error.message}`);
    throw error;
  })));
  return { sources, evidence: texts.map((text, index) => `=== File ${index + 1} of ${ids.length}: ${sources[index].title} ===\n${text}${
    partial.includes(sources[index].title) ? "\n[The rest of this file was not read.]" : ""}`).join("\n\n") };
}

const TOGETHER = [
  "Several files are attached. Each part starts with the number and name of its file. Take all of them into account and answer the question about them together.",
  "Name the file a fact comes from whenever that matters. Photos may be consecutive pages of one document: then treat them as one document in a sensible order.",
  "If the files are unrelated, say briefly what each one is. Never mix up amounts, dates or names of different files, and never add up amounts the question does not ask about.",
].join(" ");

const EARLIER = "The file was attached earlier in this conversation and is supplied again. Answer the latest message from it and from the earlier messages. If the latest message only points to the file, carry out the earlier request it belongs to.";

/** One answer about several private files, or about one that was attached earlier. */
export async function discussOriginals(supabase: Supabase, userId: string, ids: readonly string[], question: string,
  context?: AIASKContext, history: PartnerFollowUpMessage[] = []) {
  const { sources, files, partial } = await readSeveral(supabase, userId, ids, question);
  const parts = await fitImages(files.flat());
  const { answer, model, usage } = await readTwice(() => analyzeParts(parts, question, context, history, true, ids.length > 1 ? TOGETHER : EARLIER));
  const names = partial.join(", ");
  const note = names && { zh: `说明：这些文件较长，只读取了开头部分：${names}。需要后面的内容时，请单独添加该文件并写明页码。`,
    de: `Hinweis: Von diesen längeren Dateien wurde nur der Anfang gelesen: ${names}. Füge die Datei für spätere Seiten einzeln an und nenne die Seite.`,
    en: `Note: only the beginning of these longer files was read: ${names}. For later pages, attach that file on its own and name the page.` }[spreadsheetLanguage(question)];
  return { sources, analysis: { answer: note ? `${answer.slice(0, 11_000)}\n\n${note}` : answer, model, usage, notesActions: undefined, plannerChange: undefined } };
}

/**
 * Whether a message names the picture that was attached before, or what it shows.
 * Stricter than for several files, because reading an original again costs points.
 */
export function refersToPicture(question: string) {
  return /(?:这|那|该|此|原)\s*(?:一\s*)?(?:张|幅|个)?\s*(?:图(?![表形标书])|照片|相片|截图|扫描件|附件)|(?<![地企试力意])图\s*(?:上|里|中)|(?:图片|照片|相片|截图|附件)\s*(?:(?:上(?!传)|里|中)|的?\s*(?:内容|文字|信息|数据|字))|\b(?:this|that|the|my)\s+(?:attached\s+|uploaded\s+)?(?:photo|picture|image|screenshot|scan|attachment)\b|\b(?:das|dem|vom|im|diese[smn]?|dieser)\s+(?:foto|bild|screenshot|scan|anhang)\b/iu.test(question);
}

/** Whether a later message is about the files that were attached together before. */
export function refersToAttached(question: string) {
  return /(?:这|那|哪|上面|前面|刚才|其中|每|两|几)\s*(?:[一二两三四五六\d几]\s*)?(?:张|份|个文|页|些)|第\s*[一二三四五六\d]\s*(?:张|份|个|页)|照片|图片|文件|附件|\b(?:photos?|pictures?|images?|files?|pages?|attachments?|which one|the (?:first|second|third|last) one)\b|\b(?:fotos?|bild(?:er|ern)?|datei(?:en)?|seiten?|anh[aä]ng\w*|welche[srn]?|(?:erste|zweite|dritte|letzte)[srn]?)\b/iu.test(question);
}
