// Shared by the server and the browser. The model reads a letter; every date is
// checked or calculated here, and nothing is saved before the user confirms it.

export type DeadlineUnit = "days" | "weeks" | "months";
export type LetterDeadline = {
  /** What has to happen by then, in the user's language. */
  what: string;
  /** The words of the letter. */
  quote: string;
  /** A date printed in the quote, or empty. */
  date: string;
  /** "Within 14 days of receipt". start is empty while the first day is unknown. Only for receipt is it the day the letter arrived. */
  period?: { count: number; unit: DeadlineUnit; from: "receipt" | "letterDate" | "other"; start: string };
};
export type LetterSnapshot = {
  version: 1; id: string; taskId: string; followUpId: string; documentId: string; documentTitle: string;
  sender: string; email: string; recipient: string; senderAddress?: string; recipientAddress?: string; reference: string; date: string; amount: string; language: string;
  summary: string; actions: string[];
  /** The first one is the date the user has to act by. */
  deadlines: LetterDeadline[];
  /** An objection, a lawsuit, a termination or a penalty may depend on this letter. */
  legal: boolean;
  /** decides: the first option already agrees, refuses or promises something. Then no draft is written before the user chooses. */
  reply: { needed: boolean; reason: string; options: string[]; decides?: boolean };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, limit: number) => typeof value === "string" && value.length <= limit;

export function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

function isDeadline(value: unknown): value is LetterDeadline {
  if (!record(value) || !text(value.what, 200) || !text(value.quote, 300) || (value.date !== "" && !isDay(value.date))) return false;
  const { period } = value;
  return period === undefined || record(period) && Number.isInteger(period.count) && (period.count as number) > 0 && (period.count as number) <= 366 &&
    ["days", "weeks", "months"].includes(String(period.unit)) && ["receipt", "letterDate", "other"].includes(String(period.from)) && (period.start === "" || isDay(period.start));
}

export function isLetterSnapshot(value: unknown): value is LetterSnapshot {
  if (!record(value) || value.version !== 1 || ![value.id, value.taskId, value.followUpId, value.documentId].every(id => typeof id === "string" && UUID.test(id))) return false;
  const { reply } = value;
  return [value.documentTitle, value.sender, value.email, value.recipient, value.reference, value.amount, value.senderAddress ?? "", value.recipientAddress ?? ""].every(item => text(item, 300)) &&
    (value.date === "" || isDay(value.date)) && text(value.language, 20) && text(value.summary, 2000) && typeof value.legal === "boolean" &&
    Array.isArray(value.actions) && value.actions.length <= 6 && value.actions.every(item => text(item, 300)) &&
    Array.isArray(value.deadlines) && value.deadlines.length <= 3 && value.deadlines.every(isDeadline) &&
    record(reply) && typeof reply.needed === "boolean" && ["boolean", "undefined"].includes(typeof reply.decides) && text(reply.reason, 300) && Array.isArray(reply.options) && reply.options.length <= 3 && reply.options.every(item => text(item, 200));
}

const MONTHS = ["jan", "feb", "mär|mar|maer", "apr", "mai|may", "jun", "jul", "aug", "sep", "o[ck]t", "nov", "de[zc]"];

/** Every complete date written in a text. A date without a year is not complete. */
export function datesIn(value: string): string[] {
  const q = value.normalize("NFKC");
  const found: string[] = [];
  const add = (year: string, month: number, day: string) => {
    const date = `${year.length === 2 ? "20" + year : year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
    if (isDay(date)) found.push(date);
  };
  for (const m of q.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) add(m[1], Number(m[2]), m[3]);
  for (const m of q.matchAll(/(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?![\d.]\d)/g)) add(m[3], Number(m[2]), m[1]);
  for (const m of q.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) add(m[1], Number(m[2]), m[3]);
  const monthOf = (name: string) => MONTHS.findIndex(pattern => new RegExp(`^(?:${pattern})`, "iu").test(name)) + 1;
  for (const m of q.matchAll(/(?<!\d)(\d{1,2})\.?\s+(\p{L}{3,10})\.?,?\s+(\d{4})(?!\d)/gu)) if (monthOf(m[2])) add(m[3], monthOf(m[2]), m[1]);
  for (const m of q.matchAll(/(?<!\p{L})(\p{L}{3,10})\.?\s+(\d{1,2}),?\s+(\d{4})(?!\d)/gu)) if (monthOf(m[1])) add(m[3], monthOf(m[1]), m[2]);
  return [...new Set(found)];
}

/** The day of the event does not count. A month ends on the same day number, or on the last day of a shorter month. */
export function addPeriod(start: string, count: number, unit: DeadlineUnit) {
  const date = new Date(start + "T00:00:00Z");
  if (unit === "months") {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + count);
    date.setUTCDate(Math.min(day, new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()));
  } else date.setUTCDate(date.getUTCDate() + count * (unit === "weeks" ? 7 : 1));
  return date.toISOString().slice(0, 10);
}

/** The date of a deadline, or empty while something is unknown. */
export function deadlineDate(deadline: LetterDeadline | undefined, receipt = "") {
  if (!deadline) return "";
  if (deadline.date) return deadline.date;
  const start = deadline.period?.start || (deadline.period?.from === "receipt" ? receipt : "");
  return deadline.period && isDay(start) ? addPeriod(start, deadline.period.count, deadline.period.unit) : "";
}

/** Whether the time to act is over. "likely" counts from the date of the letter and leaves two weeks for the post. */
export function lateness(letter: Pick<LetterSnapshot, "date" | "deadlines">, deadline: string, today: string): "" | "passed" | "likely" {
  if (isDay(deadline)) return deadline < today ? "passed" : "";
  const period = letter.deadlines[0]?.period;
  return period?.from === "receipt" && isDay(letter.date) && addPeriod(addPeriod(letter.date, period.count, period.unit), 14, "days") < today ? "likely" : "";
}

export const isWeekend = (date: string) => isDay(date) && [0, 6].includes(new Date(date + "T00:00:00Z").getUTCDay());

/** Three days before at nine, or tomorrow at nine if that has passed. Empty when no useful moment is left. */
export function suggestReminder(deadline: string, today: string) {
  if (!isDay(deadline)) return "";
  const early = addPeriod(deadline, -3, "days");
  const day = early > today ? early : addPeriod(today, 1, "days");
  return day < deadline ? day : "";
}

/** What the model returned about a deadline, reduced to what the words of the letter support. */
export function settleDeadline(value: unknown, letterDate: string): LetterDeadline | null {
  if (!record(value)) return null;
  const clean = (item: unknown, limit: number) => typeof item === "string" ? item.replace(/\s+/g, " ").trim().slice(0, limit) : "";
  const quote = clean(value.quote, 300);
  if (!quote) return null;
  const what = clean(value.what, 200);
  const printed = datesIn(quote);
  const count = Number(value.count), unit = value.unit;
  if (Number.isInteger(count) && count > 0 && count <= 366 && (unit === "days" || unit === "weeks" || unit === "months"))
  {
      const from = value.from === "receipt" || value.from === "letterDate" ? value.from : "other";
      // "14 days from 5 January" names its first day. "Within 14 days, by 31 January at the latest" names the last one.
      const latest = /(?<!\p{L})(?:spätestens|bis|by|until|latest)(?!\p{L})/iu.test(quote);
      if (latest && printed.length === 1) return { what, quote, date: printed[0] };
      const named = from === "other" && !latest && printed.length === 1 && /(?<!\p{L})(?:ab|nach|seit|from|after)\s+(?:dem\s+|the\s+)?\d/iu.test(quote);
      return { what, quote, date: "", period: { count, unit, from, start: from === "letterDate" ? letterDate : named ? printed[0] : "" } };
    }
  // A date that is not in the quoted words is never used.
  const named = isDay(value.date) && printed.includes(value.date) ? value.date : printed.length === 1 ? printed[0] : "";
  return { what, quote, date: named };
}

/** Whether the first answer may be drafted without asking. Anything that commits the user or has legal consequences waits for a choice. */
export const draftsAlone = (letter: LetterSnapshot) => letter.reply.needed && !letter.legal && letter.reply.decides === false;

/** Facts for a reply and for later questions. */
export function letterText(letter: LetterSnapshot) {
  return ["Letter the user received", letter.sender && "From: " + letter.sender, letter.senderAddress && "Address of the sender: " + letter.senderAddress, letter.email && "Email of the sender: " + letter.email,
    letter.recipient && "To (the user, who signs the answer): " + letter.recipient, letter.recipientAddress && "Address of the user: " + letter.recipientAddress, letter.date && "Date of the letter: " + letter.date,
    letter.reference && "Reference: " + letter.reference, letter.amount && "Amount: " + letter.amount, letter.summary,
    ...letter.actions.map(action => "Requested: " + action),
    ...letter.deadlines.map(item => `Deadline: ${item.what} "${item.quote}"`),
    "Use exactly the legal terms of the letter. An Einspruch is not a Widerspruch."].filter(Boolean).join("\n");
}

/** A message with a file that asks what it says or what to do. Bills and receipts have their own reading. */
export function asksAboutLetter(question: string) {
  const q = question.normalize("NFKC").trim();
  if (q.length > 400 || /发票|收据|小票|账单|菜单|合同|\b(?:invoices?|receipts?|menu)\b|rechnung|quittung|kassenbon|speisekarte/iu.test(q)) return false;
  return /总结|概括|归纳|摘要|内容|阅读|读一|读读|罚单|罚款|催款|传票|函|解释|说明|看看|看一下|看不懂|什么意思|(?:说|讲|写)(?:了|的)?(?:是)?(?:些)?什么|注意|(?:这|那|一|封)\s*封?信|来信|信件|通知|期限|截止|回复|回信|怎么办|怎么处理|帮我处理|\b(?:summar\w*|read|contents?|fine|ticket|explain|letter|notice|deadline|reply|what (?:does|do|is|should)|attention|handle)\b|(?<!\p{L})(?:zusammenfass\w*|fass\w*|lies|lesen|inhalt\w*|bußgeld\w*|strafzettel|mahnung|erklär\w*|brief\w*|schreiben|bescheid|frist\w*|antwort\w*|was (?:steht|will|muss|soll|bedeutet)|achten)/iu.test(q);
}

/** "Write the reply": the answer to a letter in this conversation. "Reply in Chinese" is about the chat itself. */
export function requestsLetterReply(message: string) {
  const q = message.normalize("NFKC").trim();
  if (q.length > 1000 || /怎么|如何|怎样|为什么|要不要|需不需要|提醒|待办|日程|^(?:how|what|why|when|should|do|does|wie|was|warum|wann|soll|muss)\b|\b(?:remind|erinner)/iu.test(q)) return false;
  return /(?:写|起草|草拟|拟|生成|制作|做|准备)[^，。；！？\n]{0,16}(?:回信|回函|复函|回复|答复)/u.test(q) ||
    /(?:回复|答复|回)(?:一下)?(?:这|那|此)?封?(?:来信|信件|信|函)|(?:回复|答复)(?:一下)?(?:对方|他们|该机关|房东|机关)/u.test(q) ||
    /用[^，。；！？\n]{0,8}(?:信件|书信|信函)[^，。；！？\n]{0,6}(?:回复|答复|写)/u.test(q) ||
    /\b(?:write|draft|prepare|compose)\b[^.;!?\n]{0,40}\b(?:reply|response|answer)\b|\b(?:reply|respond) to (?:the|this|that) (?:letter|notice|office|landlord)\b/iu.test(q) ||
    /(?<!\p{L})(?:schreib\w*|verfass\w*|formulier\w*|entwirf|erstell\w*)[^.;!?\n]{0,40}(?<!\p{L})(?:antwort\w*|erwiderung)|(?<!\p{L})beantworte\w*[^.;!?\n]{0,20}(?:brief|schreiben|bescheid)/iu.test(q);
}

/** The request leaves open what the answer should say. */
export function leavesAnswerOpen(message: string) {
  const rest = message.normalize("NFKC").toLowerCase()
    .replace(/\b(?:please|write|draft|prepare|compose|reply|respond|response|answer|letter|notice|to|the|this|that|a|an|in|german|english|as|word|pdf|docx|document|file|e-?mail|formal|me|for|can|could|you)\b/gu, " ")
    .replace(/(?<!\p{L})(?:bitte|schreib\w*|verfass\w*|formulier\w*|entwirf|erstell\w*|beantworte\w*|antwort\w*|brief\w*|bescheid|auf|den|die|das|diese[nmrs]?|eine?[nmr]?|als|dokument|datei|deutsch|mir|kannst|du|sie)(?!\p{L})/gu, " ")
    .replace(/可以|能够|直接|下载|打印|文档|文件|文本|信件|书信|信函|来信|回信|回函|复函|回复|答复|格式|形式|正式|德语|德文|英语|中文|邮件|帮我|麻烦|给我|对方|他们|机关|房东|撰写|起草|草拟|生成|制作|准备|一下|一封|一份|这封|那封|[请写拟做成用以的信函封份个这那此该给把将再并和，吧]/gu, " ");
  return !/[\p{L}\p{N}]/u.test(rest);
}

/** A calendar file. The phone itself reminds the user, also when AIASK is closed. */
export function calendarFile(input: { id: string; title: string; description: string; date: string; reminder?: { date: string; time: string }; now: Date }) {
  const escape = (value: string) => value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
  const encoder = new TextEncoder();
  // Lines may hold 75 bytes. A character is never cut in two.
  const fold = (line: string) => {
    const parts = [""];
    let size = 0;
    for (const character of line) {
      const bytes = encoder.encode(character).length;
      if (size + bytes > 73) { parts.push(""); size = 0; }
      parts[parts.length - 1] += character;
      size += bytes;
    }
    return parts.join("\r\n ");
  };
  const minutesBefore = (date: string, time: string) => (Date.parse(input.date) - Date.parse(`${date}T${time}:00Z`)) / 60_000;
  const minutes = [...new Set([input.reminder ? minutesBefore(input.reminder.date, input.reminder.time) : 0, 15 * 60])].filter(value => value > 0);
  const alarms = minutes.flatMap(value => ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + escape(input.title), `TRIGGER:-PT${Math.round(value)}M`, "END:VALARM"]);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AIASK//Letter//EN", "BEGIN:VEVENT", `UID:${input.id}@aiask.app`,
    "DTSTAMP:" + input.now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z", "DTSTART;VALUE=DATE:" + input.date.replace(/-/g, ""),
    "DTEND;VALUE=DATE:" + addPeriod(input.date, 1, "days").replace(/-/g, ""), "SUMMARY:" + escape(input.title), "DESCRIPTION:" + escape(input.description),
    ...alarms, "END:VEVENT", "END:VCALENDAR", ""].map(fold).join("\r\n");
}
