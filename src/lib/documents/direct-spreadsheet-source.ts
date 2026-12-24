import "server-only";
import type { createClient } from "../supabase/server";
import type { AIASKContext } from "../ai/contracts";
import { analyzeDocument } from "./vision";
import { DocumentError } from "./visual-source";
import { documentFieldsMissing, mergeDocumentEvidence, type PersistedDocumentAnalysis } from "./conversation-context";
import { documentLineItemsNeedReanalysis, lineItemsGap } from "./financial-consistency";
import { analyzeDocumentWithVerification } from "./document-verification";
import { buildInvoiceExport } from "./invoice-export";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Analyzer = typeof analyzeDocument;
/** A second read only starts while the request still has time for it. */
const SECOND_READ_WITHIN_MS = 25_000;
/** The extra read of the line items must not hold up a workbook that is otherwise ready. */
const LINE_ITEMS_READ_MS = 35_000;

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
    const missingLines = !prior.lineItems.length && lineItemsGap(prior.lineItems, prior.fields) !== null;
    if (!missingFields.length && !arithmeticConflict && !missingLines) return { document: prior, reanalyzed: false as const };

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
  let { document } = checked;
  let usage = checked.analysis.usage;
  let reanalyzed = checked.reanalyzed;
  const gap = lineItemsGap(document.lineItems, document.fields);
  if (gap && !reanalyzed && buildInvoiceExport([document]) && Date.now() - started < SECOND_READ_WITHIN_MS) {
    const again = await readLineItems(options.analyze ?? analyzeDocument, supabase, owner, document, gap, context);
    if (again) {
      reanalyzed = true;
      const sum = (a: number | null, b: number | null) => a === null || b === null ? null : a + b;
      usage = { inputTokens: sum(usage.inputTokens, again.usage.inputTokens), outputTokens: sum(usage.outputTokens, again.usage.outputTokens),
        totalTokens: sum(usage.totalTokens, again.usage.totalTokens) };
      // Other rows are only taken over when they agree with the printed totals,
      // or when there were none. The totals themselves stay as first read.
      const unresolved = lineItemsGap(again.lineItems, document.fields);
      if (again.lineItems.length && (!unresolved || gap === "missing"))
        document = { ...document, lineItems: again.lineItems, risks: unresolved ? document.risks : again.risks,
          lineItemsState: unresolved || documentLineItemsNeedReanalysis(again.lineItems, document.fields) ? "UNCERTAIN" : "VERIFIED" };
    }
  }
  return { document, reanalyzed, model: checked.analysis.model, usage };
}

/** Read only the line items once more. The first reading stays usable, so an error or a slow answer returns null. */
async function readLineItems(analyze: Analyzer, supabase: Supabase, owner: string, document: PersistedDocumentAnalysis, gap: string, context?: AIASKContext) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), LINE_ITEMS_READ_MS); });
  const totals = ["net amount", "gross amount", "total"].flatMap(key => document.fields[key] ? [`${key} ${document.fields[key]}`] : []).join(", ");
  const question = [
    extractionQuestion([]),
    gap === "missing" ? "A first read returned no line items." : `A first read returned line items whose amounts do not add up to the printed totals (${totals}): ${JSON.stringify(document.lineItems.slice(0, 30))}.`,
    "Go through the original from top to bottom and return every printed product, service, fee, discount and deposit line in lineItems, each with its own printed quantity, unit price and line amount. Print a discount or return as a negative amount if the original does.",
    "Never put the net, VAT or gross total of the document into a line, and never invent a line or change an amount to make the sum fit.",
  ].join(" ");
  try {
    const reading = await Promise.race([analyze(supabase, owner, document.id, question, context, [], false, true), late]);
    if (!reading?.result) return null;
    const { result, usage } = reading;
    return { lineItems: "lineItems" in result && Array.isArray(result.lineItems) ? result.lineItems : [], risks: result.risks, usage };
  } catch (error) {
    if (error instanceof DocumentError && [403, 404, 409].includes(error.status)) throw error;
    console.warn("ai.document.line_items_read_failed", { status: error instanceof DocumentError ? error.status : null });
    return null;
  } finally { clearTimeout(timer); }
}

function extractionQuestion(missingFields: readonly string[]) {
  return [
    "Inspect the authorized original document for direct Excel conversion.",
    "Extract only values visibly printed in the source, preserving the original number formatting and currency.",
    "Return every printed product or service line in lineItems, also when there is only one.",
    "Specifically inspect document type, merchant or issuer, receipt/invoice number, date, product or line items, quantity, unit price, net amount, VAT rate, VAT amount, gross amount/total, currency, payment method and payment status.",
    missingFields.length ? `Recheck these fields against the original: ${missingFields.join(", ")}.` : "This is the initial extraction; inspect all visible financial fields.",
    "Do not calculate substitute amounts, infer missing fields, or treat an omitted field as proof it is absent. Mark genuinely absent, unreadable or uncertain fields accordingly.",
  ].join(" ");
}
