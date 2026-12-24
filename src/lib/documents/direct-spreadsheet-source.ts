import "server-only";
import type { createClient } from "../supabase/server";
import type { AIASKContext } from "../ai/contracts";
import { analyzeDocument } from "./vision";
import { DocumentError } from "./visual-source";
import { documentFieldsMissing, mergeDocumentEvidence, type PersistedDocumentAnalysis } from "./conversation-context";
import { documentLineItemsNeedReanalysis } from "./financial-consistency";
import { analyzeDocumentWithVerification } from "./document-verification";
import { buildInvoiceExport } from "./invoice-export";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Analyzer = typeof analyzeDocument;
/** A second read only starts while the request still has time for it. */
const SECOND_READ_WITHIN_MS = 25_000;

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
    const arithmeticConflict = documentLineItemsNeedReanalysis(prior.lineItems);
    if (!missingFields.length && !arithmeticConflict) return { document: prior, reanalyzed: false as const };

    const { data: source, error } = await supabase.from("documents").select("id,user_id,title,file_name")
      .eq("user_id", owner).eq("id", documentId).maybeSingle();
    if (error) throw error;
    if (!source || source.user_id !== owner || source.id !== documentId)
      throw new DocumentError(404, "The selected private document is no longer available to this account. Reopen it from Files.");

    const checked = await analyzeDocumentWithVerification(supabase, owner, documentId, extractionQuestion(missingFields), context, [], false, true,
      { prior, title: source.title, fileName: source.file_name, now: options.now, analyze: options.analyze ?? analyzeDocument });
    if (!checked.document) throw new DocumentError(502, "The selected document could not be converted into verified spreadsheet fields.");
    const document = missingFields.length ? mergeDocumentEvidence(checked.document, {
      summary: checked.document.summary, fields: checked.document.fields, lineItems: checked.document.lineItems,
      risks: checked.document.risks, coverage: checked.document.coverage, fieldStates: checked.document.fieldStates,
      fieldReferences: checked.document.fieldReferences, sourceVersion: checked.document.sourceVersion,
    }, missingFields) : checked.document;
    return { document, reanalyzed: checked.reanalyzed, model: checked.analysis.model, usage: checked.analysis.usage };
  }

  const { data: source, error } = await supabase.from("documents").select("id,user_id,title,file_name")
    .eq("user_id", owner).eq("id", documentId).maybeSingle();
  if (error) throw error;
  if (!source || source.user_id !== owner || source.id !== documentId)
    throw new DocumentError(404, "The selected private document is no longer available to this account. Reopen it from Files.");
  const started = Date.now();
  const read = (question: string) => analyzeDocumentWithVerification(supabase, owner, documentId, question, context, [], false, true,
    { title: source.title, fileName: source.file_name, now: options.now, analyze: options.analyze ?? analyzeDocument });
  let checked = await read(extractionQuestion([]));
  // The model sometimes describes a photographed invoice as a picture and
  // returns no fields. One more read, told what to look for, usually finds them.
  if (checked.document && !Object.values(checked.document.fields).some(Boolean) && !checked.document.lineItems.length &&
      Date.now() - started < SECOND_READ_WITHIN_MS) {
    const again = await read(extractionQuestion([]) + " A first read returned no fields. If the image shows a printed or written page, it is a document, not a photo: use kind \"document\" and give its fields.")
      .catch(error => {
        if (error instanceof DocumentError && [403, 404, 409].includes(error.status)) throw error;
        return null;
      });
    if (again?.document && buildInvoiceExport([again.document])) checked = { ...again, reanalyzed: true };
  }
  if (!checked.document) throw new DocumentError(502, "The selected document could not be converted into verified spreadsheet fields.");
  return { document: checked.document, reanalyzed: checked.reanalyzed, model: checked.analysis.model, usage: checked.analysis.usage };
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
