export type PersistedDocumentAnalysis = {
  id: string;
  title: string;
  fileName?: string;
  createdAt: string;
  exists: boolean;
  summary: string;
  fields: Record<string, string>;
  lineItems: Array<{ description: string; quantity?: string; unitPrice?: string; amount?: string }>;
  risks: string[];
  coverage: string;
  evidenceStatus?: "saved-analysis" | "fresh-source-read";
  reviewedFields?: string[];
};

const referencePatterns = [
  /\b(?:this|that|the same)\s+(?:invoice|bill|receipt|document|file|letter|photo|picture)\b/i,
  /\b(?:the|my)\s+(?:invoice|bill|receipt|document|file|letter)\b/i,
  /\b(?:it|that one|those|them|therefrom|from it|about it)\b/i,
  /\b(?:summari[sz]e|translate|explain|rewrite|extract|convert|make|turn|format|organize|analyse|analyze|what does|how much).{0,80}\b(?:it|that|this|those|these)\b/i,
  /\b(?:summarisiere|übersetze|erklaere|erkläre|wandle|mach|erstelle).{0,80}\b(?:das|daraus|davon|diese|dieser)\b/i,
  /\b(?:the above|previous|earlier|last)\s+(?:information|analysis|document|invoice|receipt|file)\b/i,
  /\b(?:from|using)\s+(?:the )?(?:previous|earlier)\s+analysis\b/i,
  /\b(?:diese|dieser|dieses|obige|vorherige)\s+(?:rechnung|beleg|datei|dokument|brief|analyse)\b|\b(?:daraus|davon|damit|diese rechnung|diese datei)\b/i,
  /(?:这个账单|这张账单|这个发票|这份文件|这封信|这张发票|这张收据|这份收据|这个单据|它|里面|这上面|账单|发票|收据|上面信息|以上数据|刚才分析(?:的内容)?|之前的分析|前面(?:的)?信息|(?:总结|翻译|解释|提取|转换|整理).{0,20}(?:它|这个|这份|上面|以上|刚才))/u,
  // People often refer to the document by the task it supports rather than by
  // saying "this invoice". These patterns intentionally cover common
  // accounting, purchase and follow-up paraphrases in the three product
  // languages. They are only used to decide whether saved document evidence
  // may be relevant; they never grant access to it.
  /\b(?:account(?:ing)? for|bookkeep(?:ing)?|record|categor(?:i|y)ze|expense|reimburse|claim|tax|vat|gst|deduct|purchase|bought|payment|refund|return|warranty|transaction|financ(?:e|ing)|installment|product|item)\b/i,
  /\b(?:rechnung|beleg|einkauf|gekauft|kauf|finanzierung|rate|steuer|mwst|umsatzsteuer|buchhaltung|quittung|produkt|rückerstattung|garantie)\b/i,
  /(?:这笔|这台|这件|这次|刚才的|前面那|电脑采购|采购|购买|买的|商品|发票|收据|小票|报销|记账|增值税|税费|金额|付款|退款|分期|合同|保修|订单|费用|财务)/u,
  /\b(?:the computer|the device|the purchase|the payment|the product|the item|the transaction)\b/i,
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
  add("vat", [/\b(?:vat|mwst|umsatzsteuer|tax amount)\b/i, /(?:增值税|税额|税率)/u]);
  add("net amount", [/\b(?:net amount|net total|subtotal)\b/i, /(?:净额|未税金额)/u]);
  add("gross amount", [/\b(?:gross amount|gross total|total amount|total|amount due)\b/i, /(?:总额|总计|应付金额|金额)/u]);
  add("invoice date", [/\b(?:invoice date|receipt date|purchase date|date of purchase)\b/i, /(?:发票日期|收据日期|购买日期|日期)/u]);
  add("issuer", [/\b(?:issuer|merchant|seller|vendor|company)\b/i, /(?:商家|卖方|供应商|公司名称)/u]);
  add("product", [/\b(?:product|item|what did i buy|line item)\b/i, /(?:商品|产品|买了什么|物品)/u]);
  add("payment status", [/\b(?:paid|unpaid|payment status|outstanding)\b/i, /(?:已付款|未付款|付款状态|欠款)/u]);
  return [...new Set(fields)];
}

export function documentFieldsMissing(message: string, document: PersistedDocumentAnalysis) {
  const q = message.normalize("NFKC").toLocaleLowerCase();
  const requested = requestedDocumentFields(message);
  if (!requested.length && /\b(?:account(?:ing)?|bookkeep(?:ing)?|expense|reimburse|tax|vat|gst|invoice|receipt|purchase|payment|excel|spreadsheet)\b|(?:记账|报销|税费|增值税|发票|收据|小票|采购|付款|表格)|\b(?:buchhaltung|steuer|mwst|rechnung|beleg|einkauf)\b/i.test(q)) {
    requested.push("issuer", "date", "product", "gross amount", "vat", "payment status");
  }
  const keys = new Set(Object.keys(document.fields).map(key => key.toLocaleLowerCase()));
  const reviewed = new Set((document.reviewedFields ?? []).map(field => field.toLocaleLowerCase()));
  const aliases: Record<string, string[]> = {
    issuer: ["issuer", "merchant", "seller", "vendor"],
    date: ["date", "invoice date", "receipt date", "purchase date"],
    "gross amount": ["gross amount", "total", "amount", "amount due"],
    vat: ["vat", "tax", "tax amount", "gst", "mwst", "umsatzsteuer"],
    "payment status": ["payment status", "payment", "paid", "outstanding amount"],
    product: ["product", "item", "description", "line item"],
  };
  return [...new Set(requested)].filter(field => !reviewed.has(field.toLocaleLowerCase()) &&
    !(aliases[field] ?? [field]).some(alias => keys.has(alias) && !!document.fields[alias]?.trim()));
}

export function requestsSpreadsheetExport(message: string) {
  const intent = classifySpreadsheetIntent(message);
  return intent !== null && intent !== "capability";
}

export type SpreadsheetIntent = "capability" | "create" | "export" | "document" | "modify";

export function classifySpreadsheetIntent(message: string): SpreadsheetIntent | null {
  const q = message.normalize("NFKC").trim();
  const capability = /^(?:can|could|would) you (?:create|make|generate|build) (?:an? )?(?:excel|spreadsheet|workbook)(?: files?|s)?\??$/i.test(q) ||
    /^(?:do you|does aiask) (?:support|create|make|export) (?:excel|spreadsheets?|workbooks?)(?: files?)?\??$/i.test(q) ||
    /^(?:你|你们|aiask).{0,12}(?:能|可以|会).{0,12}(?:制作|创建|生成|导出|做).{0,12}(?:excel|表格)(?:文件)?(?:吗)?[？?]?$/iu.test(q) ||
    /^(?:kannst du|kann aiask) (?:excel|tabellen|arbeitsmappen)(?:[- ]dateien)? (?:erstellen|machen|exportieren)\??$/i.test(q);
  if (capability) return "capability";

  const document = /\b(?:invoice|receipt|bill|document|letter|rechnung|beleg|quittung)\b|(?:发票|收据|小票|账单|文件|信件)/iu.test(q) &&
    /\b(?:convert|turn|export|make|create|put|organize|format)\b|\b(?:in|into|to)\s+(?:an?\s+)?(?:excel|spreadsheet|workbook)\b|(?:转成|转换|做成|整理成|导出|生成).{0,20}(?:excel|表格)|(?:excel|表格).{0,20}(?:发票|收据|账单)|\b(?:umwandeln|exportieren|in excel|als excel)\b|\b(?:mach|erstelle|wandle).{0,80}\b(?:rechnung|beleg)\b.{0,50}\b(?:excel|tabelle)\b/i.test(q);
  if (document) return "document";

  const modify = /\b(?:add|insert|remove|delete|rename|change|update|reorder|sort|format|edit)\b.{0,70}\b(?:column|row|sheet|worksheet|header|cell|vat|tax|excel|spreadsheet|workbook)\b|\b(?:column|row|sheet|worksheet|header|cell)\b.{0,70}\b(?:add|insert|remove|delete|rename|change|update|reorder|sort|format|edit)\b|(?:添加|增加|删除|移除|修改|调整|更改|排序).{0,20}(?:列|行|工作表|表格)|(?:列|行|工作表|表格).{0,20}(?:添加|增加|删除|移除|修改|调整|更改)/iu.test(q);
  if (modify) return "modify";

  const exporting = /\b(?:export|download|save)\b.{0,80}\b(?:the|this|above|previous|existing|current)?\s*(?:excel|xlsx|spreadsheet|workbook|table|tabelle)\b|\b(?:excel|xlsx|spreadsheet|workbook|table|tabelle)\b.{0,80}\b(?:export|download|save)\b|(?:导出|下载|保存).{0,30}(?:上面|之前|现有|这个|这张|当前)?(?:excel|表格)|(?:excel|表格).{0,30}(?:导出|下载|保存)|(?:请用|用|以).{0,20}(?:excel|表格).{0,25}(?:方式|格式)?(?:罗列|整理|呈现|列出|输出)/iu.test(q);
  if (exporting) return "export";

  const creating = /\b(?:create|make|build|generate|design)\b.{0,100}\b(?:excel|xlsx|spreadsheet|workbook|template|table)\b|\b(?:excel|xlsx|spreadsheet|workbook|template)\b.{0,100}\b(?:create|make|build|generate|design)\b|\b(?:erstelle|mach|baue|generiere|gestalte)\b.{0,100}\b(?:excel|tabelle|arbeitsmappe|vorlage)\b|\b(?:excel|tabelle|arbeitsmappe|vorlage)\b.{0,100}\b(?:erstellen|machen|bauen|generieren|gestalten)\b|(?:请|帮我|麻烦)?(?:制作|创建|生成|做一份|做个|建立|设计).{0,100}(?:excel|xlsx|表格|电子表格)|(?:excel|xlsx|表格|电子表格).{0,100}(?:制作|创建|生成|模板|空白)/iu.test(q);
  if (creating) return "create";
  return null;
}

export function spreadsheetLanguage(message: string): "en" | "zh" | "de" {
  if (/\p{Script=Han}/u.test(message)) return "zh";
  if (/\b(?:ich|bitte|mach|erstelle|rechnung|tabelle|daraus|beleg|umsatzsteuer)\b|[äöüß]/i.test(message)) return "de";
  return "en";
}

export function selectRelevantDocumentAnalyses(message: string, documents: readonly PersistedDocumentAnalysis[]) {
  const spreadsheetIntent = classifySpreadsheetIntent(message);
  if (!documents.length || (!referencesPreviousDocument(message) && spreadsheetIntent !== "document" && spreadsheetIntent !== "export" && spreadsheetIntent !== "modify")) return [];
  const normalized = message.normalize("NFKC").toLocaleLowerCase();
  const many = /\b(?:both|all|these|compare|several|multiple|same purchase|same transaction|related documents)\b|(?:这些|这几份|两份|对比|比较|所有|同一笔|相关文件).{0,15}(?:账单|发票|收据|文件|采购|交易|付款)/iu.test(message);
  if (many) return documents.slice(-4);
  const named = documents.filter(document => [document.title, document.fileName].filter(Boolean).some(value => {
    const name = value!.replace(/\.[a-z0-9]{1,6}$/i, "").trim().toLocaleLowerCase();
    return name.length >= 3 && normalized.includes(name);
  }));
  if (named.length) return named.slice(-4);
  return [documents[documents.length - 1]];
}
