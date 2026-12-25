import type { AppLocale } from "./config";
import { phrase } from "./phrases";

/** Names of the details that are read from a file: [German, Chinese]. */
export const FIELD_NAMES: Readonly<Record<string, readonly [string, string]>> = {
  "document type": ["Art des Dokuments", "文件类型"],
  issuer: ["Absender", "发出方"],
  recipient: ["Empfänger", "收件人"],
  merchant: ["Geschäft", "商家"],
  parties: ["Vertragsparteien", "合同双方"],
  date: ["Datum", "日期"],
  "invoice number": ["Rechnungsnummer", "发票号码"],
  "invoice date": ["Rechnungsdatum", "发票日期"],
  "reference number": ["Aktenzeichen", "参考编号"],
  "agreement number": ["Vertragsnummer", "合同编号"],
  description: ["Beschreibung", "说明"],
  product: ["Produkt oder Leistung", "商品或服务"],
  quantity: ["Menge", "数量"],
  "unit price": ["Einzelpreis", "单价"],
  "net amount": ["Nettobetrag", "未税金额"],
  "vat rate": ["MwSt.-Satz", "增值税率"],
  vat: ["MwSt.", "增值税"],
  "gross amount": ["Bruttobetrag", "含税金额"],
  total: ["Gesamtbetrag", "总额"],
  amount: ["Betrag", "金额"],
  currency: ["Währung", "货币"],
  "payment method": ["Zahlungsart", "付款方式"],
  "payment status": ["Zahlungsstatus", "付款状态"],
  "outstanding amount": ["Offener Betrag", "未付金额"],
  "principal amount": ["Finanzierter Betrag", "贷款金额"],
  "down payment": ["Anzahlung", "首付"],
  "installment amount": ["Rate", "每期金额"],
  "installment count": ["Anzahl der Raten", "期数"],
  "interest rate": ["Zinssatz", "利率"],
  "next payment date": ["Nächste Zahlung", "下次付款日期"],
  "due date": ["Fällig am", "到期日"],
  "effective date": ["Gültig ab", "生效日期"],
  "end date": ["Enddatum", "结束日期"],
  "termination date": ["Kündigung zum", "终止日期"],
  duration: ["Laufzeit", "期限"],
  obligations: ["Pflichten", "义务"],
  "required action": ["Was zu tun ist", "需要做的事"],
  deadline: ["Frist", "截止日期"],
  "appeal deadline": ["Widerspruchsfrist", "申诉截止日期"],
  "applicable period": ["Zeitraum", "适用时间"],
};

/** Usual kinds of files. The AI may also name a kind in its own words, which stays as it is. */
const KINDS: Readonly<Record<string, readonly [string, string]>> = {
  letter: ["Brief", "信件"],
  invoice: ["Rechnung", "发票"],
  bill: ["Rechnung", "账单"],
  receipt: ["Beleg", "收据"],
  contract: ["Vertrag", "合同"],
  certificate: ["Bescheinigung", "证明"],
  "official notice": ["Bescheid", "官方通知"],
  payment: ["Zahlung", "付款凭证"],
  financing: ["Finanzierung", "融资文件"],
  document: ["Dokument", "文件"],
};

const inLanguage = (names: typeof KINDS, text: string, locale: AppLocale) => {
  const key = text.trim().toLowerCase();
  return locale !== "en" && Object.hasOwn(names, key) ? names[key][locale === "de" ? 0 : 1] : text;
};

export const fieldName = (field: string, locale: AppLocale) => inLanguage(FIELD_NAMES, field, locale);
export const documentKind = (kind: string, locale: AppLocale) => inLanguage(KINDS, kind, locale);

/** An explanation ends with a line that names the parts that were read, such as "Page 1/3 · Page 2/3". */
export function explanationText(text: string, locale: AppLocale) {
  const split = text.lastIndexOf("\n\n");
  if (split < 0) return text;
  const parts = text.slice(split + 2).split(" · ").map(part => phrase(part, locale));
  return `${text.slice(0, split)}\n\n${parts.join(" · ")}`;
}
