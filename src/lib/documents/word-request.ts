import "server-only";
import type { createClient } from "../supabase/server";
import type { ModelUsage } from "../ai/contracts";
import { AIProviderError } from "../ai/openai";
import { spreadsheetLanguage } from "./conversation-context";
import { loadPersistentDocumentContext, trustedDocumentContextText } from "./persistent-context";
import { analyzeParts, readPrivateSource } from "./vision";
import { generatedFileDownloadName } from "./generated-file-types";
import { generateWordFile, validateWordBytes } from "./word-file";
import { writeWordDocument } from "./word-generation";
import { isWordSnapshot, requestsCurrentFile, wordPlaceholders, type WordIntent, type WordSnapshot } from "./word-contracts";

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
  zh: "可以。告诉我用途、语言和主要内容，并在要求里写上“Word”，例如：“写一封德语投诉信，附上中文对照，语气正式，做成 Word”。\n\n生成后可以预览和下载，也可以在同一个对话里继续修改。文档会自动保存到 Files 的 Created by AIASK。\n\n支持标题、段落、列表、表格、分页和页码；暂不支持图片、徽标和目录。",
  de: "Ja. Nenne Zweck, Sprache und Inhalt und erwähne „Word“, zum Beispiel: „Schreib eine förmliche Reklamation auf Deutsch mit englischer Übersetzung als Word-Dokument.“\n\nDu kannst das Dokument ansehen, herunterladen und im selben Gespräch weiter ändern. Es wird automatisch in Files unter Created by AIASK gespeichert.\n\nMöglich sind Überschriften, Absätze, Listen, Tabellen, Seitenumbrüche und Seitenzahlen. Bilder, Logos und Inhaltsverzeichnisse gibt es noch nicht.",
  en: "Yes. Tell me the purpose, language and main content, and mention Word, for example: “Write a formal complaint letter in German with an English translation as a Word document.”\n\nYou can preview and download it, and keep changing it in the same conversation. It is saved automatically in Files under Created by AIASK.\n\nHeadings, paragraphs, lists, tables, page breaks and page numbers are supported. Images, logos and tables of contents are not available yet.",
};

/** The checked result in the user's language. Anything not done is always listed. */
export function wordAnswer(snapshot: WordSnapshot, language: Language) {
  const { content, requirements, artifact } = snapshot;
  const by = (status: string) => requirements.filter(item => item.status === status);
  const met = by("met");
  const unmet = by("unmet");
  const unchecked = by("unchecked");
  const missing = wordPlaceholders(content);
  const words = {
    zh: { made: `已生成 Word 文档“${content.title}”。`, changed: `已更新 Word 文档“${content.title}”，现在是第 ${artifact.version} 版。`,
      met: "已完成：", unmet: "没有完成：", unchecked: "未能自动核对，请自己检查：",
      none: "这次没能自动核对你的要求，请下载前自己检查一遍。", missing: "发送前请补上：", join: "、", colon: "：" },
    de: { made: `Das Word-Dokument „${content.title}“ ist fertig.`, changed: `Das Word-Dokument „${content.title}“ ist aktualisiert (Version ${artifact.version}).`,
      met: "Erledigt:", unmet: "Nicht erledigt:", unchecked: "Nicht automatisch geprüft, bitte selbst ansehen:",
      none: "Deine Vorgaben konnten diesmal nicht automatisch geprüft werden. Bitte sieh das Dokument vor dem Herunterladen durch.", missing: "Vor dem Versenden ergänzen: ", join: ", ", colon: ": " },
    en: { made: `The Word document “${content.title}” is ready.`, changed: `The Word document “${content.title}” is updated. This is version ${artifact.version}.`,
      met: "Done:", unmet: "Not done:", unchecked: "Not checked automatically, please review:",
      none: "Your requirements could not be checked automatically this time. Please review the document before downloading.", missing: "Fill in before sending: ", join: ", ", colon: ": " },
  }[language];
  const list = (title: string, items: typeof requirements) => items.length
    ? `${title}\n${items.map(item => `- ${item.text}${item.note ? words.colon + item.note : ""}`).join("\n")}` : "";
  return [artifact.version > 1 ? words.changed : words.made, list(words.unmet, unmet), list(words.met, met), list(words.unchecked, unchecked),
    requirements.length ? "" : words.none, missing.length ? words.missing + missing.join(words.join) : ""].filter(Boolean).join("\n\n");
}

function foundAnswer(snapshot: WordSnapshot, language: Language) {
  return { zh: `这是当前的 Word 文档“${snapshot.content.title}”（第 ${snapshot.artifact.version} 版），点下面的按钮即可下载。`,
    de: `Hier ist das aktuelle Word-Dokument „${snapshot.content.title}“ (Version ${snapshot.artifact.version}). Du kannst es unten herunterladen.`,
    en: `Here is the current Word document “${snapshot.content.title}” (version ${snapshot.artifact.version}). Use the button below to download it.` }[language];
}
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
  supabase: Supabase; userId: string; question: string; intent: WordIntent | null; conversationId: string; continued: boolean;
  requestMessageId: string; access: boolean; original?: string; now: Date; currentDate: string; startedAt: number; signal?: AbortSignal;
}): Promise<WordReply | null> {
  const { supabase, userId, question, intent, access } = input;
  const language = spreadsheetLanguage(question);
  const local = (answer: string, snapshot?: WordSnapshot): WordReply => ({ answer, snapshot, model: "aiask-registry", usage: noUsage, sourceDocuments: [] });
  if (intent === "capability") return local(capability[language]);

  let messages: Array<{ role: string; content: string; metadata: Record<string, unknown> | null }> = [];
  if (input.continued) {
    const { data, error } = await supabase.from("ai_conversation_messages").select("role,content,metadata,created_at")
      .eq("user_id", userId).eq("conversation_id", input.conversationId).eq("status", "completed")
      .order("created_at", { ascending: false }).limit(16);
    if (error) throw error;
    messages = (data ?? []) as typeof messages;
  }
  const wordAt = messages.findIndex(message => message.role === "assistant" && isWordSnapshot(message.metadata?.wordDocument));
  const candidate = wordAt < 0 ? undefined : messages[wordAt].metadata?.wordDocument;
  const previous = isWordSnapshot(candidate) && candidate.artifact.ownerId === userId ? candidate : undefined;
  if (!intent && (!previous || messages.slice(0, wordAt).some(message => message.metadata?.spreadsheetPreview))) return null;
  if (intent === "retrieve" || (previous && requestsCurrentFile(question)))
    return previous ? local(foundAnswer(previous, language), previous) : local(notFound[language]);
  if (previous?.sourceDocumentIds.length && !access)
    throw new WordRequestError(403, "access_required", "Enable AI Data Access in Settings to change a document made from a private file.");

  const sources: Array<{ id: string; title: string }> = [];
  let evidence = "";
  if (input.original) {
    const { data: row, error } = await supabase.from("documents").select("id,title").eq("user_id", userId).eq("id", input.original).maybeSingle();
    if (error || !row) throw new WordRequestError(404, "document_not_found", "This private file is unavailable. Select it again.");
    const { parts } = await readPrivateSource(supabase, userId, input.original, question);
    evidence = parts.every(part => part.text && !part.jpeg) ? parts.map(part => part.text).join("\n\n")
      : (await analyzeParts(parts, "Copy out the visible text of this original that is needed for the request below, word for word and in its original language, including names, addresses, reference numbers, dates and amounts. Mark unreadable text as unreadable. Do not carry out the request itself. Request: " + question.slice(0, 1200), undefined, [], true)).answer;
    sources.push({ id: row.id, title: typeof row.title === "string" && row.title ? row.title : "Selected document" });
  } else if (input.continued && access) {
    const restored = await loadPersistentDocumentContext(supabase, userId, input.conversationId, question, { includeRecent: true });
    if (restored.documents.length) {
      evidence = trustedDocumentContextText(restored.documents);
      sources.push(...restored.documents.map(({ id, title }) => ({ id, title })));
    }
  }

  // Answers based on private records are reused only while AI Data Access is on.
  const conversation = messages.filter(message => typeof message.content === "string" && message.content.trim() && !isWordSnapshot(message.metadata?.wordDocument) &&
    (access || message.role === "user" || message.metadata?.generalChat === true)).slice(0, 8)
    .map((message, index) => ({ role: message.role === "user" ? "user" as const : "assistant" as const, content: message.content.slice(0, index < 2 ? 8000 : 1500) })).reverse();
  // The route may run for 90 seconds and the browser waits 82.
  const deadline = input.startedAt + 74_000;
  if (deadline - Date.now() < 12_000) throw new AIProviderError("The request took too long.", 504);
  const result = await writeWordDocument(question, { previous: previous?.content, conversation, evidence, currentDate: input.currentDate },
    { explicit: intent === "write", deadline, signal: input.signal });
  if (!result) return null;

  const createdAt = input.now.toISOString();
  const parent = result.action === "revise" ? previous?.artifact : undefined;
  const version = (parent?.version ?? 0) + 1;
  const snapshot: WordSnapshot = {
    version: 1, content: result.content, requirements: result.requirements,
    fileName: generatedFileDownloadName({ title: result.content.title, version, kind: "docx" }),
    sourceDocumentIds: [...new Set([...(parent ? previous?.sourceDocumentIds ?? [] : []), ...sources.map(source => source.id)])].slice(0, 8),
    artifact: { id: crypto.randomUUID(), ownerId: userId, conversationId: input.conversationId, requestMessageId: input.requestMessageId,
      version, ...(parent ? { parentArtifactId: parent.id } : {}), createdAt },
  };
  const bytes = await generateWordFile(snapshot.content, createdAt);
  await validateWordBytes(snapshot.content, bytes);
  if (!isWordSnapshot(snapshot)) throw new Error("The Word document could not be validated.");
  return { answer: wordAnswer(snapshot, language), model: result.model, usage: result.usage, snapshot, bytes, sourceDocuments: sources };
}
