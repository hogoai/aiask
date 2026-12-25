import "server-only";
import type { createClient } from "../supabase/server";
import type { AIASKContext, PartnerFollowUpMessage } from "../ai/contracts";
import { analyzeDocument, financialDocumentSummary } from "./vision";
import { DocumentError } from "./visual-source";
import { documentLineItemsNeedReanalysis, validateDocumentLineItems } from "./financial-consistency";
import { MAX_DOCUMENT_FIELD_REANALYSIS_ATTEMPTS, mergeDocumentEvidence, spreadsheetLanguage, type PersistedDocumentAnalysis } from "./conversation-context";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Analyzer = typeof analyzeDocument;
type Analysis = Awaited<ReturnType<Analyzer>>;

function usageTotal(first: Analysis["usage"], second: Analysis["usage"]) {
  return {
    inputTokens: first.inputTokens === null || second.inputTokens === null ? null : first.inputTokens + second.inputTokens,
    outputTokens: first.outputTokens === null || second.outputTokens === null ? null : first.outputTokens + second.outputTokens,
    totalTokens: first.totalTokens === null || second.totalTokens === null ? null : first.totalTokens + second.totalTokens,
  };
}

function documentFromResult(id: string, title: string, fileName: string | undefined, analysis: Analysis, now: Date): PersistedDocumentAnalysis {
  const result = analysis.result;
  if (!result) throw new DocumentError(502, "The original document did not return structured evidence.");
  const lineItems = "lineItems" in result && Array.isArray(result.lineItems) ? result.lineItems : [];
  return {
    id, title, ...(fileName ? { fileName } : {}), createdAt: now.toISOString(), exists: true,
    summary: result.perspective.slice(0, 1600), coverage: result.perspective,
    fields: result.fields, lineItems, risks: result.risks,
    fieldStates: "fieldStates" in result ? result.fieldStates : undefined,
    fieldReferences: "fieldReferences" in result ? result.fieldReferences : undefined,
    sourceVersion: analysis.sourceVersion,
    lineItemsState: documentLineItemsNeedReanalysis(lineItems, result.fields) ? "UNCERTAIN" : lineItems.length ? "VERIFIED" : "NOT_EXTRACTED",
    evidenceStatus: "fresh-source-read",
  };
}

const reviewNotes = {
  conflict: {
    en: "The quantity, unit price and printed amount still conflict. The saved source values were preserved for review.",
    zh: "数量、单价和原文金额仍然对不上。原文数值已保留，请对照原件核对。",
    de: "Menge, Stückpreis und gedruckter Betrag passen weiterhin nicht zusammen. Die gedruckten Werte bleiben erhalten; bitte mit dem Original vergleichen.",
  },
  line: {
    en: "A line amount conflicts with the receipt total or its quantity and unit price. The source value needs review.",
    zh: "有一行金额与总额，或与数量 × 单价对不上，请对照原件核对。",
    de: "Ein Positionsbetrag passt nicht zur Gesamtsumme oder zu Menge × Stückpreis. Bitte mit dem Original vergleichen.",
  },
  failed: {
    en: "The original was retrieved, but its high-detail arithmetic recheck did not complete. The extracted amounts remain unverified.",
    zh: "对原件金额的第二次核对没有完成，读出的金额还没有确认。",
    de: "Die zweite Prüfung der Beträge am Original wurde nicht abgeschlossen. Die gelesenen Beträge sind noch nicht bestätigt.",
  },
};

function addUnresolvedReview(document: PersistedDocumentAnalysis, note: string) {
  return { ...document, lineItemsState: "UNCERTAIN" as const, risks: [...new Set([...document.risks, note])].slice(0, 8) };
}

function analysisWithDocument(analysis: Analysis, document: PersistedDocumentAnalysis, question: string): Analysis {
  if (!analysis.result) return analysis;
  const summary = financialDocumentSummary(document.fields, document.lineItems, question);
  // The coverage text of a read starts with that read's own summary. Only its last part says which pages were read.
  const coverage = document.coverage.split("\n\n").at(-1)?.trim() ?? "";
  const perspective = summary ? [summary, /^image$/i.test(coverage) ? "" : coverage].filter(Boolean).join("\n\n") : analysis.result.perspective;
  const result = { ...analysis.result, perspective, fields: document.fields,
    lineItems: document.lineItems, risks: document.risks,
    uncertainty: document.risks } as typeof analysis.result;
  return { ...analysis, result, answer: [perspective, ...document.risks].join("\n\n") } as Analysis;
}

/**
 * Read the authorized source once, then perform at most one targeted high-detail
 * reread when quantity × unit price materially conflicts with a printed amount.
 */
export async function analyzeDocumentWithVerification(
  client: Supabase,
  owner: string,
  documentId: string,
  question: string,
  context?: AIASKContext,
  history: PartnerFollowUpMessage[] = [],
  conversation = false,
  highDetail = false,
  options: { prior?: PersistedDocumentAnalysis; title?: string; fileName?: string; now?: Date; analyze?: Analyzer } = {},
) {
  const analyze = options.analyze ?? analyzeDocument;
  const now = options.now ?? new Date();
  const language = spreadsheetLanguage(question);
  const first = await analyze(client, owner, documentId, question, context, history, conversation, highDetail);
  if (!first.result) return { analysis: first, document: options.prior, reanalyzed: false };
  const title = options.title ?? options.prior?.title ?? "Selected document";
  const fileName = options.fileName ?? options.prior?.fileName;
  const firstDocument = documentFromResult(documentId, title, fileName, first, now);
  let document = options.prior?.id === documentId
    ? mergeDocumentEvidence(options.prior, firstDocument, [])
    : firstDocument;
  const attempts = document.reanalysisAttempts?.["line items"] ?? 0;
  const candidateNeedsReview = documentLineItemsNeedReanalysis(firstDocument.lineItems, firstDocument.fields) ||
    documentLineItemsNeedReanalysis(document.lineItems, document.fields) ||
    document.lineItemsState === "UNCERTAIN";
  if (!candidateNeedsReview || attempts >= MAX_DOCUMENT_FIELD_REANALYSIS_ATTEMPTS) {
    if (candidateNeedsReview) document = addUnresolvedReview(document,
      reviewNotes.conflict[language]);
    return { analysis: analysisWithDocument(first, document, question), document, reanalyzed: false };
  }

  const conflicts = validateDocumentLineItems(document.lineItems).filter(line => line.status === "discrepancy")
    .map(line => ({ row: line.index + 1, description: document.lineItems[line.index]?.description,
      quantity: document.lineItems[line.index]?.quantity, unitPrice: document.lineItems[line.index]?.unitPrice,
      printedAmount: document.lineItems[line.index]?.amount, calculatedAmount: line.calculatedAmount }));
  const targetedQuestion = [
    "Reinspect the authorized original at high detail. Numerical self-verification found conflicting line-item evidence.",
    "Concentrate on each listed row's printed quantity, unit price and printed line amount. Check nearby adjustment, discount, deposit, return and rounding lines before deciding which field is inconsistent.",
    `Previous extracted rows for targeted review: ${JSON.stringify(conflicts.length ? conflicts.slice(0, 12) : document.lineItems.slice(0, 12))}.`,
    "Return only values visibly supported by the original. Preserve printed amounts exactly, do not calculate a replacement observed value, and mark anything still unclear as uncertain.",
    `Write the summary and every note in ${language === "zh" ? "Simplified Chinese" : language === "de" ? "German" : "English"}.`,
  ].join(" ");
  const rereadContext: AIASKContext = { ...context,
    priorDocumentEvidence: JSON.stringify({ scope: "Candidate values for targeted visual reinspection; source image remains authoritative", rows: conflicts.slice(0, 12) }) };

  try {
    const second = await analyze(client, owner, documentId, targetedQuestion, rereadContext, [], conversation, true);
    if (!second.result) throw new DocumentError(502, "The high-detail source recheck returned no structured evidence.");
    const fresh = documentFromResult(documentId, title, fileName, second, now);
    document = mergeDocumentEvidence(document, fresh, ["line items"]);
    if (documentLineItemsNeedReanalysis(document.lineItems, document.fields))
      document = addUnresolvedReview(document, reviewNotes.line[language]);
    const merged = analysisWithDocument(second, document, question);
    return { analysis: { ...merged, usage: usageTotal(first.usage, second.usage) }, document, reanalyzed: true };
  } catch (error) {
    // A changed authorization or missing private source must stop use of the old
    // copy. Transient analysis errors may leave the first source read usable,
    // but its arithmetic stays explicitly unresolved and the retry is bounded.
    if (error instanceof DocumentError && [403, 404, 409].includes(error.status)) throw error;
    const failed = mergeDocumentEvidence(document, { summary: document.summary, fields: {}, lineItems: [], risks: [],
      coverage: document.coverage, sourceVersion: document.sourceVersion }, ["line items"]);
    document = addUnresolvedReview(failed, reviewNotes.failed[language]);
    return { analysis: analysisWithDocument(first, document, question), document, reanalyzed: true };
  }
}
