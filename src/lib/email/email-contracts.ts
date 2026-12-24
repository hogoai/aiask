// Shared by the server and the browser. An email draft is saved with the reply
// that shows it. AIASK never sends it: the user's own mail program does.

export type EmailContent = { to: string; cc: string; subject: string; body: string; language: string };
export type EmailSnapshot = {
  version: 1; content: EmailContent; sourceDocumentIds: string[];
  draft: { id: string; ownerId: string; conversationId: string; requestMessageId: string; version: number; createdAt: string;
    /** Files made by AIASK that belong to this draft, and those of them that this message asked for. */
    fileIds?: string[]; newFileIds?: string[] };
};

export const MAX_EMAIL_SUBJECT = 300;
export const MAX_EMAIL_BODY = 20_000;
export const MAX_EMAIL_RECIPIENTS = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADDRESS = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\]+\.[^\s@<>()[\],;:"\\.]{2,}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const string = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit;

/** The user may leave any field unfinished while editing. */
export function isEmailContent(value: unknown): value is EmailContent {
  return record(value) && string(value.to, MAX_EMAIL_RECIPIENTS) && string(value.cc, MAX_EMAIL_RECIPIENTS) &&
    string(value.subject, MAX_EMAIL_SUBJECT) && string(value.body, MAX_EMAIL_BODY) && string(value.language, 20) &&
    ![value.to, value.cc, value.subject].some(line => /[\r\n]/.test(line as string));
}

export function isEmailSnapshot(value: unknown): value is EmailSnapshot {
  if (!record(value) || value.version !== 1 || !isEmailContent(value.content) || !record(value.draft)) return false;
  const { draft } = value;
  return [draft.id, draft.ownerId, draft.conversationId, draft.requestMessageId].every(id => typeof id === "string" && UUID.test(id)) &&
    Number.isSafeInteger(draft.version) && (draft.version as number) >= 1 && string(draft.createdAt, 40) && Number.isFinite(Date.parse(draft.createdAt)) &&
    [draft.fileIds, draft.newFileIds].every(ids => ids === undefined || Array.isArray(ids) && ids.length <= 10 && ids.every(id => typeof id === "string" && UUID.test(id))) &&
    Array.isArray(value.sourceDocumentIds) && value.sourceDocumentIds.length <= 8 && value.sourceDocumentIds.every(id => typeof id === "string" && UUID.test(id));
}

export function isEmailAddress(value: string) {
  return value.length <= 254 && ADDRESS.test(value);
}

/** Addresses from one field, written as a@b.de or Name <a@b.de> and separated by commas or semicolons. */
export function emailRecipients(value: string) {
  const parts = value.split(/[,;，；]/).map(part => (/<([^<>]*)>\s*$/.exec(part)?.[1] ?? part).trim()).filter(Boolean);
  return { valid: [...new Set(parts.filter(isEmailAddress))], invalid: parts.filter(part => !isEmailAddress(part)) };
}

/** Details the user still has to fill in, written as [Name] or 【姓名】. */
export function textPlaceholders(text: string) {
  const found = text.match(/\[[^[\]\n]{2,160}\]|【[^【】\n]{1,160}】/g) ?? [];
  return [...new Set(found)].filter(item => /\p{L}/u.test(item)).slice(0, 40);
}

export function emailPlainText({ to, cc, subject, body }: EmailContent) {
  return [to && "To: " + to, cc && "Cc: " + cc, "Subject: " + subject, "", body].filter(line => line !== "" || body).join("\n");
}

export type MailTarget = "gmail" | "outlook" | "app";
// Longer links are cut off or refused: by Gmail, and by Windows when it starts a mail program.
const LINK_LIMIT: Record<MailTarget, number> = { gmail: 7500, outlook: 1900, app: 1900 };

export type Mailbox = { kind: "gmail" | "outlook" | "gmx" | "webde"; name: string; url?: string };

/** The mailbox on the web that belongs to an address. GMX and WEB.DE offer no link that fills in an email. */
export function mailboxOf(address: string): Mailbox | null {
  const domain = address.trim().toLowerCase().split("@")[1] ?? "";
  if (/^(?:gmail|googlemail)\.com$/.test(domain)) return { kind: "gmail", name: "Gmail" };
  if (/^(?:outlook|hotmail|live|msn)\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(domain)) return { kind: "outlook", name: "Outlook.com" };
  if (domain === "web.de") return { kind: "webde", name: "WEB.DE", url: "https://web.de/" };
  const gmx = /^gmx\.([a-z]{2,4})$/.exec(domain)?.[1];
  return gmx ? { kind: "gmx", name: "GMX", url: `https://www.gmx.${["at", "ch", "com"].includes(gmx) ? gmx : "net"}/` } : null;
}

/**
 * A link that opens the finished draft. When the text does not fit, the link
 * leaves the body out and the caller has to copy it.
 */
export function mailLink(target: MailTarget, content: EmailContent, sender: string): { url: string; bodyIncluded: boolean } {
  const to = emailRecipients(content.to).valid.join(",");
  const cc = emailRecipients(content.cc).valid.join(",");
  const build = (body: string) => {
    const query = (values: Record<string, string>) => Object.entries(values).filter(([, value]) => value)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
    if (target === "gmail") return "https://mail.google.com/mail/?" + query({ authuser: isEmailAddress(sender) ? sender : "", view: "cm", fs: "1", to, cc, su: content.subject, body });
    if (target === "outlook") return "https://outlook.live.com/mail/0/deeplink/compose?" + query({ to, cc, subject: content.subject, body });
    return `mailto:${to.split(",").map(encodeURIComponent).join(",").replace(/%40/g, "@")}?` + query({ cc, subject: content.subject, body: body.replace(/\r?\n/g, "\r\n") });
  };
  const full = build(content.body);
  return full.length <= LINK_LIMIT[target] ? { url: full, bodyIncluded: true } : { url: build(""), bodyIncluded: !content.body };
}

const FILE = String.raw`(?:pptx?|powerpoint|word|docx?|pdf|excel|xlsx?|文件|文档|表格|报告|演示文稿|幻灯片|课件|资料|附件|presentations?|slides|documents?|files?|reports?|spreadsheets?|attachments?|präsentation|folien|dokument|datei|bericht|tabelle|anhang)`;

/** "Send this presentation to my teacher": a finished file should go to somebody, which here means an email with it. */
export function sendsFile(message: string) {
  const q = message.normalize("NFKC").trim().replace(/刚?(?:刚|才)?(?:生成|制作|整理|做|写|改)(?:好)?(?:了)?的/gu, "的");
  if (/提醒|待办|日程|日历|\bremind|\bto-?do\b|\btasks?\b|\bcalendar\b|\berinner|\baufgabe|\bkalender/iu.test(q)) return false;
  if (/^(?:how|what|why|when|which|who|where|did|has|have|is|are|wie|was|warum|wann|wo|wer|hat|ist)\b|如何|怎么|怎样|为什么|是什么|在哪|有没有|(?:发|寄)送?(?:给|到)?(?:了|过)/iu.test(q)) return false;
  // Something that still has to be written is made first.
  if (/做|制作|生成|写|起草|草拟|翻译|整理|转换|转成|改|\b(?:create|make|write|draft|translate|convert|turn|prepare|erstell|schreib|übersetz|mach|entwirf|wandle)\w*/iu.test(q)) return false;
  const verb = /(?<![收开出])(?:发送|转发|寄|发)(?![现票生布展明表言])|\b(?:send|forward|schicke?n?|sende?n?|verschicke?n?|weiterleiten)\b/iu.test(q);
  if (!verb) return false;
  const file = new RegExp(FILE, "iu").test(q);
  if (/[^\s@,，。:：]+@[^\s@,，。]+\.[a-z]{2,}/iu.test(q)) return file || /这|它|\b(?:this|that|it|das|dies\w*|sie|es)\b/iu.test(q);
  return new RegExp(String.raw`(?:把|将|请)[^，。；\n]{0,30}${FILE}[^，。；\n]{0,12}(?:发送|转发|发|寄)(?:给|到)(?![我你您](?!的)|谁)`, "iu").test(q) ||
    new RegExp(String.raw`\b(?:send|forward)\b[^.;!?\n]{0,30}\b${FILE}\b[^.;!?\n]{0,20}\bto (?!me\b|you\b)`, "iu").test(q) ||
    new RegExp(String.raw`\b(?:schicke?|sende?)\b[^.;!?\n]{0,30}\b${FILE}\b[^.;!?\n]{0,20}\ban (?!mich\b)`, "iu").test(q);
}

/** Which kinds of files a message wants to attach. "any" is the newest one; an empty list means none. */
export function attachedKinds(message: string): Array<"pptx" | "docx" | "pdf" | "xlsx" | "any"> {
  const q = message.normalize("NFKC");
  if (/(?:不要|不用|不需要|无需|不带|没有|别)[^，。；\n]{0,6}(?:附件|附上|附带)|\bohne (?:\p{L}+ )?anh[aä]ng|\b(?:no|without)(?: an| any)? attachments?/iu.test(q)) return [];
  if (!sendsFile(message) && !/附件|附上|附带|\battach|\banhang|\banhäng|\bhäng\w*\b.{0,40}\ban\b|\bbeifüg|\banbei\b/iu.test(q)) return [];
  const kinds = ([["pptx", /pptx?|powerpoint|演示文稿|幻灯片|课件|\b(?:presentation|slides|präsentation|folien)\b/iu], ["docx", /\b(?:word|docx?)\b|word/iu],
    ["pdf", /pdf/iu], ["xlsx", /excel|xlsx?|工作簿|\bspreadsheet\b/iu]] as const).filter(([, pattern]) => pattern.test(q)).map(([kind]) => kind);
  return kinds.length ? kinds : /这|它|刚|上面|文件|文档|报告|资料|表格|\b(?:this|that|it|files?|documents?|reports?|dies\w*|das|datei|dokument|bericht|tabelle)\b/iu.test(q) ? ["any"] : [];
}

export type EmailIntent = "capability" | "write";

/**
 * An explicit request for the text of an email. Reading, finding, summarizing or
 * translating one, reminders, tasks and questions about email stay ordinary chat.
 */
export function classifyEmailIntent(message: string): EmailIntent | null {
  if (sendsFile(message)) return "write";
  // An email address is not an email.
  const q = message.normalize("NFKC").trim().replace(/e-?mail[ -]?(?:address(?:es)?|adressen?)|(?:邮件|电邮)地址/giu, " ");
  const mail = String.raw`(?:e-?mails?|mails?\b|邮件|电邮)`;
  if (!new RegExp(mail, "iu").test(q.replace(/[^\s@,，。]+@[^\s@,，。]+/g, " "))) return null;
  if (/^(?:你|您|aiask)?.{0,10}(?:能|可以|会|支持|可否|是否).{0,12}(?:写|起草|撰写|发|发送).{0,8}(?:邮件|电邮|e-?mail).{0,4}(?:吗|么)?\s*[?？]*$/iu.test(q) && !/一封|关于|帮我|请|给/.test(q) ||
    /^(?:can|could|do|does|will) (?:you|aiask|i) (?:also )?(?:write|draft|send|compose)(?: and send)? (?:an? )?e-?mails?(?: here| for me)?\s*\?*$/i.test(q) ||
    /^kann(?:st du| aiask| ich) (?:auch |hier )?e-?mails? (?:schreiben|verfassen|senden|verschicken)\s*\?*$/i.test(q)) return "capability";
  if (/提醒|待办|日程|日历|\bremind|\bto-?do\b|\btasks?\b|\bcalendar\b|\berinner|\baufgabe|\bkalender/iu.test(q)) return null;
  if (/^(?:how|what|why|when|which|who|where|did|has|have|is|are|wie|was|warum|wann|wo|wer|hat|ist)\b|如何|怎么(?!.{0,6}回)|怎样|为什么|是什么|在哪|有没有/iu.test(q) &&
    !/帮我写|帮我回|请写|\bplease (?:write|draft|reply)/iu.test(q)) return null;
  const write = /(?:写|起草|草拟|拟|撰写|回复?|答复|发|发送|生成|做|来|改成|改为|改写成|变成|整理成|要|准备)(?:[^，。；！？\n]{0,40}?)(?:邮件|电邮|e-?mail|\bmail\b)/iu.test(q) ||
    new RegExp(String.raw`\b(?:write|draft|compose|prepare|create|send|answer|reply to|respond to|turn|convert|need)\b[^.;!?\n]{0,60}\b` + mail, "iu").test(q) ||
    new RegExp(mail + String.raw`[^.;!?\n]{0,80}\b(?:schreiben|verfassen|entwerfen|beantworten|formulieren|aufsetzen|senden)\b`, "iu").test(q) ||
    /\b(?:schreib\w*|verfass\w*|entwirf|entwerf\w*|formulier\w*|beantworte\w*|antworte\w*|erstell\w*|sende?|schick\w*)\b[^.;!?\n]{0,60}\be?-?mail/iu.test(q) ||
    /\bemail (?!address\b)(?:to )?[\p{Lu}][\p{L}]+.{8,}/u.test(q) || /^(?:e-?mail|邮件|电邮)\s*(?:to|an|给|[:：])/iu.test(q);
  if (!write) return null;
  // A table with an email column is a spreadsheet.
  if (/\b(?:excel|xlsx|spreadsheet|tabelle|powerpoint|pptx?)\b|表格|工作簿/iu.test(q) &&
    !/一封|(?:写|起草|回复|成|为)[^，。；]{0,20}(?:邮件|电邮|e-?mail)|\b(?:write|draft|compose|reply|schreib\w*|verfass\w*|entwirf)\b[^.;!?]{0,40}\be?-?mail/iu.test(q)) return null;
  // "总结我收到的邮件" and "translate this email" read a text that already exists.
  const reading = /(?:总结|摘要|概括|解释|翻译|分析|查看|读|看|找|搜索)[^，。；]{0,12}(?:邮件|电邮|e-?mail)|\b(?:summari[sz]e|explain|translate|read|find|search|check|analy[sz]e|zusammenfass\w*|erklär\w*|übersetz\w*|lies|such\w*)\b[^.;!?\n]{0,30}\be?-?mail/iu.test(q);
  const strong = /一封|回复|回信|答复|起草|草拟|撰写|写.{0,40}邮件|改成|改为|\b(?:write|draft|compose|reply|respond|answer)\b|\b(?:schreib|verfass|entw[ei]rf|antwort|beantwort)/iu.test(q);
  return reading && !strong ? null : "write";
}
