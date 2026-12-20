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
  /\b(?:both|all|these|compare|several|multiple)\s+(?:invoices?|bills?|receipts?|documents?|files?)\b|(?:这些|所有|两份|这几份|对比|比较).{0,15}(?:账单|发票|收据|文件)/iu,
];

export function referencesPreviousDocument(message: string) {
  return referencePatterns.some(pattern => pattern.test(message.normalize("NFKC")));
}

export function requestsSpreadsheetExport(message: string) {
  const q = message.normalize("NFKC");
  return /\b(?:excel|xlsx|spreadsheet|spreadsheet file)\b|(?:make|create|export|put|organize|turn|convert).{0,80}\b(?:excel|spreadsheet|xlsx)\b|\b(?:excel|spreadsheet|xlsx).{0,80}\b(?:make|create|export|organize|turn|convert)\b|\b(?:tabelle|tabellenblatt|excel.datei)\b|(?:导出|生成|整理|做成|制作).{0,30}(?:excel|xlsx|表格)|(?:excel|xlsx|表格).{0,30}(?:导出|生成|整理|做成|制作)/iu.test(q);
}

export function spreadsheetLanguage(message: string): "en" | "zh" | "de" {
  if (/\p{Script=Han}/u.test(message)) return "zh";
  if (/\b(?:ich|bitte|mach|erstelle|rechnung|tabelle|daraus|beleg|umsatzsteuer)\b|[äöüß]/i.test(message)) return "de";
  return "en";
}

export function selectRelevantDocumentAnalyses(message: string, documents: readonly PersistedDocumentAnalysis[]) {
  if (!documents.length || (!referencesPreviousDocument(message) && !requestsSpreadsheetExport(message))) return [];
  const normalized = message.normalize("NFKC").toLocaleLowerCase();
  const many = /\b(?:both|all|these|compare|several|multiple)\b|(?:这些|这几份|两份|对比|比较|所有).{0,15}(?:账单|发票|收据|文件)/iu.test(message);
  if (many) return documents.slice(-4);
  const named = documents.filter(document => [document.title, document.fileName].filter(Boolean).some(value => {
    const name = value!.replace(/\.[a-z0-9]{1,6}$/i, "").trim().toLocaleLowerCase();
    return name.length >= 3 && normalized.includes(name);
  }));
  if (named.length) return named.slice(-4);
  return [documents[documents.length - 1]];
}
