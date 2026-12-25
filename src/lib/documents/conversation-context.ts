import { documentLineDiscrepancies, documentLineItemsNeedReanalysis, lineItemsMatch, type SourceLineItem } from "./financial-consistency";

export type PersistedDocumentLineItem = SourceLineItem;
export type DocumentFieldObservation = { value: string; sourceVersion?: string; sourceReference?: string };
export type DocumentLineItemObservation = { items: PersistedDocumentLineItem[]; sourceVersion?: string };

export type PersistedDocumentAnalysis = {
  id: string;
  title: string;
  fileName?: string;
  createdAt: string;
  exists: boolean;
  summary: string;
  fields: Record<string, string>;
  lineItems: PersistedDocumentLineItem[];
  risks: string[];
  coverage: string;
  evidenceStatus?: "saved-analysis" | "fresh-source-read";
  fieldStates?: Record<string, DocumentEvidenceState>;
  fieldReferences?: Record<string, string>;
  reanalysisAttempts?: Record<string, number>;
  /** Content hash of the authorized source bytes, persisted in conversation metadata. */
  sourceVersion?: string;
  lineItemsState?: DocumentEvidenceState;
  fieldObservations?: Record<string, DocumentFieldObservation[]>;
  lineItemObservations?: DocumentLineItemObservation[];
  /** Legacy field retained for reading old conversation metadata only. */
  reviewedFields?: string[];
};

export type DocumentEvidenceState = "NOT_EXTRACTED" | "NOT_PRESENT" | "UNREADABLE" | "UNCERTAIN" | "ACCESS_DENIED" | "VERIFIED";
export const MAX_DOCUMENT_FIELD_REANALYSIS_ATTEMPTS = 3;

function normalizedField(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

const canonicalAliases: Record<string, string[]> = {
  issuer: ["issuer", "merchant", "seller", "vendor"],
  date: ["date", "invoice date", "receipt date", "purchase date"],
  "invoice number": ["invoice number", "reference number", "receipt number", "invoice no", "receipt no"],
  product: ["product", "item", "description", "line item"],
  "net amount": ["net amount", "net price", "subtotal", "net", "nettowert", "nettowarenwert", "nettopreis", "净价", "未税价"],
  "vat rate": ["vat rate", "tax rate", "mwst rate", "mwst satz", "umsatzsteuersatz"],
  vat: ["vat", "vat amount", "tax", "tax amount", "gst", "mwst", "mehrwertsteuer", "umsatzsteuer"],
  "gross amount": ["gross amount", "gross total", "total", "amount", "amount due", "bruttobetrag"],
  currency: ["currency", "währung", "waehrung"],
  "payment method": ["payment method", "method of payment", "payment type", "financing", "payment option", "zahlungsart", "zahlungsmethode", "付款方式", "支付方式"],
  "payment status": ["payment status", "payment", "paid", "outstanding amount"],
  "outstanding amount": ["outstanding amount", "amount outstanding", "balance due", "open amount", "restbetrag", "offener betrag", "未付金额"],
  "unit price": ["unit price", "price per unit", "stückpreis", "单价"],
};

function aliasesFor(field: string) {
  const key = normalizedField(field);
  return canonicalAliases[key] ?? [key];
}

function stateFor(document: PersistedDocumentAnalysis, field: string): DocumentEvidenceState {
  for (const [key, state] of Object.entries(document.fieldStates ?? {})) {
    if (aliasesFor(field).includes(normalizedField(key))) return state;
  }
  // Legacy reviewedFields only recorded an inconclusive extraction attempt.
  return "NOT_EXTRACTED";
}

function hasValue(document: PersistedDocumentAnalysis, field: string) {
  const fields = new Map(Object.entries(document.fields).map(([key, value]) => [normalizedField(key), value]));
  return aliasesFor(field).some(alias => {
    const value = fields.get(normalizedField(alias));
    return typeof value === "string" && !!value.trim() && !/^(?:unknown|n\/a|not applicable|null|-|none)$/i.test(value.trim());
  });
}

const referencePatterns = [
  /\b(?:this|that|the same)\s+(?:invoice|bill|receipt|document|file|letter|photo|picture)\b/i,
  /\b(?:the|my)\s+(?:invoice|bill|receipt|document|file|letter)\b/i,
  /\b(?:it|that one|those|them|therefrom|from it|about it)\b/i,
  /\b(?:summari[sz]e|translate|explain|rewrite|extract|convert|make|turn|format|organize|analyse|analyze|what does|how much).{0,80}\b(?:it|that|this|those|these)\b/i,
  /\b(?:summarisiere|übersetze|erklaere|erkläre|wandle|mach|erstelle).{0,80}\b(?:das|daraus|davon|diese|dieser)\b/i,
  /\b(?:the above|previous|earlier|last)\s+(?:information|analysis|document|invoice|receipt|file)\b/i,
  /\b(?:from|using)\s+(?:the )?(?:previous|earlier)\s+analysis\b/i,
  /\b(?:diese|dieser|dieses|obige|vorherige)\s+(?:rechnung|beleg|datei|dokument|brief|analyse)\b|\b(?:daraus|davon|damit|diese rechnung|diese datei)\b/i,
  /(?:这个账单|这张账单|这个发票|这份文件|这封信|这张发票|这张收据|这份收据|这个单据|它|里面|这上面|账单|发票|收据|上面信息|以上数据|刚才分析(?:的内容)?|之前的分析|前面(?:的)?信息|(?:总结|翻译|解释|提取|转换|整理).{0,20}(?:它|这个|这份|上面|以上|刚才)|刚才那台(?:电脑|笔记本)|我买的那台(?:电脑|笔记本)|之前(?:买的|那台)(?:电脑|笔记本))/u,
  // People often refer to the document by the task it supports rather than by
  // saying "this invoice". These patterns intentionally cover common
  // accounting, purchase and follow-up paraphrases in the three product
  // languages. They are only used to decide whether saved document evidence
  // may be relevant; they never grant access to it.
  /\b(?:account(?:ing)? for|bookkeep(?:ing)?|record|categor(?:i|y)ze|expense|reimburse|claim|tax|vat|gst|deduct|purchase|bought|payment|refund|return|warranty|transaction|financ(?:e|ing)|installment|product|item)\b/i,
  /\b(?:rechnung|beleg|einkauf|gekauft|kauf|finanzierung|rate|steuer|mwst|umsatzsteuer|buchhaltung|quittung|produkt|rückerstattung|garantie)\b/i,
  /(?:这笔|这台|这件|这次|刚才的|前面那|电脑采购|采购|购买|买的|商品|发票|收据|小票|报销|记账|增值税|税费|金额|付款|退款|分期|合同|保修|订单|费用|财务)/u,
  /\b(?:the computer|my computer|the laptop|my laptop|the device|the purchase|the payment|the product|the item|the transaction)\b/i,
  /\b(?:computer|laptop|notebook).{0,60}\b(?:net amount|net price|vat|gross amount|price|cost)\b|\b(?:net amount|net price|vat|gross amount|price|cost).{0,60}\b(?:computer|laptop|notebook)\b/i,
  /\b(?:computer|laptop|notebook).{0,60}\b(?:nettopreis|preis|kosten|mwst|mehrwertsteuer)\b|\b(?:nettopreis|preis|kosten|mwst|mehrwertsteuer).{0,60}\b(?:computers?|laptops?|notebook)\b/i,
  /(?:电脑|笔记本).{0,30}(?:净价|净额|未税金额|增值税|总价|多少钱)|(?:净价|净额|未税金额|增值税|总价|多少钱).{0,30}(?:电脑|笔记本)/u,
  /\b(?:same|related|matching)\s+(?:purchase|transaction|payment|receipt|invoice|item)\b|\b(?:same transaction|same purchase)\b|(?:同一笔|同一项|相关的?)(?:采购|交易|付款|收据|发票|商品)/iu,
  /\b(?:both|all|these|compare|several|multiple)\s+(?:invoices?|bills?|receipts?|documents?|files?)\b|(?:这些|所有|两份|这几份|对比|比较).{0,15}(?:账单|发票|收据|文件)/iu,
];

export function referencesPreviousDocument(message: string) {
  return referencePatterns.some(pattern => pattern.test(message.normalize("NFKC")));
}

/** Which saved fields a follow-up is asking to verify against its source. */
export function requestedDocumentFields(message: string) {
  const q = message.normalize("NFKC").toLocaleLowerCase();
  const fields: string[] = [];
  const add = (name: string, patterns: RegExp[]) => { if (patterns.some(pattern => pattern.test(q))) fields.push(name); };
  add("vat", [/\b(?:vat|mwst|mehrwertsteuer|umsatzsteuer|tax amount)\b/i, /(?:增值税|税额)/u]);
  add("vat rate", [/\b(?:vat|tax|mwst|umsatzsteuer)\s*(?:rate|percentage|satz)\b|\b(?:rate|percentage)\s+(?:of\s+)?(?:vat|tax)\b/i, /(?:增值税|税)率/u]);
  add("net amount", [/\b(?:net amount|net price|net total|subtotal|net value|net goods value|nettowert|nettowarenwert|nettopreis)\b/i, /(?:净价|净额|未税金额|未税价|净值)/u]);
  add("gross amount", [/\b(?:gross amount|gross total|total amount|total|amount due|bruttobetrag)\b/i, /(?:总额|总计|应付金额|金额|含税总额)/u]);
  add("invoice date", [/\b(?:invoice date|receipt date|purchase date|date of purchase)\b/i, /(?:发票日期|收据日期|购买日期|日期)/u]);
  add("issuer", [/\b(?:issuer|merchant|seller|vendor|company)\b/i, /(?:商家|卖方|供应商|公司名称)/u]);
  add("product", [/\b(?:product|item|what did i buy|line item)\b/i, /(?:商品|产品|买了什么|物品)/u]);
  add("payment status", [/\b(?:paid|unpaid|payment status|outstanding)\b/i, /(?:已付款|未付款|付款状态|欠款)/u]);
  add("payment method", [/\b(?:payment method|method of payment|how did i pay|financing|installments?)\b|\b(?:zahlungsart|zahlungsmethode|finanzierung|ratenzahlung)\b/i, /(?:付款方式|支付方式|分期付款|融资方式)/u]);
  add("outstanding amount", [/\b(?:outstanding amount|amount outstanding|balance due|open amount)\b|(?:offener betrag|restbetrag)/i, /(?:未付金额|未付余额|欠款金额)/u]);
  add("unit price", [/\b(?:unit price|price per unit)\b|\bstückpreis\b/i, /单价/u]);
  add("quantity", [/\bquantity\b|\bmenge\b/i, /数量/u]);
  add("invoice number", [/\b(?:invoice|receipt|reference)\s*(?:number|no\.?|#)\b/i, /(?:发票号码|收据号码|单据号码)/u]);
  add("currency", [/\b(?:currency|eur|usd|gbp|chf)\b/i, /(?:币种|货币)/u]);
  return [...new Set(fields)];
}

export function shouldForceDocumentReinspection(message: string) {
  return /\b(?:re-?inspect|re-?check|check again|look again|review again|verify again|correction|you missed|missed earlier|actually(?:\s+it)?(?:\s+is)?\s+(?:shown|printed|there)|it is printed|it is shown|the source shows|the document has)\b|\b(?:original|source|document|receipt|invoice)\b.{0,40}\b(?:shows?|contains?|prints?|lists?|states?)\b.{0,30}\b(?:vat|tax|rate|amount|field|it|that)\b|(?:重新检查|重新核对|再检查|再核对|再看一遍|重新识别|之前漏了|刚才识别错|更正一下|我来纠正|明明有|原件有|上面有|文件上写着|票据上写着)|\b(?:doch vorhanden|steht auf (?:dem|der) (?:beleg|rechnung)|ist doch sichtbar)\b/iu.test(message.normalize("NFKC"));
}

export function documentFieldsMissing(message: string, document: PersistedDocumentAnalysis) {
  const q = message.normalize("NFKC").toLocaleLowerCase();
  const requested = requestedDocumentFields(message);
  if (!requested.length && /\b(?:account(?:ing)?|bookkeep(?:ing)?|expense|reimburse|tax|vat|gst|invoice|receipt|purchase|payment|excel|spreadsheet)\b|(?:记账|报销|税费|增值税|发票|收据|小票|采购|付款|表格)|\b(?:buchhaltung|steuer|mwst|rechnung|beleg|einkauf)\b/i.test(q)) {
    requested.push("issuer", "invoice number", "date", "product", "quantity", "unit price", "net amount", "vat rate", "vat", "gross amount", "currency", "payment method", "payment status", "outstanding amount");
  }
  const forced = shouldForceDocumentReinspection(message);
  return [...new Set(requested)].filter(field => {
    const state = stateFor(document, field);
    const attempts = Object.entries(document.reanalysisAttempts ?? {})
      .find(([key]) => aliasesFor(field).includes(normalizedField(key)))?.[1] ?? 0;
    if (state === "ACCESS_DENIED") return false;
    if (state === "VERIFIED" && hasValue(document, field)) return false;
    if (state === "NOT_PRESENT" && !forced) return false;
    if (attempts >= MAX_DOCUMENT_FIELD_REANALYSIS_ATTEMPTS) return false;
    return !hasValue(document, field) || state === "UNCERTAIN" || state === "UNREADABLE" || forced;
  });
}

/** Merge a fresh source read without replacing a conflicting prior source fact. */
export function mergeDocumentEvidence(
  prior: PersistedDocumentAnalysis,
  fresh: Pick<PersistedDocumentAnalysis, "summary" | "fields" | "lineItems" | "risks" | "coverage" | "fieldStates" | "fieldReferences" | "sourceVersion">,
  attemptedFields: readonly string[] = [],
): PersistedDocumentAnalysis {
  const differentSourceVersion = Boolean(prior.sourceVersion && fresh.sourceVersion && prior.sourceVersion !== fresh.sourceVersion);
  const fields = differentSourceVersion ? {} : { ...prior.fields };
  const fieldStates = differentSourceVersion ? {} : { ...(prior.fieldStates ?? {}) };
  const fieldReferences = differentSourceVersion ? {} : { ...(prior.fieldReferences ?? {}) };
  const risks = [...prior.risks, ...fresh.risks];
  const fieldObservations = Object.fromEntries(Object.entries(prior.fieldObservations ?? {}).map(([key, observations]) => [key, [...observations]]));
  if (differentSourceVersion) {
    for (const [field, value] of Object.entries(prior.fields)) {
      const observed = fieldObservations[field] ?? [];
      if (!observed.some(item => item.value === value && item.sourceVersion === prior.sourceVersion))
        fieldObservations[field] = [...observed, { value, sourceVersion: prior.sourceVersion }].slice(-4);
    }
    risks.push("The private source file changed. Fields from the prior file version remain recorded separately and are not used as current evidence.");
  }
  const findPriorKey = (field: string) => Object.keys(fields).find(key => aliasesFor(field).includes(normalizedField(key)));
  for (const [field, value] of Object.entries(fresh.fields)) {
    if (!value.trim() || /^(?:unknown|n\/a|not applicable|null|-|none)$/i.test(value.trim())) continue;
    const key = findPriorKey(field);
    if (key && fields[key].trim() && fields[key].trim() !== value.trim()) {
      const observations = fieldObservations[key] ?? [{ value: fields[key], ...(prior.sourceVersion ? { sourceVersion: prior.sourceVersion } : {}) }];
      if (!observations.some(item => item.value === value && item.sourceVersion === fresh.sourceVersion))
        observations.push({ value, ...(fresh.sourceVersion ? { sourceVersion: fresh.sourceVersion } : {}),
          ...(fresh.fieldReferences?.[field] ? { sourceReference: fresh.fieldReferences[field] } : {}) });
      fieldObservations[key] = observations.slice(-4);
      fieldStates[key] = "UNCERTAIN";
      if (differentSourceVersion) fields[key] = value;
      risks.push(`A fresh source read gave a different value for ${key}; both observations are retained for review.`);
      continue;
    }
    fields[key ?? field] = value;
    fieldStates[key ?? field] = "VERIFIED";
    if (fresh.fieldReferences?.[field]) fieldReferences[key ?? field] = fresh.fieldReferences[field];
  }
  for (const [field, state] of Object.entries(fresh.fieldStates ?? {})) {
    const key = findPriorKey(field) ?? field;
    if (fieldStates[key] === "VERIFIED" && state === "NOT_PRESENT") {
      fieldStates[key] = "UNCERTAIN";
      risks.push(`The reread marked ${key} absent despite a saved source value; the saved value was kept for verification.`);
    } else if (fieldStates[key] !== "UNCERTAIN" && !(fieldStates[key] === "VERIFIED" && state !== "VERIFIED")) fieldStates[key] = state;
    if (fresh.fieldReferences?.[field] && !fieldReferences[key]) fieldReferences[key] = fresh.fieldReferences[field];
  }
  const reanalysisAttempts = { ...(prior.reanalysisAttempts ?? {}) };
  for (const field of attemptedFields) {
    const key = Object.keys(reanalysisAttempts).find(name => aliasesFor(field).includes(normalizedField(name))) ?? field;
    reanalysisAttempts[key] = Math.min(MAX_DOCUMENT_FIELD_REANALYSIS_ATTEMPTS, (reanalysisAttempts[key] ?? 0) + 1);
    if (normalizedField(field) !== "line items" && !fieldStates[key]) fieldStates[key] = "NOT_EXTRACTED";
  }
  const lineItemObservations = [...(prior.lineItemObservations ?? [])];
  if (differentSourceVersion && prior.lineItems.length && !lineItemObservations.some(item => item.sourceVersion === prior.sourceVersion))
    lineItemObservations.push({ items: prior.lineItems, ...(prior.sourceVersion ? { sourceVersion: prior.sourceVersion } : {}) });
  if (differentSourceVersion && fresh.lineItems.length) lineItemObservations.push({ items: fresh.lineItems, ...(fresh.sourceVersion ? { sourceVersion: fresh.sourceVersion } : {}) });
  let lineItems = differentSourceVersion ? fresh.lineItems : prior.lineItems.length ? prior.lineItems : fresh.lineItems;
  let lineItemsState: DocumentEvidenceState | undefined = differentSourceVersion
    ? fresh.lineItems.length ? documentLineDiscrepancies(fresh.lineItems).length ? "UNCERTAIN" : "VERIFIED" : "NOT_EXTRACTED"
    : prior.lineItemsState;
  const freshItemsDiffer = prior.lineItems.length > 0 && fresh.lineItems.length > 0 && !lineItemsMatch(prior.lineItems, fresh.lineItems);
  const lineItemsAttempted = attemptedFields.some(field => normalizedField(field) === "line items");
  if (freshItemsDiffer) {
    if (!lineItemObservations.some(item => lineItemsMatch(item.items, prior.lineItems) && item.sourceVersion === prior.sourceVersion))
      lineItemObservations.push({ items: prior.lineItems, ...(prior.sourceVersion ? { sourceVersion: prior.sourceVersion } : {}) });
    if (!lineItemObservations.some(item => lineItemsMatch(item.items, fresh.lineItems) && item.sourceVersion === fresh.sourceVersion))
      lineItemObservations.push({ items: fresh.lineItems, ...(fresh.sourceVersion ? { sourceVersion: fresh.sourceVersion } : {}) });
    const priorNeedsReview = documentLineItemsNeedReanalysis(prior.lineItems, prior.fields);
    const freshNeedsReview = documentLineItemsNeedReanalysis(fresh.lineItems, fresh.fields);
    if ((priorNeedsReview && !freshNeedsReview) || differentSourceVersion) {
      lineItems = fresh.lineItems;
      lineItemsState = freshNeedsReview ? "UNCERTAIN" : "VERIFIED";
      risks.push(differentSourceVersion
        ? "The source file changed. New line-item observations are shown separately from the prior source version."
        : "A high-detail source recheck resolved the prior line-item arithmetic conflict; the earlier observation remains available for review.");
    } else {
      lineItemsState = "UNCERTAIN";
      risks.push("A fresh high-detail check returned different line items; both observations are retained and the earlier values remain displayed until the conflict is resolved.");
    }
  } else if (lineItemsAttempted && documentLineDiscrepancies(lineItems).length) {
    lineItemsState = "UNCERTAIN";
    risks.push("A high-detail recheck still found a quantity, unit-price or printed-amount conflict. No value was silently replaced.");
  } else if (lineItemsAttempted && fresh.lineItems.length && !documentLineDiscrepancies(fresh.lineItems).length) {
    lineItemsState = "VERIFIED";
    if (lineItemObservations.length) risks.push("A high-detail source recheck confirmed the displayed line-item values; earlier differing observations remain available for review.");
  } else if (!lineItemsState && lineItems.length && !documentLineDiscrepancies(lineItems).length) {
    lineItemsState = "VERIFIED";
  }
  return { ...prior, summary: fresh.summary || prior.summary, fields, lineItems,
    risks: [...new Set(risks)].slice(0, 8), coverage: fresh.coverage || prior.coverage,
    evidenceStatus: "fresh-source-read", fieldStates, fieldReferences, reanalysisAttempts,
    sourceVersion: fresh.sourceVersion ?? prior.sourceVersion, lineItemsState,
    ...(Object.keys(fieldObservations).length ? { fieldObservations } : {}),
    ...(lineItemObservations.length ? { lineItemObservations: lineItemObservations.slice(-3) } : {}) };
}

export function requestsSpreadsheetExport(message: string) {
  const intent = classifySpreadsheetIntent(message);
  return intent !== null && intent !== "capability";
}

export type SpreadsheetIntent = "capability" | "create" | "export" | "document" | "modify";

/** Verbs that move content into a table when they stand before the word for the table. */
const INTO_TABLE = /(?:摘录|摘抄|摘取|抄录|抄写|录入|录进|输入|整理|汇总|归纳|转换|转成|转为|转到|变成|导入|导出|填入|填进|写入|写进|写成|放入|放进|放到|做成|做个|做一|做份|制作|生成|生产|创建)/u;

/** "Yes, please" after AIASK offered to make an Excel file. */
export function acceptsSpreadsheetOffer(message: string, previousAnswer: string) {
  if (!isShortYes(message)) return false;
  const offer = previousAnswer.trim().slice(-400);
  return /excel|xlsx|电子表格|工作簿|spreadsheet|workbook|arbeitsmappe/iu.test(offer) &&
    /[?？]|如果你?(?:需要|想)|需要(?:的话|我)|要不要|是否|可以(?:继续|为你|帮你)|\b(?:if you|shall i|would you|let me know|want me|soll ich|möchten sie|wenn sie|möchtest du|wenn du)\b/iu.test(offer);
}

export function isShortYes(message: string) {
  return /^(?:需要|要|要的|好|好的|好啊|可以|行|是|是的|对|对的|当然|嗯|没问题|请|请做|请生成|生成吧|做吧|yes|yes please|yep|sure|ok|okay|please do|please|go ahead|ja|ja bitte|gerne|ja gerne|bitte|mach das)$/iu
    .test(message.normalize("NFKC").replace(/[\s,，。.!！~]+/g, " ").trim());
}

/** A delivery or correction of data already discussed, rather than a blank-workbook request. */
export function requestsConversationTableWorkbook(message: string) {
  const q = message.normalize("NFKC").trim();
  const compact = q.replace(/\s+/g, "");
  if (/\b(?:blank|empty|template|new workbook|new spreadsheet)\b|空白|模板|新建|新的工作簿|\b(?:leer|vorlage|neue arbeitsmappe)\b/iu.test(q)) return false;
  // "Put this into an Excel file", "请把这些内容整理成一张EXCEL表格": the content is what was just discussed.
  if (new RegExp("(?:这些|这个|这份|以上|上述|上面|刚才|前面)[^。！？]{0,24}" + INTO_TABLE.source + "[^。！？]{0,16}(?:excel|xlsx|电子表格|工作簿)", "iu").test(compact) ||
      /\b(?:put|turn|convert|organi[sz]e|export|transfer|copy|make)\b.{0,30}\b(?:this|these|that|those|it|the above)\b.{0,40}\b(?:into|to|as|in)\s+(?:an?\s+)?(?:\w+\s+)?(?:excel|xlsx|spreadsheet|workbook)\b/iu.test(q) ||
      /(?<!\p{L})(?:übertrag\w*|pack\w*|mach\w*|wandle|schreib\w*|fass\w*|exportier\w*)\s.{0,30}(?<!\p{L})(?:das|dies\w*|die obigen|alles)\s.{0,40}(?:in|als|nach)\s+(?:eine?\s+)?(?:excel|xlsx|arbeitsmappe)/iu.test(q)) return true;
  if (/^(?:请|帮我|麻烦|给我|再|重新)*(?:生成|生产|创建|制作|导出|做|给我)(?:成|出)?(?:一个|一份|一张|个|份|张)?(?:(?:可以|可|能|能够|可供)?下载的)?(?:一个|一份|一张)?(?:(?:excel|xlsx)(?:表格|电子表格|工作簿|文件|表)?|表格|电子表格|工作簿)(?:文件)?[,，]?(?:并提供下载|供下载|(?:可以|可|能)?下载)?[。！？!?]*$/iu.test(compact)) return true;
  return /^(?:(?:please|can you|could you)\s+)?(?:generate|create|make|prepare|export)\s+(?:(?:a|an|the)\s+)?(?:downloadable\s+)?(?:excel|xlsx|spreadsheet|workbook)(?:\s+file)?(?:\s+(?:for\s+)?download)?[.!?\s]*$/iu.test(q) ||
    /^(?:请|帮我|麻烦)?(?:生成|创建|制作|导出)(?:一个|一份|可以下载的|可下载的|能够下载的|可供下载的|能下载的|下载的|成)?(?:excel|xlsx|表格|电子表格|工作簿)(?:文件)?(?:并提供下载|供下载|下载)?[。！？\s]*$/iu.test(q) ||
    /^(?:bitte\s+)?(?:erstelle|generiere|exportiere)\s+(?:eine?\s+)?(?:herunterladbare?\s+)?(?:excel(?:-datei)?|xlsx(?:-datei)?|tabelle|arbeitsmappe)(?:\s+zum\s+download)?[.!?\s]*$/iu.test(q) ||
    /^(?:当然)?(?:要|请|得)?(?:把|将)?(?:那些|这些|上面(?:的)?|之前(?:的)?|刚才(?:的)?)?(?:数值|数据|内容|明细)(?:写|填|放)(?:进|入|到)?(?:去|进去|里面|表格|excel|文件)?(?:呀|啊|吧)?[。！？\s]*$/iu.test(q) ||
    /^(?:put|fill|write|include)\s+(?:the|those|these)?\s*(?:values|data|numbers|rows)\s+(?:in|into|to)\s+(?:it|the\s+(?:file|workbook|spreadsheet|excel))(?:\s+file)?[.!?\s]*$/iu.test(q) ||
    /^(?:schreib|füge|trage)\s+(?:die\s+)?(?:werte|daten|zahlen)\s+(?:in|ein|in\s+die)\s+(?:datei|tabelle|excel-datei|arbeitsmappe)[.!?\s]*$/iu.test(q);
}

export function classifySpreadsheetIntent(message: string): SpreadsheetIntent | null {
  const q = message.normalize("NFKC").trim();
  const capability = /^(?:can|could|would) you (?:create|make|generate|build) (?:an? )?(?:excel|spreadsheet|workbook)(?: files?|s)?\??$/i.test(q) ||
    /^(?:do you|does aiask) (?:support|create|make|export) (?:excel|spreadsheets?|workbooks?)(?: files?)?\??$/i.test(q) ||
    /^(?:你|你们|aiask).{0,12}(?:能|可以|会).{0,12}(?:制作|创建|生成|导出|做).{0,12}(?:excel|表格)(?:文件)?(?:吗)?[？?]?$/iu.test(q) ||
    /^(?:kannst du|kann aiask) (?:excel|tabellen|arbeitsmappen)(?:[- ]dateien)? (?:erstellen|machen|exportieren)\??$/i.test(q);
  if (capability) return "capability";

  // An imperative lookup of a saved version remains a lookup even when its
  // descriptive title mentions a receipt and says it was "generated" earlier.
  if (referencesPreviousSpreadsheetArtifact(q) &&
      /^(?:please\s+|can you\s+|could you\s+|bitte\s+|请|帮我|麻烦)?\s*(?:find|locate|retrieve|open|show|download|finde|suche|öffne|hole|lade|找到|找出|查找|打开|取回|下载)/iu.test(q) &&
      !/(?:并|然后|再|and|then|und)\s*(?:修改|编辑|增加|添加|排序|插入|翻译|modify|edit|add|sort|insert|translate|bearbeite|ändere)/iu.test(q))
    return "export";

  const documentSource = /\b(?:invoice|receipt|bill|letter|rechnung|beleg|quittung)\b|\b(?:this|that|attached|selected|original)\s+(?:document|file)\b|发票|收据|小票|账单|信件|附件|(?:这份|该|原始|所选)(?:文件|文档)|(?:这个|这张|这份|那个|那张|那份)[^。！？,，]{0,30}(?:文件|文档|图片|照片|截图)/iu.test(q);
  const workbookTarget = /\b(?:excel|xlsx|spreadsheet|workbook|tabelle|arbeitsmappe)\b|表格|工作簿/iu.test(q);
  const document = documentSource &&
    /\b(?:convert|turn|export|make|create|put|organize|format)\b|\b(?:in|into|to)\s+(?:an?\s+)?(?:excel|spreadsheet|workbook)\b|(?:转成|转换|做成|整理成|导出|生成).{0,20}(?:excel|表格)|(?:excel|表格).{0,20}(?:发票|收据|账单)|\b(?:umwandeln|exportieren|in excel|als excel)\b|\b(?:mach|erstelle|wandle).{0,80}\b(?:rechnung|beleg)\b.{0,50}\b(?:excel|tabelle)\b/i.test(q);
  const readingIntoWorkbook = documentSource && workbookTarget &&
    /\b(?:read|extract|scan|transcribe|recognize|analyse|analyze|lies|lese|extrahiere|erkenne|analysiere)\b|识别|读取|提取|抄录|分析/iu.test(q);
  const intoTable = documentSource && workbookTarget && new RegExp(INTO_TABLE.source + "[^。！？]{0,20}(?:excel|xlsx|表格|工作簿)", "iu").test(q);
  if (document || readingIntoWorkbook || intoTable) return "document";

  const modify = /\b(?:add|insert|remove|delete|rename|change|update|reorder|sort|format|edit|translate)\b.{0,90}\b(?:column|row|sheet|worksheet|header|cell|vat|tax|excel|spreadsheet|workbook|price|prices|product|items?)\b|\b(?:column|row|sheet|worksheet|header|cell|product\s+prices?)\b.{0,90}\b(?:add|insert|remove|delete|rename|change|update|reorder|sort|format|edit|translate)\b|(?:添加|增加|删除|移除|修改|调整|更改|排序|翻译).{0,28}(?:列|行|工作表|表格|商品|产品|价格)|(?:列|行|工作表|表格|商品|产品|价格).{0,28}(?:添加|增加|删除|移除|修改|调整|更改|排序|翻译)|\b(?:sortiere|ordne|übersetze)\b.{0,90}\b(?:preis|preise|produkt|artikel|spalte|tabelle|arbeitsmappe)\b/iu.test(q);
  const targetedCell = /\b(?:set|write|put|fill|replace)\b.{0,80}\b(?:cell|[A-Z]{1,2}[2-9]\d*)\b|(?:单元格|[A-Z]{1,2}\d+).{0,30}(?:写入|填入|改为|设置|修改)|(?:写入|填入|插入|新增).{0,30}(?:行|单元格)|\b(?:füge|schreibe|setze|trage|ändere)\b.{0,80}\b(?:zeile|zelle|spalte|[A-Z]{1,2}[2-9]\d*)\b/iu.test(q);
  const sortBy = workbookTarget && /(?:按照|根据|依据|按)[^。！？]{1,60}(?:排序|排列)/u.test(q);
  if (modify || targetedCell || sortBy) return "modify";

  // Delivery verbs can accompany a request that creates a workbook.
  const creating = /\b(?:create|make|build|generate|design)\b.{0,100}\b(?:excel|xlsx|spreadsheet|workbook|template|table)\b|\b(?:excel|xlsx|spreadsheet|workbook|template)\b.{0,100}\b(?:create|make|build|generate|design)\b|\b(?:erstelle|mach|baue|generiere|gestalte)\b.{0,100}\b(?:excel|tabelle|arbeitsmappe|vorlage)\b|\b(?:excel|tabelle|arbeitsmappe|vorlage)\b.{0,100}\b(?:erstellen|machen|bauen|generieren|gestalten)\b|(?:请|帮我|麻烦)?(?:制作|创建|生成|做一份|做个|建立|设计).{0,100}(?:excel|xlsx|表格|电子表格)|(?:excel|xlsx|表格|电子表格).{0,100}(?:制作|创建|生成|模板|空白)/iu.test(q);
  if (creating) return "create";

  const exporting = /\b(?:export|download|save)\b.{0,80}\b(?:the|this|above|previous|existing|current|new|updated|modified)?\s*(?:excel|xlsx|spreadsheet|workbook|table|file|tabelle|datei)\b|\b(?:excel|xlsx|spreadsheet|workbook|table|file|tabelle|datei)\b.{0,80}\b(?:export|download|save)\b|\b(?:download|export|save|open)\s+(?:it|that|this|the\s+latest\s+one)\b|(?:导出|下载|保存|重新生成|再生成).{0,30}(?:上面|之前|现有|这个|这张|当前|刚才|刚生成的)?(?:excel|表格|文件|工作簿)?|(?:excel|表格|文件|工作簿).{0,30}(?:导出|下载|保存)|(?:请用|用|以).{0,20}(?:excel|表格).{0,25}(?:方式|格式)?(?:罗列|整理|呈现|列出|输出)|\b(?:lade|exportiere|speichere|öffne)\s+(?:es|die\s+datei|die\s+arbeitsmappe)\b/iu.test(q);
  if (exporting) return "export";

  return null;
}

/** Treat an explicitly selected file as the source for a direct spreadsheet request. */
export function classifySelectedDocumentSpreadsheetIntent(message: string, selectedDocument: boolean): SpreadsheetIntent | null {
  const intent = classifySpreadsheetIntent(message);
  if (!selectedDocument || intent === "capability" || intent === "modify") return intent;
  if (intent === "export" && requestsSavedSpreadsheetDownload(message, intent)) return intent;
  const explicitlyBlank = /\b(?:blank|empty|template|expense template|empty workbook)\b|(?:空白|模板|费用模板)/iu.test(message);
  if (intent === "create" && explicitlyBlank) return intent;
  const asksForWorkbook = /\b(?:excel|xlsx|spreadsheet|workbook|table)\b|(?:excel|表格|电子表格|工作簿)/iu.test(message);
  const asksToConvert = /\b(?:convert|turn|make|create|generate|export|put|extract|copy|transcribe|erstelle|wandle|extrahiere)\b|(?:转换|转成|做成|生成|导出|抄录|整理|罗列)/iu.test(message) || INTO_TABLE.test(message);
  return asksForWorkbook && asksToConvert ? "document" : intent;
}

export function referencesPreviousSpreadsheetArtifact(message: string) {
  const q = message.normalize("NFKC");
  const workbook = /\b(?:excel|xlsx|spreadsheet|workbook|table|file|tabelle|arbeitsmappe|datei)\b|(?:表格|工作簿|文件|Excel)/iu.test(q);
  const previous = /\b(?:previous|earlier|last|existing|generated|recent|just\s+(?:made|created|generated|now)|a\s+moment\s+ago|moments?\s+ago|from\s+yesterday|yesterday(?:'s)?|the\s+one\s+from\s+before|newest|latest|most\s+recent)\b|(?:刚才|刚生成|刚做|之前|上次|上一份|上一个|最新(?:的|版本)?|最近生成|昨天的|昨日的|刚才那个|前面那个)|\b(?:gerade|soeben|vorherige|letzte|zuletzt|gestern|kürzlich|erstellt|generierte|aktuelle)\b/iu.test(q);
  if (workbook && previous) return true;
  // "Show these items as a table" asks for an answer format, not for a saved file.
  if (/\b(?:as|in)\s+(?:an?\s+)?(?:[a-z]+\s+)?table\b|\bals\s+(?:eine\s+)?tabelle\b/iu.test(q) && !/\b(?:excel|xlsx|spreadsheet|workbook|file|datei|arbeitsmappe)\b/iu.test(q)) return false;
  const lookup = /\b(?:find|locate|retrieve|open|show|where\s+is|where\s+can\s+i\s+find|download)\b.{0,70}\b(?:excel|xlsx|spreadsheet|workbook|file|table)\b|\b(?:excel|xlsx|spreadsheet|workbook|file|table)\b.{0,70}\b(?:find|locate|retrieve|open|show|where|download)\b|(?:在哪里|在哪儿|找到|找出|查找|打开|取回|下载).{0,30}(?:excel|表格|工作簿|文件)|(?:excel|表格|工作簿|文件).{0,30}(?:在哪里|在哪儿|找|查找|打开|取回|下载)|\b(?:finde|suche|öffne|hole)\b.{0,70}\b(?:excel|xlsx|tabelle|arbeitsmappe|datei)\b/iu.test(q);
  return lookup || /(?:workbook|spreadsheet|excel|file|table|tabelle|arbeitsmappe|datei).{0,70}(?:you\s+just|we\s+just|i\s+just|just\s+(?:made|created|generated)|gerade\s+(?:erstellt|generiert)|soeben|yesterday|gestern|昨天|刚才|刚生成|之前|上次|上一份|上一个)|(?:the\s+one\s+you\s+made|the\s+file\s+from\s+before|die\s+gerade\s+erstellte|die\s+zuletzt\s+generierte|刚才生成的(?:Excel|表格|工作簿)|之前的(?:Excel|表格|工作簿)|上一个(?:Excel|表格|工作簿))/iu.test(q);
}

/** Retrieval of a saved version must never fall back to reanalysis or a new export. */
export function requestsSavedSpreadsheetDownload(message: string, primary = classifySpreadsheetIntent(message)) {
  if (primary !== null && primary !== "export") return false;
  const q = message.normalize("NFKC");
  if (!referencesPreviousSpreadsheetArtifact(q)) return false;
  return /\b(?:find|retrieve|locate|open|show|download|where|finde|suche|öffne|hole|herunterladen|lade)\b|找到|找出|查找|打开|取回|下载|在哪里|在哪儿/iu.test(q) ||
    /\b(?:latest|newest|previous|last|zuletzt|letzte|aktuelle)\b|最新(?:的|版本)?|上一个|上一份|刚才生成|之前生成/iu.test(q);
}

export function wantsLatestSavedSpreadsheet(message: string) {
  return /\b(?:latest|newest|most recent|zuletzt|neueste[nrms]?)\b|最新(?:的|版本)?|最近生成/iu.test(message.normalize("NFKC"));
}

export function referencesRecentDocument(message: string) {
  const q = message.normalize("NFKC");
  return /\b(?:previous|earlier|last|recently discussed|we discussed|from before|the computer|my computer|the laptop|my laptop)\b|(?:刚才|之前|前面|上一|上次|刚提到|聊过的).{0,30}(?:文档|文件|电脑|笔记本|收据|发票|账单)?|(?:电脑|笔记本).{0,20}(?:净价|净额|未税|增值税|多少钱|价格)|(?:净价|净额|未税|增值税|价格).{0,20}(?:电脑|笔记本)|\b(?:vorher|früher|letzten|besprochenen|computer|laptop).{0,50}\b(?:beleg|rechnung|nettopreis|preis|mwst|betrag|computer|laptop)\b|\b(?:nettopreis|preis|mwst|betrag).{0,50}\b(?:computers?|laptops?)\b/iu.test(q);
}

export function comparesDocumentSources(message: string) {
  return /\b(?:both|all|these|compare|several|multiple|related documents|same transaction)\b|(?:这些|这几份|两份|对比|比较|所有|同一笔|相关文件).{0,15}(?:账单|发票|收据|文件|采购|交易|付款)/iu.test(message);
}

export function spreadsheetLanguage(message: string): "en" | "zh" | "de" {
  if (/\p{Script=Han}/u.test(message)) return "zh";
  if (/\b(?:ich|bitte|mach|erstelle|rechnung|tabelle|daraus|beleg|umsatzsteuer|arbeitsmappe|sortiere|positionsbetrag|absteigend|aufsteigend)\b|[äöüß]/i.test(message)) return "de";
  return "en";
}

export function selectRelevantDocumentAnalyses(message: string, documents: readonly PersistedDocumentAnalysis[]) {
  const spreadsheetIntent = classifySpreadsheetIntent(message);
  if (!documents.length || (!referencesPreviousDocument(message) && spreadsheetIntent !== "document" && spreadsheetIntent !== "export" && spreadsheetIntent !== "modify")) return [];
  const normalized = message.normalize("NFKC").toLocaleLowerCase();
  const many = comparesDocumentSources(message);
  if (many) return documents.slice(-4);
  const named = documents.filter(document => [document.title, document.fileName].filter(Boolean).some(value => {
    const name = value!.replace(/\.[a-z0-9]{1,6}$/i, "").trim().toLocaleLowerCase();
    return name.length >= 3 && normalized.includes(name);
  }));
  if (named.length) return named.slice(-4);
  if (/\b(?:computer|laptop|notebook|msi|stealth)\b|(?:电脑|笔记本|微星)/iu.test(normalized)) {
    const subjects = ["computer", "laptop", "notebook", "msi", "stealth", "电脑", "笔记本", "微星"];
    const matches = documents.filter(document => {
      const source = [document.title, document.fileName ?? "", document.summary,
        ...Object.values(document.fields), ...document.lineItems.map(item => item.description)]
        .join(" ").normalize("NFKC").toLocaleLowerCase();
      return subjects.some(subject => source.includes(subject));
    });
    if (matches.length) return matches.slice(-4);
    return [];
  }
  return [documents[documents.length - 1]];
}
