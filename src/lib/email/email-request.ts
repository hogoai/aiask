import "server-only";
import type { createClient } from "../supabase/server";
import type { ModelUsage } from "../ai/contracts";
import { AIProviderError } from "../ai/openai";
import { spreadsheetLanguage } from "../documents/conversation-context";
import { loadPersistentDocumentContext, trustedDocumentContextText } from "../documents/persistent-context";
import { originalsText } from "../documents/originals";
import { isWordSnapshot, wordFormat, wordPlainText } from "../documents/word-contracts";
import { deckPlainText, isSlideSnapshot } from "../documents/slides-contracts";
import { GENERATED_FILE_LABELS, type GeneratedFileKind } from "../documents/generated-file-types";
import { isSpreadsheetExportSnapshot } from "../documents/spreadsheet-contracts";
import { WordRequestError } from "../documents/word-request";
import { attachedKinds, isEmailSnapshot, sendsFile, textPlaceholders, type EmailIntent, type EmailSnapshot } from "./email-contracts";
import { writeEmail, type EmailResult } from "./email-generation";
import { isLetterSnapshot, letterText } from "../letters/letter-contracts";
import { correctTerms, letterTerms } from "../letters/legal-terms";
import { decidingWords, decisionGuard } from "../letters/letter-decisions";
import { letterGrounds } from "../letters/letter-facts";
import { draftTranslation } from "../letters/letter-request";
import { addUsage } from "../documents/slides-generation";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Language = "en" | "zh" | "de";
export type EmailReply = {
  answer: string; model: string; usage: ModelUsage; snapshot?: EmailSnapshot; sourceDocuments: Array<{ id: string; title: string }>;
};

const capability: Record<Language, string> = {
  zh: "可以起草邮件，由你自己发送。例如：“写一封英文邮件给媒体部门，申请在报道中使用新车图片，语气正式”。\n\n我会给出收件人、主题和正文，你可以直接修改，也可以选择 AIASK 生成的 Word、PDF、PPT 或 Excel 作为附件，然后打开 GMX、WEB.DE、Outlook、Gmail 或你的邮件软件，检查后点发送。AIASK 不会代你发送；有些邮箱需要你自己把已下载的附件加进去。",
  de: "Ich kann E-Mails entwerfen, du verschickst sie selbst. Zum Beispiel: „Schreib eine förmliche E-Mail an die Pressestelle und bitte um Fotos für einen Bericht.“\n\nDu bekommst Empfänger, Betreff und Text, kannst alles ändern, von AIASK erstellte Dateien (Word, PDF, PowerPoint, Excel) als Anhang wählen und GMX, WEB.DE, Outlook, Gmail oder dein Mailprogramm öffnen. AIASK verschickt nichts. Bei manchen Postfächern fügst du die heruntergeladenen Anhänge dort selbst ein.",
  en: "I can draft emails, and you send them yourself. For example: “Write a formal email to the press office asking to use photos of the new car in our report.”\n\nYou get the recipient, subject and text, can change everything, choose Word, PDF, PowerPoint or Excel files made by AIASK as attachments, and open GMX, WEB.DE, Outlook, Gmail or your mail app. AIASK does not send anything. In some mailboxes you add the downloaded attachments yourself.",
};

const ATTACHING = /附件|附上|附带|\battach|\banhang|\banhäng|\bhäng\w*\b.{0,40}\ban\b|\bbeifüg|\banbei\b/iu;

type Message = { id: string; role: string; content: string; metadata: Record<string, unknown> | null };
type MadeFile = { id: string; kind: GeneratedFileKind; title: string };

/** The files this message asks for, out of those made in this conversation. Newest first in, newest of each kind out. */
function filesToAttach(question: string, messages: Message[], userId: string): MadeFile[] {
  const kinds = attachedKinds(question);
  if (!kinds.length) return [];
  const made = messages.flatMap((message): MadeFile[] => {
    const { wordDocument: word, slideDeck: slides, spreadsheetExport: sheet } = message.metadata ?? {};
    if (isSlideSnapshot(slides) && slides.artifact.ownerId === userId) return [{ id: slides.artifact.id, kind: "pptx", title: slides.content.title }];
    if (isWordSnapshot(word) && word.artifact.ownerId === userId) return [{ id: word.artifact.id, kind: wordFormat(word), title: word.content.title }];
    if (isSpreadsheetExportSnapshot(sheet) && (!sheet.artifact || sheet.artifact.ownerId === userId)) return [{ id: sheet.artifact?.id ?? message.id, kind: "xlsx", title: sheet.fileName.replace(/\.xlsx$/i, "") }];
    return [];
  });
  return kinds.flatMap(kind => made.find(file => kind === "any" || file.kind === kind) ?? []);
}

export function emailAnswer(snapshot: EmailSnapshot, language: Language, { unmet, removed, unconfirmed }: Pick<EmailResult, "unmet" | "removed" | "unconfirmed">, attaching = false, files: MadeFile[] = []) {
  const { subject, body } = snapshot.content;
  const { version } = snapshot.draft;
  const words = {
    zh: { made: `邮件草稿“${subject}”已写好，还没有发送。`, changed: `邮件草稿“${subject}”已更新（第 ${version} 版），还没有发送。`, unmet: "没有完成：", colon: "：",
      none: "这次没能自动核对你的要求，请发送前自己检查一遍。", missing: "发送前请补上：", join: "、",
      removed: "以下内容你没有提到，所以没有写进邮件。如果属实并且需要，告诉我再加上：", unconfirmed: "邮件里有你没有提到的内容，请确认是否属实：" },
    de: { made: `Der E-Mail-Entwurf „${subject}“ ist fertig. Er wurde noch nicht verschickt.`, changed: `Der E-Mail-Entwurf „${subject}“ ist aktualisiert (Version ${version}). Er wurde noch nicht verschickt.`, unmet: "Nicht erledigt:", colon: ": ",
      none: "Deine Vorgaben konnten diesmal nicht automatisch geprüft werden. Bitte lies den Entwurf vor dem Versenden durch.", missing: "Vor dem Versenden ergänzen: ", join: ", ",
      removed: "Das hattest du nicht erwähnt, deshalb steht es nicht in der E-Mail. Wenn es stimmt und hinein soll, sag Bescheid:", unconfirmed: "Das steht in der E-Mail, obwohl du es nicht erwähnt hast. Bitte prüfe, ob es stimmt:" },
    en: { made: `The email draft “${subject}” is ready. It has not been sent.`, changed: `The email draft “${subject}” is updated (version ${version}). It has not been sent.`, unmet: "Not done:", colon: ": ",
      none: "Your requirements could not be checked automatically this time. Please read the draft before sending.", missing: "Fill in before sending: ", join: ", ",
      removed: "You did not mention the following, so it is not in the email. If it is true and you want it in, tell me:", unconfirmed: "The email says the following, which you did not mention. Please check that it is true:" },
  }[language];
  const list = (title: string, items: string[]) => items.length ? `${title}\n${items.map(item => `- ${item}`).join("\n")}` : "";
  const missing = textPlaceholders(subject + "\n" + body);
  const names = files.map(file => ({ zh: `“${file.title}”（${GENERATED_FILE_LABELS[file.kind]}）`, de: `„${file.title}“ (${GENERATED_FILE_LABELS[file.kind]})`, en: `“${file.title}” (${GENERATED_FILE_LABELS[file.kind]})` }[language])).join(words.join);
  const attach = files.length ? { zh: `附件：已在下面的卡片里选好${names}，发送前请确认是这个文件。`, de: `Anhang: ${names} ist unten in der Karte ausgewählt. Bitte prüfe vor dem Versenden, ob es die richtige Datei ist.`, en: `Attachment: ${names} is selected on the card below. Check that it is the right file before sending.` }[language] : attaching ? { zh: "附件：请在下面的邮件卡片里点“Attach a file”，选择要附上的文件。", de: "Anhang: Wähle die Datei unten in der Karte über „Attach a file“ aus.", en: "Attachment: choose the file with “Attach a file” on the card below." }[language] : "";
  return [version > 1 ? words.changed : words.made, unmet ? list(words.unmet, unmet.map(item => item.text + (item.note ? words.colon + item.note : ""))) : words.none,
    list(words.unconfirmed, unconfirmed), list(words.removed, removed), missing.length ? words.missing + missing.join(words.join) : "", attach].filter(Boolean).join("\n\n");
}

/**
 * Handle one message about an email. Without an explicit intent, the message is
 * considered only when the newest result in this conversation is an email draft,
 * and null means that it is ordinary chat.
 */
export async function answerEmailRequest(input: {
  supabase: Supabase; userId: string; question: string; intent: EmailIntent | null; conversationId: string; continued: boolean;
  requestMessageId: string; access: boolean; originals?: readonly string[]; now: Date; currentDate: string; startedAt: number; signal?: AbortSignal;
  /** The letter that is answered. Without it, an earlier draft may be continued. */
  letterId?: string;
}): Promise<EmailReply | null> {
  const { supabase, userId, question, intent, access } = input;
  const language = spreadsheetLanguage(question);
  if (intent === "capability") return { answer: capability[language], model: "aiask-registry", usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, sourceDocuments: [] };

  let messages: Message[] = [];
  if (input.continued) {
    const { data, error } = await supabase.from("ai_conversation_messages").select("id,role,content,metadata,created_at")
      .eq("user_id", userId).eq("conversation_id", input.conversationId).eq("status", "completed")
      .order("created_at", { ascending: false }).limit(input.letterId ? 80 : 16);
    if (error) throw error;
    messages = (data ?? []) as typeof messages;
  }
  const newest = messages.find(message => message.metadata?.dataAnalysis || message.metadata?.emailDraft || message.metadata?.wordDocument || message.metadata?.slideDeck || message.metadata?.spreadsheetPreview);
  if (!intent && !newest?.metadata?.emailDraft) return null;
  const candidate = messages.map(message => message.metadata?.emailDraft).find(isEmailSnapshot);
  const previous = candidate?.draft.ownerId === userId && !input.letterId ? candidate : undefined;
  const letters = access ? messages.map(message => message.metadata?.letter).filter(isLetterSnapshot) : [];
  // An answer belongs to the letter whose card was used, even if a newer letter follows in the conversation.
  const letter = input.letterId ? letters.find(item => item.id === input.letterId) : letters.find(item => previous?.sourceDocumentIds.includes(item.documentId));
  if (input.letterId && !access) throw new WordRequestError(403, "access_required", "Enable AI Data Access in Settings to change an email made from a private file.");
  if (input.letterId && !letter) throw new WordRequestError(404, "letter_unavailable", "This private file is unavailable. Select it again.");
  if (!intent && !previous) return null;
  if (previous?.sourceDocumentIds.length && !access)
    throw new WordRequestError(403, "access_required", "Enable AI Data Access in Settings to change an email made from a private file.");

  const sources: Array<{ id: string; title: string }> = [];
  let evidence = "";
  if (input.originals?.length) {
    const read = await originalsText(supabase, userId, input.originals, question);
    evidence = read.evidence;
    sources.push(...read.sources);
  } else if (input.continued && access && !input.letterId) {
    const restored = await loadPersistentDocumentContext(supabase, userId, input.conversationId, question, { includeRecent: true });
    if (restored.documents.length) {
      evidence = trustedDocumentContextText(restored.documents);
      sources.push(...restored.documents.map(({ id, title }) => ({ id, title })));
    }
  }
  if (letter) {
    evidence = [letterText(letter), evidence].filter(Boolean).join("\n\n");
    if (!sources.some(source => source.id === letter.documentId)) sources.push({ id: letter.documentId, title: letter.documentTitle });
  }

  // Answers based on private records are reused only while AI Data Access is on.
  const conversation = messages.filter(message => typeof message.content === "string" && message.content.trim() && !message.metadata?.emailDraft &&
    // What was said about another letter does not belong in this answer.
    (!input.letterId || message.role === "user") && (access || message.role === "user" || message.metadata?.generalChat === true)).slice(0, 8)
    .map((message, index) => {
      // A letter written here can be turned into an email.
      const word = message.metadata?.wordDocument;
      const slides = message.metadata?.slideDeck;
      const text = isWordSnapshot(word) ? wordPlainText(word.content) : isSlideSnapshot(slides) ? deckPlainText(slides.content) : message.content;
      return { role: message.role === "user" ? "user" as const : "assistant" as const, content: text.slice(0, index < 2 ? 8000 : 1500) };
    }).reverse();
  // The route may run for 90 seconds and the browser waits 82.
  const deadline = input.startedAt + 74_000;
  if (deadline - Date.now() < 12_000) throw new AIProviderError("The request took too long.", 504);
  const files = filesToAttach(question, messages, userId);
  const result = await writeEmail(question, { previous: previous?.content, conversation, evidence, attachments: files.map(file => `${file.title}.${file.kind}`), currentDate: input.currentDate,
    ...(input.letterId && letter ? { grounds: letterGrounds(letter, letters, [...messages.filter(message => message.role === "user").map(message => message.content), question]) } : {}) },
    { explicit: intent === "write", deadline, signal: input.signal });
  if (!result) return null;
  if (letter) {
    // Only the user objects, agrees or promises. What the request does not name is taken out.
    const guard = decisionGuard(decidingWords(question, messages.filter(message => message.role === "user").map(message => message.content)), previous ? `${previous.content.subject}\n${previous.content.body}` : "", language);
    const subject = guard.clean(result.content.subject), body = guard.clean(result.content.body);
    if (guard.removed().length) {
      if (body) { result.content = { ...result.content, subject: subject || result.content.subject, body }; result.removed = [...guard.removed(), ...result.removed]; }
      else result.unconfirmed = [...guard.removed(), ...result.unconfirmed];
    }
  }
  if (input.letterId && letter) {
    const terms = letterTerms(letter);
    result.content = { ...result.content, subject: correctTerms(result.content.subject, terms), body: correctTerms(result.content.body, terms) };
  }

  const revised = result.action === "revise" ? previous : undefined;
  const newFileIds = files.map(file => file.id);
  const fileIds = [...new Set([...(revised?.draft.fileIds ?? []), ...newFileIds])].slice(-10);
  const snapshot: EmailSnapshot = {
    version: 1, content: result.content, sourceDocumentIds: [...new Set([...(revised?.sourceDocumentIds ?? []), ...sources.map(source => source.id)])].slice(0, 8),
    draft: { id: crypto.randomUUID(), ownerId: userId, conversationId: input.conversationId, requestMessageId: input.requestMessageId,
      version: (revised?.draft.version ?? 0) + 1, createdAt: input.now.toISOString(),
      ...(fileIds.length ? { fileIds } : {}), ...(newFileIds.length ? { newFileIds } : {}) },
  };
  // Nobody should send a letter they cannot read.
  const translation = letter
    ? await draftTranslation(`${snapshot.content.subject}\n\n${snapshot.content.body}`, snapshot.content.language, language, { deadline: input.startedAt + 78_000, signal: input.signal }) : null;
  return { answer: [emailAnswer(snapshot, language, result, ATTACHING.test(question) || sendsFile(question), files), translation?.text].filter(Boolean).join("\n\n"),
    model: result.model, usage: translation?.usage ? addUsage(result.usage, translation.usage) : result.usage, snapshot, sourceDocuments: sources };
}
