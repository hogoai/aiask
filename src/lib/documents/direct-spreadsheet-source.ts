import "server-only";
import type { createClient } from "../supabase/server";
import type { AIASKContext } from "../ai/contracts";
import { analyzeDocument } from "./vision";
import { DocumentError } from "./visual-source";
import { documentFieldsMissing, mergeDocumentEvidence, type PersistedDocumentAnalysis } from "./conversation-context";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Analyzer = typeof analyzeDocument;

/** Prepare evidence from the selected private original without requiring an earlier chat analysis. */
export async function prepareDirectSpreadsheetSource(
  supabase: Supabase,
  owner: string,
  documentId: string,
  question: string,
  context?: AIASKContext,
  prior?: PersistedDocumentAnalysis,
  options: { now?: Date; analyze?: Analyzer } = {},
) {
  if (prior?.id === documentId) {
    const missingFields = documentFieldsMissing(question, prior);
    if (!missingFields.length) return { document: prior, reanalyzed: false as const };

    const { data: source, error } = await supabase.from("documents").select("id,user_id,title,file_name")
      .eq("user_id", owner).eq("id", documentId).maybeSingle();
    if (error) throw error;
    if (!source || source.user_id !== owner || source.id !== documentId)
      throw new DocumentError(404, "The selected private document is no longer available to this account. Reopen it from Files.");

    const analysis = await (options.analyze ?? analyzeDocument)(supabase, owner, documentId, extractionQuestion(missingFields), context, [], false, true);
    if (!analysis.result) throw new DocumentError(502, "The selected document could not be converted into verified spreadsheet fields.");
    const fresh = documentFromAnalysis(documentId, source.title, source.file_name, analysis.result, options.now ?? new Date(), prior.reanalysisAttempts);
    return { document: mergeDocumentEvidence(prior, fresh, missingFields), reanalyzed: true as const,
      model: analysis.model, usage: analysis.usage };
  }

  const { data: source, error } = await supabase.from("documents").select("id,user_id,title,file_name")
    .eq("user_id", owner).eq("id", documentId).maybeSingle();
  if (error) throw error;
  if (!source || source.user_id !== owner || source.id !== documentId)
    throw new DocumentError(404, "The selected private document is no longer available to this account. Reopen it from Files.");
  const analysis = await (options.analyze ?? analyzeDocument)(supabase, owner, documentId, extractionQuestion([]), context, [], false, true);
  if (!analysis.result) throw new DocumentError(502, "The selected document could not be converted into verified spreadsheet fields.");
  return { document: documentFromAnalysis(documentId, source.title, source.file_name, analysis.result, options.now ?? new Date()),
    reanalyzed: true as const, model: analysis.model, usage: analysis.usage };
}

function extractionQuestion(missingFields: readonly string[]) {
  return [
    "Inspect the authorized original document for direct Excel conversion.",
    "Extract only values visibly printed in the source, preserving the original number formatting and currency.",
    "Specifically inspect document type, merchant or issuer, receipt/invoice number, date, product or line items, quantity, unit price, net amount, VAT rate, VAT amount, gross amount/total, currency, payment method and payment status.",
    missingFields.length ? `Recheck these fields against the original: ${missingFields.join(", ")}.` : "This is the initial extraction; inspect all visible financial fields.",
    "Do not calculate substitute amounts, infer missing fields, or treat an omitted field as proof it is absent. Mark genuinely absent, unreadable or uncertain fields accordingly.",
  ].join(" ");
}

function documentFromAnalysis(documentId: string, title: unknown, fileName: unknown,
  result: Awaited<ReturnType<typeof analyzeDocument>>["result"], now: Date, attempts?: Record<string, number>): PersistedDocumentAnalysis {
  if (!result) throw new DocumentError(502, "The selected document could not be converted into verified spreadsheet fields.");
  const savedTitle = typeof title === "string" && title.trim() ? title.slice(0, 180) : undefined;
  const savedFileName = typeof fileName === "string" ? fileName.slice(0, 180) : undefined;
  return { id: documentId, title: savedTitle ?? savedFileName ?? "Selected document", fileName: savedFileName,
    createdAt: now.toISOString(), exists: true, summary: result.perspective.slice(0, 1600), fields: result.fields,
    lineItems: "lineItems" in result && result.lineItems ? result.lineItems : [], risks: result.risks,
    coverage: result.perspective, evidenceStatus: "fresh-source-read", fieldStates: "fieldStates" in result ? result.fieldStates : undefined,
    fieldReferences: "fieldReferences" in result ? result.fieldReferences : undefined, reanalysisAttempts: attempts };
}
