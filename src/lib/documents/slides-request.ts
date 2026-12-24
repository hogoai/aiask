import "server-only";
import type { createClient } from "../supabase/server";
import type { ModelUsage } from "../ai/contracts";
import { AIProviderError } from "../ai/openai";
import { spreadsheetLanguage } from "./conversation-context";
import { loadPersistentDocumentContext, trustedDocumentContextText } from "./persistent-context";
import { originalsText } from "./originals";
import { asksToCorrect, looksLikeExercise, notSolved, solveExercise } from "./exercise-solution";
import { generatedFileDownloadName } from "./generated-file-types";
import { generateSlidesFile, validateSlidesBytes } from "./slides-file";
import { addUsage, writeSlides } from "./slides-generation";
import { deckPlaceholders, deckPlainText, isSlideSnapshot, type SlideSnapshot } from "./slides-contracts";
import { WordRequestError, checkedAnswer } from "./word-request";
import { isWordSnapshot, requestsCurrentFile, wordPlainText, type WordIntent } from "./word-contracts";
import { classifyAnalysisIntent, mentionsChart } from "../analysis/analysis-contracts";
import { chartsForFile } from "../analysis/analysis-request";
import { emailPlainText, isEmailSnapshot } from "../email/email-contracts";

type Supabase = Awaited<ReturnType<typeof createClient>>;
const noUsage: ModelUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

export type SlidesReply = {
  answer: string; model: string; usage: ModelUsage;
  /** The presentation shown with the answer. */
  snapshot?: SlideSnapshot;
  /** Present only for a new version that still has to be saved. */
  bytes?: Uint8Array;
  sourceDocuments: Array<{ id: string; title: string }>;
};

const capability = {
  zh: "可以。告诉我主题、给谁看、语言和大概页数，并在要求里写上“PPT”，例如：“做一份 8 页的德语 PPT，向客户介绍我们的服务，蓝色，附演讲备注”。\n\n生成后可以逐页预览和下载，也可以在同一个对话里继续修改，例如“第 3 页改成表格”。文件会自动保存到 Files 的 Created by AIASK。\n\n有五种风格：现代、活泼、深色、优雅和像素游戏风，例如“用像素风格”。支持图标卡片、流程图（可以有判断分支）、时间线、左右对比、要点、两栏、表格和大数字，柱状图、条形图、折线图、饼图、环形图、堆叠柱状图和组合图（下载后可以改数据），玫瑰图（由图形组成，改数据要在这里重新生成），六种颜色，以及演讲备注。图表需要数据：在 Files 里选中一份 Excel，或者把数据写进要求。\n\n暂不支持图片、徽标、动画和公司模板。",
  de: "Ja. Nenne Thema, Publikum, Sprache und ungefähre Folienzahl und erwähne „PowerPoint“, zum Beispiel: „Erstelle eine PowerPoint-Präsentation mit 8 Folien, die Kunden unsere Leistungen vorstellt, in Blau und mit Sprechernotizen.“\n\nDu kannst die Folien ansehen, herunterladen und im selben Gespräch weiter ändern, etwa „Mach aus Folie 3 eine Tabelle“. Die Datei wird automatisch in Files unter Created by AIASK gespeichert.\n\nEs gibt fünf Stile: modern, verspielt, dunkel, elegant und Pixel-Optik. Möglich sind Karten mit Symbolen, Ablauf- und Flussdiagramme, Zeitleisten, Vergleiche, Listen, zwei Spalten, Tabellen, große Kennzahlen, bearbeitbare Säulen-, Balken-, Linien-, Kreis-, Ring-, Stapel- und Kombidiagramme sowie Rosendiagramme aus deinen Daten, sechs Farben und Sprechernotizen. Bilder, Logos, Animationen und Firmenvorlagen gibt es noch nicht.",
  en: "Yes. Tell me the topic, audience, language and rough number of slides, and mention PowerPoint, for example: “Create an 8-slide PowerPoint that introduces our services to customers, in blue, with speaker notes.”\n\nYou can preview and download the slides, and keep changing them in the same conversation, such as “turn slide 3 into a table”. The file is saved automatically in Files under Created by AIASK.\n\nThere are five looks: modern, playful, dark, elegant and pixel. Cards with icons, processes and flow charts, timelines, comparisons, lists, two columns, tables, large key figures, editable column, bar, line, pie, doughnut, stacked and combination charts and rose charts from your data, six colours and speaker notes are supported. Images, logos, animations and company templates are not available yet.",
};
const notFound = {
  zh: "这个对话里还没有 PowerPoint。以前生成的文件在 Files 的 Created by AIASK 里，可以预览、下载，也可以点 Continue in chat 继续修改。",
  de: "In diesem Gespräch gibt es noch keine PowerPoint-Präsentation. Frühere Dateien findest du in Files unter Created by AIASK. Mit Continue in chat kannst du sie weiter ändern.",
  en: "There is no PowerPoint in this conversation yet. Earlier files are in Files under Created by AIASK. Use Continue in chat there to keep changing one.",
};

/**
 * Handle one message about a presentation. Without an explicit intent, the
 * message is considered only when the newest file in this conversation is a
 * presentation, and null means that it is ordinary chat.
 */
export async function answerSlidesRequest(input: {
  supabase: Supabase; userId: string; question: string; intent: WordIntent | null; conversationId: string; continued: boolean;
  requestMessageId: string; access: boolean; originals?: readonly string[]; now: Date; currentDate: string; startedAt: number; signal?: AbortSignal;
}): Promise<SlidesReply | null> {
  const { supabase, userId, question, intent, access } = input;
  const language = spreadsheetLanguage(question);
  const local = (answer: string, snapshot?: SlideSnapshot): SlidesReply => ({ answer, snapshot, model: "aiask-registry", usage: noUsage, sourceDocuments: [] });
  if (intent === "capability") return local(capability[language]);

  let messages: Array<{ role: string; content: string; metadata: Record<string, unknown> | null }> = [];
  if (input.continued) {
    const { data, error } = await supabase.from("ai_conversation_messages").select("role,content,metadata,created_at")
      .eq("user_id", userId).eq("conversation_id", input.conversationId).eq("status", "completed")
      .order("created_at", { ascending: false }).limit(16);
    if (error) throw error;
    messages = (data ?? []) as typeof messages;
  }
  const newest = messages.find(message => message.metadata?.dataAnalysis || message.metadata?.slideDeck || message.metadata?.emailDraft || message.metadata?.wordDocument || message.metadata?.spreadsheetPreview);
  if (!intent && !newest?.metadata?.slideDeck) return null;
  const candidate = messages.map(message => message.metadata?.slideDeck).find(isSlideSnapshot);
  const previous = candidate?.artifact.ownerId === userId ? candidate : undefined;
  if (!intent && !previous) return null;
  if (intent === "retrieve" || (previous && requestsCurrentFile(question))) {
    if (!previous) return local(notFound[language]);
    const { title } = previous.content;
    const { version } = previous.artifact;
    return local({ zh: `这是当前的 PowerPoint“${title}”（第 ${version} 版），点下面的按钮即可下载。`,
      de: `Hier ist die aktuelle PowerPoint-Präsentation „${title}“ (Version ${version}). Du kannst sie unten herunterladen.`,
      en: `Here is the current PowerPoint “${title}” (version ${version}). Use the button below to download it.` }[language], previous);
  }
  if (previous?.sourceDocumentIds.length && !access)
    throw new WordRequestError(403, "access_required", "Enable AI Data Access in Settings to change a presentation made from a private file.");

  const sources: Array<{ id: string; title: string }> = [];
  let evidence = "";
  if (input.originals?.length) {
    const read = await originalsText(supabase, userId, input.originals, question);
    evidence = read.evidence;
    sources.push(...read.sources);
  } else if (input.continued && access) {
    const restored = await loadPersistentDocumentContext(supabase, userId, input.conversationId, question, { includeRecent: true });
    if (restored.documents.length) {
      evidence = trustedDocumentContextText(restored.documents);
      sources.push(...restored.documents.map(({ id, title }) => ({ id, title })));
    }
  }

  // Answers based on private records are reused only while AI Data Access is on.
  const conversation = messages.filter(message => typeof message.content === "string" && message.content.trim() && !message.metadata?.slideDeck &&
    (access || message.role === "user" || message.metadata?.generalChat === true)).slice(0, 8)
    .map((message, index) => {
      // A report or an email written here can be turned into slides.
      const { wordDocument, emailDraft } = message.metadata ?? {};
      const text = isWordSnapshot(wordDocument) ? wordPlainText(wordDocument.content) : isEmailSnapshot(emailDraft) ? emailPlainText(emailDraft.content) : message.content;
      return { role: message.role === "user" ? "user" as const : "assistant" as const, content: text.slice(0, index < 2 ? 12_000 : 1500) };
    }).reverse();
  // The route may run for 90 seconds and the browser waits 82.
  const deadline = input.startedAt + 74_000;
  if (deadline - Date.now() < 12_000) throw new AIProviderError("The request took too long.", 504);
  const wanted = mentionsChart(question) || classifyAnalysisIntent(question) !== null;
  const analysis = await chartsForFile({ ...input, access }, messages, wanted, { deck: previous?.content });
  // A new version is solved again only if the message itself is about the calculation.
  const material = previous ? `${deckPlainText(previous.content)}\n\n${evidence}` : [evidence, ...conversation.filter(message => message.role === "user").map(message => message.content)].join("\n\n");
  const solved = !analysis && (intent || asksToCorrect(question)) && looksLikeExercise(question, previous ? "" : material) ? await solveExercise({ request: question, material, deadline, signal: input.signal }) : null;
  const result = await writeSlides(question, { previous: previous?.content, conversation, evidence, solution: solved?.solution, currentDate: input.currentDate,
    ...(analysis ? { charts: analysis.charts, chartsRequired: analysis.fresh || (!previous && Boolean(newest?.metadata?.dataAnalysis)) } : {}) },
    { explicit: intent === "write", deadline, signal: input.signal });
  if (!result) return null;
  if (solved) {
    result.usage = addUsage(result.usage, solved.usage);
    // Results that were calculated for this request are not facts that change over time.
    if (solved.solution) result.verify = [];
    else result.requirements = [...result.requirements.slice(0, 9), notSolved(language)];
  }

  if (analysis) for (const source of analysis.sources) if (!sources.some(item => item.id === source.id)) sources.push(source);
  const usage = analysis ? addUsage(result.usage, analysis.usage) : result.usage;
  const revised = result.action === "revise" ? previous : undefined;
  const createdAt = input.now.toISOString();
  const version = (revised?.artifact.version ?? 0) + 1;
  const snapshot: SlideSnapshot = {
    version: 1, content: result.content, requirements: result.requirements, fileName: generatedFileDownloadName({ title: result.content.title, version, kind: "pptx" }),
    sourceDocumentIds: [...new Set([...(revised?.sourceDocumentIds ?? []), ...sources.map(source => source.id), ...(analysis?.sourceDocumentIds ?? [])])].slice(0, 8),
    artifact: { id: crypto.randomUUID(), ownerId: userId, conversationId: input.conversationId, requestMessageId: input.requestMessageId,
      version, ...(revised ? { parentArtifactId: revised.artifact.id } : {}), createdAt },
  };
  if (!isSlideSnapshot(snapshot)) throw new Error("The presentation could not be validated.");
  const bytes = await generateSlidesFile(snapshot.content, createdAt);
  await validateSlidesBytes(snapshot.content, bytes);
  const checked = checkedAnswer({ name: { zh: "PowerPoint", de: "Die PowerPoint-Präsentation", en: "PowerPoint" }, title: snapshot.content.title, version,
    requirements: snapshot.requirements, missing: deckPlaceholders(snapshot.content) }, language, result);
  // What the calculation left out belongs to the charts really shown.
  const notes = snapshot.content.slides.some(slide => slide.layout === "chart") && analysis?.fresh ? analysis.notes : [];
  const verify = result.verify.length ? `\n\n${{ zh: "这些内容来自 AI 的常识，可能已经变化，使用前请核对：", de: "Diese Angaben stammen aus dem Allgemeinwissen der KI und können sich geändert haben. Bitte vor dem Vortrag prüfen:", en: "These facts come from the AI's general knowledge and may have changed. Please check them before you use them:" }[language]}\n${result.verify.map(item => `- ${item.replace(/[*`~]/g, "")}`).join("\n")}` : "";
  const answer = checked + verify + (notes.length ? `\n\n${{ zh: "数据说明：", de: "Zu den Daten:", en: "About the data:" }[language]}\n${notes.map(note => `- ${note.replace(/[*`~]/g, "")}`).join("\n")}` : "");
  return { answer, model: result.model, usage, snapshot, bytes, sourceDocuments: sources };
}
