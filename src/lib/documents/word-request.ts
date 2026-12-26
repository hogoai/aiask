import "server-only";
import type { createClient } from "../supabase/server";
import type { ModelUsage } from "../ai/contracts";
import { AIProviderError } from "../ai/openai";
import { spreadsheetLanguage } from "./conversation-context";
import { loadPersistentDocumentContext, trustedDocumentContextText } from "./persistent-context";
import { originalsText, refersToPicture } from "./originals";
import { DocumentError } from "./visual-source";
import { generatedFileDownloadName } from "./generated-file-types";
import { generateDocumentFile } from "./document-file";
import { addUsage } from "./slides-generation";
import { writeWordDocument } from "./word-generation";
import { asksToCorrect, looksLikeExercise, notSolved, solveExercise } from "./exercise-solution";
import { classifyAnalysisIntent, mentionsChart } from "../analysis/analysis-contracts";
import { chartsForFile } from "../analysis/analysis-request";
import { emailPlainText, isEmailSnapshot } from "../email/email-contracts";
import { isLetterSnapshot, letterText } from "../letters/letter-contracts";
import { requestsLetterReply } from "../letters/letter-contracts";
import { correctTerms, letterTerms } from "../letters/legal-terms";
import { decidingWords, decisionGuard } from "../letters/letter-decisions";
import { letterGrounds } from "../letters/letter-facts";
import { draftTranslation } from "../letters/letter-request";
import { deckPlainText, isSlideSnapshot } from "./slides-contracts";
import { isWordContent, isWordSnapshot, requestsCurrentFile, requestsExport, requestsPoster, wordFormat, wordBlockTexts, wordPlainText, wordPlaceholders, type DocumentFormat, type WordContent, type WordIntent, type WordRequirement, type WordSnapshot } from "./word-contracts";

/** The polite end of a letter. */
const CLOSING = /mit (?:freundlichen|besten) grüßen|(?:freundliche|beste|viele) grüße|hochachtungsvoll|(?:yours )?(?:sincerely|faithfully)|(?:kind|best) regards|此致|敬礼|cordialement/iu;

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Language = "en" | "zh" | "de";
const noUsage: ModelUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

export class WordRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export type WordReply = {
  answer: string; model: string; usage: ModelUsage;
  /** The document shown with the answer. */
  snapshot?: WordSnapshot;
  /** Present only for a new version that still has to be saved. */
  bytes?: Buffer;
  sourceDocuments: Array<{ id: string; title: string }>;
};

const capability = {
  zh: "可以。告诉我用途、语言和主要内容，并在要求里写上“Word”，例如：“写一封德语投诉信，附上中文对照，语气正式，做成 Word”。\n\n生成后可以预览和下载，也可以在同一个对话里继续修改。文档会自动保存到 Files 的 Created by AIASK。\n\n支持标题、段落、列表、表格、图表、分页和页码。图表需要数据：先在对话里分析数据，再说“把图表做成 Word 报告”；下载后可以改图表数据，只有玫瑰图是用图形画成的。暂不支持图片、徽标和目录。",
  de: "Ja. Nenne Zweck, Sprache und Inhalt und erwähne „Word“, zum Beispiel: „Schreib eine förmliche Reklamation auf Deutsch mit englischer Übersetzung als Word-Dokument.“\n\nDu kannst das Dokument ansehen, herunterladen und im selben Gespräch weiter ändern. Es wird automatisch in Files unter Created by AIASK gespeichert.\n\nMöglich sind Überschriften, Absätze, Listen, Tabellen, Diagramme aus deinen Daten, Seitenumbrüche und Seitenzahlen. Bilder, Logos und Inhaltsverzeichnisse gibt es noch nicht.",
  en: "Yes. Tell me the purpose, language and main content, and mention Word, for example: “Write a formal complaint letter in German with an English translation as a Word document.”\n\nYou can preview and download it, and keep changing it in the same conversation. It is saved automatically in Files under Created by AIASK.\n\nHeadings, paragraphs, lists, tables, charts from your data, page breaks and page numbers are supported. Images, logos and tables of contents are not available yet.",
};

const pdfCapability = {
  zh: "可以。告诉我用途、语言和主要内容，并在要求里写上“PDF”，例如：“写一封德语投诉信，附上中文对照，做成 PDF”。\n\n对话里已经有 Word 文档时，说“导出成 PDF”即可，内容不会改动。之后也可以在同一个对话里继续修改。文件会自动保存到 Files 的 Created by AIASK。\n\n支持标题、段落、列表、表格、图表、分页和页码；图表需要数据，可以先在对话里分析，再说“把图表做成 PDF 报告”。暂不支持图片、徽标、目录和表单，也不能直接修改你上传的 PDF。",
  de: "Ja. Nenne Zweck, Sprache und Inhalt und erwähne „PDF“, zum Beispiel: „Schreib eine förmliche Reklamation auf Deutsch mit englischer Übersetzung als PDF.“\n\nGibt es im Gespräch schon ein Word-Dokument, genügt „Als PDF exportieren“. Der Inhalt bleibt gleich. Du kannst es im selben Gespräch weiter ändern. Es wird automatisch in Files unter Created by AIASK gespeichert.\n\nMöglich sind Überschriften, Absätze, Listen, Tabellen, Diagramme aus deinen Daten, Seitenumbrüche und Seitenzahlen. Bilder, Logos, Inhaltsverzeichnisse und Formulare gibt es noch nicht. Hochgeladene PDFs kann ich nicht direkt bearbeiten.",
  en: "Yes. Tell me the purpose, language and main content, and mention PDF, for example: “Write a formal complaint letter in German with an English translation as a PDF.”\n\nIf the conversation already has a Word document, say “export it as PDF”. The content stays the same. You can keep changing it in the same conversation. It is saved automatically in Files under Created by AIASK.\n\nHeadings, paragraphs, lists, tables, charts from your data, page breaks and page numbers are supported. Images, logos, tables of contents and forms are not available yet, and I cannot edit a PDF you uploaded.",
};
const names: Record<DocumentFormat, string> = { docx: "Word", pdf: "PDF" };

export type AnswerNotes = { removed?: string[]; unconfirmed?: string[]; exported?: boolean };

/** The checked result in the user's language. Anything not done is always listed. */
export function checkedAnswer(input: { name: Record<Language, string>; title: string; version: number; requirements: WordRequirement[]; missing: string[] }, language: Language, notes: AnswerNotes = {}) {
  const { title, version, requirements, missing } = input;
  const name = input.name[language];
  const { removed = [], unconfirmed = [], exported = false } = notes;
  const by = (status: string) => requirements.filter(item => item.status === status);
  const met = by("met");
  const unmet = by("unmet");
  const unchecked = by("unchecked");
  const words = {
    zh: { made: `已生成 ${name}“${title}”。`, changed: `已更新 ${name}“${title}”，现在是第 ${version} 版。`,
      met: "已完成：", unmet: "没有完成：", unchecked: "未能自动核对，请自己检查：",
      none: "这次没能自动核对你的要求，请下载前自己检查一遍。", missing: "发送前请补上：", join: "、", colon: "：",
      removed: "以下内容你没有提到，所以没有写进文档。如果属实并且需要，告诉我再加上：", unconfirmed: "文档里有你没有提到的内容，请确认是否属实：" },
    de: { made: `${name} „${title}“ ist fertig.`, changed: `${name} „${title}“ ist aktualisiert (Version ${version}).`,
      met: "Erledigt:", unmet: "Nicht erledigt:", unchecked: "Nicht automatisch geprüft, bitte selbst ansehen:",
      none: "Deine Vorgaben konnten diesmal nicht automatisch geprüft werden. Bitte sieh das Dokument vor dem Herunterladen durch.", missing: "Vor dem Versenden ergänzen: ", join: ", ", colon: ": ",
      removed: "Das hattest du nicht erwähnt, deshalb steht es nicht im Dokument. Wenn es stimmt und hinein soll, sag Bescheid:", unconfirmed: "Das steht im Dokument, obwohl du es nicht erwähnt hast. Bitte prüfe, ob es stimmt:" },
    en: { made: `The ${name} “${title}” is ready.`, changed: `The ${name} “${title}” is updated. This is version ${version}.`,
      met: "Done:", unmet: "Not done:", unchecked: "Not checked automatically, please review:",
      none: "Your requirements could not be checked automatically this time. Please review the document before downloading.", missing: "Fill in before sending: ", join: ", ", colon: ": ",
      removed: "You did not mention the following, so it is not in the document. If it is true and you want it in, tell me:", unconfirmed: "The document says the following, which you did not mention. Please check that it is true:" },
  }[language];
  const list = (heading: string, items: WordRequirement[]) => items.length
    ? `${heading}\n${items.map(item => `- ${item.text}${item.note ? words.colon + item.note : ""}`).join("\n")}` : "";
  const plain = (heading: string, items: string[]) => items.length ? `${heading}\n${items.map(item => `- ${item}`).join("\n")}` : "";
  return [version > 1 ? words.changed : words.made, list(words.unmet, unmet), list(words.met, met), list(words.unchecked, unchecked),
    requirements.length || exported ? "" : words.none, plain(words.unconfirmed, unconfirmed), plain(words.removed, removed), missing.length ? words.missing + missing.join(words.join) : ""].filter(Boolean).join("\n\n");
}

export function wordAnswer(snapshot: WordSnapshot, language: Language, notes: AnswerNotes = {}) {
  const name = names[wordFormat(snapshot)];
  const { content, requirements, artifact } = snapshot;
  const answer = checkedAnswer({ name: { zh: `${name} 文档`, de: `Das ${name}-Dokument`, en: `${name} document` }, title: content.title, version: artifact.version,
    requirements, missing: wordPlaceholders(content) }, language, notes);
  if (!notes.exported) return answer;
  const exported = { zh: `已把“${content.title}”导出为 ${name}，内容没有改动。`, de: `„${content.title}“ ist als ${name} exportiert. Der Inhalt ist unverändert.`,
    en: `“${content.title}” is exported as ${name}. The content is unchanged.` }[language];
  return [exported, ...answer.split("\n\n").slice(1)].join("\n\n");
}

function foundAnswer(snapshot: WordSnapshot, language: Language) {
  const name = names[wordFormat(snapshot)];
  return { zh: `这是当前的 ${name} 文档“${snapshot.content.title}”（第 ${snapshot.artifact.version} 版），点下面的按钮即可下载。`,
    de: `Hier ist das aktuelle ${name}-Dokument „${snapshot.content.title}“ (Version ${snapshot.artifact.version}). Du kannst es unten herunterladen.`,
    en: `Here is the current ${name} document “${snapshot.content.title}” (version ${snapshot.artifact.version}). Use the button below to download it.` }[language];
}
const slidesToPdf = {
  zh: "AIASK 暂时不能把幻灯片按原样导出成 PDF。请先下载 PowerPoint，打开后选择“文件 → 另存为 → PDF”，版式会保持不变。\n\n如果你只需要文字内容，可以说：“把上面的内容整理成一份 PDF 文档”。",
  de: "AIASK kann Folien noch nicht im Originallayout als PDF exportieren. Lade die PowerPoint-Datei herunter und wähle dort „Datei → Speichern unter → PDF“. So bleibt das Layout erhalten.\n\nWenn du nur den Text brauchst, schreib: „Fass den Inhalt oben als PDF-Dokument zusammen“.",
  en: "AIASK cannot export slides to PDF with their layout yet. Download the PowerPoint file, open it and choose File → Save as → PDF. The layout stays the same.\n\nIf you only need the text, say: “Turn the content above into a PDF document”.",
};
const notFound = {
  zh: "这个对话里还没有 Word 文档。以前生成的文档在 Files 的 Created by AIASK 里，可以预览、下载，也可以点 Continue in chat 继续修改。",
  de: "In diesem Gespräch gibt es noch kein Word-Dokument. Frühere Dokumente findest du in Files unter Created by AIASK. Mit Continue in chat kannst du sie weiter ändern.",
  en: "There is no Word document in this conversation yet. Earlier documents are in Files under Created by AIASK. Use Continue in chat there to keep changing one.",
};

/**
 * Handle one message about a Word document. Without an explicit intent, the
 * message is considered only when this conversation already has a document, and
 * null means that it is ordinary chat.
 */
export async function answerWordRequest(input: {
  supabase: Supabase; userId: string; question: string; intent: WordIntent | null; format?: DocumentFormat; conversationId: string; continued: boolean;
  requestMessageId: string; access: boolean; originals?: readonly string[]; now: Date; currentDate: string; startedAt: number; signal?: AbortSignal;
  /** The letter that is answered. Without it, an earlier document may be continued. */
  letterId?: string;
}): Promise<WordReply | null> {
  const { supabase, userId, question, intent, access } = input;
  const language = spreadsheetLanguage(question);
  const local = (answer: string, snapshot?: WordSnapshot): WordReply => ({ answer, snapshot, model: "aiask-registry", usage: noUsage, sourceDocuments: [] });
  if (intent === "capability") return local((input.format === "pdf" ? pdfCapability : capability)[language]);

  let messages: Array<{ role: string; content: string; metadata: Record<string, unknown> | null }> = [];
  if (input.continued) {
    const { data, error } = await supabase.from("ai_conversation_messages").select("role,content,metadata,created_at")
      .eq("user_id", userId).eq("conversation_id", input.conversationId).eq("status", "completed")
      .order("created_at", { ascending: false }).limit(input.letterId ? 80 : 16);
    if (error) throw error;
    messages = (data ?? []) as typeof messages;
  }
  const wordAt = messages.findIndex(message => message.role === "assistant" && isWordSnapshot(message.metadata?.wordDocument));
  // Slides keep their design only in PowerPoint, so they are not rewritten as a plain PDF without saying so.
  const latest = messages.find(message => message.metadata?.dataAnalysis || message.metadata?.slideDeck || message.metadata?.wordDocument || message.metadata?.emailDraft || message.metadata?.spreadsheetPreview);
  if (input.format === "pdf" && latest?.metadata?.slideDeck && question.length <= 80 && (requestsExport(question) || /ppt|powerpoint|幻灯片|演示文稿|\b(?:slides?|presentation|deck|folien|präsentation)\b/iu.test(question)))
    return local(slidesToPdf[language]);
  const candidate = wordAt < 0 ? undefined : messages[wordAt].metadata?.wordDocument;
  const newer = messages.slice(0, Math.max(wordAt, 0));
  // "Export it as PDF" means the email when that was written after the document.
  const exportsEmail = Boolean(requestsExport(question)) && newer.some(message => message.metadata?.emailDraft);
  const previous = !input.letterId && !exportsEmail && isWordSnapshot(candidate) && candidate.artifact.ownerId === userId ? candidate : undefined;
  if (!intent && (!previous || newer.some(message => message.metadata?.dataAnalysis || message.metadata?.spreadsheetPreview || message.metadata?.emailDraft || message.metadata?.slideDeck))) return null;
  const build = async (content: WordContent, format: DocumentFormat, requirements: WordRequirement[], sourceDocumentIds: string[], parent?: WordSnapshot["artifact"]) => {
    const createdAt = input.now.toISOString();
    const version = (parent?.version ?? 0) + 1;
    const snapshot: WordSnapshot = {
      version: 1, ...(format === "pdf" ? { format } : {}), content, requirements,
      fileName: generatedFileDownloadName({ title: content.title, version, kind: format }), sourceDocumentIds: [...new Set(sourceDocumentIds)].slice(0, 8),
      artifact: { id: crypto.randomUUID(), ownerId: userId, conversationId: input.conversationId, requestMessageId: input.requestMessageId,
        version, ...(parent ? { parentArtifactId: parent.id } : {}), createdAt },
    };
    try {
      const { bytes, omitted } = await generateDocumentFile(snapshot);
      if (omitted.length) snapshot.requirements = [...requirements, { status: "unmet", note: omitted.slice(0, 20).join(" "),
        text: { zh: "显示 PDF 不支持的符号", de: "Zeichen anzeigen, die das PDF nicht unterstützt", en: "Show symbols the PDF does not support" }[language] }];
      if (!isWordSnapshot(snapshot)) throw new Error("The document could not be validated.");
      return { snapshot, bytes };
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "PdfTextError") throw error;
      throw new WordRequestError(422, "pdf_text_unsupported", {
        zh: "PDF 目前只支持中文，以及用拉丁、希腊和西里尔字母书写的语言。这份内容用了其他文字，请改成生成 Word。",
        de: "PDFs unterstützen bisher nur Chinesisch und Sprachen mit lateinischer, griechischer oder kyrillischer Schrift. Bitte lass dieses Dokument als Word erstellen.",
        en: "PDFs currently support only Chinese and languages written in Latin, Greek or Cyrillic letters. Ask for this document as Word instead.",
      }[language]);
    }
  };

  // The same content in the other format needs no model and changes nothing.
  const wanted = previous && (requestsExport(question) ?? (intent === "retrieve" ? input.format : undefined));
  if (previous && wanted && wanted !== wordFormat(previous)) {
    const same = messages.map(message => message.metadata?.wordDocument).find((item): item is WordSnapshot => isWordSnapshot(item) &&
      item.artifact.ownerId === userId && wordFormat(item) === wanted && JSON.stringify(item.content) === JSON.stringify(previous.content));
    if (same) return local(foundAnswer(same, language), same);
    const { snapshot, bytes } = await build(previous.content, wanted, [], previous.sourceDocumentIds);
    return { ...local(wordAnswer(snapshot, language, { exported: true }), snapshot), bytes };
  }
  if (intent === "retrieve" || (previous && (wanted || requestsCurrentFile(question))))
    return previous ? local(foundAnswer(previous, language), previous) : local(notFound[language]);
  if (previous?.sourceDocumentIds.length && !access)
    throw new WordRequestError(403, "access_required", "Enable AI Data Access in Settings to change a document made from a private file.");

  const sources: Array<{ id: string; title: string }> = [];
  let evidence = "";
  // "Make a poster of it" needs all of the picture that was discussed, not only what an earlier answer said about it.
  const discussed = messages.find(message => message.role === "assistant" && typeof message.metadata?.sourceDocumentId === "string")?.metadata;
  const again = access && !input.letterId && !previous && !input.originals?.length && discussed && (refersToPicture(question) || requestsPoster(question))
    ? (Array.isArray(discussed.sourceDocumentIds) ? discussed.sourceDocumentIds : [discussed.sourceDocumentId]).filter((id): id is string => typeof id === "string").slice(0, 6) : [];
  const originals = input.originals?.length ? input.originals : again;
  const read = originals.length ? await originalsText(supabase, userId, originals, question).catch((error: unknown) => {
    // The conversation still holds what was said about an earlier file.
    if (again.length && error instanceof DocumentError) return null;
    throw error;
  }) : null;
  if (read) {
    evidence = read.evidence;
    sources.push(...read.sources);
  } else if (input.continued && access && !input.letterId) {
    const restored = await loadPersistentDocumentContext(supabase, userId, input.conversationId, question, { includeRecent: true });
    if (restored.documents.length) {
      evidence = trustedDocumentContextText(restored.documents);
      sources.push(...restored.documents.map(({ id, title }) => ({ id, title })));
    }
  }
  const letters = access ? messages.map(message => message.metadata?.letter).filter(isLetterSnapshot) : [];
  // An answer belongs to the letter whose card was used, even if a newer letter follows in the conversation.
  const letter = input.letterId ? letters.find(item => item.id === input.letterId) : letters.find(item => previous?.sourceDocumentIds.includes(item.documentId));
  if (input.letterId && !access) throw new WordRequestError(403, "access_required", "Enable AI Data Access in Settings to change a document made from a private file.");
  if (input.letterId && !letter) throw new WordRequestError(404, "letter_unavailable", "This private file is unavailable. Select it again.");
  if (letter) {
    evidence = [letterText(letter), evidence].filter(Boolean).join("\n\n");
    if (!sources.some(source => source.id === letter.documentId)) sources.push({ id: letter.documentId, title: letter.documentTitle });
  }

  // Answers based on private records are reused only while AI Data Access is on.
  const conversation = messages.filter(message => typeof message.content === "string" && message.content.trim() && !isWordSnapshot(message.metadata?.wordDocument) &&
    // What was said about another letter does not belong in this answer.
    (!input.letterId || message.role === "user") && (access || message.role === "user" || message.metadata?.generalChat === true)).slice(0, 8)
    .map((message, index) => ({ role: message.role === "user" ? "user" as const : "assistant" as const,
      content: (isEmailSnapshot(message.metadata?.emailDraft) ? emailPlainText(message.metadata.emailDraft.content)
        : isSlideSnapshot(message.metadata?.slideDeck) ? deckPlainText(message.metadata.slideDeck.content) : message.content).slice(0, index < 2 ? 8000 : 1500) })).reverse();
  // The route may run for 90 seconds and the browser waits 82.
  const deadline = input.startedAt + 74_000;
  if (deadline - Date.now() < 12_000) throw new AIProviderError("The request took too long.", 504);
  const format = input.format ?? (previous ? wordFormat(previous) : "docx");
  // Charts belong in the document when the message names them, or when it turns an analysis or slides with charts into one.
  const wantsChart = mentionsChart(question) || classifyAnalysisIntent(question) !== null;
  const shown = latest?.metadata;
  const chartsShown = Boolean(shown?.dataAnalysis) || (isSlideSnapshot(shown?.slideDeck) && shown.slideDeck.content.slides.some(slide => slide.layout === "chart"));
  const analysis = !input.letterId && (wantsChart || chartsShown) ? await chartsForFile({ ...input, access }, messages, wantsChart, { document: previous?.content }) : null;
  // A new version is solved again only if the message itself is about the calculation.
  const material = previous ? `${wordPlainText(previous.content)}\n\n${evidence}` : [evidence, ...conversation.filter(message => message.role === "user").map(message => message.content)].join("\n\n");
  const solved = !input.letterId && !analysis && (intent || asksToCorrect(question)) && looksLikeExercise(question, previous ? "" : material) ? await solveExercise({ request: question, material, deadline, signal: input.signal }) : null;
  const result = await writeWordDocument(question, { previous: previous?.content, conversation, evidence, solution: solved?.solution, currentDate: input.currentDate,
    ...(input.letterId && letter ? { grounds: letterGrounds(letter, letters, [...messages.filter(message => message.role === "user").map(message => message.content), question]) }
      // The answer to a file that was not read as a letter may not invent facts either.
      : !previous && evidence && requestsLetterReply(question) ? { grounds: [evidence, ...messages.filter(message => message.role === "user").map(message => message.content), question].join("\n") } : {}),
    ...(analysis ? { charts: analysis.charts, chartsRequired: analysis.fresh || (!previous && chartsShown) } : {}) },
    { explicit: intent === "write", deadline, signal: input.signal, format });
  if (!result) return null;
  if (letter || (!previous && evidence && requestsLetterReply(question))) {
    // Only the user objects, agrees or promises. What the request does not name is taken out.
    const guard = decisionGuard(decidingWords(question, messages.filter(message => message.role === "user").map(message => message.content)), previous ? wordPlainText(previous.content) : "", language);
    const blocks = result.content.blocks.map((block): typeof block => block.type === "pagebreak" || block.type === "chart" ? block
      : block.type === "list" ? { ...block, items: block.items.map(guard.clean).filter(Boolean) }
        : block.type === "table" ? { ...block, rows: block.rows.map(row => row.map(guard.clean)) } : { ...block, text: guard.clean(block.text) })
      .filter(block => block.type === "list" ? block.items.length : block.type === "paragraph" || block.type === "heading" ? block.text.trim() : true);
    const cleaned = { ...result.content, title: guard.clean(result.content.title) || result.content.title, blocks };
    if (guard.removed().length) {
      if (isWordContent(cleaned)) { result.content = cleaned; result.removed = [...guard.removed(), ...result.removed]; }
      else result.unconfirmed = [...guard.removed(), ...result.unconfirmed];
    }
  }
  if (input.letterId && letter) {
    // A second page was not asked for. It goes only when the letter is already closed before it; otherwise the text simply continues.
    // The words of the law are spelled as in the letter.
    const end = result.content.blocks.findIndex(block => block.type === "pagebreak");
    const closed = end > 0 && result.content.blocks.slice(0, end).some(block => (block.type === "paragraph" || block.type === "heading") && CLOSING.test(block.text));
    const terms = letterTerms(letter);
    const spell = (text: string) => correctTerms(text, terms);
    result.content = { ...result.content, title: spell(result.content.title).slice(0, 180), blocks: (closed ? result.content.blocks.slice(0, end) : result.content.blocks.filter(block => block.type !== "pagebreak")).map(block => block.type === "pagebreak" || block.type === "chart" ? block
      : block.type === "list" ? { ...block, items: block.items.map(spell) } : block.type === "table" ? { ...block, columns: block.columns.map(spell), rows: block.rows.map(row => row.map(spell)) } : { ...block, text: spell(block.text) }) };
  }
  if (solved) {
    result.usage = addUsage(result.usage, solved.usage);
    if (!solved.solution) result.requirements = [...result.requirements.slice(0, 9), notSolved(language)];
  }
  if (analysis) for (const source of analysis.sources) if (!sources.some(item => item.id === source.id)) sources.push(source);

  // A document in another format is a separate file in Files, not a new version of the first.
  const revised = result.action === "revise" ? previous : undefined;
  const { snapshot, bytes } = await build(result.content, format, result.requirements,
    [...(revised?.sourceDocumentIds ?? []), ...sources.map(source => source.id), ...(analysis?.sourceDocumentIds ?? [])], revised && wordFormat(revised) === format ? revised.artifact : undefined);
  // What the calculation left out belongs to the charts really shown.
  const about = analysis?.fresh && snapshot.content.blocks.some(block => block.type === "chart") ? analysis.notes : [];
  const answer = wordAnswer(snapshot, language, result) + (about.length ? `\n\n${{ zh: "数据说明：", de: "Zu den Daten:", en: "About the data:" }[language]}\n${about.map(note => `- ${note.replace(/[*`~]/g, "")}`).join("\n")}` : "");
  // Nobody should send a letter they cannot read.
  const translation = letter
    ? await draftTranslation(snapshot.content.blocks.map(block => wordBlockTexts(block).join("\n")).filter(Boolean).join("\n\n"), snapshot.content.language, language, { deadline: input.startedAt + 78_000, signal: input.signal }) : null;
  const usage = analysis ? addUsage(result.usage, analysis.usage) : result.usage;
  return { answer: [answer, translation?.text].filter(Boolean).join("\n\n"), model: result.model, usage: translation?.usage ? addUsage(usage, translation.usage) : usage, snapshot, bytes, sourceDocuments: sources };
}
